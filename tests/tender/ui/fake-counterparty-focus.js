// Синтетический сервер «Контур.Фокус» (внутренний API /api/counterparty-focus, контракт этапа 3) для настоящих экранов в
// Vite-стенде. Подменяет src/api/counterpartyFocus.js (tests/tender/lib/stand.mjs): клиент — настоящий
// (src/api/counterpartyFocusClient.js), «сервер» — fetch ниже. Данные вымышленные.
//
// Состояние карточки определяет «сервер» по строке window.__fakeDb.counterparties: нет ИНН — 'no-inn'; есть отчёт — 'ready';
// иначе 'empty'. version — непрозрачная строка с микросекундами; совпала с запрошенной — короткий ответ { unchanged: true }.
//
// Параметры адреса стенда:
//   focusReady=cp-1,cp-2 — у этих карточек отчёт уже есть (у остальных — «нет отчёта»);
//   focusCompany=cp-1    — у этих карточек (из focusReady) отчёт — «карточка компании» (source.kind) с расширенными сведениями (details);
//   focusTextsLimit=N    — порог байт отчёта, выше которого инстанции и аннотации дел отдаются только с texts=1 (по умолчанию 1 000 000,
//                          как на сервере);
//   focusLatency=N       — задержка ответов, мс (по умолчанию 0; при page.clock — не использовать, ответы удерживает hold);
//   focusList=missing|error — список карточек с отчётом (GET /cards): прежний образ API (404) | сбой сервера (500);
//   focusOldPortal=1     — «старый портал» (вход Supabase): counterpartyFocusAvailable() — false, вкладка отчёт не запрашивает.
// Управление из теста — window.__focusFake:
//   setReport(id, report | null) — положить/убрать отчёт карточки (version меняется); report(id, patch) — вымышленный отчёт;
//   details(patch)               — вымышленные расширенные сведения (все разделы карточки компании; sources — по непустым полям, если не
//                                   переданы в patch), patch поверх; companyReport(id, patch) — отчёт вида «карточка компании»;
//   sectionsReport(id, otherInfo, patch) — карточка компании вместе с реестром, «Другая информация» — из реестра (sources.otherInfo);
//                                   patch — поверх расширенных сведений (registryDate по умолчанию — 23.12);
//   bump(id)                     — только новая version (карточка «изменилась» без правки отчёта);
//   fail(id, { status, code } | { network: true } | { idle: true } | null) — ответ-сбой на запросы карточки (null — снять);
//   hold(id, { ignoreAbort }) / release(id) — удержать ответы по карточке / отдать все удержанные; held(id) — сколько удержано.
//                                   По умолчанию отмена запроса снимает его с удержания (как fetch); ignoreAbort — транспорт отмену
//                                   не заметил: запрос остаётся и после release получает ответ (запоздалый ответ прежней области);
//   importApplied()              — событие среза «импорт применён» (вкладка перечитывает отчёт);
//   jobs, setJob(jobId, patch), user() — ход заданий импорта (для шага C2) и UUID вошедшего.
// Учёт запросов — window.__focusStats: requests[{ kind: 'card'|'list'|'import'|'job'|'find', id, version (запрошенная), texts, answerVersion, status, bytes, unchanged, held, at }],
// card(id?) — запросы отчёта (по карточке), reset(). bytes — длина тела ответа в байтах (UTF-8): число синтетическое, без сжатия.
import { createCounterpartyFocusClient } from '../../../src/api/counterpartyFocusClient'
// Тот же экземпляр модуля событий, что у вкладки: «импорт применён» отправляется отсюда (диалог импорта — шаг C2).
import { emitFocusImportApplied } from '../../../src/components/counterparty/focus/focusEvents'
import { createImportsFake } from './fake-counterparty-focus-imports.js'

const params = new URLSearchParams(location.search)
const LATENCY = Number(params.get('focusLatency') || 0)
const READY = new Set((params.get('focusReady') || '').split(',').filter(Boolean))
const COMPANY = new Set((params.get('focusCompany') || '').split(',').filter(Boolean))
const TEXTS_LIMIT = Number(params.get('focusTextsLimit') || 1_000_000)
const JSON_TYPE = { 'content-type': 'application/json' }

// ── Вымышленные реквизиты: ОГРН — с верной контрольной цифрой (первые 12 цифр по модулю 11, затем по модулю 10) ──
const ogrn13 = (base12) => base12 + String(Number(BigInt(base12) % 11n) % 10)

let versionSeq = 100000
const nextVersion = () => `2026-12-21T09:00:00.${String(++versionSeq).padStart(6, '0')}+00:00`

const cards = {}
const cardOf = (id) => (cards[id] ||= { report: null, version: nextVersion(), error: null, held: [] })
const dbRow = (id) => (window.__fakeDb?.counterparties || []).find((c) => c.id === id) || null

function makeReport(id, patch = {}) {
  const row = dbRow(id) || { name: `Карточка ${id}`, inn: null }
  const n = Number(String(id).replace(/\D+/g, '')) || 1
  const base = {
    reportDate: '2026-12-18',
    refreshWarning: null,
    source: { fileName: 'Мои_контрагенты-2026-12-18.xlsx', sheet: 'Мои контрагенты', row: 10 + n, kind: 'registry', importedAt: '2026-12-18T07:30:00.123Z' },
    company: {
      name: row.name, fullName: `Вымышленное общество «${row.name}» (полное наименование)`, inn: row.inn ?? null, kpp: '770101001', ogrn: ogrn13(`10277390${String(n).padStart(4, '0')}`),
      status: `Действующая организация (вымышленный отчёт ${id})`, registeredOn: '2016-03-14', liquidatedOn: null,
      okvedCode: '41.20', okvedName: 'Строительство жилых и нежилых зданий', smeCategory: 'Малое предприятие', staff: 46,
      authorizedCapital: '10000.00', otherInfo: 'Вымышленные сведения для проверки вёрстки.\nВторая строка.',
    },
    checks: [
      { text: 'Есть неисполненные обязательства (вымышленная отметка)', tone: 'critical' },
      { text: 'Требуется внимание (вымышленная отметка)', tone: 'warning' },
      { text: 'Активность в течение года', tone: 'positive' },
      { text: 'Сведения о компании', tone: 'neutral' },
    ],
    finance: { year: 2025, revenue: '327500000.50', netProfit: '-15800000', balance: '2500000000' },
    arbitration: { defendant: { count: 3, amount: '1250400.40' }, plaintiff: { count: 0, amount: '0' } },
    enforcement: { count: 1, amount: '84000.00' },
    details: null,
    keptFields: {},
  }
  return { ...base, ...patch, company: { ...base.company, ...(patch.company || {}) } }
}

// Вымышленные расширенные сведения в виде ответа сервера (server/osp-api/src/lib/focusDetailsReport.js): все разделы карточки компании;
// длинные списки (доп. ОКВЭД, дела истца) — чтобы проверить «Показать все». Поля реестра по умолчанию пусты.
const SOURCE_KEYS = [
  'lists', 'heads', 'founders', 'owners', 'okvedExtra', 'bankAccounts', 'staff', 'statistics', 'leasing', 'licenses', 'sro', 'ekg', 'recordDates',
  'fns', 'finance', 'taxesPaid', 'taxDebts', 'taxBurden', 'formerHeads', 'shareholders', 'formerFounders', 'shares', 'foundedCompanies',
  'predecessors', 'successors', 'formerAddresses', 'taxOffice', 'notes',
]
const NESTED_SOURCE_KEYS = ['contacts', 'codes', 'names', 'registration', 'arbitration', 'procurement']

const filled = (value) => {
  if (value === null || value === undefined || value === '') return false
  if (Array.isArray(value)) return value.length > 0
  if (typeof value === 'object') return Object.values(value).some(filled)
  return true
}

function sourcesOf(details) {
  const sources = {}
  for (const key of SOURCE_KEYS) if (filled(details[key])) sources[key] = 'company'
  for (const key of NESTED_SOURCE_KEYS) {
    for (const [inner, value] of Object.entries(details[key] ?? {})) {
      if (inner !== 'addressSince' && inner !== 'addressFirstRecordAt' && filled(value)) sources[`${key}.${inner}`] = 'company'
    }
  }
  return sources
}

const link = (patch) => ({ name: null, inn: null, ogrn: null, sharePercent: null, amountRub: null, since: null, firstRecordAt: null, group: null, note: null, ...patch })
const courtCase = (patch) => ({
  date: null, number: null, category: null, amountRub: null, status: null,
  plaintiffs: [], defendants: [], thirdParties: [], interestedParties: [], instances: null, annotation: null, note: null, ...patch,
})
const nothing = () => ({ amountRub: null, count: null })

function makeDetails(patch = {}) {
  const years = [2022, 2023, 2024, 2025]
  const by = (base) => Object.fromEntries(years.map((y, i) => [y, base + i * 1000]))
  const details = {
    version: 2,
    reportDate: '2026-12-22',
    lists: ['Реестр субъектов малого и среднего предпринимательства', 'Список поставщиков (вымышленный)'],
    names: { foreign: 'Test Builders LLC' },
    registration: { authorityCode: '7700', taxAuthorityCode: '7701', taxRegisteredAt: '2016-03-20' },
    contacts: {
      address: '123456, г. Тестоград, ул. Вымышленная, д. 1, офис 2', addressSince: '2022-05-10', addressFirstRecordAt: '2016-03-14',
      phones: ['+7 (000) 000-00-01', '+7 (000) 000-00-02'], emails: ['info@example.invalid'], sites: ['example.invalid'],
    },
    heads: [{ position: 'Генеральный директор', ...link({ name: 'Иванов Иван Иванович', inn: '500100732160', since: '2021-03-29', firstRecordAt: '2021-03-30' }) }],
    founders: [
      link({ name: 'Петров Пётр Петрович', inn: '500100732161', sharePercent: 50, amountRub: 5000, since: '2021-03-29' }),
      link({ name: 'ООО «Вымышленный холдинг»', inn: '5001007321', ogrn: '1027739000001', sharePercent: 50, amountRub: 5000, since: '2021-03-29' }),
    ],
    owners: [{ name: 'Петров Пётр Петрович', inn: '500100732161', ogrn: null, sharePercent: 50, amountRub: null, since: null, firstRecordAt: null, note: null }],
    okvedExtra: Array.from({ length: 40 }, (_, i) => ({ code: `42.${String(i + 10).padStart(2, '0')}`, name: `Вымышленный вид деятельности ${i + 1}` })),
    codes: {
      okpo: '12345678', okato: '45286590000', oktmo: '45390000', okopf: '12400', okogu: '4210013', okfs: '16', sfr: '087-000-000000',
      pfr: null, fss: null, foms: null,
    },
    bankAccounts: [{ bank: 'Вымышленный банк', note: 'упоминание в 2023 году' }],
    staff: [{ year: 2024, headcount: 11, avgSalaryRub: 92000 }, { year: 2025, headcount: 12, avgSalaryRub: 95000.5 }],
    statistics: ['Вымышленная строка статистики'],
    fns: { year: 2025, incomeThousandRub: 120500, expensesThousandRub: 118200 },
    finance: {
      years,
      notes: [],
      rows: [
        { form: 1, code: '1600', name: 'Баланс', group: 'Актив', values: by(120000), startValues: by(110000) },
        { form: 1, code: '1300', name: 'Итого по разделу III (капитал и резервы)', group: 'Пассив', values: { 2025: -15800 }, startValues: {} },
        { form: 2, code: '2110', name: 'Выручка', group: null, values: by(310000), startValues: {} },
        { form: 2, code: '2400', name: 'Чистая прибыль (убыток)', group: null, values: { 2024: 1200, 2025: -5400 }, startValues: {} },
      ],
    },
    taxesPaid: { years: [2024, 2025], rows: [{ name: 'Налог на прибыль', values: { 2024: 1234567, 2025: 2345678 } }], notes: [] },
    taxDebts: { periods: ['2026-10', '2026-11'], rows: [{ name: 'Пени', values: { '2026-11': 77 } }], notes: ['Вымышленная сноска: задолженность на 01.11.2026.'] },
    taxBurden: { years: [2024, 2025], rows: [{ name: 'Налоговая нагрузка', values: { 2024: '2,80 %', 2025: '3,50 %' } }] },
    arbitration: {
      plaintiff: Array.from({ length: 30 }, (_, i) => courtCase({
        date: '2026-03-01', number: `А40-${1000 + i}/2026`, category: 'Взыскание задолженности', amountRub: 10000 + i, status: 'Рассмотрено',
        ...(i === 0 ? {
          plaintiffs: [{ name: 'ООО «Вымышленный истец»', inn: '5001007321', ogrn: '1027739000001' }],
          defendants: [{ name: 'ООО «Вымышленный ответчик»', inn: '5001007329', ogrn: null }],
          instances: 'Первая инстанция: вымышленный суд.\nАпелляция: вымышленный суд.',
          annotation: 'Вымышленная аннотация дела.\nВторая строка аннотации.',
          note: 'Сумма: 100 000 долл.',
        } : {}),
      })),
      defendant: [courtCase({ date: '2025-06-01', number: 'А40-2/2025', category: 'Иные дела', status: 'Не завершено' })],
    },
    leasing: [{
      number: 'Л-1', lessor: 'Вымышленный лизинг', lessee: null, sublease: null, startDate: '2024-01-01', plannedEndDate: '2027-01-01',
      subject: 'Экскаватор', status: 'Действует', endDate: null, endReason: null,
    }],
    licenses: [{
      source: 'Реестр лицензий', number: 'ЛО-00-001', registeredAt: '2023-02-02', startDate: '2023-02-02', endDate: null, status: 'Действует',
      authority: 'Вымышленный орган', activity: 'Деятельность', territory: null, addresses: null, other: null,
    }],
    sro: [{
      regNumber: 'СРО-С-001', name: 'Вымышленное СРО', memberStatus: 'Член', sroStatus: 'Действует', registeredAt: '2022-02-02', endedAt: null,
      responsibility: 'Первый уровень', basis: null, rightCapital: 'Да', rightHazardous: null, rightNuclear: null, obligations: null,
      damageFund: null, contractFund: null,
    }],
    ekg: { grade: 'BB - Пример', status: 'Присвоен', score: 61, ecology: 20, staff: 11, state: 30, sourceUrl: 'https://ekg.example.invalid/company' },
    warnings: ['Неизвестное поле «Прочее» пропущено'],
    truncated: {},
    registryDate: null,
    registryDates: {},
    kpp: null,
    recordDates: [{ label: 'Полное наименование', value: null, since: '2016-03-14', firstRecordAt: '2016-03-14' }],
    formerHeads: [],
    shareholders: [],
    formerFounders: [],
    shares: [],
    foundedCompanies: [],
    formerAddresses: [],
    procurement: { supplierContracts: nothing(), supplierPurchases: nothing(), customerContracts: nothing(), customerPurchases: nothing() },
    taxOffice: null,
    notes: null,
    predecessors: [],
    successors: [],
    ...patch,
  }
  return { ...details, sources: patch.sources ?? sourcesOf(details) }
}

// Тяжёлый отчёт без texts=1 — без инстанций и аннотаций дел (server/osp-api/src/lib/counterpartiesData.js, omitCaseTexts).
function omitCaseTexts(report) {
  const arbitration = report.details?.arbitration
  if (!arbitration || bytesOf(JSON.stringify(report)) <= TEXTS_LIMIT) return report
  const cases = [...arbitration.plaintiff, ...arbitration.defendant]
  if (!cases.some((item) => item.instances != null || item.annotation != null)) return report
  const bare = (list) => list.map((item) => Object.fromEntries(Object.entries(item).filter(([key]) => key !== 'instances' && key !== 'annotation')))
  return {
    ...report,
    details: { ...report.details, arbitration: { plaintiff: bare(arbitration.plaintiff), defendant: bare(arbitration.defendant) }, caseTextsOmitted: true },
  }
}

// Отчёт вида «карточка компании» (детальная выгрузка): источник — лист «Сводка и история», расширенные сведения со своей датой.
function makeCompanyReport(id, patch = {}) {
  const reportDate = patch.reportDate ?? '2026-12-22'
  return makeReport(id, {
    reportDate,
    source: { fileName: 'ООО_Вымышленная_компания-1027739000001-2026-12-22.xlsx', sheet: 'Сводка и история', row: 1, kind: 'company', importedAt: '2026-12-22T07:30:00.123Z' },
    details: makeDetails({ reportDate }),
    ...patch,
  })
}

// Обе выгрузки: отчёт по карточке компании, «Другая информация» (строки «Раздел [число]») — из реестра «Мои контрагенты».
function makeSectionsReport(id, otherInfo, patch = {}) {
  const details = makeDetails({ registryDate: '2026-12-23', ...patch })
  return makeCompanyReport(id, { company: { otherInfo }, details: { ...details, sources: { ...details.sources, otherInfo: 'registry' } } })
}

// Имя файла детальной выгрузки: «<название>-<ОГРН 13 или 15 цифр>-ГГГГ-ММ-ДД.xlsx».
const isCompanyFileName = (name) => /^.+-(?:\d{13}|\d{15})-\d{4}-\d{2}-\d{2}\.xlsx$/.test(String(name ?? ''))

for (const id of READY) cardOf(id).report = COMPANY.has(id) ? makeCompanyReport(id) : makeReport(id)

// ── Учёт запросов ──
const stats = window.__focusStats = {
  requests: [],
  card: (id) => stats.requests.filter((r) => r.kind === 'card' && (id === undefined || r.id === id)),
  reset: () => { stats.requests.length = 0 },
}
const bytesOf = (text) => new TextEncoder().encode(text).length

// ── Задания импорта (для шага C2) ──
const jobs = {}
const jobKeys = {}
const uuid = (n) => `9a000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const user = () => String(window.__focusServerUser ?? window.__testRole?.user?.id ?? '')

function answer(body, status = 200, extra = {}) {
  const text = JSON.stringify(body)
  return { status, text, bytes: bytesOf(text), headers: { ...JSON_TYPE, ...extra }, body }
}
const failWith = (status, code, text = 'Сбой синтетического сервера') => answer({ error: text, code }, status)
const notFound = () => failWith(404, 'OSP_NOT_FOUND', 'Не найдено')

// Задания импорта (шаг C2) — fake-counterparty-focus-imports.js; успех задания кладёт вымышленный отчёт в карточки из applies.
const imports = createImportsFake({
  answer, failWith, notFound, user, jobs, jobKeys, uuid,
  // Файл карточки компании (по имени) кладёт отчёт вида «company» с расширенными сведениями, реестровый — отчёт «registry» (сведения прежние).
  applyReport: (id, reportDate, fileName) => {
    const card = cardOf(id)
    const company = { status: `Обновлено импортом ${reportDate} (вымышленный отчёт ${id})` }
    card.report = isCompanyFileName(fileName)
      ? makeCompanyReport(id, { reportDate, company, source: { fileName, sheet: 'Сводка и история', row: 1, kind: 'company', importedAt: new Date().toISOString() } })
      : makeReport(id, { reportDate, company, details: card.report?.details ?? null })
    card.version = nextVersion()
  },
})

function cardAnswer(id, version, texts) {
  const card = cardOf(id)
  const row = dbRow(id)
  if (!row) return notFound()
  const current = card.version
  if (version && version === current) return answer({ id, version: current, unchanged: true })
  const innText = String(row.inn ?? '').trim()
  if (!innText) return answer({ id, version: current, state: 'no-inn', report: null })
  if (!card.report) return answer({ id, version: current, state: 'empty', report: null })
  const report = { ...card.report, company: { ...card.report.company, name: row.name, inn: row.inn } }
  return answer({ id, version: current, state: 'ready', report: texts ? report : omitCaseTexts(report) })
}

function route(request, url) {
  const path = url.pathname.replace(/^\/api\/counterparty-focus/, '')
  const method = String(request.method || 'GET').toUpperCase()
  if (method === 'GET' && path === '/cards') {
    return { kind: 'list', id: null, version: null, respond: () => {
      if (params.get('focusList') === 'missing') return failWith(404, null)
      if (params.get('focusList') === 'error') return failWith(500, 'OSP_INTERNAL')
      const rows = window.__fakeDb?.counterparties || []
      return answer({ ids: rows.filter((row) => !row.deleted_at && String(row.inn ?? '').trim() && cards[row.id]?.report).map((row) => row.id) })
    } }
  }
  const cardMatch = /^\/cards\/([^/]+)$/.exec(path)
  if (method === 'GET' && cardMatch) {
    const id = decodeURIComponent(cardMatch[1])
    const version = url.searchParams.get('version')
    const texts = url.searchParams.get('texts') === '1'
    return { kind: 'card', id, version, texts, respond: () => {
      const error = cardOf(id).error
      if (error?.network) throw new TypeError('Failed to fetch')
      if (error?.idle) return failWith(401, 'OSP_IDLE', 'Вкладка простаивает — продолжите работу')
      if (error) return failWith(error.status, error.code ?? null)
      return cardAnswer(id, version, texts)
    } }
  }
  const imported = imports.route(request, url, path, method)
  if (imported) return imported
  return { kind: 'other', id: null, version: null, respond: () => failWith(404, null) }
}

const wait = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms)
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('Запрос отменён', 'AbortError')) })
})

async function fakeFetch(input, init = {}) {
  const url = new URL(typeof input === 'string' ? input : input.url, location.origin)
  const signal = init.signal
  const entry = route({ method: init.method, headers: init.headers, body: init.body }, url)
  const record = { kind: entry.kind, id: entry.id, version: entry.version, texts: entry.texts === true, answerVersion: null, status: null, bytes: null, unchanged: null, held: false, at: Date.now() }
  stats.requests.push(record)
  if (signal?.aborted) throw new DOMException('Запрос отменён', 'AbortError')
  // Ответ сервер составляет в момент приёма запроса; удержание и задержка — путь ответа до браузера (запоздалый ответ несёт прежние данные).
  let result = null
  let thrown = null
  try { result = entry.respond() } catch (error) { thrown = error }
  if (entry.gate) await entry.gate(signal) // удержание ответа на запрос импорта (fake-counterparty-focus-imports.js)
  const card = entry.kind === 'card' ? cardOf(entry.id) : null
  if (card?.hold) {
    record.held = true
    const ignoreAbort = card.hold.ignoreAbort === true
    let lateAbort = false
    await new Promise((resolve, reject) => {
      const item = { resolve }
      card.held.push(item)
      signal?.addEventListener('abort', () => {
        if (ignoreAbort) { lateAbort = true; return }
        card.held = card.held.filter((h) => h !== item)
        reject(new DOMException('Запрос отменён', 'AbortError'))
      })
    })
    // Транспорт, не заметивший отмену, всё равно доставляет ответ: клиент отвечает за него сам.
    if (lateAbort) return deliver(record, result, thrown)
  }
  if (LATENCY) await wait(LATENCY, signal)
  else await Promise.resolve()
  if (signal?.aborted) throw new DOMException('Запрос отменён', 'AbortError')
  return deliver(record, result, thrown)
}

function deliver(record, result, thrown) {
  if (thrown) throw thrown
  record.status = result.status
  record.bytes = result.bytes
  record.answerVersion = result.body?.version ?? null
  record.unchanged = result.body?.unchanged === true
  return new Response(result.text, { status: result.status, headers: result.headers })
}

window.__focusFake = {
  setReport(id, report) { const card = cardOf(id); card.report = report; card.version = nextVersion() },
  report: makeReport,
  details: makeDetails,
  companyReport: makeCompanyReport,
  sectionsReport: makeSectionsReport,
  bump(id) { cardOf(id).version = nextVersion() },
  fail(id, error) { cardOf(id).error = error },
  hold(id, options = {}) { cardOf(id).hold = { ignoreAbort: options.ignoreAbort === true } },
  release(id) {
    const card = cardOf(id)
    card.hold = null
    const items = card.held
    card.held = []
    for (const item of items) item.resolve()
  },
  held: (id) => cardOf(id).held.length,
  importApplied: emitFocusImportApplied,
  jobs,
  setJob(jobId, patch) { Object.assign(jobs[jobId], patch) },
  user,
}
window.__focusImports = imports.api

export const counterpartyFocus = createCounterpartyFocusClient({ fetchImpl: fakeFetch })
// Как в src/api/counterpartyFocus.js: отчёты есть только на новом портале; ?focusOldPortal=1 — «старый портал».
export const counterpartyFocusAvailable = () => !params.has('focusOldPortal')
