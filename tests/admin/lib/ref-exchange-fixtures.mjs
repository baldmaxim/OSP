// Вымышленные данные для тестов обмена справочников (tests/admin/ref-exchange-*.test.mjs): справочники ссылок и текущие строки
// справочников «как прочитаны из базы». Реальных организаций, объектов и тендеров здесь нет.
import * as XLSX from 'xlsx'

export { XLSX }
export const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
export const TODAY = '2026-12-09'

// Подрядчики: 3 — удалён, 4 и 5 — дубль ИНН (разные названия), 6 — без ИНН.
export const CP = {
  alfa: uid(1), beta: uid(2), gamma: uid(3), delta: uid(4), deltaPlus: uid(5), noInn: uid(6),
}
export const OB = { b1: uid(11), b2: uid(12), romashka: uid(13) }
export const TD = { t1: uid(21), t2: uid(22), noNumber: uid(23), gone: uid(24) }
export const WT = { roof: uid(31), finish: uid(32), electric: uid(33) }

export const REFS = {
  counterparties: [
    { id: CP.alfa, name: 'ООО «Альфа-Снаб»', inn: '5001000001', deleted_at: null },
    { id: CP.beta, name: 'ООО «Бета-Монтаж»', inn: '5002000002', deleted_at: null },
    { id: CP.gamma, name: 'ООО «Гамма-Строй»', inn: '5003000003', deleted_at: '2026-03-01T00:00:00Z' },
    { id: CP.delta, name: 'ООО «Дельта»', inn: '5004000004', deleted_at: null },
    { id: CP.deltaPlus, name: 'ООО «Дельта Плюс»', inn: '5004000004', deleted_at: null },
    { id: CP.noInn, name: 'ИП Эпсилонов', inn: null, deleted_at: null },
  ],
  objects: [
    { id: OB.b1, name: 'ЖК Берёзка 1' },
    { id: OB.b2, name: 'ЖК Берёзка 2' },
    { id: OB.romashka, name: 'Корпус Ромашка' },
  ],
  tenders: [
    { id: TD.t1, public_tender_number: 9001, work_description: 'Отделка корпуса 1', object_id: OB.b1, tender_type: 'main' },
    { id: TD.t2, public_tender_number: 9002, work_description: 'Кровля корпуса 2', object_id: OB.b2, tender_type: 'main' },
    { id: TD.noNumber, public_tender_number: null, work_description: 'Благоустройство двора', object_id: OB.b1, tender_type: 'main' },
    // удалён: в подписях выгрузки и неизменённых ячейках остаётся, а распознаваться и выбираться не должен
    { id: TD.gone, public_tender_number: 9003, work_description: 'Снесённый тендер', object_id: OB.romashka, tender_type: 'main', deleted_at: '2026-05-01T00:00:00Z' },
  ],
  workTypes: [
    { id: WT.roof, name: 'Кровельные работы' },
    { id: WT.finish, name: 'Фасадные работы' },
    { id: WT.electric, name: 'Электромонтаж' },
  ],
}

// Цены КП: строки 3–9 — трудные места круга «выгрузка → загрузка».
export const KP_CURRENT = [
  { id: uid(101), item_type: 'material', item_name: 'Плитка керамическая', unit: 'м2', price: 1250.5, counterparty_id: CP.alfa, object_id: OB.b1, tender_id: TD.t1, rate_date: '2026-10-05', doc_url: 'https://example.com/kp/1', s3_document_id: null, note: 'С доставкой' },
  // ненормализованные значения: двойные пробелы, пробелы по краям, перенос строки в примечании
  { id: uid(102), item_type: 'work', item_name: '  Укладка   плитки ', unit: ' м2 ', price: 480, counterparty_id: CP.beta, object_id: null, tender_id: null, rate_date: '2026-10-06', doc_url: null, s3_document_id: null, note: 'Цена\n  с работой  ' },
  // удалённый подрядчик
  { id: uid(103), item_type: 'material', item_name: 'Клей плиточный', unit: 'меш', price: 390, counterparty_id: CP.gamma, object_id: OB.b1, tender_id: null, rate_date: '2026-09-01', doc_url: null, s3_document_id: null, note: null },
  // подрядчик с дублем ИНН
  { id: uid(104), item_type: 'material', item_name: 'Грунтовка', unit: 'л', price: 75.25, counterparty_id: CP.deltaPlus, object_id: null, tender_id: null, rate_date: '2026-09-02', doc_url: null, s3_document_id: null, note: null },
  // объект строки (Берёзка 2) расходится с объектом тендера (Берёзка 1)
  { id: uid(105), item_type: 'work', item_name: 'Окраска стен', unit: 'м2', price: 210, counterparty_id: CP.alfa, object_id: OB.b2, tender_id: TD.t1, rate_date: '2026-09-03', doc_url: null, s3_document_id: null, note: null },
  // документ — файл в портале
  { id: uid(106), item_type: 'material', item_name: 'Шпатлёвка', unit: 'кг', price: 18, counterparty_id: CP.beta, object_id: OB.romashka, tender_id: null, rate_date: '2026-09-04', doc_url: null, s3_document_id: uid(901), note: null },
  // тендер без номера — в ячейке описание
  { id: uid(107), item_type: 'work', item_name: 'Укладка брусчатки', unit: 'м2', price: 900, counterparty_id: CP.noInn, object_id: OB.b1, tender_id: TD.noNumber, rate_date: '2026-09-05', doc_url: '\\\\сервер\\кп\\107.pdf', s3_document_id: null, note: null },
  // цена со стороны PostgREST строкой, дата — как есть
  { id: uid(108), item_type: 'material', item_name: 'Саморез 4,2х32', unit: null, price: '0.50', counterparty_id: CP.alfa, object_id: null, tender_id: null, rate_date: '2026-09-06', doc_url: null, s3_document_id: null, note: null },
]

// Цены СУ-10: как их отдаёт представление supply_rates_registry (rate_date — полночь дня расценки по Москве).
export const SUPPLY_CURRENT = [
  { id: 'a'.repeat(32), source_name: 'СУ-10', item_name: 'Провод ПВС 2х1,5', unit: 'м', price: 95.5, object_id: OB.b1, object_name: 'ЖК Берёзка 1', object_label: 'берёзка 1', tender_id: TD.t1, tender_desc: 'Отделка корпуса 1', tender_label: 'Отделка корпуса 1', rate_date: '2026-10-04T21:00:00+00:00', contractor_label: 'Альфа', doc_number: '101', order_number: null, source_file: 'счета/101.pdf', invoice_url: 'https://example.com/i/101' },
  // объект — только текст, тендер — только текст
  { id: 'b'.repeat(32), source_name: 'Сайт поставщика', item_name: '  Фитинг  ПНД 25 ', unit: ' м ', price: 61, object_id: null, object_name: 'Незнакомый дом', object_label: 'Незнакомый дом', tender_id: null, tender_desc: 'Монтаж труб', tender_label: 'Монтаж труб', rate_date: '2026-10-05T21:00:00+00:00', contractor_label: null, doc_number: null, order_number: 'Заявка 7', source_file: null, invoice_url: null },
  // объект есть, но среди справочников его нет — подпись берётся со строки
  { id: 'c'.repeat(32), source_name: 'СУ-10', item_name: 'Муфта', unit: 'шт', price: 12.4, object_id: uid(77), object_name: 'Невидимый объект', object_label: 'Невидимый объект', tender_id: uid(78), tender_desc: 'Невидимый тендер', tender_label: null, rate_date: '2026-10-06T21:00:00+00:00', contractor_label: null, doc_number: null, order_number: null, source_file: null, invoice_url: null },
]

// Контрагенты: у 1 — ненормализованные значения и устаревший ИНН, у 2 — ЧС, у 3 — освобождение от НДС, у 4 — без статуса.
export const CP_CURRENT = [
  { id: CP.alfa, name: 'ООО  «Альфа-Снаб»', inn: '5001000001', kpp: '500101001', legal_address: 'г. Тестоград,  ул. Ленина, 1', actual_address: null, website: 'https://alfa.example.com', department: 'Основное строительство', work_type: 'Кровельные работы,Несуществующий вид', status: 'active', vat_rate: '22.00', vat_exempt: false, notes: ' Надёжный \n партнёр ', deleted_at: null },
  { id: CP.beta, name: 'ООО «Бета-Монтаж»', inn: '123', kpp: null, legal_address: null, actual_address: null, website: null, department: null, work_type: 'Электромонтаж', status: 'blacklist', vat_rate: null, vat_exempt: false, notes: null, deleted_at: null },
  { id: CP.delta, name: 'ООО «Дельта»', inn: '5004000004', kpp: null, legal_address: null, actual_address: null, website: null, department: null, work_type: null, status: 'inactive', vat_rate: null, vat_exempt: true, notes: null, deleted_at: null },
  { id: CP.noInn, name: 'ИП Эпсилонов', inn: null, kpp: null, legal_address: null, actual_address: null, website: null, department: null, work_type: null, status: null, vat_rate: 5, vat_exempt: false, notes: null, deleted_at: null },
  // удалён — в выгрузку не попадает, по коду обновить нельзя
  { id: CP.gamma, name: 'ООО «Гамма-Строй»', inn: '5003000003', kpp: null, legal_address: null, actual_address: null, website: null, department: null, work_type: null, status: 'active', vat_rate: null, vat_exempt: false, notes: null, deleted_at: '2026-03-01T00:00:00Z' },
]

export const OBJECTS_CURRENT = [
  { id: OB.b1, name: 'ЖК Берёзка 1', address: 'г. Тестоград, ул. Парковая, 5', status: 'main_construction', description: 'Три корпуса\n  и паркинг', developer: 'ООО «Застройщик»', design: null, planned_start_date: '2026-03-01', planned_end_date: '2028-12-31', budget: '1500000000.00', total_area: 54000.5, email: 'не-почта', map_link: 'карта у входа', latitude: '55.75124400', longitude: 37.618423 },
  { id: OB.b2, name: 'ЖК  Берёзка 2', address: ' г. Тестоград, ул. Парковая, 7 ', status: 'warranty_service', description: null, developer: null, design: null, planned_start_date: null, planned_end_date: null, budget: null, total_area: null, email: null, map_link: null, latitude: null, longitude: null },
  { id: OB.romashka, name: 'Корпус Ромашка', address: 'г. Тестоград, ул. Цветочная, 2', status: null, description: null, developer: null, design: null, planned_start_date: '2030-01-15', planned_end_date: null, budget: 0, total_area: null, email: null, map_link: null, latitude: null, longitude: null },
]

export const CURRENT_BY_KIND = {
  kp_rates: KP_CURRENT, supply_rates: SUPPLY_CURRENT, counterparties: CP_CURRENT, objects: OBJECTS_CURRENT,
}

// Книга из строк (первая — заголовки) с одним листом.
export function bookBytes(aoa, sheetName = 'Лист1') {
  const ws = XLSX.utils.aoa_to_sheet(aoa)
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, sheetName)
  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }))
}
