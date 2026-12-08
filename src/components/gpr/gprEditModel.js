// Вкладка «ГПР», окна правки (этап 3в): чистые помощники без React и сети (проверяются tests/tender/gpr.test.mjs). Выбор документов
// карточки для листов и ДС, подписи документов, куда встанет новый документ, снимок этапов для p_stages_seen, поиск строки ДГП в редакторе
// договора, проверка этапов перед отправкой, разбор найденных повторов файла.
import { formatDateRu, isIsoDate, normalizeSearch, rowKind, KIND, startOf, endOf, isoToDay } from './gprModel.js'

// ———— Документы карточки (object_documents) ————

const byId = (docs) => new Map((docs || []).map((d) => [d.id, d]))

// Корень дерева приложений: договор или ДС (приложение — по parent_document_id; петля данных не зацикливает).
export function rootDoc(docs, doc) {
  const map = byId(docs)
  let cur = doc
  const seen = new Set()
  while (cur?.parent_document_id && map.has(cur.parent_document_id) && !seen.has(cur.id)) {
    seen.add(cur.id)
    cur = map.get(cur.parent_document_id)
  }
  return cur || null
}

export const hasSignedFile = (doc) => Boolean(doc?.signed_s3_document_id && doc?.signed)

// «Приложение № 3 (Прил. 3) от 01.09.2026»: название, номер и дата — как в слепке подписи базы.
export function docLabel(doc) {
  if (!doc) return ''
  const name = String(doc.name || '').trim()
  const number = String(doc.document_number || '').trim()
  const date = isIsoDate(doc.document_date) ? formatDateRu(doc.document_date) : ''
  const head = name || (doc.document_type === 'additional_agreement' ? 'ДС' : doc.document_type === 'general_contract' ? 'ДГП' : 'Документ')
  // Номер приложения уже сам «Прил. 3» — перед ним «№» не нужен.
  return `${head}${number && !head.includes(number) ? ` ${/^прил/i.test(number) ? '' : '№ '}${number}` : ''}${date ? ` от ${date}` : ''}`
}

const KIND_LABEL = { general_contract: 'ДГП', additional_agreement: 'ДС', attachment: 'Приложение', general_contract_attachment: 'Приложение' }

// Документы для листов: любой документ карточки с подписанным файлом (ДГП, приложение, ДС). Порядок: договор и его приложения, затем ДС.
export function sheetDocChoices(docs) {
  const roots = (docs || []).filter((d) => !d.parent_document_id)
  const rank = (d) => (rootDoc(docs, d)?.document_type === 'general_contract' ? 0 : 1)
  return (docs || []).filter(hasSignedFile)
    .sort((a, b) => rank(a) - rank(b) || roots.indexOf(rootDoc(docs, a)) - roots.indexOf(rootDoc(docs, b)) || (a.parent_document_id ? 1 : 0) - (b.parent_document_id ? 1 : 0))
    .map((d) => ({ doc: d, label: `${KIND_LABEL[d.document_type] || 'Документ'}: ${docLabel(d)}`, signed: d.signed }))
}

// Документы-основания: ДС или приложение к ДС. problem — почему выбрать нельзя (у ДС нет номера или даты: база откажет basis_incomplete).
export function basisDocChoices(docs) {
  return (docs || []).filter((d) => rootDoc(docs, d)?.document_type === 'additional_agreement').map((d) => {
    const root = rootDoc(docs, d)
    const problem = !String(root.document_number || '').trim() || !isIsoDate(root.document_date) ? 'у ДС нет номера или даты' : null
    return { doc: d, label: `${d.parent_document_id ? 'Приложение к ДС' : 'ДС'}: ${docLabel(d)}`, problem }
  })
}

// Номера ДГП карточки (для сверки «график другого объекта?»).
export const contractNumbersOf = (docs) => (docs || []).filter((d) => d.document_type === 'general_contract').map((d) => String(d.document_number || '').trim()).filter(Boolean)

// Куда встаёт новый документ из окна. Листы графика: приложение к ДГП, а если ДГП в карточке нет — сам ДГП. Основание: ДС (тип additional_agreement,
// без родителя; номер и дата обязательны). Результат: { type, parentId, name, number, date } или { error }.
export function newDocPlan(kind, docs, form) {
  const name = String(form.name || '').trim()
  const number = String(form.number || '').trim()
  const date = form.date || null
  if (kind === 'basis') {
    if (!number) return { error: 'Укажите номер ДС' }
    if (!isIsoDate(date)) return { error: 'Укажите дату ДС' }
    return { type: 'additional_agreement', parentId: null, name: name || `ДС № ${number}`, number, date }
  }
  const dgp = (docs || []).filter((d) => d.document_type === 'general_contract').sort((a, b) => (a.order_number || 0) - (b.order_number || 0))[0] || null
  if (dgp) {
    if (!number) return { error: 'Укажите номер приложения' }
    return { type: 'attachment', parentId: dgp.id, name, number, date: null }
  }
  if (!name) return { error: 'Укажите наименование договора (ДГП)' }
  return { type: 'general_contract', parentId: null, name, number: number || null, date }
}

// Подпись «куда встанет» для окна: «Приложение к «Договор генерального подряда»» либо «Договор (ДГП)».
export function newDocTarget(kind, docs) {
  if (kind === 'basis') return 'ДС'
  const dgp = (docs || []).find((d) => d.document_type === 'general_contract')
  return dgp ? `приложение к «${docLabel(dgp)}»` : 'договор (ДГП)'
}

// ———— Листы: нумерация ————

// Наименьший лист графика — подставляется в «первая страница = N».
export const defaultFirstPage = (sheetNumbers) => (sheetNumbers?.length ? Math.min(...sheetNumbers) : 1)

// Поля p_source по выбору окна: документ карточки (+ нумерация), либо файлы листов, либо ничего.
export function sheetSourceFields(choice) {
  if (choice.mode === 'doc' || choice.mode === 'new') {
    const first = Number(choice.firstPage)
    return { sheetMode: choice.numbering === 'offset' ? 'offset' : 'document', firstPage: choice.numbering === 'offset' ? first : null }
  }
  return { sheetMode: 'document', firstPage: null }
}

export function validateSheetNumbering(choice) {
  if (choice.mode !== 'doc' && choice.mode !== 'new') return null
  if (choice.numbering !== 'offset') return null
  const n = Number(choice.firstPage)
  return Number.isInteger(n) && n >= 1 && n <= 100000 ? null : 'Первая страница файла — целое число от 1'
}

// ———— Повторы файлов ————

const CATEGORY_WHERE = { gpr_sheet: 'листах ГПР', object_doc_md: 'файлах .md документов карточки' }

// rows — файлы того же размера (s3_documents) в местах поиска; file — выбранный; sha — его sha256 (null — не считали).
// Повтор — тот же sha256, а у строки без sha256 — то же имя. Результат: [{ file: строка, sha: совпал ли отпечаток }].
export function sameFileRows(rows, { sha, name, size }) {
  return (rows || []).filter((r) => Number(r.size_bytes) === Number(size) && (r.sha256 && sha ? r.sha256 === sha : r.file_name === name))
    .map((r) => ({ file: r, sha: Boolean(r.sha256 && sha) }))
}

// Где лежит найденный файл. docs — документы карточки; sheetIds — id файлов листов ГПР; estimateIds — id исходников сметы; contractLabels — Map(id договора → подпись).
// Результат: { kind: 'doc', doc, where } — подписанный файл документа карточки (копию не создаём: предлагается выбрать документ);
// иначе { kind: 'other', where } — повтор в другом месте: пишем «Такой файл уже есть в …» и разрешаем загрузить копию.
export function describeFileUse(match, { docs = [], sheetIds = new Set(), estimateIds = new Set(), contractLabels = new Map() } = {}) {
  const f = match.file
  if (f.owner_type === 'contract') return { kind: 'other', where: `файлах договора${contractLabels.get(f.owner_id) ? ` ${contractLabels.get(f.owner_id)}` : ''}`, file: f }
  const doc = docs.find((d) => d.signed_s3_document_id === f.id)
  if (doc) return { kind: 'doc', doc, where: `документе «${docLabel(doc)}»`, file: f }
  const slot = docs.find((d) => d.editable_s3_document_id === f.id || d.md_s3_document_id === f.id)
  if (slot) return { kind: 'other', where: `другом файле документа «${docLabel(slot)}»`, file: f }
  if (sheetIds.has(f.id) || f.doc_category === 'gpr_sheet') return { kind: 'other', where: CATEGORY_WHERE.gpr_sheet, file: f }
  if (estimateIds.has(f.id)) return { kind: 'other', where: 'исходниках сметы', file: f }
  return { kind: 'other', where: CATEGORY_WHERE[f.doc_category] || 'файлах объекта', file: f }
}

// ———— Этапы договоров: снимок для p_stages_seen ————

// { count, changed_at } по договорам, прочитанным loadContracts: число этапов и самое позднее updated_at договоров (строка как пришла от базы).
export function stagesSeenOf(contracts) {
  let count = 0
  let at = null
  let atMs = -Infinity
  for (const c of contracts || []) {
    count += (c.stages || []).length
    const ms = Date.parse(c.updated_at)
    if (Number.isFinite(ms) && ms > atMs) { atMs = ms; at = c.updated_at }
  }
  return { count, changed_at: at }
}

// Этапы действующей редакции плоским списком для matchRevision: { ...этап, contract, contract_number, counterparty }.
export function flatStages(contracts) {
  return (contracts || []).flatMap((c) => (c.stages || []).map((s) => ({
    ...s, contract: c, contract_number: c.number ?? c.contract_number, counterparty: c.counterparty ?? c.counterparty_name,
  })))
}

// ———— Строки и этапы: поиск и проверка ————

// Строки ДГП для выбора (редактор договора, правка сроков по ДС): поиск по коду, виду работ и наименованию; вехи не предлагаются, если withMilestones = false.
export function rowChoices(rows, query, { limit = 50, withMilestones = true } = {}) {
  const tokens = normalizeSearch(query).split(' ').filter(Boolean)
  const out = []
  for (const r of rows || []) {
    if (!withMilestones && rowKind(r) === KIND.MILESTONE) continue
    if (tokens.length) {
      const hay = normalizeSearch([r.code, r.pos_no, r.name].filter(Boolean).join(' '))
      if (!tokens.every((t) => hay.includes(t))) continue
    }
    out.push(r)
    if (out.length >= limit) break
  }
  return out
}

// Подпись строки в списке выбора: № п/п, код, наименование, лист — чтобы различать работы с одинаковым кодом.
export const rowChoiceLabel = (r) => [r.pos_no ? `№ ${r.pos_no}` : '', r.code, r.name, r.sheet ? `(лист ${r.sheet})` : ''].filter(Boolean).join(' ')

// Этапы редактора → p_stages. draft: [{ id?, name, start, end, row_key, original? }] в порядке показа; rows — строки действующей редакции.
// original — строка, наименование и сроки этапа, как они были в базе: этап с пропавшей строкой сохраняется «как есть» (база это допускает), только пока
// не изменены ни строка, ни наименование, ни сроки; иначе нужна строка действующей редакции — это правило миграции (gpr_contract_save).
// Результат: { stages, errors: { [индекс]: текст } } — errors пуст, если отправлять можно.
export function buildStagesPayload(draft, rows) {
  const byKey = new Map((rows || []).map((r) => [r.row_key, r]))
  const errors = {}
  const stages = []
  draft.forEach((s, i) => {
    const name = String(s.name || '').trim()
    const row = byKey.get(s.row_key)
    const o = s.original
    const unchanged = Boolean(s.id && o && o.row_key === s.row_key && o.name === name && (o.start || null) === (s.start || null) && (o.end || null) === (s.end || null))
    let err = null
    if (!name) err = 'Укажите наименование этапа'
    else if (!isIsoDate(s.start) || !isIsoDate(s.end)) err = 'Укажите начало и окончание'
    else if (isoToDay(s.end) < isoToDay(s.start)) err = 'Окончание раньше начала'
    else if (!s.row_key) err = 'Выберите строку ДГП'
    else if (!row && !unchanged) err = 'Строки нет в действующей редакции: выберите строку'
    else if (row && rowKind(row) === KIND.MILESTONE && !unchanged) err = 'К вехе этап привязать нельзя'
    if (err) errors[i] = err
    stages.push({ ...(s.id ? { id: s.id } : {}), name, start: s.start || null, end: s.end || null, row_key: s.row_key || null, sort: i + 1 })
  })
  return { stages, errors }
}

// Правка сроков по ДС: список изменений для p_changes из черновика { [row_key]: { start, end } } и строк редакции — только отличающиеся.
export function revisePayload(draft, rows) {
  const byKey = new Map((rows || []).map((r) => [r.row_key, r]))
  const out = []
  for (const [key, v] of Object.entries(draft || {})) {
    const r = byKey.get(key)
    if (!r) continue
    const start = v.start || null
    const end = v.end || null
    if (start !== (startOf(r) || null) || end !== (endOf(r) || null)) out.push({ row_key: key, start, end })
  }
  return out
}

// ———— Выбор документа в окне: что мешает продолжить ————

// value — состояние GprDocPicker. kind: 'sheets' (документ с листами) | 'basis' (ДС). Результат — текст причины или null.
export function pickerProblem(kind, value, docs) {
  const isDoc = kind === 'basis' ? value.mode === 'existing' : value.mode === 'doc'
  if (isDoc) {
    const list = kind === 'basis' ? basisDocChoices(docs) : sheetDocChoices(docs)
    const picked = list.find((c) => c.doc.id === value.docId)
    if (!picked) return kind === 'basis' ? 'Выберите ДС из документов карточки или приложите новый' : 'Выберите документ карточки'
    if (picked.problem) return `Этот документ не подходит: ${picked.problem}`
    return validateSheetNumbering(value)
  }
  if (value.mode === 'new') {
    if (!value.file) return kind === 'basis' ? 'Приложите файл ДС' : 'Приложите файл приложения'
    if (value.dup?.state === 'checking') return 'Проверяем, нет ли такого файла в карточке…'
    const dup = (value.dup?.items || []).find((i) => i.kind === 'doc')
    if (dup) return `Такой файл уже есть в ${dup.where}: выберите этот документ, копию не создаём`
    const plan = newDocPlan(kind, docs, value)
    if (plan.error) return plan.error
    return kind === 'sheets' ? validateSheetNumbering(value) : null
  }
  return null
}
