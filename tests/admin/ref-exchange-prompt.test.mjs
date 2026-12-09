// Обмен справочников → правила, шаблон и промт для GPT строятся из одной схемы (utils/refExchange/schemas, prompt, workbook):
// порядок столбцов, форматы и допустимые значения совпадают; в промте нет данных портала. Данные вымышлены.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  CP_CURRENT, KP_CURRENT, OBJECTS_CURRENT, REFS, SUPPLY_CURRENT, XLSX,
} from './lib/ref-exchange-fixtures.mjs'
import { buildGptPrompt } from '../../src/utils/refExchange/prompt.js'
import {
  CODE_HEADER, GENERAL_RULES, REF_KINDS, REF_ROWS_MAX, RULES_SHEET, allowedValues, dbColumns, limitsText, rulesLines, rulesTableRows, rulesText, schemaOf,
} from '../../src/utils/refExchange/schemas.js'
import { bookToBytes, buildExportBook, buildTemplateBook, templateTable } from '../../src/utils/refExchange/workbook.js'

describe('Схема справочников', () => {
  it('четыре вида; первый столбец каждой книги — «Код записи»; ключи и заголовки не повторяются', () => {
    assert.deepEqual(REF_KINDS, ['kp_rates', 'supply_rates', 'counterparties', 'objects'])
    for (const kind of REF_KINDS) {
      const { columns } = schemaOf(kind)
      assert.equal(columns[0].header, CODE_HEADER)
      assert.equal(new Set(columns.map((c) => c.key)).size, columns.length)
      assert.equal(new Set(columns.map((c) => c.header)).size, columns.length)
    }
    assert.throws(() => schemaOf('larix'), /Неизвестный справочник/)
  })

  it('столбцы базы столбцов книги — ровно отслеживаемые столбцы вида из контракта этапов 1 и 2', () => {
    const contract = {
      kp_rates: ['item_type', 'item_name', 'unit', 'price', 'counterparty_id', 'object_id', 'tender_id', 'rate_date', 'doc_url', 's3_document_id', 'note'],
      supply_rates: ['source_name', 'item_name', 'unit', 'price', 'object_id', 'object_label', 'tender_id', 'tender_label', 'rate_date', 'contractor_label', 'doc_number', 'order_number', 'source_file', 'invoice_url'],
      counterparties: ['name', 'inn', 'kpp', 'legal_address', 'actual_address', 'website', 'department', 'work_type', 'status', 'vat_rate', 'vat_exempt', 'notes'],
      objects: ['name', 'address', 'status', 'description', 'developer', 'design', 'planned_start_date', 'planned_end_date', 'budget', 'total_area', 'email', 'map_link', 'latitude', 'longitude'],
    }
    for (const kind of REF_KINDS) {
      const schema = schemaOf(kind)
      assert.deepEqual(schema.tracked, contract[kind], kind)
      assert.deepEqual([...new Set(schema.columns.flatMap(dbColumns))].sort(), [...contract[kind]].sort(), kind)
      assert.deepEqual(Object.keys(schema.dbTypes).sort(), [...contract[kind]].sort(), kind)
    }
    assert.equal(schemaOf('supply_rates').codeColumn, 'reg_id')
  })

  it('обязательные столбцы по плану: цены КП, СУ-10, контрагенты, объекты', () => {
    const required = (kind) => schemaOf(kind).columns.filter((c) => c.required).map((c) => c.header)
    assert.deepEqual(required('kp_rates'), ['Вид', 'Наименование', 'Цена за ед. с НДС, ₽', 'Подрядчик', 'Дата расценки'])
    assert.deepEqual(required('supply_rates'), ['Наименование', 'Цена, ₽', 'Дата расценки'])
    assert.deepEqual(required('counterparties'), ['Наименование'])
    assert.deepEqual(required('objects'), ['Название', 'Адрес'])
  })

  it('«Шифр договора» и контактные лица в обмен не входят', () => {
    for (const kind of REF_KINDS) {
      const headers = schemaOf(kind).columns.map((c) => c.header.toLowerCase())
      assert.ok(!headers.some((h) => /шифр|контакт|телефон|фио/.test(h)), kind)
      assert.ok(!schemaOf(kind).tracked.includes('contract_code'))
    }
  })

  it('примеры вымышлены и целы: ключи есть в столбцах, обязательные поля заполнены', () => {
    for (const kind of REF_KINDS) {
      const schema = schemaOf(kind)
      const keys = new Set(schema.columns.map((c) => c.key))
      for (const ex of schema.examples) {
        assert.ok(Object.keys(ex).every((k) => keys.has(k)), kind)
      }
      const [full] = schema.examples
      for (const col of schema.columns.filter((c) => c.required)) assert.ok(full[col.key] !== undefined && full[col.key] !== '', `${kind}: ${col.key}`)
    }
  })
})

describe('Правила, шаблон и промт — из одной схемы', () => {
  it('порядок столбцов один и тот же в шаблоне, листе «Правила» и промте', () => {
    for (const kind of REF_KINDS) {
      const headers = schemaOf(kind).columns.map((c) => c.header)
      assert.deepEqual(templateTable(kind).headers, headers)
      assert.deepEqual(rulesTableRows(kind).map((r) => r[0]), headers)
      const prompt = buildGptPrompt(kind)
      const listed = [...prompt.matchAll(/^(\d+)\. (.+)$/gm)].map((m) => [Number(m[1]), m[2]])
      const orderList = listed.slice(0, headers.length)
      assert.deepEqual(orderList.map((x) => x[1]), headers, kind)
      assert.deepEqual(orderList.map((x) => x[0]), headers.map((_, i) => i + 1))
      // в блоке «СТОЛБЦЫ И ФОРМАТЫ» — те же заголовки в том же порядке
      const details = [...prompt.split('СТОЛБЦЫ И ФОРМАТЫ')[1].split('ПРАВИЛА')[0].matchAll(/^\d+\. (.+?) — (обязательный|необязательный)\./gm)]
      assert.deepEqual(details.map((m) => m[1]), headers, kind)
      assert.deepEqual(details.map((m) => m[2] === 'обязательный'), schemaOf(kind).columns.map((c) => !!c.required))
    }
  })

  it('допустимые значения фиксированных списков — в правилах и промте, одинаково', () => {
    const expected = {
      'kp_rates:Вид': ['Материал', 'Работа'],
      'counterparties:Статус': ['Действующий', 'Малые суммы', 'Чёрный список'],
      'objects:Статус': ['Основное строительство', 'Гарантийное обслуживание'],
    }
    for (const [id, values] of Object.entries(expected)) {
      const [kind, header] = id.split(':')
      const col = schemaOf(kind).columns.find((c) => c.header === header)
      assert.deepEqual(allowedValues(col), values)
      assert.ok(buildGptPrompt(kind).includes(`Допустимые значения: ${values.join(', ')}.`), id)
      assert.ok(rulesText(kind).includes(`Допустимые значения: ${values.join(', ')}.`), id)
      const row = rulesTableRows(kind).find((r) => r[0] === header)
      assert.equal(row[3], values.join(', '))
    }
    // у остальных столбцов фиксированных списков нет
    assert.deepEqual(allowedValues(schemaOf('kp_rates').columns.find((c) => c.header === 'Подрядчик')), [])
  })

  it('форматы и ограничения столбцов — в правилах и промте одним текстом', () => {
    for (const kind of REF_KINDS) {
      const prompt = buildGptPrompt(kind)
      const rules = rulesText(kind)
      for (const col of schemaOf(kind).columns) {
        const limits = limitsText(col)
        if (!limits) continue
        assert.ok(prompt.includes(`Ограничения: ${limits}.`), `${kind}/${col.key}: промт`)
        assert.ok(rules.includes(`(${limits})`), `${kind}/${col.key}: правила`)
      }
    }
    const kpPrompt = buildGptPrompt('kp_rates')
    assert.match(kpPrompt, /ДД\.ММ\.ГГГГ/)
    assert.match(kpPrompt, /не больше 2 знаков после запятой/)
  })

  it('правила для людей: общие правила, обязательные столбцы и примеры лежат на листе и в подсказке', () => {
    for (const kind of REF_KINDS) {
      const text = rulesText(kind)
      GENERAL_RULES.forEach((r) => assert.ok(text.includes(r), `${kind}: ${r}`))
      for (const col of schemaOf(kind).columns) {
        assert.ok(text.includes(col.header), `${kind}: ${col.header}`)
        if (col.required) assert.ok(text.includes(`${col.header} (обязательный)`), `${kind}: обязательный ${col.header}`)
      }
      assert.ok(text.includes(`Не больше ${String(REF_ROWS_MAX).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} строк в книге`))
      assert.deepEqual(rulesLines(kind).slice(-schemaOf(kind).columns.length).length, schemaOf(kind).columns.length)
    }
    const wb = XLSX.read(bookToBytes(XLSX, buildExportBook(XLSX, 'objects', [], REFS)), { type: 'array' })
    assert.deepEqual(wb.SheetNames.slice(1), [RULES_SHEET])
    assert.equal(wb.Sheets[RULES_SHEET].A1.v, rulesLines('objects')[0])
    assert.equal(XLSX.read(bookToBytes(XLSX, buildTemplateBook(XLSX, 'objects')), { type: 'array' }).Sheets[RULES_SHEET].A1.v, rulesLines('objects')[0])
  })
})

describe('Промт для GPT', () => {
  it('задача, вид ответа, правила и примеры: без выдумывания, пустой «Код записи», одна строка — одна позиция, без итогов и объединённых ячеек', () => {
    for (const kind of REF_KINDS) {
      const schema = schemaOf(kind)
      const prompt = buildGptPrompt(kind)
      assert.ok(prompt.includes(`справочник «${schema.title}»`), kind)
      assert.match(prompt, /книга Excel \(\.xlsx\) с одним листом «/i)
      assert.ok(prompt.includes(`с одним листом «${schema.sheetName}»`), kind)
      assert.match(prompt, /Столбец «Код записи» оставляй пустым у всех строк/)
      assert.match(prompt, /Одна строка таблицы — одна позиция/)
      assert.match(prompt, /Ничего не выдумывай: если значения в документах нет — оставь ячейку пустой/)
      assert.match(prompt, /итоговых строк/)
      assert.match(prompt, /объединённых ячеек/)
      assert.match(prompt, /Строк в книге — не больше 25 000/)
      assert.match(prompt, /ПРИМЕРЫ СТРОК \(вымышленные/)
      // каждый пример схемы показан в промте
      for (const ex of schema.examples) {
        const firstFilled = schema.columns.find((c) => c.key !== 'code' && ex[c.key] !== undefined && ex[c.key] !== '')
        assert.ok(prompt.includes(String(ex[firstFilled.key]).replace('.', ',')) || prompt.includes(String(ex[firstFilled.key])), `${kind}: пример ${firstFilled.key}`)
      }
    }
  })

  it('цена — за единицу с НДС (цены КП и СУ-10)', () => {
    assert.match(buildGptPrompt('kp_rates'), /Цена — за одну единицу измерения, с НДС/)
    assert.match(buildGptPrompt('supply_rates'), /Цена — за одну единицу измерения, с НДС/)
    assert.match(buildGptPrompt('kp_rates'), /Цена за единицу с НДС, в рублях/)
  })

  it('данных портала в промте нет: функция принимает только вид справочника; ни имён, ни кодов, ни ИНН из справочников портала', () => {
    assert.equal(buildGptPrompt.length, 1)
    const portalStrings = new Set()
    for (const list of [REFS.counterparties, REFS.objects, REFS.workTypes]) for (const x of list) portalStrings.add(x.name)
    for (const t of REFS.tenders) portalStrings.add(t.work_description)
    for (const c of REFS.counterparties) if (c.inn) portalStrings.add(c.inn)
    for (const rows of [KP_CURRENT, SUPPLY_CURRENT, CP_CURRENT, OBJECTS_CURRENT]) {
      for (const r of rows) {
        for (const v of [r.item_name?.trim(), r.name, r.address, r.note, r.contractor_label, r.developer]) if (v) portalStrings.add(String(v).trim())
      }
    }
    for (const kind of REF_KINDS) {
      const prompt = buildGptPrompt(kind)
      for (const s of portalStrings) assert.ok(!prompt.includes(s), `${kind}: в промте найдено «${s}»`)
      assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.test(prompt), `${kind}: uuid`)
      assert.ok(!/@(?!example\.com)/.test(prompt), `${kind}: чужая почта`)
    }
    // шаблон и правила (для людей) — тоже без данных портала
    for (const kind of REF_KINDS) {
      const text = `${rulesText(kind)}\n${JSON.stringify(templateTable(kind))}`
      for (const s of portalStrings) assert.ok(!text.includes(s), `${kind}: в правилах и шаблоне найдено «${s}»`)
    }
  })

  it('виды работ портала в промте не перечисляются: нужное сопоставление делает загрузка', () => {
    const prompt = buildGptPrompt('counterparties')
    assert.match(prompt, /Виды работ организации через запятую, как названы в документах/)
    for (const wt of REFS.workTypes) assert.ok(!prompt.includes(wt.name))
    assert.match(prompt, /Контактных лиц \(ФИО, телефоны\) в таблицу не добавляй/)
  })

  it('промт для людей и для GPT различаются там, где подсказка про портал GPT не нужна', () => {
    const prompt = buildGptPrompt('kp_rates')
    assert.ok(!prompt.includes('вы выберете'))
    assert.ok(!prompt.includes('(файл в портале)'))
    assert.ok(rulesText('kp_rates').includes('(файл в портале)'))
    assert.equal(schemaOf('kp_rates').columns.find((c) => c.key === 'doc').hint.includes('(файл в портале)'), true)
  })
})
