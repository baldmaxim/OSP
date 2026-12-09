// Смета КП / ПЗ объекта — запросы к базе (миграция 20270215). Таблицы: kp_estimates (документ и его версии),
// kp_estimate_rows (строки, только чтение после загрузки), kp_estimate_marks (отметки), kp_estimate_allocations
// (распределения), kp_estimate_log (история, пишут триггеры), kp_estimate_prices / kp_estimate_price_docs (цены
// администратора, 20270308). Правила — utils/kpEstimate.js, цены — utils/kpEstimatePrices.js, разбор файлов —
// utils/kpEstimateImport.js.
import { db } from '../api'
import { fetchAllRows, fetchAllRowsParallel } from '../utils/fetchAllRows'
import { chunkList } from '../utils/inChunks'
import { uploadFile } from './s3'
import { rowChunks } from '../utils/kpEstimate'

// Список версий — без meta (паспорт, коэффициенты, «Детализация» К14 — у каждой версии свои, до 50 версий): meta читается
// только у показанной (loadEstimateMeta), параллельно со строками.
export const ESTIMATE_LIST_COLUMNS = 'id, object_id, status, title, kp_file_name, pz_file_name, kp_s3_document_id, pz_s3_document_id, row_count, replaced_estimate_id, transfer, created_by_name, created_at, activated_at, updated_at'
export const ESTIMATE_COLUMNS = `${ESTIMATE_LIST_COLUMNS.replace('row_count', 'meta, row_count')}`
// Строки для таблицы — без row_key (повтор наименования, ≈ 18 % объёма; нужен только окнам загрузки новой версии и цен —
// loadRowKeys) и без details (состав позиции, у больших смет — мегабайты; читается окном строки — loadRowDetails).
export const ROW_COLUMNS = 'id, estimate_id, row_no, parent_row_no, level, kind, code, pos_no, name, unit, customer_note, gp_note, kp, pz'
export const ROW_FULL_COLUMNS = 'id, estimate_id, row_no, parent_row_no, level, kind, row_key, code, pos_no, name, unit, customer_note, gp_note, kp, pz'
export const MARK_COLUMNS = 'id, estimate_id, row_id, note, fill, cell_fills, actual_qty, actual_reason, responsible_id, responsible_name, row_version, updated_at, updated_by, updated_by_name'
const ALLOC_BASE_COLUMNS = 'id, estimate_id, row_id, tender_id, tender_label, pz_qty, counterparty_id, counterparty_name, contract_id, contract_label, contract_qty, note, row_version, created_by_name, created_at, updated_at, updated_by, updated_by_name'
// amount — распределение суммой без объёма (миграция 20270314). База раньше неё: поле не читается, суммой не пишется
// (allocAmountReady() === false — окно строки предлагает только объём, загрузка «забрано» пишет только объёмом).
export const ALLOC_COLUMNS = `${ALLOC_BASE_COLUMNS}, amount`
let amountColumn = true
export const allocAmountReady = () => amountColumn
const allocColumns = () => (amountColumn ? ALLOC_COLUMNS : ALLOC_BASE_COLUMNS)
export const LOG_COLUMNS = 'id, estimate_id, row_id, row_label, entity, action, changes, changed_by, changed_by_name, changed_at'

// Таблиц ещё нет (база раньше миграции) или шлюз их не знает.
export const isMissingTable = (error) => ['PGRST205', '42P01', 'PGRST202', '42883'].includes(error?.code)
  || /does not exist|could not find the table/i.test(String(error?.message || ''))

// Строки пишутся порциями (utils/kpEstimate.js rowChunks: до 250 строк и ~1,5 МБ тела), по 3 порции одновременно.
const ROWS_CONCURRENCY = 3

function check({ data, error }) {
  if (error) throw error
  return data
}

// Действующая смета объекта и список версий. { estimate, versions, missing }.
export async function loadEstimateInfo(objectId) {
  const { data, error } = await db.from('kp_estimates').select(ESTIMATE_LIST_COLUMNS)
    .eq('object_id', objectId).order('created_at', { ascending: false }).order('id', { ascending: false }).range(0, 49)
  if (error) {
    if (isMissingTable(error)) return { estimate: null, versions: [], missing: true }
    throw error
  }
  const versions = data || []
  return { estimate: versions.find((v) => v.status === 'active') || null, versions, missing: false }
}

// Паспорт, коэффициенты и сверка показанной версии.
export async function loadEstimateMeta(estimateId) {
  const data = check(await db.from('kp_estimates').select('id, meta').eq('id', estimateId).limit(1))
  return data?.[0]?.meta || {}
}

// Строки сметы. Число строк версии известно (kp_estimates.row_count) — все страницы по 1000 запрашиваются сразу (до 6
// одновременно), без первого запроса с подсчётом: у сметы на 5 тыс. строк — одна волна запросов вместо трёх. Страница
// вернулась полной на последнем месте (строк больше, чем записано) — дочитывается хвост.
const ROW_PAGE = 1000
const ROW_CONCURRENCY = 6
export async function loadRows(estimateId, rowCount = null, columns = ROW_COLUMNS) {
  const page = (from) => db.from('kp_estimate_rows').select(columns).eq('estimate_id', estimateId)
    .order('row_no', { ascending: true }).range(from, from + ROW_PAGE - 1).then(check)
  if (!Number.isFinite(Number(rowCount)) || Number(rowCount) <= 0) {
    return fetchAllRowsParallel((from, to, withCount) => db.from('kp_estimate_rows')
      .select(columns, withCount ? { count: 'exact' } : undefined)
      .eq('estimate_id', estimateId).order('row_no', { ascending: true }).range(from, to))
  }
  const pages = []
  const count = Math.max(1, Math.ceil(Number(rowCount) / ROW_PAGE))
  let next = 0
  const worker = async () => {
    while (next < count) {
      const i = next++
      pages[i] = (await page(i * ROW_PAGE)) || []
    }
  }
  await Promise.all(Array.from({ length: Math.min(ROW_CONCURRENCY, count) }, worker))
  for (let i = count; pages[i - 1]?.length === ROW_PAGE; i++) pages[i] = (await page(i * ROW_PAGE)) || []
  return pages.flat()
}

// Ключи строк (для окна новой версии — сколько отметок перейдёт — и окна цен по документу): Map(id → row_key).
export async function loadRowKeys(estimateId, rowCount = null) {
  const list = await loadRows(estimateId, rowCount, 'id, row_no, row_key')
  return new Map(list.map((r) => [r.id, r.row_key]))
}

// Состав всех строк — только для выгрузки в Excel (09.12.2026: прямые затраты вложенными строками под позициями КП):
// Map(id → ресурсы) или null, если поля ещё нет (база раньше 20270309). В общую загрузку таблицы не входит.
export async function loadAllDetails(estimateId, rowCount = null) {
  try {
    const list = await loadRows(estimateId, rowCount, 'id, row_no, details')
    return new Map(list.filter((r) => Array.isArray(r.details) && r.details.length).map((r) => [r.id, r.details]))
  } catch (e) {
    if (isMissingColumn(e)) return null
    throw e
  }
}

// Состав строки (ресурсы прямых затрат, миграция 20270309): { details, missing }. Поля ещё нет — missing.
export async function loadRowDetails(rowId) {
  const { data, error } = await db.from('kp_estimate_rows').select('id, details').eq('id', rowId).limit(1)
  if (error) {
    if (isMissingColumn(error)) return { details: null, missing: true }
    throw error
  }
  return { details: data?.[0]?.details || null, missing: false }
}
export const isMissingColumn = (error) => ['42703', 'PGRST204'].includes(error?.code)
  || /column .*(details|amount).* does not exist|could not find the '(details|amount)' column/i.test(String(error?.message || ''))

// Запрос распределений: нет поля amount (база раньше 20270314) — тот же запрос без него, дальше — без него.
async function withAllocColumns(run) {
  try {
    return await run(allocColumns())
  } catch (e) {
    if (!amountColumn || !isMissingColumn(e)) throw e
    amountColumn = false
    return run(allocColumns())
  }
}

export const loadMarks = (estimateId) => fetchAllRows((from, to) => db.from('kp_estimate_marks')
  .select(MARK_COLUMNS).eq('estimate_id', estimateId).order('id', { ascending: true }).range(from, to))

export const loadAllocations = (estimateId) => withAllocColumns((cols) => fetchAllRows((from, to) => db.from('kp_estimate_allocations')
  .select(cols).eq('estimate_id', estimateId).order('created_at', { ascending: true }).order('id', { ascending: true }).range(from, to)))

// Отметки и распределения строк — после правки коллеги (по истории).
export async function reloadForRows(rowIds) {
  const marks = []
  const allocs = []
  for (const part of chunkList([...new Set(rowIds)], 100)) {
    const [m, a] = await Promise.all([
      db.from('kp_estimate_marks').select(MARK_COLUMNS).in('row_id', part),
      withAllocColumns(async (cols) => check(await db.from('kp_estimate_allocations').select(cols).in('row_id', part)
        .order('created_at', { ascending: true }).order('id', { ascending: true }))),
    ])
    marks.push(...check(m) || [])
    allocs.push(...a || [])
  }
  return { marks, allocs }
}

// Последняя запись истории — с неё начинается слежение за правками коллег.
export async function loadLatestLogId(estimateId) {
  const data = check(await db.from('kp_estimate_log').select('id').eq('estimate_id', estimateId).order('id', { ascending: false }).limit(1))
  return data?.[0]?.id || 0
}

// Новые записи истории (правки коллег) — строки, которые нужно перечитать.
export async function loadLogSince(estimateId, afterId) {
  return check(await db.from('kp_estimate_log').select(LOG_COLUMNS).eq('estimate_id', estimateId).gt('id', afterId)
    .order('id', { ascending: true }).limit(500)) || []
}

// История: по смете или по строке, порциями от новых к старым.
export async function loadLog(estimateId, { rowId = null, beforeId = null, limit = 100 } = {}) {
  let q = db.from('kp_estimate_log').select(LOG_COLUMNS).eq('estimate_id', estimateId)
  if (rowId) q = q.eq('row_id', rowId)
  if (beforeId) q = q.lt('id', beforeId)
  return check(await q.order('id', { ascending: false }).limit(limit)) || []
}

// ── Запись отметок и распределений ──────────────────────────────────────────
// Отметка: правка — только если версия строки та же (иначе коллега успел раньше: { conflict: true }).
export async function saveMark({ estimateId, objectId, rowId, mark, patch }) {
  if (mark?.id) {
    const { data, error } = await db.from('kp_estimate_marks').update(patch)
      .eq('id', mark.id).eq('row_version', mark.row_version).select(MARK_COLUMNS)
    if (error) throw error
    if (!data?.length) return { conflict: true }
    return { mark: data[0] }
  }
  const { data, error } = await db.from('kp_estimate_marks')
    .insert({ estimate_id: estimateId, object_id: objectId, row_id: rowId, ...patch }).select(MARK_COLUMNS)
  if (error) {
    if (error.code === '23505') return { conflict: true }
    throw error
  }
  return { mark: data?.[0] }
}

export async function fetchMark(rowId) {
  const data = check(await db.from('kp_estimate_marks').select(MARK_COLUMNS).eq('row_id', rowId).limit(1))
  return data?.[0] || null
}

// Ошибка «суммой нельзя»: в базе нет поля amount (раньше 20270314).
export const NO_AMOUNT = 'kp_alloc_no_amount'
const noAmountError = () => Object.assign(new Error('Распределение суммой без объёма заработает после обновления базы (миграция 20270314). Пока укажите объём.'), { code: NO_AMOUNT })
const hasAmount = (a) => a && a.amount !== null && a.amount !== undefined
// Без поля в базе ключа amount в записи быть не должно и пустым: PostgREST отклонит всю порцию (PGRST204), и объёмом тоже
// ничего не запишется (так у «забрано» файла: объёмные записи идут с amount: null).
const withoutAmount = (a) => {
  const out = { ...a }
  delete out.amount
  return out
}

export async function insertAllocations(estimateId, objectId, items) {
  if (!amountColumn && items.some(hasAmount)) throw noAmountError()
  const out = []
  // Набор полей у всех записей порции один: запись объёмом — amount: null (как details у строк).
  const shape = (a) => (!amountColumn ? withoutAmount(a) : items.some(hasAmount) ? { amount: null, ...a } : a)
  for (const part of chunkList(items, 200)) {
    const res = await db.from('kp_estimate_allocations')
      .insert(part.map((a) => ({ estimate_id: estimateId, object_id: objectId, ...shape(a) }))).select(allocColumns())
    if (res.error && amountColumn && isMissingColumn(res.error)) {
      amountColumn = false
      if (items.some(hasAmount)) throw noAmountError()
      out.push(...(check(await db.from('kp_estimate_allocations')
        .insert(part.map((a) => ({ estimate_id: estimateId, object_id: objectId, ...withoutAmount(a) }))).select(allocColumns())) || []))
      continue
    }
    out.push(...(check(res) || []))
  }
  return out
}

export async function updateAllocation(alloc, patch) {
  if (!amountColumn && hasAmount(patch)) throw noAmountError()
  const { data, error } = await db.from('kp_estimate_allocations').update(amountColumn ? patch : withoutAmount(patch))
    .eq('id', alloc.id).eq('row_version', alloc.row_version).select(allocColumns())
  if (error) throw error
  if (!data?.length) return { conflict: true }
  return { allocation: data[0] }
}

export async function deleteAllocation(id) {
  check(await db.from('kp_estimate_allocations').delete().eq('id', id))
}

// ── Загрузка новой версии документа ─────────────────────────────────────────
// Черновик → строки порциями → исходные файлы → действующая (kp_estimate_activate переносит отметки прежней).
export async function uploadEstimate({ objectId, built, files, onProgress = () => {} }) {
  const { rows, meta } = built
  const estimate = check(await db.from('kp_estimates').insert({
    object_id: objectId, status: 'draft', title: meta.title || '',
    kp_file_name: files.kp?.name || null, pz_file_name: files.pz?.name || null, meta, row_count: rows.length,
  }).select(ESTIMATE_COLUMNS).single())
  let detailsSkipped = false
  try {
    let done = 0
    // Состав позиций (details) — с миграцией 20270309; база раньше неё — строки пишутся без состава (смета рабочая, окно
    // строки скажет, что состав появится после обновления базы и повторной загрузки).
    const withoutDetails = (r) => { const out = { ...r }; delete out.details; return out }
    const insertPart = async (part) => {
      const payload = (list) => list.map((r) => ({ ...r, estimate_id: estimate.id, object_id: objectId }))
      const withDetails = !detailsSkipped && part.some((r) => r.details)
      // Набор столбцов у всех строк порции один: строка без состава — details: null.
      const res = await db.from('kp_estimate_rows').insert(payload(withDetails ? part.map((r) => ({ details: null, ...r })) : part.map(withoutDetails)))
      if (res.error && withDetails && isMissingColumn(res.error)) {
        detailsSkipped = true
        check(await db.from('kp_estimate_rows').insert(payload(part.map(withoutDetails))))
      } else check(res)
      done += part.length
      onProgress({ stage: 'rows', done, total: rows.length })
    }
    const parts = rowChunks(rows)
    // Первая порция — одна (узнать, есть ли поле состава), остальные — по ROWS_CONCURRENCY одновременно.
    if (parts.length) await insertPart(parts[0])
    let next = 1
    const worker = async () => { while (next < parts.length) await insertPart(parts[next++]) }
    await Promise.all(Array.from({ length: Math.min(ROWS_CONCURRENCY, Math.max(parts.length - 1, 0)) }, worker))
    // Исходные файлы — к объекту; не загрузились (нет права на файлы, сеть) — смета всё равно рабочая.
    const fileIds = {}
    const fileErrors = []
    for (const kind of ['kp', 'pz']) {
      const file = files[kind]
      if (!file) continue
      // Один файл «КП + план затрат» — сохраняется один раз, обе ссылки на него.
      if (kind === 'pz' && file === files.kp) { if (fileIds.kp_s3_document_id) fileIds.pz_s3_document_id = fileIds.kp_s3_document_id; continue }
      onProgress({ stage: 'file', kind })
      try {
        const doc = await uploadFile({ file, ownerType: 'object', ownerId: objectId, category: `kp_estimate_${kind}`, notes: `Смета КП / ПЗ: ${meta.title || ''}`.trim() })
        if (doc?.id) fileIds[`${kind}_s3_document_id`] = doc.id
      } catch (e) {
        fileErrors.push(`${file.name}: ${e.message || e}`)
      }
    }
    if (Object.keys(fileIds).length) check(await db.from('kp_estimates').update(fileIds).eq('id', estimate.id))
    onProgress({ stage: 'activate' })
    const { data: transfer, error } = await db.rpc('kp_estimate_activate', { p_estimate: estimate.id })
    if (error) throw error
    return { estimate: { ...estimate, ...fileIds, status: 'active' }, transfer, fileErrors, detailsSkipped }
  } catch (e) {
    // Сбой посреди загрузки — черновик убираем (строки уходят с ним), прежняя версия остаётся действующей.
    await db.from('kp_estimates').delete().eq('id', estimate.id).eq('status', 'draft')
    throw e
  }
}

export async function deleteEstimate(estimateId) {
  const data = check(await db.from('kp_estimates').delete().eq('id', estimateId).select('id'))
  if (!data?.length) throw new Error('Смету удалить нельзя: действующую и прежние удаляет только администратор')
}

// Строки прежней версии с оставшимися отметками и распределениями (позиций нет в новом файле).
export async function loadLeftovers(estimateId) {
  const [marks, allocs] = await Promise.all([loadMarks(estimateId), loadAllocations(estimateId)])
  const ids = [...new Set([...marks.map((m) => m.row_id), ...allocs.map((a) => a.row_id)])]
  const rows = []
  for (const part of chunkList(ids, 100)) rows.push(...(check(await db.from('kp_estimate_rows').select(ROW_FULL_COLUMNS).in('id', part)) || []))
  return { rows, marks, allocs }
}

// ── Цены, изменённые администратором (миграция 20270308) ────────────────────
// Читают все, кто видит смету; пишут только функции базы kp_estimate_price_apply / kp_estimate_price_reset (администратор).
export const PRICE_COLUMNS = 'id, estimate_id, row_id, unit_price, unit_materials, unit_works, total, doc_qty, source, doc_id, note, row_version, updated_at, updated_by, updated_by_name'
export const PRICE_DOC_COLUMNS = 'id, estimate_id, title, stage, summary, applied_by_name, applied_at'
const PRICE_CHUNK = 1500

// { prices: [...], docs: [...], missing } — missing: таблиц цен ещё нет (база раньше 20270308), смета работает как раньше.
export async function loadPrices(estimateId) {
  try {
    const [prices, docs] = await Promise.all([
      fetchAllRows((from, to) => db.from('kp_estimate_prices').select(PRICE_COLUMNS).eq('estimate_id', estimateId).order('id', { ascending: true }).range(from, to)),
      db.from('kp_estimate_price_docs').select(PRICE_DOC_COLUMNS).eq('estimate_id', estimateId)
        .order('applied_at', { ascending: false }).order('id', { ascending: true }).limit(100).then(check),
    ])
    return { prices, docs: docs || [], missing: false }
  } catch (e) {
    if (isMissingTable(e)) return { prices: [], docs: [], missing: true }
    throw e
  }
}

// Записать цены (одна правка вручную или строки документа порциями): doc — { title, stage, summary } или null (вручную).
// Ответ: { doc_id, applied, same, conflicts: [row_id], skipped: [row_id], volumes }.
export async function applyPrices(estimateId, doc, items, onProgress = () => {}) {
  const total = { doc_id: null, applied: 0, same: 0, conflicts: [], skipped: [], volumes: 0 }
  const parts = chunkList(items, PRICE_CHUNK)
  let done = 0
  for (const part of parts.length ? parts : [[]]) {
    const pDoc = doc ? (total.doc_id ? { id: total.doc_id } : doc) : null
    const { data, error } = await db.rpc('kp_estimate_price_apply', { p_estimate: estimateId, p_doc: pDoc, p_items: part })
    if (error) throw error
    total.doc_id = total.doc_id || data?.doc_id || null
    total.applied += data?.applied || 0
    total.same += data?.same || 0
    total.volumes += data?.volumes || 0
    total.conflicts.push(...(data?.conflicts || []))
    total.skipped.push(...(data?.skipped || []))
    done += part.length
    onProgress(done, items.length)
  }
  return total
}

export async function resetPrices(estimateId, rowIds) {
  let n = 0
  for (const part of chunkList([...new Set(rowIds)], PRICE_CHUNK)) {
    const { data, error } = await db.rpc('kp_estimate_price_reset', { p_estimate: estimateId, p_row_ids: part })
    if (error) throw error
    n += Number(data) || 0
  }
  return n
}

// ── Справочники для распределения (только с правом правки сметы) ─────────────
// Тендеры объекта, контрагенты и победители тендеров: в окне строки выбрали тендер — подрядчиком встаёт победитель.
export async function loadPickers(objectId) {
  const settle = async (p) => { try { return await p } catch { return [] } }
  const [tenders, counterparties] = await Promise.all([
    settle(fetchAllRows((from, to) => db.from('tenders')
      .select('id, object_id, public_tender_number, parent_tender_id, work_description, status, deleted_at')
      .eq('object_id', objectId).order('public_tender_number', { ascending: false }).order('id', { ascending: true }).range(from, to))),
    settle(fetchAllRows((from, to) => db.from('counterparties')
      .select('id, name, inn, status, deleted_at').order('name', { ascending: true }).order('id', { ascending: true }).range(from, to))),
  ])
  const liveTenders = tenders.filter((t) => !t.deleted_at && !t.parent_tender_id)
  const winners = []
  for (const part of chunkList(liveTenders.map((t) => t.id), 100)) {
    winners.push(...await settle(db.from('tender_winners').select('tender_id, counterparty_id').in('tender_id', part).then(check)))
  }
  return { tenders: liveTenders, counterparties: counterparties.filter((c) => !c.deleted_at), winners }
}

// Исходные файлы версии (для «Скачать»): строки s3_documents по id.
export async function loadSourceFiles(ids) {
  const list = (ids || []).filter(Boolean)
  if (!list.length) return []
  return check(await db.from('s3_documents').select('id, s3_key, file_name').in('id', list)) || []
}
