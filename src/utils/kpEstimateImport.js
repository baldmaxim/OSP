// Смета КП / ПЗ объекта (вкладка «Смета» карточки объекта): разбор двух файлов в строки сметы.
//
//   • файл КП («… - КП до перекидок.xlsx», лист «Комм. затраты») — укрупнённые позиции по системам: разделы, группы,
//     позиции; у группы и укрупнённой позиции суммы — формулой SUBTOTAL(9, диапазон), у позиции — Кол-во ГП × за единицу.
//     Вложенность берётся из диапазонов SUBTOTAL, а не из кодов: в файле К14 у подробных позиций укрупнённой
//     «1.8.4.1 Отделка пола автостоянки» коды 1.8.2.8.x, а у вставленных строк («584.1 Люк потолочный») кода нет вовсе.
//   • файл «Смета» (листы «Паспорт», «Сводка», «Смета», «Освоение», «Коэффициенты», «Вне итога», «Детализация») — те же
//     позиции КП с прямыми затратами ПЗ (основные и вспомогательные материалы, работы) и коммерцией после коэффициентов.
//     Строка сметы связана со строкой КП по «№ п/п» = «Номер позиции» КП (у К14 совпали 3144 из 3145, последняя —
//     техническая «Округление до копеек»).
//
//   • один файл (13.11.2026: «переработанный файл совмещает КП до перекидок и план затрат») — книга, где есть и лист КП,
//     и лист «Смета», или лист КП, у которого рядом со столбцами КП — прямые затраты («Прямые затраты», «Прямые:
//     основные материалы» …): тогда план затрат берётся из той же строки.
//
//   • КП с ресурсами ПЗ одним листом (26.11.2026, «Алия — КП до перекидок после ДС1–8», лист «КП до перекидок») — те же
//     строки КП (раздел, подраздел, работа), но под каждой работой — её ресурсы ПЗ (мат / суб-мат / раб / суб-раб,
//     добавки ДС «Материалы» / «Работы»); вид строки — столбец «Тип строки / затрат». Вложенность — группировка строк
//     Excel (кнопки слева), формулы SUBTOTAL там многодиапазонные. Ресурсы строками сметы не становятся: их сумма —
//     прямые затраты работы (основные / вспомогательные материалы по «Типу материала», работы). Над деревом — итоги
//     файла (в паспорт), под деревом — «Контрольные расчёты» (оттуда берутся только коэффициенты): дерево кончается на
//     первой строке без типа.
//     Та же раскладка с другими подписями (27.11.2026, «King_Sons_КП_до_перекидок_единый_ДС1-14»): строки КП — «Раздел» /
//     «Подраздел» / «Позиция», прямые затраты — «ПЗ · материалы / работы / всего», итоги файла — над шапкой.
//
//   • КП с этапами договора (27.11.2026, «Событие_6_2_КП_до_перекидок,_ДГП,_Допники», лист «Комм. затраты») — номера
//     позиции нет, код раздела у каждой строки; справа — те же суммы по этапам («ДГП 12.01.2026 Материалы, руб.», «ДС №1 …»).
//     Вложенность — SUBTOTAL материалов и работ (итог строки — SUM(материалы:работы)). Этапы в строки сметы не идут: их итоги —
//     в паспорт, цены этапа ставит администратор окном «Цены по документу» (kpEstimatePrices.js).
//
// Результат — одна таблица строк: строка КП со своими данными ПЗ (kp / pz). Формулы файла сверяются при разборе
// (formulaCheck), коэффициенты и паспорт — как в файле (meta). Модуль чистый: XLSX передаётся снаружи (в браузере
// грузится лениво), тесты — tests/tender/kp-estimate.test.mjs.

export const KP_ESTIMATE_PARSER_VERSION = 2

// Как читать книгу (окно загрузки и тесты — одинаково): формулы — для вложенности по SUBTOTAL и сверки, cellStyles —
// ради уровней группировки строк (без него SheetJS не читает ws['!rows'], и дерево листа с ресурсами стало бы плоским).
// Передавать копией ({ ...ESTIMATE_READ_OPTIONS }): XLSX.read дописывает в объект параметров свои поля (type).
export const ESTIMATE_READ_OPTIONS = { cellFormula: true, cellStyles: true }

// ── Мелочи ──────────────────────────────────────────────────────────────────
const norm = (s) => String(s ?? '').toLowerCase().replace(/ё/g, 'е').replace(/[\s\u00a0]+/g, ' ').trim()
const text = (v) => {
  if (v === null || v === undefined) return ''
  return String(v).replace(/\u00a0/g, ' ').trim()
}

// Число из ячейки: число как есть; строка «1 234,5 ₽» — тоже число; пусто и «—» — null.
export function cellNumber(v) {
  if (v === null || v === undefined || v === '') return null
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const s = String(v).replace(/[₽\s\u00a0\u2007\u202f]/g, '').replace(',', '.')
  if (!s || s === '—' || s === '-') return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

// Номер позиции («584.1» — вставленная строка): число без хвоста двоичной дроби, строка — как есть.
export function posText(v) {
  if (v === null || v === undefined || v === '') return ''
  if (typeof v === 'number') return String(Math.round(v * 1e6) / 1e6)
  return text(v)
}

// Код позиции: в листе «Смета» Excel превратил часть кодов в числа (7.4, 3791.1).
export const codeText = (v) => (typeof v === 'number' ? posText(v) : text(v))

// Ключ наименования: без регистра, ё, лишних пробелов и знаков по краям — для связи строк при новой версии файла.
export const nameKey = (s) => norm(s).replace(/["«»'`]/g, '').replace(/\s*([,.;:()])\s*/g, '$1')

// Ключ строки в базе — не длиннее 1000 знаков (kp_estimate_rows_row_key_check). У К14 наименования видеосерверов —
// по 1,2–1,4 тыс. знаков, ключ «номер + наименование» в базу не проходил. Длинный ключ — начало и отпечаток всего
// ключа: тот же текст даёт тот же ключ (перенос отметок на новую версию файла), короткие ключи — как раньше.
export const ROW_KEY_MAX = 400
function keyHash(s) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0')
}
export const fitRowKey = (key) => (key.length <= ROW_KEY_MAX ? key : `${key.slice(0, ROW_KEY_MAX - 18)}~${keyHash(key)}`)

// Допуск сверки формул: копейка или миллионная доля суммы (у К14 J = G × O считается Excel в double).
const close = (a, b) => Math.abs((a || 0) - (b || 0)) <= Math.max(0.011, Math.abs(b || 0) * 1e-9)

// ── Чтение листа ────────────────────────────────────────────────────────────
// Ячейки листа построчно: { r (номер строки Excel, с 1), level (уровень группировки), cells: [{ v, f }] }. Пустые
// строки пропускаются. Прочитанный лист запоминается: книгу смотрят определение вида, разбор КП и разбор ПЗ.
const sheetCache = new WeakMap()
function sheetRows(XLSX, ws, maxCols = 40) {
  if (!ws || !ws['!ref']) return []
  let byCols = sheetCache.get(ws)
  if (!byCols) { byCols = new Map(); sheetCache.set(ws, byCols) }
  if (!byCols.has(maxCols)) byCols.set(maxCols, readSheetRows(XLSX, ws, maxCols))
  return byCols.get(maxCols)
}
function readSheetRows(XLSX, ws, maxCols) {
  const range = XLSX.utils.decode_range(ws['!ref'])
  const props = ws['!rows'] || []
  const out = []
  const lastC = Math.min(range.e.c, maxCols - 1)
  for (let r = range.s.r; r <= range.e.r; r++) {
    const cells = []
    let any = false
    for (let c = 0; c <= lastC; c++) {
      const cell = ws[XLSX.utils.encode_cell({ r, c })]
      if (!cell) { cells.push(null); continue }
      const v = cell.v === undefined ? null : cell.v
      if (v !== null && v !== '') any = true
      cells.push({ v, f: cell.f || null })
    }
    if (any) out.push({ r: r + 1, level: props[r]?.level || 0, cells })
  }
  return out
}

const val = (row, i) => (i === undefined || i < 0 ? null : row.cells[i]?.v ?? null)
const formula = (row, i) => (i === undefined || i < 0 ? null : row.cells[i]?.f ?? null)

// Строка шапки: первая из первых 15, где нашлись все обязательные столбцы. map — { ключ: [подписи] }; подпись —
// точный текст или выражение (подпись с датой или номером ДС).
const labelHit = (h, l) => (l instanceof RegExp ? l.test(h) : h === l)
function findHeader(rows, map, required) {
  for (const row of rows.slice(0, 15)) {
    const cols = {}
    row.cells.forEach((cell, i) => {
      const h = norm(cell?.v)
      if (!h) return
      for (const [key, labels] of Object.entries(map)) {
        if (cols[key] === undefined && labels.some((l) => labelHit(h, l))) cols[key] = i
      }
    })
    if (required.every((k) => cols[k] !== undefined)) return { headerRow: row.r, cols }
  }
  return null
}

// ── КП ──────────────────────────────────────────────────────────────────────
const KP_COLUMNS = {
  code: ['номер раздела', 'код', 'код позиции'],
  pos: ['номер позиции', '№ п/п', '№'],
  name: ['название', 'наименование', 'наименование затрат'],
  customerNote: ['примечание заказчика'],
  gpNote: ['примечание гп', 'примечание'],
  unit: ['единица', 'ед. изм.', 'ед. изм', 'ед.изм.'],
  qtyGp: ['количество (гп)', 'кол-во гп', 'количество гп'],
  qtyCustomer: ['кол-во заказчика', 'количество заказчика', 'количество (заказчика)'],
  base: ['базовая стоимость'],
  materials: ['итого материалов (кп), руб', 'итого материалов (кп)', 'итого материалов'],
  works: ['итого работ (кп), руб', 'итого работ (кп)', 'итого работ'],
  total: ['коммерческая стоимость', 'итого (кп), руб', 'итого'],
  unitBase: ['за единицу (база)'],
  unitCommercial: ['за единицу (коммерч.)', 'за единицу (коммерч)'],
  unitMaterials: ['за единицу материалов'],
  unitWorks: ['за единицу работ'],
  // План затрат в той же строке (один файл «КП + ПЗ»).
  direct: ['прямые затраты', 'прямые затраты, руб', 'прямые затраты (пз)', 'пз: прямые затраты'],
  directMain: ['прямые: основные материалы', 'основные материалы (пз)', 'прямые затраты: основные материалы'],
  directAux: ['прямые: вспом. материалы', 'вспомогательные материалы (пз)', 'прямые затраты: вспомогательные материалы'],
  directWorks: ['прямые: работы', 'работы (пз)', 'прямые затраты: работы'],
  pzNote: ['примечание пз', 'примечание (пз)'],
}
const KP_REQUIRED = ['code', 'pos', 'name', 'unit', 'total']

// Диапазон SUBTOTAL(9, …): одна ячейка («SUBTOTAL(9,L38)» — у «Алии» группа из одной позиции), диапазон или несколько
// диапазонов через запятую — строки от первой до последней. Раньше принимался только «A1:A9»: группа из одной ячейки
// становилась позицией, и её сумма считалась дважды (у «Алии» итог по позициям был заметно больше итога файла).
const SUBTOTAL_RE = /SUBTOTAL\(\s*9\s*,([^)]*)\)/i
const REF_RE = /\$?[A-Z]{1,3}\$?(\d+)(?:\s*:\s*\$?[A-Z]{1,3}\$?(\d+))?/gi
export function subtotalRange(f) {
  const m = SUBTOTAL_RE.exec(f || '')
  if (!m) return null
  let lo = Infinity
  let hi = -Infinity
  for (const ref of m[1].matchAll(REF_RE)) {
    const a = Number(ref[1])
    const b = Number(ref[2] ?? ref[1])
    lo = Math.min(lo, a, b)
    hi = Math.max(hi, a, b)
  }
  return Number.isFinite(lo) ? [lo, hi] : null
}
// Диапазон SUBTOTAL строки — в итоге, материалах или работах: у «События 6.2» итог строки — SUM(материалы:работы), а SUBTOTAL
// стоит у материалов и работ (без этого вложенность молча собиралась бы по кодам).
function subtotalOf(row, c) {
  for (const key of ['total', 'materials', 'works']) {
    const range = subtotalRange(formula(row, c[key]))
    if (range) return range
  }
  return null
}
// Строка входит в самый узкий диапазон SUBTOTAL, который её покрывает (диапазоны вложены).
function nestBySubtotal(items) {
  const stack = []
  items.forEach((it, index) => {
    while (stack.length && stack[stack.length - 1].range[1] < it.sheetRow) stack.pop()
    it.parentIndex = stack.length ? stack[stack.length - 1].index : null
    if (it.range) stack.push({ range: it.range, index })
  })
}
// Буква столбца по номеру (0 — A): какой столбец кол-ва умножает формула суммы строки.
const colName = (i) => {
  let s = ''
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

// КП с ресурсами ПЗ одним листом (раскладка «Алия — КП до перекидок после ДС1–8»). Отдельная карта шапки: подписи
// К14 не трогаем. Столбцы справа (расценки, ссылки, «Код в ПЗ», «Кол-во ГП (ПЗ)») не нужны: строка КП берёт кол-во и
// суммы из основных столбцов, ресурс — сумму ПЗ и «ПЗ × коэфф.».
const TREE_COLUMNS = {
  code: ['код раздела'],
  pos: ['№ позиции'],
  name: ['наименование раздела / работы / ресурса'],
  type: ['тип строки / затрат'],
  unit: ['ед. изм.'],
  qtyCustomer: ['кол-во заказчика'],
  qtyGp: ['кол-во гп / ресурса'],
  materials: ['кп · материалы, ₽'],
  works: ['кп · работы, ₽'],
  total: ['кп · всего, ₽'],
  direct: ['пз · известная часть, ₽'],
  coefTotal: ['пз × коэфф., ₽'],
  status: ['статус / примечание'],
  base: ['база по кп, ₽'],
  unitBase: ['база кп за ед., ₽'],
  unitMaterials: ['кп · мат. за ед., ₽'],
  unitWorks: ['кп · раб. за ед., ₽'],
  unitCommercial: ['кп · всего за ед., ₽'],
  customerNote: ['примечание заказчика (кп)'],
  gpNote: ['примечание гп (кп)'],
  materialType: ['тип материала'],
  pzNote: ['примечание гп (пз)'],
  price: ['пз · цена за ед., ₽', 'цена за ед. (пз), ₽', 'цена за ед., ₽'],
  link: ['ссылка / источник (пз)', 'ссылка / источник'],
  coefUse: ['коэф. расхода', 'коэфф. расхода'],
  delivery: ['доставка за ед., ₽', 'доставка за ед.'],
}
const TREE_REQUIRED = ['code', 'pos', 'name', 'type', 'unit', 'total', 'direct']
// Та же раскладка «King & Sons» (27.11.2026): строки КП — «Раздел» / «Подраздел» / «Позиция», кода раздела в начале нет
// (столбец «№ раздела · КП» почти пуст), прямые затраты — «ПЗ · материалы / работы / всего» (у ресурса — его сумма).
const TREE_COLUMNS_KS = {
  code: ['№ раздела · кп'],
  pos: ['№ позиции'],
  name: ['наименование работ и ресурсов'],
  type: ['тип строки'],
  unit: ['ед. изм.'],
  qtyGp: ['количество гп'],
  qtyCustomer: ['количество заказчика'],
  materials: ['кп · материалы, ₽'],
  works: ['кп · работы, ₽'],
  total: ['кп · всего, ₽'],
  direct: ['пз · всего, ₽'],
  base: ['кп · базовая стоимость, ₽'],
  unitBase: ['кп · базовая цена за ед., ₽'],
  unitCommercial: ['кп · коммерческая цена за ед., ₽'],
  unitMaterials: ['кп · материалы за ед., ₽'],
  unitWorks: ['кп · работы за ед., ₽'],
  customerNote: ['примечание заказчика · кп'],
  gpNote: ['примечание гп · кп'],
  materialType: ['тип материала'],
  pzNote: ['примечание гп · пз'],
  price: ['пз · цена за ед.'],
  link: ['ссылка / источник · пз'],
  coefUse: ['коэф. расхода'],
  delivery: ['доставка за ед.'],
}
const TREE_LAYOUTS = [
  { cols: TREE_COLUMNS, required: TREE_REQUIRED },
  { cols: TREE_COLUMNS_KS, required: ['pos', 'name', 'type', 'unit', 'total', 'direct'] },
]
// Типы строк-ресурсов ПЗ — точно (не по началу слова: «Работа» — строка КП, «Работы» — ресурс-добавка ДС). Комплекты
// («раб-комп.», «мат-комп.» — 27.11.2026, файлы «прямые затраты» «Событий» и К14) — работы и материалы.
const RESOURCE_WORKS = new Set(['раб', 'суб-раб', 'работы', 'раб-комп.', 'раб-комп'])
const RESOURCE_MATERIALS = new Set(['мат', 'суб-мат', 'материалы', 'мат-комп.', 'мат-комп'])
const isResourceType = (t) => RESOURCE_WORKS.has(t) || RESOURCE_MATERIALS.has(t)

// КП с этапами договора («Событие 6.2»): номера позиции нет, суммы КП — «Итого материалы / работы», итог строки —
// «КП до перекидок Итого материалы + работы, руб.»; этапы (ДГП, ДС) — столбцы справа, их ищет stageColumns.
// Та же раскладка без этапов и без столбца итога (27.11.2026, «Событие 6.1 / 6.2 - КП до перекидок»): итог строки —
// материалы + работы.
const STAGE_COLUMNS = {
  code: ['номер раздела'],
  name: ['наименование'],
  qtyCustomer: ['кол-во заказчика'],
  qtyGp: ['кол-во гп'],
  unit: ['ед. изм.', 'ед. изм', 'единица'],
  unitMaterials: ['цена за ед. мат-ал в кп', /^цена за ед\.? мат/],
  unitWorks: ['цена за ед. раб', /^цена за ед\.? раб/],
  materials: ['итого материалы'],
  works: ['итого работы'],
  gpNote: ['примечание гп'],
  total: [/^кп до перекидок.*итого/],
  psdcRef: [/^сопоставление с .*псдц/],
  // Что уже забрано тендерами (09.12.2026, «Событие_6_2_КП_ДГП_ДС 02.12»): суммы по позиции, номер тендера (бывает два
  // через запятую — «225, 480») и примечание; «Остаток» = КП − забрано (на портале — «Свободно», не читается).
  takenMaterials: ['забрано материалы'],
  takenWorks: ['забрано работы'],
  takenTotal: ['забрано итого'],
  restMaterials: ['остаток м'],
  restWorks: ['остаток р'],
  restTotal: ['остаток и'],
  tender: ['№ тендера', 'номер тендера'],
  takenNote: ['примечание'],
}
const STAGE_REQUIRED = ['code', 'name', 'unit', 'materials', 'works']
// Лист с этапами шире 40 столбцов: у «02.12» сверка с ПСДЦ — в AO.
const STAGE_COLS = 48

// Сводная «Укрупненная смета» книги «Смета и освоение» (27.11.2026, «ЛОТ33_Смета_и_освоение»: у «Лота 33» нет пары
// «КП до перекидок» + «прямые затраты», только расчёты «Коробки» и «ВИС + фасад + благоустройство + отделка», сведённые
// в эту книгу). Строки «Смета» — позиции с КП и ПЗ, «Ресурс» — их ресурсы (по «Связанному коду позиции»), «Строка
// исходника» — справка (не берётся). Вложенности в листе нет: группы — «Блок» → «Корпус / участок» → «Система».
// Итог — строка «ИТОГО ПО ФИЛЬТРУ» / «ИТОГО ПО ПОЗИЦИЯМ» над шапкой.
const CONS_COLUMNS = {
  code: ['код позиции'],
  corp: ['корпус / участок'],
  type: ['тип строки'],
  system: ['система / вид работ', 'система / раздел', 'система'],
  name: ['наименование позиции / ресурса', 'наименование работ / ресурса', 'наименование работ'],
  unit: ['ед. изм.'],
  qtyCustomer: ['объем заказчика', 'объём заказчика'],
  qtyGp: ['объем гп', 'объём гп'],
  directMain: ['пз: основные материалы'],
  directAux: ['пз: вспом. материалы'],
  directWorks: ['пз: работы'],
  direct: ['прямые затраты'],
  unitMaterials: ['кп: материал за ед.'],
  unitWorks: ['кп: работа за ед.'],
  materials: ['кп: материалы'],
  works: ['кп: работы'],
  total: ['кп: всего'],
  note: ['примечание исходника', 'примечание'],
  block: ['блок'],
  link: ['связанный код позиции'],
  resQty: ['количество ресурса / ведомости'],
  coefUse: ['коэффициент', 'коэфф. расхода'],
  materialType: ['тип материала', 'тип материала пз'],
  priceMat: ['цена материала источника', 'цена ресурса за единицу'],
  priceWork: ['цена работы источника'],
  delivery: ['доставка за ед.', 'стоимость доставки'],
  resSum: ['пз источника (справочно)', 'стоимость строки пз (справочно)'],
  resType: ['тип строки исходника', 'тип элемента пз'],
  source: ['источник расценки', 'ссылка на кп из пз'],
  resNote: ['примечание су-10', 'примечание гп'],
}
const CONS_REQUIRED = ['code', 'corp', 'type', 'system', 'name', 'total', 'direct', 'link']
const CONS_COLS = 72

// Лист КП в книге: шапка листа КП с ресурсами ПЗ (layout: 'tree'), КП с этапами договора (layout: 'stages'), сводная
// «Укрупненная смета» (layout: 'consolidated') или шапка с номером раздела, номером позиции, названием, единицей и
// коммерческой стоимостью (К14, «Лот 31»).
export function findKpSheet(XLSX, wb) {
  for (const name of wb.SheetNames) {
    const rows = sheetRows(XLSX, wb.Sheets[name])
    if (findHeader(rows, CONS_COLUMNS, CONS_REQUIRED)) {
      // Ресурсные столбцы сводной — правее 40-го: лист перечитывается шире.
      const wide = sheetRows(XLSX, wb.Sheets[name], CONS_COLS)
      return { sheetName: name, rows: wide, header: findHeader(wide, CONS_COLUMNS, CONS_REQUIRED), layout: 'consolidated' }
    }
    for (const layout of TREE_LAYOUTS) {
      const tree = findHeader(rows, layout.cols, layout.required)
      if (tree) return { sheetName: name, rows, header: tree, layout: 'tree' }
    }
    if (findHeader(rows, STAGE_COLUMNS, STAGE_REQUIRED)) {
      const wide = sheetRows(XLSX, wb.Sheets[name], STAGE_COLS)
      return { sheetName: name, rows: wide, header: findHeader(wide, STAGE_COLUMNS, STAGE_REQUIRED), layout: 'stages' }
    }
    const header = findHeader(rows, KP_COLUMNS, KP_REQUIRED)
    // «Смета» тоже содержит «Код», «Наименование», «Ед. изм.» — но не «Номер позиции» + «Коммерческая стоимость».
    if (header && norm(val(rows.find((r) => r.r === header.headerRow), header.cols.total)) !== 'коммерция итого') {
      return { sheetName: name, rows, header }
    }
  }
  return null
}

// Без формул SUBTOTAL и без группировки — по коду: родитель — ближайшая выше строка с кодом-префиксом; строка без
// кода — рядом с предыдущей строкой с кодом. Группа — строка, у которой есть дети.
function nestByCodes(items) {
  const lastByCode = new Map()
  let lastParent = null
  items.forEach((it, index) => {
    if (it.code) {
      const parts = it.code.split('.')
      let parent = null
      for (let k = parts.length - 1; k > 0 && parent === null; k--) {
        const p = lastByCode.get(parts.slice(0, k).join('.'))
        if (p !== undefined) parent = p
      }
      it.parentIndex = parent
      lastByCode.set(it.code, index)
      lastParent = parent
    } else {
      it.parentIndex = lastParent
    }
  })
  for (const it of items) if (it.parentIndex !== null) items[it.parentIndex].range = items[it.parentIndex].range || [0, 0]
}

// Строка-заголовок плоского списка: без единицы, без объёма и без денег («Подготовительные работы и содержание площадки»).
const isHeadingItem = (it) => !it.unit && [it.kp.total, it.kp.materials, it.kp.works, it.kp.qty_gp, it.kp.qty_customer, it.kp.base].every((v) => !v)
// Плоский список без SUBTOTAL, группировки и кодов (27.11.2026, «King & Sons - КП до перекидок»: коды только у 2 строк из
// 1923): по кодам все строки после «1 Фундаменты» уходили внутрь неё. Уровней в файле нет — заголовок становится разделом,
// строки под ним — до следующего заголовка; строки до первого заголовка — сами по себе.
function nestByHeadings(items) {
  let head = null
  items.forEach((it, index) => {
    // Сумм у заголовка в файле нет (0) — сверять его с составом нечего (synthetic).
    if (isHeadingItem(it)) { it.parentIndex = null; it.synthetic = true; head = index; return }
    it.parentIndex = head
  })
  for (const it of items) if (it.parentIndex !== null) items[it.parentIndex].range = items[it.parentIndex].range || [0, 0]
}
// Без формул: по кодам, если они есть хотя бы у половины строк, иначе — по заголовкам.
function nestWithoutSubtotals(items) {
  const coded = items.filter((it) => it.code).length
  if (coded * 2 >= items.length) { nestByCodes(items); return 'codes' }
  nestByHeadings(items)
  return 'headings'
}

export function parseKpWorkbook(XLSX, wb) {
  const found = findKpSheet(XLSX, wb)
  if (!found) return { error: 'kp_header', message: 'Не найден лист КП: нужны столбцы «Номер раздела», «Номер позиции», «Название», «Единица», «Коммерческая стоимость».' }
  if (found.layout === 'tree') return parseKpTreeSheet(found)
  if (found.layout === 'stages') return parseKpStagesSheet(found)
  if (found.layout === 'consolidated') return parseKpConsolidatedSheet(found)
  const { sheetName, rows, header } = found
  const c = header.cols
  const data = rows.filter((r) => r.r > header.headerRow)
  const items = []
  let fileTotals = null
  let hasSubtotals = false
  for (const row of data) {
    const name = text(val(row, c.name))
    const code = codeText(val(row, c.code))
    const pos = posText(val(row, c.pos))
    if (!code && !pos && /^итого/i.test(name)) {
      fileTotals = {
        qtyGp: cellNumber(val(row, c.qtyGp)), qtyCustomer: cellNumber(val(row, c.qtyCustomer)), base: cellNumber(val(row, c.base)),
        materials: cellNumber(val(row, c.materials)), works: cellNumber(val(row, c.works)), total: cellNumber(val(row, c.total)),
      }
      continue
    }
    if (!name && !code && !pos) continue
    const sub = subtotalOf(row, c)
    if (sub) hasSubtotals = true
    items.push({
      sheetRow: row.r,
      code, pos, name,
      unit: text(val(row, c.unit)),
      customerNote: text(val(row, c.customerNote)),
      gpNote: text(val(row, c.gpNote)),
      kp: {
        qty_gp: cellNumber(val(row, c.qtyGp)),
        qty_customer: cellNumber(val(row, c.qtyCustomer)),
        base: cellNumber(val(row, c.base)),
        materials: cellNumber(val(row, c.materials)),
        works: cellNumber(val(row, c.works)),
        total: cellNumber(val(row, c.total)),
        unit_base: cellNumber(val(row, c.unitBase)),
        unit_commercial: cellNumber(val(row, c.unitCommercial)),
        unit_materials: cellNumber(val(row, c.unitMaterials)),
        unit_works: cellNumber(val(row, c.unitWorks)),
      },
      formulas: {
        materials: formula(row, c.materials),
        works: formula(row, c.works),
        total: formula(row, c.total),
      },
      range: sub || null,
      pzInline: c.direct === undefined ? null : {
        direct: cellNumber(val(row, c.direct)),
        direct_main: cellNumber(val(row, c.directMain)),
        direct_aux: cellNumber(val(row, c.directAux)),
        direct_works: cellNumber(val(row, c.directWorks)),
        comm_materials: cellNumber(val(row, c.materials)),
        comm_works: cellNumber(val(row, c.works)),
        comm_total: cellNumber(val(row, c.total)),
        note: text(val(row, c.pzNote)),
        qty_gp: cellNumber(val(row, c.qtyGp)),
      },
    })
  }
  if (!items.length) return { error: 'kp_empty', message: `На листе «${sheetName}» нет строк КП под шапкой.` }

  // Вложенность: строка входит в самый узкий диапазон SUBTOTAL, который её покрывает (диапазоны вложены).
  // Без формул (книга сохранена значениями) — по коду: родитель — ближайшая выше строка с кодом-префиксом.
  const nesting = hasSubtotals ? (nestBySubtotal(items), 'subtotal') : nestWithoutSubtotals(items)
  items.forEach((it, index) => { it.index = index })
  return {
    sheetName, headerRow: header.headerRow, items, fileTotals, hasSubtotals, hasInlinePz: c.direct !== undefined, nesting,
  }
}

// ── КП с этапами договора («Событие 6.2») ───────────────────────────────────
// Сумма строки посчитана от «Кол-ва заказчика» (формула «C19*F19»), а «Кол-во ГП» пусто или 0 (у «События 6.2» — 70 позиций
// с деньгами): объём позиции — кол-во заказчика, иначе у позиции со стоимостью не было бы объёма и цены за единицу. Кол-во ГП
// файла остаётся в kp.qty_gp_file, признак — kp.qty_basis = 'customer'. Строки без денег (кол-во заказчика при «Учтено в …»)
// остаются с ГП, как у К14 (13.11.2026: «ориентируемся только на Количество (ГП)»). Выключатель — здесь.
const QTY_BY_CUSTOMER_FORMULA = true
const QTY_FORMULA_RE = /^\s*=?\s*\$?([A-Z]{1,3})\$?\d+\s*\*/i

// Столбцы этапов справа от КП: «<этап> Материалы, руб.» / «… Работы, руб.» / «… Итого, руб.»; подпись короче — в строке над
// шапкой («ДС №1 01.03.2026»). Процент изменения и пустые столбцы между этапами не нужны.
const STAGE_HEAD_RE = /^(.+?)\s+(материалы|работы|итого)(?:,\s*руб\.?)?$/i
const STAGE_PART = { материалы: 'materials', работы: 'works', итого: 'total' }
export function stageColumns(rows, header) {
  const head = rows.find((r) => r.r === header.headerRow)
  const above = rows.find((r) => r.r === header.headerRow - 1)
  const used = new Set(Object.values(header.cols))
  const byLabel = new Map()
  head?.cells.forEach((cell, i) => {
    if (used.has(i)) return
    const raw = text(cell?.v).replace(/\s+/g, ' ')
    const m = STAGE_HEAD_RE.exec(raw)
    if (!m || /^кп до перекидок/i.test(m[1])) return
    let s = byLabel.get(m[1])
    if (!s) {
      s = { label: m[1], short: text(above?.cells[i]?.v) || m[1], cols: {} }
      byLabel.set(m[1], s)
    }
    const part = STAGE_PART[m[2].toLowerCase()]
    if (s.cols[part] === undefined) s.cols[part] = i
  })
  return [...byLabel.values()].filter((s) => s.cols.total !== undefined || (s.cols.materials !== undefined && s.cols.works !== undefined))
}
function stageValues(row, stages) {
  return stages.map((s) => {
    const m = cellNumber(val(row, s.cols.materials))
    const w = cellNumber(val(row, s.cols.works))
    const t = s.cols.total !== undefined ? cellNumber(val(row, s.cols.total)) : (m === null && w === null ? null : (m || 0) + (w || 0))
    return { materials: m, works: w, total: t }
  })
}

// Итог строки: столбец итога, а без него («Событие 6.1 - КП до перекидок») — материалы + работы.
function stageTotal(row, c) {
  if (c.total !== undefined) return cellNumber(val(row, c.total))
  const m = cellNumber(val(row, c.materials))
  const w = cellNumber(val(row, c.works))
  return m === null && w === null ? null : (m || 0) + (w || 0)
}

// «Забрано» строки: номер тендера, суммы и примечание (09.12.2026). Нет ни номера, ни сумм — null.
const cleanNote = (v) => text(v).split(/\n+/).map((s) => s.replace(/[\s\u00a0]+/g, ' ').trim()).filter(Boolean).join(' · ')
function takenOf(row, c) {
  if (c.tender === undefined && c.takenTotal === undefined && c.takenMaterials === undefined) return null
  const tender = text(val(row, c.tender)).replace(/\s+/g, ' ')
  const m = cellNumber(val(row, c.takenMaterials))
  const w = cellNumber(val(row, c.takenWorks))
  const t = c.takenTotal !== undefined ? cellNumber(val(row, c.takenTotal)) : null
  const total = t ?? (m === null && w === null ? null : (m || 0) + (w || 0))
  if (!tender && total === null) return null
  return { tender, materials: m, works: w, total, note: cleanNote(val(row, c.takenNote)), sheetRow: row.r }
}
// Строка-продолжение «забрано» (у «02.12»: «06.02.01.09 (2)», у 07.04.01 — тот же код без пометки): та же позиция ещё раз,
// без сумм КП, с другим тендером на остаток. Это не позиция сметы — её «забрано» относится к позиции над ней.
const baseCode = (code) => code.replace(/\s*\(\d+\)\s*$/, '')
function isTakenContinuation(row, c, prev, code, name) {
  if (!prev || prev.range) return false
  if ([c.materials, c.works, c.total].some((i) => i !== undefined && val(row, i) !== null && val(row, i) !== '')) return false
  if (!text(val(row, c.tender))) return false
  return nameKey(name) === nameKey(prev.name) || (!!code && baseCode(code) === baseCode(prev.code))
}

function parseKpStagesSheet({ sheetName, rows, header }) {
  const c = header.cols
  const stages = stageColumns(rows, header)
  const custCol = c.qtyCustomer === undefined ? null : colName(c.qtyCustomer)
  const items = []
  const after = []
  let fileTotals = null
  let fileStages = null
  let fileTaken = null
  let ended = false
  let hasSubtotals = false
  let byCustomer = 0
  let continuations = 0
  for (const row of rows) {
    if (row.r <= header.headerRow) continue
    const name = text(val(row, c.name))
    const code = codeText(val(row, c.code))
    if (ended) {
      // Под итогом: строки вне КП («Новые позиции ПСДЦ, отсутствующие в КП») и пояснения этапов под их столбцами.
      if (name) after.push(name)
      for (const s of stages) {
        const note = row.cells[s.cols.materials ?? s.cols.total]?.v
        if (typeof note === 'string' && note.trim() && !s.note) s.note = text(note)
      }
      continue
    }
    if (!code && /^итого/i.test(name)) {
      fileTotals = { materials: cellNumber(val(row, c.materials)), works: cellNumber(val(row, c.works)), total: stageTotal(row, c) }
      fileStages = stageValues(row, stages)
      const t = takenOf(row, c)
      if (t && t.total !== null) fileTaken = { materials: t.materials, works: t.works, total: t.total }
      ended = true
      continue
    }
    if (!name && !code) continue
    const prev = items[items.length - 1]
    if (isTakenContinuation(row, c, prev, code, name)) {
      continuations++
      const t = takenOf(row, c)
      prev.taken = prev.taken || []
      if (t.total !== null) prev.taken.push(t)
      else {
        // Без сумм («Забран полностью в 772?») — вопрос в файле: пояснением к «забрано» позиции, отдельной строкой не
        // распределяется (иначе позиция ушла бы в превышение).
        const extra = [`ещё № ${t.tender}`, t.note].filter(Boolean).join(': ')
        if (prev.taken.length) prev.taken[prev.taken.length - 1].note = [prev.taken[prev.taken.length - 1].note, extra].filter(Boolean).join('; ')
        else prev.taken.push({ ...t, note: extra })
      }
      continue
    }
    const sub = subtotalOf(row, c)
    if (sub) hasSubtotals = true
    const qtyGpFile = cellNumber(val(row, c.qtyGp))
    const qtyCustomer = cellNumber(val(row, c.qtyCustomer))
    const total = stageTotal(row, c)
    const qf = sub ? null : QTY_FORMULA_RE.exec(formula(row, c.materials) || formula(row, c.works) || '')
    const customerBasis = QTY_BY_CUSTOMER_FORMULA && !!qf && qf[1].toUpperCase() === custCol && !qtyGpFile && !!total && !!qtyCustomer
    if (customerBasis) byCustomer++
    const psdcRef = text(val(row, c.psdcRef))
    // «Забрано» группы (если в файле там SUBTOTAL позиций) — сумма её позиций, не своё: распределяются только позиции.
    const taken = sub ? null : takenOf(row, c)
    items.push({
      ...(taken ? { taken: [taken] } : {}),
      sheetRow: row.r,
      code, pos: '', name,
      unit: text(val(row, c.unit)),
      customerNote: '',
      gpNote: text(val(row, c.gpNote)),
      kp: {
        qty_gp: customerBasis ? qtyCustomer : qtyGpFile,
        qty_customer: qtyCustomer,
        base: null,
        materials: cellNumber(val(row, c.materials)),
        works: cellNumber(val(row, c.works)),
        total,
        unit_base: null,
        unit_commercial: null,
        unit_materials: sub ? null : cellNumber(val(row, c.unitMaterials)),
        unit_works: sub ? null : cellNumber(val(row, c.unitWorks)),
        ...(customerBasis ? { qty_basis: 'customer', qty_gp_file: qtyGpFile } : {}),
        ...(psdcRef ? { psdc_ref: psdcRef } : {}),
      },
      formulas: { materials: formula(row, c.materials), works: formula(row, c.works), total: formula(row, c.total) },
      range: sub || null,
      stages: stageValues(row, stages),
      pzInline: null,
    })
  }
  if (!items.length) return { error: 'kp_empty', message: `На листе «${sheetName}» нет строк КП под шапкой.` }
  const nesting = hasSubtotals ? (nestBySubtotal(items), 'subtotal') : nestWithoutSubtotals(items)
  items.forEach((it, index) => { it.index = index })

  const money = (t) => (t ? `${fmtRub(t.total || 0)}${t.materials !== null || t.works !== null ? ` (материалы ${fmtRub(t.materials || 0)}, работы ${fmtRub(t.works || 0)})` : ''}` : '—')
  // Этапы договора (ДГП, ДС) в смету и паспорт не идут (09.12.2026: «ДГП не нужен»); их читает только окно «Цены по
  // документу» администратора — по своему файлу (stages ниже).
  const passport = []
  if (fileTotals) passport.push(['КП до перекидок', `итог ${money(fileTotals)}`])
  const takenItems = items.filter((it) => it.taken?.length)
  if (takenItems.length) {
    const tenders = [...new Set(takenItems.flatMap((it) => it.taken.map((t) => t.tender)).filter(Boolean))]
    passport.push(['Забрано по тендерам (файл)', `${takenItems.length} поз., ${money(fileTaken)}; тендеры ${tenders.map((t) => `№ ${t}`).join('; ')} — распределениями`])
  }
  if (byCustomer) passport.push(['Объём по кол-ву заказчика', `${byCustomer} поз.: «Кол-во ГП» пусто, сумма в файле посчитана от кол-ва заказчика — объём позиции взят тот же`])
  if (after.length) passport.push(['Ниже итога файла (в смету не вошло)', `${after[0]}${after.length > 1 ? ` и ещё строк: ${after.length - 1}` : ''}`])
  return {
    sheetName, headerRow: header.headerRow, items, fileTotals, hasSubtotals, hasInlinePz: false,
    layout: 'stages', nesting, passport,
    stages: stages.map((s, i) => ({ label: s.label, short: s.short, totals: fileStages?.[i] || null, note: s.note || null })),
    qtyByCustomer: byCustomer,
    taken: takenItems.length ? { positions: takenItems.length, continuations, file: fileTaken } : null,
  }
}

// ── Сводная «Укрупненная смета» («Лот 33») ──────────────────────────────────
function parseKpConsolidatedSheet({ sheetName, rows, header }) {
  const c = header.cols
  const positions = []
  const byCode = new Map()
  const resources = []
  let fileTotals = null
  const passport = []
  for (const row of rows) {
    if (row.r < header.headerRow) {
      const first = text(row.cells[0]?.v)
      if (/^итого/i.test(first)) {
        fileTotals = {
          label: first, materials: cellNumber(val(row, c.materials)), works: cellNumber(val(row, c.works)),
          total: cellNumber(val(row, c.total)), direct: cellNumber(val(row, c.direct)),
        }
      } else if (first) passport.push([first])
      continue
    }
    if (row.r === header.headerRow) continue
    const type = norm(val(row, c.type))
    if (type === 'смета') {
      const code = codeText(val(row, c.code))
      const it = {
        sheetRow: row.r, code, pos: '', name: text(val(row, c.name)), unit: text(val(row, c.unit)),
        block: text(val(row, c.block)), corp: text(val(row, c.corp)), system: text(val(row, c.system)),
        customerNote: '', gpNote: text(val(row, c.note)),
        kp: {
          qty_gp: cellNumber(val(row, c.qtyGp)), qty_customer: cellNumber(val(row, c.qtyCustomer)), base: null,
          materials: cellNumber(val(row, c.materials)), works: cellNumber(val(row, c.works)), total: cellNumber(val(row, c.total)),
          unit_base: null, unit_commercial: null,
          unit_materials: cellNumber(val(row, c.unitMaterials)), unit_works: cellNumber(val(row, c.unitWorks)),
        },
        // Суммы КП сводной — сумма КП её ресурсов, а не «объём × цена за ед.» (цена за ед. — справочно, округлена):
        // сверяется только «материалы + работы = всего».
        formulas: {},
        range: null,
        direct: cellNumber(val(row, c.direct)),
        directMain: cellNumber(val(row, c.directMain)), directAux: cellNumber(val(row, c.directAux)), directWorks: cellNumber(val(row, c.directWorks)),
        details: [],
        rawSums: [],
      }
      positions.push(it)
      if (code && !byCode.has(code)) byCode.set(code, it)
    } else if (type === 'ресурс') {
      resources.push(row)
    }
  }
  if (!positions.length) return { error: 'kp_empty', message: `На листе «${sheetName}» нет строк «Смета».` }
  let orphan = 0
  for (const row of resources) {
    const owner = byCode.get(codeText(val(row, c.link)))
    if (!owner) { orphan++; continue }
    const sum = cellNumber(val(row, c.resSum))
    const priceWork = cellNumber(val(row, c.priceWork))
    owner.details.push(resourceRecord({
      type: text(val(row, c.resType)) || 'ресурс', name: val(row, c.name), unit: val(row, c.unit), qty: cellNumber(val(row, c.resQty)),
      price: cellNumber(val(row, c.priceMat)) ?? priceWork, sum, materialType: val(row, c.materialType), coef: cellNumber(val(row, c.coefUse)),
      delivery: cellNumber(val(row, c.delivery)), note: val(row, c.resNote), url: val(row, c.source),
    }))
    owner.rawSums.push(sum)
  }
  // Группы: «Блок» (если есть) → «Корпус / участок» → «Система»; порядок — первого появления, позиции внутри — как в листе.
  const groups = new Map()
  for (const it of positions) {
    const key = [it.block, it.corp, it.system].join('\u0001')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(it)
  }
  const items = []
  const heads = new Map()
  const heading = (path, name, parentIndex) => {
    if (heads.has(path)) return heads.get(path)
    const index = items.length
    items.push({
      sheetRow: null, code: '', pos: '', name, unit: '', customerNote: '', gpNote: '', synthetic: true, parentIndex, range: [0, 0],
      kp: { qty_gp: null, qty_customer: null, base: null, materials: null, works: null, total: null, unit_base: null, unit_commercial: null, unit_materials: null, unit_works: null },
      formulas: {}, pzInline: null,
    })
    heads.set(path, index)
    return index
  }
  const hasBlock = positions.some((it) => it.block)
  for (const list of groups.values()) {
    const { block, corp, system } = list[0]
    let parent = null
    if (hasBlock) parent = heading(`b:${block}`, block || 'Без блока', null)
    parent = heading(`c:${block}|${corp}`, corp || 'Без участка', parent)
    parent = heading(`s:${block}|${corp}|${system}`, system || 'Без системы', parent)
    for (const it of list) {
      const t = resourceTotals(it.details, it.rawSums)
      it.parentIndex = parent
      it.pzInline = {
        direct: it.direct ?? (t.priced ? t.direct : null),
        direct_main: it.directMain ?? (t.priced ? t.main : null),
        direct_aux: it.directAux ?? (t.priced ? t.aux : null),
        direct_works: it.directWorks ?? (t.priced ? t.works : null),
        ...(t.count ? { resources: t.count } : {}),
        ...(t.unpriced ? { unpriced: t.unpriced } : {}),
      }
      it.resDirect = t.priced ? t.direct : null
      delete it.rawSums
      items.push(it)
    }
  }
  items.forEach((it, index) => { it.index = index })
  const vat = passport.find((r) => /ндс/i.test(r[0]))?.[0] || null
  return {
    sheetName, headerRow: header.headerRow, items, fileTotals, hasSubtotals: false, hasInlinePz: true,
    layout: 'consolidated', nesting: 'groups', passport, coefficients: [], vat,
    resources: { count: resources.length, orphan, positions: positions.filter((it) => it.details.length).length },
  }
}

// ── КП с ресурсами ПЗ одним листом ──────────────────────────────────────────
const fmtRub = (v) => `${(Math.round(v * 100) / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₽`
// Примечания без повторов: пустые и совпавшие с уже показанным (примечанием ГП КП) не повторяются.
const distinctNotes = (list, shown = '') => [...new Set(list.filter((s) => s && s !== shown))].join('\n')

// ── Ресурсы ПЗ позиции (состав для окна строки) ─────────────────────────────
// 27.11.2026 (пользователь: «не показываешь, что конкретно входит в позицию КП до перекидок относительно прямых затрат —
// у King & Sons нет позиций „монтаж двери“, „пена“…; сделать детальные данные мат и раб внутри позиций доступными при
// нажатии»). Ресурсы хранятся у строки сметы отдельным полем details (миграция 20270309) и читаются только окном строки:
// у «Алии» и Injoy их по 22–23 тыс. — в общей загрузке таблицы им не место. Запись короткая:
//   t — тип («раб», «мат», «суб-раб», «суб-мат», «раб-комп.», «Работы» …), n — наименование, u — ед. изм., q — кол-во,
//   p — цена за ед., s — сумма (нет — ресурс без цены), m — 'осн' | 'вспом' (материал), k — коэфф. расхода (не 1),
//   dl — доставка за ед., note — примечание ГП, url — источник цены (только http / https).
export const RESOURCE_KEYS = ['t', 'n', 'u', 'q', 'p', 's', 'm', 'k', 'dl', 'note', 'url']
export const isWorkResource = (t) => RESOURCE_WORKS.has(norm(t)) || /^(суб-)?раб/.test(norm(t))
const roundTo = (v, d) => { const f = 10 ** d; return Math.round(v * f) / f }
function materialKind(v) {
  const t = norm(v)
  if (t.startsWith('вспом')) return 'вспом'
  if (t.startsWith('основ')) return 'осн'
  return null
}
export function resourceRecord({ type, name, unit, qty, price, sum, materialType, coef, delivery, note, url }) {
  const out = { t: text(type), n: text(name).slice(0, 1000) }
  if (unit) out.u = text(unit).slice(0, 40)
  if (qty !== null && qty !== undefined) out.q = roundTo(qty, 6)
  if (price !== null && price !== undefined) out.p = roundTo(price, 4)
  if (sum !== null && sum !== undefined) out.s = roundTo(sum, 2)
  const m = isWorkResource(type) ? null : materialKind(materialType)
  if (m) out.m = m
  if (coef !== null && coef !== undefined && coef !== 1) out.k = roundTo(coef, 6)
  if (delivery) out.dl = roundTo(delivery, 4)
  const n = text(note)
  if (n) out.note = n.slice(0, 600)
  const link = text(url)
  if (/^https?:\/\/\S+$/i.test(link)) out.url = link.slice(0, 600)
  return out
}
// Суммы ресурсов: основные / вспомогательные материалы, работы, без цены. raw — суммы файла без округления до копеек
// (у записи ресурса сумма округлена; итог позиции сверяется с файлом по исходным).
export function resourceTotals(list, raw = null) {
  const t = { count: 0, priced: 0, unpriced: 0, direct: 0, main: 0, aux: 0, works: 0 }
  ;(list || []).forEach((r, i) => {
    t.count++
    const sum = raw ? raw[i] : r.s
    if (sum === undefined || sum === null) { t.unpriced++; return }
    t.priced++
    t.direct += sum
    if (isWorkResource(r.t)) t.works += sum
    else if (r.m === 'вспом') t.aux += sum
    else t.main += sum
  })
  return t
}

function addResource(item, type, row, c) {
  const r = item.res
  r.count++
  const sum = cellNumber(val(row, c.direct))
  const coef = cellNumber(val(row, c.coefTotal))
  const isWork = RESOURCE_WORKS.has(type)
  item.details.push(resourceRecord({
    type: text(val(row, c.type)), name: val(row, c.name), unit: val(row, c.unit), qty: cellNumber(val(row, c.qtyGp)),
    price: cellNumber(val(row, c.price)), sum, materialType: val(row, c.materialType), coef: cellNumber(val(row, c.coefUse)),
    delivery: cellNumber(val(row, c.delivery)), note: val(row, c.pzNote) || val(row, c.status), url: val(row, c.link),
  }))
  if (sum === null) {
    r.unpriced++
  } else {
    r.priced++
    r.direct += sum
    if (isWork) r.works += sum
    else if (norm(val(row, c.materialType)).startsWith('вспомогат')) r.aux += sum
    else r.main += sum
  }
  if (coef !== null) {
    r.hasCoef = true
    r.coefTotal += coef
    if (isWork) r.coefWorks += coef
    else r.coefMaterials += coef
  }
}

// Таблица коэффициентов из «Контрольных расчётов» (строка с «раб», «мат», «суб-раб», «суб-мат» и значения под ней) —
// как лист «Коэффициенты» у К14. Пустые во всём блоке столбцы убираются.
function coefficientBlock(tail) {
  const labels = ['раб', 'мат', 'суб-раб', 'суб-мат']
  const at = tail.findIndex((row) => labels.filter((l) => row.cells.some((cell) => norm(cell?.v) === l)).length >= 3)
  if (at < 0) return []
  const block = [tail[at]]
  for (const row of tail.slice(at + 1, at + 6)) {
    if (row.r !== block[block.length - 1].r + 1 || !row.cells.some((cell) => typeof cell?.v === 'number')) break
    block.push(row)
  }
  const width = Math.max(...block.map((row) => row.cells.length))
  const keep = []
  for (let i = 0; i < width; i++) if (block.some((row) => text(row.cells[i]?.v))) keep.push(i)
  const out = block.map((row) => {
    const cells = keep.map((i) => row.cells[i]?.v ?? null)
    while (cells.length && (cells[cells.length - 1] === null || cells[cells.length - 1] === '')) cells.pop()
    return cells
  })
  // Название таблицы — строка прямо над ней с одним текстом («Коэффициенты Alia · версия 1 · …»).
  const prev = tail[at - 1]
  const prevText = prev && prev.r === tail[at].r - 1 ? prev.cells.map((cell) => cell?.v).filter((v) => text(v)) : []
  if (prevText.length === 1 && typeof prevText[0] === 'string') out.unshift([text(prevText[0])])
  return out
}

function parseKpTreeSheet({ sheetName, rows, header }) {
  const c = header.cols
  const items = []
  const preamble = []
  const passport = []
  const resources = { count: 0, unpriced: 0, orphan: 0 }
  let started = false
  let endIndex = rows.length
  let last = null
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (row.r <= header.headerRow) {
      if (row.r === header.headerRow) continue
      // Над шапкой — название и пояснения файла; у «King & Sons» там же итоги («ИТОГО ПО РЕСУРСНОМУ РАСЧЁТУ», «Цена договора
      // · рабочая редакция ДС №14») — строка с наименованием и суммами идёт в итоги файла, как строки без типа у «Алии».
      const name = text(val(row, c.name))
      if (name && [c.total, c.direct, c.materials, c.works].some((k) => typeof val(row, k) === 'number')) {
        preamble.push({
          name,
          materials: cellNumber(val(row, c.materials)), works: cellNumber(val(row, c.works)), total: cellNumber(val(row, c.total)),
          direct: cellNumber(val(row, c.direct)), coefTotal: cellNumber(val(row, c.coefTotal)), note: text(val(row, c.status)),
        })
        continue
      }
      const line = row.cells.map((cell) => text(cell?.v)).filter(Boolean).join(' ')
      if (line) passport.push([line])
      continue
    }
    const type = norm(val(row, c.type))
    if (!type) {
      // Строка без типа: до дерева — итог файла («КП после ДС8, с опционом» …), после — начало контрольных расчётов.
      if (started) { endIndex = i; break }
      const name = text(val(row, c.name))
      if (name) {
        preamble.push({
          name,
          materials: cellNumber(val(row, c.materials)), works: cellNumber(val(row, c.works)), total: cellNumber(val(row, c.total)),
          direct: cellNumber(val(row, c.direct)), coefTotal: cellNumber(val(row, c.coefTotal)), note: text(val(row, c.status)),
        })
      }
      continue
    }
    started = true
    if (isResourceType(type)) {
      resources.count++
      if (last) addResource(last, type, row, c)
      else resources.orphan++
      continue
    }
    const gpNote = text(val(row, c.gpNote))
    last = {
      sheetRow: row.r,
      level: row.level,
      type,
      code: codeText(val(row, c.code)),
      pos: posText(val(row, c.pos)),
      name: text(val(row, c.name)),
      unit: text(val(row, c.unit)),
      customerNote: text(val(row, c.customerNote)),
      gpNote,
      kp: {
        qty_gp: cellNumber(val(row, c.qtyGp)),
        qty_customer: cellNumber(val(row, c.qtyCustomer)),
        base: cellNumber(val(row, c.base)),
        materials: cellNumber(val(row, c.materials)),
        works: cellNumber(val(row, c.works)),
        total: cellNumber(val(row, c.total)),
        unit_base: cellNumber(val(row, c.unitBase)),
        unit_commercial: cellNumber(val(row, c.unitCommercial)),
        unit_materials: cellNumber(val(row, c.unitMaterials)),
        unit_works: cellNumber(val(row, c.unitWorks)),
      },
      formulas: {
        materials: formula(row, c.materials),
        works: formula(row, c.works),
        total: formula(row, c.total),
      },
      range: null,
      res: { count: 0, priced: 0, unpriced: 0, direct: 0, main: 0, aux: 0, works: 0, hasCoef: false, coefTotal: 0, coefMaterials: 0, coefWorks: 0 },
      details: [],
      fileDirect: cellNumber(val(row, c.direct)),
      // «Статус / примечание» и «Примечание ГП (ПЗ)» — примечанием ПЗ, если не повторяют примечание ГП КП.
      pzNote: distinctNotes([text(val(row, c.pzNote)), text(val(row, c.status))], gpNote),
    }
    items.push(last)
  }
  if (!items.length) return { error: 'kp_empty', message: `На листе «${sheetName}» нет строк КП под шапкой.` }

  // План затрат строки — сумма её ресурсов. «Прямые затраты» — известная часть: у ресурса без цены суммы нет.
  // Коммерция — стоимость КП той же строки, как у файла «КП + ПЗ» со столбцами прямых затрат (по ней считается цена за
  // единицу); «ПЗ × коэфф.» — отдельно (coef_*): это расчёт по известным ресурсам, со стоимостью КП он не сведён.
  for (const it of items) {
    const r = it.res
    const k = it.kp
    it.resDirect = r.priced ? r.direct : null
    it.pzInline = {
      // Ни у одного ресурса нет цены — прямые затраты неизвестны, а не 0 (SUBTOTAL пустых ячеек в файле даёт 0; у «Алии»
      // так у 1318 работ; файл: «пустые цены — неизвестные, а не нулевые»).
      direct: r.count && !r.priced ? null : (it.fileDirect ?? it.resDirect),
      direct_main: r.priced ? r.main : null,
      direct_aux: r.priced ? r.aux : null,
      direct_works: r.priced ? r.works : null,
      comm_materials: k.materials,
      comm_works: k.works,
      comm_total: k.total,
      coef_materials: r.hasCoef ? r.coefMaterials : null,
      coef_works: r.hasCoef ? r.coefWorks : null,
      coef_total: r.hasCoef ? r.coefTotal : null,
      note: it.pzNote,
      qty_gp: k.qty_gp,
    }
    if (r.count) {
      it.pzInline.resources = r.count
      if (r.unpriced) it.pzInline.unpriced = r.unpriced
    }
    if (r.unpriced) resources.unpriced += r.unpriced
    delete it.res
    delete it.fileDirect
    delete it.pzNote
  }

  // Вложенность — группировка строк Excel (строка КП — внутри ближайшей выше строки КП с меньшим уровнем). Глубже 7
  // уровней Excel не группирует: там ресурсы стоят на уровне своей работы, поэтому ресурс всегда относится к строке КП
  // над ним, а не по уровню. По кодам такой лист не собрать: у работы тот же код, что у подраздела над ней, позиции ДС
  // стоят после старых строк (у «Алии» по кодам — 105 строк не на месте и итог на 1,2 млрд больше), поэтому без
  // группировки (книга пересохранена без неё) — отказ, а не неверное дерево.
  if (!items.some((it) => it.level > 0)) {
    return { error: 'kp_outline', message: `На листе «${sheetName}» нет группировки строк (кнопок «+» слева) — без неё не понять, что во что вложено. Загрузите файл в том виде, как он сохранён в Excel с группировкой.` }
  }
  const stack = []
  items.forEach((it, index) => {
    while (stack.length && stack[stack.length - 1].level >= it.level) stack.pop()
    it.parentIndex = stack.length ? stack[stack.length - 1].index : null
    stack.push({ level: it.level, index })
  })
  // Группа — строка с вложенными (как у книги без формул): раздел с нулевыми суммами — не заголовок файла.
  for (const it of items) if (it.parentIndex !== null) items[it.parentIndex].range = [0, 0]
  items.forEach((it, index) => { it.index = index })

  // Итог для сверки — строка над деревом в той же базе, что и строки («… в сопоставимой базе НДС 20% …»), иначе
  // первая; прямые затраты — первая строка с ними.
  const withTotal = preamble.filter((p) => p.total !== null)
  const base = withTotal.find((p) => /сопоставим/i.test(p.name)) || withTotal[0] || null
  const fileTotals = base ? {
    label: base.name, materials: base.materials, works: base.works, total: base.total,
    direct: preamble.find((p) => p.direct !== null)?.direct ?? null,
  } : null
  for (const p of preamble) {
    const parts = [
      p.total !== null && `всего ${fmtRub(p.total)}${p.materials !== null || p.works !== null ? ` (материалы ${fmtRub(p.materials || 0)}, работы ${fmtRub(p.works || 0)})` : ''}`,
      p.direct !== null && `ПЗ, известная часть ${fmtRub(p.direct)}`,
      p.coefTotal !== null && `ПЗ × коэфф. ${fmtRub(p.coefTotal)}`,
    ].filter(Boolean)
    passport.push([p.name, [parts.join('; '), p.note].filter(Boolean).join(' — ')])
  }
  const vat = preamble.find((p) => /ндс/i.test(p.note))?.note || passport.find((r) => /ндс/i.test(r[0]))?.[0] || null
  return {
    sheetName, headerRow: header.headerRow, items, fileTotals, hasSubtotals: false, hasInlinePz: true,
    layout: 'tree', nesting: 'outline',
    resources: { ...resources, positions: items.filter((it) => it.pzInline.resources).length },
    passport, coefficients: coefficientBlock(rows.slice(endIndex)), vat,
  }
}

// ── Смета (ПЗ) ──────────────────────────────────────────────────────────────
const PZ_COLUMNS = {
  code: ['код'],
  pos: ['№ п/п'],
  sectionCode: ['код раздела'],
  section: ['раздел'],
  name: ['наименование'],
  note: ['примечание'],
  unit: ['ед. изм.', 'ед. изм', 'единица'],
  qtyCustomer: ['кол-во заказчика'],
  qtyGp: ['кол-во гп'],
  direct: ['прямые затраты'],
  directMain: ['прямые: основные материалы'],
  directAux: ['прямые: вспом. материалы'],
  directWorks: ['прямые: работы'],
  commMaterials: ['коммерция: материалы'],
  commWorks: ['коммерция: работы'],
  commTotal: ['коммерция итого'],
  unitPrice: ['цена за ед. коммерч.'],
  vat: ['ндс'],
  taken: ['забрано'],
  rest: ['остаток'],
  status: ['статус'],
}
const PZ_REQUIRED = ['code', 'name', 'direct', 'commTotal']

// Лист «Паспорт» / «Коэффициенты» / «Вне итога» / «Детализация» — как в файле: непустые строки значениями.
function rawSheet(XLSX, ws, maxCols = 12) {
  return sheetRows(XLSX, ws, maxCols).map((row) => {
    const cells = row.cells.map((cell) => (cell?.v === undefined ? null : cell?.v ?? null))
    while (cells.length && (cells[cells.length - 1] === null || cells[cells.length - 1] === '')) cells.pop()
    return cells
  })
}

const sheetByName = (wb, wanted) => wb.SheetNames.find((n) => norm(n) === norm(wanted))

// ── Прямые затраты с ресурсами («X — прямые затраты.xlsx», 27.11.2026) ──────
// Лист «Прямые затраты» выгрузки расчёта: строка позиции (номер позиции, «№ п/п», наименование, ед. изм., кол-во ГП,
// «Итоговая сумма» = SUBTOTAL её ресурсов) и под ней её ресурсы («Тип элемента» раб / мат / суб-раб / суб-мат / комплекты,
// «Тип материала», кол-во ГП, цена за единицу, итоговая сумма, ссылка на КП, примечания). Позиции стоят в том же порядке,
// что строки листа КП «Комм. затраты» той же выгрузки (у всех 8 объектов 27.11 — один к одному по наименованию), группы —
// SUBTOTAL по диапазону с вложенными позициями. Ресурсы, стоящие прямо под группой до её первой вложенной позиции, —
// собственные ресурсы группы («Событие 6.1»), в итоге они не теряются (pz.direct_own).
const RES_COLUMNS = {
  pos: ['номер позиции'],
  seq: ['№ п/п'],
  type: ['тип элемента'],
  materialType: ['тип материала'],
  name: ['наименование'],
  unit: ['ед. изм.', 'ед. изм'],
  qtyCustomer: ['количество заказчика'],
  coefUse: ['коэфф. расхода', 'коэф. расхода'],
  qtyGp: ['количество гп'],
  delivery: ['стоимость доставки'],
  price: ['цена за единицу'],
  sum: ['итоговая сумма'],
  link: ['ссылка на кп'],
  customerNote: ['примечание заказчика'],
  gpNote: ['примечание гп'],
}
const RES_REQUIRED = ['seq', 'type', 'name', 'qtyGp', 'sum']

export function findResourceSheet(XLSX, wb) {
  const names = [sheetByName(wb, 'Прямые затраты'), ...wb.SheetNames].filter(Boolean)
  for (const name of [...new Set(names)]) {
    const rows = sheetRows(XLSX, wb.Sheets[name])
    const header = findHeader(rows, RES_COLUMNS, RES_REQUIRED)
    if (header) return { sheetName: name, rows, header }
  }
  return null
}

function parsePzResourceSheet({ sheetName, rows, header }) {
  const c = header.cols
  const positions = []
  let cur = null
  let orphan = 0
  let resourceCount = 0
  for (const row of rows) {
    if (row.r <= header.headerRow) continue
    const type = text(val(row, c.type))
    const name = text(val(row, c.name))
    if (type) {
      resourceCount++
      const sum = cellNumber(val(row, c.sum))
      const rec = resourceRecord({
        type, name, unit: val(row, c.unit), qty: cellNumber(val(row, c.qtyGp)), price: cellNumber(val(row, c.price)),
        sum, materialType: val(row, c.materialType), coef: cellNumber(val(row, c.coefUse)),
        delivery: cellNumber(val(row, c.delivery)), note: val(row, c.gpNote), url: val(row, c.link),
      })
      if (cur) { cur.resources.push(rec); cur.rawSums.push(sum) } else orphan++
      continue
    }
    const pos = posText(val(row, c.pos))
    const seq = posText(val(row, c.seq))
    if (!name && !pos && !seq) continue
    cur = {
      sheetRow: row.r,
      code: codeText(val(row, c.pos)),
      seq,
      name,
      unit: text(val(row, c.unit)),
      qtyGp: cellNumber(val(row, c.qtyGp)),
      direct: cellNumber(val(row, c.sum)),
      range: subtotalRange(formula(row, c.sum)),
      gpNote: text(val(row, c.gpNote)),
      customerNote: text(val(row, c.customerNote)),
      resources: [],
      rawSums: [],
    }
    positions.push(cur)
  }
  if (!positions.length) return { error: 'pz_empty', message: `На листе «${sheetName}» нет позиций прямых затрат под шапкой.` }
  // Вложенность — по SUBTOTAL «Итоговой суммы» (диапазон позиции-листа кончается на её последнем ресурсе).
  nestBySubtotal(positions)
  const hasKids = new Set(positions.filter((p) => p.parentIndex !== null).map((p) => p.parentIndex))
  let total = 0
  let resourcesSum = 0
  let unpriced = 0
  const issues = []
  positions.forEach((p, index) => {
    p.index = index
    p.group = hasKids.has(index)
    const t = resourceTotals(p.resources, p.rawSums)
    delete p.rawSums
    p.totals = t
    resourcesSum += t.direct
    unpriced += t.unpriced
    if (p.parentIndex === null) total += p.direct || 0
    // Позиция без вложенных: «Итоговая сумма» = сумма её ресурсов (формула SUBTOTAL файла).
    if (!p.group && p.resources.length && p.direct !== null && !close(t.direct, p.direct)) {
      issues.push({ row: p.sheetRow, code: p.code || p.seq, key: 'direct', expected: t.direct, actual: p.direct })
    }
  })
  return {
    layout: 'resources', sheetName, headerRow: header.headerRow, positions, mastering: [], passport: [], coefficients: [],
    outOfTotal: [], detail: [], summaryTotals: null,
    resources: { count: resourceCount, orphan, unpriced, sum: resourcesSum },
    fileTotal: total, issues,
  }
}

export function parsePzWorkbook(XLSX, wb) {
  let sheetName = sheetByName(wb, 'Смета')
  let rows = sheetName ? sheetRows(XLSX, wb.Sheets[sheetName]) : []
  let header = sheetName ? findHeader(rows, PZ_COLUMNS, PZ_REQUIRED) : null
  if (!header) {
    for (const name of wb.SheetNames) {
      const r = sheetRows(XLSX, wb.Sheets[name])
      const h = findHeader(r, PZ_COLUMNS, PZ_REQUIRED)
      if (h) { sheetName = name; rows = r; header = h; break }
    }
  }
  if (!header) {
    const res = findResourceSheet(XLSX, wb)
    if (res) return parsePzResourceSheet(res)
    return { error: 'pz_header', message: 'Не найден лист «Смета» («Код», «Наименование», «Прямые затраты», «Коммерция итого») или «Прямые затраты» («№ п/п», «Тип элемента», «Наименование», «Количество ГП», «Итоговая сумма»).' }
  }
  const c = header.cols
  const positions = []
  for (const row of rows.filter((r) => r.r > header.headerRow)) {
    const name = text(val(row, c.name))
    const code = codeText(val(row, c.code))
    if (!name && !code) continue
    positions.push({
      sheetRow: row.r,
      code,
      pos: posText(val(row, c.pos)),
      name,
      unit: text(val(row, c.unit)),
      pz: {
        code,
        pos: posText(val(row, c.pos)),
        section_code: codeText(val(row, c.sectionCode)),
        section: text(val(row, c.section)),
        note: text(val(row, c.note)),
        qty_customer: cellNumber(val(row, c.qtyCustomer)),
        qty_gp: cellNumber(val(row, c.qtyGp)),
        direct: cellNumber(val(row, c.direct)),
        direct_main: cellNumber(val(row, c.directMain)),
        direct_aux: cellNumber(val(row, c.directAux)),
        direct_works: cellNumber(val(row, c.directWorks)),
        comm_materials: cellNumber(val(row, c.commMaterials)),
        comm_works: cellNumber(val(row, c.commWorks)),
        comm_total: cellNumber(val(row, c.commTotal)),
        vat: text(val(row, c.vat)),
      },
    })
  }
  // «Освоение»: списания бюджета (дата, код раздела, код позиции, наименование, документ, сумма, комментарий).
  const mastering = []
  const mName = sheetByName(wb, 'Освоение')
  if (mName) {
    const mRows = sheetRows(XLSX, wb.Sheets[mName], 8)
    for (const row of mRows.slice(1)) {
      const sum = cellNumber(row.cells[5]?.v)
      const code = codeText(row.cells[2]?.v)
      if (!code || sum === null) continue
      mastering.push({
        date: row.cells[0]?.v ?? null, sectionCode: codeText(row.cells[1]?.v), code, name: text(row.cells[3]?.v),
        document: text(row.cells[4]?.v), sum, comment: text(row.cells[6]?.v),
      })
    }
  }
  const passportName = sheetByName(wb, 'Паспорт')
  const passport = passportName ? rawSheet(XLSX, wb.Sheets[passportName], 2) : []
  const coefName = sheetByName(wb, 'Коэффициенты')
  const summaryName = sheetByName(wb, 'Сводка')
  const outName = sheetByName(wb, 'Вне итога')
  const detName = sheetByName(wb, 'Детализация')
  let summaryTotals = null
  if (summaryName) {
    for (const r of rawSheet(XLSX, wb.Sheets[summaryName], 9)) {
      if (norm(r[1]) === 'итого') summaryTotals = { count: cellNumber(r[2]), direct: cellNumber(r[3]), materials: cellNumber(r[4]), works: cellNumber(r[5]), total: cellNumber(r[6]), taken: cellNumber(r[7]), rest: cellNumber(r[8]) }
    }
  }
  return {
    sheetName,
    headerRow: header.headerRow,
    positions,
    mastering,
    passport,
    coefficients: coefName ? rawSheet(XLSX, wb.Sheets[coefName], 6) : [],
    outOfTotal: outName ? rawSheet(XLSX, wb.Sheets[outName], 10) : [],
    detail: detName ? rawSheet(XLSX, wb.Sheets[detName], 10) : [],
    summaryTotals,
  }
}

// Какой это файл: 'both' (КП и план затрат в одной книге: лист КП + лист «Смета», или лист КП с прямыми затратами) |
// 'kp' | 'pz' | null. У сметы есть лист «Смета» с «Прямыми затратами».
export function detectEstimateWorkbook(XLSX, wb) {
  const pz = parsePzWorkbook(XLSX, wb)
  const pzOk = !pz.error && pz.positions.length > 0
  const kp = findKpSheet(XLSX, wb)
  // Лист «Смета» сам похож на КП («Код», «Наименование», «Ед. изм.»), но не им: КП — другой лист книги.
  const kpOk = !!kp && (!pzOk || kp.sheetName !== pz.sheetName)
  if (kpOk && (pzOk || kp.header.cols.direct !== undefined)) return 'both'
  if (pzOk) return 'pz'
  if (kpOk) return 'kp'
  return null
}

// ── Сборка строк сметы ──────────────────────────────────────────────────────
// kind: title — заголовок без сумм («Корпус 14»); section — раздел (верхний уровень); group — группа; aggregate —
// укрупнённая позиция КП (своя единица и объём, состав — подробные позиции ниже); position — позиция; note — строка
// без единицы и сумм; adjust — техническая строка ПЗ вне КП («Округление до копеек»).
export const ROW_KINDS = ['title', 'section', 'group', 'aggregate', 'position', 'note', 'adjust']

// Раздел листа с ресурсами ПЗ — раздел, даже с единицей («King & Sons»: «Планировочная организация земельного участка» —
// «компл», 1). Подраздел с единицей — укрупнённая позиция, как раньше (у «Алии» — «Фундаменты»).
const GROUP_TYPES = new Set(['раздел'])
function kindOf(it, hasChildren) {
  if (hasChildren || it.range) {
    if (it.unit && !GROUP_TYPES.has(it.type)) return 'aggregate'
    return it.parentIndex === null ? 'section' : 'group'
  }
  if (it.unit) return 'position'
  const k = it.kp
  const empty = [k.total, k.materials, k.works, k.qty_gp, k.qty_customer].every((v) => !v)
  if (empty && it.parentIndex === null) return 'title'
  return empty ? 'note' : 'position'
}

// Сверка формул файла: позиция — материалы = Кол-во ГП × за ед. материалов, работы = Кол-во ГП × за ед. работ,
// итог = материалы + работы; группа — сумма вложенных строк; итог файла — сумма позиций; у листа с ресурсами ПЗ —
// ещё «ПЗ · известная часть» строки = сумма её ресурсов и итог прямых затрат.
const GROUP_KEYS = ['materials', 'works', 'total']
function checkFormulas(items, children, fileTotals) {
  const issues = []
  // Сумма группы — снизу вверх: у вложенной группы берётся её посчитанная сумма, а не значение в файле. Иначе одна
  // группа, неверная в файле (у «Алии» — заголовок подраздела с постоянным 0 над оценённой работой), давала бы
  // расхождение ещё и у всех предков, хотя их SUBTOTAL верны. У книги с верными суммами групп результат тот же.
  const computed = new Map()
  for (let i = items.length - 1; i >= 0; i--) {
    const ch = children.get(items[i].index)
    if (!ch) continue
    const s = { materials: 0, works: 0, total: 0 }
    for (const c of ch) {
      const sub = computed.get(c)
      for (const key of GROUP_KEYS) s[key] += sub ? sub[key] : (items[c].kp[key] || 0)
    }
    computed.set(items[i].index, s)
  }
  for (const it of items) {
    const k = it.kp
    if (it.resDirect !== undefined && it.resDirect !== null && !close(it.resDirect, it.pzInline?.direct)) {
      issues.push({ row: it.sheetRow, code: it.code, key: 'direct', expected: it.resDirect, actual: it.pzInline?.direct ?? null })
    }
    if (children.has(it.index)) {
      if (it.synthetic) continue
      const s = computed.get(it.index)
      for (const key of GROUP_KEYS) {
        if (!close(s[key], k[key])) issues.push({ row: it.sheetRow, code: it.code, key, expected: s[key], actual: k[key] })
      }
    } else if (it.unit) {
      if (k.unit_materials !== null && k.qty_gp !== null && it.formulas.materials && !close(k.qty_gp * k.unit_materials, k.materials)) {
        issues.push({ row: it.sheetRow, code: it.code, key: 'materials', expected: k.qty_gp * k.unit_materials, actual: k.materials })
      }
      if (k.unit_works !== null && k.qty_gp !== null && it.formulas.works && !close(k.qty_gp * k.unit_works, k.works)) {
        issues.push({ row: it.sheetRow, code: it.code, key: 'works', expected: k.qty_gp * k.unit_works, actual: k.works })
      }
      if (!close((k.materials || 0) + (k.works || 0), k.total)) {
        issues.push({ row: it.sheetRow, code: it.code, key: 'total', expected: (k.materials || 0) + (k.works || 0), actual: k.total })
      }
    }
  }
  const leaves = items.filter((it) => !children.has(it.index))
  const leafSum = (key) => leaves.reduce((s, it) => s + (it.kp[key] || 0), 0)
  const totals = { materials: leafSum('materials'), works: leafSum('works'), total: leafSum('total') }
  if (items.some((it) => it.resDirect !== undefined)) totals.direct = leaves.reduce((s, it) => s + (it.pzInline?.direct || 0), 0)
  if (fileTotals) {
    for (const key of ['materials', 'works', 'total', 'direct']) {
      if (fileTotals[key] === null || fileTotals[key] === undefined || totals[key] === undefined) continue
      // Итог файла в целых рублях («Алия»: строка ИТОГО округлена до рубля, сумма позиций — с копейками) — допуск рубль.
      const tol = Number.isInteger(fileTotals[key]) && Math.abs(fileTotals[key]) >= 1e6 ? 1 : 0.05
      if (Math.abs(totals[key] - fileTotals[key]) > tol) issues.push({ row: null, code: 'ИТОГО', key, expected: totals[key], actual: fileTotals[key] })
    }
  }
  return { issues, totals }
}

// Строки сметы из КП и/или сметы ПЗ. Возвращает { rows, meta, stats } или { error, message }.
// Позиции файла «прямые затраты» к строкам КП: по порядку (выгрузка одна — порядок тот же) с проверкой наименования;
// строка вставлена или удалена в одном из файлов — ищется чуть дальше по порядку, затем по «№ п/п» = «Номер позиции» КП
// или по коду; наименование совпадает всегда. Map(индекс строки КП → позиция ПЗ).
// Ключ связи — наименование без пометки в начале («[ДОП] Монтаж шлагбаума» в КП «События 6.1» — «Монтаж шлагбаума» 940.1
// в прямых затратах) и без точки в конце.
const linkKey = (s) => nameKey(s).replace(/^\[[^\]]{1,16}\]\s*/, '').replace(/[\s.,;:]+$/, '')
const LINK_LOOKAHEAD = 30
export function linkResourcePositions(items, positions) {
  const out = new Map()
  const used = new Set()
  const bySeq = new Map()
  const byCode = new Map()
  const byName = new Map()
  const keys = positions.map((p) => linkKey(p.name))
  positions.forEach((p, i) => {
    if (p.seq && !bySeq.has(p.seq)) bySeq.set(p.seq, p)
    if (p.code && !byCode.has(p.code)) byCode.set(p.code, p)
    if (!byName.has(keys[i])) byName.set(keys[i], [])
    byName.get(keys[i]).push(p)
  })
  const misses = []
  let j = 0
  for (const it of items) {
    const key = linkKey(it.name)
    let hit = -1
    for (let k = j; k < Math.min(positions.length, j + LINK_LOOKAHEAD); k++) {
      if (!used.has(positions[k]) && keys[k] === key) { hit = k; break }
    }
    let p = hit >= 0 ? positions[hit] : null
    if (!p) p = [bySeq.get(it.pos), byCode.get(it.code)].find((x) => x && !used.has(x) && linkKey(x.name) === key) || null
    if (!p) { misses.push(it); continue }
    out.set(it.index, p)
    used.add(p)
    if (hit >= 0) j = hit + 1
  }
  // Строка перенесена далеко (дополнительные позиции КП — в конце файла, в прямых затратах — внутри своих разделов):
  // первая свободная позиция с тем же наименованием.
  for (const it of misses) {
    const p = (byName.get(linkKey(it.name)) || []).find((x) => !used.has(x))
    if (!p) continue
    out.set(it.index, p)
    used.add(p)
  }
  return out
}

// План затрат строки КП из позиции файла «прямые затраты»: сумма позиции, её разбивка по ресурсам, число ресурсов.
function resourcePz(rp, it) {
  const t = rp.totals
  const pzOut = {
    direct: rp.direct ?? (t.priced ? roundTo(t.direct, 2) : null),
    direct_main: t.priced ? roundTo(t.main, 2) : null,
    direct_aux: t.priced ? roundTo(t.aux, 2) : null,
    direct_works: t.priced ? roundTo(t.works, 2) : null,
    sheet_row: rp.sheetRow,
  }
  if (t.count) pzOut.resources = t.count
  if (t.unpriced) pzOut.unpriced = t.unpriced
  if (rp.gpNote && rp.gpNote !== it.gpNote) pzOut.note = rp.gpNote
  // Кол-во ГП прямых затрат — только если не как у КП.
  if (rp.qtyGp !== null && Math.abs((rp.qtyGp || 0) - (it.kp.qty_gp || 0)) > 1e-6) pzOut.qty_gp = rp.qtyGp
  return pzOut
}
// Вложенные позиции ПЗ (строка КП без вложенных против группы ПЗ — структуры файлов разошлись: ресурсы вложенных
// показываются у строки КП, а сами вложенные не становятся строками «только плана затрат», иначе прямые затраты дважды).
function pzDescendants(rp, positions) {
  const out = []
  for (let i = rp.index + 1; i < positions.length; i++) {
    let a = positions[i].parentIndex
    while (a !== null && a !== undefined && a > rp.index) a = positions[a].parentIndex
    if (a === rp.index) out.push(positions[i])
    else if (a === null || a === undefined || a < rp.index) break
  }
  return out
}

export function buildEstimateRows({ kp = null, pz = null, kpFileName = '', pzFileName = '' } = {}) {
  if (!kp && !pz) return { error: 'no_files', message: 'Нужен файл КП, файл сметы ПЗ или оба.' }
  if (!kp && pz?.layout === 'resources') return { error: 'pz_without_kp', message: 'Файл «прямые затраты» загружается вместе с файлом «КП до перекидок» той же выгрузки: позиции сметы берутся из КП.' }
  const rows = []
  // «Забрано» по тендерам из файла КП (09.12.2026) — после загрузки становится распределениями (takenToAllocations).
  const taken = []
  const stats = { kpRows: 0, pzPositions: pz?.positions?.length || 0, linked: 0, pzOnly: 0, kpLeavesWithoutPz: 0 }
  let formulaCheck = { issues: [], totals: null }

  if (kp) {
    const children = new Map()
    for (const it of kp.items) {
      if (it.parentIndex === null || it.parentIndex === undefined) continue
      if (!children.has(it.parentIndex)) children.set(it.parentIndex, [])
      children.get(it.parentIndex).push(it.index)
    }
    formulaCheck = checkFormulas(kp.items, children, kp.fileTotals)
    // ПЗ к строке КП: по «№ п/п» = «Номер позиции»; не нашлось — по коду и наименованию.
    const pzByPos = new Map()
    const pzByCodeName = new Map()
    for (const p of pz?.positions || []) {
      if (p.pos) pzByPos.set(p.pos, p)
      pzByCodeName.set(`${p.code}|${nameKey(p.name)}`, p)
    }
    const used = new Set()
    const level = new Map()
    const resLink = pz?.layout === 'resources' ? linkResourcePositions(kp.items, pz.positions) : null
    const linkedPz = new Set(resLink ? resLink.values() : [])
    const pzCheck = resLink ? { base_mismatch: 0, base_examples: [], direct: 0, unlinked: 0 } : null
    for (const it of kp.items) {
      const parent = it.parentIndex ?? null
      const lv = parent === null ? 1 : (level.get(parent) || 1) + 1
      level.set(it.index, lv)
      const hasChildren = children.has(it.index)
      const kind = kindOf(it, hasChildren)
      let p = null
      let details = it.details?.length ? it.details : null
      if (resLink) {
        // Файл «прямые затраты»: у позиции — её сумма и ресурсы, у группы — только собственные ресурсы (если есть).
        const rp = resLink.get(it.index)
        if (rp) {
          used.add(rp)
          stats.linked++
          if (!hasChildren) {
            p = { pz: resourcePz(rp, it), direct: true }
            details = rp.resources
            if (rp.group) {
              // В КП — позиция, в прямых затратах — группа («Событие 6.1», «Установка сантехники и аксессуаров 1-го этажа»):
              // вложенные, связанные с соседними строками КП, считаются у них; здесь — свои ресурсы и несвязанные вложенные.
              const inner = pzDescendants(rp, pz.positions).filter((x) => !linkedPz.has(x))
              for (const x of inner) used.add(x)
              const all = [rp, ...inner.filter((x) => !x.group || x.resources.length)]
              details = all.flatMap((x) => x.resources)
              const t = all.reduce((acc, x) => {
                for (const k of ['direct', 'main', 'aux', 'works', 'count', 'priced', 'unpriced']) acc[k] += x.totals[k]
                return acc
              }, { direct: 0, main: 0, aux: 0, works: 0, count: 0, priced: 0, unpriced: 0 })
              p = { pz: resourcePz({ ...rp, direct: roundTo(t.direct, 2), totals: t }, it), direct: true }
            }
            pzCheck.direct += p.pz.direct || 0
            const base = it.kp.base
            if (base !== null && base !== undefined && p.pz.direct !== null && Math.abs(base - p.pz.direct) > Math.max(0.05, Math.abs(base) * 1e-9)) {
              pzCheck.base_mismatch++
              if (pzCheck.base_examples.length < 20) pzCheck.base_examples.push({ row: it.sheetRow, code: it.pos || it.code, name: it.name.slice(0, 120), base, direct: p.pz.direct })
            }
          } else if (rp.resources.length) {
            const own = rp.totals
            p = { pz: { direct_own: roundTo(own.direct, 2), resources: own.count, ...(own.unpriced ? { unpriced: own.unpriced } : {}), sheet_row: rp.sheetRow }, direct: true }
            details = rp.resources
            pzCheck.direct += own.direct
          }
        } else if (kind === 'position') stats.kpLeavesWithoutPz++
      } else if (!hasChildren && kind !== 'title') {
        if (!pz && it.pzInline) {
          // Один файл: план затрат — столбцами той же строки.
          if (it.pzInline.direct !== null || it.pzInline.comm_total) p = { pz: { ...it.pzInline }, sheetRow: it.sheetRow, inline: true }
        } else {
          p = (it.pos && pzByPos.get(it.pos)) || pzByCodeName.get(`${it.code}|${nameKey(it.name)}`) || null
          if (p && used.has(p)) p = null
        }
        if (p) { used.add(p); stats.linked++ } else if (kind === 'position') stats.kpLeavesWithoutPz++
      }
      rows.push({
        row_no: rows.length + 1,
        parent_row_no: parent === null ? null : parent + 1,
        level: lv,
        kind,
        code: it.code || null,
        pos_no: it.pos || null,
        name: it.name,
        unit: it.unit || null,
        customer_note: it.customerNote || null,
        gp_note: it.gpNote || null,
        kp: { ...it.kp, sheet_row: it.sheetRow },
        pz: p ? (p.direct ? p.pz : slimPz(p, it)) : null,
        ...(details?.length ? { details } : {}),
      })
      for (const t of it.taken || []) taken.push({ row_no: rows.length, ...t })
    }
    stats.kpRows = kp.items.length
    if (resLink) {
      // Позиции прямых затрат без строки КП: позиция с ресурсами — строкой «только план затрат» в конец (в итог КП не
      // входит, в прямые затраты — да); группа без своих ресурсов — нет (её деньги — у вложенных).
      for (const rp of pz.positions) {
        if (used.has(rp)) continue
        pzCheck.unlinked++
        if (rp.group && !rp.resources.length) continue
        stats.pzOnly++
        const own = rp.group ? rp.totals : null
        const pzRow = own
          ? { direct_own: roundTo(own.direct, 2), resources: own.count, sheet_row: rp.sheetRow }
          : resourcePz(rp, { gpNote: '', kp: { qty_gp: rp.qtyGp } })
        pzCheck.direct += own ? own.direct : (pzRow.direct || 0)
        rows.push({
          row_no: rows.length + 1, parent_row_no: null, level: 1, kind: 'position', code: rp.code || null, pos_no: rp.seq || null,
          name: rp.name, unit: rp.unit || null, customer_note: rp.customerNote || null, gp_note: rp.gpNote || null, kp: null,
          pz: { ...pzRow, qty_gp: rp.qtyGp }, ...(rp.resources.length ? { details: rp.resources } : {}),
        })
      }
      // Итог прямых затрат файла (сумма позиций верхнего уровня) против разобранного — в сверку формул.
      if (pz.fileTotal !== null && Math.abs(pzCheck.direct - pz.fileTotal) > 0.05) {
        formulaCheck.issues.push({ row: null, code: 'ИТОГО ПЗ', key: 'direct', expected: pzCheck.direct, actual: pz.fileTotal })
      }
      formulaCheck.issues.push(...pz.issues)
      formulaCheck.totals = { ...(formulaCheck.totals || {}), direct: pzCheck.direct }
    } else {
      // Строки ПЗ без КП — в конец (техническое округление и т. п.); в КП их нет — и в его суммах тоже.
      for (const p of pz?.positions || []) {
        if (used.has(p)) continue
        stats.pzOnly++
        rows.push({ ...pzOnlyRow(p, rows.length + 1, null, 1), kp: null })
      }
    }
    if (pzCheck) stats.pzCheck = pzCheck
  } else {
    // Только смета ПЗ: разделы — по «Коду раздела», позиции под ними.
    const sections = new Map()
    for (const p of pz.positions) {
      const isAdjust = /^округл/i.test(p.code)
      if (isAdjust) continue
      const key = p.pz.section_code || '—'
      if (!sections.has(key)) {
        rows.push({
          row_no: rows.length + 1, parent_row_no: null, level: 1, kind: 'section', code: key === '—' ? null : key, pos_no: null,
          name: p.pz.section || `Раздел ${key}`, unit: null, customer_note: null, gp_note: null, kp: null, pz: null,
        })
        sections.set(key, rows.length)
      }
      rows.push(pzOnlyRow(p, rows.length + 1, sections.get(key), 2))
    }
    for (const p of pz.positions.filter((x) => /^округл/i.test(x.code))) rows.push(pzOnlyRow(p, rows.length + 1, null, 1))
    stats.pzOnly = pz.positions.length
  }

  // Ключ строки — для переноса отметок на новую версию файла: номер позиции + наименование (+ код для строк без номера).
  const seen = new Map()
  for (const r of rows) {
    let key = fitRowKey(r.pos_no ? `p:${r.pos_no}|${nameKey(r.name)}` : `c:${r.code || ''}|${nameKey(r.name)}|${r.kind}`)
    const n = (seen.get(key) || 0) + 1
    seen.set(key, n)
    if (n > 1) key += `#${n}`
    r.row_key = key
  }

  const meta = {
    parser: KP_ESTIMATE_PARSER_VERSION,
    title: titleFrom(pz, kp, kpFileName || pzFileName),
    kp_file: kp ? {
      name: kpFileName, sheet: kp.sheetName, header_row: kp.headerRow, has_subtotals: kp.hasSubtotals, totals: kp.fileTotals,
      inline_pz: !pz && !!kp.hasInlinePz,
      ...(kp.layout ? { layout: kp.layout, nesting: kp.nesting, resources: kp.resources } : {}),
      ...(kp.taken ? { taken: kp.taken } : {}),
    } : null,
    pz_file: pz ? {
      name: pzFileName, sheet: pz.sheetName, header_row: pz.headerRow, totals: pz.summaryTotals,
      ...(pz.layout === 'resources' ? { layout: 'resources', file_total: pz.fileTotal, resources: pz.resources } : {}),
    } : null,
    // Лист КП с ресурсами ПЗ несёт паспорт (итоги над деревом) и коэффициенты сам.
    passport: pz?.passport?.length ? pz.passport : (kp?.passport || []),
    coefficients: pz?.coefficients?.length ? pz.coefficients : (kp?.coefficients || []),
    out_of_total: pz?.outOfTotal || [],
    detail: pz?.detail || [],
    vat: vatFrom(pz) || kp?.vat || null,
    pz_sections: pzSections(pz),
    formula_check: { issues: formulaCheck.issues.slice(0, 50), issue_count: formulaCheck.issues.length, totals: formulaCheck.totals },
    stats,
    row_count: rows.length,
  }
  for (const r of rows) {
    if (r.pz && r.pz.vat === meta.vat) delete r.pz.vat
    // Пустые поля kp / pz в базу не пишутся: таблица читает их как «нет значения» (?? / num), а строк у сметы — тысячи.
    if (r.kp) r.kp = compactObject(r.kp)
    if (r.pz) r.pz = compactObject(r.pz)
  }
  return { rows, meta, stats, mastering: pz?.mastering || [], taken }
}

const compactObject = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== ''))

function pzOnlyRow(p, rowNo, parentRowNo, level) {
  const isAdjust = /^округл/i.test(p.code)
  return {
    row_no: rowNo,
    parent_row_no: parentRowNo,
    level,
    kind: isAdjust ? 'adjust' : 'position',
    code: p.code || null,
    pos_no: p.pos || null,
    name: p.name,
    unit: p.unit || null,
    customer_note: null,
    gp_note: null,
    kp: {
      qty_gp: p.pz.qty_gp, qty_customer: p.pz.qty_customer, base: p.pz.direct, materials: p.pz.comm_materials, works: p.pz.comm_works,
      total: p.pz.comm_total, unit_base: null, unit_commercial: null, unit_materials: null, unit_works: null, sheet_row: null,
    },
    pz: slimPz(p, null),
  }
}

// ПЗ строки без повторов: код и номер — только если отличаются от КП, название раздела — один раз в meta.pz_sections
// (у К14 полное название раздела в каждой позиции — треть всего объёма), НДС — только если не как у сметы.
function slimPz(p, kpItem) {
  if (p.inline) {
    const rest = { ...p.pz }
    delete rest.qty_gp
    return { ...rest, sheet_row: p.sheetRow }
  }
  const { code, pos, ...rest } = p.pz
  delete rest.section
  const out = { ...rest, sheet_row: p.sheetRow }
  if (!kpItem || code !== (kpItem.code || '')) out.code = code
  if (!kpItem || pos !== (kpItem.pos || '')) out.pos = pos
  return out
}

function pzSections(pz) {
  const out = {}
  for (const p of pz?.positions || []) if (p.pz?.section_code && p.pz.section && !(p.pz.section_code in out)) out[p.pz.section_code] = p.pz.section
  return out
}

function titleFrom(pz, kp, fileName) {
  const pass = (pz?.passport || []).find((r) => norm(r[0]) === 'объект')
  if (pass?.[1]) return text(pass[1])
  if (pz?.passport?.[0]?.[0] && pz.passport[0].length === 1) return text(pz.passport[0][0])
  const title = kp?.items?.find((it) => kindOf(it, false) === 'title' && it.parentIndex === null)
  if (title?.name) return title.name
  // Имя файла: «Событие_6_2_КП_до_перекидок,_ДГП,_Допники» — подчёркивания пробелами.
  return String(fileName || 'Смета').replace(/\.(xlsx|xlsm|xls)$/i, '').replace(/_+/g, ' ').trim()
}

function vatFrom(pz) {
  const pass = (pz?.passport || []).find((r) => norm(r[0]) === 'ндс в этой смете')
  if (pass?.[1]) return text(pass[1])
  const first = pz?.positions?.find((p) => p.pz?.vat)
  return first?.pz.vat || null
}

// Списания листа «Освоение» → распределения: объём = сумма / цена за единицу позиции (бюджет у сметы — в рублях,
// распределения у портала — в объёме). Документ — подписью тендера, комментарий — примечанием.
export function masteringToAllocations(mastering, rows) {
  const byCode = new Map()
  // Код позиции ПЗ: свой, если отличается от КП, иначе код строки (slimPz не повторяет одинаковый).
  for (const r of rows) if (r.pz && (r.pz.code ?? r.code)) byCode.set(r.pz.code ?? r.code, r)
  const out = []
  const skipped = []
  for (const m of mastering || []) {
    const row = byCode.get(m.code)
    const qty = row ? rowQuantity(row) : null
    const total = row?.pz?.comm_total ?? row?.kp?.total
    if (!row || !qty || !total) { skipped.push(m); continue }
    const price = total / qty
    out.push({
      row_no: row.row_no,
      tender_label: m.document || 'Освоение',
      pz_qty: Math.round((m.sum / price) * 1e6) / 1e6,
      note: [m.comment, m.date ? `из листа «Освоение» от ${m.date}` : 'из листа «Освоение»'].filter(Boolean).join('; '),
    })
  }
  return { allocations: out, skipped }
}

// «Забрано» файла КП → распределения (09.12.2026, «Событие_6_2_КП_ДГП_ДС 02.12»: «тендеры, из которых забиралось, и сколько
// забиралось, указать на сайте, как уже можно вручную»).
//   • тендер — по «№» тендеров объекта (pickers.tenders, public_tender_number), подрядчик — его единственный победитель;
//     нет такого номера у объекта — подписью «№ …» без карточки тендера; два номера в ячейке («225, 480») — одной строкой
//     «№ 225, 480» на всю сумму (решение владельца 09.12.2026), подрядчик — общий единственный победитель обоих, если есть;
//   • позиция забрана целиком одним тендером (сумма = стоимость КП) — всем объёмом; частично, несколькими тендерами или у
//     позиции нет объёма — суммой без объёма (amount, 09.12.2026: «добавь возможность забирать деньги без указания объёма»;
//     миграция 20270314 — без неё amounts = false, такие записи не пишутся и считаются в moneySkipped);
//   • позиция без стоимости КП, «забранная полностью», — всем объёмом; запись без суммы (вопрос в файле) — не пишется.
// Примечание распределения — «Примечание» файла и забранные суммы.
const sameMoney = (a, b) => Math.abs((a || 0) - (b || 0)) <= Math.max(0.01, Math.abs(b || 0) * 1e-9)
export const tenderNumbers = (s) => String(s || '').split(/[,;]+|\s+и\s+/).map((x) => x.replace(/^№\s*/, '').trim()).filter(Boolean)
export function takenToAllocations(taken, rows, pickers = null, { amounts = true } = {}) {
  const byNo = new Map(rows.map((r) => [r.row_no, r]))
  const tenderByNo = new Map()
  for (const t of pickers?.tenders || []) {
    const k = t.public_tender_number === null || t.public_tender_number === undefined ? '' : String(t.public_tender_number).trim()
    if (k && !tenderByNo.has(k)) tenderByNo.set(k, t)
  }
  const cpById = new Map((pickers?.counterparties || []).map((c) => [c.id, c]))
  const winnersOf = (id) => new Set((pickers?.winners || []).filter((w) => w.tender_id === id).map((w) => w.counterparty_id).filter((x) => cpById.has(x)))
  const perRow = new Map()
  for (const t of taken || []) {
    if (!perRow.has(t.row_no)) perRow.set(t.row_no, [])
    perRow.get(t.row_no).push(t)
  }
  const allocations = []
  const skipped = []
  const found = new Set()
  const missing = new Set()
  const stats = { volume: 0, money: 0, moneySum: 0, moneySkipped: 0 }
  for (const [rowNo, list] of perRow) {
    const row = byNo.get(rowNo)
    if (!row || !(row.kind === 'position' || row.kind === 'adjust')) { skipped.push({ row_no: rowNo, reason: 'not_position' }); continue }
    const qty = rowQuantity(row)
    const total = Number(row.kp?.total) || 0
    const priced = list.filter((t) => t.total !== null && t.total !== undefined)
    const whole = priced.length === 1 && qty > 0 && sameMoney(priced[0].total, total)
    const byPair = new Map()
    for (const t of list) {
      if (t.total === null || t.total === undefined) { skipped.push({ row_no: rowNo, code: row.code, reason: 'no_sum', tender: t.tender }); continue }
      let part
      if (whole) part = { pz_qty: qty, amount: null }
      else if (t.total > 0) {
        if (!amounts) { stats.moneySkipped++; skipped.push({ row_no: rowNo, code: row.code, reason: 'no_amount_column', tender: t.tender }); continue }
        part = { pz_qty: 0, amount: roundTo(t.total, 2) }
      } else { skipped.push({ row_no: rowNo, code: row.code, reason: 'zero', tender: t.tender }); continue }
      const nums = tenderNumbers(t.tender)
      const tenders = nums.map((x) => tenderByNo.get(x) || null)
      nums.forEach((x, i) => (tenders[i] ? found : missing).add(x))
      const single = nums.length === 1 ? tenders[0] : null
      let cp = null
      if (tenders.length && tenders.every(Boolean)) {
        const sets = tenders.map((x) => winnersOf(x.id))
        const common = [...sets[0]].filter((id) => sets.every((s) => s.has(id)))
        if (common.length === 1) cp = cpById.get(common[0])
      }
      const target = {
        tender_id: single?.id || null,
        tender_label: nums.length ? `№ ${nums.join(', ')}` : null,
        counterparty_id: cp?.id || null,
        counterparty_name: cp?.name || null,
      }
      if (!target.tender_label) { skipped.push({ row_no: rowNo, code: row.code, reason: 'no_tender' }); continue }
      const sums = t.materials !== null || t.works !== null
        ? `${fmtRub(t.total)} (материалы ${fmtRub(t.materials || 0)}, работы ${fmtRub(t.works || 0)})` : fmtRub(t.total)
      const note = [t.note, `в файле забрано ${sums}`].filter(Boolean).join('; ').slice(0, 2000)
      const key = `${target.tender_id || target.tender_label.toLowerCase()}|${target.counterparty_id || ''}`
      const same = byPair.get(key)
      if (same) {
        // Тот же тендер второй строкой у позиции — одна запись (пара «тендер + подрядчик» у позиции одна).
        if (part.amount !== null) same.amount = roundTo((same.amount || 0) + part.amount, 2)
        else same.pz_qty = qty
        same.note = [same.note, note].join('; ').slice(0, 2000)
        continue
      }
      const alloc = { row_no: rowNo, ...target, ...part, note }
      byPair.set(key, alloc)
      allocations.push(alloc)
    }
  }
  for (const a of allocations) {
    if (a.amount !== null) { stats.money++; stats.moneySum += a.amount } else stats.volume++
  }
  stats.moneySum = roundTo(stats.moneySum, 2)
  return { allocations, skipped, stats: { ...stats, tendersFound: [...found], tendersMissing: [...missing] } }
}
// Объём позиции, по которому считана её цена: только «Количество (ГП)» (13.11.2026: кол-во заказчика — другое, у К14
// позиции без ГП — с нулевой стоимостью).
export function rowQuantity(row) {
  return row?.kp?.qty_gp ?? row?.pz?.qty_gp ?? 0
}
