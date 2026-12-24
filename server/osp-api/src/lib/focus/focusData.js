// focus_data карточки контрагента: значение колонки public.counterparties.focus_data (контракт этапа 2).
// Ключи ровно company, checks, finance, arbitration, enforcement, source. В company нет name/inn/kpp/ogrn — они из колонок
// карточки; importedAt и reportDate выдаются из focus_imported_at и focus_report_date. source.jobId добавляет воркер.

export const FOCUS_DATA_KEYS = Object.freeze(['company', 'checks', 'finance', 'arbitration', 'enforcement', 'source'])
export const FOCUS_KINDS = Object.freeze(['registry', 'company'])

// Вид выгрузки, из которой получен сохранённый отчёт: source.kind; нет ключа (отчёт прежнего выпуска) или неизвестное значение — 'registry'.
export const sourceKind = (focusData) => (focusData?.source?.kind === 'company' ? 'company' : 'registry')
export const UNNAMED_FILE = 'файл без имени'
// Имя файла длиннее этого предела хранилище режет (с потерей расширения): приём (routes/counterpartiesImports.js) отказывает до тела.
export const MAX_FILE_NAME_CHARS = 200
const MAX_SHEET_NAME_CHARS = 100

// Однострочный текст без управляющих и невидимых знаков, не длиннее предела (в code points).
function plainLine(value, maxChars) {
  const s = String(value ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim()
  return [...s].slice(0, maxChars).join('').trim()
}

// Безопасное имя файла: без пути, управляющих и невидимых знаков, не длиннее предела.
export function safeFileName(name) {
  const s = plainLine(name, Infinity).replace(/\\/g, '/')
  return plainLine(s.slice(s.lastIndexOf('/') + 1), MAX_FILE_NAME_CHARS) || UNNAMED_FILE
}

// Строка результата parseFocusWorkbook → focus_data без source.jobId. Значения копируются: результат не делит объекты со строкой.
// kind — вид выгрузки (parseFocusWorkbook.kind), по умолчанию 'registry'.
export function buildFocusData(row, { fileName, sheet, kind = 'registry' }) {
  if (!FOCUS_KINDS.includes(kind)) throw new TypeError(`Неизвестный вид выгрузки: ${kind}`)
  const v = row.values
  const company = v.company
  const proceedings = (p) => ({ count: p.count ?? null, amount: p.amount ?? null })
  return {
    company: {
      status: company.status ?? null,
      registeredOn: company.registeredOn ?? null,
      liquidatedOn: company.liquidatedOn ?? null,
      okvedCode: company.okvedCode ?? null,
      okvedName: company.okvedName ?? null,
      smeCategory: company.smeCategory ?? null,
      staff: company.staff ?? null,
      authorizedCapital: company.authorizedCapital ?? null,
      otherInfo: company.otherInfo ?? null,
    },
    checks: v.checks.map((c) => ({ text: c.text, tone: c.tone })),
    finance: {
      year: v.finance.year ?? null,
      revenue: v.finance.revenue ?? null,
      netProfit: v.finance.netProfit ?? null,
      balance: v.finance.balance ?? null,
    },
    arbitration: { defendant: proceedings(v.arbitration.defendant), plaintiff: proceedings(v.arbitration.plaintiff) },
    enforcement: proceedings(v.enforcement),
    source: { fileName: safeFileName(fileName), sheet: plainLine(sheet, MAX_SHEET_NAME_CHARS), row: row.row, kind },
  }
}

// Поля стандартного блока — пути, которыми разбор называет то, что есть в файле (row.present).
export const FOCUS_BLOCK_PATHS = Object.freeze([
  'company.status', 'company.registeredOn', 'company.liquidatedOn', 'company.okvedCode', 'company.okvedName', 'company.smeCategory',
  'company.staff', 'company.authorizedCapital', 'company.otherInfo', 'checks',
  'finance.year', 'finance.revenue', 'finance.netProfit', 'finance.balance',
  'arbitration.defendant.count', 'arbitration.defendant.amount', 'arbitration.plaintiff.count', 'arbitration.plaintiff.amount',
  'enforcement.count', 'enforcement.amount',
])
// Связанные поля: год и показатели финансов, число и сумма дел или производств, код и название ОКВЭД. Переносятся из прежнего блока и
// дописываются только группой — иначе получился бы набор из разных выгрузок («год прошлого отчёта, выручка нового, баланс старого»).
// Остальные поля — по одному. Группа есть в файле, если в present есть хотя бы один её путь: тогда вся группа берётся из файла.
const LINKED_PATHS = [
  ['finance.year', 'finance.revenue', 'finance.netProfit', 'finance.balance'],
  ['arbitration.defendant.count', 'arbitration.defendant.amount'],
  ['arbitration.plaintiff.count', 'arbitration.plaintiff.amount'],
  ['enforcement.count', 'enforcement.amount'],
  ['company.okvedCode', 'company.okvedName'],
]
export const FOCUS_BLOCK_GROUPS = Object.freeze(FOCUS_BLOCK_PATHS.reduce((groups, path) => {
  const linked = LINKED_PATHS.find((group) => group.includes(path))
  if (!linked) groups.push(Object.freeze([path]))
  else if (linked[0] === path) groups.push(Object.freeze([...linked]))
  return groups
}, []))

// Пути из отдельных листов карточки компании: листа нет — о поле ничего не известно.
const SHEET_PATH = /^(finance|arbitration)\./
const readPath = (block, path) => path.split('.').reduce((node, key) => node?.[key], block)
function writePath(block, path, value) {
  const keys = path.split('.')
  const last = keys.pop()
  let node = block
  for (const key of keys) node = node[key] ??= {}
  node[last] = value
}
// Значение поля блока; нет — null, у отметок проверки — пустой список.
const valueAt = (block, path) => readPath(block, path) ?? (path === 'checks' ? [] : null)
const isEmpty = (value) => value === null || value === undefined || (Array.isArray(value) && value.length === 0)

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

// source.kept — происхождение перенесённых непустых полей: { '<путь>': { date: 'ГГГГ-ММ-ДД', kind: 'registry' | 'company' } } — дата и вид
// выгрузки, из файла которой взято значение. → только известные пути с годными датой и видом (копия).
export function keptOf(source) {
  const raw = source?.kept
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const path of FOCUS_BLOCK_PATHS) {
    if (!Object.hasOwn(raw, path)) continue
    const { date, kind } = raw[path] ?? {}
    if (typeof date === 'string' && ISO_DAY.test(date) && FOCUS_KINDS.includes(kind)) out[path] = { date, kind }
  }
  return out
}

// Выгрузка обновляет только то, что в ней есть: next — блок из строки файла (buildFocusData), present — пути полей файла (нет списка —
// есть всё), prev — сохранённый блок карточки или null, prevReportDate — его дата (focus_report_date).
// Группа, которой нет в файле, остаётся прежней, если: выгрузка реестровая; либо группа из листа (finance.*, arbitration.*); либо прежний
// блок реестровый; либо она уже была перенесена раньше (prev.source.kept). Иначе (строка «Сводки» пропала в новой карточке после
// карточки) — пусто. Происхождение перенесённого непустого поля: прежнее source.kept[путь], а если поле было из самого прежнего файла —
// дата и вид прежнего блока. source.absent — пути групп, которых не было в файле и значения у которых так и нет (массив есть всегда).
// source в сравнение содержания не входит.
export function mergeFocusData(next, present, prev, { kind, prevReportDate = null }) {
  const out = structuredClone(next)
  if (!Array.isArray(present)) {
    out.source.absent = []
    return out
  }
  const has = new Set(present)
  const before = prev && typeof prev === 'object' ? prev : null
  const prevKind = sourceKind(before)
  const prevKept = keptOf(before?.source)
  const own = typeof prevReportDate === 'string' ? { date: prevReportDate, kind: prevKind } : null
  const kept = {}
  const absent = []
  for (const group of FOCUS_BLOCK_GROUPS) {
    if (group.some((path) => has.has(path))) continue
    const carried = before !== null && (kind === 'registry' || SHEET_PATH.test(group[0]) || prevKind === 'registry'
      || group.some((path) => Object.hasOwn(prevKept, path)))
    for (const path of group) {
      if (carried) writePath(out, path, structuredClone(valueAt(before, path)))
      if (isEmpty(readPath(out, path))) absent.push(path)
      else if (carried) {
        const from = prevKept[path] ?? own
        if (from) kept[path] = { ...from }
      }
    }
  }
  if (Object.keys(kept).length > 0) out.source.kept = kept
  out.source.absent = absent
  return out
}

// Отсутствовавшие в файле блока пути. Блок прежнего выпуска ключа absent не имеет: у карточки компании отсутствующими считаются все
// пустые группы (листы и строки «Сводки», которых могло не быть); у реестрового блока о них ничего не известно.
function absentOf(stored) {
  if (Array.isArray(stored.source?.absent)) return stored.source.absent
  if (sourceKind(stored) !== 'company') return []
  return FOCUS_BLOCK_GROUPS.filter((group) => group.every((path) => isEmpty(readPath(stored, path)))).flat()
}

// Вправе ли файл (дата, вид) переписать перенесённое значение: не старее его; при той же дате реестр не заменяет значение из карточки
// компании (она полнее).
const mayReplace = (from, { date, kind }) => date > from.date || (date === from.date && !(from.kind === 'company' && kind === 'registry'))

// Выгрузка другого вида, не попавшая в стандартный блок (старее его или реестр той же даты, что карточка компании), дописывает только то,
// чего не было в файле блока: группы, все пути которых — в source.absent или source.kept, причём перенесённые значения не новее этой
// выгрузки (дата своя у каждого поля). Так ответ не зависит от порядка загрузки двух выгрузок. next — блок из строки этой выгрузки,
// present — пути полей её файла. → новый блок или null, если дописывать нечего. Пустое значение оставляет путь в source.absent.
export function fillFocusGaps(stored, next, present, { kind, reportDate }) {
  if (!Array.isArray(present) || !stored || typeof stored !== 'object' || sourceKind(stored) === kind) return null
  const absent = new Set(absentOf(stored))
  const kept = keptOf(stored.source)
  const has = new Set(present)
  const out = structuredClone(stored)
  let changed = false
  for (const group of FOCUS_BLOCK_GROUPS) {
    if (!group.some((path) => has.has(path)) || !group.every((path) => absent.has(path) || kept[path])) continue
    if (group.some((path) => kept[path] && !mayReplace(kept[path], { date: reportDate, kind }))) continue
    for (const path of group) {
      const value = valueAt(next, path)
      if (JSON.stringify(canonicalValue(value)) !== JSON.stringify(canonicalValue(valueAt(stored, path)))) changed = true
      writePath(out, path, structuredClone(value))
      if (isEmpty(value)) {
        delete kept[path]
        absent.add(path)
      } else {
        // То же значение из более свежего файла тоже запись: у поля меняется дата.
        if (kept[path] && kept[path].date < reportDate) changed = true
        kept[path] = { date: reportDate, kind }
        absent.delete(path)
      }
    }
  }
  if (!changed) return null
  out.source = { ...out.source, absent: FOCUS_BLOCK_PATHS.filter((path) => absent.has(path)) }
  if (Object.keys(kept).length > 0) out.source.kept = Object.fromEntries(FOCUS_BLOCK_PATHS.filter((path) => kept[path]).map((path) => [path, kept[path]]))
  else delete out.source.kept
  return out
}

// Денежные поля focus_data (пути в объекте): сравниваются по значению, а не по записи («1250.40» и «1250.4» — одно число).
const MONEY_PATHS = [
  ['company', 'authorizedCapital'], ['finance', 'revenue'], ['finance', 'netProfit'], ['finance', 'balance'],
  ['arbitration', 'defendant', 'amount'], ['arbitration', 'plaintiff', 'amount'], ['enforcement', 'amount'],
]
const MONEY_TEXT = /^(-?)(\d+)(?:\.(\d+))?$/

// Каноническая запись суммы: без ведущих нулей и без нулей справа в дроби, «-0» → «0». Не сумма — как есть.
export function canonicalMoney(value) {
  if (typeof value !== 'string') return value
  const m = MONEY_TEXT.exec(value)
  if (!m) return value
  const whole = m[2].replace(/^0+(?=\d)/, '')
  const frac = (m[3] ?? '').replace(/0+$/, '')
  if (whole === '0' && frac === '') return '0'
  return `${m[1]}${whole}${frac ? `.${frac}` : ''}`
}

// Каноническое значение для сравнения JSON: ключи объектов — по алфавиту (jsonb порядок не хранит), null и отсутствие ключа — одно и то же
// (keepNull — нет: null остаётся значением); массивы сохраняют порядок.
function canonicalValue(x, keepNull = false) {
  if (Array.isArray(x)) return x.map((v) => canonicalValue(v, keepNull))
  if (x && typeof x === 'object') {
    const out = {}
    for (const key of Object.keys(x).sort()) {
      if (x[key] === undefined || (x[key] === null && !keepNull)) continue
      out[key] = canonicalValue(x[key], keepNull)
    }
    return out
  }
  return x
}

// Значение для сравнения отчётов ОДНОЙ даты: «импортируемый блок» отчёта — focus_data (без source) вместе с импортируемыми
// реквизитами карточки ogrn и полным наименованием. Возвращает строку JSON: равенство строк — равенство блоков.
//   comparableFocusData(focusData, { ogrn, fullName })
//   • source не входит (имя файла, лист, строка, jobId, время загрузки — не содержание отчёта);
//   • ogrn и fullName — значения реквизитов этого отчёта (для нового — row.ogrn, row.fullName; для сохранённого — колонки
//     counterparties.ogrn и full_name). Не переданы, null, undefined и пустая строка — одно и то же («нет значения»);
//   • деньги (company.authorizedCapital, finance.revenue/netProfit/balance, *.amount) — канонически (canonicalMoney);
//   • ключи объектов — по алфавиту (jsonb порядок не хранит), null и отсутствие ключа — одно и то же;
//   • отметки checks сравниваются только по тексту (text), порядок значим; тон (tone) в сравнение НЕ входит: он вычисляется по правилам
//     CHECK_TONE_RULES, которые расширяют по оригиналу выгрузки, и повторная загрузка той же даты после обновления правил не должна
//     давать ложный same_date_conflict. Цена: при той же дате выгрузка с другим тоном — «без изменений» (unchanged), сохранённый тон
//     остаётся прежним до отчёта более поздней даты; 0 и null различаются.
export function comparableFocusData(focusData, requisites = null) {
  const { ogrn = null, fullName = null } = requisites ?? {}
  const canon = (x) => canonicalValue(x)
  const block = structuredClone({ ...focusData })
  delete block.source
  if (Array.isArray(block.checks)) block.checks = block.checks.map((c) => (c && typeof c === 'object' ? { text: c.text } : c))
  for (const path of MONEY_PATHS) {
    let node = block
    for (const key of path.slice(0, -1)) node = node?.[key]
    const last = path[path.length - 1]
    if (node && typeof node === 'object' && typeof node[last] === 'string') node[last] = canonicalMoney(node[last])
  }
  const text = (v) => (typeof v === 'string' && v.trim() !== '' ? v : null)
  block.ogrn = text(ogrn)
  block.fullName = text(fullName)
  return JSON.stringify(canon(block))
}

// Значение для сравнения части расширенных сведений (focus_details) ОДНОЙ даты: каноническая строка JSON без reportDate (дата — не
// содержание: её сравнивают отдельно). Равенство строк — равенство сведений: порядок ключей значения не имеет; порядок элементов списков —
// имеет. Сведения не объект (нет значения) — пустая строка: ни с чем, кроме такого же «нет значения», не совпадёт.
//   keepNull: false — null и отсутствующий ключ равны (часть карточки компании);
//             true  — различаются (часть реестра: ключ есть только у столбца, что есть в файле, и null значит «ячейка пуста»).
export function comparableFocusDetails(details, { keepNull = false } = {}) {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return ''
  const rest = { ...details }
  delete rest.reportDate
  return JSON.stringify(canonicalValue(rest, keepNull))
}
