// Придуманные договоры стенда кабинета подрядчика (раздел «Договоры», бета): таблицы contracts, contract_counterparties, objects,
// tenders, contacts, s3_documents и функции psdc_get, psdc_get_rows, psdc_compare. Подключается из cabinet-seed.js.
//
// Организация стенда — «ООО Альфа» (cp-alpha). Что у неё есть (ID договора → что проверяется):
//   c-mono   ДП-101, «Лесной квартал», НДС 22 % в цене, инженер тендера с телефоном; ДС № 1 — новая ПДЦ взамен прежней (изменённая и
//            новая строки, доп. материалы СУ-10), ДС № 2 — доп. работы отдельной частью (номера разделов повторяются), ДС № 3 на
//            подписании; файлы договора и ДС № 1, среди них negotiation_template;
//   c-facade ДП-102, там же, цены без НДС; несколько контрагентов (основной — cp-beta); тендер без инженера; ДС № 1 изменил сумму без
//            своей ПСДЦ; ДС № 2 в работе (не виден, и его файл тоже);
//   c-roof   ДП-103, «Северный склад», приостановлен, ставка 0, без тендера; ДС № 1 — доп. работы без ПСДЦ;
//   c-sign   ДП-104, там же, на подписании, ставка не указана;
//   c-bare   без номера, даты, объекта, тендера и ПСДЦ — только сумма договора;
//   c-new, c-work (статусы new_request, in_work) и c-deleted (удалён) не показываются.
//   c-beta   ДП-201 — договор только «ООО Бета» (cp-beta).
//
// Свои случаи тест добавляет до загрузки страницы (page.addInitScript) в window.__contractsExtra: { contracts, contract_counterparties,
// objects, tenders, contacts, s3_documents, psdc: { [id]: { vat, included, previous, rows } }, files: { [s3_key]: data URL } }. Строки
// ПСДЦ — в той же краткой записи, что ниже (section, work): стоимости и итог считает стенд, как база. У договора и ДС с
// psdc_applied_id сумму psdc_total и поля по умолчанию стенд проставляет сам.

const section = (id, number, name, parent = null) => ({ kind: 'section', id, number, name, parent })
// volume и norm — строки до 5 и 2 знаков; matPrice и workPrice — за единицу работы.
const work = (id, number, name, unit, volume, matPrice, workPrice, parent, more = {}) => (
  { kind: 'work', id, number, name, unit, volume, matPrice, workPrice, parent, ...more })

const MONO = [
  section('m-s1', '1', 'Фундаменты и стены'),
  section('m-s11', '1.1', 'Фундаментная плита', 'm-s1'),
  work('m-1', '1.1.1', 'Устройство фундаментной плиты', 'м3', '120.5', 6500, 3200, 'm-s11', { norm: '1.02', material: 'Бетон В25 W6', maker: 'Завод «Образец»' }),
  work('m-2', '1.1.2', 'Армирование плиты', 'т', '3.25', 78000, 22000, 'm-s11', { norm: '1.05', material: 'Арматура А500С d12' }),
  work('m-3', '1.2', 'Гидроизоляция фундамента', 'м2', '400', 0, 350, 'm-s1'),
  section('m-s2', '2', 'Стены подвала'),
  work('m-4', '2.1', 'Кладка стен из блоков', 'м3', '85', 9000, 2500, 'm-s2', { dm: true, material: 'Блок газобетонный D500' }),
]
// ДС № 1: полная новая ведомость — объём плиты другой, появились перемычки.
const MONO_DS1 = [
  ...MONO.map((row) => ({ ...row, id: `d1-${row.id}`, line: row.id, parent: row.parent && `d1-${row.parent}`, ...(row.id === 'm-1' ? { volume: '130.5' } : {}) })),
  work('d1-m-5', '2.2', 'Устройство перемычек', 'шт', '24', 1200, 800, 'd1-m-s2', { material: 'Перемычка брусковая' }),
]
const MONO_DS2 = [
  section('x-s1', '1', 'Дополнительные работы'),
  work('x-1', '1.1', 'Устройство приямка', 'м3', '12.34567', 6500, 4100, 'x-s1', { norm: '1.02', material: 'Бетон В25 W6' }),
]
const FACADE = [
  section('f-s1', '1', 'Фасад'),
  work('f-1', '1.1', 'Монтаж подсистемы', 'м2', '900', 1800, 950, 'f-s1', { material: 'Подсистема алюминиевая' }),
  work('f-2', '1.2', 'Облицовка керамогранитом', 'м2', '900', 2400, 1100, 'f-s1', { norm: '1.1', material: 'Керамогранит 600×600', maker: 'Фабрика «Пример»' }),
  work('f-3', '1.3', 'Уборка фасада после монтажа', 'компл', '1', 0, 15000, 'f-s1'),
]
const ROOF = [
  section('r-s1', '1', 'Кровля'),
  work('r-1', '1.1', 'Устройство мембранной кровли', 'м2', '250', 720, 410, 'r-s1', { norm: '1.15', material: 'ПВХ-мембрана 1,5 мм' }),
]
const SIGN = [
  section('g-s1', '1', 'Отделка'),
  work('g-1', '1.1', 'Штукатурка стен', 'м2', '1500', 180, 520, 'g-s1', { material: 'Смесь гипсовая' }),
]
const BETA = [
  section('b-s1', '1', 'Благоустройство'),
  work('b-1', '1.1', 'Укладка брусчатки', 'м2', '300', 1300, 900, 'b-s1', { material: 'Брусчатка 60 мм' }),
]

const PSDC = {
  'p-mono': { vat: '22', included: true, rows: MONO },
  'p-mono-ds1': { vat: '22', included: true, previous: 'p-mono', rows: MONO_DS1 },
  'p-mono-ds2': { vat: '22', included: true, rows: MONO_DS2 },
  'p-facade': { vat: '22', included: false, rows: FACADE },
  'p-roof': { vat: '0', included: true, rows: ROOF },
  'p-sign': { vat: null, included: true, rows: SIGN },
  'p-beta': { vat: '22', included: true, rows: BETA },
}

const OBJECTS = [
  { id: 'co-1', name: 'ЖК «Лесной квартал»', address: 'Москва, ул. Образцовая, 1' },
  { id: 'co-2', name: 'Склад «Северный»', address: 'Московская область, проезд Примерный, 5' },
]
const CONTACTS = [{ id: 'ct-eng', full_name: 'Инженерова Анна Петровна', phone: '+7 900 000-00-01' }]
const tender = (id, number, contact) => ({ id, public_tender_number: number, work_description: `Тендер договора № ${number}`, status: 'Завершен',
  tender_type: 'main', deleted_at: null, responsible_contact_id: contact })
const TENDERS = [tender('t-mono', 601, 'ct-eng'), tender('t-facade', 602, null), tender('t-sign', 603, 'ct-eng')]

const root = (id, over) => ({ id, record_type: 'dp', parent_contract_id: null, root_contract_id: null, status: 'completed', ...over })
const ds = (id, type, parent, rootId, over) => ({ id, record_type: type, parent_contract_id: parent, root_contract_id: rootId, status: 'completed', ...over })

const CONTRACTS = [
  root('c-mono', { display_id: 101, counterparty_id: 'cp-alpha', contract_number: 'ДП-101', contract_date: '2026-02-16', object_id: 'co-1', tender_id: 't-mono',
    work_name: 'Монолитные работы, корпус 1', psdc_applied_id: 'p-mono' }),
  ds('c-mono-ds1', 'ds_vor', 'c-mono', 'c-mono', { display_id: 111, counterparty_id: 'cp-alpha', contract_number: '1', contract_date: '2026-05-12', object_id: 'co-1',
    changed_fields: ['contract_amount'], psdc_applied_id: 'p-mono-ds1' }),
  ds('c-mono-ds2', 'ds_extra', 'c-mono', 'c-mono', { display_id: 112, counterparty_id: 'cp-alpha', contract_number: '2', contract_date: '2026-06-03', object_id: 'co-1',
    work_name: 'Устройство приямка', psdc_applied_id: 'p-mono-ds2' }),
  ds('c-mono-ds3', 'ds_vor', 'c-mono-ds1', 'c-mono', { display_id: 113, counterparty_id: 'cp-alpha', contract_number: '3', contract_date: '2026-11-20', object_id: 'co-1',
    status: 'awaiting_paper_sign' }),
  root('c-facade', { display_id: 102, counterparty_id: 'cp-beta', contract_number: 'ДП-102', contract_date: '2026-03-02', object_id: 'co-1', tender_id: 't-facade',
    work_name: 'Устройство вентилируемого фасада', amount_includes_vat: false, psdc_applied_id: 'p-facade' }),
  ds('c-facade-ds1', 'ds_vor', 'c-facade', 'c-facade', { display_id: 114, counterparty_id: 'cp-beta', contract_number: '1', contract_date: '2026-07-01', object_id: 'co-1',
    changed_fields: ['contract_amount'], contract_amount: 6000000 }),
  ds('c-facade-ds2', 'ds_extra', 'c-facade', 'c-facade', { display_id: 115, counterparty_id: 'cp-beta', contract_number: '2', contract_date: '2026-12-01', object_id: 'co-1',
    status: 'in_work', contract_amount: 100000 }),
  root('c-roof', { display_id: 103, counterparty_id: 'cp-alpha', contract_number: 'ДП-103', contract_date: '2026-04-07', object_id: 'co-2', status: 'paused',
    work_name: 'Устройство кровли', vat_rate: 0, psdc_applied_id: 'p-roof' }),
  ds('c-roof-ds1', 'ds_extra', 'c-roof', 'c-roof', { display_id: 116, counterparty_id: 'cp-alpha', contract_number: '1', contract_date: '2026-09-14', object_id: 'co-2',
    contract_amount: 75000 }),
  root('c-sign', { display_id: 104, counterparty_id: 'cp-alpha', contract_number: 'ДП-104', contract_date: '2026-10-05', object_id: 'co-2', status: 'awaiting_paper_sign',
    tender_id: 't-sign', work_name: 'Отделка помещений', vat_rate: null, psdc_applied_id: 'p-sign' }),
  root('c-bare', { display_id: 105, counterparty_id: 'cp-alpha', contract_number: '', contract_date: null, object_id: null, contract_amount: 500000,
    work_name: 'Разовые работы', vat_rate: null, work_start_date: null, work_end_date: null }),
  root('c-new', { display_id: 106, counterparty_id: 'cp-alpha', contract_number: 'ДП-106', object_id: 'co-1', status: 'new_request', psdc_applied_id: null }),
  root('c-work', { display_id: 107, counterparty_id: 'cp-alpha', contract_number: 'ДП-107', object_id: 'co-1', status: 'in_work' }),
  root('c-deleted', { display_id: 108, counterparty_id: 'cp-alpha', contract_number: 'ДП-108', object_id: 'co-1', deleted_at: '2026-10-01T00:00:00Z' }),
  root('c-beta', { display_id: 201, counterparty_id: 'cp-beta', contract_number: 'ДП-201', contract_date: '2026-05-20', object_id: 'co-2',
    work_name: 'Благоустройство', psdc_applied_id: 'p-beta' }),
]
const PARTIES = [['c-mono', 'cp-alpha'], ['c-facade', 'cp-beta'], ['c-facade', 'cp-alpha'], ['c-beta', 'cp-beta']]
  .map(([contract, cp]) => ({ id: `cp-link-${contract}-${cp}`, contract_id: contract, counterparty_id: cp }))

const DEFAULTS = {
  deleted_at: null, contract_number: '', contract_date: null, contract_amount: null, psdc_total: null, psdc_applied_id: null, currency: 'RUB',
  work_name: null, object_id: null, vat_rate: 22, amount_includes_vat: true, changed_fields: [], work_start_date: '2026-03-01',
  work_end_date: '2026-12-31', tender_id: null,
}

const file = (id, owner, name, category, at) => ({ id, owner_type: 'contract', owner_id: owner, doc_category: category, file_name: name,
  s3_key: `contracts/${owner}/${id}`, created_at: at })
const FILES = [
  file('doc-mono-1', 'c-mono', 'Договор подряда ДП-101.pdf', 'contract', '2026-02-16T10:00:00Z'),
  file('doc-mono-tpl', 'c-mono', 'Шаблон для согласования.docx', 'negotiation_template', '2026-02-10T10:00:00Z'),
  file('doc-mono-ds1', 'c-mono-ds1', 'ДС № 1 к ДП-101.pdf', 'contract', '2026-05-12T10:00:00Z'),
  file('doc-facade-1', 'c-facade', 'Договор подряда ДП-102.pdf', 'contract', '2026-03-02T10:00:00Z'),
  file('doc-facade-ds2', 'c-facade-ds2', 'Проект ДС № 2.docx', 'contract', '2026-12-01T10:00:00Z'),
]

// ── Строки ПСДЦ, как их отдаёт psdc_get_rows ────────────────────────────────
// Стоимость — как в базе: объём (5 знаков) × цена (2 знака), половина копейки — от нуля; целые числа, без потери копеек.
const scaled = (value, digits) => BigInt(Math.round(Number(value) * 10 ** digits))
const costOf = (volume, price) => {
  const product = scaled(volume, 5) * scaled(price, 2)
  const sign = product < 0n ? -1n : 1n
  return sign * ((sign * product + 50000n) / 100000n)
}
const money = (kopecks) => {
  const sign = kopecks < 0n ? '-' : ''
  const abs = kopecks < 0n ? -kopecks : kopecks
  return `${sign}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`
}

function buildPsdc(id, { vat = '22', included = true, previous = null, rows }) {
  let total = 0n
  const built = rows.map((row, order) => {
    const common = { id: row.id, logical_line_id: row.line || row.id, row_order: order + 1, row_kind: row.kind === 'section' ? 'section' : 'process',
      number: row.number, name: row.name, parent_section_id: row.parent || null, legacy_deleted: false }
    if (row.kind === 'section') return common
    const material = costOf(row.volume, row.matPrice)
    const labour = costOf(row.volume, row.workPrice)
    const cost = row.dm ? labour : material + labour
    total += cost
    return { ...common, unit: row.unit, consumption_norm: row.norm ?? null, volume: Number(row.volume).toFixed(5),
      material_price: money(scaled(row.matPrice, 2)), material_cost: money(material), work_price: money(scaled(row.workPrice, 2)), work_cost: money(labour),
      unit_price: money(scaled(row.matPrice, 2) + scaled(row.workPrice, 2)), total_cost: money(cost), is_customer_material: !!row.dm,
      materials: row.material ?? null, manufacturer: row.maker ?? null }
  })
  return { id, total: money(total), vat_rate: vat == null ? null : Number(vat).toFixed(2), vat_included: included, previous, rows: built }
}

// Отличия от предыдущей ведомости, как psdc_compare: строки сопоставляются по logical_line_id.
const COMPARED = ['number', 'name', 'unit', 'consumption_norm', 'volume', 'material_price', 'work_price', 'material_cost', 'work_cost',
  'total_cost', 'manufacturer', 'materials', 'is_customer_material']
function compare(current, previous) {
  if (!previous) return { previous: null, rows: {}, removed: [] }
  const before = new Map(previous.rows.map((row) => [row.logical_line_id, row]))
  const rows = {}
  for (const row of current.rows) {
    const old = before.get(row.logical_line_id)
    const fields = old ? COMPARED.filter((f) => old[f] !== row[f]).map((f) => (f === 'is_customer_material' ? 'customer_material' : f)) : []
    rows[row.id] = { status: !old ? 'new' : fields.length ? 'changed' : 'same', fields }
  }
  return { previous: { id: previous.id, total: previous.total }, rows, removed: [] }
}

export function seedContracts(db) {
  const extra = window.__contractsExtra || {}
  const all = (seed, key) => [...seed, ...(extra[key] || [])]
  const psdc = new Map(Object.entries({ ...PSDC, ...extra.psdc }).map(([id, spec]) => [id, buildPsdc(id, spec)]))

  const add = (table, rows) => { db[table] = [...(db[table] || []), ...rows] }
  add('contracts', all(CONTRACTS, 'contracts').map((row) => ({
    ...DEFAULTS, psdc_total: psdc.get(row.psdc_applied_id)?.total ?? null, ...row,
  })))
  add('contract_counterparties', all(PARTIES, 'contract_counterparties'))
  add('objects', all(OBJECTS, 'objects'))
  add('contacts', all(CONTACTS, 'contacts'))
  add('tenders', all(TENDERS, 'tenders'))
  const files = all(FILES, 's3_documents')
  add('s3_documents', files)
  for (const f of files) {
    window.__fakeFiles[f.s3_key] = extra.files?.[f.s3_key] ?? `data:application/pdf;base64,${btoa(`%PDF-1.4 ${f.id}`)}`
  }

  // Связи, которые встраивают запросы раздела (fake-supabase.js).
  window.__fakeRelations = {
    contracts: { objects: { table: 'objects', column: 'object_id' } },
    contract_counterparties: { contracts: { table: 'contracts', column: 'contract_id' } },
    tenders: { responsible: { table: 'contacts', column: 'responsible_contact_id' } },
  }

  const answer = (read) => ({ p_psdc_id }) => {
    const found = psdc.get(p_psdc_id)
    return found
      ? { data: read(found), error: null }
      : { data: null, error: { code: '42501', message: 'ПСДЦ не найдена или нет доступа' } }
  }
  Object.assign(window.__fakeRpc, {
    psdc_get: answer(({ id, total, vat_rate, vat_included }) => ({ id, total, vat_rate, vat_included })),
    psdc_get_rows: answer((found) => found.rows.map((row) => ({ ...row }))),
    psdc_compare: answer((found) => compare(found, psdc.get(found.previous))),
  })
}
