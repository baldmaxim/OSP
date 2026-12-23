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
