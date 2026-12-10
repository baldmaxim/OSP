// Вид ВОР тендера (экран тендера сотрудника): числа и ключи строк, «Объединённый ВОР» и группировка разделов.
// Чистые функции без React и сервера: их берут таблица ВОР (tender-screen/staff/TenderEstimateTable.jsx) и страница тендера.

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

// Ключи всех «свёртываемых» строк-заголовков (у кого есть вложенные строки глубже)
export function getHeaderKeys(items) {
  const lvlOf = makeLevelOf(items)
  const keys = []
  for (let i = 0; i < items.length; i++) {
    const next = items[i + 1]
    if (next && lvlOf(next) > lvlOf(items[i])) keys.push(sectionKey(items[i], i))
  }
  return keys
}
