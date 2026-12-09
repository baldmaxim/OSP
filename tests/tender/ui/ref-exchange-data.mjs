// Вымышленные данные стенда «Администрирование» → «Обмен справочников» (ref-exchange-stand.js) и теста tests/tender/admin-ref-exchange.test.mjs:
// одни и те же значения нужны и «базе» в браузере, и книге, которую тест собирает для загрузки. Реальных организаций, людей и объектов здесь нет.
export const U = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

export const CP = { alfa: U(1), beta: U(2), gamma: U(3) }
export const OB = { b1: U(11), b2: U(12) }
export const TD = { t1: U(21), t2: U(22) }
export const WT = { roof: U(31), finish: U(32) }

export const COUNTERPARTIES = [
  { id: CP.alfa, name: 'ООО «Альфа-Снаб»', inn: '5001000001', kpp: '500101001', legal_address: 'г. Тестоград, ул. Парковая, 1', actual_address: null, website: null, department: 'Основное строительство', work_type: 'Кровля', status: 'active', vat_rate: 22, vat_exempt: false, notes: null, deleted_at: null },
  { id: CP.beta, name: 'ООО «Бета-Монтаж»', inn: '5002000002', kpp: null, legal_address: null, actual_address: null, website: null, department: null, work_type: null, status: 'active', vat_rate: null, vat_exempt: true, notes: 'Пример', deleted_at: null },
  { id: CP.gamma, name: 'ООО «Гамма-Строй»', inn: '5003000003', kpp: null, legal_address: null, actual_address: null, website: null, department: null, work_type: null, status: 'active', vat_rate: null, vat_exempt: false, notes: null, deleted_at: '2026-03-01T00:00:00Z' },
]

export const OBJECTS = [
  { id: OB.b1, name: 'ЖК Берёзка 1', address: 'г. Тестоград, ул. Парковая, 5', status: 'main_construction', description: null, developer: 'ООО «Застройщик»', design: null, planned_start_date: '2026-03-01', planned_end_date: '2028-12-31', budget: '1500000000.00', total_area: 54000.5, email: null, map_link: null, latitude: null, longitude: null },
  { id: OB.b2, name: 'ЖК Берёзка 2', address: 'г. Тестоград, ул. Парковая, 7', status: 'warranty_service', description: null, developer: null, design: null, planned_start_date: null, planned_end_date: null, budget: null, total_area: null, email: null, map_link: null, latitude: null, longitude: null },
]

export const TENDERS = [
  { id: TD.t1, public_tender_number: 2401, work_description: 'Монтаж трубопроводов корпуса 1', object_id: OB.b1, tender_type: 'main', deleted_at: null },
  { id: TD.t2, public_tender_number: 2402, work_description: 'Отделочные работы корпуса 2', object_id: OB.b2, tender_type: 'main', deleted_at: null },
]

export const WORK_TYPES = [
  { id: WT.roof, name: 'Кровля' },
  { id: WT.finish, name: 'Отделочные работы' },
]

export const KP_RATES = [
  { id: U(101), item_type: 'material', item_name: 'Труба стальная 57х3,5', unit: 'м', price: 1250.5, counterparty_id: CP.alfa, object_id: OB.b1, tender_id: null, rate_date: '2026-10-05', doc_url: 'https://example.com/kp/101', s3_document_id: null, note: 'С доставкой' },
  { id: U(102), item_type: 'work', item_name: 'Монтаж трубопровода', unit: 'м', price: 480, counterparty_id: CP.beta, object_id: null, tender_id: TD.t1, rate_date: '2026-10-12', doc_url: null, s3_document_id: null, note: null },
]

export const SUPPLY_ROWS = [
  { id: 'a'.repeat(32), source_type: 'supply_import', source_name: 'СУ-10', item_name: 'Кабель ВВГнг(А)-LS 3х2,5', unit: 'м', price: 95.5, object_id: OB.b1, object_label: null, tender_id: TD.t1, tender_label: null, rate_date: '2026-10-04T21:00:00+00:00', contractor_label: null, doc_number: '101', order_number: null, source_file: null, invoice_url: null, object_name: 'ЖК Берёзка 1', tender_desc: 'Монтаж трубопроводов корпуса 1' },
  // Цена тендера в представлении реестра: обмен её не трогает.
  { id: 'b'.repeat(32), source_type: 'tender', source_name: 'Тендер', item_name: 'Труба ПНД', unit: 'м', price: 60, object_id: null, object_label: null, tender_id: TD.t2, tender_label: null, rate_date: '2026-10-05T21:00:00+00:00', contractor_label: null, doc_number: null, order_number: null, source_file: null, invoice_url: null, object_name: null, tender_desc: null },
]

export const IMP = { a: U(901), b: U(902), c: U(903) }
export const DOC = { a: U(951), c: U(953) }
export const BOOK_KEY = 'general/imp/кп-ноябрь.xlsx'
