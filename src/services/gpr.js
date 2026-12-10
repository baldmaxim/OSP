// Вкладка «ГПР» карточки объекта — запросы к базе (миграция 20270313, только база Яндекса). Таблицы: gpr_revisions (редакции
// графика ДГП), gpr_revision_sheets (листы подписанного приложения файлами), gpr_rows (строки), gpr_contracts и gpr_stages
// (договоры подряда и их этапы). Читаются через шлюз (db.from), пишутся только семью служебными функциями (db.rpc): прямой
// записи нет ни у кого. Правила показа — components/gpr/gprModel.js, окна — components/gpr/.
//
// Формы данных (то, что отдают загрузчики; поля — как в таблицах)
//   loadGprInfo(objectId)            → { revisions: [строка gpr_revisions без changes и source_lines, по убыванию номера], active, missing }
//   loadSourceLines(id)              → { '<строка MD>': 'текст' }  (до 300 строк);  loadRevisionChanges(id) → [изменение] (до 5000 записей)
//   loadRows(revisionId)             → [строка gpr_rows без md_text по sort_no, id]; loadRowsFull — со всеми столбцами (выгрузка Excel)
//   loadRowMdText(rowId)             → 'текст строки MD' | null
//   loadSheets([revisionId])         → Map<revisionId, [{ id, revision_id, page, s3_document_id, file_name }]>
//   loadContracts(objectId)          → [{ ...gpr_contracts, number, date, counterparty, state, stages: [gpr_stages] }]; state — по
//                                       gpr_contract_states: 'active' | 'deleted' | 'moved' | 'missing' | null (функции нет — не показываем отметок)
//   resolveDocumentFile(objectId, documentId) → { document, file, mdFile } — документ карточки, его подписанный файл и файл .md
//                                       (читаются при открытии: замена файла в карточке не ломает ссылку; удалён — document: null)
//   loadFilesByIds([id])             → [строка s3_documents] (недоступные или удалённые файлы в ответ не попадают)
// Запись (этап 3в) — обёртки importGraph / reviseDates / saveContract / setSource / deleteContract / deleteGraph: возвращают ответ
// функции, при отказе бросают GprError (message — русский текст; key — машинный ключ; code — GP403/GP404/GP409/GP422; hint).
import { db } from '../api'
import { fetchAllRows } from '../utils/fetchAllRows'
import { chunkList } from '../utils/inChunks'
import { GPR_MISSING_TEXT, GprError, gprError, gprErrorInfo, gprErrorText, isDefiniteRefusal, isMissingColumn, isMissingTable } from './gprErrors'

// Ошибки функций и признак «таблиц нет» — services/gprErrors.js (без доступа к серверу: проверяется в node).
export { GPR_MISSING_TEXT, GprError, gprError, gprErrorInfo, gprErrorText, isDefiniteRefusal, isMissingTable }

// ———— Столбцы ————

// Список редакций — без перечня изменений и строк MD (читаются отдельно: loadSourceLines, loadRevisionChanges).
export const REVISION_COLUMNS = 'id, object_id, revision_no, status, title, contract_no, contract_date, basis_label, basis_document_id, basis_number, basis_date, format, source_document_id, source_label, source_number, source_date, sheet_mode, first_page, fingerprint, source_fingerprint, row_count, milestones, replaced_revision_id, created_by_name, created_at'
// Строки для шкалы — без текста строки MD (до 4000 знаков на строку): он читается окном работы (loadRowMdText).
export const ROW_COLUMNS = 'id, revision_id, row_key, source_id, parent_key, sort_no, pos_no, code, work_type, name, start_date, end_date, kind, sheet, md_line, name_clarified, sheet_revision_id, changed_revision_id'
export const ROW_FULL_COLUMNS = `${ROW_COLUMNS}, md_text`
export const SHEET_COLUMNS = 'id, revision_id, page, s3_document_id, file_name'
export const CONTRACT_COLUMNS = 'id, object_id, contract_id, counterparty_id, contract_number, contract_date, counterparty_name, basis_document_id, basis_s3_document_id, basis_label, basis_note, row_version, created_by_name, created_at, updated_by_name, updated_at'
export const STAGE_COLUMNS = 'id, gpr_contract_id, name, start_date, end_date, row_key, sort_no'
export const FILE_COLUMNS = 'id, s3_key, file_name, mime_type, size_bytes, owner_type, owner_id'
const DOC_COLUMNS = 'id, object_id, document_type, name, document_number, document_date, signed_s3_document_id'

function check({ data, error }) {
  if (error) throw error
  return data
}

// ———— Чтение ————

// Редакции объекта и действующая. Таблиц нет — { missing: true } (на вкладке — подсказка «ГПР ведётся на tender.su10.ru»).
export async function loadGprInfo(objectId) {
  const { data, error } = await db.from('gpr_revisions').select(REVISION_COLUMNS)
    .eq('object_id', objectId).order('revision_no', { ascending: false }).order('id', { ascending: true }).range(0, 199)
  if (error) {
    if (isMissingTable(error)) return { revisions: [], active: null, missing: true }
    throw error
  }
  const revisions = data || []
  return { revisions, active: revisions.find((r) => r.status === 'active') || null, missing: false }
}

// Строки MD договора-основания одной редакции ({ '314': 'текст' }) и её перечень изменений (gpr_revisions.changes) — отдельными запросами:
// первые нужны при открытии вкладки, второй (до 5000 записей) — только окну «История редакций».
export async function loadSourceLines(revisionId) {
  const data = check(await db.from('gpr_revisions').select('id, source_lines').eq('id', revisionId).limit(1))
  return data?.[0]?.source_lines || {}
}
export async function loadRevisionChanges(revisionId) {
  const data = check(await db.from('gpr_revisions').select('id, changes').eq('id', revisionId).limit(1))
  return Array.isArray(data?.[0]?.changes) ? data[0].changes : []
}

// Строки редакции: их может быть больше 1000 — постранично, порядок sort_no, id.
export const loadRows = (revisionId, columns = ROW_COLUMNS) => fetchAllRows((from, to) => db.from('gpr_rows')
  .select(columns).eq('revision_id', revisionId).order('sort_no', { ascending: true }).order('id', { ascending: true }).range(from, to))
export const loadRowsFull = (revisionId) => loadRows(revisionId, ROW_FULL_COLUMNS)

export async function loadRowMdText(rowId) {
  const data = check(await db.from('gpr_rows').select('id, md_text').eq('id', rowId).limit(1))
  return data?.[0]?.md_text ?? null
}

// Листы подписанного приложения отдельными файлами: Map<revisionId, [лист по возрастанию страницы]>. До 500 листов на редакцию, поэтому
// каждая порция id редакций читается постранично (порядок revision_id, page, id).
export async function loadSheets(revisionIds) {
  const out = new Map()
  for (const part of chunkList([...new Set((revisionIds || []).filter(Boolean))])) {
    const sheets = await fetchAllRows((from, to) => db.from('gpr_revision_sheets').select(SHEET_COLUMNS).in('revision_id', part)
      .order('revision_id', { ascending: true }).order('page', { ascending: true }).order('id', { ascending: true }).range(from, to))
    for (const s of sheets) {
      if (!out.has(s.revision_id)) out.set(s.revision_id, [])
      out.get(s.revision_id).push(s)
    }
  }
  return out
}

// Состояние договоров ГПР в реестре и свежие подписи (только активные берут их из реестра, остальные — слепок).
export async function loadContractStates(objectId) {
  const { data, error } = await db.rpc('gpr_contract_states', { p_object: objectId })
  if (error) throw error
  return data || []
}

// Договоры подряда графика объекта с этапами и состоянием. Функции состояний нет или она отказала — слепки без отметок (state: null).
export async function loadContracts(objectId) {
  const [contracts, stages, states] = await Promise.all([
    fetchAllRows((from, to) => db.from('gpr_contracts').select(CONTRACT_COLUMNS).eq('object_id', objectId)
      .order('created_at', { ascending: true }).order('id', { ascending: true }).range(from, to)),
    fetchAllRows((from, to) => db.from('gpr_stages').select(STAGE_COLUMNS).eq('object_id', objectId)
      .order('sort_no', { ascending: true }).order('id', { ascending: true }).range(from, to)),
    loadContractStates(objectId).catch(() => null),
  ])
  const stateOf = new Map((states || []).map((s) => [s.gpr_contract_id, s]))
  const stagesOf = new Map()
  for (const s of stages) {
    if (!stagesOf.has(s.gpr_contract_id)) stagesOf.set(s.gpr_contract_id, [])
    stagesOf.get(s.gpr_contract_id).push(s)
  }
  return contracts.map((c) => {
    const st = stateOf.get(c.id)
    return {
      ...c,
      number: st ? st.number : c.contract_number,
      date: st ? st.date : c.contract_date,
      counterparty: st ? st.counterparty : c.counterparty_name,
      state: st?.state ?? null,
      stages: stagesOf.get(c.id) || [],
    }
  })
}

// Файлы по id (длинный список — порциями). Нет права читать файл (например, файл договора без права «Договоры») или файл удалён — в ответ не попадает.
export async function loadFilesByIds(ids) {
  const out = []
  for (const part of chunkList([...new Set((ids || []).filter(Boolean))])) {
    out.push(...(check(await db.from('s3_documents').select(FILE_COLUMNS).in('id', part)) || []))
  }
  return out
}

// Документ карточки объекта и его файлы — на момент открытия. Документ удалён (или не этого объекта) — document: null.
// Подписанного файла нет (удалён, не загружен) — file: null. mdFile — файл .md документа (миграция 20261202; её нет — null).
export async function resolveDocumentFile(objectId, documentId) {
  if (!documentId) return { document: null, file: null, mdFile: null }
  let withMd = true
  let res = await db.from('object_documents').select(`${DOC_COLUMNS}, md_s3_document_id`).eq('id', documentId).eq('object_id', objectId).limit(1)
  if (res.error && isMissingColumn(res.error)) {
    withMd = false
    res = await db.from('object_documents').select(DOC_COLUMNS).eq('id', documentId).eq('object_id', objectId).limit(1)
  }
  const document = check(res)?.[0] || null
  if (!document) return { document: null, file: null, mdFile: null }
  const ids = [document.signed_s3_document_id, withMd ? document.md_s3_document_id : null].filter(Boolean)
  const files = ids.length ? await loadFilesByIds(ids) : []
  return {
    document,
    file: files.find((f) => f.id === document.signed_s3_document_id) || null,
    mdFile: withMd ? files.find((f) => f.id === document.md_s3_document_id) || null : null,
  }
}

// ———— Запись: семь служебных функций ————
// Общее: p_expected_revision — действующая редакция, открытая на вкладке (null — «графика ещё нет»); не совпала — отказ stale_revision.
// Ответы (jsonb): gpr_import → { created, revision_id, revision_no, rows, matched, added, removed, changed, missing_stages };
// gpr_revise → { created, revision_id, revision_no, rows, changed }; gpr_contract_save → { id, row_version, updated_at, contract_id,
// stages: [{ id, row_key, sort }] }; gpr_source_set → { revision_id, revision_no, rows_affected, changed };
// gpr_contract_delete → { deleted, id, stages }; gpr_delete → { deleted, revisions, rows, contracts, stages }.

async function call(name, args) {
  const { data, error, status } = await db.rpc(name, args)
  if (error) throw gprError(error, status)
  return data
}

// Загрузка графика. Сначала вызывается с basis = null: совпал отпечаток — { created: false } без основания ДС; иначе отказ
// basis_required, и только тогда окно спрашивает ДС. stagesSeen — { count, changed_at } на момент предпросмотра.
export const importGraph = ({ objectId, expectedRevision = null, source, rows, map = null, basis = null, stagesSeen = null }) => call('gpr_import', {
  p_object: objectId, p_expected_revision: expectedRevision, p_source: source, p_rows: rows, p_map: map, p_basis: basis, p_stages_seen: stagesSeen,
})
// Сроки выбранных строк по ДС: basis — id документа-ДС карточки, changes — [{ row_key, start, end }].
export const reviseDates = ({ objectId, expectedRevision, basis, changes }) => call('gpr_revise', {
  p_object: objectId, p_expected_revision: expectedRevision, p_basis: basis, p_changes: changes,
})
// Договор ГПР и его этапы одной транзакцией. id — null у нового; expectedVersion — row_version открытой записи (null у нового);
// contract — { contract_id, basis_document_id, basis_s3_document_id, basis_note }; stages — [{ id?, name, start, end, row_key, sort }].
export const saveContract = ({ objectId, id = null, expectedVersion = null, contract, stages }) => call('gpr_contract_save', {
  p_object: objectId, p_id: id, p_expected_version: expectedVersion, p_contract: contract, p_stages: stages,
})
// Источник листов действующей редакции без новой редакции: source — { source_document_id, sheet_mode, first_page, sheets?, target_revision_id? }.
export const setSource = ({ objectId, expectedRevision, source }) => call('gpr_source_set', {
  p_object: objectId, p_expected_revision: expectedRevision, p_source: source,
})
export const deleteContract = ({ id, expectedVersion }) => call('gpr_contract_delete', { p_id: id, p_expected_version: expectedVersion })
// Удалить график целиком: одну редакцию без договоров — сотрудник с правкой «Объектов», иначе только администратор (admin_only).
export const deleteGraph = ({ objectId, expectedRevision }) => call('gpr_delete', { p_object: objectId, p_expected_revision: expectedRevision })
