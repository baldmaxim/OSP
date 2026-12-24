// Вид ВОР тендера (экран тендера сотрудника): числа и ключи строк, «Объединённый ВОР» и группировка разделов.
// Чистые функции без React и сервера: их берут таблица ВОР (tender-screen/staff/TenderEstimateTable.jsx) и страница тендера.
import { isWorkItem } from './vorMaterials.js'

// task 410: с какого числа видимых строк включаем виртуализацию <tbody>.
// Ниже порога — обычный рендер (поведение 1:1 как раньше, нулевой риск для мелких ВОР).
export const VIRTUALIZE_FROM = 150

// task 261: числа выводим с округлением до сотых
// Форматтер создаётся один раз: конструктор Intl.NumberFormat дорогой, а вызывается
// на каждую числовую ячейку большой таблицы.
const NUM_FMT = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })
export const fmtNum = (v) => (v === null || v === undefined || v === '')
  ? '—'
  : NUM_FMT.format(v)

// task 398: суммы стоимости материалов от снабжения — «1 234,50 ₽», пусто → «—»
const MONEY_FMT = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const fmtMoney = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)))
  ? '—'
  : MONEY_FMT.format(Number(v)) + ' ₽'

// task 260: КОД «Р»/«Р-» → работы, «мат.»/иное → материалы — isWorkItem в utils/vorMaterials.

export const sectionKey = (it, idx) => (it.id != null ? `id:${it.id}` : `idx:${idx}`)

// task 349 + 350: «Объединённый ВОР» в исходном виде — конкатенация документов
// друг за другом со специальными разделителями-заголовками между ними.
// Каждый разделитель сворачивается + позволяет перейти к отдельной вкладке доку.
// Агрегаты материалов и работ (utils/vorMaterials.aggregateEstimate) разделители игнорируют (_isDocDivider).
export function concatCombinedEstimate(items) {
  if (!items || items.length === 0) return items
  const groups = new Map()
  for (const it of items) {
    const name = it.estimate_name || 'Основная смета'
    if (!groups.has(name)) groups.set(name, [])
    groups.get(name).push(it)
  }
  const sortedNames = [...groups.keys()].sort((a, b) => a.localeCompare(b, 'ru'))
  const out = []
  for (const name of sortedNames) {
    out.push({
      _isDocDivider: true,
      _docName: name,
      _docCount: groups.get(name).length,
      id: `__doc-divider:${name}`,
      cost_name: name,
      is_section: false,
      outline_level: 0,
    })
    for (const it of groups.get(name)) out.push(it)
  }
  return out
}
export const docDividerKey = (name) => `__doc:${name}`

// task 262/265: эффективный уровень строки.
// 1) если есть outline_level из Excel — берём его;
// 2) иначе уровень мог быть посчитан при импорте и сохранён в cost_type
//    (чтобы группировка работала БЕЗ доп. миграции);
// 3) иначе эвристика (раздел=0, позиция=1).
export function rowLevel(it) {
  if (Number.isFinite(it.outline_level) && it.outline_level > 0) return it.outline_level
  const ct = parseInt(it.cost_type, 10)
  if (Number.isFinite(ct)) return ct
  return it.is_section ? 0 : 1
}

export function makeLevelOf(items) {
  const maxLvl = items.reduce((m, x) => Math.max(m, rowLevel(x)), 0)
  if (maxLvl > 0) return rowLevel
  return (it) => (it.is_section ? 0 : 1)
}

// Ключи всего, что сворачивается в таблице, кроме самих документов: разделы и работы с материалами («Свернуть всё»).
export function getHeaderKeys(items) {
  return buildVorRows(items, new Set()).filter((row) => row.kind !== 'doc' && row.foldKey != null).map((row) => row.foldKey)
}

// Видимые строки таблицы ВОР в порядке вывода (компьютер и телефон берут один список): документы, разделы, работы, материалы и
// пустые строки. Номера (работы 1, 2…; материалы 1.1, 1.2…) считаются по всем строкам документа, и свёрнутым тоже. Работа с
// материалами сворачивает только их; строка, под которой глубже идут другие работы или разделы, — раздел.
export function buildVorRows(items, collapsedSections) {
  const lvlOf = makeLevelOf(items)
  const rows = []
  const stack = [] // уровни свёрнутых разделов
  let works = 0
  let materials = 0
  let docHidden = false
  let workHidden = null // свёрнутая работа: её уровень и лежат ли материалы глубже него
  const emptyName = (it) => !it.is_section && !String(it.cost_name || '').trim()
  const isDivider = (it) => !it || it._isDocDivider
  const isMaterialRow = (it) => !isDivider(it) && !it.is_section && !isWorkItem(it)
  items.forEach((it, idx) => {
    if (it._isDocDivider) {
      works = 0
      materials = 0
      stack.length = 0
      workHidden = null
      const foldKey = docDividerKey(it._docName)
      docHidden = collapsedSections.has(foldKey)
      rows.push({ id: `doc:${it._docName}`, kind: 'doc', depth: 0, foldKey, collapsed: docHidden, item: it })
      return
    }
    if (docHidden) return
    const depth = lvlOf(it)
    while (stack.length && depth <= stack[stack.length - 1]) stack.pop()
    const hidden = stack.length > 0
    const next = items[idx + 1]
    const hasChildren = !isDivider(next) && lvlOf(next) > depth
    // «Пустая» строка ВОР (без наименования) — всегда обычная строка, никогда не раздел.
    const empty = emptyName(it)
    const work = !empty && !it.is_section && isWorkItem(it)
    const withMaterials = work && isMaterialRow(next) && lvlOf(next) >= depth && !(emptyName(next) && lvlOf(next) <= depth)
    const section = !empty && (it.is_section || (hasChildren && !withMaterials))
    const key = sectionKey(it, idx)
    const collapsed = collapsedSections.has(key)

    let number = ''
    if (!section) {
      if (isWorkItem(it)) {
        works += 1
        materials = 0
        number = String(works)
      } else {
        materials += 1
        number = works > 0 ? `${works}.${materials}` : String(materials)
      }
    }
    // Материалы работы кончаются на следующей работе, разделе или строке выше по уровню.
    if (section || isWorkItem(it) || (workHidden && (workHidden.nested ? depth <= workHidden.depth : depth < workHidden.depth))) workHidden = null
    const material = !section && !isWorkItem(it)

    if (!hidden && !(workHidden && material)) {
      const foldKey = (section ? hasChildren : withMaterials) ? key : null
      rows.push({
        id: it.id ?? `idx:${idx}`,
        kind: section ? 'section' : empty ? 'empty' : isWorkItem(it) ? 'work' : 'material',
        depth, foldKey, collapsed: foldKey != null && collapsed, number, item: it,
      })
    }
    if (section && hasChildren && collapsed && !hidden) stack.push(depth)
    if (withMaterials && collapsed) workHidden = { depth, nested: lvlOf(next) > depth }
  })
  return rows
}
