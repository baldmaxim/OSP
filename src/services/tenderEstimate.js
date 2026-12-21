// Запись вкладки «ВОР» тендера: загрузка ВОР из Excel и «Удалить ВОР» (миграция 20270317_tender_estimate_versions).
//
// Состав ВОР меняет одна функция базы tender_estimate_replace — одной транзакцией, с проверкой права правки «Тендеров» и версии,
// которую видел пользователь. На текущую версию есть КП — она остаётся прежней версией (КП целы), иначе её строки удаляются, как
// раньше. Прямую вставку и удаление строк ВОР база и шлюз отвергают.
// Функции на сервере ещё нет (миграция не применена, например на прежнем портале) — пишем по-старому: удалить строки этого ВОР и
// вставить новые порциями (КП на удалённые строки уходят каскадом — так было до версий). Где миграция применена, прежний путь
// закрыт сторожем базы — до него дело не доходит.
import { db } from '../api'
import { classifyEstimateError, estimateReplaceRows, isCurrentEstimateRow, estimateDocName, editorEstimateBasis, currentEstimateDocs } from '../utils/tenderEstimateVersions'
import { fetchAllRowsParallel } from '../utils/fetchAllRows'

// Пагинация — разные транзакции HTTP, стабильный порядок сам по себе не
// гарантирует снимок. Сверяем полный набор id, версию, состояние и время правки
// вторым (узким) чтением. Id версии не переиспользуется: строка не может исчезнуть
// из текущего состава, а затем вернуться. При смене между страницами повторяем
// весь снимок, не отдаём потребителю неполную/смешанную редакцию.
// Подрядчик читает только свои текущие строки — таблицу версий не запрашиваем.
const SNAPSHOT_COLUMNS = 'id, estimate_name, version_id, superseded_at, updated_at'
const snapshotKey = (r) => JSON.stringify([r.id, r.estimate_name, r.version_id, r.superseded_at, r.updated_at])
const missingVersionColumns = (err) => ['42703', 'PGRST204'].includes(String(err?.code))
  && /superseded_at|version_id/i.test(err?.message || '')

async function readEstimateSnapshot(tenderId, columns, { order, current }) {
  const read = async (cols, versioned) => {
    const counts = []
    const rows = await fetchAllRowsParallel(async (from, to, withCount) => {
      let q = db.from('tender_estimate_items')
        .select(cols, withCount ? { count: 'exact' } : undefined).eq('tender_id', tenderId)
      if (current && versioned) q = q.is('superseded_at', null)
      if (order !== 'id') q = q.order(order, { ascending: true })
      const result = await q.order('id', { ascending: true }).range(from, to)
      if (Number.isFinite(result.count)) counts.push(result.count)
      return result
    })
    // В т. ч. первая страница может быть < 1000 после смены редакции.
    const valid = new Set(rows.map(r => r.id)).size === rows.length && counts.every(n => n === rows.length)
    return { rows, valid }
  }
  const completeColumns = columns === '*' ? '*' : [...new Set((columns + ', ' + SNAPSHOT_COLUMNS).split(',').map(s => s.trim()))].join(', ')
  let versioned = current
  for (let attempt = 0; attempt < 3; attempt++) {
    let first
    try {
      first = await read(versioned ? completeColumns : '*', versioned)
    } catch (err) {
      if (!versioned || !missingVersionColumns(err)) throw err
      // До Э1 нет столбца. Если устарел только кэш схемы, SELECT * всё ещё
      // вернёт отметки: проверяем весь ответ и историю отсекаем локально.
      versioned = false
      first = await read('*', false)
    }
    if (!first.valid) continue
    const second = await read(versioned || (!current && first.rows.some(r => 'version_id' in r)) ? SNAPSHOT_COLUMNS : '*', versioned)
    if (!second.valid || second.rows.length !== first.rows.length) continue
    const keys = new Set(first.rows.map(snapshotKey))
    if (!second.rows.every(r => keys.has(snapshotKey(r)))) continue
    const rows = current ? first.rows.filter(isCurrentEstimateRow) : first.rows
    // Дополнительная сверка инварианта: в текущем составе у одного ВОР
    // не бывает двух версий. У legacy-строк version_id отсутствует.
    const versions = new Map()
    let mixed = false
    for (const r of rows.filter(isCurrentEstimateRow)) {
      const name = estimateDocName(r)
      if (versions.has(name) && versions.get(name) !== r.version_id) { mixed = true; break }
      versions.set(name, r.version_id)
    }
    if (!mixed) return rows
  }
  throw new Error('ВОР изменили во время загрузки. Обновите страницу.')
}

export function loadCurrentEstimateItems(tenderId, columns = '*', { order = 'row_number' } = {}) {
  return readEstimateSnapshot(tenderId, columns, { order, current: true })
}

// Для сотрудника, включая прежние редакции в сравнении КП. Все строки в
// согласованном снимке, текущий состав — его производная.
export function loadAllEstimateItems(tenderId) {
  return readEstimateSnapshot(tenderId, '*', { order: 'row_number', current: false })
}

// Только сотрудник; подрядчик эту таблицу не читает.
// У старого портала версий нет, поэтому вызываем лишь когда у строк есть version_id.
export async function loadEstimateVersions(tenderId) {
  const counts=[]
  const rows=await fetchAllRowsParallel(async(from,to,withCount)=>{
    const result=await db.from('tender_estimate_versions')
      .select('id, estimate_name, seq, created_at, superseded_at, rows_count', withCount ? { count: 'exact' } : undefined)
      .eq('tender_id',tenderId).order('id',{ascending:true}).range(from,to)
    if (Number.isFinite(result.count)) counts.push(result.count)
    return result
  })
  if(new Set(rows.map(r=>r.id)).size!==rows.length || counts.some(n=>n!==rows.length)) throw new Error('Не удалось подтвердить метаданные версий ВОР')
  return rows
}

// Снимок редактора сотрудника: метаданные обрамляют стабильный снимок
// строк. Пустая текущая редакция имеет id даже при отсутствии строк.
const missingVersionTable = err => ['42P01','PGRST205'].includes(String(err?.code)) && /tender_estimate_versions/i.test(err?.message||'')
export async function loadEditorEstimateSnapshot(tenderId) {
  for (let n=0;n<3;n++) {
    let before
    try { before=await loadEstimateVersions(tenderId) }
    catch (err) {
      if (!missingVersionTable(err)) throw err
      const rows=await loadAllEstimateItems(tenderId)
      if (rows.some(r=>'version_id' in r || 'superseded_at' in r)) throw new Error('Не удалось подтвердить метаданные версий ВОР')
      // При нуле строк SELECT * не доказывает старую схему: проверяем и
      // сами колонки. Если они есть, отсутствие таблицы у шлюза — отказ.
      const probe=await db.from('tender_estimate_items').select('version_id, superseded_at').eq('tender_id',tenderId).range(0,0)
      if(!probe.error)throw new Error('Не удалось подтвердить метаданные версий ВОР')
      if(!missingVersionColumns(probe.error))throw probe.error
      // Повторная проверка отсутствия схемы, в том числе переход на Э1 между чтениями.
      try { await loadEstimateVersions(tenderId) } catch (again) {
        if (missingVersionTable(again)) return {rows,versions:[],docs:currentEstimateDocs(rows),versioned:false}
        throw again
      }
      continue
    }
    const rows=await loadAllEstimateItems(tenderId)
    const after=await loadEstimateVersions(tenderId)
    const docs=editorEstimateBasis(rows,before,after)
    if (docs) return {rows,versions:after,docs,versioned:true}
  }
  throw new Error('ВОР изменили во время загрузки. Повторите чтение.')
}

// Перед заменой КП убеждаемся, что распознан именно текущий состав, а не ВОР, изменённый
// в соседней вкладке. Проверяем id всех строк выбранного ВОР (или всех ВОР для старого кабинета).
// Сервер дополнительно проверяет актуальность при записи КП (Э2).
export async function assertCurrentEstimateItems(tenderId, rows, docName = null) {
  const inScope = (r) => isCurrentEstimateRow(r) && !r.is_section && (docName == null || estimateDocName(r) === docName)
  const expected = new Set(rows.filter(inScope).map(r => r.id))
  const fresh = (await loadCurrentEstimateItems(tenderId, 'id, estimate_name, is_section', { order: 'id' })).filter(inScope)
  if (fresh.length !== expected.size || fresh.some(r => !expected.has(r.id))) {
    throw new Error('ВОР уже изменили. Обновите страницу и распознайте КП по текущей версии.')
  }
  return fresh
}

// Обновление всего КП на выбранный ВОР (сотрудник) или всех текущих строк
// (прежний кабинет Supabase). Компактная запись одной транзакцией: цены и
// примечания, не дублируем объёмы/суммы, которые вычислит БД.
const PROPOSAL_PAYLOAD_LIMIT = 48 * 1024 * 1024 // /api/db/ — 50 MiB с запасом под конверт
const missingProposalRpc = error => ['42883', 'PGRST202'].includes(String(error?.code))
  && /tender_proposal_replace/i.test(error?.message || '')
const versionedBasis = rows => rows.some(row => 'version_id' in row || 'superseded_at' in row)

export async function replaceTenderProposal({ tenderId, counterpartyId, docName = null, estimateItems, records, proposalDate = null, clear = false }) {
  const basis = estimateItems.filter(r => isCurrentEstimateRow(r) && (docName == null || estimateDocName(r) === docName))
  const allowed = new Set(basis.filter(r => !r.is_section).map(r => r.id))
  if ((clear ? records.length !== 0 : !records.length) || records.some(r => !allowed.has(r.estimate_item_id)) ||
      new Set(records.map(r => r.estimate_item_id)).size !== records.length) {
    throw new Error('В КП есть неверные или повторные позиции. Распознайте файл по текущей версии ВОР.')
  }
  // До миграции версии отсутствуют; вызываем RPC всё равно, чтобы отличить
  // реально отсутствующую функцию от штатного отказа/конфликта/сбоя связи.
  const args = {
    p_tender: tenderId, p_counterparty: counterpartyId, p_estimate_name: docName,
    p_expected_versions: [...new Set(basis.map(r => r.version_id).filter(Boolean))],
    p_rows: records.map(r => ({ i: r.estimate_item_id, m: r.unit_price_materials, w: r.unit_price_works,
      ...(r.participant_note ? { n: String(r.participant_note) } : {}) })),
    p_proposal_date: proposalDate, p_clear: clear,
  }
  const oversized = records.length > 50000 || new TextEncoder().encode(JSON.stringify(args)).length > PROPOSAL_PAYLOAD_LIMIT
  if (oversized && versionedBasis(basis)) throw new Error('КП превышает допустимый размер одной загрузки. Обратитесь к администратору; прежнее КП не изменено.')
  // До версий крупный файл по-прежнему загружается порциями. Для проверки
  // наличия функции достаточно запроса без версий и строк, который заведомо
  // отклоняется современной БД до какой-либо записи.
  const { data, error } = await db.rpc('tender_proposal_replace', oversized ? { ...args, p_expected_versions: [], p_rows: [] } : args)
  if (!error) {
    if (!data || typeof data !== 'string') throw new Error('Сервер не подтвердил замену КП. Обновите страницу.')
    return { proposalGroupId: data }
  }
  if (!missingProposalRpc(error) || versionedBasis(basis)) {
    if (missingProposalRpc(error)) throw new Error('Функция безопасной замены КП ещё не установлена. Прежнее КП не изменено.')
    throw error
  }
  // Лишь до установки версий и новой RPC: заново сверить весь состав и
  // отсутствие столбцов Э1. Если база уже версионная (в т.ч. устаревший кэш),
  // старые DELETE+INSERT нельзя использовать даже при отсутствии RPC.
  const fresh = await assertCurrentEstimateItems(tenderId, basis, docName)
  if (versionedBasis(fresh)) throw new Error('Функция безопасной замены КП ещё не установлена. Прежнее КП не изменено.')
  const ids = fresh.map(r => r.id)
  for (let start = 0; start < ids.length; start += 100) {
    const { error: delErr } = await db.from('tender_counterparty_proposals').delete()
      .eq('tender_id', tenderId).eq('counterparty_id', counterpartyId).in('estimate_item_id', ids.slice(start, start + 100))
    if (delErr) throw delErr
  }
  if (clear) {
    const { data: remaining, error: remainingErr } = await db.from('tender_counterparty_proposals').select('id')
      .eq('tender_id', tenderId).eq('counterparty_id', counterpartyId).limit(1)
    if (remainingErr) throw remainingErr
    if (!remaining?.length) {
      const { error: statusErr } = await db.from('tender_counterparties').update({ status: 'request_sent' })
        .eq('tender_id', tenderId).eq('counterparty_id', counterpartyId)
      if (statusErr) throw statusErr
    }
  }
  const payload = records.map(r => ({ ...r, tender_id: tenderId, counterparty_id: counterpartyId,
    ...(proposalDate ? { proposal_date: proposalDate } : {}) }))
  for (let start = 0; start < payload.length; start += 500) {
    const chunk = payload.slice(start, start + 500)
    let { error: insErr } = await db.from('tender_counterparty_proposals').insert(chunk)
    if (insErr && proposalDate && /proposal_date/i.test(insErr.message || '')) {
      const stripped = chunk.map(({ proposal_date, ...rest }) => rest) // eslint-disable-line no-unused-vars
      ;({ error: insErr } = await db.from('tender_counterparty_proposals').insert(stripped))
    }
    if (insErr) throw insErr
  }
  return { legacy: true, proposalGroupId: null }
}

const fail = (error) => {
  const c = classifyEstimateError(error)
  throw Object.assign(new Error(c?.message || error?.message || 'Не удалось сохранить ВОР'), { cause: error, kind: c?.kind || 'error' })
}

// Названия текущих ВОР, чья текущая версия загружена из одного из файлов documentIds (tender_estimate_versions.s3_document_id).
// Новая версия книги «ВОР Корпус 1 изм.2.xlsx» к файлу «ВОР Корпус 1.xlsx» — это тот же ВОР «Корпус 1», а не новый. Таблицы или столбца
// ещё нет (прежняя база) — пусто: имя тогда берётся из файла. Прочие ошибки — наверх: молча заводить второй ВОР нельзя.
export async function findCurrentEstimateNamesByDocuments(tenderId, documentIds) {
  const ids = [...new Set((documentIds || []).filter(Boolean))]
  if (!ids.length) return []
  const { data, error } = await db.from('tender_estimate_versions').select('estimate_name')
    .eq('tender_id', tenderId).is('superseded_at', null).in('s3_document_id', ids)
  if (error) {
    if (['42P01', 'PGRST205', '42703', 'PGRST204'].includes(String(error.code))) return []
    throw error
  }
  return [...new Set((data || []).map((r) => r.estimate_name).filter(Boolean))]
}

// Заменить состав ВОР. rows — строки разбора Excel (пустой список — удалить ВОР). expectedVersion — текущая версия этого ВОР
// из загруженных строк (null — ВОР ещё нет). Ответ функции: { version_id, seq, rows, previous_version_id, previous_seq,
// previous_kept, kp_counterparties }; по-старому — { legacy: true, rows }.
// documentId — id вложения «Файлы ВОР» (s3_documents), из которого разобран состав: версия запоминает файл (p_document, миграция
// 20270325). Без него — как прежде. Функция прежней сигнатуры (без p_document, прежний портал) — повтор без файла: состав всё равно
// записывается, привязки к файлу нет.
export async function replaceTenderEstimate({ tenderId, estimateName, rows, expectedVersion, versioned = true, documentId = null }) {
  const args = {
    p_tender: tenderId,
    p_estimate_name: estimateName,
    p_rows: estimateReplaceRows(rows),
    p_expected_version: expectedVersion || null,
  }
  let res = await db.rpc('tender_estimate_replace', documentId ? { ...args, p_document: documentId } : args)
  if (res.error && documentId && classifyEstimateError(res.error)?.kind === 'missing') {
    res = await db.rpc('tender_estimate_replace', args)
  }
  const { data, error } = res
  if (!error) return data
  if (versioned || classifyEstimateError(error)?.kind !== 'missing') fail(error)
  return legacyReplaceEstimate({ tenderId, estimateName, rows })
}

// Прежняя запись (до миграции 20270317): удалить строки ВОР и вставить новые порциями по 500.
export async function legacyReplaceEstimate({ tenderId, estimateName, rows }) {
  const { error: delErr } = await db.from('tender_estimate_items').delete().eq('tender_id', tenderId).eq('estimate_name', estimateName)
  if (delErr) fail(delErr)
  const payload = (rows || []).map((it) => ({ ...it, tender_id: tenderId, estimate_name: estimateName }))
  const CHUNK = 500
  for (let i = 0; i < payload.length; i += CHUNK) {
    const chunk = payload.slice(i, i + CHUNK)
    let { error } = await db.from('tender_estimate_items').insert(chunk)
    // Подстраховка: миграция outline_level ещё не применена — сохраняем без него.
    if (error && /outline_level/i.test(error.message || '')) {
      const stripped = chunk.map(({ outline_level, ...rest }) => rest) // eslint-disable-line no-unused-vars
      ;({ error } = await db.from('tender_estimate_items').insert(stripped))
    }
    // task 348: миграция original_row_number VARCHAR(20) → TEXT ещё не применена — обрезаем до 20 знаков.
    if (error && /character varying\(20\)|value too long/i.test(error.message || '')) {
      const truncated = chunk.map((it) => ({
        ...it,
        original_row_number: it.original_row_number ? String(it.original_row_number).slice(0, 20) : it.original_row_number,
      }))
      ;({ error } = await db.from('tender_estimate_items').insert(truncated))
    }
    if (error) fail(error)
  }
  return { legacy: true, rows: payload.length }
}

// Итог записи для человека: что стало с прежней версией.
export function replaceSummary(name, result) {
  if (!result) return ''
  if (result.legacy) return result.rows ? `ВОР «${name}» сохранён: ${result.rows} позиций` : `ВОР «${name}» удалён`
  const kept = result.previous_kept
    ? ` Версия ${result.previous_seq} сохранена: на неё есть КП (организаций: ${result.kp_counterparties}).`
    : ''
  if (!result.version_id) return `ВОР «${name}» удалён.${kept}`
  return `ВОР «${name}» сохранён: ${result.rows} позиций${result.seq > 1 ? `, версия ${result.seq}` : ''}.${kept}`
}
