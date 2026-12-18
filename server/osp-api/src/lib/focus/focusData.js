// focus_data карточки контрагента: значение колонки public.counterparties.focus_data (контракт этапа 2).
// Ключи ровно company, checks, finance, arbitration, enforcement, source. В company нет name/inn/kpp/ogrn — они из колонок
// карточки; importedAt и reportDate выдаются из focus_imported_at и focus_report_date. source.jobId добавляет воркер.

export const FOCUS_DATA_KEYS = Object.freeze(['company', 'checks', 'finance', 'arbitration', 'enforcement', 'source'])
export const UNNAMED_FILE = 'файл без имени'
const MAX_FILE_NAME_CHARS = 200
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
export function buildFocusData(row, { fileName, sheet }) {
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
    source: { fileName: safeFileName(fileName), sheet: plainLine(sheet, MAX_SHEET_NAME_CHARS), row: row.row },
  }
}

// Каноническая запись без source для сравнения отчётов одной даты: ключи по алфавиту, null и отсутствие ключа — одно и то же
// (jsonb не хранит порядок ключей). Возвращает строку JSON: равенство строк — равенство отчётов.
export function comparableFocusData(focusData) {
  const canon = (x) => {
    if (Array.isArray(x)) return x.map(canon)
    if (x && typeof x === 'object') {
      const out = {}
      for (const key of Object.keys(x).sort()) {
        if (x[key] === null || x[key] === undefined) continue
        out[key] = canon(x[key])
      }
      return out
    }
    return x
  }
  const rest = { ...focusData }
  delete rest.source
  return JSON.stringify(canon(rest))
}
