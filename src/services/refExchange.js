// Обмен справочников («Администрирование» → «Обмен справочников»): всё общение с сервером — чтение текущих данных справочников и
// справочников ссылок, запись загрузки, отмена, журнал, файл книги. Только через src/api/ (db); окна — components/admin/RefExchange*.
// Функции базы и журнал — migration/yandex/20270316_ref_exchange.sql (только база Яндекса): на прежнем портале их нет, чтение для
// выгрузки и шаблон работают, запись — нет (плашка «Загрузка доступна только в новом портале»).
// Логика разбора, плана и текстов ошибок — src/utils/refExchange/*; здесь ничего не решается, только запросы.
import { db } from '../api'
import { uploadFile, deleteDocument } from './s3'
import { fetchAllRows, fetchAllRowsParallel } from '../utils/fetchAllRows'
import { explainServerError, isMissingRefExchange } from '../utils/refExchange/errors'
import { chunkList } from '../utils/inChunks'
import { schemaOf } from '../utils/refExchange/schemas'

export { isMissingRefExchange }

export const IMPORTS_TABLE = 'ref_exchange_imports'
export const FILE_CATEGORY = 'ref_exchange'
export const JOURNAL_PAGE = 20

// Ошибка с разобранным ответом сервера: .kind (legacy | forbidden | row | stale | …), .fileRow, .legacy.
export class RefExchangeError extends Error {
  constructor(info, cause = null) {
    super(info.text)
    this.name = 'RefExchangeError'
    this.kind = info.kind
    this.fileRow = info.fileRow ?? null
    this.legacy = info.kind === 'legacy'
    this.cause = cause
  }
}
const fail = (err, opts) => { throw new RefExchangeError(explainServerError(err, opts), err) }

// ── Чтение справочников ───────────────────────────────────────────────────────────────────────────────
// Все строки таблицы постранично (потолок PostgREST — 1000 за запрос; порядок — с id в конце, страницы склеиваются по номеру).
const readAll = (table, cols, tune = (q) => q) => fetchAllRowsParallel((from, to, withCount) => tune(
  db.from(table).select(cols, withCount ? { count: 'exact' } : undefined),
).order('id', { ascending: true }).range(from, to))

const isMissingColumn = (e) => ['42703', 'PGRST204'].includes(String(e?.code || ''))

// Какие справочники ссылок нужны виду: подписи выгрузки, распознавание ячеек, предупреждения плана.
const REF_NEEDS = {
  kp_rates: ['counterparties', 'objects', 'tenders'],
  supply_rates: ['objects', 'tenders'],
  counterparties: ['workTypes'],
  objects: ['tenders'],
}

const REF_READERS = {
  // Удалённые тоже: подпись у неизменённой ячейки и «похожие» (с пометкой «удалён»).
  counterparties: () => readAll('counterparties', 'id, name, inn, deleted_at'),
  objects: () => readAll('objects', 'id, name'),
  // Все тендеры, с удалёнными: у удалённых подписи остаются, в кандидаты они не входят (utils/refExchange/refs.js).
  tenders: () => readAll('tenders', 'id, public_tender_number, work_description, object_id, tender_type, deleted_at'),
  workTypes: () => readAll('work_types', 'id, name'),
}

// Текущие строки вида — так, как их прочитал бы шлюз (столбцы отслеживаемых полей и служебные).
const SUPPLY_BASE_COLS = 'id, source_type, source_name, item_name, unit, price, tender_id, object_id, tender_desc, object_name, rate_date'
const currentColumns = (kind) => {
  const tracked = schemaOf(kind).tracked
  if (kind === 'kp_rates') return ['id', ...tracked].join(', ')
  if (kind === 'counterparties') return ['id', ...tracked, 'deleted_at'].join(', ')
  if (kind === 'supply_rates') return ['id', 'source_type', ...tracked, 'object_name', 'tender_desc'].join(', ')
  return ['id', ...tracked].join(', ')
}

// Строки справочника для выгрузки и предпросмотра. Цены СУ-10 — только загруженные из файла (source_type = 'supply_import').
export async function loadRefCurrent(kind) {
  try {
    if (kind === 'kp_rates') return await readAll('kp_manual_rates', currentColumns(kind))
    if (kind === 'counterparties') return await readAll('counterparties', currentColumns(kind))
    if (kind === 'objects') return await readAll('objects', currentColumns(kind))
    if (kind === 'supply_rates') {
      const read = (cols) => readAll('supply_rates_registry', cols, (q) => q.eq('source_type', 'supply_import'))
      try {
        return await read(currentColumns(kind))
      } catch (e) {
        // Прежнее представление без подробностей загрузки (миграции 20270227 / 20270306 не применены): основные поля.
        if (!isMissingColumn(e)) throw e
        return await read(SUPPLY_BASE_COLS)
      }
    }
  } catch (e) {
    throw new Error(`Справочник не прочитан: ${e?.message || e}`)
  }
  throw new Error(`Неизвестный справочник: ${kind}`)
}

// Справочники ссылок вида: { counterparties, objects, tenders, workTypes } (ненужные — пустые).
export async function loadRefRefs(kind, current = null) {
  const need = REF_NEEDS[kind] || []
  const refs = { counterparties: [], objects: [], tenders: [], workTypes: [] }
  // Свои же строки справочника — это и справочник ссылок на себя: второй раз не читаем.
  if (kind === 'counterparties' && current) {
    refs.counterparties = current.map((r) => ({ id: r.id, name: r.name, inn: r.inn, deleted_at: r.deleted_at }))
  }
  if (kind === 'objects' && current) refs.objects = current.map((r) => ({ id: r.id, name: r.name }))
  try {
    const parts = await Promise.all(need.map((name) => REF_READERS[name]()))
    need.forEach((name, i) => { refs[name] = parts[i] })
  } catch (e) {
    throw new Error(`Справочники ссылок не прочитаны: ${e?.message || e}`)
  }
  return refs
}

// Число действующих (не заблокированных) учёток по контрагентам: { id контрагента: число } — для предупреждения о переводе в
// «Чёрный список» (триггер закрывает все учётки подрядчика и дублей с тем же ИНН). Читает администратор: user_roles ему
// доступна через шлюз целиком. Не прочиталось — null: предупреждение будет без числа.
export async function loadContractorAccountCounts() {
  try {
    const rows = await fetchAllRows((from, to) => db.from('user_roles').select('id, counterparty_id, is_blocked')
      .not('counterparty_id', 'is', null).order('id', { ascending: true }).range(from, to))
    const counts = {}
    for (const r of rows) if (r.counterparty_id && !r.is_blocked) counts[r.counterparty_id] = (counts[r.counterparty_id] || 0) + 1
    return counts
  } catch {
    return null
  }
}

// Всё для предпросмотра и выгрузки одним вызовом: { current, refs, accountCounts }. Число учёток нужно только предпросмотру
// контрагентов (accounts: false — выгрузке оно не нужно).
export async function loadRefContext(kind, { accounts = true } = {}) {
  const current = await loadRefCurrent(kind)
  const [refs, accountCounts] = await Promise.all([
    loadRefRefs(kind, current),
    kind === 'counterparties' && accounts ? loadContractorAccountCounts() : Promise.resolve(null),
  ])
  return { current, refs, accountCounts }
}

// Число записей справочника, доступных для обмена (на карточке): null — не прочиталось.
export async function loadRefCounts() {
  const count = async (table, tune = (q) => q) => {
    try {
      const { count: n, error } = await tune(db.from(table).select('id', { count: 'exact', head: true }))
      return error ? null : n
    } catch {
      return null
    }
  }
  const [kp, supply, cps, objs] = await Promise.all([
    count('kp_manual_rates'),
    count('supply_rates_registry', (q) => q.eq('source_type', 'supply_import')),
    count('counterparties', (q) => q.is('deleted_at', null)),
    count('objects'),
  ])
  return { kp_rates: kp, supply_rates: supply, counterparties: cps, objects: objs }
}

// ── Запись, отмена, файл ──────────────────────────────────────────────────────────────────────────────
// payload — plan.payload (utils/refExchange/plan.js): { rpcArgs: { p_kind, p_file, p_rows }, rowNos }.
// operationId — uuid попытки «Записать» для этого плана: один и тот же при повторе после обрыва связи (p_file.operation_id) —
// сервер на повтор отвечает прежним ответом и вторую загрузку не пишет.
// Ответ: { import_id, added, updated, unchanged }. Ошибка — RefExchangeError (.kind, .fileRow); kind 'network' — неизвестно,
// выполнилась ли запись (повтор с тем же operationId безопасен).
export async function applyImport(payload, operationId) {
  const args = { ...payload.rpcArgs, p_file: { ...payload.rpcArgs.p_file, operation_id: operationId } }
  const { data, error, status } = await db.rpc('ref_exchange_apply', args)
  if (error) fail(error, { payload, action: 'apply', status })
  return data
}

// Отмена загрузки целиком: { ok: true, removed, restored, already_gone } | { ok: false, conflicts: [{ row_id, reason }] }.
export async function revertImport(importId) {
  const { data, error, status } = await db.rpc('ref_exchange_revert', { p_import: importId })
  if (error) fail(error, { action: 'revert', status })
  return data
}

// Книга загруженного файла — в журнал: файл → s3_documents (общий, владелец — строка журнала, категория ref_exchange), затем
// привязка. Не вышло — загрузка остаётся записанной, в журнале «файл не сохранён»; ответ { ok: false, error } (не исключение).
export async function attachImportFile(importId, file) {
  let doc = null
  try {
    doc = await uploadFile({ file, ownerType: 'general', ownerId: importId, category: FILE_CATEGORY })
    const { error } = await db.rpc('ref_exchange_attach_file', { p_import: importId, p_doc: doc.id })
    if (error) fail(error, { action: 'attach' })
    return { ok: true, documentId: doc.id }
  } catch (e) {
    // Файл без привязки — сирота: убираем, не мешая итогу (лучшее усилие).
    if (doc) await deleteDocument(doc).catch(() => {})
    return { ok: false, error: e?.message || String(e) }
  }
}

// Журнал загрузок, последние сначала. offset — сколько уже показано; hasMore — есть ли ещё. Нет таблицы — RefExchangeError (.legacy).
export async function loadImports(offset = 0, limit = JOURNAL_PAGE) {
  const { data, error } = await db.from(IMPORTS_TABLE).select('*')
    .order('created_at', { ascending: false }).order('id', { ascending: false }).range(offset, offset + limit)
  if (error) {
    if (isMissingRefExchange(error)) fail(error, { action: 'journal' })
    throw new Error(`Журнал не прочитан: ${error.message || error}`)
  }
  const rows = data || []
  return { rows: rows.slice(0, limit), hasMore: rows.length > limit }
}

// Строка файла книги (s3_documents) для скачивания: { id, file_name, s3_key } | null — файла нет.
export async function loadImportDocument(documentId) {
  if (!documentId) return null
  const { data, error } = await db.from('s3_documents').select('id, file_name, s3_key').eq('id', documentId).maybeSingle()
  if (error) throw new Error(`Файл не найден: ${error.message || error}`)
  return data
}

// Названия записей по кодам — для перечня конфликтов отмены (код сам по себе ничего не говорит). Берутся из справочника вида: цены — наименование,
// контрагенты и объекты — название; удалённой записи в справочнике нет — её покажут по коду. Ответ — Map «код (строчными) → название»;
// не прочиталось — пустая (перечень остаётся с кодами). Коды — порциями (длинный .in() не проходит через шлюз).
const TITLE_SOURCES = {
  kp_rates: ['kp_manual_rates', 'item_name'],
  supply_rates: ['supply_rates_registry', 'item_name'],
  counterparties: ['counterparties', 'name'],
  objects: ['objects', 'name'],
}
export async function loadRecordTitles(kind, codes) {
  const out = new Map()
  const source = TITLE_SOURCES[kind]
  const unique = [...new Set((codes || []).map((c) => String(c || '').toLowerCase()).filter(Boolean))]
  if (!source || !unique.length) return out
  const [table, col] = source
  try {
    for (const part of chunkList(unique)) {
      const { data, error } = await db.from(table).select(`id, ${col}`).in('id', part)
      if (error) throw error
      for (const r of data || []) if (r[col]) out.set(String(r.id).toLowerCase(), String(r[col]))
    }
  } catch {
    return new Map()
  }
  return out
}
