// Обмен справочников → чтение книги (utils/refExchange/parse): заголовки по именам, числа, даты, перечни, ИНН/КПП, НДС,
// ссылки, виды работ, строки-примеры шаблона, служебные столбцы отчёта, предел строк. Без базы и браузера; данные вымышлены.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { XLSX, TODAY, bookBytes } from './lib/ref-exchange-fixtures.mjs'
import {
  PARSE_ERROR_TEXT, parseCell, parseFailureText, parseRefGrid, parseRefWorkbook, parseVat,
} from '../../src/utils/refExchange/parse.js'
import { REF_ROWS_MAX, columnByKey, schemaOf } from '../../src/utils/refExchange/schemas.js'

const KP = ['Код записи', 'Вид', 'Наименование', 'Ед. изм.', 'Цена за ед. с НДС, ₽', 'Подрядчик', 'ИНН подрядчика', 'Объект', 'Тендер', 'Дата расценки', 'Ссылка на документ', 'Примечание']
const kpRow = (over = {}) => {
  const base = {
    code: '', type: 'Материал', name: 'Плитка', unit: 'м2', price: 100, cp: 'ООО «Альфа-Снаб»', inn: '5001000001', obj: '', tender: '', date: '05.10.2026', doc: '', note: '',
  }
  const r = { ...base, ...over }
  return [r.code, r.type, r.name, r.unit, r.price, r.cp, r.inn, r.obj, r.tender, r.date, r.doc, r.note]
}
const parseKp = (rows, header = KP) => parseRefGrid('kp_rates', [header, ...rows], { today: TODAY })

describe('Обмен справочников: заголовки', () => {
  it('порядок любой, регистр, знаки и прежние написания не важны; значения читаются по имени столбца', () => {
    const header = ['примечание', 'ПОДРЯДЧИК', 'Цена', 'Наименование', 'Вид', 'Дата расценки', 'Код записи']
    const res = parseRefGrid('kp_rates', [header, ['пояснение', 'ООО «Альфа-Снаб»', 120, 'Плитка', 'работа', '01.10.2026', '']], { today: TODAY })
    assert.equal(res.ok, true)
    assert.deepEqual(res.present.sort(), ['code', 'counterparty', 'item_name', 'item_type', 'note', 'price', 'rate_date'].sort())
    const row = res.rows[0]
    assert.equal(row.values.price, 120)
    assert.equal(row.values.item_type, 'work')
    assert.equal(row.values.rate_date, '2026-10-01')
    assert.deepEqual(row.errors, [])
  })

  it('лишний столбец — ошибка «неизвестный столбец» с ближайшим именем; чужое имя — без подсказки', () => {
    const res = parseKp([kpRow()], [...KP, 'Наименованиее', 'Совсем чужая колонка'])
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'headers')
    const near = res.headerErrors.find((e) => e.header === 'Наименованиее')
    assert.equal(near.suggestion, 'Наименование')
    assert.match(near.message, /неизвестный столбец «Наименованиее» — возможно, «Наименование»/)
    const far = res.headerErrors.find((e) => e.header === 'Совсем чужая колонка')
    assert.equal(far.suggestion, null)
    assert.match(parseFailureText(res), /Неизвестный столбец «Совсем чужая колонка»/)
  })

  it('нет обязательного столбца или «Кода записи» — отказ с перечнем', () => {
    const noPrice = KP.filter((h) => h !== 'Цена за ед. с НДС, ₽')
    const res = parseRefGrid('kp_rates', [noPrice, ['', 'Материал', 'Плитка']], { today: TODAY })
    assert.equal(res.ok, false)
    assert.ok(res.headerErrors.some((e) => /нет обязательного столбца «Цена за ед. с НДС, ₽»/.test(e.message)))
    const noCode = parseRefGrid('kp_rates', [KP.slice(1), kpRow().slice(1)], { today: TODAY })
    assert.ok(noCode.headerErrors.some((e) => /нет столбца «Код записи»/.test(e.message)))
  })

  it('повтор столбца и столбец без названия с данными — ошибки; пустой столбец без названия — нет', () => {
    const dup = parseKp([kpRow()], [...KP, 'Примечание'])
    assert.ok(dup.headerErrors.some((e) => /встречается дважды/.test(e.message)))
    const noName = parseRefGrid('kp_rates', [[...KP, ''], [...kpRow(), 'забытое']], { today: TODAY })
    assert.ok(noName.headerErrors.some((e) => /столбец без названия: в строке 2 есть значения/.test(e.message)))
    const emptyTail = parseRefGrid('kp_rates', [[...KP, ''], [...kpRow(), '']], { today: TODAY })
    assert.equal(emptyTail.ok, true)
  })

  it('номера строк — строки Excel; пустые строки и строки до шапки пропускаются', () => {
    const grid = [[], [], KP, kpRow({ name: 'Первая' }), [], ['', '', '', '', '', '', '', '', '', '', '', ''], kpRow({ name: 'Вторая' })]
    const res = parseRefGrid('kp_rates', grid, { today: TODAY })
    assert.equal(res.ok, true)
    assert.equal(res.headerRow, 3)
    assert.deepEqual(res.rows.map((r) => [r.rowNo, r.values.item_name]), [[4, 'Первая'], [7, 'Вторая']])
    assert.equal(res.total, 2)
  })

  it('служебные столбцы отчёта проверки пропускаются, а в строках остаётся только содержательное', () => {
    const res = parseRefGrid('kp_rates', [[...KP, 'Статус проверки', 'Причина'], [...kpRow(), 'ошибка', 'что-то не так']], { today: TODAY })
    assert.equal(res.ok, true)
    assert.equal(res.rows[0].errors.length, 0)
    assert.equal(res.columns.length, KP.length)
  })

  it('строки без данных и пустая книга — отказ', () => {
    assert.equal(parseRefGrid('kp_rates', [], {}).error.code, 'no_header')
    assert.equal(parseRefGrid('kp_rates', [KP], {}).error.code, 'empty')
    assert.equal(parseFailureText(parseRefGrid('kp_rates', [KP], {})), PARSE_ERROR_TEXT.empty)
  })

  it('больше 25 000 строк — отказ, ровно 25 000 — можно', () => {
    const rows = Array.from({ length: REF_ROWS_MAX }, (_, i) => kpRow({ name: `Позиция ${i}` }))
    assert.equal(parseKp(rows).ok, true)
    const over = parseKp([...rows, kpRow({ name: 'Лишняя' })])
    assert.equal(over.ok, false)
    assert.equal(over.error.code, 'too_many')
    assert.equal(over.count, REF_ROWS_MAX + 1)
  })
})

describe('Обмен справочников: значения ячеек', () => {
  const cell = (kind, key, raw, today = TODAY) => parseCell(kind, columnByKey(kind, key), raw, { today })

  it('числа: число, текст с запятой и пробелами, «руб.»; не число и лишние знаки — ошибки', () => {
    assert.equal(cell('kp_rates', 'price', 1234.5).value, 1234.5)
    assert.equal(cell('kp_rates', 'price', '1 234,50').value, 1234.5)
    assert.equal(cell('kp_rates', 'price', '95 руб.').value, 95)
    assert.equal(cell('kp_rates', 'price', 18450.000000000004).value, 18450)
    assert.match(cell('kp_rates', 'price', 'дорого').error, /не число: «дорого»/)
    assert.match(cell('kp_rates', 'price', 0).error, /больше 0/)
    assert.match(cell('kp_rates', 'price', -5).error, /больше 0/)
    assert.match(cell('kp_rates', 'price', 1e12).error, /меньше 1 000 000 000 000/)
    assert.match(cell('kp_rates', 'price', '10,505').error, /не больше 2 знаков после запятой/)
    assert.match(cell('kp_rates', 'price', '').error, /обязательное поле/)
  })

  it('числа объекта: пределы и точность широты и долготы', () => {
    assert.equal(cell('objects', 'latitude', '55,75124456').value, 55.75124456)
    assert.match(cell('objects', 'latitude', 91).error, /не больше 90/)
    assert.match(cell('objects', 'longitude', -181).error, /не меньше -180/)
    assert.match(cell('objects', 'latitude', '55.123456789').error, /не больше 8 знаков/)
    assert.match(cell('objects', 'budget', -1).error, /не меньше 0/)
    assert.equal(cell('objects', 'budget', 0).value, 0)
    assert.equal(cell('objects', 'budget', '').value, null)
  })

  it('даты: ДД.ММ.ГГГГ, число дня Excel, ГГГГ-ММ-ДД, дата-объект; мусор — ошибка', () => {
    assert.equal(cell('kp_rates', 'rate_date', '05.10.2026').value, '2026-10-05')
    assert.equal(cell('kp_rates', 'rate_date', '2026-10-05').value, '2026-10-05')
    assert.equal(cell('kp_rates', 'rate_date', 46300).value, '2026-10-05')
    assert.equal(cell('kp_rates', 'rate_date', '46300').value, '2026-10-05')
    assert.match(cell('kp_rates', 'rate_date', 'вчера').error, /дата не распознана: «вчера»/)
    assert.match(cell('kp_rates', 'rate_date', '31.02.2026').error, /дата не распознана/)
    // Пределы — как у сервера: у цен КП нижней границы нет, у цен СУ-10 — не раньше 01.01.2000.
    assert.equal(cell('kp_rates', 'rate_date', '01.01.1999').value, '1999-01-01')
    assert.match(cell('supply_rates', 'rate_date', '31.12.1999').error, /дата раньше 01\.01\.2000/)
    assert.equal(cell('supply_rates', 'rate_date', '01.01.2000').value, '2000-01-01')
    assert.match(cell('kp_rates', 'rate_date', '').error, /обязательное поле/)
  })

  it('дата из будущего — ошибка только у «Даты расценки» (позже завтрашнего дня по Москве, как у сервера); плановые даты объекта могут быть из будущего', () => {
    assert.equal(cell('kp_rates', 'rate_date', '09.12.2026').error, undefined)
    assert.equal(cell('kp_rates', 'rate_date', '10.12.2026').error, undefined, 'завтра — ещё можно')
    assert.match(cell('kp_rates', 'rate_date', '11.12.2026').error, /из будущего/)
    assert.match(cell('supply_rates', 'rate_date', '2027-01-01').error, /из будущего/)
    // Граница месяца и года: завтра от 31.12 — 01.01.
    assert.equal(cell('kp_rates', 'rate_date', '01.01.2027', '2026-12-31').error, undefined)
    assert.match(cell('kp_rates', 'rate_date', '02.01.2027', '2026-12-31').error, /из будущего/)
    assert.equal(cell('objects', 'planned_start_date', '01.03.2030').value, '2030-03-01')
    assert.equal(cell('objects', 'planned_end_date', '').value, null)
  })

  it('текст: обрезка по краям, пробелы и переносы строк в одной строке сводятся к одному; в примечании переносы сохраняются', () => {
    assert.equal(cell('kp_rates', 'item_name', '  Плитка \n  керамическая  ').value, 'Плитка керамическая')
    assert.equal(cell('kp_rates', 'note', '  Строка 1  \r\n  Строка 2 ').value, 'Строка 1\nСтрока 2')
    assert.equal(cell('kp_rates', 'unit', '   ').value, null)
    assert.match(cell('kp_rates', 'item_name', 'x'.repeat(1001)).error, /длиннее 1 000 знаков \(в ячейке 1 001\)/)
    assert.equal(cell('kp_rates', 'item_name', 'x'.repeat(1000)).error, undefined)
    assert.match(cell('kp_rates', 'unit', 'x'.repeat(51)).error, /длиннее 50/)
    assert.match(cell('objects', 'name', 'x'.repeat(256)).error, /длиннее 255/)
  })

  it('пределы длины — те же, что у сервера (osp_private.rx_spec): адреса и ссылка на карту — 2000, названия и сайт — 1000, примечание и описание — 10 000', () => {
    const over = (kind, key, max) => {
      assert.match(cell(kind, key, 'x'.repeat(max + 1)).error, new RegExp(`длиннее ${String(max).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} знаков`), `${kind}.${key} > ${max}`)
      assert.equal(cell(kind, key, 'x'.repeat(max)).error, undefined, `${kind}.${key} = ${max}`)
    }
    over('counterparties', 'name', 1000)
    over('counterparties', 'legal_address', 2000)
    over('counterparties', 'actual_address', 2000)
    over('counterparties', 'website', 1000)
    over('counterparties', 'department', 1000)
    over('counterparties', 'notes', 10000)
    over('objects', 'address', 2000)
    over('objects', 'description', 10000)
    over('objects', 'developer', 255)
    over('objects', 'design', 255)
    over('objects', 'email', 255)
    over('kp_rates', 'note', 2000)
    over('supply_rates', 'source_file', 2000)
    over('supply_rates', 'contractor_label', 500)
    over('supply_rates', 'doc_number', 200)
    // Ссылки: https://… и сетевой путь, предел 2000 (ссылка на карту и на счёт — только адрес сайта).
    const link = (n) => `https://example.com/${'a'.repeat(n - 20)}`
    assert.equal(link(2000).length, 2000)
    assert.equal(cell('objects', 'map_link', link(2000)).error, undefined)
    assert.match(cell('objects', 'map_link', link(2001)).error, /длиннее 2 000/)
    assert.equal(cell('supply_rates', 'invoice_url', link(2000)).error, undefined)
    assert.match(cell('supply_rates', 'invoice_url', link(2001)).error, /длиннее 2 000/)
    // Виды работ: предел — на строку «А, Б, В» целиком.
    const types = Array.from({ length: 300 }, (_, i) => `Вид работ ${i}`).join(', ')
    assert.ok(types.length > 2000)
    assert.match(cell('counterparties', 'work_type', types).error, /длиннее 2 000 знаков/)
    assert.equal(cell('counterparties', 'work_type', 'Кровля, Отделка').error, undefined)
  })

  it('числа объекта — те же пределы, что у сервера: бюджет и площадь не меньше 0, широта ±90, долгота ±180', () => {
    assert.match(cell('objects', 'budget', -0.01).error, /не меньше 0/)
    assert.equal(cell('objects', 'budget', 0).error, undefined)
    assert.match(cell('objects', 'total_area', -1).error, /не меньше 0/)
    assert.equal(cell('objects', 'latitude', 90).error, undefined)
    assert.match(cell('objects', 'latitude', 90.1).error, /не больше 90/)
    assert.match(cell('objects', 'latitude', -90.1).error, /не меньше -90/)
    assert.equal(cell('objects', 'longitude', -180).error, undefined)
    assert.match(cell('objects', 'longitude', 180.1).error, /не больше 180/)
  })

  it('перечни: подпись и значение базы, регистр не важен; другое значение — ошибка с перечнем', () => {
    assert.equal(cell('kp_rates', 'item_type', 'МАТЕРИАЛ').value, 'material')
    assert.equal(cell('kp_rates', 'item_type', 'work').value, 'work')
    assert.match(cell('kp_rates', 'item_type', 'услуга').error, /допустимо: Материал, Работа/)
    assert.equal(cell('counterparties', 'status', 'Черный список').value, 'blacklist')
    assert.equal(cell('counterparties', 'status', 'чёрный список').value, 'blacklist')
    assert.equal(cell('counterparties', 'status', 'Неактивна').value, 'inactive')
    // «Малые суммы» убраны 10.12.2026: старые книги читаются как «Действующий»
    assert.equal(cell('counterparties', 'status', 'Малые суммы').value, 'active')
    assert.equal(cell('counterparties', 'status', 'Активный').value, 'active')
    assert.equal(cell('counterparties', 'status', '').value, null)
    assert.equal(cell('objects', 'status', 'Гарантийное обслуживание').value, 'warranty_service')
    assert.match(cell('objects', 'status', 'Заморожен').error, /допустимо: Основное строительство, Гарантийное обслуживание/)
  })

  it('ИНН и КПП: цифры нужной длины; число без ведущего нуля — подсказка про текстовый формат', () => {
    assert.equal(cell('counterparties', 'inn', '7728 123 456').value, '7728123456')
    assert.equal(cell('counterparties', 'inn', 7728123456).value, '7728123456')
    assert.equal(cell('counterparties', 'inn', '123456789012').value, '123456789012')
    assert.match(cell('counterparties', 'inn', '12345').error, /ИНН — 10 или 12 цифр/)
    assert.match(cell('counterparties', 'inn', 278123456).error, /ведущий ноль/)
    assert.match(cell('counterparties', 'inn', '77281234AB').error, /ИНН — 10 или 12 цифр/)
    assert.equal(cell('counterparties', 'kpp', '772801001').value, '772801001')
    assert.match(cell('counterparties', 'kpp', '77280100').error, /КПП — 9 цифр/)
    assert.equal(cell('kp_rates', 'counterparty_inn', 'ИНН 5001000001').value, '5001000001')
  })

  it('код записи: uuid (у СУ-10 — 32 знака), без учёта регистра; другое — ошибка', () => {
    assert.equal(cell('kp_rates', 'code', '00000000-0000-4000-8000-000000000101').value, '00000000-0000-4000-8000-000000000101')
    assert.equal(cell('kp_rates', 'code', '00000000-0000-4000-8000-00000000AAAA').value, '00000000-0000-4000-8000-00000000aaaa')
    assert.match(cell('kp_rates', 'code', 'новая').error, /это не код из выгрузки/)
    assert.equal(cell('supply_rates', 'code', 'A'.repeat(32)).value, 'a'.repeat(32))
    assert.match(cell('supply_rates', 'code', '00000000-0000-4000-8000-000000000101').error, /это не код из выгрузки/)
    assert.equal(cell('kp_rates', 'code', '').value, null)
  })

  it('ставка НДС: проценты, «Без НДС», пусто; больше 100 и не число — ошибки', () => {
    assert.deepEqual(parseVat('22 %').value, { rate: 22, exempt: false })
    assert.deepEqual(parseVat('5,5%').value, { rate: 5.5, exempt: false })
    assert.deepEqual(parseVat('0').value, { rate: 0, exempt: false })
    assert.deepEqual(parseVat('Без НДС').value, { rate: null, exempt: true })
    assert.deepEqual(parseVat('').value, { rate: null, exempt: false })
    assert.deepEqual(parseVat('не указан').value, { rate: null, exempt: false })
    assert.match(parseVat('120').error, /от 0 до 100/)
    assert.match(parseVat('много').error, /число \(22, 7, 5, 0\) или «Без НДС»/)
    assert.deepEqual(cell('counterparties', 'vat', '').value, { rate: null, exempt: false })
  })

  it('ссылка на документ КП: http(s) или сетевой путь, отметка о файле; остальное — ошибка', () => {
    assert.equal(cell('kp_rates', 'doc', 'https://example.com/a').value, 'https://example.com/a')
    assert.equal(cell('kp_rates', 'doc', '\\\\сервер\\кп\\1.pdf').value, '\\\\сервер\\кп\\1.pdf')
    assert.equal(cell('kp_rates', 'doc', '(Файл в портале)').value, '(файл в портале)')
    assert.match(cell('kp_rates', 'doc', 'C:\\Users\\1.pdf').error, /Нужна ссылка вида https/)
    assert.match(cell('kp_rates', 'doc', `https://example.com/${'a'.repeat(2000)}`).error, /длиннее 2000/)
  })

  it('ссылка на счёт СУ-10 и карта объекта — только http(s)', () => {
    assert.equal(cell('supply_rates', 'invoice_url', 'https://example.com/i/1').value, 'https://example.com/i/1')
    assert.match(cell('supply_rates', 'invoice_url', '\\\\сервер\\счета\\1.pdf').error, /нужна ссылка вида https/)
    assert.match(cell('objects', 'map_link', 'у входа').error, /нужна ссылка вида https/)
  })

  it('виды работ: через запятую или точку с запятой, без повторов', () => {
    assert.deepEqual(cell('counterparties', 'work_type', ' Кровля ,Отделка; кровля , ').value, ['Кровля', 'Отделка'])
    assert.equal(cell('counterparties', 'work_type', '').value, null)
  })

  it('ссылки на записи портала — текст как есть, обязательная пустая ячейка — ошибка', () => {
    assert.equal(cell('kp_rates', 'counterparty', '  ООО  «Альфа»  ').value, 'ООО «Альфа»')
    assert.match(cell('kp_rates', 'counterparty', '').error, /обязательное поле/)
    assert.equal(cell('kp_rates', 'object', '').value, null)
    assert.match(cell('supply_rates', 'object', 'x'.repeat(256)).error, /длиннее 255/)
  })
})

describe('Обмен справочников: строки', () => {
  it('ошибки строки — по столбцам, с номером строки; хорошие строки не страдают', () => {
    const res = parseKp([
      kpRow({ name: 'Хорошая' }),
      kpRow({ name: '', price: 'дорого', date: '99.99.2026', type: 'услуга' }),
    ])
    assert.equal(res.ok, true)
    assert.equal(res.errorRows, 1)
    assert.deepEqual(res.rows[0].errors, [])
    const bad = res.rows[1]
    assert.equal(bad.rowNo, 3)
    assert.deepEqual(bad.errors.map((e) => e.key).sort(), ['item_name', 'item_type', 'price', 'rate_date'])
    assert.ok(bad.errors.every((e) => e.header && e.message))
  })

  it('«ячейки» хранят нормализованный текст, «сырые значения» — как в файле (для отчёта)', () => {
    const res = parseKp([kpRow({ name: '  Плитка   керамическая ', price: 1250.5, date: 46300 })])
    const row = res.rows[0]
    assert.equal(row.cells.item_name, 'Плитка керамическая')
    assert.equal(row.cells.price, '1250.5')
    assert.equal(row.raws.item_name, '  Плитка   керамическая ')
    assert.equal(row.raws.rate_date, 46300)
    assert.equal(row.values.rate_date, '2026-10-05')
  })

  it('строки-примеры шаблона помечаются ошибкой, а изменённая строка — нет', () => {
    const [ex] = schemaOf('kp_rates').examples
    const exRow = ['', ex.item_type, ex.item_name, ex.unit, ex.price, ex.counterparty, ex.counterparty_inn, ex.object, ex.tender, ex.rate_date, ex.doc, ex.note]
    const changed = [...exRow]
    changed[4] = 1300
    const res = parseKp([exRow, changed])
    assert.equal(res.rows[0].example, true)
    assert.match(res.rows[0].errors[0].message, /пример из шаблона/)
    assert.equal(res.rows[1].example, false)
    assert.deepEqual(res.rows[1].errors, [])
  })
})

describe('Обмен справочников: книга', () => {
  it('книга xlsx → строки; лист с данными берётся по имени справочника, «Правила» пропускается', () => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Правила'], ['Код записи — пусто']]), 'Правила')
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([KP, kpRow({ name: 'Из книги' })]), 'Цены КП подрядчиков')
    const bytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }))
    const res = parseRefWorkbook(XLSX, bytes, 'книга.xlsx', 'kp_rates', { today: TODAY })
    assert.equal(res.ok, true)
    assert.equal(res.sheetName, 'Цены КП подрядчиков')
    assert.equal(res.rows[0].values.item_name, 'Из книги')
  })

  it('лист с другим именем (книга от GPT) — первый видимый, кроме «Правила»', () => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Правила']]), 'Правила')
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([KP, kpRow()]), 'Sheet1')
    const res = parseRefWorkbook(XLSX, new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })), 'x.xlsx', 'kp_rates', { today: TODAY })
    assert.equal(res.ok, true)
    assert.equal(res.sheetName, 'Sheet1')
  })

  it('числа и даты из ячеек Excel, ИНН текстом', () => {
    const bytes = bookToBytesWithTypes()
    const res = parseRefWorkbook(XLSX, bytes, 'x.xlsx', 'kp_rates', { today: TODAY })
    assert.equal(res.ok, true)
    const v = res.rows[0].values
    assert.equal(v.price, 1250.5)
    assert.equal(v.rate_date, '2026-10-05')
    assert.equal(v.counterparty_inn, '0278123456')
  })

  it('объединённые ячейки ниже строки заголовков — отказ с понятной ошибкой и диапазонами', () => {
    const ws = XLSX.utils.aoa_to_sheet([KP, kpRow({ name: 'Первая' }), kpRow({ name: 'Вторая' }), kpRow({ name: 'Третья' })])
    ws['!merges'] = [{ s: { r: 2, c: 2 }, e: { r: 3, c: 2 } }, { s: { r: 1, c: 10 }, e: { r: 1, c: 11 } }]
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Цены КП подрядчиков')
    const res = parseRefWorkbook(XLSX, new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })), 'x.xlsx', 'kp_rates', { today: TODAY })
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'merged')
    assert.match(res.error.message, /В книге есть объединённые ячейки — разъедините их/)
    assert.match(res.error.message, /Диапазоны: C3:C4, K2:L2\./)
    assert.equal(res.count, 2)
    assert.equal(parseFailureText(res), res.error.message)
  })

  it('объединение только в строке заголовков и книга без объединений читаются', () => {
    const ws = XLSX.utils.aoa_to_sheet([KP, kpRow()])
    ws['!merges'] = [{ s: { r: 0, c: 11 }, e: { r: 0, c: 11 } }]
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Цены КП подрядчиков')
    assert.equal(parseRefWorkbook(XLSX, new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })), 'x.xlsx', 'kp_rates', { today: TODAY }).ok, true)
  })

  it('файл не книга — отказ с понятным текстом; пустая книга — нет шапки', () => {
    const garbage = parseRefWorkbook(XLSX, new Uint8Array([1, 2, 3, 4, 5]), 'мусор.xlsx', 'kp_rates')
    assert.equal(garbage.ok, false)
    assert.ok(['broken', 'no_header', 'no_sheet', 'headers'].includes(garbage.error.code))
    assert.ok(parseFailureText(garbage).length > 0)
    const empty = parseRefWorkbook(XLSX, bookBytes([[]], 'Цены КП подрядчиков'), 'пусто.xlsx', 'kp_rates')
    assert.equal(empty.ok, false)
    assert.equal(empty.error.code, 'no_header')
  })
})

// Книга, где цена — число, дата — число дня Excel, а ИНН — текст с ведущим нулём.
function bookToBytesWithTypes() {
  const ws = XLSX.utils.aoa_to_sheet([KP, kpRow({ price: 1250.5, date: 46300, inn: '0278123456' })])
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Цены КП подрядчиков')
  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }))
}
