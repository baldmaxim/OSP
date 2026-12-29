// Данные крупного тендера для стенда (выполняется до импорта страницы).
import { normName } from '../../../src/utils/supplyRateHelpers.js'
import { normUnit } from '../../../src/utils/supplySimilarity.js'
import {
  DEFAULT_KIND, codeKey, counterKey, fullNumberKey, nextContractNumber, numberKey, parseSchemeNumber,
} from '../../../src/utils/contractNumbering.js'
// Сервер сверки с SIGNAL (/api/signal/*): подменяет fetch только при ?signal=… (см. signal-fake.js).
import './signal-fake.js'
// Загрузка файла заявки в Signal (/api/signal/requests/:id/upload*): при ?signal=…&signalUpload=1 (см. signal-upload-fake.js).
import './signal-upload-fake.js'
// «.md» к PDF заявки ДП/ДС (/api/doc-check-md/*): подменяет fetch только при ?docCheckMd=… (см. doc-check-md-fake.js).
import './doc-check-md-fake.js'
// «ИИ-анализ» заявки ДП/ДС (/api/doc-check-ai/*): подменяет fetch только при ?docCheckAi=… (см. doc-check-ai-fake.js).
import './doc-check-ai-fake.js'
const params = new URLSearchParams(window.location.search)
// «Заявки на ДС» открываются доской; без ?dcBoard=1 в пустом хранилище — «Реестр», как проверяют прежние тесты реестра.
if (params.get('dcBoard') !== '1') {
  try {
    if (!localStorage.getItem('dcRequests:view')) localStorage.setItem('dcRequests:view', '"list"')
  } catch { /* приватный режим */ }
}
const ITEMS = Number(params.get('items') || 5000)
const CPS = Number(params.get('cps') || 10)
const DOCS = ['Корпус 1', 'Корпус 2', 'Паркинг']
const CP_CONTACTS = params.get('cpContacts') === '1'
const PHONE_EXT = params.get('phoneExt') === '1'
// ?cpCard=1 — карточка контрагента «Общая информация»: колонки НДС есть (миграция 20261026), у «Подрядчика 01»
// примечание, ставка 22 %, связь с «Подрядчиком 02», договор с двумя ДС, договор, где он вторая сторона, и чужой договор;
// у «Подрядчика 04» записан «Без НДС», у «Подрядчика 05» — 20 % (из выбора убраны 23.10.2026, но видны как есть).
const CP_CARD = params.get('cpCard') === '1'
// ?cpInactive=1 — «Подрядчик 02» со статусом «Неактивна» (inactive, миграция 20270317; «Малые суммы» убраны 10.12.2026).
const CP_INACTIVE = params.get('cpInactive') === '1'
// ?cpDivisions=1 — справочник видов работ с подразделениями (миграция 20261115): у «Подрядчика 04» — «Монолитные работы»,
// у «Подрядчика 05» — «Клининг» (без подразделения); =legacy — справочник без колонки division.
const CP_DIVISIONS = params.get('cpDivisions')
const WORK_TYPES = [
  ['Фасадные работы', 'nvf_spk'], ['Кровельные работы', 'general'], ['Устройство вентилируемых фасадов', 'nvf_spk'],
  ['Остекление', 'nvf_spk'], ['Благоустройство территории', 'general'], ['Монолитные работы', 'monolith'],
  ['Клининг', null], ['Электрические работы', 'electrical'],
].map(([name, division], i) => ({
  id: `wt-${i + 1}`, name, description: null, created_at: '2026-06-01', updated_at: '2026-06-01',
  ...(CP_DIVISIONS === 'legacy' ? {} : { division }),
}))
// ?cpSearch=1 — первые контрагенты названы как в базе (пробелы, кавычки, дефис, латиница): поиск реестра контрагентов.
const CP_SEARCH = params.get('cpSearch') === '1'
const SEARCH_NAMES = ['ООО Пром Атом Строй (ПАС)', 'ПромАтомСтрой', 'ООО "Вестаир Групп" (ФАКТСТРОЙ)', 'ООО "SOFFITTI"', 'ООО "Альпинист-эксперт"', 'ООО «Формула Высоты»']

const counterparties = Array.from({ length: CPS }, (_, i) => ({ id: `cp-${i + 1}`, name: (CP_SEARCH && SEARCH_NAMES[i]) || `Подрядчик ${String(i + 1).padStart(2, '0')}` }))
const items = []
const perDoc = Math.ceil(ITEMS / DOCS.length)
for (const [d, doc] of DOCS.entries()) {
  let row = 1
  for (let n = 0; n < perDoc && items.length < ITEMS; n++) {
    if (n % 50 === 0) {
      items.push({ id: `sec-${d}-${n}`, tender_id: 'tender-1', estimate_name: doc, row_number: row++, code: null, cost_name: `Раздел ${n / 50 + 1}`, unit: null, work_volume: null, material_consumption: null, is_section: true, outline_level: 0 })
      continue
    }
    const isWork = n % 3 === 1
    items.push({
      id: `it-${d}-${n}`, tender_id: 'tender-1', estimate_name: doc, row_number: row++,
      code: isWork ? 'Р' : 'мат.', cost_name: `${isWork ? 'Работа' : 'Материал'} ${d}-${n}`, unit: isWork ? 'м2' : 'шт',
      work_volume: isWork ? 10 + (n % 7) : null, material_consumption: isWork ? null : 5 + (n % 11),
      is_section: false, outline_level: 1,
    })
  }
}

const proposals = []
for (const it of items) {
  if (it.is_section) continue
  counterparties.forEach((cp, c) => {
    // У первого подрядчика часть материалов не расценена — для «учтено».
    if (c === 0 && it.code === 'мат.' && Number(it.id.split('-')[2]) % 13 === 2) return
    const up = 100 + ((c * 17 + it.row_number) % 50)
    const vol = Number(it.work_volume || it.material_consumption)
    const isWork = it.code === 'Р'
    proposals.push({
      id: `p-${it.id}-${cp.id}`, tender_id: 'tender-1', counterparty_id: cp.id, estimate_item_id: it.id,
      unit_price_materials: isWork ? 0 : up, unit_price_works: isWork ? up : 0,
      total_materials: isWork ? 0 : up * vol, total_works: isWork ? up * vol : 0, total_cost: up * vol,
      proposal_date: '2026-09-01', covered_elsewhere: false, coverage_note: null,
      participant_note: 'длинное примечание участника, которое сравнению не нужно', created_at: '2026-09-01T10:00:00Z',
    })
  })
}

const TENDERS = Number(params.get('tenders') || 40)
// tendersDept=other — тендеры реестра в направлении «Прочее» (route=/tenders/other); mixed — направления по кругу:
// ОС, ГО, совместные, прочее (tender-1 — ОС, tender-2 — ГО, tender-3 — совместные, tender-4 — прочее).
const TENDERS_DEPT = params.get('tendersDept') || 'construction'
const MIXED_DEPTS = ['construction', 'warranty', 'joint', 'other']
const deptOfRow = (i) => (TENDERS_DEPT === 'mixed' ? MIXED_DEPTS[i % MIXED_DEPTS.length] : TENDERS_DEPT)
const STATUSES = ['Заявка на тендер', 'Подготовка ВОР', 'Идет тендерная процедура', 'Подведение итогов', 'Завершен']
const objects = [
  { id: 'obj-1', name: 'ЖК «Северный квартал»', status: 'main_construction', address: 'г. Алматы, ул. Сейфуллина, 512' },
  { id: 'obj-2', name: 'Бизнес-центр «Нурлы»', status: 'main_construction', address: 'г. Астана, пр. Мангилик Ел, 55' },
]
const contacts = [
  { id: 'ct-1', full_name: 'Архипов Антон Михайлович', position: 'Инженер ОСП', departments: { name: 'ОСП' } },
  { id: 'ct-2', full_name: 'Крюкова Юлия Денисовна', position: 'Инженер ОСП', departments: { name: 'ОСП' } },
]
// numTop=N — номер первого тендера реестра (проверка четырёхзначных номеров).
const NUM_TOP = Number(params.get('numTop') || 200)
const registry = Array.from({ length: TENDERS }, (_, i) => {
  const obj = objects[i % objects.length]
  const contact = contacts[i % contacts.length]
  return {
    id: i === 0 ? 'tender-1' : `tender-${i + 1}`,
    tender_type: 'main',
    department: deptOfRow(i),
    public_tender_number: NUM_TOP - i,
    status: STATUSES[i % STATUSES.length],
    work_description: i % 3 === 0 ? 'Устройство вентилируемого фасада с облицовкой керамогранитом, секции 1–4' : 'Отделочные работы МОП',
    // У «Прочего» объекта в реестре может не быть — имя вписано вручную (каждый третий).
    ...(deptOfRow(i) === 'other' && i % 3 === 2
      ? { object_id: null, objects: null, custom_object_name: 'Офис компании, ремонт кабинетов' }
      : { object_id: obj.id, objects: obj }),
    responsible_contact_id: contact.id,
    responsible_contact: contact,
    start_date: `2026-0${(i % 8) + 1}-10`,
    tender_start_date: '2026-09-01',
    tender_end_date: i % 4 === 0 ? '2026-09-05' : '2026-10-20',
    folder_path: i % 2 === 0 ? `\\\\su10-fs\\Тендеры\\${obj.name}\\Тендер ${200 - i}` : null,
    tg_published: i % 2 === 1,
    vor_status: 'in_progress',
    // Подразделение ВОР (общее с «ВОРами и РД»): у части тендеров указано, у первого — нет.
    vor_division: [null, 'monolith', 'general', null, 'electrical'][i % 5],
    cost_plan_status: 'completed',
    notes: 'Примечание к тендеру',
    tender_winners: [],
    materials_tender: [],
    deleted_at: null,
  }
})

// phaseLinks=1 — у тендеров реестра заполнены ссылки этапов: ВОР, тендерный пакет, план затрат, КП на материалы, сводная КП.
if (params.get('phaseLinks') === '1') {
  for (const t of registry) {
    Object.assign(t, {
      vor_link: `https://docs.example.ru/vor/${t.id}`,
      tender_package_link: `https://docs.example.ru/package/${t.id}`,
      cost_plan_link: `https://docs.example.ru/plans/${t.id}`,
      summary_proposal_link: `https://docs.example.ru/summary/${t.id}`,
      materials_tender: [{ id: `mt-${t.id}`, status: 'В работе', materials_proposal_link: `https://docs.example.ru/materials/${t.id}` }],
    })
  }
}

// matTenders=1 — у каждого основного тендера реестра свой тендер на материалы (реестр «Тендеры на материалы»).
const MATERIALS = params.get('matTenders') === '1'
  ? registry.map((t, i) => ({
    ...t, id: `mat-${i + 1}`, tender_type: 'materials', parent_tender_id: t.id, public_tender_number: 1000 + i,
    status: ['Не начат', 'В работе', 'Завершён', 'Не требуется'][i % 4], materials_priority: i % 5 === 0 ? 'high' : null,
    materials_resp_name: i % 2 ? 'Снабженцев С. С.' : null, materials_proposal_deadline: '2026-10-30', materials_tender: [],
  }))
  : []

// cpContacts=1 — у участников тендера tender-1 контакты (колонка «Контакты» раскрытой строки и карточки):
// у первого — два контакта (телефоны через «;», длинная почта), у второго — один без почты, у остальных — нет.
const participantContacts = (i) => [
  [
    { id: 'pcc-1', full_name: 'Шахмиров Джабраил Алиевич', position: 'Директор', phone: '+7(963)795-01-85; +7 727 300-00-00', email: 'shahmirov.dzhabrail@yahoo.com' },
    { id: 'pcc-2', full_name: 'Петров Пётр', position: 'Сметчик', phone: null, email: 'smeta@example.invalid' },
  ],
  [{ id: 'pcc-3', full_name: 'Сапаров Ержан Болатович', position: null, phone: '+7 701 555-12-34', email: null }],
][i] || []

window.__fakeDb = {
  tenders: [...registry, ...MATERIALS],
  objects,
  contacts,
  app_settings: [],
  tender_rd_codes: registry.flatMap((t, i) => [
    { id: `rd-${i}-1`, tender_id: t.id, code: `2026-${t.public_tender_number}-АР`, title: 'Архитектурные решения', sort_order: 10 },
    { id: `rd-${i}-2`, tender_id: t.id, code: `2026-${t.public_tender_number}-КЖ`, title: 'Конструкции железобетонные', sort_order: 20 },
  ]),
  tender_counterparties: [...registry.slice(1, 9).map((t, i) => ({ id: `tch-${i}`, tender_id: t.id, counterparty_id: 'cp-1', status: i % 3 === 0 ? 'declined' : 'proposal_provided', sort_order: 0, tenders: { id: t.id, public_tender_number: t.public_tender_number, parent_tender_id: null, work_description: t.work_description, tender_start_date: t.tender_start_date, tender_end_date: t.tender_end_date, objects: t.objects ? { name: t.objects.name } : null } })), ...counterparties.map((cp, i) => ({ id: `tc-${i + 1}`, tender_id: 'tender-1', counterparty_id: cp.id, status: 'proposal_provided', sort_order: i, invited_at: '2026-08-01', counterparties: { ...cp, counterparty_contacts: CP_CONTACTS ? participantContacts(i) : [] } }))],
  // ?cpContacts=1 — у контрагентов есть контакты с телефонами, третий — в чёрном списке (реестр контрагентов на телефоне);
  // &phoneExt=1 — у первого номера добавочный («… доб. 123»).
  counterparties: counterparties.map((cp, i) => ({
    ...cp,
    status: CP_CONTACTS && i === 2 ? 'blacklist' : CP_INACTIVE && i === 1 ? 'inactive' : 'active',
    inn: '123456789012',
    work_type: CP_CONTACTS && i % 4 === 1 ? 'Фасадные работы, Кровельные работы, Устройство вентилируемых фасадов, Остекление, Благоустройство территории'
      : CP_DIVISIONS && i === 3 ? 'Монолитные работы' : CP_DIVISIONS && i === 4 ? 'Клининг' : 'Фасадные работы',
    counterparty_contacts: CP_CONTACTS && i % 2 === 0
      ? [{ id: `cpc-${i}`, counterparty_id: cp.id, full_name: 'Сапаров Ержан Болатович', phone: `+7 701 555-12-34${PHONE_EXT ? ' доб. 123' : ''}; +7 727 300-00-00`, email: 'sales@example.invalid' }]
      : [],
    ...(CP_CARD ? {
      vat_rate: i === 0 ? 22 : i === 4 ? 20 : null,
      vat_exempt: i === 3,
      notes: i === 0 ? 'Работает только по предоплате' : null,
    } : {}),
  })),
  ...(CP_DIVISIONS ? { work_types: WORK_TYPES } : {}),
  counterparty_relations: CP_CARD ? [{ id: 'rel-1', counterparty_id: 'cp-1', related_counterparty_id: 'cp-2' }] : [],
  counterparty_audit_log: [],
  contracts: CP_CARD ? [
    { id: 'k-1', display_id: 101, record_type: 'dp', parent_contract_id: null, root_contract_id: null, counterparty_id: 'cp-1',
      status: 'in_work', deleted_at: null, contract_number: 'П-15/26', contract_date: '2026-03-02', contract_amount: 1000000,
      psdc_total: null, currency: 'RUB', work_name: 'Устройство фасада', changed_fields: [], objects: { name: 'ЖК Северный' } },
    { id: 'k-1-ds1', display_id: 102, record_type: 'ds_extra', parent_contract_id: 'k-1', root_contract_id: 'k-1', counterparty_id: 'cp-1',
      status: 'completed', deleted_at: null, contract_number: 'ДС-1', contract_date: '2026-05-10', contract_amount: 250000,
      psdc_total: null, currency: 'RUB', work_name: 'Доп. отделка', changed_fields: [], objects: { name: 'ЖК Северный' } },
    { id: 'k-1-ds2', display_id: 103, record_type: 'ds_vor', parent_contract_id: 'k-1', root_contract_id: 'k-1', counterparty_id: 'cp-1',
      status: 'new_request', deleted_at: null, contract_number: 'ДС-2', contract_date: null, contract_amount: null,
      psdc_total: null, currency: 'RUB', work_name: null, changed_fields: [], objects: { name: 'ЖК Северный' } },
    { id: 'k-2', display_id: 104, record_type: 'dp', parent_contract_id: null, root_contract_id: null, counterparty_id: 'cp-3',
      status: 'completed', deleted_at: null, contract_number: 'Т-7', contract_date: '2025-11-20', contract_amount: 500000,
      psdc_total: null, currency: 'RUB', work_name: 'Трёхсторонний договор', changed_fields: [], objects: { name: 'БЦ Восток' } },
    { id: 'k-3', display_id: 105, record_type: 'dp', parent_contract_id: null, root_contract_id: null, counterparty_id: 'cp-4',
      status: 'in_work', deleted_at: null, contract_number: 'ЧУЖОЙ-1', contract_date: '2026-01-01', contract_amount: 1,
      psdc_total: null, currency: 'RUB', work_name: 'Не его договор', changed_fields: [], objects: { name: 'Другой объект' } },
  ] : [],
  contract_counterparties: CP_CARD ? [
    { id: 'kc-1', contract_id: 'k-2', counterparty_id: 'cp-3', sort_order: 0, contracts: { id: 'k-2', root_contract_id: null, deleted_at: null } },
    { id: 'kc-2', contract_id: 'k-2', counterparty_id: 'cp-1', sort_order: 1, contracts: { id: 'k-2', root_contract_id: null, deleted_at: null } },
  ] : [],
  tender_estimate_items: items,
  tender_counterparty_proposals: proposals,
  tender_vor_supply_rates: [],
  tender_proposal_files: [],
  tender_audit_log: [],
  s3_documents: [],
}

// ── Расценка снабжением на сайте (страница /tenders/materials/mat-p/pricing) ──────────────────────────
// Основной тендер — направление «гарантия», чтобы не попасть в реестр стенда основного строительства.
//   matStatus — статус тендера на материалы («Завершён» — только чтение); missing=1 — таблиц расценки нет.
const PRICING_POSITIONS = [
  { name: 'Труба медная Ø12,7', unit: 'м', volume: 1500, order: 1 },
  { name: 'Кран шаровой Ду15', unit: 'шт', volume: 48, order: 2 },
  { name: 'Изоляция K-Flex 13×15', unit: 'м', volume: 1100, order: 3 },
  { name: 'Хомут монтажный', unit: 'шт', volume: null, order: 4 },
].map((p) => ({ ...p, k: normName(p.name) }))
window.__fakeDb.tenders.push(
  { id: 'tender-p', tender_type: 'main', department: 'warranty', public_tender_number: 291, status: 'Идет тендерная процедура',
    work_description: 'Монтаж систем ОВ и ВК', object_id: 'obj-1', objects: objects[0], deleted_at: null, parent_tender_id: null },
  { id: 'mat-p', tender_type: 'materials', department: 'warranty', public_tender_number: 292, status: params.get('matStatus') || 'В работе',
    work_description: 'Монтаж систем ОВ и ВК', object_id: 'obj-1', objects: objects[0], deleted_at: null, parent_tender_id: 'tender-p',
    materials_proposal_deadline: '2026-10-30', materials_resp_name: 'Снабженцев С. С.' },
)
window.__fakeDb.s3_documents.push(
  { id: 'doc-vor-p', owner_type: 'tender', owner_id: 'tender-p', doc_category: 'vor_statement',
    file_name: 'ВОР_ОВ.xlsx', s3_key: 'tenders/tender-p/x-ВОР_ОВ.xlsx', created_at: '2026-10-12T09:00:00Z', uploaded_by_name: 'Иванов И. И.' },
  { id: 'doc-vor-p2', owner_type: 'tender', owner_id: 'tender-p', doc_category: 'vor_statement',
    file_name: 'ВОР_ВК.xlsx', s3_key: 'tenders/tender-p/x-ВОР_ВК.xlsx', created_at: '2026-10-12T09:10:00Z', uploaded_by_name: 'Иванов И. И.' },
)
// otherUnit=1 — та же позиция в другом тендере (№ 845) с другой ед. изм.: база такие цены не подставляет.
if (params.get('otherUnit') === '1') {
  window.__fakeDb.tenders.push({ id: 'tender-845', tender_type: 'main', department: 'warranty', public_tender_number: 845, status: 'Идет тендерная процедура',
    work_description: 'Другой объект', object_id: 'obj-1', objects: objects[0], deleted_at: null, parent_tender_id: null })
  window.__fakeDb.tender_vor_supply_rates.push({ id: 'rate-845-1', tender_id: 'tender-845', estimate_name: 'ВОР 845', material_name: 'Хомут монтажный',
    material_key: normName('Хомут монтажный'), unit: 'тыс. шт', supply_price: 10000, supply_price_exact: null, price_date: new Date().toISOString().slice(0, 10), source_rate_id: null })
}
// supplyUnread=1 — файлы документов поставщика, прикреплённые колонкой «Документ» без чтения (до 02.11.2026): счёт,
// файл, который не читается, и фото; содержимое — window.__fakeFiles из теста.
if (params.get('supplyUnread') === '1') {
  const old = { owner_type: 'tender', owner_id: 'tender-p', doc_category: 'supply_doc', created_at: '2026-10-30T09:00:00Z', uploaded_by_name: 'Снабженцев С. С.', size_bytes: 9000, notes: null }
  window.__fakeDb.s3_documents.push(
    { ...old, id: 'doc-unread', file_name: 'Счёт старый.xlsx', s3_key: 'tenders/tender-p/unread.xlsx' },
    { ...old, id: 'doc-unread-bad', file_name: 'Испорченный.xlsx', s3_key: 'tenders/tender-p/unread-bad.xlsx' },
    { ...old, id: 'doc-photo', file_name: 'Чек.docx', s3_key: 'tenders/tender-p/photo.docx' },
  )
}
// supplyRejected=1 — скан и счёт 1С, которые прежняя версия чтения отвергла («failed» при файле): новая читает их заново сама;
// содержимое — window.__fakeFiles из теста.
if (params.get('supplyRejected') === '1') {
  const old = { owner_type: 'tender', owner_id: 'tender-p', doc_category: 'supply_doc', created_at: '2026-11-02T09:00:00Z', uploaded_by_name: 'Снабженцев С. С.', size_bytes: 9000 }
  const failed = (reason) => JSON.stringify({ kind: 'supply_offer', v: 1, at: '2026-11-05T11:18:41.325Z', failed: reason, lines: [] })
  window.__fakeDb.s3_documents.push(
    { ...old, id: 'doc-scan', file_name: 'Скан счёта.pdf', s3_key: 'tenders/tender-p/scan.pdf', notes: failed('scan') },
    { ...old, id: 'doc-1c', file_name: 'Заказ покупателя.XLS', s3_key: 'tenders/tender-p/1c.xls', notes: failed('no_table') },
    { ...old, id: 'doc-pass', file_name: 'Под паролем.pdf', s3_key: 'tenders/tender-p/pass.pdf', notes: failed('encrypted') },
  )
}
// brokenFile=1 — третий файл ВОР, который не скачивается (хранилища в стенде нет): автозагрузка покажет причину.
if (params.get('brokenFile') === '1') {
  window.__fakeDb.s3_documents.push({ id: 'doc-vor-bad', owner_type: 'tender', owner_id: 'tender-p', doc_category: 'vor_statement',
    file_name: 'ВОР_ЭОМ.xlsx', s3_key: 'tenders/tender-p/x-ВОР_ЭОМ.xlsx', created_at: '2026-10-13T09:00:00Z', uploaded_by_name: 'Иванов И. И.' })
}
// Второй ВОР: та же труба (подстановка цены) и тот же кран, но в другой единице (не подставляется).
const PRICING_POSITIONS_VK = [
  { name: 'труба медная ∅12.7', unit: 'м', volume: 200, order: 1 },
  { name: 'Кран шаровой Ду15', unit: 'компл', volume: 5, order: 2 },
].map((p) => ({ ...p, k: normName(p.name) }))
// samePos=1 — в двух ВОР одна и та же позиция записана по-разному (артикул совпал) и позиции, похожие текстом, но разные (длина).
if (params.get('samePos') === '1') {
  const add = (list, name, unit, volume) => list.push({ name, unit, volume, order: list.length + 1, k: normName(name) })
  add(PRICING_POSITIONS, 'Кран шаровой полнопроходной DN15 R850X023', 'шт', 10)
  add(PRICING_POSITIONS_VK, 'Шаровой кран полнопроходной, резьба ВН/ВН, DN15 R850X023 Giacomini', 'шт', 6)
  add(PRICING_POSITIONS, 'Патч-корд UTP, кат. 5е, RJ45/RJ45, 0,3м', 'шт', 4)
  add(PRICING_POSITIONS_VK, 'Патч-корд UTP, кат. 5е, RJ45/RJ45, 5м', 'шт', 4)
}
window.__fakeDb.tender_supply_sources = [{
  id: 'src-p', tender_id: 'tender-p', estimate_name: 'ОВ', source: 'vor_file', s3_document_id: 'doc-vor-p', file_name: 'ВОР_ОВ.xlsx',
  sheet_name: 'Материалы', column_map: null, source_version: 'file:doc-vor-p:2026-10-12T09:00:00Z', positions: PRICING_POSITIONS,
  positions_count: PRICING_POSITIONS.length, row_version: 1, parsed_by: 'user-2', parsed_at: '2026-10-12T09:05:00Z',
}, {
  id: 'src-p2', tender_id: 'tender-p', estimate_name: 'ВК', source: 'vor_file', s3_document_id: 'doc-vor-p2', file_name: 'ВОР_ВК.xlsx',
  sheet_name: 'Материалы', column_map: null, source_version: 'file:doc-vor-p2:2026-10-12T09:10:00Z', positions: PRICING_POSITIONS_VK,
  positions_count: PRICING_POSITIONS_VK.length, row_version: 1, parsed_by: 'user-2', parsed_at: '2026-10-12T09:15:00Z',
}]

// bigPricing=N — у tender-p вместо двух маленьких ВОР N позиций (по 300 на ВОР), треть расценена: замер
// загрузки и отклика таблицы на объёме больших тендеров прода (до 2,3 тыс. позиций).
const BIG_PRICING = Number(params.get('bigPricing') || 0)
if (BIG_PRICING > 0) {
  const units = ['м', 'шт', 'м²', 'кг', 'т', 'компл']
  window.__fakeDb.tender_supply_sources = []
  for (let v = 0; v * 300 < BIG_PRICING; v++) {
    const name = `Корпус ${v + 1}`
    const positions = Array.from({ length: Math.min(300, BIG_PRICING - v * 300) }, (_, i) => {
      const n = `Материал ${v + 1}.${i + 1} — труба стальная электросварная Ø${57 + (i % 40)}×3,5 ГОСТ 10704-91`
      return { name: n, unit: units[i % units.length], volume: 10 + (i % 97) * 3.5, order: i + 1, k: normName(n) }
    })
    window.__fakeDb.tender_supply_sources.push({
      id: `src-big-${v}`, tender_id: 'tender-p', estimate_name: name, source: 'vor_tab', s3_document_id: null, file_name: null,
      sheet_name: null, column_map: null, source_version: `vor2:${positions.length}:2026-10-01T10:00:00Z`, positions,
      positions_count: positions.length, row_version: 1, parsed_by: 'user-2', parsed_at: '2026-10-12T09:05:00Z',
    })
    positions.forEach((p, i) => {
      window.__fakeDb.tender_estimate_items.push({
        id: `big-vor-${v}-${i}`, tender_id: 'tender-p', estimate_name: name,
        row_number: i + 1, code: 'мат.', cost_name: p.name, unit: p.unit,
        material_consumption: p.volume, is_section: false, created_at: '2026-10-01T10:00:00Z',
      })
      if (i % 3) return
      window.__fakeDb.tender_vor_supply_rates.push({
        id: `rate-big-${v}-${i}`, tender_id: 'tender-p', estimate_name: name, material_name: p.name, unit: p.unit,
        supply_price: 100 + i, supply_price_exact: null, supply_total: Math.round((100 + i) * p.volume * 100) / 100, price_input: 'unit',
        input_value: 100 + i, volume_at_input: p.volume, row_version: 1, updated_by: 'user-2', updated_at: '2026-10-12T10:00:00Z',
        created_at: '2026-10-12T10:00:00Z', material_key: p.k,
      })
    })
  }
  window.__fakeDb.s3_documents = window.__fakeDb.s3_documents.filter((d) => d.owner_id !== 'tender-p')
  // bigOffers=N — к большому тендеру N прочитанных счетов (у каждого — строки на свои 120 позиций, через одну с другим
  // написанием): замер окна «Счета и КП» («Убрать неотмеченные», «Применить цены») на объёме прода (24 документа).
  const BIG_OFFERS = Number(params.get('bigOffers') || 0)
  const sources = window.__fakeDb.tender_supply_sources
  for (let d = 0; d < BIG_OFFERS; d++) {
    const lines = []
    for (let j = 0; j < 120; j++) {
      const src = sources[(d + j) % sources.length]
      const p = src.positions[(d * 37 + j * 7) % src.positions.length]
      lines.push({ n: j % 2 ? `${p.name} (поставщик ${d + 1})` : p.name, p: 200 + d + j, u: p.unit, q: p.volume })
    }
    window.__fakeDb.s3_documents.push({
      id: `doc-big-${d}`, owner_type: 'tender', owner_id: 'tender-p', doc_category: 'supply_doc', file_name: `Счёт ${d + 1}.xlsx`,
      s3_key: `tenders/tender-p/big-${d}.xlsx`, created_at: `2026-11-${String(1 + (d % 20)).padStart(2, '0')}T09:00:00Z`,
      uploaded_by_name: 'Снабженцев С. С.', size_bytes: 9000 + d,
      notes: JSON.stringify({ kind: 'supply_offer', v: 1, rv: 3, at: '2026-11-20T09:00:00Z', source: null, vat: null, delivery: 1, lines }),
    })
  }
  // bigUnplaced=N — ещё счёт из N строк, которым позиция сама не находится (окно «Строки счетов без позиции ВОР»): через одну
  // отдалённо похожие (тот же размер и ГОСТ, другое изделие) и совсем другие (кабель) — подсказки по словам наименования.
  const BIG_UNPLACED = Number(params.get('bigUnplaced') || 0)
  if (BIG_UNPLACED > 0) {
    const lines = Array.from({ length: BIG_UNPLACED }, (_, j) => ({
      n: j % 2 ? `Кабель КПСнг(А)-FRHF ${1 + (j % 4)}x2x${(0.5 + (j % 5) * 0.25).toFixed(2).replace('.', ',')} поз. ${j + 1}`
        : `Отвод стальной крутоизогнутый Ø${57 + (j % 40)}×3,5 ГОСТ 17375 исп. ${j + 1}`,
      p: 300 + j, u: j % 2 ? 'м' : 'шт', q: 10,
    }))
    window.__fakeDb.s3_documents.push({
      id: 'doc-big-unplaced', owner_type: 'tender', owner_id: 'tender-p', doc_category: 'supply_doc', file_name: 'Нерасценённые.xlsx',
      s3_key: 'tenders/tender-p/big-unplaced.xlsx', created_at: '2026-11-25T09:00:00Z', uploaded_by_name: 'Снабженцев С. С.', size_bytes: 7000,
      notes: JSON.stringify({ kind: 'supply_offer', v: 1, rv: 3, at: '2026-11-25T09:00:00Z', source: null, vat: null, delivery: 1, lines }),
    })
  }
}

// Тендер без файлов ВОР: позиции берутся из вкладки «ВОР» карточки (tender_estimate_items).
//   qMatStatus — статус его тендера на материалы; qPriced=1 — цены снабжения поставлены до расценки на сайте (по
//   вкладке «ВОР», только supply_price), списка позиций в базе нет — как у тендера № 38 на проде.
window.__fakeDb.tenders.push(
  { id: 'tender-q', tender_type: 'main', department: 'warranty', public_tender_number: 301, status: 'Идет тендерная процедура',
    work_description: 'Электромонтажные работы', object_id: 'obj-2', objects: objects[1], deleted_at: null, parent_tender_id: null },
  { id: 'mat-q', tender_type: 'materials', department: 'warranty', public_tender_number: 302, status: params.get('qMatStatus') || 'В работе',
    work_description: 'Электромонтажные работы', object_id: 'obj-2', objects: objects[1], deleted_at: null, parent_tender_id: 'tender-q' },
)
window.__fakeDb.tender_estimate_items.push(
  { id: 'q-1', tender_id: 'tender-q', estimate_name: 'Корпус 7', row_number: 1, code: 'Р', cost_name: 'Прокладка кабеля', unit: 'м', work_volume: 4000, material_consumption: null, is_section: false, outline_level: 0, created_at: '2026-10-01T10:00:00Z' },
  { id: 'q-2', tender_id: 'tender-q', estimate_name: 'Корпус 7', row_number: 2, code: 'мат.', cost_name: 'Кабель ВВГнг 3×2,5', unit: 'м', work_volume: null, material_consumption: 4000, is_section: false, outline_level: 1, created_at: '2026-10-01T10:00:00Z' },
  { id: 'q-3', tender_id: 'tender-q', estimate_name: 'Корпус 7', row_number: 3, code: 'мат.', cost_name: 'Щит ЩРН-12', unit: 'шт', work_volume: null, material_consumption: 3, is_section: false, outline_level: 1, created_at: '2026-10-01T10:00:00Z' },
)
if (params.get('qPriced') === '1') {
  window.__fakeDb.tender_vor_supply_rates.push({
    id: 'rate-q-1', tender_id: 'tender-q', estimate_name: 'Корпус 7', material_name: 'Кабель ВВГнг 3×2,5', unit: 'м',
    supply_price: 120, supply_price_exact: null, supply_total: null, price_input: null, input_value: null, volume_at_input: null,
    row_version: 1, updated_by: null, updated_at: '2026-06-10T10:00:00Z', created_at: '2026-06-10T10:00:00Z',
    material_key: normName('Кабель ВВГнг 3×2,5'), price_date: '2026-06-10',
  })
}
window.__fakeDb.tender_vor_supply_rates.push({
  id: 'rate-p-3', tender_id: 'tender-p', estimate_name: 'ОВ', material_name: 'Изоляция K-Flex 13×15', unit: 'м',
  supply_price: 96, supply_price_exact: null, supply_total: 105600, price_input: 'unit', input_value: 96, volume_at_input: 1100,
  row_version: 1, updated_by: 'user-2', updated_at: '2026-10-12T10:00:00Z', created_at: '2026-10-12T10:00:00Z',
  material_key: normName('Изоляция K-Flex 13×15'),
})
// pipeRates=differ — у трубы в ОВ и ВК разные цены; =partial — цена только в ОВ.
if (params.get('pipeRates')) {
  const pipe = (id, estimate, name, price, volume, at) => window.__fakeDb.tender_vor_supply_rates.push({
    id, tender_id: 'tender-p', estimate_name: estimate, material_name: name, unit: 'м', supply_price: price, supply_price_exact: null,
    supply_total: price * volume, price_input: 'unit', input_value: price, volume_at_input: volume, row_version: 1, updated_by: 'user-2',
    updated_at: at, created_at: at, material_key: normName(name),
  })
  pipe('rate-pipe-ov', 'ОВ', 'Труба медная Ø12,7', 400, 1500, '2026-10-20T10:00:00Z')
  if (params.get('pipeRates') === 'differ') pipe('rate-pipe-vk', 'ВК', 'труба медная ∅12.7', 450, 200, '2026-10-10T10:00:00Z')
}
window.__fakeDb.tender_supply_rate_log = []
// Уникальные ключи, как в базе: цена — одна на (тендер, ВОР, наименование), список позиций — один на ВОР.
window.__fakeUnique = {
  tender_vor_supply_rates: ['tender_id', 'estimate_name', 'material_name'],
  tender_supply_sources: ['tender_id', 'estimate_name'],
}
// Журнал расценок — триггер «после записи» tender_supply_rate_log_write: номер растёт с каждой правкой.
let rateLogSeq = 0
window.__fakeAfter = {
  tender_vor_supply_rates(op, row, old) {
    const r = row || old
    window.__fakeDb.tender_supply_rate_log.push({
      id: ++rateLogSeq, tender_id: r.tender_id, rate_id: r.id, op, estimate_name: r.estimate_name, material_name: r.material_name,
      unit: r.unit, old_price: old?.supply_price ?? null, new_price: row?.supply_price ?? null, changed_by: row?.updated_by || 'user-1',
      changed_by_name: 'Стендов С. С.', changed_at: new Date().toISOString(),
    })
  },
}
// noSheetFile=1 — у тендера без файлов ВОР появляется файл без листа «Материалы» (содержимое кладёт тест в
// window.__fakeFiles): причина запоминается, и при следующем открытии файл не скачивается снова.
if (params.get('noSheetFile') === '1') {
  window.__fakeDb.s3_documents.push({ id: 'doc-vor-q', owner_type: 'tender', owner_id: 'tender-q', doc_category: 'vor_statement',
    file_name: 'ВОР_Корпус7.xlsx', s3_key: 'tenders/tender-q/x-ВОР_Корпус7.xlsx', created_at: '2026-10-14T09:00:00Z', uploaded_by_name: 'Иванов И. И.' })
}
window.__fakeDb.employee_directory = [{ user_id: 'user-2', display_name: 'Петров П. П.', full_name: 'Петров Пётр Петрович', email: 'p@example.invalid', role: 'supply' }]
if (params.get('missing') === '1') {
  window.__fakeErrors = { tender_supply_sources: { code: '42P01', message: 'relation "public.tender_supply_sources" does not exist' } }
}

// Состояние разбора позиций службой osp-api (миграция 20261024).
//   importStates=1 — реестр: у tender-1 файл ВОР не разобрался, у tender-2 ВОР нет, tender-3 — ещё в очереди;
//   serverIssue=1 — у tender-p служба уже знает, что файл ВОР_ЭОМ (brokenFile=1) не читается: страница его не скачивает.
window.__fakeDb.tender_supply_import_state = [
  ...(params.get('importStates') === '1' ? [
    { tender_id: 'tender-1', status: 'issues', positions_count: 0, checked_at: '2026-10-19T10:00:00Z',
      issues: [{ doc_id: 'doc-x', file_name: 'ВОР_ЭОМ.xlsx', version: 'file:doc-x:1', parser: 2, kind: 'no_sheet' }] },
    { tender_id: 'tender-2', status: 'no_vor', positions_count: 0, checked_at: '2026-10-19T10:00:00Z', issues: [] },
    { tender_id: 'tender-3', status: 'pending', positions_count: 0, checked_at: '2026-10-19T10:00:00Z', issues: [] },
  ] : []),
  ...(params.get('serverIssue') === '1' ? [
    { tender_id: 'tender-p', status: 'ok', positions_count: 6, checked_at: '2026-10-19T10:00:00Z',
      issues: [{ doc_id: 'doc-vor-bad', file_name: 'ВОР_ЭОМ.xlsx', version: 'file:doc-vor-bad:2026-10-13T09:00:00Z', parser: 2, kind: 'broken', message: 'zip повреждён' }] },
  ] : []),
]

// Цены из других тендеров (миграция 20261023). reuse=1 — функции базы есть: у тендера № 445 «ЖК Север» свежие
// цены — тот же кран (подставится сам в ОВ; в ВК у крана другая ед. изм.), похожие трубы (меню) и старый хомут
// (старше 3 месяцев — ни сам, ни в меню). Без reuse функций нет, как до миграции: таблица работает как раньше.
const dayAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)
const OTHER_RATES = [
  { id: 'o-kran', estimate_name: 'ВК-2', material_name: 'Кран шаровой Ду15', unit: 'шт', unit_price: 512.5, price_date: dayAgo(5), url: 'https://disk.example.ru/d/chek-445' },
  { id: 'o-truba-1', estimate_name: 'ОВ-2', material_name: 'Труба медная Ø12,7 мм (бухта)', unit: 'м', unit_price: 980, price_date: dayAgo(2), url: null },
  { id: 'o-truba-2', estimate_name: 'ОВ-2', material_name: 'Труба медная Ø15,9', unit: 'м', unit_price: 1100, price_date: dayAgo(20), url: 'https://disk.example.ru/d/chek-17' },
  { id: 'o-homut', estimate_name: 'ОВ-2', material_name: 'Хомут монтажный', unit: 'шт', unit_price: 35, price_date: dayAgo(120), url: null },
].map((r) => ({ ...r, k: normName(r.material_name), tender_id: 'tender-o', tender_number: 445, object_name: 'ЖК Север' }))
const freshRate = (o) => o.price_date >= dayAgo(91)
const nameWords = (s) => String(s).toLowerCase().split(/[^a-zа-яё]+/).filter((w) => w.length >= 3)
const similarRates = (name, unit) => {
  const w = new Set(nameWords(name))
  return OTHER_RATES.filter((o) => o.unit === unit && freshRate(o) && nameWords(o.material_name).some((x) => w.has(x)))
    .sort((a, b) => b.price_date.localeCompare(a.price_date))
}
// originDocs=1 — исходные цены тендера № 445 есть в таблице (окно «Откуда цена»); =2 — и файл счёта с той же ценой в этом тендере.
if (params.get('originDocs')) {
  window.__fakeDb.tenders.push({ id: 'tender-o', tender_type: 'main', department: 'warranty', public_tender_number: 445, status: 'Завершен', work_description: 'Другой тендер',
    object_id: 'obj-1', objects: objects[0], deleted_at: null, parent_tender_id: null })
  for (const o of OTHER_RATES) {
    window.__fakeDb.tender_vor_supply_rates.push({ id: o.id, tender_id: 'tender-o', estimate_name: o.estimate_name, material_name: o.material_name, material_key: o.k, unit: o.unit,
      supply_price: o.unit_price, supply_price_exact: null, price_input: 'unit', price_date: o.price_date, source_rate_id: null, source_kind: null })
  }
  if (params.get('originDocs') === '2') {
    window.__fakeDb.s3_documents.push({ id: 'doc-origin', owner_type: 'tender', owner_id: 'tender-o', doc_category: 'supply_doc', file_name: 'Счёт на трубу.pdf', s3_key: 'tenders/tender-o/schet.pdf',
      created_at: '2026-10-01T09:00:00Z', uploaded_by_name: 'Снабженцев С. С.', size_bytes: 900,
      notes: JSON.stringify({ kind: 'supply_offer', v: 1, at: '2026-10-01T09:00:00Z', lines: [{ n: 'Труба медная Ø12,7 мм (бухта)', u: 'м', p: 980 }, { n: 'Изоляция', u: 'м', p: 99 }] }) })
  }
}
if (params.get('reuse') === '1') {
  // Колонки 20261023 у прежней цены: день расценки и кто поставил; сам пользователь стенда — в справочнике ФИО.
  Object.assign(window.__fakeDb.tender_vor_supply_rates.find((r) => r.id === 'rate-p-3'), { price_date: dayAgo(3), price_by: 'user-2' })
  window.__fakeDb.employee_directory.push({ user_id: 'user-1', display_name: 'Стендов С. С.', full_name: 'Стендов Стенд Стендович', email: 't@example.invalid', role: 'admin' })
  window.__fakeRpc = {
    supply_autofill({ p_tender }) {
      const fdb = window.__fakeDb
      let n = 0
      for (const src of fdb.tender_supply_sources.filter((x) => x.tender_id === p_tender)) {
        for (const p of src.positions) {
          if (p.units || !p.unit) continue
          if (fdb.tender_vor_supply_rates.some((r) => r.tender_id === p_tender && r.estimate_name === src.estimate_name && r.material_key === p.k)) continue
          if (fdb.tender_supply_rate_log.some((l) => l.tender_id === p_tender && l.estimate_name === src.estimate_name && normName(l.material_name) === p.k)) continue
          const o = OTHER_RATES.filter((x) => x.k === p.k && x.unit === p.unit && freshRate(x)).sort((a, b) => b.price_date.localeCompare(a.price_date))[0]
          if (!o) continue
          const now = new Date().toISOString()
          const row = { id: crypto.randomUUID(), tender_id: p_tender, estimate_name: src.estimate_name, material_name: p.name, unit: p.unit,
            price_input: 'unit', input_value: o.unit_price, volume_at_input: p.volume, source_rate_id: o.id, source_kind: 'auto', created_at: now, updated_at: now }
          window.__fakeTriggers.tender_vor_supply_rates(row, null)
          fdb.tender_vor_supply_rates.push(row)
          window.__fakeAfter.tender_vor_supply_rates('insert', row, null)
          n += 1
        }
      }
      return { data: n, error: null }
    },
    supply_suggestion_counts({ p_items }) {
      return { data: p_items.map((i) => ({ estimate_name: i.doc, k: i.k, n: similarRates(i.name, i.unit).length })).filter((r) => r.n > 0), error: null }
    },
    supply_rate_suggestions({ p_name, p_unit, p_limit = 15 }) {
      return {
        data: similarRates(p_name, p_unit).slice(0, p_limit).map((o) => ({
          rate_id: o.id, tender_id: o.tender_id, tender_number: o.tender_number, object_name: o.object_name, estimate_name: o.estimate_name,
          material_name: o.material_name, unit: o.unit, unit_price: o.unit_price, price_date: o.price_date, url: o.url, similarity: 0.8,
          same_name: o.k === normName(p_name),
        })),
        error: null,
      }
    },
    supply_rate_origins({ p_tender }) {
      return {
        data: window.__fakeDb.tender_vor_supply_rates.filter((r) => r.tender_id === p_tender && r.source_kind).map((r) => {
          const o = OTHER_RATES.find((x) => x.id === r.source_rate_id)
          return { rate_id: r.id, source_kind: r.source_kind, source_tender_id: r.source_tender_id, tender_number: o?.tender_number ?? null,
            object_name: o?.object_name ?? null, estimate_name: o?.estimate_name ?? null, material_name: o?.material_name ?? null,
            price_date: r.price_date, url: o?.url ?? null, source_price_by: o ? 'user-2' : null }
        }),
        error: null,
      }
    },
  }
}

// Доставка позиции (миграция 20261120): delivery=1 — колонки есть, расчёт с доставкой (как в базе); без него — колонок
// ещё нет: выборка с ними отвечает 42703, страница работает без колонки «Доставка».
const DELIVERY_ON = params.get('delivery') === '1'
if (DELIVERY_ON) {
  for (const r of window.__fakeDb.tender_vor_supply_rates) Object.assign(r, { delivery_input: r.delivery_input ?? null, delivery_value: r.delivery_value ?? null })
} else {
  window.__fakeMissingColumns = { ...(window.__fakeMissingColumns || {}), tender_vor_supply_rates: ['delivery_input', 'delivery_value'] }
}

// Триггер расчёта tender_vor_supply_rates (миграции 20261020, 20261120) — та же логика, что в базе.
const round2 = (v) => Math.round((v + Number.EPSILON) * 100) / 100
window.__fakeTriggers = {
  tender_vor_supply_rates(row, old) {
    row.row_version = old ? (old.row_version || 1) + 1 : 1
    row.updated_by = 'user-1'
    if (DELIVERY_ON) Object.assign(row, { delivery_input: row.delivery_input ?? null, delivery_value: row.delivery_value ?? null })
    const page = ['unit', 'total'].includes(row.price_input)
      && (!old || row.price_input !== old.price_input || row.input_value !== old.input_value || row.volume_at_input !== old.volume_at_input
        || (DELIVERY_ON && (row.delivery_input !== old.delivery_input || row.delivery_value !== old.delivery_value)))
    const vol = row.volume_at_input > 0 ? row.volume_at_input : null
    const dMode = DELIVERY_ON ? row.delivery_input : null
    const dValue = Number(row.delivery_value)
    const dUnit = dMode === 'unit' ? round2(dValue) : dMode === 'total' ? round2(dValue) / vol : 0
    const dTotal = dMode === 'unit' ? (vol ? round2(round2(dValue) * vol) : null) : dMode === 'total' ? round2(dValue) : 0
    if (page && row.price_input === 'unit' && dMode !== 'total') {
      row.supply_price = round2(round2(row.input_value) + dUnit)
      row.supply_price_exact = null
      row.supply_total = vol ? round2(row.supply_price * vol) : null
    } else if (page) {
      const baseTotal = row.price_input === 'unit' ? round2(round2(row.input_value) * vol) : round2(row.input_value)
      row.supply_total = round2(baseTotal + dTotal)
      row.supply_price_exact = row.supply_total / vol
      row.supply_price = round2(row.supply_price_exact)
    } else if (!old || row.supply_price !== old.supply_price) {
      Object.assign(row, { price_input: 'import', input_value: row.supply_price, volume_at_input: null, supply_price_exact: null, supply_total: null })
    }
    if (DELIVERY_ON && !page && !['unit', 'total'].includes(row.price_input)) Object.assign(row, { delivery_input: null, delivery_value: null })
    row.material_key = normName(row.material_name)
    // День расценки, автор и копия цены другого тендера (миграция 20261023) — как в базе; без reuse=1 колонок нет.
    if (params.get('reuse') !== '1') return
    const priced = !old || row.supply_price !== old.supply_price || row.supply_price_exact !== old.supply_price_exact
    const src = row.source_rate_id && (!old || row.source_rate_id !== old.source_rate_id) ? OTHER_RATES.find((o) => o.id === row.source_rate_id) : null
    if (src) {
      Object.assign(row, { price_date: src.price_date, source_tender_id: src.tender_id, source_kind: row.source_kind || 'pick' })
      row.price_by = row.source_kind === 'pick' ? 'user-1' : null
    } else if (priced || !old?.price_date) {
      Object.assign(row, { price_date: dayAgo(0), price_by: 'user-1', source_rate_id: null, source_tender_id: null, source_kind: null })
    } else {
      Object.assign(row, { price_date: old.price_date, price_by: old.price_by ?? null, source_rate_id: old.source_rate_id ?? null,
        source_tender_id: old.source_tender_id ?? null, source_kind: old.source_kind ?? null })
    }
  },
  // Список позиций: ключ k, число позиций и версия — как триггер tender_supply_sources_compute.
  tender_supply_sources(row, old) {
    row.positions = (row.positions || []).map((p) => ({ ...p, k: normName(p.name) }))
    row.positions_count = new Set(row.positions.map((p) => p.k).filter(Boolean)).size
    row.row_version = old ? (old.row_version || 1) + 1 : 1
    row.parsed_by = 'user-1'
    row.parsed_at = new Date().toISOString()
  },
}

// Ссылки на документы к позициям расценки (миграция 20261022): одна на (тендер, ВОР, ключ наименования).
//   noLinks=1 — таблицы ссылок нет (миграция не применена): колонки «Документ» нет, остальное работает;
//   seedLink=1 — у изоляции в ОВ уже есть ссылка (просмотр без права правки).
window.__fakeDb.tender_supply_links = params.get('seedLink') === '1'
  ? [{ id: 'link-p-3', tender_id: 'tender-p', estimate_name: 'ОВ', material_name: 'Изоляция K-Flex 13×15', material_key: normName('Изоляция K-Flex 13×15'),
    url: 'https://disk.example.ru/d/schet-15', updated_by: 'user-2', updated_at: '2026-10-18T09:00:00Z', created_at: '2026-10-18T09:00:00Z' }]
  : []
window.__fakeUnique.tender_supply_links = ['tender_id', 'estimate_name', 'material_key']
window.__fakeGenerated = { tender_supply_links: (r) => ({ material_key: normName(r.material_name) }) }
// reuse=1 — цены тендера № 445 лежат и в таблице цен (окно цен позиции с 26.11.2026 ищет похожие в браузере по ним, а не функцией
// базы), документы исходных позиций — ссылками, как в базе.
if (params.get('reuse') === '1') {
  const fdb = window.__fakeDb
  if (!fdb.tenders.some((t) => t.id === 'tender-o')) {
    fdb.tenders.push({ id: 'tender-o', tender_type: 'main', department: 'warranty', public_tender_number: 445, status: 'Завершен', work_description: 'Другой тендер',
      object_id: 'obj-1', objects: objects[0], deleted_at: null, parent_tender_id: null })
  }
  for (const o of OTHER_RATES) {
    if (!fdb.tender_vor_supply_rates.some((r) => r.id === o.id)) {
      fdb.tender_vor_supply_rates.push({ id: o.id, tender_id: 'tender-o', estimate_name: o.estimate_name, material_name: o.material_name, material_key: o.k, unit: o.unit,
        supply_price: o.unit_price, supply_price_exact: null, price_input: 'unit', price_date: o.price_date, source_rate_id: null, source_kind: null })
    }
    if (o.url) {
      fdb.tender_supply_links.push({ id: `link-${o.id}`, tender_id: 'tender-o', estimate_name: o.estimate_name, material_name: o.material_name, material_key: o.k,
        url: o.url, s3_document_id: null, updated_by: 'user-2', updated_at: '2026-10-18T09:00:00Z', created_at: '2026-10-18T09:00:00Z' })
    }
  }
}
// Как tender_supply_links_touch (20261025): документ — адрес или файл; записали одно — другое снимается.
window.__fakeTriggers.tender_supply_links = (row, old) => {
  row.url = row.url == null ? null : (String(row.url).trim() || null)
  if (old) {
    if (row.url && row.url !== old.url && (row.s3_document_id ?? null) === (old.s3_document_id ?? null)) row.s3_document_id = null
    else if (row.s3_document_id && row.s3_document_id !== old.s3_document_id && (row.url ?? null) === (old.url ?? null)) row.url = null
  }
  row.updated_by = 'user-1'
  row.updated_at = new Date().toISOString()
}
if (params.get('noLinks') === '1') {
  window.__fakeErrors = { ...(window.__fakeErrors || {}), tender_supply_links: { code: '42P01', message: 'relation "public.tender_supply_links" does not exist' } }
}

// Комментарии к расценкам (миграция 20270105): один на позицию тендера — (тендер, ключ наименования), без имени ВОР.
//   noComments=1 — таблицы нет (миграция не применена): колонки «Комментарий» нет, остальное работает;
//   seedComment=1 — у изоляции уже есть комментарий коллеги (просмотр без права правки, опрос).
window.__fakeDb.tender_supply_comments = params.get('seedComment') === '1'
  ? [{ id: 'cmt-p-3', tender_id: 'tender-p', material_name: 'Изоляция K-Flex 13×15', material_key: normName('Изоляция K-Flex 13×15'),
    comment: 'Цена с сайта поставщика, без доставки', updated_by: 'user-2', updated_at: '2026-11-08T09:00:00Z', created_at: '2026-11-08T09:00:00Z' }]
  : []
window.__fakeUnique.tender_supply_comments = ['tender_id', 'material_key']
window.__fakeGenerated.tender_supply_comments = (r) => ({ material_key: normName(r.material_name) })
// Как tender_supply_comments_touch: текст без пробелов по краям, кто и когда.
window.__fakeTriggers.tender_supply_comments = (row) => {
  row.comment = String(row.comment ?? '').trim()
  row.updated_by = 'user-1'
  row.updated_at = new Date().toISOString()
}
if (params.get('noComments') === '1') {
  window.__fakeErrors = { ...(window.__fakeErrors || {}), tender_supply_comments: { code: '42P01', message: 'relation "public.tender_supply_comments" does not exist' } }
}

// Следы удалённых файлов счетов и КП (миграция 20270223): строка на цену — какой файл удалён и цена на тот момент.
//   noRemovedDocs=1 — таблицы нет (миграция не применена): цены файла можно снять только в момент его удаления.
window.__fakeDb.tender_supply_removed_docs = []
window.__fakeUnique.tender_supply_removed_docs = ['rate_id']
// Как tender_supply_removed_docs_touch: имя без пробелов по краям, кто и когда.
window.__fakeTriggers.tender_supply_removed_docs = (row) => {
  row.doc_name = String(row.doc_name ?? '').trim()
  row.removed_by = 'user-1'
  row.removed_at = new Date().toISOString()
}
if (params.get('noRemovedDocs') === '1') {
  window.__fakeErrors = { ...(window.__fakeErrors || {}), tender_supply_removed_docs: { code: '42P01', message: 'relation "public.tender_supply_removed_docs" does not exist' } }
}
// Каскады базы (ON DELETE CASCADE): удалили файл — он пропал у позиций; очистили цену — ушёл её след.
{
  const afterRate = window.__fakeAfter.tender_vor_supply_rates
  window.__fakeAfter.tender_vor_supply_rates = (op, row, old) => {
    afterRate(op, row, old)
    if (op !== 'delete') return
    window.__fakeDb.tender_supply_removed_docs = window.__fakeDb.tender_supply_removed_docs.filter((t) => t.rate_id !== old.id)
    window.__fakeTouch?.('tender_supply_removed_docs')
  }
  const afterDoc = window.__fakeAfter.s3_documents
  window.__fakeAfter.s3_documents = (op, row, old) => {
    afterDoc?.(op, row, old)
    if (op !== 'delete') return
    window.__fakeDb.tender_supply_links = (window.__fakeDb.tender_supply_links || []).filter((l) => l.s3_document_id !== old.id)
    window.__fakeTouch?.('tender_supply_links')
  }
}

// Версии ВОР (миграция 20261029). Таблица версий есть всегда (пустая — изменений не было); noVersions=1 — её нет, как
// до миграции. vorChanges=1 — сметный отдел обновил ВОР «ОВ»: у крана объём 40 → 48 (и цена за «компл», а в ВОР «шт»),
// у изоляции ед. изм. «м2» → «м», хомут — новая позиция, «Труба медная Ø12,7 (бухта)» убрана, её цена 950 ₽ осталась —
// похожа на трубу без цены. vorQuestion=1 — файл ВОР ОВ удалён, рядом новый файл с другим именем: новая версия ли это.
window.__fakeDb.tender_supply_revisions = []
if (params.get('noVersions') === '1') {
  window.__fakeErrors = { ...(window.__fakeErrors || {}), tender_supply_revisions: { code: '42P01', message: 'relation "public.tender_supply_revisions" does not exist' } }
}
const versionChange = (op, name, extra = {}) => ({ op, k: normName(name), name, ...extra })
if (params.get('vorChanges') === '1') {
  window.__fakeDb.tender_vor_supply_rates.push({
    id: 'rate-p-old', tender_id: 'tender-p', estimate_name: 'ОВ', material_name: 'Труба медная Ø12,7 (бухта)', unit: 'м',
    supply_price: 950, supply_price_exact: null, supply_total: 1425000, price_input: 'unit', input_value: 950, volume_at_input: 1500,
    row_version: 1, updated_by: 'user-2', updated_at: '2026-10-12T10:00:00Z', created_at: '2026-10-12T10:00:00Z',
    material_key: normName('Труба медная Ø12,7 (бухта)'),
  }, {
    id: 'rate-p-kran', tender_id: 'tender-p', estimate_name: 'ОВ', material_name: 'Кран шаровой Ду15', unit: 'компл',
    supply_price: 500, supply_price_exact: null, supply_total: 20000, price_input: 'unit', input_value: 500, volume_at_input: 40,
    row_version: 1, updated_by: 'user-2', updated_at: '2026-10-12T10:00:00Z', created_at: '2026-10-12T10:00:00Z',
    material_key: normName('Кран шаровой Ду15'),
  })
  window.__fakeDb.tender_supply_revisions.push({
    id: 7, tender_id: 'tender-p', estimate_name: 'ОВ', kind: 'update', source: 'vor_file', old_document_id: 'doc-vor-p0', new_document_id: 'doc-vor-p',
    old_file_name: 'ВОР_ОВ.xlsx', new_file_name: 'ВОР_ОВ.xlsx', uploaded_by_name: 'Сметов С. С.', uploaded_at: '2026-10-21T09:55:00Z',
    positions_before: 4, positions_after: 4, added: 1, removed: 1, volume_changed: 1, unit_changed: 1, priced_removed: 1,
    changes: [
      versionChange('volume', 'Кран шаровой Ду15', { unit: 'шт', volume: 48, old_unit: 'шт', old_volume: 40, price: 500, rate_id: 'rate-p-kran' }),
      versionChange('unit', 'Изоляция K-Flex 13×15', { unit: 'м', volume: 1100, old_unit: 'м2', old_volume: 1100, price: 96, rate_id: 'rate-p-3' }),
      versionChange('added', 'Хомут монтажный', { unit: 'шт' }),
      versionChange('removed', 'Труба медная Ø12,7 (бухта)', { old_unit: 'м', old_volume: 1500, price: 950, rate_id: 'rate-p-old' }),
    ],
    prices: [
      { rate_id: 'rate-p-3', k: normName('Изоляция K-Flex 13×15'), name: 'Изоляция K-Flex 13×15', unit: 'м', volume: 1100, price: 96, total: 105600, input: 'unit', date: '2026-10-12' },
      { rate_id: 'rate-p-kran', k: normName('Кран шаровой Ду15'), name: 'Кран шаровой Ду15', unit: 'компл', volume: 40, price: 500, total: 20000, input: 'unit', date: '2026-10-12' },
      { rate_id: 'rate-p-old', k: normName('Труба медная Ø12,7 (бухта)'), name: 'Труба медная Ø12,7 (бухта)', unit: 'м', volume: 1500, price: 950, total: 1425000, input: 'unit', date: '2026-10-12' },
    ],
    created_by: null, created_at: '2026-10-21T10:00:00Z', reviewed_at: null, reviewed_by: null,
  }, {
    // Реестр тендеров на материалы (matTenders=1): у тендера № 1 добавили ВОР, снабжение ещё не смотрело.
    id: 8, tender_id: 'tender-1', estimate_name: 'ВОР ЭОМ', kind: 'added', source: 'vor_file', new_file_name: 'ВОР ЭОМ.xlsx',
    positions_before: 0, positions_after: 12, added: 12, removed: 0, volume_changed: 0, unit_changed: 0, priced_removed: 0,
    changes: [], prices: [], created_by: null, created_at: '2026-10-21T11:00:00Z', reviewed_at: null, reviewed_by: null,
  })
}
if (params.get('vorQuestion') === '1') {
  // Файл прежней версии удалён из «ВОРов и РД» (ссылка в списке осталась — база обнуляет её, стенд — нет: файла нет в
  // списке файлов, этого достаточно), рядом — новый файл с другим именем, уже разобранный в свой список.
  const NEW_AT = '2026-10-21T09:00:00Z'
  window.__fakeDb.s3_documents = window.__fakeDb.s3_documents.filter((d) => d.id !== 'doc-vor-p')
  window.__fakeDb.s3_documents.push({ id: 'doc-vor-p3', owner_type: 'tender', owner_id: 'tender-p', doc_category: 'vor_statement',
    file_name: 'ВОР_ОВ изм.1.xlsx', s3_key: 'tenders/tender-p/x-ВОР_ОВ изм.1.xlsx', created_at: NEW_AT, uploaded_by_name: 'Сметов С. С.' })
  Object.assign(window.__fakeDb.tender_supply_sources.find((s) => s.id === 'src-p'), { created_at: '2026-10-12T09:05:00Z' })
  const positions = [
    { name: 'Труба медная Ø12,7', unit: 'м', volume: 1600, order: 1 },
    { name: 'Кран шаровой Ду15', unit: 'шт', volume: 48, order: 2 },
    { name: 'Отвод 90° Ду15', unit: 'шт', volume: 30, order: 3 },
  ].map((p) => ({ ...p, k: normName(p.name) }))
  window.__fakeDb.tender_supply_sources.push({
    id: 'src-p3', tender_id: 'tender-p', estimate_name: 'ВОР_ОВ изм.1', source: 'vor_file', s3_document_id: 'doc-vor-p3', file_name: 'ВОР_ОВ изм.1.xlsx',
    sheet_name: 'Материалы', column_map: null, source_version: `file:doc-vor-p3:${NEW_AT}`, positions, positions_count: positions.length,
    row_version: 1, parsed_by: null, parsed_at: NEW_AT, created_at: NEW_AT, prior_document_ids: [], separate_at: null,
  })
}
// Функции базы версий ВОР — та же логика, что в миграции, на данных стенда.
const fdbv = () => window.__fakeDb
window.__fakeRpc = {
  ...(window.__fakeRpc || {}),
  supply_revisions_review({ p_tender, p_ids }) {
    let n = 0
    for (const r of fdbv().tender_supply_revisions) {
      if (r.tender_id === p_tender && p_ids.includes(r.id) && !r.reviewed_at) { r.reviewed_at = new Date().toISOString(); r.reviewed_by = 'user-1'; n += 1 }
    }
    return { data: n, error: null }
  },
  supply_rate_carry({ p_rate, p_version, p_estimate, p_name, p_unit }) {
    const rates = fdbv().tender_vor_supply_rates
    const rate = rates.find((r) => r.id === p_rate)
    if (!rate || rate.row_version !== p_version) return { data: null, error: { code: '23505', message: 'Эту цену уже изменили — обновите страницу', hint: 'supply_carry_stale' } }
    const k = normName(p_name)
    const at = (r) => r.tender_id === rate.tender_id && r.estimate_name === p_estimate && r.material_key === k
    if (rates.some((r) => at(r) && r.source_kind !== 'auto')) return { data: null, error: { code: '23505', message: `У позиции «${p_name}» уже есть своя цена` } }
    const dropped = rates.filter(at).map((r) => r.id)
    fdbv().tender_vor_supply_rates = rates.filter((r) => !dropped.includes(r.id))
    const old = { ...rate }
    Object.assign(rate, { estimate_name: p_estimate, material_name: p_name, unit: p_unit || rate.unit, updated_at: new Date().toISOString() })
    window.__fakeTriggers.tender_vor_supply_rates(rate, old)
    window.__fakeAfter.tender_vor_supply_rates('update', rate, old)
    return { data: { rate: { ...rate }, dropped, links: 0 }, error: null }
  },
  supply_vor_adopt({ p_tender, p_new, p_old }) {
    const db = fdbv()
    const n = db.tender_supply_sources.find((s) => s.tender_id === p_tender && s.estimate_name === p_new)
    const o = db.tender_supply_sources.find((s) => s.tender_id === p_tender && s.estimate_name === p_old)
    if (!n || !o) return { data: null, error: { code: '23505', message: 'ВОР уже изменили — обновите страницу' } }
    const prior = [...new Set([...(o.prior_document_ids || []), ...(o.s3_document_id ? [o.s3_document_id] : [])])]
    const oldKeys = new Set(o.positions.map((p) => p.k))
    const newKeys = new Set(n.positions.map((p) => p.k))
    const priceOf = (k) => db.tender_vor_supply_rates.find((r) => r.tender_id === p_tender && r.estimate_name === p_old && r.material_key === k)
    const added = n.positions.filter((p) => !oldKeys.has(p.k)).map((p) => versionChange('added', p.name, { unit: p.unit, volume: p.volume }))
    const removed = o.positions.filter((p) => !newKeys.has(p.k)).map((p) => versionChange('removed', p.name, {
      old_unit: p.unit, old_volume: p.volume, price: priceOf(p.k)?.supply_price, rate_id: priceOf(p.k)?.id }))
    db.tender_supply_revisions.push({
      id: 100 + db.tender_supply_revisions.length, tender_id: p_tender, estimate_name: p_old, kind: 'update', source: 'vor_file',
      old_file_name: o.file_name, new_file_name: n.file_name, uploaded_by_name: 'Сметов С. С.', positions_before: o.positions_count,
      positions_after: n.positions_count, added: added.length, removed: removed.length, volume_changed: 0, unit_changed: 0,
      priced_removed: removed.filter((c) => c.rate_id).length, changes: [...added, ...removed],
      prices: [], created_by: 'user-1', created_at: new Date().toISOString(), reviewed_at: null, reviewed_by: null,
    })
    Object.assign(o, { s3_document_id: n.s3_document_id, file_name: n.file_name, source_version: n.source_version, positions: n.positions,
      positions_count: n.positions_count, prior_document_ids: prior, row_version: o.row_version + 1 })
    let moved = 0
    for (const r of db.tender_vor_supply_rates) if (r.tender_id === p_tender && r.estimate_name === p_new) { r.estimate_name = p_old; moved += 1 }
    db.tender_supply_sources = db.tender_supply_sources.filter((s) => s !== n)
    return { data: { moved, replaced: 0, dropped: 0, links: 0 }, error: null }
  },
}

// Договор, прикреплённый к контрагенту вручную (миграция 20261031): у «Подрядчика 01» — договор «Л-3» «Подрядчика 05»
// (прикрепил Петров П. П.); при прикреплении кто прикрепил ставит «триггер». У договоров — контрагент (выбор договора
// ищет и по нему). cpLinks=0 — таблицы привязок нет, как до миграции.
if (CP_CARD) {
  const fdb = window.__fakeDb
  fdb.contracts.push({ id: 'k-4', display_id: 106, record_type: 'dp', parent_contract_id: null, root_contract_id: null, counterparty_id: 'cp-5',
    status: 'completed', deleted_at: null, contract_number: 'Л-3', contract_date: '2024-06-01', contract_amount: 300000,
    psdc_total: null, currency: 'RUB', work_name: 'Кровля паркинга', changed_fields: [], objects: { name: 'ЖК Южный' } })
  for (const k of fdb.contracts) {
    k.counterparties = { name: fdb.counterparties.find((c) => c.id === k.counterparty_id)?.name }
    k.object_id = `ob-${k.objects.name}`
  }
  fdb.counterparty_contract_links = [{ id: 'cl-1', counterparty_id: 'cp-1', contract_id: 'k-4', created_by: 'user-2', created_at: '2026-10-20T07:30:00Z' }]
  window.__fakeUnique.counterparty_contract_links = ['counterparty_id', 'contract_id']
  window.__fakeTriggers.counterparty_contract_links = (row) => { row.created_by = 'user-1' }
  fdb.employee_directory.push({ user_id: 'user-1', display_name: 'Стендов С. С.', full_name: 'Стендов Стенд Стендович', email: 't@example.invalid', role: 'admin' })
  if (params.get('cpLinks') === '0') {
    window.__fakeErrors = { ...(window.__fakeErrors || {}),
      counterparty_contract_links: { code: 'PGRST205', message: "Could not find the table 'public.counterparty_contract_links' in the schema cache" } }
  }
}

// ── «Отчёты → Тендеры → Коммерческие предложения» (?route=/reports&kpStats=1) ─────────────────────────
// Файлы КП за последние 120 дней от «сейчас» браузера: по 3 в день (сегодня — за последние секунды),
// каждый пятый — новая версия предыдущего КП, старше 90 дней — до «Проверки КП» (review_required=false),
// на проверке — загруженные за последние 3 дня, каждый седьмой — гарантийный отдел. Встраивания (s3,
// tenders) лежат в строках.
if (params.get('kpStats') === '1') {
  const fdb = window.__fakeDb
  const now = new Date()
  const day = (back, hour) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, hour).toISOString()
  const uploaders = ['Архипов А. М.', 'Крюкова Ю. Д.', null]
  const reviewers = ['Петрова А. С.', 'Смирнов Д. В.']
  const rows = []
  for (let back = 0; back < 120; back++) {
    for (let k = 0; k < 3; k++) {
      const n = rows.length
      const tender = registry[n % registry.length]
      const isVersion = n % 5 === 4 && n > 0
      const created = back === 0 ? new Date(now.getTime() - (k + 1) * 1000).toISOString() : day(back, 8 + k)
      const required = back < 90
      const reviewed = required && back >= 3
      const remarks = reviewed && n % 3 === 0
      rows.push({
        id: `kpf-${n}`, tender_id: tender.id, counterparty_id: `cp-${(n % CPS) + 1}`,
        proposal_group_id: isVersion ? rows[n - 1].proposal_group_id : `kpg-${n}`,
        file_kind: 'commercial_proposal', created_at: created,
        review_required: required,
        review_status: reviewed ? (remarks ? 'has_remarks' : 'approved') : 'pending',
        reviewed_at: reviewed ? day(back - 1, 11) : null,
        reviewed_by: reviewed ? reviewers[n % 2] : null,
        remarks_send_required: !(remarks && n % 2 === 0),
        remarks_sent: remarks && back > 10,
        remarks_sent_at: remarks && back > 10 ? day(back - 2, 12) : null,
        summary_added: reviewed && back > 5,
        summary_added_at: reviewed && back > 5 ? day(back - 2, 10) : null,
        s3: { uploaded_by_name: uploaders[n % 3] },
        tenders: { object_id: tender.object_id, department: n % 7 === 0 ? 'warranty' : 'construction' },
      })
    }
  }
  fdb.tender_proposal_files = rows
}

// ── «Отчёты → Тендеры → Подрядчики» (?route=/reports&cpStats=1) ────────────────────────────────────────────
// Участники пяти тендеров: tender-5 и tender-10 — завершены (основное строительство), tender-15 — завершён на
// гарантийном объекте, tender-3 и tender-2 — идут. Победители: tender-5 — основной (winner_counterparty_id),
// tender-10 — двое через tender_winners, tender-15 — основной без строк tender_winners.
//   cp-1 (Монолитные работы): КП в tender-5 (два файла — версия), tender-10, tender-3 (файл без статуса), отказ в
//        tender-2; победы tender-5, tender-10; договоры: «Завершено» 30 млн ₽ и «В работе» 5 млн ₽.
//   cp-2 (Фасадные работы): КП в tender-10, в tender-15 «Принято в работу» без КП; победы tender-10, tender-15;
//        договор «Завершено» 100 000 $ (≈ 8,5 млн ₽).
//   cp-3 (Клининг — без подразделения): КП в tender-5, отказ в tender-3.
//   cp-4 (Электрические работы): «Запрос отправлен» в tender-3.
//   cp-5 (Фасадные работы): отказ в tender-10.
// &cpStatsNoWinners=1 — таблицы tender_winners нет (победитель — только основной). Подразделения видов работ —
// справочник WORK_TYPES (&cpDivisions=legacy — без колонки division).
if (params.get('cpStats') === '1') {
  const fdb = window.__fakeDb
  const byId = (id) => registry.find((t) => t.id === id)
  const win = (id, cpId) => Object.assign(byId(id), { winner_counterparty_id: cpId, winner: { id: cpId, name: counterparties.find((c) => c.id === cpId).name } })
  win('tender-5', 'cp-1')
  win('tender-10', 'cp-1')
  win('tender-15', 'cp-2')
  const warranty = { id: 'obj-w', name: 'ЖК «Гарантийный»', status: 'warranty_service' }
  fdb.objects.push(warranty)
  Object.assign(byId('tender-15'), { object_id: warranty.id, objects: warranty })

  const tc = (n, tenderId, cpId, status) => ({ id: `cps-tc-${n}`, tender_id: tenderId, counterparty_id: cpId, status, sort_order: n })
  fdb.tender_counterparties = [
    tc(1, 'tender-5', 'cp-1', 'proposal_provided'), tc(2, 'tender-10', 'cp-1', 'proposal_provided'),
    tc(3, 'tender-3', 'cp-1', 'request_sent'), tc(4, 'tender-2', 'cp-1', 'declined'),
    tc(5, 'tender-10', 'cp-2', 'proposal_provided'), tc(6, 'tender-15', 'cp-2', 'accepted_for_work'),
    tc(7, 'tender-5', 'cp-3', 'proposal_provided'), tc(8, 'tender-3', 'cp-3', 'declined'),
    tc(9, 'tender-3', 'cp-4', 'request_sent'), tc(10, 'tender-10', 'cp-5', 'declined'),
  ]
  const kp = (n, tenderId, cpId, group) => ({ id: `cps-kp-${n}`, tender_id: tenderId, counterparty_id: cpId, file_kind: 'commercial_proposal',
    proposal_group_id: group, created_at: `2026-10-0${n}T10:00:00Z`, review_required: false })
  fdb.tender_proposal_files = [
    kp(1, 'tender-5', 'cp-1', 'g-a'), kp(2, 'tender-5', 'cp-1', 'g-a'), kp(3, 'tender-3', 'cp-1', 'g-b'),
    { ...kp(4, 'tender-5', 'cp-3', 'g-c'), file_kind: 'attachment' },
  ]
  fdb.tender_winners = [
    { id: 'tw-1', tender_id: 'tender-10', counterparty_id: 'cp-1', scope_note: 'Корпус 1' },
    { id: 'tw-2', tender_id: 'tender-10', counterparty_id: 'cp-2', scope_note: 'Корпус 2' },
  ]
  if (params.get('cpStatsNoWinners') === '1') {
    window.__fakeErrors = { ...(window.__fakeErrors || {}),
      tender_winners: { code: 'PGRST205', message: "Could not find the table 'public.tender_winners' in the schema cache" } }
  }
  const workType = { 'cp-1': 'Монолитные работы', 'cp-2': 'Фасадные работы', 'cp-3': 'Клининг', 'cp-4': 'Электрические работы', 'cp-5': 'Фасадные работы' }
  for (const cp of fdb.counterparties) if (workType[cp.id]) cp.work_type = workType[cp.id]
  fdb.work_types = WORK_TYPES
  const contract = (n, cpId, status, amount, currency = 'RUB') => ({
    id: `cps-k-${n}`, object_id: 'obj-1', objects: { id: 'obj-1', name: objects[0].name, status: 'main_construction' },
    counterparty_id: cpId, status, contract_amount: amount, currency, record_type: 'dp', deleted_at: null,
    responsible_contact_id: null, responsible: null,
  })
  fdb.contracts = [
    contract(1, 'cp-1', 'completed', 30000000), contract(2, 'cp-1', 'in_work', 5000000),
    contract(3, 'cp-2', 'completed', 100000, 'USD'),
  ]
}

// ── Файлы участников карточки tender-1 (tcFiles=1) — «Скачать всё» в ячейке «КП / Документы» ─────────────
// У «Подрядчик 01» две версии одного КП и документ, у «Подрядчик 02» — одно КП, у остальных файлов нет.
// Встраивание s3 лежит в строках, содержимое файлов — в хранилище стенда (window.__fakeFiles).
if (params.get('tcFiles') === '1') {
  const file = (id, counterpartyId, name, extra = {}) => {
    const key = `tenders/tender-1/${id}-${name}`
    window.__fakeFiles = { ...(window.__fakeFiles || {}),
      [key]: `data:application/octet-stream;base64,${btoa(unescape(encodeURIComponent(`содержимое ${name}`)))}` }
    const createdAt = extra.created_at || '2026-10-20T10:00:00Z'
    return { id, tender_id: 'tender-1', counterparty_id: counterpartyId, file_kind: 'commercial_proposal', proposal_group_id: null,
      version_label: null, review_required: false, created_at: createdAt, ...extra,
      s3: { id: `s3-${id}`, s3_key: key, file_name: name, size_bytes: name.length, created_at: createdAt, uploaded_by_name: 'Иванов И. И.' } }
  }
  window.__fakeDb.tender_proposal_files.push(
    file('tpf-1', 'cp-1', 'КП Подрядчик 01.xlsx', { proposal_group_id: 'g-1', version_label: 'исходное', created_at: '2026-10-18T10:00:00Z' }),
    file('tpf-2', 'cp-1', 'КП Подрядчик 01.xlsx', { proposal_group_id: 'g-1', created_at: '2026-10-21T10:00:00Z' }),
    file('tpf-3', 'cp-1', 'Выписка ЕГРЮЛ.pdf', { file_kind: 'attachment' }),
    file('tpf-4', 'cp-2', 'КП Подрядчик 02.xlsx', { proposal_group_id: 'g-2' }),
  )
  // tcReview=1 — ячейка «КП / Документы» со всем, что в ней бывает: проверка КП (вердикт, кто проверил,
  // замечания, сводная, отправка подрядчику), метка версии, второе КП и четыре документа у «Подрядчик 02»
  // (больше трёх — список документов свёрнут), разные статусы участников. Файлы tcFiles=1 не меняются.
  if (params.get('tcReview') === '1') {
    const fdb = window.__fakeDb
    const patch = (id, extra) => Object.assign(fdb.tender_proposal_files.find((r) => r.id === id), extra)
    patch('tpf-1', { review_required: true, review_status: 'approved', reviewed_by: 'Петрова Анна Сергеевна',
      reviewed_at: '2026-10-19T09:30:00Z', summary_added: true, summary_added_at: '2026-10-19T12:00:00Z', summary_added_by: 'Петрова А. С.' })
    patch('tpf-2', { review_required: true, review_status: 'pending', version_label: 'после переторжки' })
    patch('tpf-4', { review_required: true, review_status: 'approved', reviewed_by: 'Смирнов Дмитрий Викторович',
      reviewed_at: '2026-10-21T08:00:00Z', summary_added: false })
    fdb.tender_proposal_files.push(
      file('tpf-5', 'cp-2', 'КП Подрядчик 02 — кровля и водосток, корпус 2, секции 1–4.pdf', {
        proposal_group_id: 'g-3', created_at: '2026-10-22T08:15:00Z', review_required: true, review_status: 'has_remarks',
        review_note: 'Нет цены на водосточную систему, объём кровли меньше ВОР на 120 м², гарантия 2 года вместо 5 по условиям тендера.',
        reviewed_by: 'Смирнов Дмитрий Викторович', reviewed_at: '2026-10-23T10:00:00Z', remarks_send_required: true,
        remarks_sent: false, summary_added: true, summary_added_at: '2026-10-23T11:00:00Z' }),
      ...['Карточка предприятия.pdf', 'Свидетельство СРО.pdf', 'Лицензия МЧС.pdf', 'Бухгалтерский баланс 2025.pdf']
        .map((name, i) => file(`tpf-${6 + i}`, 'cp-2', name, { file_kind: 'attachment', created_at: `2026-10-1${5 + i}T07:0${i}:00Z` })),
    )
    for (const row of fdb.tender_proposal_files.filter((r) => r.id === 'tpf-5' || r.id === 'tpf-7')) {
      row.s3.uploaded_by_name = 'Крюкова Юлия Денисовна'
    }
    const status = { 'tc-3': 'accepted_for_work', 'tc-4': 'declined' }
    for (const tc of fdb.tender_counterparties) if (status[tc.id]) tc.status = status[tc.id]
  }
}

// Публичная страница тендеров (/public/tenders) читает только представление public_open_tenders (20261016,
// ответственный — 20261101). № 369 — с ответственным и телефоном; № 370 — без ответственного, в ссылках
// javascript: (ссылками не становятся); № 371 — внутренний номер (не ссылка на звонок) и сетевой путь вместо
// адреса пакета. publicNoContact=1 — колонок ответственного ещё нет: выборка с ними отвечает 42703.
const PUBLIC_TENDERS = [
  {
    id: 'pub-369', public_tender_number: 369, work_description: 'Устройство кровли корпуса 2',
    start_date: '2026-11-01', end_date: '2026-12-15', tender_start_date: '2026-10-20', tender_end_date: '2026-10-30',
    tender_package_link: 'https://drive.example.ru/package-369', object_name: 'ЖК «Тёплый стан»',
    object_address: 'Москва, ул. Тёплый Стан, 1', object_map_link: 'https://yandex.ru/maps/?pt=37.5,55.6',
    responsible_name: 'Крюкова Юлия Денисовна', responsible_phone: '8 (916) 123-45-67',
  },
  {
    id: 'pub-370', public_tender_number: 370, work_description: 'Фасадные работы',
    start_date: '2026-11-10', end_date: '2027-02-01', tender_start_date: '2026-10-21', tender_end_date: '2026-11-05',
    tender_package_link: 'javascript:alert(1)', object_name: 'ЖК «Северный»',
    object_address: 'Москва, ул. Северная, 5', object_map_link: 'javascript:alert(2)',
    responsible_name: null, responsible_phone: null,
  },
  {
    id: 'pub-371', public_tender_number: 371, work_description: 'Электромонтажные работы',
    start_date: null, end_date: null, tender_start_date: null, tender_end_date: null,
    tender_package_link: '\\\\srv\\tenders\\371', object_name: 'Школа на 1100 мест',
    object_address: 'Москва, Ленинский пр., 10', object_map_link: null,
    responsible_name: 'Архипов Антон Михайлович', responsible_phone: 'доб. 214',
  },
]
if (params.get('publicNoContact') === '1') {
  window.__fakeDb.public_open_tenders = PUBLIC_TENDERS.map((t) => {
    const row = { ...t }
    delete row.responsible_name
    delete row.responsible_phone
    return row
  })
  window.__fakeMissingColumns = { public_open_tenders: ['responsible_name', 'responsible_phone'] }
} else {
  window.__fakeDb.public_open_tenders = PUBLIC_TENDERS
}

// ── «Общая информация» → «Отделы» (?route=/general/departments) ───────────────────────────────────────────
// Люди и телефоны — вымышленные. departments=missing — таблицы ещё нет (миграция 20261104 не применена).
if (params.get('departments') === 'missing') {
  window.__fakeErrors = {
    ...(window.__fakeErrors || {}),
    company_departments: { code: '42P01', message: 'relation "public.company_departments" does not exist' },
  }
} else {
  window.__fakeDb.company_departments = [
    { id: 'dep-1', sort_order: 10, block: 'Обеспечение деятельности компании', name: 'Юридический отдел',
      duties: 'Правовая экспертиза документов, сопровождение договоров, судебная защита.', note: null,
      contacts: [{ name: 'Стендов Сергей Сергеевич', position: '', phone: '+7 900 111-22-33' }] },
    { id: 'dep-2', sort_order: 20, block: 'Обеспечение деятельности компании', name: 'Административно-хозяйственный отдел',
      duties: 'Хозяйственное обслуживание офисных помещений, корпоративная мобильная связь.', note: 'Руководитель отсутствует',
      contacts: [{ name: 'Пробный П. П.', position: 'по сим-картам', phone: '+7 900 444-55-66' }] },
    { id: 'dep-3', sort_order: 30, block: 'Тендеры', name: 'Отдел по сопровождению подрядчиков',
      duties: 'Проведение тендеров и заключение договоров с подрядчиками.', note: null, contacts: [] },
    { id: 'dep-4', sort_order: 40, block: 'Финансы', name: 'Финансовый отдел',
      duties: 'Затраты по объектам строительства; начисление заработной платы.', note: null, contacts: [] },
  ]
}

// ── Задачи (?route=/tasks&task=task-1) — карточка задачи с чек-листом из трёх пунктов ───────────────────
// У второго и третьего пункта одинаковый sort_order — так бывало до перестановки (номер считался по длине списка).
// taskForeign=1 — задачу поставил другой сотрудник (user-2): пользователь стенда только исполнитель.
window.__fakeDb.tasks = [{
  id: 'task-1', title: 'Подготовить сводную КП', description: 'Собрать КП подрядчиков', status: 'in_progress',
  priority: 'normal', assignee_user_id: 'user-1',
  created_by_user_id: params.get('taskForeign') === '1' ? 'user-2' : 'user-1', due_date: null,
  object_id: null, tender_id: null, contract_id: null, sort_order: 0, created_at: '2026-10-20T10:00:00Z',
  deleted_at: null, completed_at: null, objects: null, tenders: null, contracts: null,
}]
window.__fakeDb.task_checklist_items = [
  { id: 'chk-1', task_id: 'task-1', title: 'Собрать КП', is_done: false, sort_order: 0, created_at: '2026-10-20T10:01:00Z' },
  { id: 'chk-2', task_id: 'task-1', title: 'Сверить объёмы', is_done: true, sort_order: 10, created_at: '2026-10-20T10:02:00Z' },
  { id: 'chk-3', task_id: 'task-1', title: 'Отправить на согласование', is_done: false, sort_order: 10, created_at: '2026-10-20T10:03:00Z' },
]
// taskChecklist=N — ещё пункты после трёх (chk-4 …): чек-лист длиннее экрана телефона.
for (let n = 4; n <= 3 + Number(params.get('taskChecklist') || 0); n++) {
  window.__fakeDb.task_checklist_items.push({ id: `chk-${n}`, task_id: 'task-1', title: `Пункт ${n}`, is_done: false,
    sort_order: n * 10, created_at: `2026-10-20T11:${String(n).padStart(2, '0')}:00Z` })
}
// taskList=N — ещё задачи в списке «Мои» (task-2 …) с объектом, тендером и сроком.
for (let n = 2; n <= 1 + Number(params.get('taskList') || 0); n++) {
  window.__fakeDb.tasks.push({
    ...window.__fakeDb.tasks[0], id: `task-${n}`, title: `Задача ${n}: проверить ведомость объёмов работ по разделу`,
    priority: n % 3 === 0 ? 'high' : 'normal', status: n % 2 ? 'new' : 'in_progress', due_date: `2026-11-${String(n % 28 + 1).padStart(2, '0')}`,
    object_id: 'obj-t', objects: { name: 'ЖК «Тёплый стан», корпус 2' }, tender_id: 'tender-1', tenders: { public_tender_number: 100 + n },
    sort_order: n * 10,
  })
}
window.__fakeDb.task_comments = []
window.__fakeDb.task_participants = []
window.__fakeDb.task_audit_log = []

// ── «Отчёты → Заявки на ДС» (?route=/reports&dcStats=1) ──────────────────────────────────────────────────
// Пять заявок и одна удалённая: этапы, суммы, просрочка (срок — вчера), журнал смены статуса на «Завершено».
if (params.get('dcStats') === '1') {
  const day = (offset) => {
    const d = new Date()
    d.setDate(d.getDate() + offset)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }
  const iso = (offset) => new Date(Date.now() + offset * 24 * 3600 * 1000).toISOString()
  const objA = { id: 'obj-1', name: 'ЖК Альфа', status: 'main_construction' }
  const objB = { id: 'obj-2', name: 'ЖК Бета', status: 'warranty_service' }
  const base = (id, over) => ({
    id, object_id: objA.id, objects: objA, counterparty_id: 'cp-1', counterparties: { id: 'cp-1', name: 'Подрядчик 01' },
    responsible_contact_id: 'c-1', responsible: { id: 'c-1', full_name: 'Юристов Ю. Ю.' }, ds_number: `ДС-${id}`,
    status: 'in_work', check_status: 'not_checked', checked_at: null, ds_type: 'psdc_change', material_type: null,
    amount_before: null, amount_after: null, expected_approval_date: null, created_at: iso(-40), deleted_at: null,
    dc_request_tasks: [], ...over,
  })
  window.__fakeDb.dc_requests = [
    base('d1', { status: 'contract_check', created_at: iso(0), amount_before: 1000000, expected_approval_date: day(3) }),
    base('d2', { status: 'check_result', check_status: 'matches_with_remarks', checked_at: iso(-1), amount_before: 500000,
      expected_approval_date: day(-1), dc_request_tasks: [{ id: 't1', is_completed: false }, { id: 't2', is_completed: true }] }),
    base('d3', { object_id: objB.id, objects: objB, responsible_contact_id: null, responsible: null, check_status: 'matches',
      checked_at: iso(-30), ds_type: 'extra_out_contract', material_type: 'tolling' }),
    base('d4', { status: 'completed', check_status: 'matches', checked_at: iso(-35), amount_before: 2000000, amount_after: 1800000 }),
    base('d5', { status: 'completed', check_status: 'not_matches', checked_at: iso(-200), created_at: iso(-210), amount_after: 300000 }),
    base('d6', { deleted_at: iso(-5), amount_before: 999999999 }),
  ]
  // ?dcMany=N — ещё N заявок постарше (каждая третья — по «ЖК Бета», каждая четвёртая — «Подрядчика 02»): реестр
  // длиннее экрана, есть что прокручивать и фильтровать.
  for (let i = 1; i <= Number(params.get('dcMany') || 0); i++) {
    window.__fakeDb.dc_requests.push(base(`m${i}`, {
      created_at: new Date(Date.now() - (300 - i / 100) * 24 * 3600 * 1000).toISOString(),
      ...(i % 3 === 0 ? { object_id: objB.id, objects: objB } : {}),
      ...(i % 4 === 0 ? { counterparty_id: 'cp-2', counterparties: { id: 'cp-2', name: 'Подрядчик 02' } } : {}),
    }))
  }
  // ?dcNumbers=1 — постоянные номера заявок из базы (миграция 20261106), не по порядку создания.
  if (params.get('dcNumbers') === '1') {
    const numbers = { d1: 17, d2: 12, d3: 14, d4: 15, d5: 11, d6: 16 }
    for (const r of window.__fakeDb.dc_requests) r.request_number = numbers[r.id]
  }
  // ?dcSubmission=1 — колонки «Статуса ОКС» (миграция 20261108): у всех «Не проверено», у d2 — «Подано заказчику» с
  // письмом и подписью. Подмена триггера базы: «кто и когда» — при смене проверки, ФИО — из user_roles (не со страницы).
  if (params.get('dcSubmission') === '1') {
    for (const r of window.__fakeDb.dc_requests) {
      Object.assign(r, { submission_check: 'not_checked', submission_comment: null, submission_by_name: null, submission_at: null })
    }
    Object.assign(window.__fakeDb.dc_requests.find((r) => r.id === 'd2'), {
      submission_check: 'submitted', submission_comment: 'Письмо № 123', submission_by_name: 'Юристов Юрий Юрьевич', submission_at: iso(-1),
    })
    window.__fakeTriggers = { ...(window.__fakeTriggers || {}), dc_requests: (row, old) => {
      if (old && row.submission_check === old.submission_check) {
        Object.assign(row, { submission_by_name: old.submission_by_name, submission_at: old.submission_at })
      } else if (old || row.submission_check !== 'not_checked') {
        Object.assign(row, { submission_by_name: 'Сметчикова Анна Петровна', submission_at: new Date().toISOString() })
      }
    } }
  }
  // ?dcResp=1 — справочник ответственных как на сайте: длинный, у одного ФИО две строки (Архипов: у d2 — вторая), одно имя
  // с пробелом в начале. Выбирают только инженеров ОСП (03.12.2026): Абакумов — другой должности, в списке его нет. У d1
  // ответственный — первая строка Архипова, у d3 нет ответственного.
  if (params.get('dcResp') === '1') {
    const surnames = ['Абдуллаев', 'Агарков', 'Алюшева', 'Баранский', 'Белякова', 'Бойцов', 'Волков', 'Гусев', 'Дёмин', 'Егоров']
    window.__fakeDb.contacts = [
      { id: 'c-sur', full_name: ' Сурова Екатерина Ивановна' },
      ...surnames.flatMap((surname, i) => [1, 2, 3, 4].map((n) => ({ id: `c-${i}-${n}`, full_name: `${surname} Сотрудник ${n}` }))),
      { id: 'c-arh-1', full_name: 'Архипов Антон Михайлович' },
      { id: 'c-arh-2', full_name: 'Архипов  Антон Михайлович' },
    ].map((c) => ({ ...c, position: 'Инженер ОСП' }))
    window.__fakeDb.contacts.push({ id: 'c-other', full_name: 'Абакумов Сотрудник 1', position: 'Прораб' })
    const arh = (contactId) => ({ responsible_contact_id: contactId, responsible: { id: contactId, full_name: 'Архипов Антон Михайлович' } })
    Object.assign(window.__fakeDb.dc_requests.find((r) => r.id === 'd1'), arh('c-arh-1'))
    Object.assign(window.__fakeDb.dc_requests.find((r) => r.id === 'd2'), arh('c-arh-2'))
  }
  // ?dcNotes=1 — колонка примечания (миграция 20261230): у d2 примечание в две строки, у удалённой d6 — одной строкой.
  if (params.get('dcNotes') === '1') {
    for (const r of window.__fakeDb.dc_requests) r.notes = null
    window.__fakeDb.dc_requests.find((r) => r.id === 'd2').notes = 'Ждём письмо заказчика\nСрок — до 15.11'
    window.__fakeDb.dc_requests.find((r) => r.id === 'd6').notes = 'Заявку сняли'
  }
  // ?dcHeads=1 — одноимённые «ООО «Мастер»» с разными ИНН и руководители в контактах (06.11.2026): в выборе контрагента
  // формы рядом с ИНН — гендиректор. У первого «Мастера» ещё и «Директор» (показывается гендиректор), у второго —
  // «Генеральный Директор » с пробелом и прописной, у третьего ИНН нет, но есть «Директор?»; у четвёртого только
  // коммерческий директор и «Нет контакта» — подписи нет.
  if (params.get('dcHeads') === '1') {
    const fdb = window.__fakeDb
    fdb.counterparties.push(
      { id: 'cp-m1', name: 'ООО «Мастер»', inn: '5042017037', status: 'active', deleted_at: null },
      { id: 'cp-m2', name: 'ООО «Мастер»', inn: '7708203762', status: 'active', deleted_at: null },
      { id: 'cp-m3', name: 'ООО «МАСТЕР»', inn: null, status: 'active', deleted_at: null },
      { id: 'cp-m4', name: 'ООО «Мастер Плюс»', inn: '7701000000', status: 'active', deleted_at: null },
    )
    fdb.counterparty_contacts = [
      { id: 'h-1', counterparty_id: 'cp-m1', full_name: 'Петров Пётр Петрович', position: 'Директор', updated_at: '2026-10-01T10:00:00Z' },
      { id: 'h-2', counterparty_id: 'cp-m1', full_name: 'Иванов Иван Иванович', position: 'Генеральный директор', updated_at: '2026-09-01T10:00:00Z' },
      { id: 'h-3', counterparty_id: 'cp-m2', full_name: 'Русев Иван Сергеевич', position: 'Генеральный Директор ', updated_at: '2026-09-01T10:00:00Z' },
      { id: 'h-4', counterparty_id: 'cp-m3', full_name: 'Сидоров Сергей', position: 'Директор?', updated_at: '2026-09-01T10:00:00Z' },
      { id: 'h-5', counterparty_id: 'cp-m4', full_name: 'Кирик Денис', position: 'Коммерческий директор', updated_at: '2026-09-01T10:00:00Z' },
      { id: 'h-6', counterparty_id: 'cp-m4', full_name: 'Нет контакта', position: 'Генеральный директор', updated_at: '2026-09-01T10:00:00Z' },
    ]
  }
  // ?dcContracts=1 — договор, ДС и подразделение заявок (миграция 20261109): у «Подрядчика 01» по «ЖК Альфа» один
  // договор П-15/26 (с ДС №3), по «ЖК Бета» — два, и Б/Н-1 без объекта; договоры другого объекта и другого подрядчика
  // не предлагаются. d2 — договор выбран, в ДС не отмечена (её «ДС-3» совпадает с ДС №3 договора); d4 — занесена в
  // ДС №3; у d1 и d3 — подразделения.
  if (params.get('dcContracts') === '1') {
    const fdb = window.__fakeDb
    const k = (id, over) => ({ id, display_id: 900 + fdb.contracts.length, record_type: 'dp', deleted_at: null, status: 'completed',
      counterparty_id: 'cp-1', object_id: objA.id, contract_number: null, contract_date: null, parent_contract_id: null,
      root_contract_id: null, signed_date: null, ...over })
    fdb.contracts.push(
      k('kd-1', { contract_number: 'П-15/26', contract_date: '2026-03-02' }),
      k('kd-1-ds3', { record_type: 'ds_extra', contract_number: 'ДС №3', contract_date: '2026-05-10', parent_contract_id: 'kd-1', root_contract_id: 'kd-1' }),
      k('kd-2', { object_id: objB.id, contract_number: 'Г-7', contract_date: '2025-11-20', status: 'in_work' }),
      k('kd-3', { object_id: objB.id, contract_number: 'Г-8', contract_date: '2026-01-15' }),
      k('kd-x', { counterparty_id: 'cp-2', contract_number: 'ЧУЖОЙ-9', contract_date: '2026-02-01' }),
      k('kd-0', { object_id: null, contract_number: 'Б/Н-1', contract_date: '2025-06-01' }),
    )
    for (const c of fdb.contracts) if (c.object_id && !c.objects) c.objects = c.object_id === objA.id ? objA : objB
    for (const r of fdb.dc_requests) Object.assign(r, { contract_id: null, amendment_id: null, division: null })
    Object.assign(fdb.dc_requests.find((r) => r.id === 'd1'), { division: 'monolith' })
    Object.assign(fdb.dc_requests.find((r) => r.id === 'd2'), { contract_id: 'kd-1', ds_number: 'ДС-3' })
    Object.assign(fdb.dc_requests.find((r) => r.id === 'd3'), { division: 'electrical' })
    Object.assign(fdb.dc_requests.find((r) => r.id === 'd4'), { contract_id: 'kd-1', amendment_id: 'kd-1-ds3', ds_number: 'ДС №3' })
  }
  // ?dcSubResp=1 (вместе с dcSubmission=1) — ответственный за статус ОКС (миграция 20261117): в «Отделе по удорожанию»
  // (роль udorojanie) двое, у d2 — Удорожаев, у d4 — Сметанин, который из отдела ушёл (теперь сметный отдел).
  if (params.get('dcSubResp') === '1') {
    const fdb = window.__fakeDb
    for (const r of fdb.dc_requests) Object.assign(r, { submission_resp_user_id: null, submission_resp_name: null })
    Object.assign(fdb.dc_requests.find((r) => r.id === 'd2'), { submission_resp_user_id: 'ud-1', submission_resp_name: 'Удорожаев Иван Петрович' })
    Object.assign(fdb.dc_requests.find((r) => r.id === 'd4'), { submission_resp_user_id: 'sm-1', submission_resp_name: 'Сметанин Олег Олегович' })
    fdb.employee_directory.push(
      { user_id: 'ud-1', display_name: 'Удорожаев Иван Петрович', full_name: 'Удорожаев Иван Петрович', email: 'u1@example.invalid', role: 'udorojanie' },
      { user_id: 'ud-2', display_name: 'Анисимова Мария Сергеевна', full_name: 'Анисимова Мария Сергеевна', email: 'u2@example.invalid', role: 'udorojanie' },
      { user_id: 'sm-1', display_name: 'Сметанин Олег Олегович', full_name: 'Сметанин Олег Олегович', email: 's1@example.invalid', role: 'smetno' },
    )
  }
  window.__fakeDb.dc_request_audit_log = [
    { id: 'al-1', dc_request_id: 'd4', event_type: 'status_changed', new_value: 'completed', changed_at: iso(-2) },
  ]
  // ?dcDone=N — ещё N завершённых заявок (доска показывает первые 20); «done1» — самая новая из них.
  for (let i = 1; i <= Number(params.get('dcDone') || 0); i++) {
    window.__fakeDb.dc_requests.push(base(`done${i}`, {
      status: 'completed', check_status: 'matches', checked_at: iso(-60), created_at: new Date(Date.now() - (50 + i / 100) * 24 * 3600 * 1000).toISOString(),
    }))
  }
  // ?dcSto=1 — колонки «Статуса СТО» (миграция 20270311): у всех «Не начато».
  if (params.get('dcSto') === '1') {
    for (const r of window.__fakeDb.dc_requests) Object.assign(r, { sto_status: 'not_started', sto_user_id: null, sto_name: null })
  }
  // ?dcOrder=1 — колонки места на доске (миграция 20270423) и триггер базы: статус сменили, а места в записи нет (или прислали прежнее) —
  // наверх новой колонки по часам «сервера»; ?dcClock=<секунды> сдвигает их относительно браузера. Триггер ОКС выше — в цепочке.
  if (params.get('dcOrder') === '1') {
    const ORDER = { status: 'board_order_stage', sto_status: 'board_order_sto', submission_check: 'board_order_oks' }
    for (const r of window.__fakeDb.dc_requests) for (const column of Object.values(ORDER)) r[column] = null
    const seconds = (r) => new Date(r.created_at).getTime() / 1000
    const shift = Number(params.get('dcClock') || 0)
    const before = window.__fakeTriggers?.dc_requests
    window.__fakeTriggers = { ...(window.__fakeTriggers || {}), dc_requests: (row, old) => {
      before?.(row, old)
      if (!old) return
      for (const [field, column] of Object.entries(ORDER)) {
        if (row[field] === old[field] || (row[column] ?? null) !== (old[column] ?? null)) continue
        const others = window.__fakeDb.dc_requests.filter((r) => r.id !== row.id && !r.deleted_at && r[field] === row[field])
        const top = others.reduce((max, r) => Math.max(max, r[column] ?? seconds(r)), -Infinity)
        row[column] = Math.min(999999999999, Math.max(Date.now() / 1000 + shift, top + 1))
      }
    } }
  }
  // Что ушло в базу по заявкам: fake-supabase не запоминает условия записи и список .select(...) — обёртка: window.__dcWrites
  // = [{ op, patch, filters: [[метод, колонка, значение]], select }].
  window.__dcWrites = []
  import('./fake-supabase.js').then(({ supabase }) => {
    const from = supabase.from
    supabase.from = (table) => {
      const query = from(table)
      if (table !== 'dc_requests') return query
      const log = { op: 'select', patch: null, filters: [], select: null }
      const spy = (name, note) => {
        const real = query[name]
        query[name] = (...args) => { note(...args); return real(...args) }
      }
      spy('update', (patch) => { log.op = 'update'; log.patch = patch; window.__dcWrites.push(log) })
      spy('eq', (column, value) => log.filters.push(['eq', column, value]))
      spy('is', (column, value) => log.filters.push(['is', column, value]))
      spy('select', (columns) => { log.select = columns })
      return query
    }
  })
  // Файлы заявок: у d2 — рабочие (PDF и docx) и отчёт по документам, у d4 — итоговый, у удалённой d6 — рабочий.
  const dcDoc = (id, ownerId, fileName, over) => ({
    id, owner_type: 'dc_request', owner_id: ownerId, doc_category: 'general', file_name: fileName,
    s3_key: `dc_requests/${ownerId}/${id}-${fileName}`, mime_type: 'application/pdf', size_bytes: 2048,
    uploaded_by_name: 'Юристов Ю. Ю.', notes: null, created_at: iso(-3), ...over,
  })
  window.__fakeDb.s3_documents.push(
    dcDoc('dcf-1', 'd2', 'Было-стало.pdf', { notes: 'Расчёт было-стало' }),
    dcDoc('dcf-2', 'd2', 'Письмо.docx', { created_at: iso(-2),
      mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }),
    dcDoc('dcf-3', 'd2', 'Отчёт.pdf', { doc_category: 'check_report' }),
    dcDoc('dcf-4', 'd4', 'ДС подписанное.pdf', { doc_category: 'final' }),
    dcDoc('dcf-5', 'd6', 'Черновик.pdf'),
  )
  // ?dcOldFiles=N — ещё N старых файлов заявки, которой нет в реестре (архив): с ?maxRows=1000 файлы выше —
  // самые новые — оказываются за тысячной строкой, как на проде 27.10.2026.
  for (let i = 1; i <= Number(params.get('dcOldFiles') || 0); i++) {
    window.__fakeDb.s3_documents.push(dcDoc(`dco-${i}`, 'd-archive', `Архив ${i}.pdf`, {
      created_at: new Date(Date.now() - (90 - i / 1000) * 24 * 3600 * 1000).toISOString(),
    }))
  }
  window.__fakeFiles = { ...(window.__fakeFiles || {}),
    'dc_requests/d2/dcf-1-Было-стало.pdf': 'data:application/pdf;base64,JVBERi0xLjQKJSVFT0YK',
    'dc_requests/d2/dcf-2-Письмо.docx': 'data:application/octet-stream;base64,UEsDBA==',
  }
  // ?dcTalk=1 — обсуждение заявок (миграция 20270424): «база» ставит автора, время и снимок файлов сообщения, пишет файлы в «Историю»,
  // «прочитано» — своё у каждого (asUser), граница — dcTalkSince (по умолчанию новое всё, что позже создания учётки). У d2 — сообщение
  // коллеги, своё и ещё одно коллеги с PDF и картинкой; у d1 — dcTalkMany=N сообщений (по умолчанию одно). Без параметра таблицы нет.
  if (params.get('dcTalk') !== '1') {
    window.__fakeErrors = { ...(window.__fakeErrors || {}), dc_request_comments: { code: 'PGRST205',
      message: "Could not find the table 'public.dc_request_comments' in the schema cache" } }
  } else {
    const fdb = window.__fakeDb
    const me = params.get('asUser') || 'user-1'
    const snapshot = (d) => ({ id: d.id, file_name: d.file_name, mime_type: d.mime_type ?? null, size_bytes: d.size_bytes ?? null,
      sha256: d.sha256 ?? null, s3_key: d.s3_key })
    const files = [dcDoc('dct-1', 'd2', 'Замечания к расчёту.pdf', { doc_category: 'dc_request_chat', uploaded_by: 'user-3' }),
      dcDoc('dct-2', 'd2', 'Скриншот 01.12.2026 10-00-00.png', { doc_category: 'dc_request_chat', uploaded_by: 'user-3', mime_type: 'image/png' })]
    fdb.s3_documents.push(...files)
    window.__fakeFiles = { ...window.__fakeFiles, [files[0].s3_key]: 'data:application/pdf;base64,JVBERi0xLjQKJSVFT0YK',
      [files[1].s3_key]: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' }
    const other = { author_user_id: 'user-3', author_name: 'Юристова Мария Андреевна' }
    const message = (id, requestId, body, at, over) => ({ id, request_id: requestId, ...other, body, attachments: [], created_at: iso(at), ...over })
    fdb.dc_request_comments = [
      message('dcm-1', 'd2', 'Проверьте расценки по бетону', -3),
      message('dcm-2', 'd2', 'Проверил, отправляю на согласование', -2, { author_user_id: 'user-1', author_name: 'Тест' }),
      message('dcm-3', 'd2', 'Есть замечания, файл приложила', -1, { attachments: files.map(snapshot) }),
      ...Array.from({ length: Number(params.get('dcTalkMany') || 1) }, (_, i) => message(`dcm-d1-${i + 1}`, 'd1', `Сообщение ${i + 1}`, -5 + i / 1000)),
    ]
    // ?dcTalkNote=1 — перенесённые примечания (миграция 20270427): у d2 — новее всей переписки, у d3 — единственное, длинное и без
    // автора, у d4 — раньше сообщения коллеги. ?dcTalkNoColumn=1 — колонки отметки в базе ещё нет.
    if (params.get('dcTalkNote') === '1') {
      const note = (requestId, body, at, author) => message(`dcm-note-${requestId}`, requestId, body, at,
        { author_user_id: null, author_name: author, is_note: true })
      fdb.dc_request_comments.push(
        note('d2', 'Ждём письмо заказчика\nСрок — до 15.11', -0.5, 'Сметчикова Анна Петровна'),
        note('d3', `Первая строка\n\n${'я'.repeat(4900)}\nПоследняя строка`, -0.5, null),
        note('d4', 'Смотрели на совещании', -2, 'Сметчикова Анна Петровна'),
        message('dcm-d4-1', 'd4', 'Отправил подрядчику', -1),
      )
    }
    if (params.get('dcTalkNoColumn') === '1') {
      window.__fakeMissingColumns = { ...(window.__fakeMissingColumns || {}), dc_request_comments: ['is_note'] }
    }
    window.__fakeTriggers = { ...(window.__fakeTriggers || {}), dc_request_comments: (row) => {
      Object.assign(row, { author_user_id: me, author_name: 'Тест', created_at: new Date().toISOString() })
      row.attachments = (row.attachments || []).map((id) => fdb.s3_documents.find((d) => d.id === id)).filter(Boolean).map(snapshot)
    } }
    const prevAfter = window.__fakeAfter || {}
    window.__fakeAfter = { ...prevAfter,
      dc_request_comments: (op, row) => {
        if (op !== 'insert' || !row.attachments.length) return
        const count = row.attachments.length
        fdb.dc_request_audit_log.push({ id: `dct-h-${row.id}`, dc_request_id: row.request_id, event_type: 'file_attached', field_name: 'file',
          old_value: null, new_value: { category: 'dc_request_chat', comment_id: row.id, count }, description: `В обсуждении, файлов: ${count}`,
          changed_at: row.created_at, changed_by_name: row.author_name, changed_by_role: 'lawyer' })
      },
      dc_requests: (op, row, old) => {
        prevAfter.dc_requests?.(op, row, old)
        if (op === 'delete') fdb.dc_request_comments = fdb.dc_request_comments.filter((c) => c.request_id !== (row || old).id)
      },
    }
    const reads = (fdb.dc_request_talk_reads ||= {})
    const mine = () => (reads[me] ||= { since: Number(params.get('dcTalkSince') || 0), seen: {} })
    window.__fakeRpc = { ...(window.__fakeRpc || {}),
      dc_request_talk_state: () => ({ data: { since: mine().since, seen: { ...mine().seen } }, error: null }),
      dc_request_talk_mark: ({ p_request, p_at }) => {
        mine().seen[p_request] = Math.max(mine().seen[p_request] || 0, Math.min(p_at, Date.now()))
        return { data: mine().seen[p_request], error: null }
      },
    }
  }
}

// ── «Отчёты → Договоры → Заключение ДП / Проверка ДП/ДС» (?route=/reports&contractStats=1) ─────────────────────
// Заявки на проверку: новая сегодня со сроком через 3 дня, ДП в работе с просроченным сроком и двумя юристами (ЖК Бета),
// завершённая (в архиве) с историей, «Ожидаем скан» 45 дней, удалённая; в истории — переносы и одна правка поля.
// «Заключение ДП» (с 19.11.2026 — карточки той же доски): новая сегодня без исполнителя, в работе у Правова (ЖК Бета). Люди вымышленные.
if (params.get('contractStats')) {
  const fdb = window.__fakeDb
  const iso = (offset) => new Date(Date.now() + offset * 24 * 3600 * 1000).toISOString()
  const day = (offset) => {
    const d = new Date()
    d.setDate(d.getDate() + offset)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }
  const objA = { id: 'obj-1', name: 'ЖК Альфа', status: 'main_construction' }
  const objB = { id: 'obj-2', name: 'ЖК Бета', status: 'warranty_service' }
  fdb.employee_directory.push(
    { user_id: 'law-1', display_name: 'Юристова М. А.', full_name: 'Юристова Мария Андреевна', email: 'law1@example.invalid', role: 'lawyer' },
    { user_id: 'law-2', display_name: 'Правов П. П.', full_name: 'Правов Пётр Петрович', email: 'law2@example.invalid', role: 'lawyer' },
  )
  const dc = (id, n, over) => ({
    id, request_number: n, object_id: objA.id, objects: objA, counterparty_id: 'cp-1', counterparties: { id: 'cp-1', name: 'Подрядчик 01' },
    doc_type: 'ds', doc_number: String(n), doc_date: null, status: 'new', notes: null, sort_order: n, deleted_at: null,
    created_at: iso(-1), updated_at: iso(-1), created_by_name: 'Строев Б. И.', assignee_ids: [], due_date: null, priority: null,
    color: null, labels: [], archived_at: null, email_link: null, ...over,
  })
  fdb.doc_check_requests = [
    dc('dck-1', 1, { created_at: iso(0), due_date: day(3) }),
    dc('dck-2', 2, { status: 'in_progress', doc_type: 'dp', doc_number: 'СУ-002', object_id: objB.id, objects: objB, due_date: day(-2),
      assignee_ids: ['law-1', 'law-2'], created_at: iso(-10) }),
    dc('dck-3', 3, { status: 'done', assignee_ids: ['law-2'], created_at: iso(-20), archived_at: iso(-1) }),
    dc('dck-4', 4, { status: 'awaiting_scan', assignee_ids: ['law-1'], created_at: iso(-60) }),
    dc('dck-5', 5, { deleted_at: iso(-3) }),
    dc('dck-6', 6, { doc_type: 'dp_conclusion', counterparty_id: null, counterparties: null, doc_number: null, created_at: iso(0) }),
    dc('dck-7', 7, { status: 'in_progress', doc_type: 'dp_conclusion', doc_number: null, object_id: objB.id, objects: objB,
      assignee_ids: ['law-2'], created_at: iso(-10) }),
  ]
  const ev = (id, request_id, event_type, new_value, offset) => ({
    id, request_id, event_type, field_name: event_type === 'status_changed' ? 'status' : 'notes', old_value: null, new_value,
    description: null, changed_at: iso(offset), changed_by_role: 'lawyer', changed_by_name: 'Юристова М. А.',
  })
  fdb.doc_check_request_audit_log = [
    ev('dca-1', 'dck-2', 'status_changed', 'in_progress', -9),
    ev('dca-2', 'dck-3', 'status_changed', 'in_progress', -18),
    ev('dca-3', 'dck-3', 'status_changed', 'done', -2),
    ev('dca-4', 'dck-4', 'status_changed', 'awaiting_scan', -45),
    // Не смена статуса — отчёт её не читает.
    ev('dca-5', 'dck-1', 'field_updated', 'done', 0),
    ev('dca-6', 'dck-7', 'status_changed', 'in_progress', -9),
  ]
}

// ?contracts=N — реестр «Договоры и ДС» (route=/contracts/registry): N договоров, у каждого третьего — ДС, у каждого седьмого —
// понятийное соглашение (s3_documents, doc_category='concept_agreement'). &contractsMixed=1 — каждый второй договор
// с ДС «Завершено», его ДС — «В работе» (вкладки и счётчики «Договоров и ДС»).
const CONTRACTS = Number(params.get('contracts') || 0)
const CONTRACTS_MIXED = params.get('contractsMixed') === '1'
if (CONTRACTS > 0) {
  const contracts = []
  for (let i = 0; i < CONTRACTS; i++) {
    const obj = objects[i % objects.length]
    const cp = { id: `cp-${(i % CPS) + 1}`, name: `Подрядчик ${String((i % CPS) + 1).padStart(2, '0')}`, inn: '123456789012' }
    const parent = i % 3 === 2 ? contracts[i - 1] : null
    contracts.push({
      id: `ctr-${i + 1}`, display_id: i + 1, contract_number: `${i + 1}/26`, contract_date: '2026-09-01',
      status: CONTRACTS_MIXED && i % 6 === 1 ? 'completed' : 'in_work',
      record_type: parent ? 'ds_vor' : 'dp', parent_contract_id: parent?.id || null,
      // Как в базе (триггер 20270122, С-14): у ДП root_contract_id — он сам, у ДС — его договор.
      root_contract_id: parent ? parent.id : `ctr-${i + 1}`, object_id: obj.id, objects: { name: obj.name, status: obj.status },
      counterparty_id: cp.id, counterparties: cp, contract_counterparties: [{ counterparty_id: cp.id, sort_order: 0, counterparties: cp }],
      tenders: null, responsible: null, work_name: `Работы ${i + 1}`, contract_amount: 1000000 + i, currency: 'RUB',
      created_at: new Date(Date.UTC(2026, 8, 1) + i * 60000).toISOString(), deleted_at: null, handled_by_us: true,
    })
  }
  // &contractsDivision=1 — колонка подразделения есть (миграция 20261112): у договоров через одного указано, у ДС
  // колонка пустая (берут подразделение договора). У договора ctr-2 ещё ДС на доп. работы и ДС к его ДС ctr-3 —
  // три ДС в выпадающем списке раскрытого договора.
  if (params.get('contractsDivision') === '1') {
    const codes = ['monolith', null, 'general', 'hvac_water', null, 'electrical']
    contracts.forEach((c, i) => { c.division = c.record_type === 'dp' ? codes[i % codes.length] : null })
    const root = contracts.find((c) => c.id === 'ctr-2')
    if (root) {
      const extra = (id, over) => ({ ...root, id, contract_counterparties: root.contract_counterparties, record_type: 'ds_extra',
        parent_contract_id: root.id, root_contract_id: root.id, division: null, contract_date: '2026-10-05', ...over })
      contracts.push(
        extra('ctr-x1', { display_id: 901, contract_number: 'ДР-1', work_name: 'Дополнительные работы: усиление перекрытия секции 2', contract_amount: 80000, status: 'in_work', signed_date: '2026-10-10' }),
        extra('ctr-x2', { display_id: 902, contract_number: '2', record_type: 'ds_vor', parent_contract_id: 'ctr-3', work_name: 'Изменение ВОР: замена утеплителя', contract_amount: 1050000, status: 'new_request' }),
      )
    }
  }
  // &contractsDept=1 — договоры по объекту ГО (каждый четвёртый, с его ДС), у ctr-2 — тендер: его ДС ctr-3 берёт тот же;
  // «наш» только ctr-4; статусы разных вкладок. Отдел — по objects.status строки, как встраивание у настоящего запроса.
  if (params.get('contractsDept') === '1') {
    const go = { id: 'obj-go', name: 'ЖК «Гарантийный»', status: 'warranty_service', address: 'г. Алматы' }
    objects.push(go)
    contracts.forEach((c, i) => {
      const parent = contracts.find((p) => p.id === c.parent_contract_id)
      if (parent ? parent.object_id === go.id : i % 4 === 0) { c.object_id = go.id; c.objects = { name: go.name, status: go.status } }
      c.handled_by_us = c.id === 'ctr-4'
    })
    const statusOf = { 'ctr-2': 'new_request', 'ctr-3': 'completed', 'ctr-4': 'awaiting_paper_sign', 'ctr-5': 'paused', 'ctr-7': 'completed' }
    for (const c of contracts) if (statusOf[c.id]) c.status = statusOf[c.id]
    const linked = contracts.find((c) => c.id === 'ctr-2')
    const tender = window.__fakeDb.tenders.find((t) => t.parent_tender_id == null && t.object_id === linked.object_id)
    linked.tender_id = tender.id
    linked.tenders = { work_description: tender.work_description, public_tender_number: tender.public_tender_number }
  }
  // &contractsEstimat=1 — колонки отметки Estimat есть (миграция 20261211): ctr-1 загружен, ctr-4 — «не загружать»,
  // остальные не отмечены; ctr-3 — ДС договора ctr-2; ctr-7 — в «Удалённых»; ctr-10 — с длинным номером.
  if (params.get('contractsEstimat') === '1') {
    for (const c of contracts) Object.assign(c, { estimat_status: 'none', estimat_status_at: null, estimat_status_by: null })
    contracts[9].contract_number = 'СУ10-2026/00123-АЛ-ВОР-ИЗМ-1'
    Object.assign(contracts[0], { estimat_status: 'uploaded', estimat_status_at: '2026-10-20T09:00:00Z', estimat_status_by: 'Иванов И. И.' })
    Object.assign(contracts[3], { estimat_status: 'skip', estimat_status_at: '2026-10-21T09:00:00Z', estimat_status_by: 'Петров П. П.' })
    contracts[6].deleted_at = '2026-10-22T09:00:00Z'
  }
  // &contractsPaths=1 — пути документа (значки под номером, 11.11.2026): у ctr-1 все три (Larix — карточка 4521), у ctr-2 —
  // только папка, у ctr-4 — Signal и Larix не карточкой (код — хвост адреса), остальные — без путей.
  if (params.get('contractsPaths') === '1') {
    Object.assign(contracts[0], {
      folder_path: '\\\\su10-fs\\Договоры\\ЖК Северный\\1-26', signal_link: 'https://signal.su10.ru/folder/1-26',
      document_link: 'https://cpm.su10.larix.ru/contract/4521',
    })
    Object.assign(contracts[1], { folder_path: '\\\\su10-fs\\Договоры\\ЖК Северный\\2-26' })
    Object.assign(contracts[3], { signal_link: 'https://signal.su10.ru/folder/4-26', document_link: 'https://cpm.su10.larix.ru/projects/77/docs/ДП-4' })
  }
  // &contractsLawyers=1 — юрист договора — учётка юриста ОСП (contracts.responsible_user_id, миграция 20270226): функция
  // list_osp_lawyers отдаёт двух юристов ОСП (как в базе — только действующих юристов); экономист-администратор есть лишь в справочнике
  // сотрудников. У ctr-1 — юрист, у ctr-2 — экономист (не юрист ОСП), у ctr-4 — заблокированный юрист, у остальных — пусто.
  if (params.get('contractsLawyers') === '1') {
    const lawyers = [
      { user_id: 'law-1', display_name: 'Юристова Юлия Юрьевна', full_name: 'Юристова Юлия Юрьевна', role: 'lawyer' },
      { user_id: 'law-2', display_name: 'Правова Анна Сергеевна', full_name: 'Правова Анна Сергеевна', role: 'lawyer' },
    ]
    window.__fakeRpc = { ...(window.__fakeRpc || {}), list_osp_lawyers: () => ({ data: lawyers.map((l) => ({ ...l })), error: null }) }
    window.__fakeDb.employee_directory.push(
      { user_id: 'eco-1', display_name: 'Экономистова Эльвира Эдуардовна', full_name: 'Экономистова Эльвира Эдуардовна', email: 'e1@example.invalid', role: 'admin' },
    )
    for (const c of contracts) c.responsible_user_id = null
    contracts[0].responsible_user_id = 'law-1'
    contracts[1].responsible_user_id = 'eco-1'
    contracts[3].responsible_user_id = 'law-blocked'
  }
  // &signal=… — сверка с SIGNAL (signal-fake.js): ссылки Signal, которым нужна запись состояния: у ctr-1 и ctr-4 — как в
  // contractsPaths; ctr-5 (сверено), ctr-7 (файл удалён), ctr-11 (не сверялась) — свои.
  if (params.get('signal')) {
    const links = { 'ctr-1': 1, 'ctr-4': 4, 'ctr-5': 5, 'ctr-7': 7, 'ctr-11': 11 }
    // &signalExtra=1 — ещё состояния волны исправлений (signal-fake.js): ссылка есть у всех, кроме ctr-12… см. шапку фейка.
    if (params.get('signalExtra') === '1') Object.assign(links, { 'ctr-9': 9, 'ctr-12': 12, 'ctr-14': 14, 'ctr-15': 15, 'ctr-17': 17, 'ctr-19': 19, 'ctr-20': 20, 'ctr-21': 21, 'ctr-22': 22 })
    for (const c of contracts) if (links[c.id] && !c.signal_link) c.signal_link = `https://signal.su10.ru/folder/${links[c.id]}-26`
  }
  window.__fakeDb.contracts = contracts
  window.__fakeDb.contract_appendices = []
  window.__fakeDb.s3_documents.push(...contracts.filter((_, i) => i % 7 === 0).map((c) => ({
    id: `ca-${c.id}`, owner_type: 'contract', owner_id: c.id, doc_category: 'concept_agreement', file_name: `ПС ${c.contract_number}.pdf`,
    s3_key: `contracts/${c.id}/ps.pdf`, mime_type: 'application/pdf', size_bytes: 1000, created_at: '2026-09-02T10:00:00Z',
  })))
}

// ── Нумерация договоров по объектам (миграция 20270110; вместе с ?contracts=N) ───────────────────────────
// &contractNumbering=1 — коды объектов и счётчик есть: у obj-1 код СЕВ (выдано 004 в этом году по Москве), у obj-2 кода нет;
// база не даёт повторить номер по схеме (как индекс contracts_scheme_number_uniq) и поднимает счётчик (как триггер).
// &contractNumbering=auto — номер присваивает база (миграция 20270431): number_source и contract_kind у договоров, выдача по
// счётчику своего вида (ДП, ДР «СЕВ/ДР», ДА, ДУ), «Присвоить» без вида — отказ, вставка без вида не из импорта (прежняя страница) —
// подряд; свой номер — администратору, полный номер не повторяется (то же, что триггер contracts_number_assign). Прочие договоры
// стенда внесены до неё: вид у них пуст.
// &contractNumbering=legacy — миграции нет: колонки кода и таблицы счётчика нет.
const NUMBERING = params.get('contractNumbering')
// Колонок номера и вида (20270431) нет во всех стендах, кроме auto: страница спрашивает их отдельным запросом, а не по строкам.
if (NUMBERING !== 'auto') {
  window.__fakeMissingColumns = { ...(window.__fakeMissingColumns || {}), contracts: [...(window.__fakeMissingColumns?.contracts || []), 'number_source', 'contract_kind'] }
}
if (NUMBERING === 'legacy') {
  window.__fakeMissingColumns = { ...(window.__fakeMissingColumns || {}), objects: ['contract_code'] }
  window.__fakeErrors = { ...(window.__fakeErrors || {}),
    contract_number_counters: { code: 'PGRST205', message: "Could not find the table 'public.contract_number_counters' in the schema cache" } }
} else if (NUMBERING === '1' || NUMBERING === 'auto') {
  const fdb = window.__fakeDb
  const year = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Moscow', year: 'numeric' }).format(new Date()))
  fdb.objects.find((o) => o.id === 'obj-1').contract_code = 'СЕВ'
  fdb.objects.find((o) => o.id === 'obj-2').contract_code = null
  fdb.contract_number_counters = [
    { code_key: 'СЕВ', year, last_number: 4 },
    { code_key: 'СЕВ', year: year - 1, last_number: 37 },
  ]
  const prevHold = window.__fakeHold
  const auto = NUMBERING === 'auto'
  // contracts=0 — пустой реестр.
  if (auto && CONTRACTS > 0) {
    const yy = String(year % 100).padStart(2, '0')
    for (const c of fdb.contracts) Object.assign(c, { number_source: null, contract_kind: null })
    // ctr-5 — без номера; ctr-7 — номер присвоен базой; ctr-4 (объект без кода) — номер по схеме другого объекта.
    fdb.contracts.find((c) => c.id === 'ctr-5').contract_number = null
    Object.assign(fdb.contracts.find((c) => c.id === 'ctr-7'), { contract_number: `СЕВ-ДП-${yy}-004`, number_source: 'scheme', contract_kind: 'podryad' })
    Object.assign(fdb.contracts.find((c) => c.id === 'ctr-4'), { contract_number: `ЮГ-ДП-${yy}-002`, number_source: 'scheme', contract_kind: 'podryad' })
  }
  // Сокращённый contracts_number_assign: правит строку до записи или возвращает отказ.
  const assignNumber = (row, old) => {
    const refuse = (code, message) => ({ error: { code, message } })
    if ((row.record_type || old?.record_type || 'dp') !== 'dp') { row.number_source = null; row.contract_kind = null; return null }
    // Вид: новый договор без вида не из импорта — с прежней страницы, это подряд.
    if (!old) row.contract_kind = row.contract_kind || (row.number_source === 'import' ? null : DEFAULT_KIND)
    const kind = 'contract_kind' in row ? row.contract_kind : old?.contract_kind
    if (old && !('contract_number' in row) && !('number_source' in row) && row.deleted_at !== null) return null
    const admin = (params.get('asRole') || 'admin') === 'admin'
    const object = fdb.objects.find((o) => o.id === (row.object_id ?? old?.object_id))
    const number = 'contract_number' in row ? row.contract_number : old?.contract_number
    const key = fullNumberKey(number)
    const oldKey = fullNumberKey(old?.contract_number)
    const own = (n) => {
      const p = parseSchemeNumber(n)
      return !!p && p.codeKey === codeKey(object?.contract_code) && p.kind === kind
    }
    const locked = ['scheme', 'manual', 'request'].includes(old?.number_source)
    const issue = () => {
      if (!kind) return refuse('23514', 'Выберите вид договора')
      const next = nextContractNumber(object, fdb.contract_number_counters, undefined, kind)
      row.contract_number = next?.number ?? null
      row.number_source = 'scheme'
      return null
    }
    if (!old) {
      if (row.number_source !== 'import') {
        // Как в базе: у не администратора номер по схеме — просьба присвоить, только если его год — текущий по Москве.
        if (!key || (!admin && own(number) && parseSchemeNumber(number).year === year)) return issue()
        if (!admin) return refuse('42501', 'Свой номер договора вписывает администратор. Оставьте номер пустым — он присвоится по схеме объекта')
        row.number_source = 'manual'
      }
    } else if (row.number_source === 'assign') {
      // Порядок отказов — как в базе: вид, свой номер остаётся, номер уже изменили, нет кода, закрытый номер.
      if (!kind) return refuse('23514', 'Выберите вид договора')
      if (own(old.contract_number)) { row.contract_number = old.contract_number; row.number_source = old.number_source; return null }
      // Прежний номер формы должен быть тем же, что в базе.
      if (String(row.contract_number ?? '').trim() !== String(old.contract_number ?? '').trim()) {
        return refuse('23514', 'Номер договора уже изменили — откройте договор заново')
      }
      if (!codeKey(object?.contract_code)) return refuse('23514', 'Номер не присвоен: у объекта нет кода для номеров договоров. Код задаёт администратор')
      if (locked && !admin && oldKey && !/^[^|]+\|20\d{2}\|[1-9]\d{0,5}$/.test(oldKey)) return refuse('42501', 'Номер этого договора меняет администратор')
      return issue()
    } else if ((number || '') !== (old.contract_number || '')) {
      if (locked && !admin) return refuse('42501', 'Номер этого договора меняет администратор')
      row.number_source = locked ? 'manual' : old.number_source
    } else row.number_source = old.number_source
    const twin = key && (key !== oldKey || (old?.deleted_at && row.deleted_at === null))
      && fdb.contracts.find((c) => c.id !== old?.id && c.record_type === 'dp' && fullNumberKey(c.contract_number) === key && (!c.deleted_at || parseSchemeNumber(number)))
    return twin ? refuse('23505', `Номер «${number.trim()}» уже есть у договора ID ${twin.display_id}${twin.deleted_at ? ' (в «Удалённых»)' : ''}. Номера договоров не повторяются`) : null
  }
  window.__fakeHold = (q) => {
    if (auto && q.table === 'contracts' && (q.op === 'insert' || q.op === 'update')) {
      const self = q.op === 'update' ? fdb.contracts.find((c) => c.id === q.filters.find((f) => f.col === 'id')?.val) : null
      // Строка вставки — копия: страница не должна видеть присвоенный номер в своём объекте, только в ответе.
      if (q.op === 'insert') q.payload.forEach((r, i) => { q.payload[i] = { ...r } })
      for (const r of q.op === 'insert' ? q.payload : [q.patch]) {
        const refusal = assignNumber(r, self)
        if (refusal) return refusal
      }
    } else if (q.table === 'contracts' && (q.op === 'insert' || q.op === 'update')) {
      const rows = q.op === 'insert' ? q.payload : [q.patch]
      const self = q.op === 'update' ? q.filters.find((f) => f.col === 'id')?.val : null
      for (const r of rows) {
        const key = numberKey(r.contract_number)
        if (key && (r.record_type || 'dp') === 'dp'
          && (fdb.contracts || []).some((c) => c.id !== self && c.record_type === 'dp' && numberKey(c.contract_number) === key)) {
          return { error: { code: '23505', message: 'duplicate key value violates unique constraint "contracts_scheme_number_uniq"' } }
        }
      }
    }
    if (q.table === 'objects' && q.op === 'update' && q.patch?.contract_code) {
      const self = q.filters.find((f) => f.col === 'id')?.val
      const key = codeKey(q.patch.contract_code)
      if (fdb.objects.some((o) => o.id !== self && codeKey(o.contract_code) === key)) {
        return { error: { code: '23505', message: 'duplicate key value violates unique constraint "objects_contract_code_uniq"' } }
      }
    }
    return prevHold?.(q) || {}
  }
  const prevAfter = window.__fakeAfter?.contracts
  window.__fakeAfter = { ...(window.__fakeAfter || {}), contracts: (op, row, old) => {
    prevAfter?.(op, row, old)
    const p = row.record_type === 'dp' || row.record_type == null ? parseSchemeNumber(row.contract_number) : null
    // Без миграции 20270431 счётчик есть только у подряда (20270110).
    if (!p || (!auto && p.kind !== DEFAULT_KIND)) return
    const key = counterKey(p.codeKey, p.kind)
    const c = fdb.contract_number_counters.find((x) => x.code_key === key && x.year === p.year)
    if (!c) fdb.contract_number_counters.push({ code_key: key, year: p.year, last_number: p.seq })
    else if (c.last_number < p.seq) c.last_number = p.seq
  } }
}

// ── «Проверка КП» (?route=/kp-review&kpReview=1) ─────────────────────────────────────────────────────────
// Шесть тендеров всех направлений, в каждом 1–4 КП, все семь этапов проверки. У тендера «Благоустройство двора»
// нет номера и направления — отдел берётся по статусу объекта. План затрат: ссылка, «Завершён» без ссылки, стадии.
// Встраивания (s3, counterparties, tenders) лежат в строках, файлы КП — в хранилище стенда (window.__fakeFiles).
// kpReviewMany=N — ещё N КП на N/4 тендерах (длинный список, виртуализация).
// kpRole: super — суперпользователь (ручная установка этапа), engineer — инженер (отметки, без проверки),
// viewer — без прав (только просмотр); без параметра — администратор стенда.
if (params.get('kpReview') === '1') {
  const fdb = window.__fakeDb
  const person = (fullName) => (fullName ? { full_name: fullName } : null)
  const objNorth = { name: 'ЖК «Северный квартал»', status: 'main_construction' }
  const objNurly = { name: 'Бизнес-центр «Нурлы»', status: 'warranty_service' }
  const tender = (id, fields) => ({
    id, object_id: 'obj-1', objects: objNorth, folder_path: null, cost_plan_link: null, cost_plan_status: null,
    responsible_contact: null, cost_plan_responsible: null, ...fields,
  })
  const kt = {
    1: tender('kt-1', { public_tender_number: 412, department: 'construction',
      work_description: 'Устройство кровли корпуса 2 с утеплением и организованным водостоком',
      folder_path: '\\\\su10-fs\\Тендеры\\ЖК Северный квартал\\412 Кровля',
      cost_plan_link: 'https://docs.example.ru/plans/412', cost_plan_status: 'in_progress',
      responsible_contact: person('Архипов Антон Михайлович'), cost_plan_responsible: person('Крюкова Юлия Денисовна') }),
    2: tender('kt-2', { public_tender_number: 415, department: 'warranty', object_id: 'obj-2', objects: objNurly,
      work_description: 'Ремонт примыканий фасада по гарантийному обращению', cost_plan_status: 'completed',
      responsible_contact: person('Сейткали Айгерим Нурлановна') }),
    3: tender('kt-3', { public_tender_number: 420, department: 'joint',
      work_description: 'Наружные сети водоснабжения и канализации', folder_path: '\\\\su10-fs\\Тендеры\\Совместные\\420 НВК',
      cost_plan_status: 'awaiting_kp', responsible_contact: person('Архипов Антон Михайлович'),
      cost_plan_responsible: person('Крюкова Юлия Денисовна') }),
    4: tender('kt-4', { public_tender_number: 377, department: 'other', object_id: 'obj-2', objects: objNurly,
      work_description: 'Поставка и монтаж лифтового оборудования (6 лифтов), пусконаладка и сдача в Ростехнадзор',
      cost_plan_link: 'https://docs.example.ru/plans/377', cost_plan_status: 'completed',
      cost_plan_responsible: person('Крюкова Юлия Денисовна') }),
    5: tender('kt-5', { public_tender_number: null, department: null, work_description: 'Благоустройство двора',
      responsible_contact: person('Архипов Антон Михайлович') }),
    6: tender('kt-6', { public_tender_number: 431, department: 'construction',
      work_description: 'Выполнение комплекса работ по устройству внутренних инженерных систем отопления, вентиляции и кондиционирования воздуха в корпусах 1–3',
      folder_path: '\\\\su10-fs\\Тендеры\\ЖК Северный квартал\\431 ОВиК',
      cost_plan_link: 'https://docs.example.ru/plans/431', cost_plan_status: 'in_progress',
      responsible_contact: person('Крюкова Юлия Денисовна'), cost_plan_responsible: person('Архипов Антон Михайлович') }),
  }
  // Этап → поля (как STAGE_FIELDS в src/utils/kpReviewStages.js) с отметками «кто и когда».
  const reviewed = (by, at) => ({ reviewed_by: by, reviewed_at: at })
  const stage = {
    pending: () => ({ review_status: 'pending' }),
    ok_summary: (by, at) => ({ review_status: 'approved', ...reviewed(by, at) }),
    ok_done: (by, at) => ({ review_status: 'approved', ...reviewed(by, at),
      summary_added: true, summary_added_by: by, summary_added_at: at }),
    remarks_work: (by, at, note) => ({ review_status: 'has_remarks', review_note: note, ...reviewed(by, at) }),
    remarks_sent: (by, at, note) => ({ review_status: 'has_remarks', review_note: note, ...reviewed(by, at),
      summary_added: true, summary_added_by: 'Архипов Антон Михайлович', summary_added_at: at,
      remarks_sent: true, remarks_sent_by: 'Архипов Антон Михайлович', remarks_sent_at: at }),
    nosend_summary: (by, at, note) => ({ review_status: 'has_remarks', review_note: note, remarks_send_required: false, ...reviewed(by, at) }),
    nosend_done: (by, at, note) => ({ review_status: 'has_remarks', review_note: note, remarks_send_required: false,
      ...reviewed(by, at), summary_added: true, summary_added_by: by, summary_added_at: at }),
  }
  const files = {}
  const kp = (id, t, cpName, fileName, createdAt, fields = {}) => {
    const key = `tenders/${t.id}/${id}-${fileName}`
    files[key] = `data:application/octet-stream;base64,${btoa(unescape(encodeURIComponent(`КП ${id}`)))}`
    return {
      id, tender_id: t.id, counterparty_id: `kcp-${cpName}`, file_kind: 'commercial_proposal', review_required: true,
      version_label: null, created_at: createdAt, review_status: 'pending', review_note: null, reviewed_at: null, reviewed_by: null,
      remarks_send_required: true, remarks_sent: false, remarks_sent_at: null, remarks_sent_by: null,
      summary_added: false, summary_added_at: null, summary_added_by: null, review_note_s3: null,
      s3: { id: `s3-${id}`, s3_key: key, file_name: fileName, size_bytes: 1000, created_at: createdAt, uploaded_by_name: 'Архипов А. М.' },
      counterparties: { name: cpName }, tenders: t, ...fields,
    }
  }
  const longNote = 'Не учтены пароизоляция и примыкания к парапетам; расценки на утеплитель завышены на 18–25 % '
    + 'относительно рынка; нет разбивки на материалы и работы в разделе 3; срок действия КП истекает 30.10.2026.'
  const rows = [
    kp('kp-1', kt[1], 'ООО «Альфа-Кровля»', 'КП_Альфа-Кровля_кровля_корпус2_финал.xlsx', '2026-10-24T09:12:00Z'),
    kp('kp-2', kt[1], 'ТОО «СтройМонтаж-Инжиниринг Казахстан»', 'Коммерческое предложение СМИК от 23.10.2026 (с НДС).pdf',
      '2026-10-23T15:40:00Z', { ...stage.remarks_work('Петрова Анна Сергеевна', '2026-10-24T11:00:00Z', longNote),
        summary_added: true, summary_added_by: 'Крюкова Юлия Денисовна', summary_added_at: '2026-10-24T12:00:00Z',
        review_note_s3: { id: 's3-rem-2', s3_key: 'tenders/kt-1/rem-2.docx', file_name: 'Замечания к КП СМИК, кровля корпуса 2.docx' } }),
    kp('kp-3', kt[1], 'ИП Жумабеков Р. К.', 'КП.xlsx', '2026-10-22T11:05:00Z', stage.ok_summary('Петрова Анна Сергеевна', '2026-10-23T09:30:00Z')),
    kp('kp-4', kt[1], 'ООО «Альфа-Кровля»', 'КП_Альфа-Кровля_кровля_корпус2.xlsx', '2026-10-20T08:00:00Z', { version_label: 'исходное' }),
    kp('kp-5', kt[2], 'ООО «Фасад Сервис»', 'КП Фасад Сервис.xlsx', '2026-10-21T10:30:00Z',
      stage.nosend_summary('Смирнов Д. В.', '2026-10-22T10:00:00Z', 'Нет НДС в итоговой сумме.')),
    kp('kp-6', kt[2], 'ТОО «Аквастрой»', 'Аквастрой_КП_гарантия.xlsx', '2026-10-25T07:45:00Z'),
    kp('kp-7', kt[3], 'ТОО «Аквастрой»', 'КП НВК Аквастрой.xlsx', '2026-10-15T12:00:00Z',
      stage.remarks_sent('Петрова Анна Сергеевна', '2026-10-16T10:00:00Z', 'Пересчитать объёмы колодцев по ВОР ред. 2.')),
    kp('kp-8', kt[4], 'ООО «ЛифтТехМонтаж»', 'ЛТМ_КП_лифты_6шт.pdf', '2026-10-12T09:00:00Z', stage.ok_done('Смирнов Д. В.', '2026-10-13T09:00:00Z')),
    kp('kp-9', kt[4], 'ТОО «Отис-Сервис Центральная Азия»', 'КП лифты.xlsx', '2026-10-13T09:00:00Z',
      stage.ok_summary('Смирнов Д. В.', '2026-10-14T09:00:00Z')),
    kp('kp-10', kt[4], 'ООО «КМЗ Лифт»', 'КП_КМЗ.xlsx', '2026-10-14T09:00:00Z',
      stage.nosend_done('Петрова Анна Сергеевна', '2026-10-15T09:00:00Z', 'Срок поставки не согласован — уточнить на переговорах.')),
    kp('kp-11', kt[5], 'ИП Ахметов', 'КП благоустройство.xlsx', '2026-10-19T16:20:00Z'),
    kp('kp-12', kt[6], 'ТОО «Климат Про»', 'КП ОВиК Климат Про.xlsx', '2026-10-25T10:00:00Z'),
    kp('kp-13', kt[6], 'ООО «Термотехника»', 'Термотехника КП ОВиК корп1-3.xlsx', '2026-10-24T14:00:00Z', { version_label: 'после переторжки' }),
    kp('kp-14', kt[6], 'ООО «Термотехника»', 'Термотехника КП ОВиК.xlsx', '2026-10-18T14:00:00Z', {
      ...stage.remarks_work('analyst@example.invalid', '2026-10-19T10:00:00Z', 'Нет расценок на балансировку систем.'), version_label: 'исходное' }),
    kp('kp-15', kt[6], 'ТОО «ВентМонтаж»', 'ВМ_КП.xlsx', '2026-10-17T10:00:00Z', stage.ok_done('Смирнов Д. В.', '2026-10-18T10:00:00Z')),
  ]
  const many = Number(params.get('kpReviewMany') || 0)
  const depts = ['construction', 'warranty', 'other', 'joint']
  const stages = Object.keys(stage)
  for (let i = 0; i < many; i++) {
    const g = Math.floor(i / 4)
    const t = tender(`ktm-${g}`, { public_tender_number: 600 + g, department: depts[g % 4],
      work_description: `Тендер для длинного списка № ${600 + g}: отделочные работы секции ${g + 1}`,
      responsible_contact: person('Архипов Антон Михайлович') })
    const at = new Date(Date.UTC(2026, 8, 1) + i * 3600000).toISOString()
    rows.push(kp(`kpm-${i}`, t, `Подрядчик ${String((i % 9) + 1).padStart(2, '0')}`, `КП ${i}.xlsx`, at,
      stage[stages[i % stages.length]]('Смирнов Д. В.', at, 'Замечание')))
  }
  fdb.tender_proposal_files = rows
  window.__fakeFiles = { ...(window.__fakeFiles || {}), ...files }

  const role = params.get('kpRole')
  if (role) {
    window.__fakeRole = {
      role: role === 'super' ? 'admin' : role === 'engineer' ? 'engineer' : 'manager',
      isAdmin: role === 'super',
      isSuperAdmin: role === 'super',
      isEmployee: true,
      isContractor: false,
      isLoggedIn: true,
      canEdit: () => role !== 'viewer',
      user: { id: 'user-1', email: 'test@example.invalid' },
      canView: () => true,
      scopedObjectIds: [],
      userProfile: { full_name: 'Стендов Стенд Стендович' },
    }
  }
}

// ?docCheck=1 — «Заявки на проверку ДП/ДС» (/doc-check-requests): заявки во всех колонках доски, исполнители,
// сроки, метки, цвет, файл, одна в архиве и одна удалённая. ?docCheckLegacy=1 — колонок миграции 20261113 ещё нет
// (выборка с ними отвечает 42703, как PostgREST). Люди вымышленные.
// Миграция 20270216 (по умолчанию есть): история заявки — от «базы» (__fakeAfter, как триггеры: события и поля те же), снимок
// файлов сообщения — от «базы» по id, «прочитано» — функции doc_check_talk_state / _mark (у каждого пользователя своё,
// window.__fakeDb.doc_check_talk_reads), ответственный за ПСДЦ — экономист ОСП (user-4, user-5). ?dcNoChat=1 — миграции ещё нет
// (колонки psdc_responsible_id нет: история — от страницы, «прочитано» — в браузере, файлов в переписке нет).
// dcChatFiles=1 — у dcr-3 сообщение с файлом.
if (params.get('docCheck') === '1') {
  const fdb = window.__fakeDb
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10)
  fdb.employee_directory.push(
    { user_id: 'user-1', display_name: 'Стендов Стенд Стендович', full_name: 'Стендов Стенд Стендович', email: 't@example.invalid', role: 'lawyer' },
    { user_id: 'user-3', display_name: 'Юристова Мария Андреевна', full_name: 'Юристова Мария Андреевна', email: 'm@example.invalid', role: 'lawyer' },
    { user_id: 'user-4', display_name: 'Экономова Елена Сергеевна', full_name: 'Экономова Елена Сергеевна', email: 'ec@example.invalid', role: 'economist' },
    { user_id: 'user-5', display_name: 'Расчётов Роман Игоревич', full_name: 'Расчётов Роман Игоревич', email: 'rr@example.invalid', role: 'economist' },
  )
  for (const cp of fdb.counterparties.slice(0, 3)) cp.status = 'active'
  const obj = (id) => fdb.objects.find((o) => o.id === id)
  const cpOf = (id) => fdb.counterparties.find((c) => c.id === id)
  const embed = (row) => {
    row.objects = row.object_id ? { id: row.object_id, name: obj(row.object_id)?.name, status: obj(row.object_id)?.status } : null
    row.counterparties = row.counterparty_id ? { id: row.counterparty_id, name: cpOf(row.counterparty_id)?.name } : null
  }
  const req = (id, o) => ({
    id, object_id: 'obj-1', counterparty_id: 'cp-1', doc_type: 'ds', doc_number: null, doc_date: null, status: 'new',
    notes: null, sort_order: 1, deleted_at: null, created_at: '2026-10-20T09:00:00Z', updated_at: '2026-10-20T09:00:00Z',
    created_by_name: 'Стендов С. С.', assignee_ids: [], due_date: null, priority: null, color: null, labels: [],
    archived_at: null, email_link: null, manual_assignees: [], psdc_responsible_id: null, ...o,
  })
  fdb.doc_check_requests = [
    req('dcr-1', { doc_number: '1', assignee_ids: ['user-1'] }),
    req('dcr-2', { status: 'in_progress', doc_type: 'dp', counterparty_id: 'cp-2', object_id: 'obj-2', doc_number: 'СУ2-001',
      notes: 'нет ред. формата договора, запросили у юриста', due_date: day(-2), priority: 'high', color: 'red',
      labels: ['Переподписание'], assignee_ids: ['user-2', 'user-3'] }),
    req('dcr-3', { status: 'in_progress', counterparty_id: 'cp-3', doc_number: '3', sort_order: 2, due_date: day(5),
      labels: ['В бумажном виде'], email_link: 'https://mail.example.invalid/letter/3',
      assignee_ids: ['user-3'], manual_assignees: ['Сидорова Анна Павловна'] }),
    req('dcr-4', { status: 'done', doc_type: 'dp', doc_number: 'СУ2-004' }),
    // Исполнитель заблокирован: в справочнике сотрудников (employee_directory) его нет.
    req('dcr-5', { status: 'done', counterparty_id: 'cp-2', object_id: 'obj-2', doc_number: '5', sort_order: 2, assignee_ids: ['user-blocked'] }),
    req('dcr-6', { status: 'awaiting_scan', doc_type: 'dp', counterparty_id: 'cp-3', object_id: 'obj-2', doc_number: 'СУ2-006' }),
    // Статус вне справочника (в базе Яндекса с 20270202 невозможен — ограничение; осталась страховка доски): заявка не прячется.
    req('dcr-7', { status: 'legacy', doc_type: 'dp', doc_number: 'СУ2-007', color: 'yellow', labels: ['Переподписание'] }),
    req('dcr-8', { status: 'done', doc_type: 'dp', doc_number: 'СУ2-008', archived_at: '2026-10-25T10:00:00Z' }),
    req('dcr-9', { doc_number: '9', deleted_at: '2026-10-26T10:00:00Z' }),
  ]
  fdb.doc_check_requests.forEach(embed)
  // Постоянный номер заявки (ID, миграция 20270123) — по порядку как в миграции; ?dcNoNumber=1 — колонки ещё нет.
  fdb.doc_check_requests.forEach((r, i) => { r.request_number = i + 1 })
  fdb.doc_check_request_audit_log = []
  // dcRegistry=1 — документы «Реестра по договорам» из заявок (contracts.doc_check_request_id, 20270225/20270228): у dcr-2 (ДП) —
  // договор ID 2080, у dcr-1 (ДС) — ДС ID 2081 в «Удалённых»; dcr-3 в реестр не внесена — причина в «Истории».
  if (params.get('dcRegistry') === '1') {
    const o1 = obj('obj-2')
    const base = (over) => ({ record_type: 'dp', parent_contract_id: null, root_contract_id: null, status: 'new_request', contract_date: null,
      contract_amount: null, currency: 'RUB', created_at: '2026-11-20T09:00:00Z', tenders: null, contract_counterparties: [],
      counterparties: cpOf('cp-2'), counterparty_id: 'cp-2', object_id: 'obj-2', objects: { name: o1?.name, status: o1?.status }, ...over })
    fdb.contracts.push(
      base({ id: 'k-dcr-2', display_id: 2080, contract_number: 'СУ2-001', doc_check_request_id: 'dcr-2', deleted_at: null }),
      base({ id: 'k-dcr-1', display_id: 2081, record_type: 'ds_extra', parent_contract_id: 'k-dcr-2', root_contract_id: 'k-dcr-2',
        contract_number: '1', doc_check_request_id: 'dcr-1', deleted_at: '2026-11-21T09:00:00Z' }),
    )
    fdb.doc_check_request_audit_log.push({ id: 'dca-reg-1', request_id: 'dcr-3', event_type: 'registry_skipped', field_name: null,
      old_value: null, new_value: { reason: 'no_contract', candidates: 0 }, changed_at: '2026-11-24T09:00:00Z', changed_by_role: null,
      changed_by_name: 'Автоматически',
      description: 'В «Реестр по договорам» не внесена: договора с этим контрагентом на объекте в реестре нет — ДС внесёт юрист' })
  }
  // Файлы dcr-2: документ на проверку (без категории, как все прежние) и понятийное соглашение — своя категория (11.11.2026).
  fdb.s3_documents.push({ id: 'dcr-file-1', owner_type: 'doc_check_request', owner_id: 'dcr-2', file_name: 'ДП СУ2-001.pdf',
    s3_key: 'doc-check-requests/dcr-2/dp.pdf', size_bytes: 1024, created_at: '2026-10-21T09:00:00Z' })
  fdb.s3_documents.push({ id: 'dcr-file-2', owner_type: 'doc_check_request', owner_id: 'dcr-2', file_name: 'Понятийное соглашение СУ2.pdf',
    doc_category: 'doc_check_concept_agreement', s3_key: 'doc-check-requests/dcr-2/concept.pdf', size_bytes: 2048,
    created_at: '2026-10-21T09:05:00Z' })
  // Шаги заявки убраны со страницы 11.11.2026, таблица в базе осталась: строка здесь — чтобы проверить, что страница её не читает.
  fdb.doc_check_request_steps = [{ id: 'st-1', request_id: 'dcr-3', title: 'Сверить реквизиты', is_done: true, sort_order: 0,
    created_at: '2026-10-20T10:00:00Z' }]
  // Карточка заявки (миграция 20261124): обсуждение у dcr-3.
  fdb.doc_check_request_comments = [
    { id: 'cm-1', request_id: 'dcr-3', author_user_id: 'user-3', author_name: 'Юристова Мария Андреевна',
      body: 'Договор ушёл на подпись\nждём оригинал', created_at: '2026-10-21T09:30:00Z' },
    { id: 'cm-2', request_id: 'dcr-3', author_user_id: 'user-1', author_name: 'Стендов Стенд Стендович',
      body: 'Принято', created_at: '2026-10-21T10:05:00Z' },
  ]
  // dcComments=N — ещё сообщения у dcr-3 (карточки доски считаются постранично — ?maxRows).
  for (let n = 3; n <= 2 + Number(params.get('dcComments') || 0); n++) {
    fdb.doc_check_request_comments.push({ id: `cm-${n}`, request_id: 'dcr-3', author_user_id: 'user-3', author_name: 'Юристова Мария Андреевна',
      body: `Сообщение ${n}`, created_at: `2026-10-22T09:${String(n % 60).padStart(2, '0')}:00Z` })
  }
  // docCheckMany=N — ещё N заявок, большая часть в «Завершено», с примечанием и исполнителем: окно заявки не должно
  // перерисовывать всю доску (03.11: на сайте 844 заявки, окно открывалось с задержкой).
  for (let n = 1; n <= Number(params.get('docCheckMany') || 0); n++) {
    const status = n % 8 === 0 ? 'awaiting_scan' : n % 5 === 0 ? 'in_progress' : 'done'
    fdb.doc_check_requests.push(req(`dcr-many-${n}`, { status, sort_order: n, doc_number: String(n),
      counterparty_id: `cp-${(n % 3) + 1}`, object_id: n % 2 ? 'obj-1' : 'obj-2', notes: `ООО Подрядчик ${n % 40} / ДС № ${n}`,
      assignee_ids: n % 3 ? ['user-2'] : ['user-3'], manual_assignees: n % 4 ? [] : ['Сидорова Анна Павловна'],
      labels: n % 6 ? [] : ['Переподписание'], due_date: n % 7 ? null : day(n % 30) }))
  }
  // dcFolded=1 — заявки в сворачиваемых колонках: «Отмена заявки» — dcr-3 и dcr-6, «Нет визы ИВ» — dcr-1.
  if (params.get('dcFolded') === '1') {
    const move = (id, status, sort_order) => Object.assign(fdb.doc_check_requests.find((r) => r.id === id), { status, sort_order })
    move('dcr-3', 'cancelled', 2)
    move('dcr-6', 'cancelled', 1)
    move('dcr-1', 'no_iv_visa', 1)
  }
  // dcDates=1 — ДП из «Сводки» добавлены в разные дни; у самой старой — самый большой номер порядка своей колонки.
  if (params.get('dcDates') === '1') {
    const dated = (id, created_at, o) => Object.assign(fdb.doc_check_requests.find((r) => r.id === id), { created_at }, o)
    dated('dcr-2', '2026-10-23T09:00:00Z')
    dated('dcr-6', '2026-10-25T09:00:00Z')
    dated('dcr-7', '2026-09-30T09:00:00Z', { sort_order: 50 })
  }
  // dcSortDates=1 — в «В работе» три заявки, у которых свой порядок, новые сверху и старые сверху — три разных порядка
  // (кнопка порядка в шапке колонки): свой — dcr-10, dcr-3, dcr-2; по дате добавления — dcr-2 (23.10), dcr-10 (22.10), dcr-3 (20.10).
  if (params.get('dcSortDates') === '1') {
    Object.assign(fdb.doc_check_requests.find((r) => r.id === 'dcr-2'), { created_at: '2026-10-23T09:00:00Z' })
    const extra = req('dcr-10', { status: 'in_progress', counterparty_id: 'cp-2', doc_number: '10', sort_order: 3,
      created_at: '2026-10-22T09:00:00Z' })
    embed(extra)
    fdb.doc_check_requests.push(extra)
  }
  // dcCpSearch=1 — у контрагентов разные ИНН и постоянные номера (поиск контрагента в форме и фильтре — по названию, ИНН и №);
  // Подрядчик 03 — «Малые суммы», 04 — чёрный список, 05 — удалён: предлагаются, как во вкладке «Активные», только первые.
  // dcCpSearch=legacy — то же без колонки номера (миграция 20261225 не применена): номер считается по всему реестру.
  if (params.get('dcCpSearch')) {
    fdb.counterparties.forEach((c, i) => { c.counterparty_number = 200 + i; c.deleted_at = null })
    const cp = (id, o) => Object.assign(fdb.counterparties.find((c) => c.id === id), o)
    cp('cp-1', { inn: '7708203762', counterparty_number: 101 })
    cp('cp-2', { inn: '7701000012', counterparty_number: 12 })
    cp('cp-3', { inn: '501234567890', counterparty_number: 7, status: 'limited' })
    cp('cp-4', { inn: '7708999999', counterparty_number: 13, status: 'blacklist' })
    cp('cp-5', { inn: '7708555555', counterparty_number: 14, deleted_at: '2026-10-01T09:00:00Z' })
    cp('cp-6', { name: 'ООО «СУ-10 Монтаж»', inn: '7712000000' })
    if (params.get('dcCpSearch') === 'legacy') {
      for (const c of fdb.counterparties) delete c.counterparty_number
      window.__fakeMissingColumns = { ...(window.__fakeMissingColumns || {}), counterparties: ['counterparty_number'] }
    }
  }
  const ARCHIVED_TYPES = ['dp', 'ds', 'dp_conclusion']
  const CONCLUSION_TYPES = ['conclude_dp', 'conclude_sale', 'conclude_other']
  // Встраивание objects(...) / counterparties(...) после записи — как PostgREST (стенд встраивания не разбирает).
  // Дату добавления ставит база (значение колонки по умолчанию).
  window.__fakeTriggers = { ...(window.__fakeTriggers || {}),
    doc_check_requests: (row, old) => {
      // Архивный тип (ДП, ДС, «Заключение ДП») не присвоить никому и никак (doc_check_type_archived, 20270430); прежний тип,
      // присланный без изменений, — можно.
      if (ARCHIVED_TYPES.includes(row.doc_type) && row.doc_type !== old?.doc_type) {
        throw Object.assign(new Error('Этот тип документа — архивный, назначить его нельзя. Обновите страницу и выберите тип из нового списка'),
          { code: '23514', hint: 'doc_check_type_archived' })
      }
      row.created_at ??= new Date().toISOString()
      // Автора ставит база (doc_check_requests_write_guard, 20270102): при создании — вошедший (страница его не шлёт).
      if (!old) row.created_by = params.get('asUser') || 'user-1'
      // Номер ставит база (GENERATED ALWAYS AS IDENTITY) — следующий после наибольшего.
      if (!(window.__fakeMissingColumns?.doc_check_requests || []).includes('request_number')) {
        row.request_number ??= Math.max(0, ...fdb.doc_check_requests.map((r) => r.request_number || 0)) + 1
      }
      embed(row)
    },
    // Автора и время сообщения ставит база (триггер doc_check_request_comments_stamp): что прислал клиент — не важно. Файлы
    // сообщения (20270216) — снимок строки файла по id, как в базе: имя, размер и ключ из запроса не берутся.
    doc_check_request_comments: (row) => {
      row.author_user_id = params.get('asUser') || 'user-1'
      row.author_name = 'Тест'
      if (!chatMigration()) return
      row.attachments = (row.attachments || []).map((a) => fdb.s3_documents.find((d) => d.id === (typeof a === 'string' ? a : a?.id)))
        .filter(Boolean).map((d) => ({ id: d.id, file_name: d.file_name, mime_type: d.mime_type ?? null, size_bytes: d.size_bytes ?? null,
          sha256: d.sha256 ?? null, s3_key: d.s3_key }))
    } }
  // История заявки от «базы» (20270216) — как триггеры doc_check_requests_history, s3_documents_doc_check_history,
  // doc_check_request_comments_history: страница её больше не пишет.
  const chatMigration = () => !(window.__fakeMissingColumns?.doc_check_requests || []).includes('psdc_responsible_id')
  const HISTORY_FIELDS = ['object_id', 'counterparty_id', 'doc_type', 'doc_number', 'doc_date', 'notes', 'assignee_ids', 'manual_assignees',
    'email_link', 'due_date', 'priority', 'color', 'labels', 'created_at', 'created_by_name', 'psdc_responsible_id']
  const PART = (c) => (c === 'doc_check_concept_agreement' ? 'Понятийное соглашение' : c === 'doc_check_chat' ? 'Обсуждение'
    : c === 'doc_check_chat_moved' ? 'Из обсуждения' : 'Загружаемые документы')
  let historySeq = 0
  const history = (requestId, event_type, field_name, old_value, new_value, description) => {
    fdb.doc_check_request_audit_log.push({ id: `h-${++historySeq}`, request_id: requestId, event_type, field_name: field_name ?? null,
      old_value: old_value ?? null, new_value: new_value ?? null, description: description ?? null,
      changed_at: new Date(Date.now() + historySeq).toISOString(), changed_by_role: 'lawyer', changed_by_name: params.get('asName') || 'Тест' })
  }
  const fileJson = (d) => ({ id: d.id, file_name: d.file_name, category: d.doc_category ?? 'general', size_bytes: d.size_bytes ?? null })
  const prevAfter = window.__fakeAfter || {}
  window.__fakeAfter = { ...prevAfter,
    doc_check_requests: (op, row, old) => {
      prevAfter.doc_check_requests?.(op, row, old)
      if (!chatMigration() || op === 'delete') return
      if (op === 'insert') { history(row.id, 'created', null, null, null, 'Заявка создана'); return }
      if (row.status !== old.status) history(row.id, 'status_changed', 'status', old.status, row.status)
      if (!old.deleted_at && row.deleted_at) history(row.id, 'soft_deleted', null, null, null, 'Заявка удалена')
      if (old.deleted_at && !row.deleted_at) history(row.id, 'restored', null, null, null, 'Заявка восстановлена')
      if (!old.archived_at && row.archived_at) history(row.id, 'archived', null, null, null, 'Заявка отправлена в архив')
      if (old.archived_at && !row.archived_at) history(row.id, 'unarchived', null, null, null, 'Заявка возвращена из архива')
      for (const f of HISTORY_FIELDS) {
        if (f in row && JSON.stringify(row[f] ?? null) !== JSON.stringify(old[f] ?? null)) history(row.id, 'field_updated', f, old[f] ?? null, row[f] ?? null)
      }
    },
    s3_documents: (op, row, old) => {
      prevAfter.s3_documents?.(op, row, old)
      const d = row || old
      if (!chatMigration() || d.owner_type !== 'doc_check_request' || d.doc_category === 'doc_check_chat') return
      if (op === 'insert') history(d.owner_id, 'file_attached', 'file', null, fileJson(d), `${PART(d.doc_category)}: ${d.file_name}`)
      else if (op === 'delete') history(d.owner_id, 'file_removed', 'file', fileJson(d), null, `${PART(d.doc_category)}: ${d.file_name}`)
      else if (row.file_name !== old.file_name) history(d.owner_id, 'file_renamed', 'file', fileJson(old), fileJson(row), `${old.file_name} → ${row.file_name}`)
    },
    doc_check_request_comments: (op, row, old) => {
      prevAfter.doc_check_request_comments?.(op, row, old)
      if (!chatMigration() || op !== 'insert') return
      for (const a of row.attachments || []) {
        history(row.request_id, 'file_attached', 'file', null, { ...a, category: 'doc_check_chat', comment_id: row.id }, `Обсуждение: ${a.file_name}`)
      }
    },
  }
  // «Прочитано» — у каждого пользователя своё (asUser); первый вызов переносит отметки браузера, дальше ничего не меняет.
  const talkUser = () => params.get('asUser') || 'user-1'
  window.__fakeRpc = { ...(window.__fakeRpc || {}),
    doc_check_talk_state: ({ p_since, p_seen }) => {
      if (window.__fakeTalkError) return { data: null, error: window.__fakeTalkError }
      const store = (fdb.doc_check_talk_reads ||= {})
      const me = talkUser()
      store[me] ||= { since: Math.min(p_since ?? Date.now(), Date.now()), seen: { ...(p_seen || {}) } }
      return { data: { since: store[me].since, seen: { ...store[me].seen } }, error: null }
    },
    doc_check_talk_mark: ({ p_request, p_at }) => {
      const store = (fdb.doc_check_talk_reads ||= {})
      const me = talkUser()
      store[me] ||= { since: Date.now(), seen: {} }
      store[me].seen[p_request] = Math.max(store[me].seen[p_request] || 0, Math.min(p_at, Date.now()))
      return { data: store[me].seen[p_request], error: null }
    },
  }
  // dcTalkSince=<мс> — у вошедшего (asUser) отметки «прочитано» уже есть в «базе»: граница — эта, прочитанного нет.
  if (params.get('dcTalkSince') != null) {
    (fdb.doc_check_talk_reads ||= {})[talkUser()] = { since: Number(params.get('dcTalkSince')), seen: {} }
  }
  // dcChatFiles=1 — у dcr-3 сообщение коллеги с файлом (снимок в сообщении, строка файла — категории «обсуждение»).
  if (params.get('dcChatFiles') === '1') {
    fdb.s3_documents.push({ id: 'dcr-chat-1', owner_type: 'doc_check_request', owner_id: 'dcr-3', doc_category: 'doc_check_chat',
      file_name: 'Замечания юриста.pdf', mime_type: 'application/pdf', s3_key: 'doc-check-requests/dcr-3/remarks.pdf', size_bytes: 2048,
      created_at: '2026-10-21T09:29:00Z', uploaded_by: 'user-3', uploaded_by_name: 'Юристова Мария Андреевна' })
    fdb.doc_check_request_comments.push({ id: 'cm-file', request_id: 'dcr-3', author_user_id: 'user-3', author_name: 'Юристова Мария Андреевна',
      body: 'Замечания во вложении', created_at: '2026-10-21T09:31:00Z',
      attachments: [{ id: 'dcr-chat-1', file_name: 'Замечания юриста.pdf', mime_type: 'application/pdf', size_bytes: 2048, sha256: null,
        s3_key: 'doc-check-requests/dcr-3/remarks.pdf' }] })
    window.__fakeFiles = { ...(window.__fakeFiles || {}), 'doc-check-requests/dcr-3/remarks.pdf': 'data:application/pdf;base64,JVBERi0xLjQ=' }
  }
  // dcDpc=1 — «Заключение ДП» (19.11.2026: заявки на заключение ДП — карточки этой доски, doc_type 'dp_conclusion', миграция
  // 20270219): две в «Новых заявках» (перенесённые из прежнего раздела, с понятийным соглашением), получатель большого окна —
  // вошедший (dpRecipient=0 — нет), dpAlerts=N — у него N непрочитанных уведомлений. Уведомление о новой заявке на заключение
  // договора (три типа, 20270430) заводит «база» (как триггер doc_check_dp_conclusion_alert). Стенд кнопки реестра и окна — tests/tender/ui/dp-stand.jsx.
  if (params.get('dcDpc') === '1') {
    const top = Math.max(0, ...fdb.doc_check_requests.map((r) => r.request_number || 0))
    const dpc = [
      req('dcr-dpc-1', { doc_type: 'dp_conclusion', counterparty_id: null, sort_order: 5, created_by_name: 'Автор Заявки',
        notes: 'Новый подрядчик по монолиту\n\nПеренесена из «Заявки на заключение ДП» № 2', created_at: '2026-11-17T09:00:00Z' }),
      req('dcr-dpc-2', { doc_type: 'dp_conclusion', counterparty_id: 'cp-2', object_id: 'obj-2', sort_order: 6, created_by_name: 'Автор Заявки',
        created_at: '2026-11-18T09:00:00Z' }),
    ]
    dpc.forEach((r, i) => { embed(r); r.request_number = top + 1 + i })
    // dcDpcTender=1 — у dcr-dpc-2 указан тендер своего объекта (tender-2, № 199; колонка 20270221).
    if (params.get('dcDpcTender') === '1') dpc[1].tender_id = 'tender-2'
    fdb.doc_check_requests.push(...dpc)
    fdb.s3_documents.push({ id: 'dpc-file-1', owner_type: 'doc_check_request', owner_id: 'dcr-dpc-1', doc_category: 'doc_check_concept_agreement',
      file_name: 'Понятийка 2.pdf', s3_key: 'dp-requests/dcr-dpc-1/concept.pdf', size_bytes: 10, created_at: '2026-11-17T09:00:00Z' })
    const me = params.get('asUser') || 'user-1'
    fdb.dp_request_alert_recipients = params.get('dpRecipient') === '0' ? [] : [{ user_id: me, added_at: '2026-11-01T09:00:00Z' }]
    const alerts = new Map()
    const addAlert = (r) => alerts.set(r.id, {
      request_id: r.id, request_number: r.request_number ?? null, object_name: r.objects?.name ?? obj(r.object_id)?.name ?? null,
      contract_title: null, amount: null, responsible_name: null, responsible_role: null, reason: r.notes ?? null,
      created_by_name: r.created_by_name ?? null, alerted_at: new Date().toISOString(), doc_type: r.doc_type,
    })
    for (const r of dpc.slice(0, Number(params.get('dpAlerts') || 0))) addAlert(r)
    window.__dpAlerts = alerts
    window.__dpAcks = []
    window.__fakeRpc = { ...(window.__fakeRpc || {}),
      dp_request_my_alerts: () => ({ data: [...alerts.values()], error: null }),
      dp_request_alerts_ack: ({ p_requests: ids }) => {
        window.__dpAcks.push(ids)
        for (const id of ids) alerts.delete(id)
        return { data: ids.length, error: null }
      },
    }
    const before = window.__fakeTriggers.doc_check_requests
    window.__fakeTriggers.doc_check_requests = (row, old) => {
      before(row, old)
      if (!old && CONCLUSION_TYPES.includes(row.doc_type) && !row.deleted_at && fdb.dp_request_alert_recipients.some((x) => x.user_id === me)) addAlert(row)
    }
    if (params.get('dpFailUpload') === '1') {
      window.__fakeHold = ({ table, op }) => (table === 's3_documents' && op === 'insert' ? { error: { message: 'Хранилище не ответило' } } : {})
    }
    // Обязательное окно по заявкам (20270225, 20270426). dpAssigned=N — вошедший назначен исполнителем N заявок «Заключение ДП»:
    // первая — dcr-dpc-2 «В работе», договор реестра уже создан (ID 4321), вторая — dcr-dpc-1 в «Новых», договора нет.
    // dpWhy=повод:заявка[:ID договора],… — уведомления с любым поводом по любым заявкам стенда (после dpAssigned).
    // dpOldRows=1 — прежние функции (база раньше 20270426): повода и вида заявки в ответе нет. dpAssignMissing=1 — функций окна
    // ещё нет (база раньше 20270225). window.__addAssigned(заявка, повод, поля) — «база» завела уведомление, пока вкладка открыта.
    // dpAssignFail=1 — первый запрос уведомлений обрывается по сети; dpAckFail=1 — первое «прочитано» не записывается.
    // Вход заявки на заключение договора в «В работе» «база» отвечает договором реестра и записью в истории заявки (как триггер
    // doc_check_dp_conclusion_contract).
    const assignAlerts = new Map()
    const cpName = (r) => r.counterparties?.name ?? fdb.counterparties?.find((c) => c.id === r.counterparty_id)?.name ?? null
    const addAssigned = (r, extra) => {
      const row = {
        request_id: r.id, request_number: r.request_number ?? null, status: r.status, object_name: r.objects?.name ?? obj(r.object_id)?.name ?? null,
        counterparty_name: cpName(r), notes: r.notes ?? null, created_by_name: r.created_by_name ?? null, assigned_by_name: 'Начальникова Нина',
        contract_id: null, contract_display_id: null, alerted_at: '2026-11-23T09:00:00Z', reason: 'assignee', doc_type: r.doc_type, ...extra,
      }
      const key = `${r.id}|${row.reason}`
      if (params.get('dpOldRows') === '1') { delete row.reason; delete row.doc_type }
      assignAlerts.set(key, row)
    }
    const assignedN = Number(params.get('dpAssigned') || 0)
    if (assignedN >= 1) addAssigned(dpc[1], { status: 'in_progress', contract_id: 'ctr-dpc-2', contract_display_id: 4321 })
    if (assignedN >= 2) addAssigned(dpc[0], {})
    const requestById = (id) => fdb.doc_check_requests.find((r) => r.id === id)
    for (const item of (params.get('dpWhy') || '').split(',').filter(Boolean)) {
      const [reason, id, display] = item.split(':')
      addAssigned(requestById(id), { reason, ...(display ? { contract_id: `ctr-${id}`, contract_display_id: Number(display) } : {}) })
    }
    window.__addAssigned = (id, reason, extra) => addAssigned(requestById(id), { reason, ...extra })
    window.__assignAcks = []
    window.__assignCalls = 0
    window.__fakeRpc = { ...window.__fakeRpc,
      doc_check_assign_my_alerts: () => {
        window.__assignCalls++
        if (params.get('dpAssignMissing') === '1') {
          return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.doc_check_assign_my_alerts without parameters in the schema cache' } }
        }
        if (params.get('dpAssignFail') === '1' && window.__assignCalls === 1) return { data: null, error: { message: 'Failed to fetch' } }
        return { data: [...assignAlerts.values()], error: null }
      },
      doc_check_assign_alerts_ack: ({ p_requests: ids }) => {
        window.__assignAcks.push(ids)
        if (params.get('dpAckFail') === '1' && window.__assignAcks.length === 1) return { data: null, error: { message: 'Failed to fetch' } }
        for (const [key, row] of assignAlerts) if (ids.includes(row.request_id)) assignAlerts.delete(key)
        return { data: ids.length, error: null }
      },
    }
    let contractSeq = 9000
    const withContract = new Set()
    const afterDpc = window.__fakeAfter.doc_check_requests
    window.__fakeAfter.doc_check_requests = (op, row, old) => {
      afterDpc(op, row, old)
      if (op === 'delete' || ![...CONCLUSION_TYPES, 'dp_conclusion'].includes(row.doc_type) || row.deleted_at || row.status !== 'in_progress') return
      if (op === 'update' && old.status === 'in_progress') return
      if (withContract.has(row.id)) return
      withContract.add(row.id)
      ++contractSeq
      history(row.id, 'contract_created', null, null, { contract_id: `ctr-${contractSeq}`, display_id: contractSeq },
        `Договор создан в «Реестре по договорам»: ID ${contractSeq}`)
    }
  }
  // dcBadLink=1 — в базе не адрес (правка мимо страницы): ссылкой стать не должно.
  if (params.get('dcBadLink') === '1') fdb.doc_check_requests.find((r) => r.id === 'dcr-3').email_link = 'javascript:alert(1)'
  const card = ['email_link', 'manual_assignees']
  const noCardTables = () => {
    window.__fakeErrors = { ...(window.__fakeErrors || {}),
      doc_check_request_comments: { code: 'PGRST205', message: "Could not find the table 'public.doc_check_request_comments' in the schema cache" } }
  }
  // ?docCheckNoCard=1 — миграции 20261124 ещё нет, 20261113 есть.
  if (params.get('docCheckNoCard') === '1') {
    for (const r of fdb.doc_check_requests) for (const k of card) delete r[k]
    window.__fakeMissingColumns = { ...(window.__fakeMissingColumns || {}), doc_check_requests: card }
    noCardTables()
  }
  // ?dcNoChat=1 (и прежние базы) — миграции 20270216 ещё нет: колонки psdc_responsible_id нет.
  if (params.get('dcNoChat') === '1' || params.get('docCheckLegacy') === '1' || params.get('docCheckNoCard') === '1') {
    for (const r of fdb.doc_check_requests) delete r.psdc_responsible_id
    window.__fakeMissingColumns = { ...(window.__fakeMissingColumns || {}),
      doc_check_requests: [...(window.__fakeMissingColumns?.doc_check_requests || []), 'psdc_responsible_id'] }
  }
  // ?dcNoTender=1 — миграции 20270221 ещё нет: колонки tender_id (тендер «Заключения ДП») нет.
  if (params.get('dcNoTender') === '1') {
    for (const r of fdb.doc_check_requests) delete r.tender_id
    window.__fakeMissingColumns = { ...(window.__fakeMissingColumns || {}),
      doc_check_requests: [...(window.__fakeMissingColumns?.doc_check_requests || []), 'tender_id'] }
  }
  if (params.get('dcNoNumber') === '1' || params.get('docCheckLegacy') === '1' || params.get('docCheckNoCard') === '1') {
    for (const r of fdb.doc_check_requests) delete r.request_number
    window.__fakeMissingColumns = { ...(window.__fakeMissingColumns || {}),
      doc_check_requests: [...(window.__fakeMissingColumns?.doc_check_requests || []), 'request_number'] }
  }
  if (params.get('docCheckLegacy') === '1') {
    const board = ['assignee_ids', 'due_date', 'priority', 'color', 'labels', 'archived_at']
    for (const r of fdb.doc_check_requests) for (const k of [...board, ...card]) delete r[k]
    fdb.doc_check_requests = fdb.doc_check_requests.filter((r) => r.status !== 'legacy')
    window.__fakeMissingColumns = { ...(window.__fakeMissingColumns || {}),
      doc_check_requests: [...board, ...card, 'request_number', 'psdc_responsible_id'] }
    noCardTables()
  }
}

// «Сравнение КП» одним запросом — функция tender_compare_proposals (миграция 20261123): ответ как у базы — строки
// массивами полей, пометка «учтено» только при её колонках. ?compareRpc=0 — функции нет (база не обновлена):
// вкладка читает КП страницами.
if (params.get('compareRpc') !== '0') {
  window.__fakeRpc = {
    ...(window.__fakeRpc || {}),
    tender_compare_proposals({ p_tender }) {
      const missing = window.__fakeMissingColumns?.tender_counterparty_proposals || []
      const coverage = !missing.includes('covered_elsewhere') && !missing.includes('coverage_note')
      const rows = window.__fakeDb.tender_counterparty_proposals.filter((p) => p.tender_id === p_tender).map((p) => {
        const row = [p.id, p.counterparty_id, p.estimate_item_id, p.unit_price_materials, p.unit_price_works,
          p.total_materials, p.total_works, p.total_cost, p.proposal_date, p.created_at]
        return coverage ? [...row, p.covered_elsewhere ?? false, p.coverage_note ?? null] : row
      })
      // Ответ базы — JSON: строки не общие с «таблицей» стенда.
      return { data: JSON.parse(JSON.stringify({ coverage, rows })), error: null }
    },
  }
}

// ── Реестр контрагентов: постоянный номер и фильтры вместе (?route=/general/counterparties&cps=8&cpDivisions=1&cpFilters=1) ──
//            вид работ                  договор  учётки  прочее
//   cp-1     Монолитные, Кровельные     да       2
//   cp-2     Монолитные                 да                сайт
//   cp-3     Монолитные                          1
//   cp-4     Фасадные                   да       1
//   cp-5     Фасадные
//   cp-6     Клининг                    да                договор подразделения «Монолит»
//   cp-7     Кровельные                 да       1        чёрный список
//   cp-8     Фасадные                   да       1        удалён
// Номера — не по порядку названий. &cpBigNumbers=1 — четырёхзначные и больше; &cpNoNumbers=1 — колонки номера нет (база раньше миграции 20261225);
// &cpSiteRpc=missing — функции нет, =error — отказ сервера.
if (params.get('cpFilters') === '1') {
  const cps = window.__fakeDb.counterparties
  const WORK = ['Монолитные работы, Кровельные работы', 'Монолитные работы', 'Монолитные работы', 'Фасадные работы', 'Фасадные работы', 'Клининг', 'Кровельные работы', 'Фасадные работы']
  cps.forEach((cp, i) => {
    cp.work_type = WORK[i]
    if (params.get('cpNoNumbers') !== '1') cp.counterparty_number = params.get('cpBigNumbers') === '1' ? 1936 + i * 17011 : 100 - i * 3
  })
  cps[1].website = 'https://example.invalid/'
  cps[6].status = 'blacklist'
  cps[7].deleted_at = '2026-10-01T00:00:00Z'
  const contract = (id, counterparty_id, division = null) => ({ id, counterparty_id, division, record_type: 'dp', status: 'completed', signed_date: null, deleted_at: null })
  window.__fakeDb.contracts = [
    contract('fk-1', 'cp-1'), contract('fk-2', 'cp-2'), contract('fk-4', 'cp-4'), contract('fk-6', 'cp-6', 'monolith'),
    contract('fk-7', 'cp-7'), contract('fk-8', 'cp-8'),
  ]
  const accounts = [['cp-1', 2], ['cp-3', 1], ['cp-4', 1], ['cp-7', 1], ['cp-8', 1]]
  const site = params.get('cpSiteRpc')
  window.__fakeRpc = {
    ...(window.__fakeRpc || {}),
    counterparty_site_accounts: () => (site === 'missing'
      ? { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.counterparty_site_accounts' } }
      : site === 'error'
        ? { data: null, error: { code: '500', message: 'сбой' } }
        : { data: accounts.map(([counterparty_id, n]) => ({ counterparty_id, accounts: n })), error: null }),
  }
}

// restartBl=1 (06.11.2026) — статус «Перезапуск» и плашка «ЧС» в «Тендерах»: tender-2 (№ 199) перезапущен, срок процедуры
// прошёл (просрочкой не считается); участник cp-2 тендера tender-1 и победитель tender-5 (№ 196, «Завершен») — в чёрном списке.
if (params.get('restartBl') === '1') {
  const fdb = window.__fakeDb
  const t2 = fdb.tenders.find(t => t.id === 'tender-2')
  if (t2) Object.assign(t2, { status: 'Перезапуск', tender_end_date: '2026-09-05' })
  const cp2 = fdb.counterparties.find(c => c.id === 'cp-2')
  if (cp2) cp2.status = 'blacklist'
  for (const tc of fdb.tender_counterparties) {
    if (tc.counterparty_id === 'cp-2' && tc.counterparties) tc.counterparties = { ...tc.counterparties, status: 'blacklist' }
  }
  const t5 = fdb.tenders.find(t => t.id === 'tender-5')
  if (t5 && cp2) {
    t5.status = 'Завершен'
    t5.tender_winners = [{ counterparty_id: 'cp-2', scope_note: '', counterparties: { id: 'cp-2', name: cp2.name, status: 'blacklist' } }]
  }
}

// restartLink=1 (18.11.2026) — колонка tenders.restarted_by_tender_id есть (миграция 20270217): «Перезапуск» в «Основном
// строительстве» — окном выбора нового тендера. В примечании tender-7 (№ 194) — «Перезапуск тендера № 198» (tender-3): окно
// предлагает его первым. restartPair=1 — ещё и tender-4 (№ 197) «Перезапуск», заменён tender-1 (№ 200).
if (params.get('restartLink') === '1') {
  const fdb = window.__fakeDb
  for (const t of fdb.tenders) if (!('restarted_by_tender_id' in t)) t.restarted_by_tender_id = null
  const t7 = fdb.tenders.find(t => t.id === 'tender-7')
  if (t7) t7.notes = 'Перезапуск тендера № 198 по обновлённой РД'
  if (params.get('restartPair') === '1') {
    const t4 = fdb.tenders.find(t => t.id === 'tender-4')
    if (t4) Object.assign(t4, { status: 'Перезапуск', restarted_by_tender_id: 'tender-1' })
  }
  // Новый тендер (форма «Добавить новый тендер», 19.11.2026: перезапуск при создании): номер и колонку ссылки ставит база.
  window.__fakeTriggers.tenders = (row, old) => {
    if (old) return
    row.public_tender_number ??= Math.max(0, ...fdb.tenders.filter(t => t.tender_type !== 'materials').map(t => t.public_tender_number || 0)) + 1
    if (!('restarted_by_tender_id' in row)) row.restarted_by_tender_id = null
  }
}

// sharedLetter=1 — в app_settings уже сохранён общий шаблон письма ОС (tests/tender/letter-template.test.mjs).
if (params.get('sharedLetter') === '1') {
  window.__fakeDb.app_settings.push({
    key: 'tender_letter_template:construction',
    value: 'Общий шаблон. Тендер № {tender_number}, объект «{object_name}».\nВопросы — по телефону {employee_phone}.',
    updated_at: '2026-11-17T09:00:00.000Z',
  })
}

// screen=1 (08.12.2026) — экран тендера сотрудника (tests/tender/tender-screen.test.mjs): тендер tender-1 (№ 200) как в прототипе —
// окончание тендера через 2 дня (по Москве), ответственный с телефоном, объект с картой, этапы ВОР и плана затрат, тендерный
// пакет и файлы раздела, тендер на материалы, один отказ среди участников, три записи истории; tender-5 (№ 196) «Завершен» с
// победителем и сводной КП. Без параметра данные реестра остаются прежними (на них стоят остальные тесты).
//   screenCreated=0 — у tender-1 нет даты создания; screenNoMap=1 — у объекта нет ссылки на карту; screenNoAddr=1 — нет адреса;
//   screenFinal=1 — у tender-1 есть итоговая карточка документов с файлом; screenFinal=2 — с двумя файлами;
//   screenDone=1 — tender-1 «Завершен» (у него есть ВОР: в строке «Сравнение КП» видны и «Итоговый документ», и «+ Загрузить КП»);
//   screenSummary=<значение> — у tender-1 уже есть «ссылка на сводную КП» (прежнее значение реестра: путь, текст);
//   screenNoSection=1 — столбца tender_docs.section нет (миграция не применена);
//   screenAnlDocs=1 — у tender-1 есть карточка «Прочие документы» анализа (section = 'analysis').
if (params.get('screen') === '1') {
  const fdb = window.__fakeDb
  const moscowDay = (shift) => {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date())
    const get = (type) => Number(parts.find((p) => p.type === type).value)
    return new Date(Date.UTC(get('year'), get('month') - 1, get('day') + shift)).toISOString().slice(0, 10)
  }
  window.__moscowDay = moscowDay
  contacts[0].phone = '+7 701 000-00-01'
  if (params.get('screenNoMap') !== '1') objects[0].map_link = 'https://yandex.ru/maps/?text=%D0%90%D0%BB%D0%BC%D0%B0%D1%82%D1%8B'
  if (params.get('screenNoAddr') === '1') objects[0].address = null
  const t1 = fdb.tenders.find((t) => t.id === 'tender-1')
  Object.assign(t1, {
    status: 'Идет тендерная процедура',
    created_at: params.get('screenCreated') === '0' ? null : '2026-08-01T12:00:00Z',
    start_date: '2026-01-10', end_date: '2026-12-20', tender_end_date: moscowDay(2),
    tender_package_link: 'https://example.invalid/package-200',
    vor_status: 'in_progress', vor_end_date: '2026-08-25', vor_responsible: { id: 'ct-3', full_name: 'Сметова Елена Андреевна' }, vor_link: null,
    cost_plan_status: 'awaiting_kp', cost_plan_start_date: '2026-09-01', cost_plan_end_date: '2026-10-25',
    cost_plan_responsible: { id: 'ct-4', full_name: 'Экономова Ирина Петровна' }, cost_plan_link: null,
    summary_proposal_link: null,
    materials_tender: {
      id: 'mat-screen', status: 'В работе', materials_proposal_deadline: '2026-10-30', materials_proposal_link: 'https://example.invalid/kp-materials',
      responsible_contact: { full_name: 'Снабженцев Сергей Сергеевич' },
    },
  })
  const t5 = fdb.tenders.find((t) => t.id === 'tender-5')
  Object.assign(t5, {
    status: 'Завершен', tender_end_date: moscowDay(3), summary_proposal_link: 'https://example.invalid/summary-196',
    tender_winners: [{ counterparty_id: 'cp-1', scope_note: 'Корпус 1', counterparties: { id: 'cp-1', name: counterparties[0].name, status: 'active' } }],
  })
  const declined = fdb.tender_counterparties.find((tc) => tc.id === 'tc-2')
  if (declined) declined.status = 'declined'
  const doc = (id, category, name) => ({
    id, owner_type: 'tender', owner_id: 'tender-1', doc_category: category, file_name: name, s3_key: `tenders/tender-1/${id}-${name}`,
    created_at: '2026-08-02T09:00:00Z', uploaded_by_name: 'Архипов А. М.', size_bytes: 12000, mime_type: null,
  })
  fdb.s3_documents.push(
    doc('doc-pkg-1', 'tender_package', 'Тендерный пакет № 200.pdf'),
    doc('doc-rd-1', 'rd', '2026-200-АР.pdf'), doc('doc-rd-2', 'rd', '2026-200-КЖ.pdf'),
    // Ведомость — в двух версиях одного файла (version_group_id, миграция 20270307): текущая и прежняя, в счётчиках это один файл.
    { ...doc('doc-vor-0', 'vor_statement', 'ВОР Корпус 1 до правок.xlsx'), created_at: '2026-07-20T09:00:00Z', version_group_id: 'vg-vor-1' },
    { ...doc('doc-vor-1', 'vor_statement', 'ВОР Корпус 1.xlsx'), version_group_id: 'vg-vor-1' },
  )
  // Документы тендера: «Сводка по тендеру» — без раздела («Прочие»), ТЗ и График — по разделу (tender_docs.section, миграция 20270314),
  // БСМ пустой. screenFinal=1 — у незавершённого tender-1 есть итоговая карточка; у завершённого tender-5 она есть всегда.
  const card = (id, tender, title, extra = {}) => ({
    id, tender_id: tender, title, description: null, is_final: false, section: null, sort_order: 10, created_at: '2026-09-01T09:00:00Z',
    created_by_name: 'Архипов А. М.', tender_doc_links: [], ...extra,
  })
  fdb.tender_docs = [
    card('td-1', 'tender-1', 'Сводка по тендеру', {
      tender_doc_links: [{ id: 'tdl-sum', tender_doc_id: 'td-1', title: 'Сводка', url: 'https://example.invalid/summary-doc', sort_order: 0 }],
    }),
    card('td-tz', 'tender-1', 'Техническое задание', {
      section: 'tz', description: 'ТЗ на фасадные работы, ред. 2', sort_order: 20, created_at: '2026-08-29T09:00:00Z',
      tender_doc_links: [{ id: 'tdl-tz', tender_doc_id: 'td-tz', title: 'Папка ТЗ', url: 'https://example.invalid/tz', sort_order: 0 }],
    }),
    card('td-graph', 'tender-1', 'График выполнения работ', {
      section: 'schedule', description: 'Директивный график, ред. 1', sort_order: 30, created_at: '2026-09-02T09:00:00Z',
    }),
    card('td-final-5', 'tender-5', 'Итоговый документ (решение о выборе подрядчика)', { is_final: true, created_at: '2026-09-10T09:00:00Z' }),
  ]
  if (params.get('screenFinal') === '1' || params.get('screenFinal') === '2') {
    fdb.tender_docs.push(card('td-final-1', 'tender-1', 'Итоговый документ (решение о выборе подрядчика)', { is_final: true, created_at: '2026-09-05T09:00:00Z' }))
    fdb.s3_documents.push({
      id: 'doc-final-1', owner_type: 'tender', owner_id: 'td-final-1', doc_category: null, file_name: 'Протокол выбора подрядчика.pdf',
      s3_key: 'tenders/td-final-1/protokol.pdf', created_at: '2026-09-05T09:00:00Z', uploaded_by_name: 'Архипов А. М.', size_bytes: 244000, mime_type: null,
    })
    if (params.get('screenFinal') === '2') {
      fdb.s3_documents.push({
        id: 'doc-final-2', owner_type: 'tender', owner_id: 'td-final-1', doc_category: null, file_name: 'Протокол № 2.pdf',
        s3_key: 'tenders/td-final-1/protokol-2.pdf', created_at: '2026-09-06T09:00:00Z', uploaded_by_name: 'Архипов А. М.', size_bytes: 1200, mime_type: null,
      })
    }
  }
  if (params.get('screenAnlDocs') === '1') {
    fdb.tender_docs.push(card('td-anl', 'tender-1', 'Промежуточный расчёт монолита', {
      section: 'analysis', created_at: '2026-09-06T09:00:00Z',
      tender_doc_links: [{ id: 'tdl-anl', tender_doc_id: 'td-anl', title: 'Расчёт', url: 'https://example.invalid/calc', sort_order: 0 }],
    }))
  }
  if (params.get('screenDone') === '1') t1.status = 'Завершен'
  if (params.get('screenSummary')) t1.summary_proposal_link = params.get('screenSummary')
  // screenNoSection=1 — миграция раздела документов не применена: столбца tender_docs.section нет (выборка с ним отвечает 42703),
  // у карточек раздела нет — все они «Прочие».
  if (params.get('screenNoSection') === '1') {
    window.__fakeMissingColumns = { ...(window.__fakeMissingColumns || {}), tender_docs: ['section'] }
    for (const row of fdb.tender_docs) delete row.section
  }
  fdb.s3_documents.push(
    { id: 'doc-tz-1', owner_type: 'tender', owner_id: 'td-tz', doc_category: null, file_name: 'ТЗ фасад.pdf', s3_key: 'tenders/td-tz/tz-fasad.pdf',
      created_at: '2026-08-29T09:00:00Z', uploaded_by_name: 'Архипов А. М.', size_bytes: 120000, mime_type: null },
  )
  fdb.tender_audit_log = [
    { id: 3, tender_id: 'tender-1', event_type: 'field_updated', field_name: 'end_date', old_value: '2026-11-30', new_value: '2026-12-20', description: 'Изменено поле',
      changed_at: '2026-09-03T16:20:00Z', changed_by_name: 'Архипов А. М.', changed_by_role: 'employee' },
    { id: 2, tender_id: 'tender-1', event_type: 'status_changed', field_name: 'status', old_value: 'Подготовка ВОР', new_value: 'Идет тендерная процедура', description: 'Изменён статус',
      changed_at: '2026-09-01T13:00:00Z', changed_by_name: 'Архипов А. М.', changed_by_role: 'employee' },
    { id: 1, tender_id: 'tender-1', event_type: 'created', field_name: null, old_value: null, new_value: null, description: 'Тендер создан',
      changed_at: '2026-08-01T14:30:00Z', changed_by_name: 'Архипов А. М.', changed_by_role: 'employee' },
  ]
}

// ── Цены работ ВОР (миграция 20270315): tender_work_rates, tender_work_position_notes, tender_work_rate_log ──────────────────
// Триггеры базы подменены той же логикой (расчёт цены и суммы, версия строки, 40001 на чужую версию и на одновременное создание, 23514
// на отказ проверки, журнал); ключи work_key и unit_key создаёт «база» (normName и normUnit — их совпадение со SQL проверяет
// tests/supply/norm-name.test.mjs). Таблицы есть всегда и пусты; данные — по параметрам:
//   works=1       — у tender-p (гарантийный отдел, № 291) во вкладке «ВОР» два ВОР с работами: «ОВ» и «ВК»; одинаковые работы разных ВОР
//                   (с другим написанием и «м2» / «м²») собираются в одну строку, у работы с разной ед. изм. — своя строка, у одной работы
//                   нет объёма; строки материалов в расценку работ не попадают;
//   worksPriced=1 — (с works=1) цены, комментарий, документ (ссылка и файл) и журнал уже есть; worksMissingDoc=1 — ещё и документ-файл,
//                   которого нет в s3_documents;
//   worksImport=1 — (с works=1) работа «Огрунтовка основания» (1000 м2) с ценой из импорта 12,345 (цена 12,35, сумма 12 345,00);
// Чужая правка и одновременное создание проверяет work-pricing.test.mjs: строку меняют прямо в window.__fakeDb (+ __fakeTouch), как
// коллега в другом окне, а триггер отвечает 40001.
{
  const fdb = window.__fakeDb
  const wparams = new URLSearchParams(window.location.search)
  const roundTo2 = (v) => Math.round((v + Number.EPSILON) * 100) / 100
  const reject = (code, hint, message) => Object.assign(new Error(message), { code, hint })
  fdb.tender_work_rates ||= []
  fdb.tender_work_position_notes ||= []
  fdb.tender_work_rate_log ||= []
  window.__fakeTriggers ||= {}
  window.__fakeGenerated ||= {}
  window.__fakeAfter ||= {}
  const keysOf = (r) => ({ work_key: normName(r.work_name), unit_key: normUnit(r.unit) })
  window.__fakeGenerated.tender_work_rates = keysOf
  window.__fakeGenerated.tender_work_position_notes = keysOf
  // DEFAULT 1 у row_version: вставка без ключа — версия 1 (так PostgREST отличает «ключа нет» от явного null — «новая позиция»).
  window.__fakeDefaults = { ...(window.__fakeDefaults || {}), tender_work_rates: { row_version: 1 }, tender_work_position_notes: { row_version: 1 } }
  const samePosition = (a, b) => a.tender_id === b.tender_id && a.work_key === b.work_key && a.unit_key === b.unit_key

  // tender_work_rates_compute: вычисляемые поля — всегда функция способа ввода, значения и объёма; версия и одновременное создание.
  window.__fakeTriggers.tender_work_rates = (row, old) => {
    if (old) {
      if (row.row_version !== old.row_version) throw reject('40001', 'row_version', 'Строку изменили — обновите данные')
      if (row.tender_id !== old.tender_id || row.estimate_name !== old.estimate_name) throw reject('23514', 'work_key', 'Цену работы нельзя перенести на другой тендер или другой ВОР')
      row.work_name = old.work_name
      row.unit = old.unit
      row.id = old.id
      row.created_at = old.created_at
      if (row.price_input === old.price_input && row.input_value === old.input_value && row.volume_at_input === old.volume_at_input && row.work_price === old.work_price) {
        Object.assign(row, { work_price: old.work_price, work_price_exact: old.work_price_exact, work_total: old.work_total,
          row_version: old.row_version, updated_by: old.updated_by, updated_at: old.updated_at })
        return
      }
      row.row_version = old.row_version + 1
    } else {
      const found = fdb.tender_work_rates.some((r) => r.estimate_name === row.estimate_name && samePosition(r, row))
      if (row.row_version == null || row.row_version < 1) {
        if (found) throw reject('40001', 'row_version', 'Позицию уже создал другой сотрудник — обновите данные')
        row.row_version = 1
      } else if (found) {
        throw reject('23505', null, 'duplicate key value violates unique constraint')
      }
    }
    row.updated_by = 'user-1'
    if (!['unit', 'total', 'import'].includes(row.price_input)) throw reject('23514', 'work_value', 'Цену задаёт значение ввода (input_value) и способ ввода (price_input)')
    if (!(row.input_value > 0)) throw reject('23514', 'work_value', 'Цена и сумма должны быть больше нуля')
    let exact
    let total
    if (row.price_input === 'total') {
      if (!(row.volume_at_input > 0)) throw reject('23514', 'work_volume', 'Сумму можно ввести только у позиции с объёмом')
      total = roundTo2(row.input_value)
      exact = total / row.volume_at_input
    } else {
      exact = row.input_value
      total = row.volume_at_input > 0 ? roundTo2(exact * row.volume_at_input) : null
    }
    const price = roundTo2(exact)
    if (!(price > 0)) throw reject('23514', 'work_value', 'Цена за единицу выходит меньше копейки')
    // Запись одной work_price — отказ: цену задаёт значение ввода. Устаревшая (равная сохранённой цене строки) не мешает: правка по id
    // передаёт все поля, а upsert существующей позиции — тоже. Цена, не равная ни вычисленной, ни сохранённой, — отказ.
    if (row.work_price != null && row.work_price !== price && !(old && row.work_price === old.work_price)) {
      throw reject('23514', 'work_value', 'Цену задаёт значение ввода (input_value) и способ ввода (price_input)')
    }
    Object.assign(row, { work_price: price, work_price_exact: exact, work_total: total })
  }
  // tender_work_rates_log: пишет только триггер, когда что-то изменилось.
  let logSeq = fdb.tender_work_rate_log.length
  window.__fakeAfter.tender_work_rates = (op, row, old) => {
    if (op === 'update' && ['work_price', 'work_price_exact', 'work_total', 'price_input', 'input_value', 'volume_at_input'].every((k) => row[k] === old[k])) return
    const at = op === 'delete' ? old : row
    logSeq += 1
    fdb.tender_work_rate_log.push({
      id: logSeq, tender_id: at.tender_id, rate_id: at.id, op, estimate_name: at.estimate_name, work_name: at.work_name, unit: at.unit,
      old_price: op === 'insert' ? null : old.work_price, new_price: op === 'delete' ? null : row.work_price,
      old_price_exact: op === 'insert' ? null : old.work_price_exact, new_price_exact: op === 'delete' ? null : row.work_price_exact,
      old_total: op === 'insert' ? null : old.work_total, new_total: op === 'delete' ? null : row.work_total,
      old_input: op === 'insert' ? null : old.price_input, new_input: op === 'delete' ? null : row.price_input,
      input_value: op === 'delete' ? null : row.input_value, volume_at_input: op === 'delete' ? null : row.volume_at_input,
      changed_by: 'user-1', changed_by_name: 'Тест', changed_at: new Date(Date.now() + logSeq).toISOString(),
    })
  }
  // tender_work_position_notes_touch: версия, одновременное создание, повтор тех же значений ничего не меняет.
  window.__fakeTriggers.tender_work_position_notes = (row, old) => {
    row.comment = String(row.comment ?? '').trim() || null
    row.url = String(row.url ?? '').trim() || null
    if (old) {
      if (row.row_version !== old.row_version) throw reject('40001', 'row_version', 'Строку изменили — обновите данные')
      row.work_name = old.work_name
      row.unit = old.unit
      row.id = old.id
      row.created_at = old.created_at
      if (row.comment === old.comment && row.url === old.url && (row.s3_document_id || null) === (old.s3_document_id || null)) {
        Object.assign(row, { row_version: old.row_version, updated_by: old.updated_by, updated_at: old.updated_at })
        return
      }
      row.row_version += 1
    } else {
      const found = fdb.tender_work_position_notes.some((r) => samePosition(r, row))
      if (row.row_version == null || row.row_version < 1) {
        if (found) throw reject('40001', 'row_version', 'Позицию уже создал другой сотрудник — обновите данные')
        row.row_version = 1
      } else if (found) {
        throw reject('23505', null, 'duplicate key value violates unique constraint')
      }
    }
    row.s3_document_id ||= null
    // Внешний ключ на s3_documents: файла нет (удалён) — 23503.
    if (row.s3_document_id && !fdb.s3_documents.some((d) => d.id === row.s3_document_id)) {
      throw reject('23503', null, 'insert or update on table "tender_work_position_notes" violates foreign key constraint "tender_work_position_notes_s3_document_id_fkey"')
    }
    row.updated_by = 'user-1'
  }

  // Файл документа удалён — у заметок поле s3_document_id обнуляется само (ON DELETE SET NULL), строка получает новую версию.
  const afterDoc = window.__fakeAfter.s3_documents
  window.__fakeAfter.s3_documents = (op, row, old) => {
    afterDoc?.(op, row, old)
    if (op !== 'delete') return
    for (const n of fdb.tender_work_position_notes) {
      if (n.s3_document_id === old.id) Object.assign(n, { s3_document_id: null, row_version: n.row_version + 1, updated_at: new Date().toISOString() })
    }
  }

  if (wparams.get('works') === '1') {
    // ВОР «ОВ» и «ВК» тендера tender-p. Код «Р» — работа; «мат.» — материал (в расценку работ не входит).
    const work = (doc, n, name, unit, volume) => ({
      id: `wk-${doc}-${n}`, tender_id: 'tender-p', estimate_name: doc, row_number: n, code: 'Р', cost_name: name, unit, work_volume: volume,
      material_consumption: null, is_section: false, outline_level: 1,
    })
    fdb.tender_estimate_items.push(
      { id: 'wk-ov-s', tender_id: 'tender-p', estimate_name: 'ОВ', row_number: 1, code: null, cost_name: 'Раздел 1', unit: null, work_volume: null, material_consumption: null, is_section: true, outline_level: 0 },
      work('ОВ', 2, 'Монтаж  откосов', 'м2', 10),
      work('ОВ', 3, 'Устройство утепления стен', 'м2', 42),
      work('ОВ', 4, 'Герметизация швов', 'м', 3),
      work('ОВ', 5, 'Монтаж откосов', 'пог. м', 8),
      work('ОВ', 6, 'Пусконаладочные работы', 'компл', null),
      { id: 'wk-ov-m', tender_id: 'tender-p', estimate_name: 'ОВ', row_number: 7, code: 'мат.', cost_name: 'Утеплитель минераловатный', unit: 'м3', work_volume: null, material_consumption: 12, is_section: false, outline_level: 1 },
      work('ВК', 1, 'монтаж откосов', 'м²', 5),
      work('ВК', 2, 'Герметизация швов', 'м', 4),
      work('ВК', 3, 'Прокладка кабельной трассы', 'м', 7.5),
    )
    // worksThree=1 — «монтаж откосов» есть и в третьем ВОР «ПТ» (строка из трёх ВОР: ВК, ОВ, ПТ).
    if (wparams.get('worksThree') === '1') fdb.tender_estimate_items.push(work('ПТ', 1, 'монтаж откосов', 'м2', 4))
    // worksImport=1 — в ОВ работа «Огрунтовка основания» (1000 м2) с ценой из импорта 12,345 (цена 12,35, сумма 12 345,00).
    if (wparams.get('worksImport') === '1') {
      fdb.tender_estimate_items.push(work('ОВ', 9, 'Огрунтовка основания', 'м2', 1000))
      fdb.tender_work_rates.push({
        id: 'wr-imp', tender_id: 'tender-p', estimate_name: 'ОВ', work_name: 'Огрунтовка основания', unit: 'м2', ...keysOf({ work_name: 'Огрунтовка основания', unit: 'м2' }),
        price_input: 'import', input_value: 12.345, volume_at_input: 1000, work_price: 12.35, work_price_exact: 12.345, work_total: 12345, row_version: 1, updated_by: 'user-2',
        created_at: '2026-12-01T09:00:00Z', updated_at: '2026-12-01T09:00:00Z',
      })
    }
    // worksOddName=1 — в ОВ работа с «"», «,», скобками и «\\» в наименовании; у неё цена и журнал (в том числе прежней, удалённой строки).
    if (wparams.get('worksOddName') === '1') {
      const odd = 'Устройство гидроизоляции "Техноэласт" (2 слоя), \\ узел'
      fdb.tender_estimate_items.push(work('ОВ', 8, odd, 'м2', 5))
      fdb.tender_work_rates.push({
        id: 'wr-odd', tender_id: 'tender-p', estimate_name: 'ОВ', work_name: odd, unit: 'м2', ...keysOf({ work_name: odd, unit: 'м2' }), price_input: 'unit', input_value: 500, volume_at_input: 5,
        work_price: 500, work_price_exact: 500, work_total: 2500, row_version: 1, updated_by: 'user-2', created_at: '2026-12-01T09:00:00Z', updated_at: '2026-12-01T09:00:00Z',
      })
      const log = (id, rate, op, extra) => ({ id, tender_id: 'tender-p', rate_id: rate, op, estimate_name: 'ОВ', work_name: odd, unit: 'м2', old_price: null, new_price: null, old_total: null, new_total: null,
        old_input: null, new_input: null, input_value: null, volume_at_input: null, changed_by: 'user-2', changed_by_name: 'Сметов С. С.', changed_at: `2026-12-01T09:0${id - 100}:00Z`, ...extra })
      fdb.tender_work_rate_log.push(
        log(101, 'wr-old', 'insert', { new_price: 400, new_total: 2000, new_input: 'unit', input_value: 400, volume_at_input: 5 }),
        log(102, 'wr-old', 'delete', { old_price: 400, old_total: 2000, old_input: 'unit' }),
        log(103, 'wr-odd', 'insert', { new_price: 500, new_total: 2500, new_input: 'unit', input_value: 500, volume_at_input: 5 }),
      )
    }
    if (wparams.get('worksPriced') === '1') {
      const rate = (id, doc, name, unit, mode, value, volume, extra = {}) => {
        const row = { id, tender_id: 'tender-p', estimate_name: doc, work_name: name, unit, ...keysOf({ work_name: name, unit }), price_input: mode, input_value: value, volume_at_input: volume,
          row_version: 1, updated_by: 'user-2', created_at: '2026-12-01T09:00:00Z', ...extra }
        const exact = mode === 'total' ? value / volume : value
        Object.assign(row, { work_price: roundTo2(exact), work_price_exact: exact, work_total: mode === 'total' ? roundTo2(value) : volume > 0 ? roundTo2(exact * volume) : null,
          updated_at: extra.updated_at || '2026-12-01T09:00:00Z' })
        return row
      }
      fdb.tender_work_rates.push(
        rate('wr-1', 'ОВ', 'Устройство утепления стен', 'м2', 'unit', 1190.48, 42),
        rate('wr-2', 'ОВ', 'Герметизация швов', 'м', 'total', 1000, 3, { row_version: 2 }),
        rate('wr-orphan', 'ОВ', 'Демонтаж старых откосов', 'м2', 'unit', 300, null),
      )
      fdb.tender_work_position_notes.push(
        { id: 'wn-1', tender_id: 'tender-p', work_name: 'Устройство утепления стен', unit: 'м2', ...keysOf({ work_name: 'Устройство утепления стен', unit: 'м2' }),
          comment: 'Цена по КП подрядчика от 01.12', url: 'https://disk.example.ru/d/kp-utep', s3_document_id: null, row_version: 1, updated_by: 'user-2',
          created_at: '2026-12-01T09:05:00Z', updated_at: '2026-12-01T09:05:00Z' },
        { id: 'wn-2', tender_id: 'tender-p', work_name: 'Герметизация швов', unit: 'м', ...keysOf({ work_name: 'Герметизация швов', unit: 'м' }),
          comment: null, url: null, s3_document_id: 'doc-work-1', row_version: 1, updated_by: 'user-2',
          created_at: '2026-12-01T09:06:00Z', updated_at: '2026-12-01T09:06:00Z' },
      )
      fdb.s3_documents.push({
        id: 'doc-work-1', owner_type: 'tender', owner_id: 'tender-p', doc_category: 'work_doc', file_name: 'КП на герметизацию.pdf',
        s3_key: 'tenders/tender-p/work-doc-1.pdf', created_at: '2026-12-01T09:06:00Z', uploaded_by_name: 'Сметов С. С.', size_bytes: 20000, mime_type: 'application/pdf',
      })
      // worksMissingDoc=1 — у прокладки кабеля документ — файл, которого в s3_documents нет (удалён, нет прав на строку): панель не должна
      // спрашивать о нём без конца.
      if (wparams.get('worksMissingDoc') === '1') {
        fdb.tender_work_position_notes.push({
          id: 'wn-gone', tender_id: 'tender-p', work_name: 'Прокладка кабельной трассы', unit: 'м', ...keysOf({ work_name: 'Прокладка кабельной трассы', unit: 'м' }),
          comment: null, url: null, s3_document_id: 'doc-gone', row_version: 1, updated_by: 'user-2', created_at: '2026-12-01T09:07:00Z', updated_at: '2026-12-01T09:07:00Z',
        })
      }
      // Содержимое файла документа (хранилище стенда отдаёт его по ссылке на скачивание).
      window.__fakeFiles = { ...(window.__fakeFiles || {}), 'tenders/tender-p/work-doc-1.pdf': 'data:application/pdf;base64,JVBERi0xLjQKJSVFT0YK' }
      // Журнал: цена утепления поставлена вводом 1000 за единицу, затем поменяна на 1190,48.
      fdb.tender_work_rate_log.push(
        { id: 1, tender_id: 'tender-p', rate_id: 'wr-1', op: 'insert', estimate_name: 'ОВ', work_name: 'Устройство утепления стен', unit: 'м2', old_price: null, new_price: 1000, old_total: null, new_total: 42000,
          old_input: null, new_input: 'unit', input_value: 1000, volume_at_input: 42, changed_by: 'user-2', changed_by_name: 'Сметов С. С.', changed_at: '2026-11-30T09:00:00Z' },
        { id: 2, tender_id: 'tender-p', rate_id: 'wr-1', op: 'update', estimate_name: 'ОВ', work_name: 'Устройство утепления стен', unit: 'м2', old_price: 1000, new_price: 1190.48, old_total: 42000, new_total: 50000.16,
          old_input: 'unit', new_input: 'unit', input_value: 1190.48, volume_at_input: 42, changed_by: 'user-2', changed_by_name: 'Сметов С. С.', changed_at: '2026-12-01T09:00:00Z' },
      )
      logSeq = 2
    }
  }
}
