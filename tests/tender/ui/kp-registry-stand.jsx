// Реестр расценок → «Расценки от подрядчиков (КП)» (миграция 20261122) — отдельно от остальных стендов: страница
// реестра со своими данными. «Представление» kp_rates_registry стенда — таблица в памяти; ручные расценки
// (kp_manual_rates) попадают в него сразу, как в базе (живое объединение), — триггером «после записи» стенда.
//   ?kpRegistryLegacy=1 — колонок источника ещё нет (база раньше миграции): выборка с ними отвечает 42703.
//   ?canEdit=0 — без права правки реестра.
// kp_rates_lookup — похожие расценки: строки реестра, у которых есть общее слово с наименованием (окончательную
// похожесть считает страница).
// Вкладка «Договорные расценки (Larix)» — larix_rates_registry и larix_sync_runs в памяти, даты — от сегодняшнего дня.
//   ?larixMissing=1 — представления ещё нет (база прежнего портала); ?larixMany=N — ещё N строк, чтобы читать страницами.
import RatesRegistryPage from '../../../src/pages/RatesRegistryPage'

const params = new URLSearchParams(window.location.search)
const fdb = window.__fakeDb
const OBJ = { id: 'kr-obj-1', name: 'ЖК Стендовый' }
const TENDER = { id: 'kr-t1', work_description: 'Электромонтаж корпуса 1', object_id: OBJ.id, public_tender_number: 512, tender_type: 'main', deleted_at: null }
const CPS = [{ id: 'kr-cp-1', name: 'ООО Стенд-Электро' }, { id: 'kr-cp-2', name: 'ООО Кабельщик' }]

const base = { tender_id: TENDER.id, tender_desc: TENDER.work_description, object_id: OBJ.id, object_name: OBJ.name, proposal_date: '2026-10-01',
  source_url: null, manual_id: null, note: null, estimate_name: null, source_doc_id: null, source_doc_name: null }
const kpRow = (id, cp, item_type, item_name, unit, price, extra = {}) => ({
  ...base, id, item_type, item_name, unit, price, counterparty_id: cp.id, counterparty_name: cp.name, source_kind: 'kp', ...extra,
})

fdb.kp_rates_registry = [
  kpRow('kr-1', CPS[0], 'material', 'Кабель ВВГнг(А)-LS 3х2,5', 'м', 120, { estimate_name: 'ВОР ЭОМ', source_doc_id: 'kr-doc-1', source_doc_name: 'КП Стенд-Электро.xlsx' }),
  kpRow('kr-2', CPS[1], 'material', 'Кабель ВВГнг(А)-LS 3х2,5', 'м', 100, { estimate_name: 'ВОР ЭОМ' }),
  kpRow('kr-3', CPS[1], 'material', 'Лоток перфорированный 100х50', 'м', 450, { source_kind: 'site', proposal_date: '2026-10-20' }),
  kpRow('kr-4', CPS[0], 'work', 'Прокладка кабеля в лотке', 'м', 45, { estimate_name: 'ВОР ЭОМ', source_doc_id: 'kr-doc-1', source_doc_name: 'КП Стенд-Электро.xlsx' }),
]
if (params.get('kpRegistryVersions') === '1') {
  const version = (id, seq, superseded) => ({ estimate_version_id: id, estimate_version_seq: seq,
    estimate_version_created_at: seq === 1 ? '2026-12-01T12:00:00Z' : '2026-12-10T12:00:00Z',
    estimate_version_superseded_at: superseded })
  Object.assign(fdb.kp_rates_registry[0], version('kr-v1', 1, '2026-12-10T12:00:00Z'))
  Object.assign(fdb.kp_rates_registry[1], version('kr-v2', 2, null))
}

fdb.kp_manual_rates = []
fdb.s3_documents.push({ id: 'kr-doc-1', owner_type: 'tender', owner_id: TENDER.id, s3_key: 'tenders/kr-t1/kp.pdf', file_name: 'КП Стенд-Электро.xlsx',
  mime_type: 'application/pdf', size_bytes: 2048, created_at: '2026-10-01T10:00:04Z', uploaded_by_name: 'Инженер' })
window.__fakeFiles = { ...(window.__fakeFiles || {}), 'tenders/kr-t1/kp.pdf': 'data:application/pdf;base64,JVBERi0xLjQK' }
fdb.counterparties.push(...CPS)
fdb.objects = [...(fdb.objects || []), OBJ]
fdb.tenders.push(TENDER)
fdb.kp_rates_registry_filter_objects = [{ object_id: OBJ.id, object_name: OBJ.name }]
fdb.kp_rates_registry_filter_counterparties = CPS.map((c) => ({ counterparty_id: c.id, counterparty_name: c.name }))
fdb.kp_rates_registry_filter_tenders = [{ tender_id: TENDER.id, tender_desc: TENDER.work_description, object_id: OBJ.id }]
fdb.app_settings = [...(fdb.app_settings || []).filter((s) => s.key !== 'rates_registry_refreshed_at'),
  { key: 'rates_registry_refreshed_at', value: '2026-10-30T09:00:00Z' }]

// Ручная строка → строка «представления», как в базе: подрядчик, объект (свой или тендера), документ.
const viewRow = (m) => {
  const t = fdb.tenders.find((x) => x.id === m.tender_id)
  const objectId = m.object_id || t?.object_id || null
  const doc = m.s3_document_id ? fdb.s3_documents.find((d) => d.id === m.s3_document_id) : null
  return {
    id: `manual-${m.id}`, item_type: m.item_type, item_name: m.item_name, unit: m.unit, price: m.price, tender_id: m.tender_id,
    counterparty_id: m.counterparty_id, object_id: objectId, tender_desc: t?.work_description || null,
    object_name: fdb.objects.find((o) => o.id === objectId)?.name || null,
    counterparty_name: fdb.counterparties.find((c) => c.id === m.counterparty_id)?.name || null, proposal_date: m.rate_date,
    source_kind: 'manual', estimate_name: null, source_doc_id: m.s3_document_id || null, source_doc_name: doc?.file_name || null,
    source_url: m.doc_url || null, manual_id: m.id, note: m.note || null,
  }
}
const syncManual = () => {
  fdb.kp_rates_registry = [...fdb.kp_rates_registry.filter((r) => r.source_kind !== 'manual'), ...fdb.kp_manual_rates.map(viewRow)]
  window.__fakeTouch('kp_rates_registry')
}
window.__fakeTriggers = { ...(window.__fakeTriggers || {}), kp_manual_rates: (row) => { row.created_by_name ??= 'Инженер Стендов' } }
window.__fakeAfter = { ...(window.__fakeAfter || {}), kp_manual_rates: () => syncManual(), s3_documents: () => syncManual() }
fdb.kp_manual_rates.push({ id: 'kr-m1', item_type: 'material', item_name: 'Лоток перфорированный 100х50', unit: 'м', price: 430,
  counterparty_id: CPS[0].id, object_id: null, tender_id: TENDER.id, rate_date: '2026-10-25', doc_url: 'https://disk.example.invalid/kp-lotok.pdf',
  s3_document_id: null, note: 'Цена с доставкой до объекта', created_by_name: 'Инженер Стендов' })
syncManual()

const words = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').split(/[^a-zа-я0-9]+/).filter((w) => w.length >= 4)
window.__lookupCalls = []
window.__fakeRpc = {
  ...(window.__fakeRpc || {}),
  kp_rates_lookup({ p_names, p_kind }) {
    window.__lookupCalls.push({ names: p_names, kind: p_kind })
    const out = []
    p_names.forEach((name, i) => {
      const w = new Set(words(name))
      for (const r of fdb.kp_rates_registry) {
        if (p_kind && r.item_type !== p_kind) continue
        if (!words(r.item_name).some((x) => w.has(x))) continue
        out.push({ ...r, idx: i + 1, sim: 0.5 })
      }
    })
    return { data: JSON.parse(JSON.stringify(out)), error: null }
  },
}

const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)
const LARIX_CPS = [{ id: 11, name: 'ООО Альфа-Монтаж' }, { id: 12, name: 'ООО Бета-Строй' }, { id: 13, name: 'ИП Гамма' }]
const LARIX_PROJECTS = [{ id: 21, name: 'ЖК Первый' }, { id: 22, name: 'ЖК Второй' }]
let larixSeq = 1000
const larixRow = (item_name, unit, price_material, price_work, cp, project, contract_id, contract_number, object_type, contract_date, extra = {}) => ({
  id: larixSeq++, item_name, unit, price_material, price_work, vat_rate: null, materials_used: null, comment: null,
  project_id: project.id, project_name: project.name, contractor_id: cp.id, contractor_name: cp.name, contract_id, contract_number, contract_date,
  contract_state: 'Заключен', object_type, osp_contract_id: null, repeats: 1, ...extra,
})
const [cpA, cpB, cpC] = LARIX_CPS
const [prA, prB] = LARIX_PROJECTS
fdb.larix_rates_registry = [
  // Один подрядчик, один объект: договор и новее — ДС с другой ценой; считается только цена ДС.
  larixRow('Кабель ВВГнг(А)-LS 3х2,5 (м)', 'м', 100, null, cpA, prA, 501, 'Д-1', 'Договор', daysAgo(400)),
  larixRow('Кабель ВВГнг(А)-LS 3х2,5 (м)', 'м', 110, null, cpA, prA, 502, '1', 'ДС на изменение ВОР', daysAgo(100), { comment: 'Цена с доставкой' }),
  larixRow('Кабель ВВГнг(А)-LS 3х2,5', 'м.пог.', 130, null, cpB, prB, 503, 'Д-2', 'Договор', daysAgo(90), { osp_contract_id: 'osp-503' }),
  // Другая марка и другой размер — не аналоги.
  larixRow('Кабель ППГнг(А)-HF 3х2,5 (м)', 'м', 900, null, cpC, prB, 504, 'Д-3', 'Договор', daysAgo(80)),
  larixRow('Кабель ВВГнг(А)-LS 4х16 (м)', 'м', 5000, null, cpC, prB, 504, 'Д-3', 'Договор', daysAgo(80)),
  // Обе цены; приписки версии прайса не считаются числами.
  larixRow('Устройство цементно-песчаной стяжки 50 мм (04.24г)', 'м2', 400, 900, cpA, prA, 505, 'Д-4', 'Договор', daysAgo(300)),
  larixRow('Устройство цементно-песчаной стяжки 50 мм (04.25г)', 'м2', null, 1000, cpB, prB, 506, 'Д-5', 'Договор', daysAgo(60)),
  larixRow('Арматура А500С d12', 'кг', 70, null, cpB, prB, 506, 'Д-5', 'Договор', daysAgo(60)),
  // Без размера — только «возможная», работа — тоже.
  larixRow('Лоток перфорированный', 'м', 450, null, cpA, prA, 505, 'Д-4', 'Договор', daysAgo(300)),
  larixRow('Монтаж лотка перфорированного 100х50', 'м', null, 300, cpA, prA, 505, 'Д-4', 'Договор', daysAgo(300)),
  larixRow('Герметик силиконовый', 'шт', 500, null, cpC, prB, 504, 'Д-3', 'Договор', daysAgo(80)),
]
// Подвкладки «Материалы» / «Работы» — отбор по наличию цены (.not(…, 'is', null)); позиция с обеими ценами — в обеих.
window.__fakeNotNull = [...(window.__fakeNotNull || []), 'larix_rates_registry']
for (let i = 0; i < Number(params.get('larixMany') || 0); i++) {
  fdb.larix_rates_registry.push(larixRow(`Позиция заполнения ${i}`, 'шт', 10 + i, null, cpC, prB, 600 + (i % 7), 'Д-9', 'Договор', daysAgo(30)))
}
fdb.larix_sync_runs = [{ id: 1, status: 'ok', started_at: `${daysAgo(0)}T05:00:00Z`, finished_at: `${daysAgo(0)}T05:01:00Z`, error_code: null, positions_count: fdb.larix_rates_registry.length,
  larix_contracts: 6, matched_contracts: 1, response_keys: [], filters: { projects: LARIX_PROJECTS, contractors: LARIX_CPS, contracts: [], states: ['Заключен'] } }]
if (params.get('larixMissing') === '1') {
  window.__fakeErrors = { ...(window.__fakeErrors || {}), larix_rates_registry: { code: '42P01', message: 'relation "larix_rates_registry" does not exist' } }
}

// Вкладка «Расценки от снабжения СУ-10» и «Загрузить из Excel» (миграция 20270224): «представление» supply_rates_registry —
// цены снабжения из тендеров + загруженные строки (живое объединение, как в базе); supply_registry_import — запись порцией с
// пропуском такой же расценки (ключ — как уникальный индекс базы). Объекты — для распознавания названий из файла.
//   ?supplyImportMissing=1 — таблиц загрузки ещё нет (база раньше миграции): кнопки нет.
// Миграция 20270227: у строки реестра — подробности из файла и ссылка на счёт (окно «Расценка», колонка «Документ»).
//   ?supplyDetailsMissing=1 — колонок подробностей ещё нет: выборка с ними отвечает 42703, колонки «Документ» нет.
const SUPPLY_OBJECTS = [
  { id: 'sr-zil33', name: 'ЖК  ЗИЛ 33' }, { id: 'sr-zil31', name: 'ЖК ЗИЛ 31' }, { id: 'sr-zil18', name: 'ЖК ЗИЛ 18; 19; 27' },
  { id: 'sr-prim1', name: 'ЖК PRIMAVERA (1-й ЭТАП)' }, { id: 'sr-prim13', name: 'ЖК Primavera к13' }, { id: 'sr-prim14', name: 'ЖК Primavera к14' },
  { id: 'sr-dom56', name: 'ЖК Дом 56' }, { id: 'sr-renov', name: 'ЖК Реновация' },
]
fdb.objects.push(...SUPPLY_OBJECTS)
const SUPPLY_TENDER = { id: 'sr-t1', work_description: 'Отделка МОП', object_id: 'sr-zil33', public_tender_number: 640, tender_type: 'main', deleted_at: null }
fdb.tenders.push(SUPPLY_TENDER, { ...SUPPLY_TENDER, id: 'sr-t1m', public_tender_number: 641, tender_type: 'materials' })
const siteRows = [
  { id: 'sr-1', source_type: 'supply_su10', source_name: 'СУ-10', item_name: 'Плитка керамогранит 600х600', unit: 'м2', price: 1850, tender_id: SUPPLY_TENDER.id,
    object_id: 'sr-zil33', tender_desc: SUPPLY_TENDER.work_description, object_name: 'ЖК  ЗИЛ 33', rate_date: '2026-10-04T21:00:00.000Z', import_id: null,
    contractor_label: null, doc_number: null, order_number: null, source_file: null, invoice_url: null, object_label: null, tender_label: null, row_no: null },
  { id: 'sr-2', source_type: 'supply_su10', source_name: 'СУ-10', item_name: 'Клей плиточный', unit: 'кг', price: 32, tender_id: SUPPLY_TENDER.id,
    object_id: 'sr-zil33', tender_desc: SUPPLY_TENDER.work_description, object_name: 'ЖК  ЗИЛ 33', rate_date: '2026-10-04T21:00:00.000Z', import_id: null,
    contractor_label: null, doc_number: null, order_number: null, source_file: null, invoice_url: null, object_label: null, tender_label: null, row_no: null },
]
// Миграция 20270306: строки счетов и КП тендеров (source_type 'supply_doc', файл — doc_id, удалён из тендера — doc_deleted_at),
// статус — supply_doc_rates_status.
//   ?supplyDocs=1 — в реестре три строки счетов: применённая, не применённая и из удалённого файла.
//   ?supplyDocsMissing=1 — колонок строк счетов ещё нет (20270306 не применена): 42703, «Документ» и подробности остаются.
const DOC_FILE = 'Счёт 101 от 20.11.2026.pdf'
const docRow = (id, item_name, price, over = {}) => ({ ...siteRows[0], id, source_type: 'supply_doc', source_name: 'Счёт / КП', item_name,
  unit: 'шт', price, rate_date: '2026-11-19T21:00:00.000Z', source_file: DOC_FILE, doc_id: 'sr-doc-1', doc_deleted_at: null, ...over })
const docRows = params.get('supplyDocs') === '1' ? [
  docRow('sr-d1', 'Автомат 1P 16A', 410),
  docRow('sr-d2', 'Розетка двойная с заземлением', 230),
  docRow('sr-d3', 'Щит распределительный ЩРН-12', 1900, { source_file: 'КП старое.pdf', doc_id: 'sr-doc-2', doc_deleted_at: '2026-11-24T09:00:00.000Z' }),
] : []
if (docRows.length) {
  fdb.s3_documents.push({ id: 'sr-doc-1', owner_type: 'tender', owner_id: SUPPLY_TENDER.id, s3_key: 'tenders/sr-t1/schet-101.pdf', file_name: DOC_FILE,
    mime_type: 'application/pdf', size_bytes: 2048, doc_category: 'supply_doc', created_at: '2026-11-25T07:00:00Z', uploaded_by_name: 'Снабженец' })
  window.__fakeFiles = { ...(window.__fakeFiles || {}), 'tenders/sr-t1/schet-101.pdf': 'data:application/pdf;base64,JVBERi0xLjQK' }
}
window.__supplyDocStatusCalls = []
window.__fakeRpc.supply_doc_rates_status = ({ p_ids }) => {
  window.__supplyDocStatusCalls.push(p_ids)
  return { data: p_ids.filter((id) => docRows.some((r) => r.id === id)).map((id) => ({ id, applied: id === 'sr-d1' })), error: null }
}
if (params.get('supplyDocsMissing') === '1') {
  window.__fakeMissingColumns = { ...(window.__fakeMissingColumns || {}), supply_rates_registry: ['doc_id', 'doc_deleted_at'] }
}
fdb.supply_registry_imports = []
fdb.supply_registry_rates = []
const supplyNorm = (s) => String(s ?? '').toLowerCase().replace(/ё/g, 'е').replace(/[«»"'`()]/g, '').replace(/[\s.]+/g, ' ').trim()
const supplyViewRow = (m) => {
  const t = fdb.tenders.find((x) => x.id === m.tender_id)
  return {
    id: `import-${m.id}`, source_type: 'supply_import', source_name: m.source_name, item_name: m.item_name, unit: m.unit, price: m.price,
    tender_id: m.tender_id, object_id: m.object_id, tender_desc: t?.work_description || m.tender_label,
    object_name: fdb.objects.find((o) => o.id === m.object_id)?.name || m.object_label,
    rate_date: new Date(`${m.rate_date}T00:00:00+03:00`).toISOString(), import_id: m.import_id,
    contractor_label: m.contractor_label || null, doc_number: m.doc_number || null, order_number: m.order_number || null,
    source_file: m.source_file || null, invoice_url: m.invoice_url || null, object_label: m.object_label || null,
    tender_label: m.tender_label || null, row_no: m.row_no ?? null,
  }
}
const syncSupply = () => {
  const imported = fdb.supply_registry_rates.filter((m) => fdb.supply_registry_imports.some((i) => i.id === m.import_id))
  fdb.supply_registry_rates = imported
  fdb.supply_rates_registry = [...siteRows, ...docRows, ...imported.map(supplyViewRow)]
  const objs = new Map(fdb.supply_rates_registry.filter((r) => r.object_id).map((r) => [r.object_id, r.object_name]))
  fdb.supply_rates_registry_filter_objects = [...objs].map(([object_id, object_name]) => ({ object_id, object_name }))
  fdb.supply_rates_registry_filter_tenders = [{ tender_id: SUPPLY_TENDER.id, tender_desc: SUPPLY_TENDER.work_description, object_id: 'sr-zil33' }]
  for (const t of ['supply_rates_registry', 'supply_rates_registry_filter_objects', 'supply_registry_rates']) window.__fakeTouch(t)
}
syncSupply()
window.__fakeAfter = { ...window.__fakeAfter, supply_registry_imports: () => syncSupply() }
window.__supplyImportCalls = []
let supplySeq = 0
window.__fakeRpc.supply_registry_import = ({ p_import, p_file_name, p_options, p_rows }) => {
  window.__supplyImportCalls.push({ p_import, p_file_name, p_options, rows: p_rows.length })
  let importId = p_import
  if (!importId) {
    importId = `sr-imp-${++supplySeq}`
    fdb.supply_registry_imports.push({ id: importId, file_name: p_file_name, options: p_options, created_by_name: 'Инженер Стендов',
      created_at: new Date().toISOString() })
    window.__fakeTouch('supply_registry_imports')
  }
  const key = (r) => [supplyNorm(r.item_name), supplyNorm(r.unit), Number(r.price).toFixed(2), r.rate_date, r.object_id || supplyNorm(r.object_label),
    supplyNorm(r.source_name)].join('|')
  const have = new Set(fdb.supply_registry_rates.map(key))
  let added = 0
  for (const r of p_rows) {
    if (have.has(key(r))) continue
    have.add(key(r))
    fdb.supply_registry_rates.push({ ...r, id: `sr-row-${++supplySeq}`, import_id: importId })
    added++
  }
  syncSupply()
  return { data: [{ import_id: importId, added, skipped: p_rows.length - added }], error: null }
}
if (params.get('supplyDetailsMissing') === '1') {
  window.__fakeMissingColumns = { ...(window.__fakeMissingColumns || {}),
    supply_rates_registry: ['contractor_label', 'doc_number', 'order_number', 'source_file', 'invoice_url', 'object_label', 'tender_label', 'row_no'] }
}
if (params.get('supplyImportMissing') === '1') {
  window.__fakeErrors = { ...(window.__fakeErrors || {}),
    supply_registry_imports: { code: '42P01', message: 'relation "supply_registry_imports" does not exist' } }
}

if (params.get('kpRegistryLegacy') === '1') {
  window.__fakeMissingColumns = { ...(window.__fakeMissingColumns || {}),
    kp_rates_registry: ['source_kind', 'estimate_name', 'source_doc_id', 'source_doc_name', 'source_url', 'manual_id', 'note'] }
}

if (params.get('kpRegistryPreE2') === '1') {
  window.__fakeMissingColumns = { ...(window.__fakeMissingColumns || {}),
    kp_rates_registry: ['estimate_version_id', 'estimate_version_seq', 'estimate_version_created_at', 'estimate_version_superseded_at'] }
}

export default function KpRegistryStand() {
  return <div style={{ padding: '1rem' }}><RatesRegistryPage /></div>
}
