// Расширенные сведения отчёта «Контур.Фокус» (counterparties.focus_details, контракт потоков .local/focus-full-orch/contract-v2.md §1–§3, §6)
// в виде, который уходит наружу: вкладке карточки (GET /api/counterparty-focus/cards/:id) и внешнему API (GET /api/counterparties/v1/:id/focus,
// ключи counterparties_focus_read) — через один focusReport (lib/counterpartiesData.js).
//
// В базе — две части: карточка компании (ключи верхнего уровня, дата reportDate) и реестр «Мои контрагенты» (ключ registry со своей reportDate).
// Наружу уходит ОДНА собранная картина:
//   • поле есть только в одной части — берётся оно; есть в обеих (краткое наименование, адрес, телефоны, сайты, руководители, учредители, списки, коды) — часть с более
//     поздней датой, при равной — карточка компании. «Есть» — значит, ключ присутствует (пустое значение тоже ответ «нет данных»); у записи
//     version: 1 (до второй версии разбора) пустое значение части компании считается отсутствующим;
//   • дата поля реестра — registry.keptDates[ключ], если поле перенесено из прежней выгрузки (в новой его столбца не было), иначе
//     registry.reportDate; по ней решается, какая часть позже;
//   • sources — из какой части взято поле с данными: { 'contacts.phones': 'registry', heads: 'company', … }; даты частей — reportDate (карточка
//     компании) и registryDate (реестр); registryDates — даты тех полей реестра, что старше или новее registryDate.
//
// Выдача — строго белый список: ключ за ключом, у каждого проверен тип. Лишний ключ из базы, значение неожиданного типа, нечисловое
// число, невозможная дата наружу не выходят (поле — null, список — пустой). Форма ответа постоянная: отсутствующее поле — null, список — [].
//   • строки обрезаются по пробелам и до MAX_TEXT знаков (длинные тексты — инстанции, аннотации, заметки, «Другая информация», сноски,
//     имена и примечания связей и сторон, адреса и виды деятельности лицензий, основания и обязательства СРО, предмет лизинга — до
//     LONG_TEXT, переносы сохраняются); пустая строка — null;
//   • числа — конечные (суммы в рублях или тысячах рублей — единицы в имени поля), доли — от 0 до 100;
//   • даты — «ГГГГ-ММ-ДД» существующего дня, периоды — «ГГГГ-ММ», годы — целые 1900–2200; адрес первоисточника ЭКГ — только https:;
//   • списки — массивы объектов с перечисленными полями, у каждого списка свой предел длины (не меньше пределов разбора, lib/focus/limits.js):
//     лишние элементы отбрасываются; элемент без единого значения не выдаётся;
//   • таблицы по годам и периодам (finance, taxesPaid, taxDebts, taxBurden): значения читаются только по перечисленным в years / periods ключам.
// Сам разбор и запись — поток импорта (focusImportStore.js); здесь только чтение, ничего не пишется.
const MAX_TEXT = 1000
const LONG_TEXT = 32767
const LABEL_TEXT = 100
const URL_MAX = 2000
const YEAR_MIN = 1900
const YEAR_MAX = 2200

// Пределы длины списков в ответе — не меньше пределов разбора (lib/focus/limits.js): руководители и прочие связи реестра по 500 на список,
// у карточки компании — руководители 20, учредители 200, владельцы 100; доп. ОКВЭД 300, счета 100, годы 20, статистика 50, периоды 240,
// дела 1000 на роль, строки финансов 500, лизинг 200, лицензии 100, СРО 50, предупреждения 50 на часть.
export const OUTPUT_LIMITS = Object.freeze({
  lists: 500, phones: 500, emails: 50, sites: 500, heads: 500, founders: 500, owners: 100, links: 500, formerAddresses: 500, okvedExtra: 300,
  bankAccounts: 100, staff: 20, statistics: 50, years: 20, periods: 240, financeRows: 500, taxRows: 60, taxNotes: 50, cases: 1000, parties: 2000,
  recordDates: 500, leasing: 200, licenses: 100, sro: 50, warnings: 50, truncated: 100,
})

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const obj = (v) => (isObject(v) ? v : {})
const arr = (v) => (Array.isArray(v) ? v : [])
const has = (v, key) => isObject(v) && Object.hasOwn(v, key)

function clipped(v, max) {
  if (typeof v !== 'string') return null
  const t = v.trim()
  if (t === '') return null
  // По знакам кода, а не по единицам UTF-16: пара суррогатов (эмодзи, редкие иероглифы) не рвётся посередине.
  return t.length <= max ? t : Array.from(t).slice(0, max).join('')
}
const text = (v) => clipped(v, MAX_TEXT)
/** Длинный текст (до предела ячейки Excel), переносы строк сохраняются. */
export const longText = (v) => clipped(v, LONG_TEXT)
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
// Сумма: число; строка с числом (как суммы focus_data) тоже принимается.
const amount = (v) => (typeof v === 'string' && /^-?\d{1,18}(\.\d+)?$/.test(v) ? Number(v) : num(v))
const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null)
const share = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100 ? v : null)
const int = (v) => (Number.isSafeInteger(v) ? v : null)
const year = (v) => (Number.isSafeInteger(v) && v >= YEAR_MIN && v <= YEAR_MAX ? v : null)
const form = (v) => (Number.isSafeInteger(v) && v >= 1 && v <= 9 ? v : null)

// Адрес первоисточника: только https, без пробелов внутри, не длиннее URL_MAX — иначе null.
function httpsUrl(v) {
  if (typeof v !== 'string') return null
  const t = v.trim()
  if (t.length > URL_MAX || !/^https:\/\/\S+$/i.test(t)) return null
  try {
    return new URL(t).protocol === 'https:' ? t : null
  } catch {
    return null
  }
}

// Существующий календарный день «ГГГГ-ММ-ДД» (30 февраля — не дата).
function day(v) {
  const m = typeof v === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(v) : null
  if (!m) return null
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const date = new Date(Date.UTC(y, mo - 1, d))
  return y >= 1000 && date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d ? v : null
}
const period = (v) => (typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v) ? v : null)

// Есть ли в значении хоть что-то: не null, непустой список, объект с непустым полем.
function filled(v) {
  if (v === null || v === undefined) return false
  if (Array.isArray(v)) return v.length > 0
  return typeof v === 'object' ? Object.values(v).some(filled) : true
}

// Элемент списка: все поля пустые — элемента нет.
function list(raw, limit, pick) {
  const out = []
  for (const item of arr(raw)) {
    if (out.length >= limit) break
    if (!isObject(item)) continue
    const picked = pick(item)
    if (picked && filled(picked)) out.push(picked)
  }
  return out
}
const strings = (raw, limit, pick = text) => arr(raw).map(pick).filter((v) => v !== null).slice(0, limit)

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
function table(raw, { keysOf, check, pick, limit, row, values = ['values'] }) {
  const src = obj(raw)
  const keys = axis(src[keysOf], check, keysOf === 'periods' ? OUTPUT_LIMITS.periods : OUTPUT_LIMITS.years)
  const rows = []
  for (const item of arr(src.rows)) {
    if (rows.length >= limit) break
    if (!isObject(item)) continue
    const head = row(item)
    if (!head) continue
    rows.push({ ...head, ...Object.fromEntries(values.map((name) => [name, cells(item[name], keys, pick)])) })
  }
  return { [keysOf]: keys, rows }
}
// Сноски «*…» под таблицей (финансы, налоги).
const tableNotes = (raw) => strings(obj(raw).notes, OUTPUT_LIMITS.taxNotes, longText)

const party = (p) => ({ name: longText(p.name), inn: text(p.inn), ogrn: text(p.ogrn) })
const parties = (v) => list(v, OUTPUT_LIMITS.parties, party)
const caseItem = (c) => ({
  date: day(c.date), number: text(c.number), category: text(c.category), amountRub: num(c.amountRub), status: text(c.status),
  plaintiffs: parties(c.plaintiffs), defendants: parties(c.defendants), thirdParties: parties(c.thirdParties), interestedParties: parties(c.interestedParties),
  instances: longText(c.instances), annotation: longText(c.annotation), note: longText(c.note),
})

// Связь: организация или лицо с долей, суммой, датами и нераспознанным остатком ячейки (реестр «Мои контрагенты» и строки «Сводки»).
const link = (l) => ({
  name: longText(l.name), inn: text(l.inn), ogrn: text(l.ogrn), sharePercent: share(l.sharePercent), amountRub: amount(l.amountRub),
  since: day(l.since), firstRecordAt: day(l.firstRecordAt), group: text(l.group), note: longText(l.note),
})
const links = (v) => list(v, OUTPUT_LIMITS.links, link)
// Руководитель в одном списке из обеих частей: у реестрового нет должности, у карточки компании — группы.
const headItem = (h) => ({ position: text(h.position), ...link(h) })

const procurementItem = (p) => ({ amountRub: amount(obj(p).amountRub), count: count(obj(p).count) })

const truncatedOf = (raw) => {
  const out = {}
  for (const [key, value] of Object.entries(obj(raw))) {
    if (Object.keys(out).length >= OUTPUT_LIMITS.truncated) break
    // Ключ — имя списка («arbitration.plaintiff», «heads»): короткая латиница и точка; значение — исходная длина списка.
    if (/^[A-Za-z][A-Za-z0-9_.]{0,39}$/.test(key) && Number.isSafeInteger(value) && value >= 0) out[key] = value
  }
  return out
}

// Часть карточки компании (верхний уровень focus_details).
function companyPart(raw) {
  const names = obj(raw.names)
  const registration = obj(raw.registration)
  const contacts = obj(raw.contacts)
  const codes = obj(raw.codes)
  const fns = obj(raw.fns)
  const arbitration = obj(raw.arbitration)
  const ekg = obj(raw.ekg)
  return {
    lists: strings(raw.lists, OUTPUT_LIMITS.lists),
    names: { short: text(names.short), foreign: text(names.foreign) },
    registration: { authorityCode: text(registration.authorityCode), taxAuthorityCode: text(registration.taxAuthorityCode), taxRegisteredAt: day(registration.taxRegisteredAt) },
    contacts: {
      address: text(contacts.address),
      addressSince: day(contacts.addressSince),
      addressFirstRecordAt: day(contacts.addressFirstRecordAt),
      phones: strings(contacts.phones, OUTPUT_LIMITS.phones),
      emails: strings(contacts.emails, OUTPUT_LIMITS.emails),
      sites: strings(contacts.sites, OUTPUT_LIMITS.sites),
    },
    heads: list(raw.heads, OUTPUT_LIMITS.heads, headItem),
    founders: list(raw.founders, OUTPUT_LIMITS.founders, link),
    owners: list(raw.owners, OUTPUT_LIMITS.owners, (o) => ({
      name: longText(o.name), inn: text(o.inn), ogrn: text(o.ogrn), sharePercent: share(o.sharePercent), amountRub: amount(o.amountRub), since: day(o.since),
      firstRecordAt: day(o.firstRecordAt), note: longText(o.note),
    })),
    okvedExtra: list(raw.okvedExtra, OUTPUT_LIMITS.okvedExtra, (o) => ({ code: text(o.code), name: text(o.name) })),
    codes: {
      okpo: text(codes.okpo), okato: text(codes.okato), oktmo: text(codes.oktmo), okopf: text(codes.okopf), okogu: text(codes.okogu), okfs: text(codes.okfs), sfr: text(codes.sfr),
    },
    bankAccounts: list(raw.bankAccounts, OUTPUT_LIMITS.bankAccounts, (b) => ({ bank: text(b.bank), note: text(b.note) })),
    staff: list(raw.staff, OUTPUT_LIMITS.staff, (s) => ({ year: year(s.year), headcount: num(s.headcount), avgSalaryRub: num(s.avgSalaryRub) })),
    statistics: strings(raw.statistics, OUTPUT_LIMITS.statistics),
    fns: { year: year(fns.year), incomeThousandRub: num(fns.incomeThousandRub), expensesThousandRub: num(fns.expensesThousandRub) },
    finance: {
      ...table(raw.finance, {
        keysOf: 'years', check: year, pick: num, limit: OUTPUT_LIMITS.financeRows, values: ['values', 'startValues'],
        row: (r) => (form(r.form) === null || text(r.name) === null ? null : { form: form(r.form), code: text(r.code), name: text(r.name), group: text(r.group) }),
      }),
      notes: tableNotes(raw.finance),
    },
    taxesPaid: {
      ...table(raw.taxesPaid, { keysOf: 'years', check: year, pick: num, limit: OUTPUT_LIMITS.taxRows, row: (r) => (text(r.name) === null ? null : { name: text(r.name) }) }),
      notes: tableNotes(raw.taxesPaid),
    },
    taxDebts: {
      ...table(raw.taxDebts, { keysOf: 'periods', check: period, pick: num, limit: OUTPUT_LIMITS.taxRows, row: (r) => (text(r.name) === null ? null : { name: text(r.name) }) }),
      notes: tableNotes(raw.taxDebts),
    },
    taxBurden: table(raw.taxBurden, { keysOf: 'years', check: year, pick: text, limit: OUTPUT_LIMITS.taxRows, row: (r) => (text(r.name) === null ? null : { name: text(r.name) }) }),
    arbitration: {
      plaintiff: list(arbitration.plaintiff, OUTPUT_LIMITS.cases, caseItem),
      defendant: list(arbitration.defendant, OUTPUT_LIMITS.cases, caseItem),
    },
    leasing: list(raw.leasing, OUTPUT_LIMITS.leasing, (l) => ({
      number: text(l.number), lessor: text(l.lessor), startDate: day(l.startDate), plannedEndDate: day(l.plannedEndDate), subject: longText(l.subject),
      status: text(l.status), endDate: day(l.endDate), endReason: text(l.endReason), lessee: text(l.lessee), sublease: text(l.sublease), note: longText(l.note),
    })),
    licenses: list(raw.licenses, OUTPUT_LIMITS.licenses, (l) => ({
      source: text(l.source), number: text(l.number), registeredAt: day(l.registeredAt), startDate: day(l.startDate), endDate: day(l.endDate),
      status: text(l.status), authority: text(l.authority), activity: longText(l.activity), territory: longText(l.territory),
      addresses: longText(l.addresses), other: longText(l.other), note: longText(l.note),
    })),
    sro: list(raw.sro, OUTPUT_LIMITS.sro, (s) => ({
      regNumber: text(s.regNumber), name: text(s.name), memberStatus: text(s.memberStatus), sroStatus: text(s.sroStatus), registeredAt: day(s.registeredAt),
      endedAt: day(s.endedAt), responsibility: text(s.responsibility), basis: longText(s.basis), rightCapital: text(s.rightCapital),
      rightHazardous: text(s.rightHazardous), rightNuclear: text(s.rightNuclear), obligations: longText(s.obligations), damageFund: text(s.damageFund),
      contractFund: text(s.contractFund), note: longText(s.note),
    })),
    ekg: {
      grade: text(ekg.grade), status: text(ekg.status), score: num(ekg.score), ecology: num(ekg.ecology), staff: num(ekg.staff), state: num(ekg.state),
      sourceUrl: httpsUrl(ekg.sourceUrl), note: longText(ekg.note),
    },
    // value — второе и следующие значения поля «Сводки» с несколькими значениями; у обычной записи о датах — null.
    recordDates: list(raw.recordDates, OUTPUT_LIMITS.recordDates, (r) => ({
      label: clipped(r.label, LABEL_TEXT), value: longText(r.value), since: day(r.since), firstRecordAt: day(r.firstRecordAt),
    })),
    kpp: text(raw.kpp),
    warnings: strings(raw.warnings, OUTPUT_LIMITS.warnings),
    truncated: truncatedOf(raw.truncated),
  }
}

// Часть реестра «Мои контрагенты» (ключ registry). Исполнительные производства и «Другая информация» собираются в focusReport.
function registryPart(raw) {
  const address = obj(raw.address)
  const codeKeys = ['okpo', 'sfr', 'pfr', 'fss', 'foms', 'okato', 'oktmo', 'okopf', 'okogu', 'okfs']
  return {
    shortName: text(raw.shortName),
    kpp: text(raw.kpp),
    address: { address: text(address.address), since: day(address.since), firstRecordAt: day(address.firstRecordAt) },
    formerAddresses: list(raw.formerAddresses, OUTPUT_LIMITS.formerAddresses, (a) => ({ address: text(a.address), since: day(a.since), firstRecordAt: day(a.firstRecordAt) })),
    phones: strings(raw.phones, OUTPUT_LIMITS.phones),
    sites: strings(raw.sites, OUTPUT_LIMITS.sites),
    lists: strings(raw.lists, OUTPUT_LIMITS.lists),
    heads: list(raw.heads, OUTPUT_LIMITS.heads, headItem),
    founders: links(raw.founders),
    formerHeads: links(raw.formerHeads),
    shareholders: links(raw.shareholders),
    formerFounders: links(raw.formerFounders),
    shares: links(raw.shares),
    foundedCompanies: links(raw.foundedCompanies),
    predecessors: links(raw.predecessors),
    successors: links(raw.successors),
    codes: Object.fromEntries(codeKeys.map((k) => [k, text(raw[k])])),
    procurement: {
      supplierContracts: procurementItem(raw.supplierContracts),
      supplierPurchases: procurementItem(raw.supplierPurchases),
      customerContracts: procurementItem(raw.customerContracts),
      customerPurchases: procurementItem(raw.customerPurchases),
    },
    taxOffice: text(raw.taxOffice),
    notes: longText(raw.notes),
    warnings: strings(raw.warnings, OUTPUT_LIMITS.warnings),
    truncated: truncatedOf(raw.truncated),
  }
}

/**
 * Дата поля части реестра: своя у перенесённого из прежней выгрузки (keptDates), иначе дата части.
 * @param {unknown} registry ключ registry колонки focus_details
 * @param {string} key ключ части реестра («phones», «enforcement», «kpp»)
 * @returns {string | null} «ГГГГ-ММ-ДД»
 */
export function registryKeyDate(registry, key) {
  return day(obj(obj(registry).keptDates)[key]) ?? day(obj(registry).reportDate)
}

/**
 * Белый список расширенных сведений: одна картина из части карточки компании и части реестра.
 * @param {unknown} raw значение колонки focus_details (jsonb уже разобран драйвером)
 * @returns {object | null} null — колонки нет, значения нет или оно не объект
 */
export function focusDetails(raw) {
  if (!isObject(raw)) return null
  const registry = isObject(raw.registry) ? raw.registry : null
  const version = int(raw.version)
  const reportDate = day(raw.reportDate)
  const registryDate = registry ? day(registry.reportDate) : null
  // Более поздняя часть выигрывает; при равной дате — карточка компании. Дата — своя у каждого поля реестра (registryKeyDate).
  const registryNewer = (key) => {
    const date = registryKeyDate(registry, key)
    return date !== null && (reportDate === null || date > reportDate)
  }
  const c = companyPart(raw)
  const r = registryPart(registry ?? {})
  const sources = {}
  const registryDates = {}
  const mark = (key, from, present, registryKey = key) => {
    if (!present) return
    sources[key] = from
    const date = from === 'registry' ? registryKeyDate(registry, registryKey) : null
    if (date !== null && date !== registryDate) registryDates[key] = date
  }

  // Есть ли ключ в части карточки компании; у записи первой версии пустое значение — «нет ключа».
  const inCompany = (parent, key, value) => (version === 1 ? filled(value) : has(parent, key))
  // Пересечение частей: значение берётся из части по наличию ключа и дате.
  function pick(sourceKey, companyHas, companyValue, registryKey, registryValue) {
    const registryHas = has(registry, registryKey)
    const from = registryHas && (!companyHas || registryNewer(registryKey)) ? 'registry' : 'company'
    const value = from === 'registry' ? registryValue : companyValue
    mark(sourceKey, from, filled(value), registryKey)
    return value
  }

  const companyAddress = { address: c.contacts.address, since: c.contacts.addressSince, firstRecordAt: c.contacts.addressFirstRecordAt }
  const address = pick('contacts.address', inCompany(raw.contacts, 'address', companyAddress), companyAddress, 'address', r.address)
  const phones = pick('contacts.phones', inCompany(raw.contacts, 'phones', c.contacts.phones), c.contacts.phones, 'phones', r.phones)
  const sites = pick('contacts.sites', inCompany(raw.contacts, 'sites', c.contacts.sites), c.contacts.sites, 'sites', r.sites)
  const heads = pick('heads', inCompany(raw, 'heads', c.heads), c.heads, 'heads', r.heads)
  const founders = pick('founders', inCompany(raw, 'founders', c.founders), c.founders, 'founders', r.founders)
  const shortName = pick('names.short', inCompany(raw.names, 'short', c.names.short), c.names.short, 'shortName', r.shortName)
  const kpp = pick('kpp', inCompany(raw, 'kpp', c.kpp), c.kpp, 'kpp', r.kpp)
  const lists = pick('lists', inCompany(raw, 'lists', c.lists), c.lists, 'lists', r.lists)
  const codes = {}
  for (const key of Object.keys(c.codes)) codes[key] = pick(`codes.${key}`, inCompany(raw.codes, key, c.codes[key]), c.codes[key], key, r.codes[key])
  for (const key of ['pfr', 'fss', 'foms']) {
    codes[key] = r.codes[key]
    mark(`codes.${key}`, 'registry', filled(r.codes[key]), key)
  }

  // Только карточка компании.
  mark('names.foreign', 'company', filled(c.names.foreign))
  for (const key of Object.keys(c.registration)) mark(`registration.${key}`, 'company', filled(c.registration[key]))
  mark('contacts.emails', 'company', filled(c.contacts.emails))
  for (const key of ['owners', 'okvedExtra', 'bankAccounts', 'staff', 'statistics', 'leasing', 'licenses', 'sro', 'ekg', 'recordDates']) mark(key, 'company', filled(c[key]))
  mark('fns', 'company', filled(c.fns))
  mark('finance', 'company', c.finance.rows.length > 0 || c.finance.notes.length > 0)
  for (const key of ['taxesPaid', 'taxDebts']) mark(key, 'company', c[key].rows.length > 0 || c[key].notes.length > 0)
  mark('taxBurden', 'company', c.taxBurden.rows.length > 0)
  for (const role of ['plaintiff', 'defendant']) mark(`arbitration.${role}`, 'company', c.arbitration[role].length > 0)
  // Только реестр.
  for (const key of ['formerHeads', 'shareholders', 'formerFounders', 'shares', 'foundedCompanies', 'predecessors', 'successors', 'formerAddresses', 'taxOffice', 'notes']) {
    mark(key, 'registry', filled(r[key]))
  }
  for (const key of Object.keys(r.procurement)) mark(`procurement.${key}`, 'registry', filled(r.procurement[key]), key)

  const truncated = { ...c.truncated }
  for (const [key, value] of Object.entries(r.truncated)) truncated[`registry.${key}`] = value

  return {
    version,
    reportDate,
    lists,
    names: { short: shortName, foreign: c.names.foreign },
    registration: c.registration,
    contacts: {
      address: address.address, addressSince: address.since, addressFirstRecordAt: address.firstRecordAt, phones, emails: c.contacts.emails, sites,
    },
    heads,
    founders,
    owners: c.owners,
    okvedExtra: c.okvedExtra,
    codes,
    bankAccounts: c.bankAccounts,
    staff: c.staff,
    statistics: c.statistics,
    fns: c.fns,
    finance: c.finance,
    taxesPaid: c.taxesPaid,
    taxDebts: c.taxDebts,
    taxBurden: c.taxBurden,
    arbitration: c.arbitration,
    leasing: c.leasing,
    licenses: c.licenses,
    sro: c.sro,
    ekg: c.ekg,
    warnings: [...c.warnings, ...r.warnings],
    truncated,
    registryDate,
    sources,
    recordDates: c.recordDates,
    formerHeads: r.formerHeads,
    shareholders: r.shareholders,
    formerFounders: r.formerFounders,
    shares: r.shares,
    foundedCompanies: r.foundedCompanies,
    formerAddresses: r.formerAddresses,
    procurement: r.procurement,
    taxOffice: r.taxOffice,
    notes: r.notes,
    predecessors: r.predecessors,
    successors: r.successors,
    kpp,
    registryDates,
  }
}
