// Цены работ СУ-10 по позициям ВОР тендера (миграция 20270315, экран тендера: «Анализ расценок и ПЗ» → «Работы»).
//
// Таблицы: tender_work_rates (цена позиции ВОР), tender_work_position_notes (комментарий и документ позиции тендера),
// tender_work_rate_log (журнал, только чтение). Цену и сумму считает база (триггер tender_work_rates_compute): отсюда уходит
// способ ввода (price_input: unit | total | import), введённое значение и объём позиции — work_price клиент не шлёт.
//
// Контракт записи (docs/claude-reference/supply-pricing.md, «Цены работ СУ-10 по позициям ВОР»):
//  • существующая позиция — правка по id с прочитанной row_version в теле; новая — вставка с явным row_version: null (пропущенный
//    ключ — версия 1, так нельзя). Чужая правка и одновременное создание — 40001 с подсказкой row_version: окно конфликта и
//    перечитанная строка. Запись без изменений версию не растит;
//  • отказ проверки — 23514 с подсказкой work_value / work_volume / work_key: текст — от базы;
//  • при смене способа ввода всегда передаётся значение, которое ввёл пользователь, — даже то же число;
//  • work_key и unit_key создаёт база, клиент их не передаёт; первое написание work_name / unit сохраняется;
//  • комментарий и документ позиции — одна строка на (тендер, работа, ед.) по всем ВОР, тот же контракт версий; пустую строку
//    (ни комментария, ни ссылки, ни файла) удаляет клиент;
//  • права: читает просмотр «Тендеров», пишет только правка «Тендеров» (на сервере и в базе); файл — категория work_doc.
import { db } from '../api'
import { fetchAllRowsParallel } from '../utils/fetchAllRows'
import { isAuthError, SESSION_EXPIRED_MESSAGE } from '../utils/supabaseError'
import { chunkList } from '../utils/inChunks'
import { applyNotePatch, postgrestList } from '../utils/workPricingModel'
import { isNetworkError } from './tenderVorRd'
import { deleteDocument, uploadFile } from './s3'
import { normalizeLinkUrl } from './supplyPricing'

export const WORK_RATE_COLUMNS = 'id, tender_id, estimate_name, work_name, unit, work_key, unit_key, price_input, input_value, volume_at_input, '
  + 'work_price, work_price_exact, work_total, row_version, updated_by, updated_at, created_at'
export const WORK_NOTE_COLUMNS = 'id, tender_id, work_name, unit, work_key, unit_key, comment, url, s3_document_id, row_version, updated_by, updated_at, created_at'
export const WORK_LOG_COLUMNS = 'id, op, estimate_name, work_name, unit, old_price, new_price, old_price_exact, new_price_exact, old_total, new_total, old_input, new_input, '
  + 'input_value, volume_at_input, changed_by_name, changed_at'
export const WORK_DOC_CATEGORY = 'work_doc'
export const WORK_COMMENT_MAX = 2000 // ограничение в базе
export { normalizeLinkUrl }

// ── Ошибки ──────────────────────────────────────────────────────────────────────────────────────────
// kind: missing — таблиц ещё нет (миграция не применена); conflict — строку уже изменили или создали (40001, row_version);
// forbidden — нет права правки «Тендеров»; invalid — база отвергла значение (23514, текст — от неё); retry — сеть, перенос данных,
// перегрузка (повторить); auth — сессия истекла; error — прочее.
export function classifyWorkError(err) {
  if (!err) return null
  const code = String(err.code || '')
  const msg = String(err.message || '')
  if (['42P01', 'PGRST205', '42703', 'PGRST204', '42883', 'PGRST202'].includes(code)) {
    return { kind: 'missing', message: 'Цены работ появятся после обновления базы: на сервере оно ещё не применено. Сообщите администратору.' }
  }
  if (code === '40001' && (err.hint === 'row_version' || /изменили|уже создал/i.test(msg))) {
    return { kind: 'conflict', message: 'Строку уже изменили — обновите данные.' }
  }
  if (code === '23505') return { kind: 'conflict', message: 'Эту позицию уже расценили — обновите данные.' }
  if (code === '42501' || err.status === 403 || /row-level security|permission denied/i.test(msg)) {
    return { kind: 'forbidden', message: 'Нет права менять цены работ: нужна правка раздела «Тендеры».' }
  }
  if (code === '23514' || code === '22023') return { kind: 'invalid', message: msg || 'Значение не принято' }
  if (code === '23503') return { kind: 'invalid', message: 'Файл документа удалён — выберите другой файл или загрузите заново.' }
  if (isAuthError(err)) return { kind: 'auth', message: SESSION_EXPIRED_MESSAGE }
  if (code === 'OSP_READONLY') return { kind: 'retry', message: 'Идёт перенос данных — сохраним, как только запись снова будет доступна.' }
  if (isNetworkError(err) || ['40001', '57014', 'PGRST003', '503', '504'].includes(code) || err.status >= 500) {
    return { kind: 'retry', message: 'Нет связи с сервером — значение сохранится при повторе.' }
  }
  return { kind: 'error', message: msg || 'Не удалось сохранить' }
}

const fail = (error) => {
  const c = classifyWorkError(error)
  throw Object.assign(new Error(c?.message || error?.message), { cause: error, kind: c?.kind })
}

// ── Чтение ──────────────────────────────────────────────────────────────────────────────────────────

// Цены тендера (постранично, порядок по id — устойчивый). Таблицы ещё нет — null: позиции видны, цен нет, ввода нет.
export async function loadWorkRates(tenderId) {
  try {
    return await fetchAllRowsParallel((from, to, withCount) => db.from('tender_work_rates')
      .select(WORK_RATE_COLUMNS, withCount ? { count: 'exact' } : undefined)
      .eq('tender_id', tenderId).order('id', { ascending: true }).range(from, to))
  } catch (e) {
    if (classifyWorkError(e)?.kind === 'missing') return null
    fail(e)
  }
}

// Комментарии и документы позиций тендера. Таблицы ещё нет — null (колонок «Документ» и «Комментарий» нет).
export async function loadWorkNotes(tenderId) {
  try {
    return await fetchAllRowsParallel((from, to, withCount) => db.from('tender_work_position_notes')
      .select(WORK_NOTE_COLUMNS, withCount ? { count: 'exact' } : undefined)
      .eq('tender_id', tenderId).order('id', { ascending: true }).range(from, to))
  } catch (e) {
    if (['missing', 'forbidden'].includes(classifyWorkError(e)?.kind)) return null
    fail(e)
  }
}

async function currentRow(table, columns, where) {
  let q = db.from(table).select(columns)
  for (const [k, v] of Object.entries(where)) q = q.eq(k, v)
  const { data, error } = await q.limit(1)
  if (error) fail(error)
  return data?.[0] || null
}

// Ключ позиции «имя|единица» → части столбцов work_key и unit_key (имя ключа не содержит «|»).
const keyParts = (key) => {
  const i = key.indexOf('|')
  return { work_key: key.slice(0, i), unit_key: key.slice(i + 1) }
}

// Строка цены по id или по позиции — что сейчас в базе (null — удалена).
export const currentWorkRate = (where) => currentRow('tender_work_rates', WORK_RATE_COLUMNS, where)

// Журнал изменений цен позиции, новые сверху: объединение двух чтений.
//  • Точное — по строкам цены позиции (rateIds, по индексу rate_id, порциями chunkList): записи текущих строк, как бы глубоко в журнале
//    тендера они ни лежали.
//  • Узкое — для прежних, удалённых строк той же позиции: по тендеру, ВОРам (estimateNames) и написаниям наименования (names —
//    наименования позиций строки и work_name её текущих строк: в журнале хранится первое написание строки цены). Сервер отдаёт только
//    записи этих работ, а не весь журнал ВОР; ключ позиции всё равно сверяется на клиенте (matches(строка журнала)). Листание — по
//    ключу id (.lt('id', последний)): новые записи между страницами не дублируют строки; страницы по 500, не больше 10.
// Дубли по id убираются, порядок — от новых к старым. Индексы журнала — (tender_id, id DESC) и (rate_id, id DESC): точное чтение идёт по
// второму, узкое — по первому с отбором по estimate_name и work_name (отдельного индекса под него нет — только описание, не миграция).
export async function loadWorkRateHistory(tenderId, { rateIds = [], estimateNames = [], names = [], matches = null, limit = 30 } = {}) {
  const byId = new Map()
  const add = (rows) => { for (const r of rows || []) { if (!byId.has(r.id) && (!matches || matches(r))) byId.set(r.id, r) } }
  for (const chunk of chunkList([...new Set(rateIds)])) {
    const { data, error } = await db.from('tender_work_rate_log').select(WORK_LOG_COLUMNS).eq('tender_id', tenderId)
      .in('rate_id', chunk).order('id', { ascending: false }).limit(limit)
    if (error) fail(error)
    add(data)
  }
  const spellings = [...new Set(names.filter(Boolean))]
  if (estimateNames.length && spellings.length) {
    // Узкое чтение — дополнение: не вышло (400 от значений, сеть) — точное чтение не теряется. Свободный текст в списках in — только через
    // postgrestList (кавычки и экранирование): .in() supabase-js не экранирует «"» и «\».
    try {
      const page = 500
      let last = null
      let found = 0
      for (let n = 0; n < 10 && found < limit; n += 1) {
        let q = db.from('tender_work_rate_log').select(WORK_LOG_COLUMNS).eq('tender_id', tenderId)
          .filter('estimate_name', 'in', postgrestList(estimateNames)).filter('work_name', 'in', postgrestList(spellings))
        if (last != null) q = q.lt('id', last)
        const { data, error } = await q.order('id', { ascending: false }).limit(page)
        if (error) throw error
        add(data)
        found += (data || []).filter((r) => !matches || matches(r)).length
        if (!data || data.length < page) break
        last = data[data.length - 1].id
      }
    } catch (e) {
      if (!byId.size) fail(e) // точное чтение пусто — показывать нечего, ошибка видна в окне
    }
  }
  return [...byId.values()].sort((a, b) => b.id - a.id).slice(0, limit)
}

// ── Цены ────────────────────────────────────────────────────────────────────────────────────────────

// Что уходит в базу вместе с позицией: способ, значение и объём. Цену, точную цену и сумму считает база.
const ratePayload = ({ position, mode, value }) => ({
  price_input: mode,
  input_value: value,
  volume_at_input: position.volume != null && Number(position.volume) > 0 ? Number(position.volume) : null,
})

// Записать цену (mode 'unit' | 'import') или сумму (mode 'total') позиции одного ВОР. rate — текущая строка позиции или null.
// Ответ: { status: 'ok', row } | { status: 'conflict', current } — значение не записано, current — что в базе (null — удалена).
export async function saveWorkRate({ rate, tenderId, estimateName, position, mode, value }) {
  if (rate) {
    const { data, error } = await db.from('tender_work_rates')
      .update({ ...ratePayload({ position, mode, value }), row_version: rate.row_version })
      .eq('id', rate.id).select(WORK_RATE_COLUMNS)
    if (error) {
      if (classifyWorkError(error)?.kind === 'conflict') return { status: 'conflict', current: await currentWorkRate({ id: rate.id }) }
      fail(error)
    }
    if (data?.length) return { status: 'ok', row: data[0] }
    return { status: 'conflict', current: await currentWorkRate({ id: rate.id }) }
  }
  const { data, error } = await db.from('tender_work_rates')
    .insert({
      tender_id: tenderId, estimate_name: estimateName, work_name: position.name, unit: position.unit || null,
      ...ratePayload({ position, mode, value }), row_version: null,
    })
    .select(WORK_RATE_COLUMNS)
  if (error) {
    if (classifyWorkError(error)?.kind === 'conflict') {
      return { status: 'conflict', current: await currentWorkRate({ tender_id: tenderId, estimate_name: estimateName, ...keyParts(position.key) }) }
    }
    fail(error)
  }
  return { status: 'ok', row: data[0] }
}

// Цены новых позиций одной вставкой (импорт Excel): items — [{ estimateName, position, mode, value }]. Вставка целиком: позицию уже
// расценил другой (40001) или сбой — исключением, ни одна не записана; тогда страница пишет их по одной (saveWorkRate).
export async function insertWorkRates(tenderId, items) {
  if (!items.length) return []
  const { data, error } = await db.from('tender_work_rates')
    .insert(items.map((it) => ({
      tender_id: tenderId, estimate_name: it.estimateName, work_name: it.position.name, unit: it.position.unit || null,
      ...ratePayload(it), row_version: null,
    })))
    .select(WORK_RATE_COLUMNS)
  if (error) fail(error)
  return data || []
}

// Убрать цену позиции (очистили поле, «Нет в ВОР»). Ответ — как у saveWorkRate; row: null.
export async function clearWorkRate(rate) {
  const { data, error } = await db.from('tender_work_rates').delete()
    .eq('id', rate.id).eq('row_version', rate.row_version).select('id')
  if (error) fail(error)
  if (data?.length) return { status: 'ok', row: null }
  return { status: 'conflict', current: await currentWorkRate({ id: rate.id }) }
}

// ── Комментарий и документ позиции ──────────────────────────────────────────────────────────────────

const clean = (v) => String(v ?? '').trim() || null

const noteEmpty = (f) => !f.comment && !f.url && !f.s3_document_id

// Записать комментарий и документ позиции тендера. note — строка, как её видит страница (или null); position — { key, name, unit };
// patch — ТОЛЬКО то, что человек изменил: { comment } из ячейки, { url, s3_document_id } из окна документа; остальные поля остаются
// такими, какими они в базе. seen — текст комментария, который человек видел, когда начал писать.
// Запись — с row_version (правка) или row_version: null (новая). Строку изменили или создали, пока вы вводили (40001): берётся то, что
// в базе сейчас, и изменённые поля накладываются на неё — комментарий склеивается с текстом коллеги (mergeNote), его адрес и файл
// остаются, если вы их не меняли. Пустота строки (ни комментария, ни адреса, ни файла) считается по итоговой строке перед каждой
// попыткой; удаление пустой — тоже с проверкой версии, а не по id. Ответ: { row | null }.
export async function saveWorkNote({ note, tenderId, position, patch, seen = null }) {
  if ('comment' in patch && clean(patch.comment) && clean(patch.comment).length > WORK_COMMENT_MAX) {
    fail({ code: '23514', message: `Комментарий длиннее ${WORK_COMMENT_MAX} знаков — сократите его` })
  }
  const write = async (base, want) => {
    if (base) {
      if (noteEmpty(want)) {
        const { data, error } = await db.from('tender_work_position_notes').delete()
          .eq('id', base.id).eq('row_version', base.row_version).select('id')
        if (error) fail(error)
        return data?.length ? { row: null } : null
      }
      const { data, error } = await db.from('tender_work_position_notes')
        .update({ ...want, row_version: base.row_version }).eq('id', base.id).select(WORK_NOTE_COLUMNS)
      if (error) {
        if (classifyWorkError(error)?.kind === 'conflict') return null
        fail(error)
      }
      return data?.length ? { row: data[0] } : null
    }
    if (noteEmpty(want)) return { row: null }
    const { data, error } = await db.from('tender_work_position_notes')
      .insert({ tender_id: tenderId, work_name: position.name, unit: position.unit || null, ...want, row_version: null })
      .select(WORK_NOTE_COLUMNS)
    if (error) {
      if (classifyWorkError(error)?.kind === 'conflict') return null
      fail(error)
    }
    return { row: data[0] }
  }
  let base = note
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const done = await write(base, applyNotePatch(base, patch, { seen }))
    if (done) return done
    base = await currentRow('tender_work_position_notes', WORK_NOTE_COLUMNS, { tender_id: tenderId, ...keyParts(position.key) })
  }
  fail({ code: '40001', hint: 'row_version', message: 'Строку изменили — обновите данные' })
}

// Строки заметок без комментария, адреса и файла — после удаления файла (ON DELETE SET NULL) они пусты. Одним DELETE по тендеру с
// условием «всё пусто»: строку, которую успели дописать, условие не пропустит (проверка — в самом запросе, а не по прочитанной версии).
// Ответ — актуальные заметки тендера (null — таблицы нет).
export async function dropEmptyNotes(tenderId) {
  const { error } = await db.from('tender_work_position_notes').delete()
    .eq('tender_id', tenderId).is('comment', null).is('url', null).is('s3_document_id', null)
  if (error) fail(error)
  return loadWorkNotes(tenderId)
}

// ── Документ позиции: файлы категории work_doc ──────────────────────────────────────────────────────

const DOC_COLUMNS = 'id, owner_id, file_name, s3_key, mime_type, size_bytes, created_at, uploaded_by_name'

// Файлы документов к работам этого тендера (для выбора «уже загруженный»).
export async function loadWorkDocs(tenderId) {
  const { data, error } = await db.from('s3_documents').select(DOC_COLUMNS)
    .eq('owner_type', 'tender').eq('owner_id', tenderId).eq('doc_category', WORK_DOC_CATEGORY)
    .order('created_at', { ascending: false })
  if (error) fail(error)
  return data || []
}

// Файл «+ документ»: владелец — тендер, категория work_doc; загружает только правка «Тендеров» (проверяет сервер).
export async function uploadWorkDoc(tenderId, file) {
  return uploadFile({ file, ownerType: 'tender', ownerId: tenderId, category: WORK_DOC_CATEGORY })
}

// Удалить файл документа (только правка «Тендеров» — проверяет сервер): строка s3_documents и объект в хранилище. У заметок, где он
// был документом, поле обнуляется само (ON DELETE SET NULL).
export async function deleteWorkDoc(doc) {
  await deleteDocument(doc)
}
