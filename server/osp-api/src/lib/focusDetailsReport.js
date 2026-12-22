// Расширенные сведения отчёта «Контур.Фокус» (counterparties.focus_details, контракт .local/focus-details-contract-2026-12-22.md §3) в
// виде, который уходит наружу: вкладке карточки (GET /api/counterparty-focus/cards/:id) и внешнему API (GET /api/counterparties/v1/:id/focus,
// ключи counterparties_focus_read) — через один focusReport (lib/counterpartiesData.js).
//
// Выдача — строго белый список: ключ за ключом, у каждого проверен тип. Лишний ключ из базы, значение неожиданного типа, нечисловое
// число, невозможная дата наружу не выходят (поле — null, список — пустой). Форма ответа постоянная: отсутствующее поле — null, список — [].
//   • строки обрезаются по пробелам и до MAX_TEXT знаков; пустая строка — null;
//   • числа — конечные (суммы в рублях или тысячах рублей — единицы в имени поля), доли — от 0 до 100;
//   • даты — «ГГГГ-ММ-ДД» существующего дня, периоды — «ГГГГ-ММ», годы — целые 1900–2200;
//   • списки — массивы объектов с перечисленными полями, у каждого списка свой предел длины (запас над пределами разбора, lib/focus/limits.js):
//     лишние элементы отбрасываются; элемент без единого значения не выдаётся;
//   • таблицы по годам и периодам (finance, taxesPaid, taxDebts, taxBurden): значения читаются только по перечисленным в years / periods ключам.
// Сам разбор и запись — поток импорта (focusImportStore.js); здесь только чтение, ничего не пишется.
const MAX_TEXT = 500
const YEAR_MIN = 1900
const YEAR_MAX = 2200

// Пределы длины списков в ответе. Пределы разбора — DETAILS_LIMITS (lib/focus/limits.js): руководители 20, учредители 200, владельцы 100,
// доп. ОКВЭД 300, счета 100, годы 20, статистика 50, строки финансов 200, строки налогов 60, периоды 60, дела 300 на роль, лизинг 200,
// лицензии 100, СРО 50, списки, телефоны, почты и сайты по 50, предупреждения 50. Здесь — те же числа: сверх них в базе быть не может.
export const OUTPUT_LIMITS = Object.freeze({
  lists: 50, phones: 50, emails: 50, sites: 50, heads: 20, founders: 200, owners: 100, okvedExtra: 300, bankAccounts: 100, staff: 20, statistics: 50,
  years: 20, periods: 60, financeRows: 200, taxRows: 60, cases: 300, leasing: 200, licenses: 100, sro: 50, warnings: 50, truncated: 40,
})

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const obj = (v) => (isObject(v) ? v : {})
const arr = (v) => (Array.isArray(v) ? v : [])

function text(v) {
  if (typeof v !== 'string') return null
  const t = v.trim()
  if (t === '') return null
  // По знакам кода, а не по единицам UTF-16: пара суррогатов (эмодзи, редкие иероглифы) не рвётся посередине.
  return t.length <= MAX_TEXT ? t : Array.from(t).slice(0, MAX_TEXT).join('')
}
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const share = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100 ? v : null)
const int = (v) => (Number.isSafeInteger(v) ? v : null)
const year = (v) => (Number.isSafeInteger(v) && v >= YEAR_MIN && v <= YEAR_MAX ? v : null)
const form = (v) => (Number.isSafeInteger(v) && v >= 1 && v <= 9 ? v : null)

// Существующий календарный день «ГГГГ-ММ-ДД» (30 февраля — не дата).
function day(v) {
  const m = typeof v === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(v) : null
  if (!m) return null
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const date = new Date(Date.UTC(y, mo - 1, d))
  return y >= 1000 && date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d ? v : null
}
const period = (v) => (typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v) ? v : null)

// Элемент списка: все поля null — элемента нет.
const empty = (item) => Object.values(item).every((v) => v === null)
function list(raw, limit, pick) {
  const out = []
  for (const item of arr(raw)) {
    if (out.length >= limit) break
    if (!isObject(item)) continue
    const picked = pick(item)
    if (picked && !empty(picked)) out.push(picked)
  }
  return out
}
const strings = (raw, limit) => arr(raw).map(text).filter((v) => v !== null).slice(0, limit)

// Годы или периоды таблицы: перечисленные, допустимые, без повторов, не больше предела.
function axis(raw, check, limit) {
  const out = []
  for (const v of arr(raw)) {
    const k = check(v)
    if (k !== null && !out.includes(k) && out.length < limit) out.push(k)
  }
  return out
}
// Значения строки по перечисленным осям: ключ — год («2025») или период («2026-11»); значение проверяет pick, пустое не выдаётся.
function cells(raw, keys, pick) {
  const src = obj(raw)
  const out = {}
  for (const k of keys) {
    const v = pick(src[k])
    if (v !== null) out[k] = v
  }
  return out
}
// Строки таблицы: наименование (или форма и код) обязательно; значения — по осям.
function table(raw, { keysOf, check, pick, limit, row }) {
  const src = obj(raw)
  const keys = axis(src[keysOf], check, keysOf === 'periods' ? OUTPUT_LIMITS.periods : OUTPUT_LIMITS.years)
  const rows = []
  for (const item of arr(src.rows)) {
    if (rows.length >= limit) break
    if (!isObject(item)) continue
    const head = row(item)
    if (!head) continue
    rows.push({ ...head, values: cells(item.values, keys, pick) })
  }
  return { [keysOf]: keys, rows }
}

const caseItem = (c) => ({ date: day(c.date), number: text(c.number), category: text(c.category), amountRub: num(c.amountRub), status: text(c.status) })

/**
 * Белый список расширенных сведений.
 * @param {unknown} raw значение колонки focus_details (jsonb уже разобран драйвером)
 * @returns {object | null} null — колонки нет, значения нет или оно не объект
 */
export function focusDetails(raw) {
  if (!isObject(raw)) return null
  const names = obj(raw.names)
  const registration = obj(raw.registration)
  const contacts = obj(raw.contacts)
  const codes = obj(raw.codes)
  const fns = obj(raw.fns)
  const arbitration = obj(raw.arbitration)
  const ekg = obj(raw.ekg)
  const taxBurden = table(raw.taxBurden, {
    keysOf: 'years', check: year, pick: text, limit: OUTPUT_LIMITS.taxRows,
    row: (r) => (text(r.name) === null ? null : { name: text(r.name) }),
  })
  const truncated = {}
  for (const [key, value] of Object.entries(obj(raw.truncated))) {
    if (Object.keys(truncated).length >= OUTPUT_LIMITS.truncated) break
    // Ключ — имя списка («arbitration.plaintiff», «heads»): короткая латиница и точка; значение — исходная длина списка.
    if (/^[A-Za-z][A-Za-z0-9_.]{0,39}$/.test(key) && Number.isSafeInteger(value) && value >= 0) truncated[key] = value
  }
  return {
    version: int(raw.version),
    reportDate: day(raw.reportDate),
    lists: strings(raw.lists, OUTPUT_LIMITS.lists),
    names: { foreign: text(names.foreign) },
    registration: { authorityCode: text(registration.authorityCode), taxAuthorityCode: text(registration.taxAuthorityCode), taxRegisteredAt: day(registration.taxRegisteredAt) },
    contacts: {
      address: text(contacts.address),
      addressSince: day(contacts.addressSince),
      phones: strings(contacts.phones, OUTPUT_LIMITS.phones),
      emails: strings(contacts.emails, OUTPUT_LIMITS.emails),
      sites: strings(contacts.sites, OUTPUT_LIMITS.sites),
    },
    heads: list(raw.heads, OUTPUT_LIMITS.heads, (h) => ({ position: text(h.position), name: text(h.name), inn: text(h.inn), since: day(h.since) })),
    founders: list(raw.founders, OUTPUT_LIMITS.founders, (f) => ({
      name: text(f.name), inn: text(f.inn), ogrn: text(f.ogrn), sharePercent: share(f.sharePercent), amountRub: num(f.amountRub), since: day(f.since),
    })),
    owners: list(raw.owners, OUTPUT_LIMITS.owners, (o) => ({ name: text(o.name), inn: text(o.inn), sharePercent: share(o.sharePercent) })),
    okvedExtra: list(raw.okvedExtra, OUTPUT_LIMITS.okvedExtra, (o) => ({ code: text(o.code), name: text(o.name) })),
    codes: {
      okpo: text(codes.okpo), okato: text(codes.okato), oktmo: text(codes.oktmo), okopf: text(codes.okopf), okogu: text(codes.okogu), okfs: text(codes.okfs), sfr: text(codes.sfr),
    },
    bankAccounts: list(raw.bankAccounts, OUTPUT_LIMITS.bankAccounts, (b) => ({ bank: text(b.bank), note: text(b.note) })),
    staff: list(raw.staff, OUTPUT_LIMITS.staff, (s) => ({ year: year(s.year), headcount: num(s.headcount), avgSalaryRub: num(s.avgSalaryRub) })),
    statistics: strings(raw.statistics, OUTPUT_LIMITS.statistics),
    fns: { year: year(fns.year), incomeThousandRub: num(fns.incomeThousandRub), expensesThousandRub: num(fns.expensesThousandRub) },
    finance: table(raw.finance, {
      keysOf: 'years', check: year, pick: num, limit: OUTPUT_LIMITS.financeRows,
      row: (r) => (form(r.form) === null || text(r.name) === null ? null : { form: form(r.form), code: text(r.code), name: text(r.name) }),
    }),
    taxesPaid: table(raw.taxesPaid, {
      keysOf: 'years', check: year, pick: num, limit: OUTPUT_LIMITS.taxRows,
      row: (r) => (text(r.name) === null ? null : { name: text(r.name) }),
    }),
    taxDebts: table(raw.taxDebts, {
      keysOf: 'periods', check: period, pick: num, limit: OUTPUT_LIMITS.taxRows,
      row: (r) => (text(r.name) === null ? null : { name: text(r.name) }),
    }),
    taxBurden,
    arbitration: {
      plaintiff: list(arbitration.plaintiff, OUTPUT_LIMITS.cases, caseItem),
      defendant: list(arbitration.defendant, OUTPUT_LIMITS.cases, caseItem),
    },
    leasing: list(raw.leasing, OUTPUT_LIMITS.leasing, (l) => ({
      number: text(l.number), lessor: text(l.lessor), startDate: day(l.startDate), plannedEndDate: day(l.plannedEndDate), subject: text(l.subject),
      status: text(l.status), endDate: day(l.endDate), endReason: text(l.endReason),
    })),
    licenses: list(raw.licenses, OUTPUT_LIMITS.licenses, (l) => ({
      source: text(l.source), number: text(l.number), registeredAt: day(l.registeredAt), startDate: day(l.startDate), endDate: day(l.endDate),
      status: text(l.status), authority: text(l.authority), activity: text(l.activity),
    })),
    sro: list(raw.sro, OUTPUT_LIMITS.sro, (s) => ({
      regNumber: text(s.regNumber), name: text(s.name), memberStatus: text(s.memberStatus), sroStatus: text(s.sroStatus), registeredAt: day(s.registeredAt),
      endedAt: day(s.endedAt), responsibility: text(s.responsibility),
    })),
    ekg: { grade: text(ekg.grade), status: text(ekg.status), score: num(ekg.score), ecology: num(ekg.ecology), staff: num(ekg.staff), state: num(ekg.state) },
    warnings: strings(raw.warnings, OUTPUT_LIMITS.warnings),
    truncated,
  }
}
