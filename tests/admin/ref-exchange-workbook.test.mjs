// Обмен справочников → книги (utils/refExchange/workbook): выгрузка (лист данных + «Правила»), пустой шаблон, отчёт проверки.
// Главное — круг «выгрузка → разбор → план»: все строки «без изменений» на данных с ненормализованными значениями, дублем ИНН,
// расхождением объекта строки и тендера, удалённым подрядчиком и устаревшими значениями. Без базы и браузера; данные вымышлены.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  CP, CURRENT_BY_KIND, OB, REFS, TODAY, XLSX, bookBytes, uid,
} from './lib/ref-exchange-fixtures.mjs'
import { parseRefGrid, parseRefWorkbook } from '../../src/utils/refExchange/parse.js'
import { planRefImport } from '../../src/utils/refExchange/plan.js'
import { REF_KINDS, REPORT_HEADERS, RULES_SHEET, rulesLines, rulesText, schemaOf } from '../../src/utils/refExchange/schemas.js'
import {
  CELL_LIMIT, REPORT_SHEET, RefExportError, bookToBytes, buildExportBook, buildReportBook, buildTemplateBook, exportFileName, exportTable, reportFileName,
  reportTable, templateFileName, templateTable,
} from '../../src/utils/refExchange/workbook.js'

const roundTrip = (kind, current = CURRENT_BY_KIND[kind], refs = REFS) => {
  const bytes = bookToBytes(XLSX, buildExportBook(XLSX, kind, current, refs))
  const parsed = parseRefWorkbook(XLSX, bytes, 'выгрузка.xlsx', kind, { today: TODAY })
  assert.equal(parsed.ok, true, JSON.stringify(parsed.headerErrors || parsed.error))
  return { parsed, plan: planRefImport({ kind, parsed, current, refs }) }
}
const sheetRows = (wb, name) => XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '' })

describe('Книги обмена: размер файла', () => {
  it('bookToBytes сжимает архив (compression): книга на много строк заметно меньше несжатой и читается как прежде', () => {
    const row = (i) => ({ ...CURRENT_BY_KIND.kp_rates[0], id: uid(5000 + i), item_name: `Труба стальная электросварная прямошовная ${i % 7}`, note: 'Цена с доставкой на объект, без разгрузки' })
    const current = Array.from({ length: 3000 }, (_, i) => row(i))
    const wb = buildExportBook(XLSX, 'kp_rates', current, REFS)
    const packed = bookToBytes(XLSX, wb)
    const plain = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }))
    assert.ok(packed.length < plain.length / 3, `сжатая ${packed.length} Б, несжатая ${plain.length} Б`)
    const parsed = parseRefWorkbook(XLSX, packed, 'выгрузка.xlsx', 'kp_rates', { today: TODAY })
    assert.equal(parsed.ok, true)
    assert.equal(parsed.total, 3000)
    // Шаблон и отчёт идут тем же путём.
    assert.ok(bookToBytes(XLSX, buildTemplateBook(XLSX, 'objects')).length > 0)
  })
})

describe('Книги обмена: выгрузка', () => {
  it('два листа — данные и «Правила»; заголовки — столбцы справочника, первый — «Код записи»', () => {
    for (const kind of REF_KINDS) {
      const wb = XLSX.read(bookToBytes(XLSX, buildExportBook(XLSX, kind, CURRENT_BY_KIND[kind], REFS)), { type: 'array' })
      assert.deepEqual(wb.SheetNames, [schemaOf(kind).sheetName, RULES_SHEET])
      const [header] = sheetRows(wb, schemaOf(kind).sheetName)
      assert.deepEqual(header, schemaOf(kind).columns.map((c) => c.header))
      assert.equal(header[0], 'Код записи')
    }
  })

  it('лист «Правила» — тот же текст, что подсказка в окне (rulesText)', () => {
    for (const kind of REF_KINDS) {
      const wb = XLSX.read(bookToBytes(XLSX, buildExportBook(XLSX, kind, [], REFS)), { type: 'array' })
      const lines = sheetRows(wb, RULES_SHEET).map((r) => r[0])
      assert.deepEqual(lines, rulesLines(kind).map((l) => l || ''))
      assert.equal(lines.join('\n'), rulesText(kind))
    }
  })

  it('цены КП: ссылки пишутся так, как их узнаёт план — подрядчик и ИНН, «№ номер» или описание тендера, «(файл в портале)»', () => {
    const { headers, rows } = exportTable('kp_rates', CURRENT_BY_KIND.kp_rates, REFS)
    const at = (name) => headers.indexOf(name)
    const byCode = Object.fromEntries(rows.map((r) => [r[0], r]))
    const first = byCode[uid(101)]
    assert.equal(first[at('Подрядчик')], 'ООО «Альфа-Снаб»')
    assert.equal(first[at('ИНН подрядчика')], '5001000001')
    assert.equal(first[at('Объект')], 'ЖК Берёзка 1')
    assert.equal(first[at('Тендер')], '№ 9001')
    assert.equal(first[at('Дата расценки')], '05.10.2026')
    assert.equal(first[at('Цена за ед. с НДС, ₽')], 1250.5)
    assert.equal(first[at('Вид')], 'Материал')
    assert.equal(byCode[uid(103)][at('Подрядчик')], 'ООО «Гамма-Строй»')
    assert.equal(byCode[uid(106)][at('Ссылка на документ')], '(файл в портале)')
    assert.equal(byCode[uid(107)][at('Тендер')], 'Благоустройство двора')
    assert.equal(byCode[uid(107)][at('Ссылка на документ')], '\\\\сервер\\кп\\107.pdf')
    assert.equal(byCode[uid(108)][at('Цена за ед. с НДС, ₽')], 0.5)
    assert.equal(byCode[uid(108)][at('Ед. изм.')], null)
  })

  it('цены СУ-10: объект и тендер — название записи, а без записи — текст; день расценки по Москве', () => {
    const { headers, rows } = exportTable('supply_rates', CURRENT_BY_KIND.supply_rates, REFS)
    const at = (name) => headers.indexOf(name)
    assert.equal(rows[0][at('Объект')], 'ЖК Берёзка 1')
    assert.equal(rows[0][at('Тендер')], '№ 9001')
    assert.equal(rows[0][at('Дата расценки')], '05.10.2026')
    assert.equal(rows[1][at('Объект')], 'Незнакомый дом')
    assert.equal(rows[1][at('Тендер')], 'Монтаж труб')
    assert.equal(rows[1][at('Наименование')], 'Фитинг ПНД 25')
    // ссылки на записи, которых нет среди справочников, — подпись, прочитанная со строкой
    assert.equal(rows[2][at('Объект')], 'Невидимый объект')
    assert.equal(rows[2][at('Тендер')], 'Невидимый тендер')
  })

  it('контрагенты: удалённые не выгружаются; статус, НДС и виды работ — как пишет выгрузка; ИНН и КПП — текстом', () => {
    const { headers, rows } = exportTable('counterparties', CURRENT_BY_KIND.counterparties, REFS)
    assert.equal(rows.length, 4)
    assert.ok(!rows.some((r) => r[0] === CP.gamma))
    const at = (name) => headers.indexOf(name)
    assert.deepEqual(rows.map((r) => r[at('Статус')]), ['Действующий', 'Чёрный список', 'Малые суммы', null])
    assert.deepEqual(rows.map((r) => r[at('Ставка НДС')]), ['22 %', null, 'Без НДС', '5 %'])
    assert.equal(rows[0][at('Наименование')], 'ООО «Альфа-Снаб»')
    assert.equal(rows[0][at('Примечание')], 'Надёжный\nпартнёр')
    const wb = bookToBytes(XLSX, buildExportBook(XLSX, 'counterparties', CURRENT_BY_KIND.counterparties, REFS))
    const sheet = XLSX.read(wb, { type: 'array' }).Sheets['Контрагенты']
    assert.equal(sheet.C2.t, 's')
    assert.equal(sheet.C2.v, '5001000001')
  })

  it('объекты: статус, даты, числа', () => {
    const { headers, rows } = exportTable('objects', CURRENT_BY_KIND.objects, REFS)
    const at = (name) => headers.indexOf(name)
    assert.equal(rows[0][at('Статус')], 'Основное строительство')
    assert.equal(rows[0][at('Начало работ (план)')], '01.03.2026')
    assert.equal(rows[0][at('Бюджет, ₽')], 1500000000)
    assert.equal(rows[0][at('Широта')], 55.751244)
    assert.equal(rows[1][at('Название')], 'ЖК Берёзка 2')
    assert.equal(rows[1][at('Адрес')], 'г. Тестоград, ул. Парковая, 7')
    assert.equal(rows[2][at('Статус')], null)
    assert.equal(rows[2][at('Бюджет, ₽')], 0)
  })
})

describe('Книги обмена: круг «выгрузка → разбор → план»', () => {
  for (const kind of REF_KINDS) {
    it(`${schemaOf(kind).title}: все строки «без изменений», без сопоставления, без ошибок`, () => {
      const { parsed, plan } = roundTrip(kind)
      const exportable = CURRENT_BY_KIND[kind].filter((r) => !r.deleted_at)
      assert.equal(parsed.total, exportable.length)
      assert.deepEqual(plan.rows.map((r) => r.status), exportable.map(() => 'same'), JSON.stringify(plan.rows.map((r) => [r.rowNo, r.status, r.reason])))
      assert.deepEqual(plan.summary, { total: exportable.length, new: 0, update: 0, same: exportable.length, error: 0, similar: 0, excluded: 0 })
      assert.deepEqual(plan.unmatched, [])
      assert.deepEqual(plan.warnings, [])
      assert.equal(plan.payload, null)
    })
  }

  it('«без изменений» остаётся, когда Excel пересохранил числа текстом, а даты числами', () => {
    for (const kind of ['kp_rates', 'supply_rates', 'objects']) {
      const { headers, rows } = exportTable(kind, CURRENT_BY_KIND[kind], REFS)
      const dateCols = headers.map((h, i) => (/^Дата расценки$|\(план\)$/.test(h) ? i : -1)).filter((i) => i >= 0)
      const numCols = headers.map((h, i) => (/^Цена|^Бюджет|площадь|Широта|Долгота/.test(h) ? i : -1)).filter((i) => i >= 0)
      const changed = rows.map((r) => r.map((v, i) => {
        if (dateCols.includes(i) && /^\d\d\.\d\d\.\d{4}$/.test(String(v))) {
          const [d, m, y] = v.split('.').map(Number)
          return Date.UTC(y, m - 1, d) / 86400000 + 25569
        }
        if (numCols.includes(i) && typeof v === 'number') return `${v.toLocaleString('ru-RU', { useGrouping: true, maximumFractionDigits: 8 })} `
        return v
      }))
      const parsed = parseRefWorkbook(XLSX, bookBytes([headers, ...changed], schemaOf(kind).sheetName), 'x.xlsx', kind, { today: TODAY })
      assert.equal(parsed.ok, true)
      const plan = planRefImport({ kind, parsed, current: CURRENT_BY_KIND[kind], refs: REFS })
      assert.deepEqual(plan.rows.map((r) => r.status), rows.map(() => 'same'), kind)
    }
  })

  it('выгрузка, изменённая вручную, видна как «изменится» и «новая» (круг не слепой)', () => {
    const { headers, rows } = exportTable('kp_rates', CURRENT_BY_KIND.kp_rates, REFS)
    const edited = rows.map((r) => [...r])
    edited[0][headers.indexOf('Цена за ед. с НДС, ₽')] = 2000
    const fresh = Array(headers.length).fill('')
    fresh[headers.indexOf('Вид')] = 'Работа'
    fresh[headers.indexOf('Наименование')] = 'Новая работа'
    fresh[headers.indexOf('Цена за ед. с НДС, ₽')] = 10
    fresh[headers.indexOf('Подрядчик')] = 'ООО «Бета-Монтаж»'
    fresh[headers.indexOf('Дата расценки')] = '01.12.2026'
    const parsed = parseRefGrid('kp_rates', [headers, ...edited, fresh], { today: TODAY })
    const plan = planRefImport({ kind: 'kp_rates', parsed, current: CURRENT_BY_KIND.kp_rates, refs: REFS })
    assert.equal(plan.summary.update, 1)
    assert.equal(plan.summary.new, 1)
    assert.equal(plan.summary.same, rows.length - 1)
    assert.equal(plan.canApply, true)
    assert.deepEqual(plan.rows[0].values, { price: 2000 })
  })

  it('удаление подрядчика в справочниках после выгрузки не ломает неизменённые строки; изменённые — в окно', () => {
    const bytes = bookToBytes(XLSX, buildExportBook(XLSX, 'kp_rates', CURRENT_BY_KIND.kp_rates, REFS))
    const refsWithoutAlfa = { ...REFS, counterparties: REFS.counterparties.map((c) => (c.id === CP.alfa ? { ...c, deleted_at: '2026-12-01T00:00:00Z' } : c)) }
    const parsed = parseRefWorkbook(XLSX, bytes, 'x.xlsx', 'kp_rates', { today: TODAY })
    // текст ячеек прежний, а подрядчик теперь удалён: строка с кодом сохраняет текущий id; текст в выгрузке заново не пишется
    const plan = planRefImport({ kind: 'kp_rates', parsed, current: CURRENT_BY_KIND.kp_rates, refs: refsWithoutAlfa })
    assert.equal(plan.rows[0].status, 'same')
    assert.deepEqual(plan.unmatched, [])
  })
})

describe('Книги обмена: виды работ и длинные тексты', () => {
  const cpRow = (id, work_type) => ({
    id, name: `ООО «Тест ${id.slice(-3)}»`, inn: null, kpp: null, legal_address: null, actual_address: null, website: null, department: null,
    work_type, status: 'active', vat_rate: null, vat_exempt: false, notes: null, deleted_at: null,
  })

  it('выгрузка → загрузка: виды работ с «;», повторами и регистром, как лежат в базе, — «без изменений»', () => {
    const current = [
      cpRow(uid(301), 'Электромонтаж; Кровельные работы'), cpRow(uid(302), 'Электромонтаж, Электромонтаж'),
      cpRow(uid(303), 'Электромонтаж, электромонтаж'), cpRow(uid(304), 'Электромонтаж,Кровельные работы'),
    ]
    const { plan } = roundTrip('counterparties', current)
    assert.deepEqual(plan.rows.map((r) => r.status), ['same', 'same', 'same', 'same'])
    assert.deepEqual(plan.unmatched, [])
  })

  it('текст длиннее предела ячейки Excel не обрезается и не роняет SheetJS: понятная ошибка с кодами записей', () => {
    const long = { ...CURRENT_BY_KIND.kp_rates[0], note: 'я'.repeat(CELL_LIMIT + 1) }
    const fits = { ...CURRENT_BY_KIND.kp_rates[1], id: uid(310), note: 'я'.repeat(CELL_LIMIT) }
    const other = { ...CURRENT_BY_KIND.kp_rates[2], id: uid(311), item_name: 'ы'.repeat(CELL_LIMIT + 5) }
    const table = exportTable('kp_rates', [long, fits, other], REFS)
    assert.deepEqual(table.tooLong, [
      { code: long.id, header: 'Примечание', length: CELL_LIMIT + 1 },
      { code: other.id, header: 'Наименование', length: CELL_LIMIT + 5 },
    ])
    assert.equal(table.rows.length, 3)
    assert.equal(table.rows[1][table.headers.indexOf('Примечание')].length, CELL_LIMIT)
    let error
    try {
      buildExportBook(XLSX, 'kp_rates', [long, fits, other], REFS)
    } catch (e) {
      error = e
    }
    assert.ok(error instanceof RefExportError)
    assert.equal(error.code, 'cell_too_long')
    assert.equal(error.items.length, 2)
    assert.match(error.message, /не больше 32 767 знаков/)
    assert.ok(error.message.includes(long.id) && error.message.includes(other.id))
    assert.ok(!error.message.includes(fits.id))
    assert.match(error.message, /Сократите текст в портале/)
    // без таких записей выгрузка собирается
    assert.doesNotThrow(() => bookToBytes(XLSX, buildExportBook(XLSX, 'kp_rates', [fits], REFS)))
  })

  it('в сообщении об ошибке — не больше десяти записей, остальные числом', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ ...CURRENT_BY_KIND.kp_rates[0], id: uid(400 + i), note: 'я'.repeat(CELL_LIMIT + 1) }))
    const error = (() => { try { buildExportBook(XLSX, 'kp_rates', many, REFS) } catch (e) { return e } return null })()
    assert.equal(error.items.length, 12)
    assert.match(error.message, /и ещё 2\./)
  })
})

describe('Книги обмена: шаблон', () => {
  it('заголовки и вымышленные примеры; лист «Правила»; загрузка нетронутого шаблона отклоняется примерами', () => {
    for (const kind of REF_KINDS) {
      const wb = XLSX.read(bookToBytes(XLSX, buildTemplateBook(XLSX, kind)), { type: 'array' })
      assert.deepEqual(wb.SheetNames, [schemaOf(kind).sheetName, RULES_SHEET])
      const { headers, rows } = templateTable(kind)
      assert.deepEqual(sheetRows(wb, schemaOf(kind).sheetName)[0], headers)
      assert.equal(rows.length, schemaOf(kind).examples.length)
      assert.ok(rows.every((r) => r[0] === null))
      const parsed = parseRefWorkbook(XLSX, bookToBytes(XLSX, wb), 'шаблон.xlsx', kind, { today: TODAY })
      assert.equal(parsed.ok, true)
      assert.ok(parsed.rows.every((r) => r.example && r.errors.some((e) => /пример из шаблона/.test(e.message))), kind)
      const plan = planRefImport({ kind, parsed, current: [], refs: REFS })
      assert.equal(plan.summary.error, rows.length)
      assert.equal(plan.canApply, false)
    }
  })

  it('пример, в котором что-то поправили, — обычная строка', () => {
    const { headers, rows } = templateTable('objects')
    const row = [...rows[0]]
    row[headers.indexOf('Название')] = 'ЖК Новый'
    const parsed = parseRefGrid('objects', [headers, row], { today: TODAY })
    assert.equal(parsed.rows[0].example, false)
    assert.deepEqual(parsed.rows[0].errors, [])
  })
})

describe('Книги обмена: отчёт проверки', () => {
  it('строки файла как были + «Статус проверки» + «Причина»; отчёт можно исправить и загрузить снова', () => {
    const { headers } = templateTable('kp_rates')
    const rows = [
      ['', 'Материал', 'Хорошая строка', 'м', 100, 'ООО «Альфа-Снаб»', '', '', '', '01.12.2026', '', ''],
      ['', 'Материал', 'Плохая цена', 'м', 'дорого', 'ООО «Альфа-Снаб»', '', '', '', '01.12.2026', '', ''],
      ['', 'Работа', 'Неведомый подрядчик', 'м', 5, 'ООО «Омега»', '', '', '', '01.12.2026', '', ''],
      [uid(101), 'Материал', 'Плитка керамическая', 'м2', 1300, 'ООО «Альфа-Снаб»', '5001000001', 'ЖК Берёзка 1', '№ 9001', '05.10.2026', 'https://example.com/kp/1', 'С доставкой'],
    ]
    const parsed = parseRefGrid('kp_rates', [headers, ...rows], { today: TODAY })
    const plan = planRefImport({ kind: 'kp_rates', parsed, current: CURRENT_BY_KIND.kp_rates, refs: REFS })
    const { headers: outHeaders, rows: outRows } = reportTable(plan)
    assert.deepEqual(outHeaders, [...headers, REPORT_HEADERS.status, REPORT_HEADERS.reason])
    assert.deepEqual(outRows.map((r) => r[headers.length]), ['новая', 'ошибка', 'новая', 'изменится'])
    assert.match(outRows[1][headers.length + 1], /Цена за ед\. с НДС, ₽: не число: «дорого»/)
    assert.match(outRows[3][headers.length + 1], /Изменится: Цена за ед\. с НДС, ₽: 1250,5 → 1300/)
    assert.equal(outRows[1][4], 'дорого')
    assert.equal(outRows[0][headers.length + 1], null)

    const wb = buildReportBook(XLSX, plan)
    assert.deepEqual(wb.SheetNames, [REPORT_SHEET])
    const again = parseRefWorkbook(XLSX, bookToBytes(XLSX, wb), 'проверка.xlsx', 'kp_rates', { today: TODAY })
    assert.equal(again.ok, true)
    assert.equal(again.rows.length, 4)
    assert.deepEqual(again.rows.map((r) => r.errors.length), [0, 1, 0, 0])
    assert.equal(again.rows[3].code, uid(101))
  })

  it('в отчёте — только столбцы файла (без лишних), в порядке файла', () => {
    const headers = ['Код записи', 'Название', 'Адрес', 'Бюджет, ₽']
    const parsed = parseRefGrid('objects', [headers, ['', 'ЖК Тополь', 'г. Тестоград', 1000]], { today: TODAY })
    const plan = planRefImport({ kind: 'objects', parsed, current: [], refs: REFS })
    assert.deepEqual(reportTable(plan).headers, [...headers, 'Статус проверки', 'Причина'])
  })
})

describe('Книги обмена: имена файлов', () => {
  it('выгрузка, шаблон и отчёт — без запрещённых знаков', () => {
    assert.equal(exportFileName('kp_rates', '2026-12-09'), 'Цены КП подрядчиков — выгрузка 2026-12-09.xlsx')
    assert.equal(templateFileName('counterparties'), 'Контрагенты — шаблон.xlsx')
    assert.equal(reportFileName('objects', 'мои:объекты/2026.xlsx'), 'Проверка — мои объекты 2026.xlsx')
    assert.equal(reportFileName('objects', ''), 'Проверка — Объекты.xlsx')
  })
})

describe('Книги обмена: выгрузка не зависит от порядка и пустоты', () => {
  it('пустой справочник — заголовки без строк; ссылки на несуществующие записи — пустая ячейка', () => {
    const { headers, rows } = exportTable('kp_rates', [], REFS)
    assert.equal(headers.length, 12)
    assert.deepEqual(rows, [])
    const { rows: noRefs } = exportTable('kp_rates', [CURRENT_BY_KIND.kp_rates[0]], {})
    assert.equal(noRefs[0][headers.indexOf('Подрядчик')], null)
    assert.equal(noRefs[0][headers.indexOf('Тендер')], null)
    const lone = exportTable('objects', [{ id: OB.b1, name: 'А', address: 'Б' }], REFS)
    assert.equal(lone.rows[0][0], OB.b1)
  })
})
