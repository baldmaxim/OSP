// Дополнительные соглашения: типы документов, дерево, наследование условий и
// расчёт актуальных сумм.
//
// Одна реализация правил на форму, реестр и Excel-импорт — иначе ручное
// создание и загрузка файлом разойдутся в поведении.
//
// Договоры и ДС хранятся в одной таблице contracts. Документ опознаётся по
// record_type, связь с изменяемым документом — parent_contract_id, корень
// дерева — root_contract_id (заполняет триггер), глобальный ID — display_id.
//
// ВАЖНО про наследование: ДС меняет только те поля, которые перечислены в
// changed_fields. Пустое значение поля НЕ означает изменение — иначе ДС,
// созданное ради правки суммы, молча вернуло бы прежний НДС.

export const DOC_TYPE = {
  CONTRACT: 'dp',
  CHANGE: 'ds_vor',
  EXTRA: 'ds_extra',
}

export const DOC_TYPES = [
  { value: DOC_TYPE.CONTRACT, label: 'Договор', short: 'Договор' },
  { value: DOC_TYPE.CHANGE, label: 'ДС на изменение ВОР', short: 'Изменение ВОР' },
  { value: DOC_TYPE.EXTRA, label: 'ДС на дополнительные работы', short: 'Доп. работы' },
]

export const DOC_TYPE_LABEL = Object.fromEntries(DOC_TYPES.map(t => [t.value, t.label]))
export const DOC_TYPE_SHORT = Object.fromEntries(DOC_TYPES.map(t => [t.value, t.short]))

// Статус, с которого документ начинает влиять на актуальные условия ветки.
export const COMPLETED_STATUS = 'completed'

export const isAmendment = (doc) => !!doc && doc.record_type !== DOC_TYPE.CONTRACT
export const isCompleted = (doc) => doc?.status === COMPLETED_STATUS
export const isLive = (doc) => !!doc && !doc.deleted_at

// ── Сумма отдельного документа ─────────────────────────────────────────────
//
// Применённая ПСДЦ — источник суммы документа (contracts.psdc_total, пишет
// только база при «Применить ВОР»). Без неё действует ручная сумма
// contract_amount, которая при применении ПСДЦ не перезаписывается.
export const hasAppliedPsdc = (doc) => doc?.psdc_total != null && doc.psdc_total !== ''

export function effectiveDocumentAmount(doc) {
  const raw = hasAppliedPsdc(doc) ? doc.psdc_total : doc?.contract_amount
  if (raw == null || raw === '') return null
  const value = Number(raw)
  return Number.isFinite(value) ? value : null
}

// Условия, которые ДС вправе переопределить. Закреплены и в список НЕ входят:
// № договора, ID портала, объект, дата и контрагент — ДС не должно переназначить
// договор. Служебные поля самого документа (статус, юрист, Larix, ссылки, пути,
// примечание) тоже не наследуются: у каждого ДС они свои.
export const OVERRIDABLE_FIELDS = [
  'contract_amount',
  'gp_amount',
  'currency',
  'vat_rate',
  'amount_includes_vat',
  'bsm',
  'work_name',
  'work_start_date',
  'work_end_date',
  'warranty_retention_percent',
  'warranty_retention_period',
  'warranty_period',
  'gen_director_name',
  'phone',
  'email',
  'comments',
]

export const OVERRIDABLE_FIELD_LABEL = {
  contract_amount: 'Сумма',
  gp_amount: 'Сумма генподряда',
  currency: 'Валюта',
  vat_rate: 'Ставка НДС',
  amount_includes_vat: 'Хранение суммы',
  bsm: 'БСМ',
  work_name: 'Наименование работ',
  work_start_date: 'Начало работ',
  work_end_date: 'Окончание работ',
  warranty_retention_percent: 'Гарантийное удержание',
  warranty_retention_period: 'Срок гарантийных удержаний',
  warranty_period: 'Срок гарантии на работы',
  gen_director_name: 'ФИО ген.директора',
  phone: 'Телефон',
  email: 'Email',
  comments: 'Комментарии',
}

// ── Дерево документов ───────────────────────────────────────────────────────

// Из плоского списка (реестр грузит все договоры одним запросом) строим индексы.
// Никаких запросов на строку — иначе реестр из сотен договоров начнёт тормозить.
export function buildDocIndex(rows = []) {
  const byId = new Map()
  const byDisplayId = new Map()
  const childrenOf = new Map()

  for (const row of rows) {
    byId.set(row.id, row)
    byDisplayId.set(Number(row.display_id), row)
  }
  for (const row of rows) {
    if (!row.parent_contract_id) continue
    if (!childrenOf.has(row.parent_contract_id)) childrenOf.set(row.parent_contract_id, [])
    childrenOf.get(row.parent_contract_id).push(row)
  }
  // Порядок детей — по ID документа: он же порядок появления.
  for (const list of childrenOf.values()) {
    list.sort((a, b) => Number(a.display_id) - Number(b.display_id))
  }

  return { byId, byDisplayId, childrenOf }
}

export const liveChildren = (doc, index) =>
  (index.childrenOf.get(doc?.id) || []).filter(isLive)

// Прямые изменения документа (в живой ветке оно максимум одно — гарантирует триггер).
export const liveChanges = (doc, index) =>
  liveChildren(doc, index).filter(c => c.record_type === DOC_TYPE.CHANGE)

// Ветки дополнительных работ договора.
export const liveExtraBranches = (contract, index) =>
  liveChildren(contract, index).filter(c => c.record_type === DOC_TYPE.EXTRA)

// Вершина ветки: спускаемся по цепочке изменений до последнего документа.
// К ней и крепится следующее изменение.
export function branchTip(doc, index) {
  let current = doc
  const seen = new Set()
  while (current && !seen.has(current.id)) {
    seen.add(current.id)                       // страховка от цикла в данных
    const next = liveChanges(current, index)[0]
    if (!next) return current
    current = next
  }
  return current
}

// Цепочка ветки от её основания до вершины: [основание, изменение1, изменение2…].
export function branchChain(base, index) {
  const chain = []
  let current = base
  const seen = new Set()
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    chain.push(current)
    current = liveChanges(current, index)[0]
  }
  return chain
}

// Все документы дерева договора, сверху вниз (для реестра ДС и карточки).
export function flattenTree(root, index) {
  const out = []
  const walk = (doc, depth) => {
    for (const child of liveChildren(doc, index)) {
      out.push({ doc: child, depth })
      walk(child, depth + 1)
    }
  }
  walk(root, 0)
  return out
}

// ── Актуальные значения ─────────────────────────────────────────────────────

// Значения ветки с учётом ЗАВЕРШЁННЫХ изменений: идём от основания к вершине и
// накладываем только те поля, которые документ действительно менял.
//
// options.stopAt — id документа, на котором обход прекращается. Нужен при
// РЕДАКТИРОВАНИИ ДС: там основание — родитель редактируемого документа, и без
// остановки в снимок «унаследованного» попали бы изменения самого этого ДС,
// после чего список изменяемых полей обнулился бы.
export function effectiveValues(base, index, options = {}) {
  const { stopAt = null } = options
  const result = { ...base }
  if (hasAppliedPsdc(base)) result.contract_amount = base.psdc_total
  for (const doc of branchChain(base, index)) {
    if (doc.id === base.id) continue
    if (stopAt && doc.id === stopAt) break
    if (!isCompleted(doc)) break            // незавершённое изменение ни на что не влияет
    for (const field of doc.changed_fields || []) {
      if (!OVERRIDABLE_FIELDS.includes(field)) continue
      result[field] = doc[field]
    }
    // Полная новая ПСДЦ завершённого изменения задаёт сумму ветки целиком.
    if (hasAppliedPsdc(doc)) result.contract_amount = doc.psdc_total
  }
  return result
}

// Действующая редакция условий документа для ПОКАЗА (карточка, реестр).
//
// Договор (и ветка доп. работ) показывает условия с учётом завершённых ДС на
// изменение ВОР своей ветки: иначе после завершения ДС карточка продолжала бы
// показывать исходную редакцию. ДС на доп. работы в условия договора не
// вмешиваются — это отдельные ветки, их сумма считается отдельно.
// Сумма (contract_amount / psdc_total) здесь не подменяется — для неё есть
// branchAmount / contractActualAmount, иначе сломалась бы логика ПСДЦ.
//
// Сама ДС на изменение ВОР показывается как есть: это её собственная редакция.
// → { view, sources: { field: документ-источник }, applied: [завершённые ДС] }
export function currentTerms(doc, index) {
  if (!doc || !index || doc.record_type === DOC_TYPE.CHANGE) {
    return { view: doc, sources: {}, applied: [] }
  }
  const view = { ...doc }
  const sources = {}
  const applied = []
  for (const change of branchChain(doc, index)) {
    if (change.id === doc.id) continue
    if (!isCompleted(change)) break
    applied.push(change)
    for (const field of change.changed_fields || []) {
      if (field === 'contract_amount' || !OVERRIDABLE_FIELDS.includes(field)) continue
      view[field] = change[field]
      sources[field] = change
    }
  }
  return { view, sources, applied }
}

// Стоимость ветки = сумма её последнего завершённого состояния. Изменяющее ДС
// заменяет стоимость ветки, а не добавляется к ней.
export function branchAmount(base, index) {
  const eff = effectiveValues(base, index)
  const value = Number(eff.contract_amount)
  return Number.isFinite(value) ? value : 0
}

// Актуальная сумма договора: основная ветка + каждая ЗАВЕРШЁННАЯ ветка
// дополнительных работ. Незавершённые доп. работы в сумму не входят.
export function contractActualAmount(contract, index) {
  let total = branchAmount(contract, index)
  for (const extra of liveExtraBranches(contract, index)) {
    if (!isCompleted(extra)) continue
    total += branchAmount(extra, index)
  }
  return total
}

// Одно число «Сумма» в реестре договоров (18.12.2026, решение владельца): действующая сумма документа. Есть живые ДС —
// contractActualAmount (завершённые ДС на изменение ВОР заменяют сумму ветки, завершённые доп. работы добавляются); нет —
// сумма самого документа (effectiveDocumentAmount: применённая ПСДЦ, иначе ручная). null — суммы нет совсем (в таблице «—»,
// а не «0»). Одна функция на строки верхнего уровня (договор; ДС без договора своей строкой), карточку телефона и сортировку по
// столбцу «Сумма». Строка ДС в раскрытом списке под договором показывает собственную сумму документа (effectiveDocumentAmount):
// у ДС в цепочке «договор → ДС 1 → ДС 2» это сумма его редакции, а не итог всей ветки.
export function registryAmount(doc, index) {
  const own = effectiveDocumentAmount(doc)
  if (!doc || !index || liveChildren(doc, index).length === 0) return own
  const actual = contractActualAmount(doc, index)
  return own == null && actual === 0 ? null : actual
}

// Сумма каждой строки реестра для сводных отчётов (сумма по валютам, по объектам, по подрядчикам) → Map id → сумма.
// Договор — актуальная сумма всего дерева (contractActualAmount: последнее завершённое состояние ветки, ПСДЦ, завершённые доп.
// работы); ДС — 0: её сумма уже в договоре (ДС на изменение ВОР хранит полную новую сумму ветки, и простое сложение строк
// считало договор ещё раз на каждое такое ДС); ДС, чей договор не попал в выборку, — своя сумма.
// Строкам нужны record_type, parent_contract_id, display_id, status, changed_fields, contract_amount, psdc_total, deleted_at.
export function reportAmounts(rows = []) {
  const index = buildDocIndex(rows)
  const out = new Map()
  for (const row of rows) {
    if (!isAmendment(row)) out.set(row.id, contractActualAmount(row, index))
    else out.set(row.id, row.parent_contract_id && index.byId.has(row.parent_contract_id) ? 0 : (effectiveDocumentAmount(row) ?? 0))
  }
  return out
}

// Исходная сумма договора — сумма самого договора (его ПСДЦ или ручная), без ДС.
export function contractOriginalAmount(contract) {
  return effectiveDocumentAmount(contract) ?? 0
}

// ── Правила создания (те же, что в триггерах; здесь — для подсказок в UI) ────

// Что мешает создать изменяющее ДС к этой ветке. null — можно создавать.
export function blockingChange(base, index) {
  const tip = branchTip(base, index)
  if (tip.id !== base.id && !isCompleted(tip)) return tip
  if (isAmendment(tip) && tip.record_type === DOC_TYPE.CHANGE && !isCompleted(tip)) return tip
  return null
}

// Родитель для нового изменяющего ДС: вершина ветки указанного документа.
export function parentForChange(base, index) {
  return branchTip(base, index)
}

// Можно ли создать документ данного типа и к какому родителю.
// Возвращает { ok, parent, reason }.
export function planAmendment(type, target, index) {
  if (!target) return { ok: false, parent: null, reason: 'Не выбран документ' }

  if (type === DOC_TYPE.EXTRA) {
    const root = target.record_type === DOC_TYPE.CONTRACT ? target : index.byId.get(target.root_contract_id)
    if (!root) return { ok: false, parent: null, reason: 'Не найден основной договор' }
    return { ok: true, parent: root, reason: null }
  }

  if (type === DOC_TYPE.CHANGE) {
    const parent = parentForChange(target, index)
    const blocker = blockingChange(target, index)
    if (blocker) {
      return {
        ok: false,
        parent: null,
        reason: `ДС ID ${blocker.display_id} ещё не завершено. В одной ветке допускается только одно незавершённое изменение`,
      }
    }
    return { ok: true, parent, reason: null }
  }

  return { ok: false, parent: null, reason: 'Неизвестный тип документа' }
}

// ── Правка завершённого документа (то же правило, что в триггере contracts_hierarchy_guard, миграция 20270122) ──
//
// Условия завершённого документа заморожены; чтобы их изменить, документ возвращают из «Завершено». Мешает только
// то, что опирается на его нынешние условия:
//  • у ДС на изменение ВОР — следующее изменение той же ветки, в любом статусе: незавершённым в ветке бывает только
//    последнее изменение;
//  • завершённые ДС к документу: их изменения посчитаны от его условий.
// ДС в работе не мешает — на действующие условия оно ещё не влияет (до 20270122 мешало любое живое ДС).
// Тексты — как у исключений триггера: их совпадение сторожит tests/psdc/contract-reopen.test.mjs.
// → null — можно; иначе { docs: [мешающие документы], reason }.
export function reopenBlocker(doc, index) {
  if (!doc || !index) return null
  const children = liveChildren(doc, index)
  if (doc.record_type === DOC_TYPE.CHANGE) {
    const later = children.find(c => c.record_type === DOC_TYPE.CHANGE)
    if (later) {
      return {
        docs: [later],
        reason: `ДС ID ${doc.display_id} уже изменено соглашением ID ${later.display_id}: в ветке правится только последнее изменение. Правьте ДС ID ${later.display_id} или удалите его`,
      }
    }
  }
  const done = children.filter(isCompleted)
  if (done.length) {
    return {
      docs: done,
      reason: `Сначала верните из «Завершено» ДС к документу ID ${doc.display_id}: ID ${done.map(d => d.display_id).join(', ')}`,
    }
  }
  return null
}

// Условия и идентификация, замороженные у завершённого документа (тот же набор, что в триггере; изменяемый документ и
// changed_fields форма сама не правит). По ним правка завершённого документа пишется в историю построчно.
export const FROZEN_FIELDS = [
  'contract_number', 'contract_date', 'contract_amount', 'gp_amount', 'currency', 'vat_rate', 'amount_includes_vat',
  'bsm', 'work_name', 'work_start_date', 'work_end_date', 'warranty_retention_percent', 'warranty_retention_period',
  'warranty_period',
]
export const FROZEN_FIELD_LABEL = {
  contract_number: '№ документа',
  contract_date: 'Дата документа',
  ...OVERRIDABLE_FIELD_LABEL,
}
const NUMERIC_FIELDS = new Set(['contract_amount', 'gp_amount', 'vat_rate', 'warranty_retention_percent'])
const DATE_FIELDS = new Set(['contract_date', 'work_start_date', 'work_end_date'])

// Значение поля для истории документа (история показывает только описание события).
export function frozenFieldText(field, value) {
  if (value == null || value === '') return '—'
  if (field === 'amount_includes_vat') return value === false || value === 'false' ? 'Без НДС' : 'С НДС'
  if (DATE_FIELDS.has(field)) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value))
    if (m) return `${m[3]}.${m[2]}.${m[1]}`
  }
  if (NUMERIC_FIELDS.has(field) && Number.isFinite(Number(value))) {
    const text = Number(value).toLocaleString('ru-RU', { maximumFractionDigits: 2 })
    return field === 'vat_rate' || field === 'warranty_retention_percent' ? `${text} %` : text
  }
  return String(value).trim()
}

// Что правка меняет в замороженных полях: before — строка документа из базы, after — то, что уходит в запись.
// Числа сравниваются числом (1000 и «1000.00» — одно и то же), пустое и null — тоже.
// → [{ field, label, oldValue, newValue, text }] — text: «Сумма: 1 000 → 1 200» для истории.
export function frozenFieldChanges(before, after) {
  const out = []
  for (const field of FROZEN_FIELDS) {
    if (!after || !(field in after)) continue
    const a = normalizeForCompare(before?.[field])
    const b = normalizeForCompare(after[field])
    if (a === b) continue
    if (NUMERIC_FIELDS.has(field) && a !== '' && b !== '' && Number(a) === Number(b)) continue
    const label = FROZEN_FIELD_LABEL[field] || field
    const oldValue = a === '' ? null : before[field]
    const newValue = b === '' ? null : after[field]
    out.push({
      field, label, oldValue, newValue,
      text: `${label}: ${frozenFieldText(field, oldValue)} → ${frozenFieldText(field, newValue)}`,
    })
  }
  return out
}

// Какие поля ДС реально меняет: сравниваем заполненную форму с унаследованным
// снимком. Пользователю changed_fields не показываем — он видит подсветку.
export function collectChangedFields(inherited, form) {
  const changed = []
  for (const field of OVERRIDABLE_FIELDS) {
    const before = normalizeForCompare(inherited?.[field])
    const after = normalizeForCompare(form?.[field])
    if (before !== after) changed.push(field)
  }
  return changed
}

function normalizeForCompare(value) {
  if (value == null || value === '') return ''
  if (typeof value === 'boolean') return value ? '1' : '0'
  if (typeof value === 'number') return String(value)
  return String(value).trim()
}
