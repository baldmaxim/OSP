// Данные стенда экрана тендера подрядчика (contractor-tender-stand.html, src/pages/contractor-tender): тендеры в четырёх состояниях утверждённого
// превью П2 и подделки функций базы, которые читает экран и рабочее место расценки (BidWorkspace). Файл ВОР собирается здесь же (xlsx) и лежит в
// «хранилище» стенда (window.__fakeFiles). Кабинет и его данные (cabinet-seed.js) стенд не использует.
//
//   ?s=open|participant|rejected|completed|declined — тендер (по умолчанию participant): № 741 без заявки; № 451 участник; № 823 заявка
//     отклонена; № 355 завершён (участник); № 360 отказавшийся от участия (идёт приём). Ещё один идущий тендер № 452 (s=other) — для перехода.
//   ?result=second|second-nopct|win|win-scope|summing|restart|closed|empty|missing|error — ответ bid_tender_result для завершённого (missing —
//     функции нет, как в прежней базе; error — сбой чтения). Меняется на лету: window.__tenderResult = '…'.
//   ?selfReg=1 — учётка с регистрации: файлов s3_documents нет, ведомости читает служба (bid_positions), скачивание — отдельным маршрутом.
//   ?supply=1 — у № 451 разрешены цены снабжения бетона (7 500) и взята ли она — ?supplyTaken=1; счёт «Счёт ПСК № 072813.pdf» и маршрут его просмотра.
//   ?openDocs=1 — у № 741 (без заявки) в базе лежат файлы: проверка, что экран их не читает.
//   ?template=1 — администратор прикрепил «Шаблон договора подряда»: маршрут /api/fn/bid-contract-template отдаёт его тому, у кого есть
//     доступ к тендеру (без параметра — «Шаблона нет»). Вызовы — window.__templateCalls.
//   ?templateFail=N — первые N вызовов этого маршрута отвечают отказом ?templateStatus (500 по умолчанию; hang — не отвечает вовсе).
//   ?preview=1 — просмотр «от имени подрядчика»: экран читает шаблон путём сотрудника (section_templates + s3_documents).
//   window.__vorNames = { file_id: имя } — настоящие имена файлов ВОР в ответе /api/fn/bid-vor-file.
//   ?big=1 — у файлов тендеров большие размеры (по 200 МБ): проверка предупреждения перед «Скачать все документы».
// Журналы: window.__bidCalls (вызовы функций), window.__tenderChanges (onTenderChange), window.__summaries (onSummary), window.__declined.
// Сбои и задержки (тест ставит их на лету): window.__fail = { bid_rates_save: { times: 1, code: '42501', message: '…' }, bid_form_save: {…} } — первые
// times вызовов отвечают отказом (window.__refused — имена функций по порядку отказов); window.__hold = { bid_rates_save: промис } — запись ждёт его выполнения.
import * as XLSX from 'xlsx'
import { readBidFileBytes } from '../../../src/utils/bidVor'

const params = new URLSearchParams(window.location.search)
export const SCENARIO = params.get('s') || 'participant'
const SELF = params.get('selfReg') === '1'
const SUPPLY = params.get('supply') === '1'
const CP = { id: 'cp-alpha', name: 'ООО Альфа', ...(SELF ? { selfRegistered: true } : {}) }
const ok = (data) => ({ data, error: null })
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10)

window.__fakeRole = {
  role: 'contractor', isAdmin: false, isSuperAdmin: false, isEmployee: false, isContractor: true, isLoggedIn: true,
  canEdit: () => false, canView: () => false, user: { id: 'contractor-1' }, scopedObjectIds: [],
  userProfile: { full_name: 'Альфин А. А.' }, contractorInfo: CP, logout: async () => {}, previewActive: false,
}

function vorBook() {
  const wb = XLSX.utils.book_new()
  const add = (name, aoa) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), name)
  add('Главный лист', [['', 'Особые условия, которые необходимо учесть'], ['', 'ГУ в размере 5 % (Пять процентов)'], [], [1, 'Наименование контрагента', '']])
  add('Материалы', [
    ['№ п/п', 'Наименование', 'Ед. изм.', 'Объём', 'Цена за ед. с доставкой и НДС', 'Итого'],
    [1, 'Бетон В25 W8', 'м3', 130.5, '', ''],
    [2, 'Арматура А500С d12', 'т', 3.25, '', ''],
  ])
  add('Работы', [
    ['№ п/п', 'Наименование', 'Ед. изм.', 'Объём', 'Цена за ед. с НДС', 'Итого'],
    [1, 'Устройство монолитной плиты', 'м3', 130.5, '', ''],
    [2, 'Армирование плиты', 'т', 3.25, '', ''],
  ])
  add('КП', [
    ['№ п/п', 'КОД', 'Наименование затрат', 'Примечание', 'Ед. изм.', 'Объем по виду работ', 'Общий расход по материалу'],
    ['', '', 'Монолитные работы', '', '', '', ''],
    ['1', '', 'Плита паркинга', '', '', '', ''],
    ['1.1', 'Р', 'Устройство монолитной плиты', '', 'м3', 120.5, ''],
    ['', 'мат.', 'Бетон В25 W8', '', 'м3', 120.5, 120.5],
    ['1.2', 'Р', 'Армирование плиты', '', 'т', 3.25, ''],
    ['', 'мат.', 'Арматура А500С d12', '', 'т', 3.25, 3.25],
    ['', '', 'ИТОГО', '', '', '', ''],
  ])
  return `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${XLSX.write(wb, { type: 'base64', bookType: 'xlsx' })}`
}
// Содержимое — только латиница (btoa не принимает кириллицу): имя файла в «хранилище» стенда от содержимого не зависит.
const pdf = (tag) => `data:application/pdf;base64,${btoa(`%PDF-1.4 stand ${tag}`)}`

// Тендеры — в виде тендера кабинета (ContractorCabinetPage: fromCabinetRow), как их отдаёт страница экрану.
const base = {
  tender_start_date: '2026-10-01', tender_package_link: 'https://disk.example.ru/pack', pricedCount: 0, pricedTotal: 0,
}
export const ROWS = {
  open: {
    ...base, id: 't-open', public_tender_number: 741, work_description: 'Монтаж металлоконструкций на кровле секций 2, 3',
    status: 'Идет тендерная процедура', isOpen: true, tender_end_date: day(7), start_date: '2027-01-15', end_date: '2027-04-30',
    objects: { name: 'ЖК «Речной»', address: 'г. Москва, Береговой пр-д, вл. 5' }, responsible_name: 'Петрова Анна Сергеевна', responsible_phone: '+7 (900) 000-00-02',
    access: null, participationStatus: null,
  },
  participant: {
    ...base, id: 't-part', public_tender_number: 451,
    work_description: 'Устройство вентилируемого фасада с облицовкой керамогранитом, секции 1–4; монтаж подсистемы, утепление, откосы и отливы',
    status: 'Идет тендерная процедура', isOpen: true, tender_end_date: day(2), start_date: '2027-01-10', end_date: '2027-06-20',
    objects: { name: 'ЖК «Северный квартал»', address: 'г. Москва, ул. Лесная, вл. 12, корп. 1–3' }, responsible_name: 'Иванов Иван Иванович', responsible_phone: '+7 (900) 000-00-01',
    access: 'invited', participationStatus: 'request_sent',
  },
  other: {
    ...base, id: 't-other', public_tender_number: 452, work_description: 'Кровельные работы',
    status: 'Идет тендерная процедура', isOpen: true, tender_end_date: day(10), start_date: '2027-02-01', end_date: '2027-05-01',
    objects: { name: 'ЖК «Лесной»', address: 'г. Москва, ул. Лесная, вл. 14' }, responsible_name: 'Иванов Иван Иванович', responsible_phone: '+7 (900) 000-00-01',
    access: 'invited', participationStatus: 'request_sent',
  },
  rejected: {
    ...base, id: 't-rej', public_tender_number: 823, work_description: 'Электромонтажные работы мест общего пользования',
    status: 'Идет тендерная процедура', isOpen: true, tender_end_date: day(25), start_date: '2027-02-01', end_date: '2027-05-31',
    objects: { name: 'ЖК «Ин Джой»', address: 'Московская обл., г. Химки, мкр. Левобережный, ул. Совхозная, вл. 1' }, responsible_name: 'Кузнецова Мария Викторовна', responsible_phone: '+7 (900) 000-00-04',
    access: 'rejected', participationStatus: null,
  },
  completed: {
    ...base, id: 't-done', public_tender_number: 355, work_description: 'Монтаж оконных блоков и витражей',
    status: 'Завершен', isOpen: false, tender_end_date: '2026-11-12', start_date: '2026-12-01', end_date: '2027-03-31',
    objects: { name: 'ЖК «Речной»', address: 'г. Москва, Береговой пр-д, вл. 5' }, responsible_name: 'Петрова Анна Сергеевна', responsible_phone: '+7 (900) 000-00-02',
    access: 'invited', participationStatus: 'proposal_provided',
  },
  declined: {
    ...base, id: 't-decl', public_tender_number: 360, work_description: 'Кровля', status: 'Идет тендерная процедура', isOpen: true,
    tender_end_date: day(9), start_date: '2027-02-01', end_date: '2027-05-01',
    objects: { name: 'ЖК «Березки»', address: 'г. Москва, ул. Березовая, 3' }, responsible_name: 'Петрова Анна Сергеевна', responsible_phone: '+7 (900) 000-00-02',
    access: 'invited', participationStatus: 'declined',
  },
}
// Что «база» знает о доступе организации: заявка и участие меняются функциями ниже.
const state = Object.fromEntries(Object.values(ROWS).map((r) => [r.id, { access: r.access, invite: r.participationStatus }]))

const docs = []
const files = {}
const addDoc = (tenderId, id, category, name, mime) => {
  const key = `tenders/${tenderId}/${id}-${name}`
  docs.push({ id, owner_type: 'tender', owner_id: tenderId, doc_category: category, file_name: name, s3_key: key, mime_type: mime, size_bytes: params.get('big') === '1' ? 200 * 1024 * 1024 : 9000, created_at: '2026-10-20T10:00:00Z' })
  files[key] = mime === 'application/pdf' ? pdf(id) : vorBook()
}
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
for (const tid of ['t-part', 't-done', 't-other', 't-decl', 't-open', 't-rej']) {
  if (tid === 't-open' && params.get('openDocs') !== '1') continue
  addDoc(tid, `${tid}-vor1`, 'vor_statement', 'ВОР Корпус 1.xlsx', XLSX_MIME)
  addDoc(tid, `${tid}-vor2`, 'vor_statement', 'ВОР Корпус 2.xlsx', XLSX_MIME)
  addDoc(tid, `${tid}-vorpdf`, 'vor', 'Ведомость по корпусам.pdf', 'application/pdf')
  for (const n of [1, 2, 3]) addDoc(tid, `${tid}-rd${n}`, 'rd', `РД КЖ лист ${n}.pdf`, 'application/pdf')
  addDoc(tid, `${tid}-tz`, 'tender_package', 'Техническое задание.pdf', 'application/pdf')
  addDoc(tid, `${tid}-graph`, 'tender_package', 'График производства работ.pdf', 'application/pdf')
}
window.__fakeFiles = files
if (params.get('preview') === '1') {
  docs.push({ id: 'tpl-file', owner_type: 'general', owner_id: 'tpl-contract', doc_category: 'section_template', file_name: 'Шаблон договора подряда.docx',
    s3_key: 'general/tpl-contract/1-dogovor.docx', size_bytes: 245000, created_at: '2026-12-20T10:00:00Z' })
  files['general/tpl-contract/1-dogovor.docx'] = `data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,${btoa('PK stand template')}`
}

const db = window.__fakeDb = {
  s3_documents: docs,
  section_templates: [{ id: 'tpl-contract', code: 'tenders_contract_works', title: 'Шаблон договора подряда' }],
  tender_counterparties: [], tender_bid_requests: [], tender_bid_rates: [],
  // У № 451 ставка НДС уже указана: вкладка «Анкета» без своей отметки «!» (она есть, пока ставки нет), отметка о незаписанном видна отдельно.
  tender_bid_forms: [{ id: 'form-part', tender_id: 't-part', counterparty_id: 'cp-alpha', answers: { 'f-vat': { label: 'Ставка НДС', value: '22 %' } }, updated_at: '2026-11-01T10:00:00Z' }],
  bid_form_fields: [
    { id: 'f-name', label: 'Наименование контрагента', hint: null, kind: 'text', options: null, code: null, sort_order: 10, is_active: true, created_at: '2026-10-23T00:00:00Z' },
    { id: 'f-vat', label: 'Ставка НДС', hint: 'выберите из списка', kind: 'select', options: ['22 %', '7 %', '5 %', '0 %'], code: 'vat', sort_order: 20, is_active: true, created_at: '2026-10-23T00:00:00Z' },
    { id: 'f-visit', label: 'Информация о посещении объекта', hint: null, kind: 'text', options: null, code: null, sort_order: 30, is_active: true, created_at: '2026-10-23T00:00:00Z' },
  ],
}
for (const t of ['tender_bid_files', 'bid_company_answers']) {
  window.__fakeErrors = { ...(window.__fakeErrors || {}), [t]: { code: 'PGRST205', message: `Could not find the table 'public.${t}' in the schema cache` } }
}

const keyOf = (r) => `${r.kind}|${r.item_key}|${r.unit_key || ''}`
const rowById = (id) => Object.values(ROWS).find((r) => r.id === id)
const accessOf = (id) => state[id]?.access || null
window.__bidCalls = []
// Сбой и задержка функции, поставленные тестом.
const failure = (name) => {
  const f = window.__fail?.[name]
  if (!f || !(f.times > 0)) return null
  f.times -= 1
  ;(window.__refused ||= []).push(name) // сколько отказов уже отдано (тест ждёт n-й)
  return { data: null, error: { code: f.code || '', message: f.message || 'Нет связи с сервером' } }
}
const held = async (name) => { if (window.__hold?.[name]) await window.__hold[name] }

const RESULTS = {
  win: [{ kind: 'win', cheaper_pct: null, scope_note: null }],
  'win-scope': [{ kind: 'win', cheaper_pct: null, scope_note: 'монтаж оконных блоков, секции 1–2' }],
  second: [{ kind: 'second', cheaper_pct: 7, scope_note: null }],
  'second-nopct': [{ kind: 'second', cheaper_pct: null, scope_note: null }],
  summing: [{ kind: 'summing', cheaper_pct: null, scope_note: null }],
  restart: [{ kind: 'restart', cheaper_pct: null, scope_note: null }],
  closed: [{ kind: 'closed', cheaper_pct: null, scope_note: null }],
  empty: [],
}
window.__tenderResult = params.get('result') || 'second'

window.__fakeRpc = {
  bid_tender_result: ({ p_tender, p_account }) => {
    window.__bidCalls.push({ fn: 'bid_tender_result', p_tender, p_account })
    const mode = window.__tenderResult
    if (mode === 'missing') return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.bid_tender_result(p_account, p_tender) in the schema cache' } }
    if (mode === 'error') return { data: null, error: { code: 'XX000', message: 'Сбой чтения итога' } }
    return ok(RESULTS[mode] || [])
  },
  bid_positions: ({ p_tender }) => {
    window.__bidCalls.push({ fn: 'bid_positions', p_tender })
    const refused = failure('bid_positions')
    if (refused) return refused
    const access = accessOf(p_tender)
    if (!access) return { data: null, error: { code: '42501', message: 'Сначала подайте заявку на участие в этом тендере' } }
    if (access === 'rejected') return ok([])
    const bytes = Uint8Array.from(atob(vorBook().split(',')[1]), (c) => c.charCodeAt(0))
    const parsed = readBidFileBytes(bytes)
    return ok(['Корпус 1', 'Корпус 2'].map((n, i) => ({
      file_id: `${p_tender}-vor${i + 1}`, title: `ВОР ${n}`, status: 'ok', error: null,
      positions: [...parsed.materials, ...parsed.works], structure: parsed.structure, conditions: parsed.conditions,
    })))
  },
  bid_request: ({ p_tender }) => {
    window.__bidCalls.push({ fn: 'bid_request', p_tender })
    if (!state[p_tender].access) { state[p_tender].access = 'pending'; db.tender_bid_requests.push({ id: `req-${p_tender}`, tender_id: p_tender, counterparty_id: CP.id, status: 'pending' }) }
    return ok(state[p_tender].access)
  },
  contractor_set_participation: ({ p_tender, p_status }) => {
    window.__bidCalls.push({ fn: 'contractor_set_participation', p_tender, p_status })
    state[p_tender].invite = p_status
    return ok(null)
  },
  bid_rates_save: async ({ p_tender, p_rows }) => {
    window.__bidCalls.push({ fn: 'bid_rates_save', p_tender, rows: p_rows })
    await held('bid_rates_save')
    const refused = failure('bid_rates_save')
    if (refused) return refused
    if (!['invited', 'pending', 'accepted'].includes(accessOf(p_tender)) || !rowById(p_tender)?.isOpen || state[p_tender].invite === 'declined') {
      return { data: null, error: { code: '42501', message: 'Приём предложений по этому тендеру закрыт или у вас нет доступа' } }
    }
    for (const r of p_rows) {
      const row = { tender_id: p_tender, counterparty_id: CP.id, kind: r.kind, item_key: r.key, unit_key: r.unit_key || '' }
      const i = db.tender_bid_rates.findIndex((x) => x.tender_id === p_tender && keyOf(x) === keyOf(row))
      if (r.price == null && !r.note) { if (i >= 0) db.tender_bid_rates.splice(i, 1); continue }
      const full = { ...row, id: i >= 0 ? db.tender_bid_rates[i].id : crypto.randomUUID(), name: r.name, unit: r.unit, volume: r.volume, price: r.price,
        total: r.price == null ? null : Math.round(r.price * (r.volume || 0) * 100) / 100, note: r.note, source: r.source, updated_at: new Date().toISOString() }
      if (i >= 0) db.tender_bid_rates[i] = full; else db.tender_bid_rates.push(full)
    }
    return ok(p_rows.length)
  },
  bid_form_save: async ({ p_tender, p_answers }) => {
    window.__bidCalls.push({ fn: 'bid_form_save', p_tender, answers: p_answers })
    await held('bid_form_save')
    const refused = failure('bid_form_save')
    if (refused) return refused
    let form = db.tender_bid_forms.find((f) => f.tender_id === p_tender)
    if (!form) { form = { id: crypto.randomUUID(), tender_id: p_tender, counterparty_id: CP.id, answers: {} }; db.tender_bid_forms.push(form) }
    for (const [k, v] of Object.entries(p_answers)) {
      const f = db.bid_form_fields.find((x) => x.id === k)
      if (!f) continue
      if (!String(v).trim()) delete form.answers[k]
      else form.answers[k] = { label: f.label, value: String(v).trim() }
    }
    form.updated_at = new Date().toISOString()
    return ok(form.answers)
  },
}

// ── Цены снабжения и счёт (?supply=1): как в стенде кабинета, только у № 451 ───────────────────────────────────
if (SUPPLY) {
  const parsed = readBidFileBytes(Uint8Array.from(atob(vorBook().split(',')[1]), (c) => c.charCodeAt(0)))
  const concrete = parsed.materials.find((p) => /Бетон/.test(p.name))
  const PRICES = [{ item_key: concrete.itemKey, unit_key: concrete.unitKey, price: 7500 }]
  db.tender_bid_supply_access = [{ tender_id: 't-part', counterparty_id: CP.id, status: 'granted', requested_at: '2026-11-20T09:00:00Z', decided_at: '2026-11-21T09:00:00Z' }]
  delete window.__fakeErrors.tender_bid_supply_access
  const INVOICE = { id: 'doc-supply-inv', file_name: 'Счёт ПСК № 072813.pdf', s3_key: 'tenders/t-part/supply/schet-072813.pdf', created_at: '2026-11-18T09:00:00Z' }
  files[INVOICE.s3_key] = pdf('invoice 072813')
  if (params.get('supplyTaken') === '1') {
    db.tender_bid_rates.push({ id: 'r-supply', tender_id: 't-part', counterparty_id: CP.id, kind: 'material', item_key: concrete.itemKey, unit_key: concrete.unitKey,
      name: concrete.name, unit: concrete.unit, volume: concrete.volume, price: 7500, total: Math.round(7500 * concrete.volume * 100) / 100, note: null, source: 'supply', updated_at: '2026-11-22T10:00:00Z' })
  }
  const takenDocs = () => PRICES.filter((sp) => db.tender_bid_rates.some((r) => r.tender_id === 't-part' && r.kind === 'material' && r.item_key === sp.item_key
    && r.unit_key === sp.unit_key && r.source === 'supply' && r.price === sp.price))
    .map((sp) => ({ item_key: sp.item_key, unit_key: sp.unit_key, document_id: INVOICE.id, file_name: INVOICE.file_name, uploaded_at: INVOICE.created_at }))
  Object.assign(window.__fakeRpc, {
    bid_supply_prices: ({ p_tender }) => ok(p_tender === 't-part' ? PRICES : []),
    bid_supply_docs: ({ p_tender }) => ok(p_tender === 't-part' ? takenDocs() : []),
  })
  window.__supplyDocCalls = []
  const prevFetch = window.fetch.bind(window)
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  window.fetch = async (url, init = {}) => {
    const href = String(url?.url || url)
    if (!href.endsWith('/api/fn/bid-supply-doc')) return prevFetch(url, init)
    const body = JSON.parse(init.body || '{}')
    window.__supplyDocCalls.push(body)
    await new Promise((r) => setTimeout(r, 60))
    if (!takenDocs().some((d) => d.document_id === body.document_id)) return json(404, { error: 'Счёт недоступен' })
    if (body.view === true) return json(200, { presigned_url: files[INVOICE.s3_key], expires_in: 300, file_name: INVOICE.file_name, inline: true })
    return json(200, { presigned_url: `https://fake-s3.invalid/${INVOICE.s3_key}`, expires_in: 300, file_name: INVOICE.file_name })
  }
}

// ── Учётка с регистрации: маршрут скачивания файла ВОР по id (/api/fn/bid-vor-file), ключа файла у неё нет ─────────────
window.__vorFileCalls = []
{
  const prevFetch = window.fetch.bind(window)
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  window.fetch = async (url, init = {}) => {
    const href = String(url?.url || url)
    if (!href.endsWith('/api/fn/bid-vor-file')) return prevFetch(url, init)
    const body = JSON.parse(init.body || '{}')
    window.__vorFileCalls.push(body)
    await new Promise((r) => setTimeout(r, 60))
    const key = 'tenders/self/vor.xlsx'
    files[key] = vorBook()
    return json(200, { presigned_url: `https://fake-s3.invalid/${key}`, expires_in: 300, file_name: window.__vorNames?.[body.file_id] || `ВОР Корпус ${body.file_id.slice(-1)}.xlsx` })
  }
}
// ── «Шаблон договора подряда» (/api/fn/bid-contract-template): в приложении решает функция базы bid_contract_template ──────────
window.__templateCalls = []
let templateFailures = Number(params.get('templateFail')) || 0
{
  const prevFetch = window.fetch.bind(window)
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const NAME = 'Шаблон договора подряда.docx'
  window.fetch = async (url, init = {}) => {
    const href = String(url?.url || url)
    if (!href.endsWith('/api/fn/bid-contract-template')) return prevFetch(url, init)
    const body = JSON.parse(init.body || '{}')
    window.__templateCalls.push(body)
    if (templateFailures > 0) {
      templateFailures -= 1
      const status = params.get('templateStatus') || '500'
      // Не отвечает: только обрыв по пределу ожидания вызывающего.
      if (status === 'hang') return new Promise((resolve, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('abort', 'AbortError'))))
      return json(Number(status), { error: status === '429' ? 'Слишком много запросов к файлам — подождите минуту' : 'Не удалось получить шаблон договора' })
    }
    await new Promise((r) => setTimeout(r, 30))
    const access = accessOf(body.tender_id)
    if (params.get('template') !== '1' || !access || access === 'rejected') return json(404, { error: 'Шаблона нет' })
    if (body.meta === true) return json(200, { file_name: NAME, size_bytes: 245000 })
    const key = 'general/tpl/dogovor.docx'
    files[key] = `data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,${btoa('PK stand template')}`
    return json(200, { presigned_url: `https://fake-s3.invalid/${key}`, expires_in: 300, file_name: NAME })
  }
}
window.__standRowsFor = (id) => rowById(id)
