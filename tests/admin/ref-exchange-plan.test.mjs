// Обмен справочников → план загрузки (utils/refExchange/plan): новые и изменяемые строки, «без изменений», ошибки, ссылки на
// записи портала (по ИНН и названию, дубль ИНН, удалённый подрядчик, тендер и объект строки), сопоставление в окне, «похожее
// уже есть», повторы СУ-10, побочные действия (ЧС, статус объекта), итог, признак «можно записать» и p_rows по контракту
// этапов 1 и 2. Без базы и браузера; данные вымышлены.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  CP, CP_CURRENT, KP_CURRENT, OB, OBJECTS_CURRENT, REFS, SUPPLY_CURRENT, TD, TODAY, WT, uid,
} from './lib/ref-exchange-fixtures.mjs'
import { parseRefGrid } from '../../src/utils/refExchange/parse.js'
import { buildApplyPayload, fileRowOfServerError, planRefImport } from '../../src/utils/refExchange/plan.js'
import { readCurrent } from '../../src/utils/refExchange/records.js'
import { exportTable } from '../../src/utils/refExchange/workbook.js'
import { schemaOf } from '../../src/utils/refExchange/schemas.js'

const headersOf = (kind) => schemaOf(kind).columns.map((c) => c.header)
// Строка книги из объекта «ключ столбца → значение»; остальные ячейки пусты.
const rowOf = (kind, obj) => schemaOf(kind).columns.map((c) => obj[c.key] ?? '')
const CURRENT = { kp_rates: KP_CURRENT, supply_rates: SUPPLY_CURRENT, counterparties: CP_CURRENT, objects: OBJECTS_CURRENT }

function plan(kind, rows, opts = {}) {
  const header = opts.headers || headersOf(kind)
  const grid = [header, ...rows]
  const parsed = parseRefGrid(kind, grid, { today: TODAY })
  assert.equal(parsed.ok, true, JSON.stringify(parsed.headerErrors || parsed.error))
  return planRefImport({
    kind, parsed, current: opts.current ?? CURRENT[kind], refs: opts.refs ?? REFS, choices: opts.choices || {},
    accountCounts: opts.accountCounts || null, fileName: opts.fileName || 'файл.xlsx', includeUnchanged: !!opts.includeUnchanged,
  })
}
const kp = (obj) => rowOf('kp_rates', obj)
const KP_NEW = {
  item_type: 'Материал', item_name: 'Профиль потолочный', unit: 'м', price: 140, counterparty: 'ООО «Альфа-Снаб»', rate_date: '01.12.2026',
}

describe('План загрузки: цены КП, новые строки и ссылки', () => {
  it('строка без кода — новая: подрядчик по ИНН, объект по названию, тендер по номеру; в values — столбцы базы по контракту', () => {
    const p = plan('kp_rates', [kp({
      ...KP_NEW, counterparty: 'Альфа', counterparty_inn: '5001000001', object: 'жк берёзка 1', tender: '№ 9001', doc: 'https://example.com/d', note: ' Заметка ',
    })])
    const r = p.rows[0]
    assert.equal(r.status, 'new')
    assert.equal(r.op, 'insert')
    assert.deepEqual(r.values, {
      item_type: 'material', item_name: 'Профиль потолочный', unit: 'м', price: 140, counterparty_id: CP.alfa, object_id: OB.b1, tender_id: TD.t1,
      rate_date: '2026-12-01', doc_url: 'https://example.com/d', note: 'Заметка',
    })
    assert.deepEqual(p.summary, { total: 1, new: 1, update: 0, same: 0, error: 0, similar: 0, excluded: 0 })
    assert.equal(p.canApply, true)
    assert.deepEqual(p.unmatched, [])
  })

  it('подрядчик: по названию без ИНН (регистр, кавычки, форма организации), ИНН главнее названия', () => {
    const byName = plan('kp_rates', [kp({ ...KP_NEW, counterparty: 'бета монтаж' })])
    assert.equal(byName.rows[0].values.counterparty_id, CP.beta)
    const byInn = plan('kp_rates', [kp({ ...KP_NEW, counterparty: 'Совсем другое название', counterparty_inn: '5002000002' })])
    assert.equal(byInn.rows[0].values.counterparty_id, CP.beta)
    const noInnInDb = plan('kp_rates', [kp({ ...KP_NEW, counterparty: 'ИП Эпсилонов' })])
    assert.equal(noInnInDb.rows[0].values.counterparty_id, CP.noInn)
  })

  it('дубль ИНН: название выбирает среди дублей, иначе — окно с кандидатами; удалённый подрядчик не кандидат', () => {
    const narrowed = plan('kp_rates', [kp({ ...KP_NEW, counterparty: 'ООО «Дельта Плюс»', counterparty_inn: '5004000004' })])
    assert.equal(narrowed.rows[0].values.counterparty_id, CP.deltaPlus)
    const many = plan('kp_rates', [kp({ ...KP_NEW, counterparty: 'Неизвестная фирма', counterparty_inn: '5004000004' })])
    assert.equal(many.canApply, false)
    assert.equal(many.unmatched.length, 1)
    assert.equal(many.unmatched[0].reason, 'найдено несколько подходящих')
    assert.deepEqual(many.unmatched[0].candidates.map((c) => c.id).sort(), [CP.delta, CP.deltaPlus].sort())
    const deleted = plan('kp_rates', [kp({ ...KP_NEW, counterparty: 'ООО «Гамма-Строй»', counterparty_inn: '5003000003' })])
    assert.equal(deleted.unmatched.length, 1)
    assert.ok(!deleted.unmatched[0].candidates.some((c) => c.id === CP.gamma))
  })

  it('название совпало, а ИНН у найденного другой — это не он: окно с подсказкой', () => {
    const p = plan('kp_rates', [kp({ ...KP_NEW, counterparty: 'ООО «Альфа-Снаб»', counterparty_inn: '9999999999' })])
    assert.equal(p.unmatched.length, 1)
    assert.equal(p.unmatched[0].type, 'counterparty')
    assert.equal(p.unmatched[0].inn, '9999999999')
    assert.deepEqual(p.unmatched[0].candidates.map((c) => c.id), [CP.alfa])
    assert.equal(p.canApply, false)
  })

  it('тендер: номер, описание работ, тендер другого объекта — не он', () => {
    const num = plan('kp_rates', [kp({ ...KP_NEW, tender: '№ 9002' })])
    assert.equal(num.rows[0].values.tender_id, TD.t2)
    const text = plan('kp_rates', [kp({ ...KP_NEW, tender: 'Благоустройство  двора' })])
    assert.equal(text.rows[0].values.tender_id, TD.noNumber)
    const other = plan('kp_rates', [kp({ ...KP_NEW, object: 'ЖК Берёзка 1', tender: '№ 9002' })])
    assert.equal(other.unmatched.length, 1)
    assert.equal(other.unmatched[0].type, 'tender')
    assert.deepEqual(other.unmatched[0].candidates.map((c) => c.id), [TD.t2])
  })

  it('несопоставленное значение собирается один раз на все строки с ним; выбор применяется ко всем', () => {
    const rows = [
      kp({ ...KP_NEW, object: 'Неведомый дом', item_name: 'Первая' }),
      kp({ ...KP_NEW, object: 'неведомый  ДОМ', item_name: 'Вторая' }),
      kp({ ...KP_NEW, object: 'Корпус Ромашка', item_name: 'Третья' }),
    ]
    const open = plan('kp_rates', rows)
    assert.equal(open.unmatched.length, 1)
    assert.equal(open.unmatched[0].count, 2)
    assert.deepEqual(open.unmatched[0].rowNos, [2, 3])
    assert.equal(open.unmatched[0].open, true)
    assert.equal(open.unmatched[0].allowText, false)
    assert.equal(open.canApply, false)
    assert.deepEqual(open.blockers, ['не сопоставлено значений: 1'])
    assert.equal(open.payload, null)

    const key = open.unmatched[0].key
    const chosen = plan('kp_rates', rows, { choices: { mappings: { [key]: { id: OB.b2 } } } })
    assert.deepEqual(chosen.rows.map((r) => r.values.object_id), [OB.b2, OB.b2, OB.romashka])
    assert.equal(chosen.unmatched[0].open, false)
    assert.equal(chosen.canApply, true)

    const skipped = plan('kp_rates', rows, { choices: { mappings: { [key]: { exclude: true } } } })
    assert.deepEqual(skipped.rows.map((r) => r.status), ['excluded', 'excluded', 'new'])
    assert.match(skipped.rows[0].reason, /значение «Неведомый дом» не загружать/)
    assert.equal(skipped.canApply, true)
    assert.equal(skipped.summary.excluded, 2)
  })

  it('подрядчик и тендер выбираются в окне: выбор применяется ко всем строкам с этим значением', () => {
    const rows = [
      kp({ ...KP_NEW, counterparty: 'ООО «Омега»', tender: 'Работы на дворе', item_name: 'Первая' }),
      kp({ ...KP_NEW, counterparty: 'ооо «омега»', tender: 'Работы на дворе', item_name: 'Вторая' }),
    ]
    const open = plan('kp_rates', rows)
    assert.deepEqual(open.unmatched.map((g) => [g.type, g.count, g.rowNos]), [['counterparty', 2, [2, 3]], ['tender', 2, [2, 3]]])
    const mappings = { [open.unmatched[0].key]: { id: CP.beta }, [open.unmatched[1].key]: { id: TD.noNumber } }
    const p = plan('kp_rates', rows, { choices: { mappings } })
    assert.deepEqual(p.rows.map((r) => [r.values.counterparty_id, r.values.tender_id]), [[CP.beta, TD.noNumber], [CP.beta, TD.noNumber]])
    assert.equal(p.canApply, true)
  })

  it('негодный выбор (удалённый подрядчик, «оставить текстом» у КП) не засчитывается', () => {
    const rows = [kp({ ...KP_NEW, counterparty: 'Неизвестная фирма' })]
    const key = plan('kp_rates', rows).unmatched[0].key
    const deleted = plan('kp_rates', rows, { choices: { mappings: { [key]: { id: CP.gamma } } } })
    assert.equal(deleted.canApply, false)
    const text = plan('kp_rates', rows, { choices: { mappings: { [key]: { text: true } } } })
    assert.equal(text.canApply, false)
  })

  it('строка отмечена «не загружать» — выпадает из итога, её значения больше не блокируют', () => {
    const rows = [kp({ ...KP_NEW, object: 'Неведомый дом' }), kp({ ...KP_NEW, item_name: 'Другая' })]
    const p = plan('kp_rates', rows, { choices: { excluded: [2] } })
    assert.deepEqual(p.rows.map((r) => r.status), ['excluded', 'new'])
    assert.equal(p.unmatched.length, 0)
    assert.equal(p.canApply, true)
    assert.equal(p.payload.rows.length, 1)
  })
})

describe('План загрузки: цены КП, обновление по коду', () => {
  const edit = (id, obj) => kp({ code: id, ...cells(id), ...obj })
  // Ячейки строки, как их пишет выгрузка (ненормализованные значения базы выгрузка пишет в нормализованном виде).
  function cells(id) {
    const r = KP_CURRENT.find((x) => x.id === id)
    const cp = REFS.counterparties.find((c) => c.id === r.counterparty_id)
    return {
      item_type: r.item_type === 'work' ? 'Работа' : 'Материал', item_name: r.item_name.trim().replace(/\s+/g, ' '), unit: (r.unit || '').trim(), price: Number(r.price),
      counterparty: cp.name, counterparty_inn: cp.inn || '', object: REFS.objects.find((o) => o.id === r.object_id)?.name || '',
      tender: (() => {
        const t = REFS.tenders.find((x) => x.id === r.tender_id)
        return t ? (t.public_tender_number ? `№ ${t.public_tender_number}` : t.work_description) : ''
      })(),
      rate_date: r.rate_date.split('-').reverse().join('.'),
      doc: r.s3_document_id ? '(файл в портале)' : (r.doc_url || ''), note: (r.note || '').replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').trim(),
    }
  }

  it('изменилась цена и примечание — «изменится»: values только они, expect — все отслеживаемые столбцы как в базе', () => {
    const p = plan('kp_rates', [edit(uid(101), { price: 1300, note: 'Новая заметка' })])
    const r = p.rows[0]
    assert.equal(r.status, 'update')
    assert.equal(r.op, 'update')
    assert.equal(r.id, uid(101))
    assert.deepEqual(r.values, { price: 1300, note: 'Новая заметка' })
    assert.deepEqual(r.expect, {
      item_type: 'material', item_name: 'Плитка керамическая', unit: 'м2', price: 1250.5, counterparty_id: CP.alfa, object_id: OB.b1, tender_id: TD.t1,
      rate_date: '2026-10-05', doc_url: 'https://example.com/kp/1', s3_document_id: null, note: 'С доставкой',
    })
    assert.deepEqual(r.changes, [
      { key: 'price', header: 'Цена за ед. с НДС, ₽', before: '1250,5', after: '1300' },
      { key: 'note', header: 'Примечание', before: 'С доставкой', after: 'Новая заметка' },
    ])
    assert.equal(r.reason, 'Изменится: Цена за ед. с НДС, ₽: 1250,5 → 1300; Примечание: С доставкой → Новая заметка')
  })

  it('expect — значения как прочитаны: ненормализованный текст и цена строкой приводятся только по типу колонки', () => {
    const p = plan('kp_rates', [edit(uid(108), { price: 0.6 })])
    assert.equal(p.rows[0].expect.price, 0.5)
    assert.equal(p.rows[0].expect.unit, null)
    const p2 = plan('kp_rates', [edit(uid(102), { price: 500 })])
    assert.equal(p2.rows[0].expect.item_name, '  Укладка   плитки ')
    assert.equal(p2.rows[0].expect.unit, ' м2 ')
    assert.equal(p2.rows[0].expect.note, 'Цена\n  с работой  ')
  })

  it('ничего не изменилось, в том числе после нормализации, — «без изменений»; в p_rows такие строки не идут', () => {
    const p = plan('kp_rates', [edit(uid(101), {}), edit(uid(102), {}), edit(uid(105), { price: 215 })])
    assert.deepEqual(p.rows.map((r) => r.status), ['same', 'same', 'update'])
    assert.deepEqual(p.rows[0].values, {})
    assert.equal(p.summary.same, 2)
    assert.equal(p.payload.rows.length, 1)
    assert.deepEqual(p.payload.rowNos, [4])
    assert.equal(p.payload.unchanged, 2)
  })

  it('число и дата другим видом, но те же значения — «без изменений»', () => {
    const p = plan('kp_rates', [edit(uid(101), { price: '1 250,50', rate_date: 46300, item_name: 'ПЛИТКА КЕРАМИЧЕСКАЯ'.toLowerCase().replace(/^./, 'П') })])
    assert.equal(p.rows[0].status, 'same')
  })

  it('пустая ячейка очищает значение, а столбца в файле нет — значение не трогается', () => {
    const cleared = plan('kp_rates', [edit(uid(101), { note: '', object: '', tender: '', unit: '' })])
    assert.deepEqual(cleared.rows[0].values, { note: null, object_id: null, tender_id: null, unit: null })
    const noOptional = ['Код записи', 'Вид', 'Наименование', 'Цена за ед. с НДС, ₽', 'Подрядчик', 'Дата расценки']
    const partial = plan('kp_rates', [[uid(101), 'Материал', 'Плитка керамическая', 1250.5, 'ООО «Альфа-Снаб»', '05.10.2026']], { headers: noOptional })
    assert.equal(partial.rows[0].status, 'same')
    const partialChange = plan('kp_rates', [[uid(101), 'Материал', 'Плитка керамическая', 999, 'ООО «Альфа-Снаб»', '05.10.2026']], { headers: noOptional })
    assert.deepEqual(partialChange.rows[0].values, { price: 999 })
  })

  it('код не найден, код повторяется — ошибки строк; хорошая строка не страдает', () => {
    const p = plan('kp_rates', [
      kp({ ...KP_NEW, code: uid(999) }),
      edit(uid(101), { price: 1 }),
      edit(uid(101), { price: 2 }),
    ])
    assert.deepEqual(p.rows.map((r) => r.status), ['error', 'update', 'error'])
    assert.equal(p.rows[0].reason, 'запись с таким кодом не найдена')
    assert.match(p.rows[2].reason, /код повторяется: запись уже есть в строке 3/)
    assert.equal(p.canApply, false)
    assert.deepEqual(p.blockers, ['ошибок: 2'])
  })

  it('ссылки не меняли: удалённый подрядчик, дубль ИНН, объект и тендер из разных объектов сохраняются без распознавания', () => {
    const p = plan('kp_rates', [
      edit(uid(103), { price: 400 }),
      edit(uid(104), { price: 80 }),
      edit(uid(105), { price: 220 }),
      edit(uid(107), { price: 950 }),
    ])
    assert.deepEqual(p.rows.map((r) => r.status), ['update', 'update', 'update', 'update'])
    assert.deepEqual(p.rows.map((r) => Object.keys(r.values)), [['price'], ['price'], ['price'], ['price']])
    assert.deepEqual(p.unmatched, [])
    assert.equal(p.canApply, true)
  })

  it('ссылку изменили — распознавание заново; у удалённого подрядчика новое название — окно', () => {
    const p = plan('kp_rates', [edit(uid(103), { counterparty: 'ООО «Бета-Монтаж»', counterparty_inn: '5002000002' })])
    assert.deepEqual(p.rows[0].values, { counterparty_id: CP.beta })
    assert.deepEqual(p.rows[0].changes, [{ key: 'counterparty', header: 'Подрядчик', before: 'ООО «Гамма-Строй»', after: 'ООО «Бета-Монтаж»' }])
    const unknown = plan('kp_rates', [edit(uid(103), { counterparty: 'ООО «Омега»', counterparty_inn: '' })])
    assert.equal(unknown.unmatched.length, 1)
    assert.equal(unknown.rows[0].status, 'update')
    assert.equal(unknown.canApply, false)
  })

  it('устаревшее значение базы в неизменённой ячейке не мешает, а такое же в изменённой — ошибка', () => {
    const legacy = [{ ...KP_CURRENT[0], doc_url: 'C:\\старый путь.pdf', unit: 'x'.repeat(60) }]
    const same = plan('kp_rates', [kp({ code: uid(101), ...cells(uid(101)), doc: 'C:\\старый путь.pdf', unit: 'x'.repeat(60), note: 'С доставкой', price: 1250.5 })], { current: legacy })
    assert.equal(same.rows[0].status, 'same')
    const changed = plan('kp_rates', [kp({ code: uid(101), ...cells(uid(101)), doc: 'C:\\другой путь.pdf', unit: 'x'.repeat(61) })], { current: legacy })
    assert.equal(changed.rows[0].status, 'error')
    assert.equal(changed.rows[0].errors.length, 2)
  })

  it('длинное примечание, оставшееся в базе, в неизменённой ячейке не мешает (многострочный текст сравнивается построчно)', () => {
    const note = `Строка 1\n${'x'.repeat(2100)}`
    const legacy = [{ ...KP_CURRENT[0], note }]
    const p = plan('kp_rates', [kp({ code: uid(101), ...cells(uid(101)), note, price: 1300 })], { current: legacy })
    assert.equal(p.rows[0].status, 'update')
    assert.deepEqual(p.rows[0].values, { price: 1300 })
    const longer = plan('kp_rates', [kp({ code: uid(101), ...cells(uid(101)), note: `${note}!`, price: 1300 })], { current: legacy })
    assert.equal(longer.rows[0].status, 'error')
  })

  it('документ: файл в портале не трогается; ссылка заменяет файл (s3_document_id: null); отметка без файла — ошибка', () => {
    const keep = plan('kp_rates', [edit(uid(106), { price: 20 })])
    assert.deepEqual(keep.rows[0].values, { price: 20 })
    const replace = plan('kp_rates', [edit(uid(106), { doc: 'https://example.com/new.pdf' })])
    assert.deepEqual(replace.rows[0].values, { doc_url: 'https://example.com/new.pdf', s3_document_id: null })
    assert.equal(replace.rows[0].expect.s3_document_id, uid(901))
    assert.deepEqual(replace.rows[0].changes.map((c) => [c.before, c.after]), [['(файл в портале)', 'https://example.com/new.pdf']])
    assert.equal(replace.warnings.find((w) => w.code === 'kp_file_unlink').rowNos[0], 2)
    const empty = plan('kp_rates', [edit(uid(106), { doc: '' })])
    assert.equal(empty.rows[0].status, 'same')
    const noFile = plan('kp_rates', [edit(uid(101), { doc: '(файл в портале)' }), kp({ ...KP_NEW, doc: '(файл в портале)' })])
    assert.deepEqual(noFile.rows.map((r) => r.status), ['error', 'error'])
    assert.match(noFile.rows[1].reason, /бывает только у строки, к которой уже прикреплён файл/)
    const clear = plan('kp_rates', [edit(uid(107), { doc: '' })])
    assert.deepEqual(clear.rows[0].values, { doc_url: null })
  })

  it('дата из будущего у «Даты расценки» — ошибка строки', () => {
    const p = plan('kp_rates', [kp({ ...KP_NEW, rate_date: '31.12.2026' })])
    assert.equal(p.rows[0].status, 'error')
    assert.match(p.rows[0].reason, /Дата расценки: дата из будущего/)
    // Завтра (по Москве) сервер ещё принимает.
    assert.equal(plan('kp_rates', [kp({ ...KP_NEW, rate_date: '10.12.2026' })]).rows[0].status, 'new')
  })
})

describe('План загрузки: «похожее уже есть»', () => {
  it('цена КП без кода, совпавшая с имеющейся (подрядчик, наименование, единица, цена, дата), — предупреждение, не блокировка', () => {
    const p = plan('kp_rates', [kp({
      item_type: 'Материал', item_name: 'плитка  Керамическая', unit: 'м2', price: 1250.5, counterparty: 'ООО «Альфа-Снаб»', rate_date: '05.10.2026',
    })])
    const r = p.rows[0]
    assert.equal(r.status, 'new')
    assert.equal(r.similar.forced, false)
    assert.equal(r.similar.matches[0].code, uid(101))
    assert.match(r.reason, /Похожее уже есть: ООО «Альфа-Снаб» · Плитка керамическая · 1250,5 ₽ · 05.10.2026/)
    assert.equal(p.summary.similar, 1)
    assert.equal(p.canApply, true)
  })

  it('флажок «не добавлять» исключает строку; без него она добавляется', () => {
    const rows = [kp({ item_type: 'Материал', item_name: 'Плитка керамическая', unit: 'м2', price: 1250.5, counterparty: 'ООО «Альфа-Снаб»', rate_date: '05.10.2026' }), kp(KP_NEW)]
    const skipped = plan('kp_rates', rows, { choices: { skipSimilar: [2] } })
    assert.deepEqual(skipped.rows.map((r) => r.status), ['excluded', 'new'])
    assert.equal(skipped.rows[0].reason, 'не добавлять: похожее уже есть')
    assert.deepEqual(skipped.summary, { total: 2, new: 1, update: 0, same: 0, error: 0, similar: 1, excluded: 1 })
    assert.equal(skipped.payload.rows.length, 1)
    assert.equal(skipped.payload.file.excluded, 1)
  })

  it('контрагент: тот же ИНН, а без ИНН — то же название у записи тоже без ИНН; удалённый показывается как удалённый', () => {
    const byInn = plan('counterparties', [rowOf('counterparties', { name: 'ООО «Другое название»', inn: '5001000001' })])
    assert.equal(byInn.rows[0].similar.matches[0].code, CP.alfa)
    const byName = plan('counterparties', [rowOf('counterparties', { name: 'ип  ЭПСИЛОНОВ' })])
    assert.equal(byName.rows[0].similar.matches[0].code, CP.noInn)
    const notByName = plan('counterparties', [rowOf('counterparties', { name: 'ООО «Альфа-Снаб»' })])
    assert.equal(notByName.rows[0].similar, null)
    const deleted = plan('counterparties', [rowOf('counterparties', { name: 'Гамма заново', inn: '5003000003' })])
    assert.match(deleted.rows[0].similar.matches[0].label, /— удалён/)
  })

  it('объект: то же нормализованное название', () => {
    const p = plan('objects', [rowOf('objects', { name: 'жк берёзка  2!', address: 'Другой адрес' })])
    assert.equal(p.rows[0].similar.matches[0].code, OB.b2)
    assert.match(p.rows[0].reason, /Похожее уже есть: ЖК Берёзка 2 \(г\. Тестоград, ул\. Парковая, 7\)/)
  })

  it('похожее ищется только у новых строк: обновление по коду не помечается', () => {
    const p = plan('counterparties', [rowOf('counterparties', { code: CP.beta, name: 'ООО «Бета-Монтаж»', inn: '5001000001' })])
    assert.equal(p.rows[0].similar, null)
  })
})

describe('План загрузки: цены СУ-10', () => {
  const sp = (obj) => rowOf('supply_rates', obj)
  const SUP_NEW = { item_name: 'Кабель NYM 3х1,5', unit: 'м', price: 55, rate_date: '01.12.2026' }

  it('новая строка: пустой источник — «СУ-10», объект распознан — id и текст из файла, тендер — по номеру', () => {
    const p = plan('supply_rates', [sp({ ...SUP_NEW, object: 'берёзка 1', tender: '№ 9001' })])
    assert.deepEqual(p.rows[0].values, {
      source_name: 'СУ-10', object_id: OB.b1, object_label: 'берёзка 1', item_name: 'Кабель NYM 3х1,5', unit: 'м', price: 55, tender_id: TD.t1, tender_label: '№ 9001',
      rate_date: '2026-12-01', contractor_label: null, doc_number: null, order_number: null, source_file: null, invoice_url: null,
    })
    assert.equal(p.canApply, true)
  })

  it('объект и тендер можно оставить текстом — третий выбор окна; у цен КП его нет', () => {
    const rows = [sp({ ...SUP_NEW, object: 'Дом у реки', tender: 'Прокладка кабеля' })]
    const open = plan('supply_rates', rows)
    assert.equal(open.unmatched.length, 2)
    assert.ok(open.unmatched.every((g) => g.allowText))
    const mappings = Object.fromEntries(open.unmatched.map((g) => [g.key, { text: true }]))
    const p = plan('supply_rates', rows, { choices: { mappings } })
    assert.equal(p.canApply, true)
    assert.deepEqual([p.rows[0].values.object_id, p.rows[0].values.object_label, p.rows[0].values.tender_id, p.rows[0].values.tender_label], [null, 'Дом у реки', null, 'Прокладка кабеля'])
    const byId = plan('supply_rates', rows, { choices: { mappings: { [open.unmatched[0].key]: { id: OB.romashka }, [open.unmatched[1].key]: { text: true } } } })
    assert.deepEqual([byId.rows[0].values.object_id, byId.rows[0].values.object_label], [OB.romashka, 'Дом у реки'])
  })

  it('точный повтор уже имеющейся цены без кода — «уже в реестре», исключается принудительно', () => {
    const p = plan('supply_rates', [
      sp({ source_name: 'СУ-10', object: 'ЖК Берёзка 1', item_name: 'Провод  ПВС 2х1,5', unit: 'м', price: 95.5, rate_date: '05.10.2026' }),
      sp({ ...SUP_NEW }),
    ])
    assert.deepEqual(p.rows.map((r) => r.status), ['excluded', 'new'])
    assert.equal(p.rows[0].similar.forced, true)
    assert.equal(p.rows[0].similar.matches[0].code, 'a'.repeat(32))
    assert.match(p.rows[0].reason, /уже в реестре/)
    assert.deepEqual(p.summary, { total: 2, new: 1, update: 0, same: 0, error: 0, similar: 1, excluded: 1 })
  })

  it('повтор строки внутри файла по ключу уникального индекса — ошибка второй строки; исключённый повтор не мешает', () => {
    const rows = [sp({ ...SUP_NEW, object: 'Дом у реки' }), sp({ ...SUP_NEW, unit: 'М.', object: 'дом у реки' }), sp({ ...SUP_NEW, source_name: 'Сайт' })]
    const mappings = Object.fromEntries(plan('supply_rates', rows).unmatched.map((g) => [g.key, { text: true }]))
    const p = plan('supply_rates', rows, { choices: { mappings } })
    assert.deepEqual(p.rows.map((r) => r.status), ['new', 'error', 'new'])
    assert.match(p.rows[1].reason, /повтор строки 2 файла/)
    const skipped = plan('supply_rates', rows, { choices: { mappings, excluded: [3] } })
    assert.deepEqual(skipped.rows.map((r) => r.status), ['new', 'excluded', 'new'])
  })

  it('обновление по коду: дата сравнивается днём по Москве, а в expect уходит день, не метка времени', () => {
    const base = {
      code: 'a'.repeat(32), source_name: 'СУ-10', object: 'ЖК Берёзка 1', item_name: 'Провод ПВС 2х1,5', unit: 'м', price: 95.5, tender: '№ 9001', rate_date: '05.10.2026',
      contractor_label: 'Альфа', doc_number: '101', source_file: 'счета/101.pdf', invoice_url: 'https://example.com/i/101',
    }
    const same = plan('supply_rates', [sp(base)])
    assert.equal(same.rows[0].status, 'same')
    const changed = plan('supply_rates', [sp({ ...base, price: 99, order_number: 'Заявка 9' })])
    assert.deepEqual(changed.rows[0].values, { price: 99, order_number: 'Заявка 9' })
    assert.equal(changed.rows[0].expect.rate_date, '2026-10-05')
    assert.deepEqual(Object.keys(changed.rows[0].expect), schemaOf('supply_rates').tracked)
    assert.equal(changed.rows[0].expect.object_label, 'берёзка 1')
  })

  it('обновление, после которого ключ совпал бы с другой строкой реестра или файла, — ошибка', () => {
    const existing = [...SUPPLY_CURRENT, { ...SUPPLY_CURRENT[0], id: 'd'.repeat(32), price: 100 }]
    const collide = plan('supply_rates', [sp({
      code: 'd'.repeat(32), source_name: 'СУ-10', object: 'ЖК Берёзка 1', item_name: 'Провод ПВС 2х1,5', unit: 'м', price: 95.5, tender: '№ 9001', rate_date: '05.10.2026',
      contractor_label: 'Альфа', doc_number: '101', source_file: 'счета/101.pdf', invoice_url: 'https://example.com/i/101',
    })], { current: existing })
    assert.equal(collide.rows[0].status, 'error')
    assert.match(collide.rows[0].reason, /такая цена уже есть в реестре/)
  })

  it('«Источник» пуст у существующей строки — не меняется; название источника без столбца у новой — по умолчанию', () => {
    const p = plan('supply_rates', [sp({ code: 'b'.repeat(32), source_name: '', item_name: 'Фитинг ПНД 25', unit: 'м', price: 62, object: 'Незнакомый дом', tender: 'Монтаж труб', rate_date: '06.10.2026', order_number: 'Заявка 7' })])
    assert.equal(p.rows[0].status, 'update')
    assert.equal('source_name' in p.rows[0].values, false)
    const noCol = ['Код записи', 'Наименование', 'Цена, ₽', 'Дата расценки']
    const q = plan('supply_rates', [['', 'Гвозди', 5, '01.12.2026']], { headers: noCol })
    assert.equal(q.rows[0].values.source_name, 'СУ-10')
    assert.deepEqual(Object.keys(q.rows[0].values).sort(), ['item_name', 'price', 'rate_date', 'source_name'])
  })
})

describe('План загрузки: контрагенты и объекты', () => {
  const cp = (obj) => rowOf('counterparties', obj)
  const ob = (obj) => rowOf('objects', obj)

  it('новый контрагент: статус по умолчанию «active», НДС, виды работ из справочника в каноническом написании', () => {
    const p = plan('counterparties', [cp({ name: 'ООО «Ромашка»', inn: '7700000001', work_type: 'кровельные РАБОТЫ; Электромонтаж, кровельные работы', vat: '22 %' })])
    assert.deepEqual(p.rows[0].values, {
      name: 'ООО «Ромашка»', inn: '7700000001', kpp: null, legal_address: null, actual_address: null, website: null, department: null,
      work_type: 'Кровельные работы, Электромонтаж', status: 'active', vat_rate: 22, vat_exempt: false, notes: null,
    })
  })

  it('вид работ не из справочника — окно; выбор, исключение значения', () => {
    const rows = [cp({ name: 'ООО «Ромашка»', work_type: 'Бурение, Фасадные работы' }), cp({ name: 'ООО «Лютик»', work_type: 'бурение' })]
    const open = plan('counterparties', rows)
    assert.equal(open.unmatched.length, 1)
    assert.equal(open.unmatched[0].type, 'workType')
    assert.equal(open.unmatched[0].count, 2)
    assert.equal(open.unmatched[0].allowText, false)
    const key = open.unmatched[0].key
    const chosen = plan('counterparties', rows, { choices: { mappings: { [key]: { id: WT.electric } } } })
    assert.deepEqual(chosen.rows.map((r) => r.values.work_type), ['Электромонтаж, Фасадные работы', 'Электромонтаж'])
    const skipped = plan('counterparties', rows, { choices: { mappings: { [key]: { exclude: true } } } })
    assert.deepEqual(skipped.rows.map((r) => r.status), ['excluded', 'excluded'])
    assert.equal(skipped.canApply, false)
    assert.deepEqual(skipped.blockers, ['нечего записывать: новых и изменяемых строк нет'])
  })

  it('обновление по коду: НДС, статус «пусто — не менять», очистка полей; удалённый контрагент по коду — ошибка', () => {
    const base = {
      code: CP.alfa, name: 'ООО «Альфа-Снаб»', inn: '5001000001', kpp: '500101001', legal_address: 'г. Тестоград, ул. Ленина, 1', website: 'https://alfa.example.com',
      department: 'Основное строительство', work_type: 'Кровельные работы, Несуществующий вид', status: 'Действующий', vat: '22 %', notes: 'Надёжный\nпартнёр',
    }
    const same = plan('counterparties', [cp(base)])
    assert.equal(same.rows[0].status, 'same')
    const p = plan('counterparties', [cp({ ...base, status: '', vat: 'Без НДС', website: '', notes: 'Другое' })])
    assert.deepEqual(p.rows[0].values, { vat_rate: null, vat_exempt: true, website: null, notes: 'Другое' })
    assert.equal(p.rows[0].expect.vat_rate, 22)
    assert.equal(p.rows[0].expect.vat_exempt, false)
    assert.equal(p.rows[0].expect.work_type, 'Кровельные работы,Несуществующий вид')
    const deleted = plan('counterparties', [cp({ code: CP.gamma, name: 'ООО «Гамма-Строй»' })])
    assert.equal(deleted.rows[0].status, 'error')
    assert.equal(deleted.rows[0].reason, 'запись удалена — обновить её нельзя')
  })

  it('«Чёрный список»: у изменяемых — число учёток под блокировку с дублями ИНН, у новых — отдельное предупреждение', () => {
    const accountCounts = { [CP.delta]: 2, [CP.deltaPlus]: 3, [CP.alfa]: 1 }
    const p = plan('counterparties', [
      cp({ code: CP.delta, name: 'ООО «Дельта»', inn: '5004000004', status: 'Чёрный список', vat: 'Без НДС' }),
      cp({ name: 'ООО «Новая»', inn: '7700000002', status: 'Чёрный список' }),
      cp({ code: CP.alfa, name: 'ООО «Альфа-Снаб»', inn: '5001000001', status: 'Малые суммы', kpp: '500101001', legal_address: 'г. Тестоград, ул. Ленина, 1', website: 'https://alfa.example.com', department: 'Основное строительство', work_type: 'Кровельные работы, Несуществующий вид', vat: '22 %', notes: 'Надёжный\nпартнёр' }),
    ], { accountCounts })
    const upd = p.warnings.find((w) => w.code === 'blacklist_update')
    assert.deepEqual(upd.items, [{ rowNo: 2, code: CP.delta, name: 'ООО «Дельта»', inn: '5004000004', accounts: 5 }])
    assert.match(upd.text, /переходит контрагентов: 1; под блокировку попадёт учёток: 5/)
    assert.match(upd.text, /снятие статуса и отмена загрузки блокировку не снимают/)
    const fresh = p.warnings.find((w) => w.code === 'blacklist_new')
    assert.deepEqual(fresh.rowNos, [3])
    assert.match(fresh.text, /Учётки дублей с тем же ИНН не блокируются — переведите дубль в ЧС отдельно/)
    // без чисел учёток предупреждение остаётся, без числа
    const noCounts = plan('counterparties', [cp({ code: CP.alfa, name: 'ООО «Альфа-Снаб»', status: 'Чёрный список', inn: '5001000001', kpp: '500101001', legal_address: 'г. Тестоград, ул. Ленина, 1', website: 'https://alfa.example.com', department: 'Основное строительство', work_type: 'Кровельные работы, Несуществующий вид', vat: '22 %', notes: 'Надёжный\nпартнёр' })])
    assert.ok(!/попадёт учёток/.test(noCounts.warnings[0].text))
    // уже в ЧС и остаётся в нём — предупреждения нет
    const stays = plan('counterparties', [cp({ code: CP.beta, name: 'ООО «Бета-Монтаж»', inn: '123', status: 'Чёрный список', work_type: 'Электромонтаж' })])
    assert.equal(stays.warnings.length, 0)
  })

  it('объект: новая строка — статус по умолчанию, числа и даты; ошибки точности и пределов', () => {
    const p = plan('objects', [ob({ name: 'ЖК Тополь', address: 'г. Тестоград, ул. 1', budget: '1 500 000,50', total_area: 100.25, latitude: 55.1, longitude: '37,2', planned_end_date: '01.01.2030' })])
    assert.equal(p.rows[0].values.status, 'main_construction')
    assert.equal(p.rows[0].values.budget, 1500000.5)
    assert.equal(p.rows[0].values.planned_end_date, '2030-01-01')
    assert.equal(p.rows[0].values.longitude, 37.2)
    const bad = plan('objects', [ob({ name: 'ЖК Тополь', address: '', latitude: 100, total_area: '1,005' })])
    assert.equal(bad.rows[0].status, 'error')
    assert.deepEqual(bad.rows[0].errors.map((e) => e.key).sort(), ['address', 'latitude', 'total_area'])
  })

  it('объект: смена статуса — предупреждение с числом тендеров, переименование — справка; устаревшие значения не мешают', () => {
    const b1 = { code: OB.b1, name: 'ЖК Берёзка 1', address: 'г. Тестоград, ул. Парковая, 5', description: 'Три корпуса\nи паркинг', developer: 'ООО «Застройщик»', planned_start_date: '01.03.2026', planned_end_date: '31.12.2028', budget: 1500000000, total_area: 54000.5, email: 'не-почта', map_link: 'карта у входа', latitude: 55.751244, longitude: 37.618423 }
    const same = plan('objects', [ob({ ...b1, status: 'Основное строительство' })])
    assert.equal(same.rows[0].status, 'same')
    const p = plan('objects', [
      ob({ ...b1, status: 'Гарантийное обслуживание', name: 'ЖК Берёзка первый' }),
      ob({ code: OB.b2, name: 'ЖК Берёзка 2', address: 'г. Тестоград, ул. Парковая, 7', status: 'Основное строительство' }),
    ])
    const st = p.warnings.find((w) => w.code === 'object_status')
    assert.equal(st.tenders, 3)
    assert.deepEqual(st.items.map((i) => [i.code, i.tenders]), [[OB.b1, 2], [OB.b2, 1]])
    assert.match(st.text, /Смена статуса перепишет отдел у 3 тендеров \(объектов: 2\)/)
    assert.match(st.text, /Отмена загрузки вернёт статус, но отделы перепишутся снова/)
    const rn = p.warnings.find((w) => w.code === 'object_rename')
    assert.equal(rn.level, 'info')
    assert.deepEqual(rn.rowNos, [2])
  })
})

describe('План загрузки: итог и p_rows', () => {
  const KP_SAME = { code: uid(101), item_type: 'Материал', item_name: 'Плитка керамическая', unit: 'м2', price: 1250.5, counterparty: 'ООО «Альфа-Снаб»', counterparty_inn: '5001000001', object: 'ЖК Берёзка 1', tender: '№ 9001', rate_date: '05.10.2026', doc: 'https://example.com/kp/1', note: 'С доставкой' }

  it('итог по статусам, похожие и исключённые; p_rows — по контракту, file — rows_total, excluded и unchanged', () => {
    const similar = { item_type: 'Материал', item_name: 'Плитка керамическая', unit: 'м2', price: 1250.5, counterparty: 'ООО «Альфа-Снаб»', rate_date: '05.10.2026' }
    const update = { code: uid(102), item_type: 'Работа', item_name: 'Укладка плитки', unit: 'м2', price: 490, counterparty: 'ООО «Бета-Монтаж»', counterparty_inn: '5002000002', rate_date: '06.10.2026', note: 'Цена\nс работой' }
    const rows = [
      kp({ ...KP_NEW, item_name: 'Новая 1' }), // 2
      kp(similar), // 3: похожая на имеющуюся
      kp({ ...KP_NEW, item_name: '', price: 'x' }), // 4: ошибка
      kp({ ...KP_NEW, item_name: 'Со значением', object: 'Неведомый дом' }), // 5: несопоставленный объект
      kp(KP_SAME), // 6: без изменений
      kp(update), // 7: изменится
    ]
    const p = plan('kp_rates', rows, { choices: { skipSimilar: [3], excluded: [4, 5] } })
    assert.deepEqual(p.rows.map((r) => r.status), ['new', 'excluded', 'error', 'excluded', 'same', 'update'])
    assert.deepEqual(p.summary, { total: 6, new: 1, update: 1, same: 1, error: 1, similar: 1, excluded: 2 })
    assert.equal(p.canApply, false)
    assert.deepEqual(p.blockers, ['ошибок: 1'])

    // без ошибочной строки запись разрешена
    const ok = plan('kp_rates', rows.filter((_, i) => i !== 2), { choices: { skipSimilar: [3], excluded: [4] }, fileName: 'цены.xlsx' })
    assert.equal(ok.canApply, true)
    assert.deepEqual(ok.payload.file, { name: 'цены.xlsx', rows_total: 5, excluded: 2, unchanged: 1 })
    assert.deepEqual(ok.payload.rows.map((r) => r.op), ['insert', 'update'])
    assert.deepEqual(ok.payload.rows[1], { op: 'update', id: uid(102), values: { price: 490 }, expect: ok.rows[4].expect })
    assert.deepEqual(ok.payload.rowNos, [2, 6])
    assert.deepEqual(ok.payload.rpcArgs, { p_kind: 'kp_rates', p_file: ok.payload.file, p_rows: ok.payload.rows })
    assert.deepEqual(Object.keys(ok.rows[4].expect), schemaOf('kp_rates').tracked)
  })

  it('p_rows собираются при первом обращении к payload (окно — при нажатии «Записать»), а не при каждом пересчёте плана; результат запоминается', () => {
    const p = plan('kp_rates', [kp(KP_NEW)])
    const desc = Object.getOwnPropertyDescriptor(p, 'payload')
    assert.equal(typeof desc.get, 'function', 'payload — ленивое свойство: пересчёт плана p_rows не строит')
    assert.equal(desc.enumerable, true)
    const first = p.payload
    assert.equal(p.payload, first, 'второй вызов отдаёт тот же объект')
    assert.deepEqual(first.rpcArgs.p_rows, [{ op: 'insert', values: first.rows[0].values }])
    assert.deepEqual(buildApplyPayload(p, 'файл.xlsx'), first)
    // Нельзя записать — null, строить нечего.
    const blocked = plan('kp_rates', [kp({ ...KP_NEW, price: 0 })])
    assert.equal(blocked.canApply, false)
    assert.equal(blocked.payload, null)
    // Новый план (другой выбор) — новый payload.
    assert.notEqual(plan('kp_rates', [kp(KP_NEW)]).payload, first)
  })

  it('«без изменений» в p_rows не входят, а их число — в p_file.unchanged (дополнение контракта)', () => {
    const p = plan('kp_rates', [kp(KP_SAME), kp(KP_NEW)])
    assert.equal(p.summary.same, 1)
    assert.equal(p.payload.rows.length, 1)
    assert.equal(p.payload.rows[0].op, 'insert')
    assert.deepEqual(p.payload.rowNos, [3])
    assert.deepEqual(p.payload.file, { name: 'файл.xlsx', rows_total: 2, excluded: 0, unchanged: 1 })
    assert.equal(p.payload.unchanged, 1)
    // параметр, который включал такие строки в p_rows, убран
    assert.deepEqual(buildApplyPayload(p, 'f.xlsx', { includeUnchanged: true }).rows, p.payload.rows)
  })

  it('«Записать» недоступна: есть ошибка, есть несопоставленное, нечего писать; payload тогда нет', () => {
    assert.equal(plan('kp_rates', [kp({ ...KP_NEW, price: 0 })]).canApply, false)
    assert.equal(plan('kp_rates', [kp({ ...KP_NEW, object: 'Неведомый' })]).canApply, false)
    const none = plan('kp_rates', [kp({ code: uid(101), item_type: 'Материал', item_name: 'Плитка керамическая', unit: 'м2', price: 1250.5, counterparty: 'ООО «Альфа-Снаб»', counterparty_inn: '5001000001', object: 'ЖК Берёзка 1', tender: '№ 9001', rate_date: '05.10.2026', doc: 'https://example.com/kp/1', note: 'С доставкой' })])
    assert.equal(none.canApply, false)
    assert.equal(none.payload, null)
  })

  it('номер строки Excel по сообщению сервера «ref_exchange_row: <№ в p_rows>»', () => {
    const p = plan('kp_rates', [kp({ ...KP_NEW, item_name: 'Первая' }), kp({ ...KP_NEW, object: 'Неведомый дом' }), kp({ ...KP_NEW, item_name: 'Третья' })], { choices: { excluded: [3] } })
    assert.equal(p.canApply, true)
    assert.deepEqual(p.payload.rowNos, [2, 4])
    assert.equal(fileRowOfServerError(p.payload, 'ref_exchange_row: 2: цена слишком большая'), 4)
    assert.equal(fileRowOfServerError(p.payload, 'ref_exchange_row: 9: что-то'), null)
    assert.equal(fileRowOfServerError(p.payload, 'другая ошибка'), null)
  })

  it('кандидаты окна — без удалённых; чужой справочник не ломает план (нет ссылок вообще)', () => {
    const p = plan('kp_rates', [kp({ ...KP_NEW, counterparty: 'Альфа' })], { refs: {} })
    assert.equal(p.unmatched.length, 1)
    assert.deepEqual(p.unmatched[0].candidates, [])
  })
})

describe('План загрузки: ошибка не снимается флажком «не загружать» («всё или ничего»)', () => {
  it('строка с ошибкой остаётся ошибкой и блокирует запись; исключить можно только строку с несопоставленным значением', () => {
    const bad = kp({ ...KP_NEW, price: 'дорого' })
    const p = plan('kp_rates', [bad], { choices: { excluded: [2] } })
    assert.equal(p.rows[0].status, 'error')
    assert.equal(p.rows[0].canExclude, false)
    assert.equal(p.canApply, false)
    assert.deepEqual(p.blockers, ['ошибок: 1'])
    assert.equal(p.summary.excluded, 0)
  })

  it('строка и с ошибкой, и с несопоставленным значением: флажок не помогает; исключение значения целиком — тоже', () => {
    const rows = [kp({ ...KP_NEW, price: 'дорого', object: 'Неведомый дом' }), kp({ ...KP_NEW, item_name: 'Хорошая', object: 'Неведомый дом' })]
    const open = plan('kp_rates', rows)
    assert.deepEqual(open.rows.map((r) => r.canExclude), [false, true])
    const byFlag = plan('kp_rates', rows, { choices: { excluded: [2, 3] } })
    assert.deepEqual(byFlag.rows.map((r) => r.status), ['error', 'excluded'])
    assert.equal(byFlag.canApply, false)
    const byValue = plan('kp_rates', rows, { choices: { mappings: { [open.unmatched[0].key]: { exclude: true } } } })
    assert.deepEqual(byValue.rows.map((r) => r.status), ['error', 'excluded'])
    assert.match(byValue.rows[0].reason, /не число: «дорого»/)
    assert.equal(byValue.canApply, false)
  })

  it('«не загружать» у чистой строки без несопоставленных значений не действует; «не добавлять» — только у похожих', () => {
    const p = plan('kp_rates', [kp(KP_NEW)], { choices: { excluded: [2], skipSimilar: [2] } })
    assert.equal(p.rows[0].status, 'new')
    assert.equal(p.rows[0].canExclude, false)
    assert.equal(p.rows[0].canSkipSimilar, false)
    const similar = plan('kp_rates', [kp({ item_type: 'Материал', item_name: 'Плитка керамическая', unit: 'м2', price: 1250.5, counterparty: 'ООО «Альфа-Снаб»', rate_date: '05.10.2026' })])
    assert.equal(similar.rows[0].canSkipSimilar, true)
  })

  it('повтор строки СУ-10 внутри файла — ошибка, и флажок «не загружать» её не снимает', () => {
    const sp = (obj) => rowOf('supply_rates', obj)
    const rows = [sp({ item_name: 'Гвозди', unit: 'кг', price: 5, rate_date: '01.12.2026' }), sp({ item_name: 'Гвозди', unit: 'кг', price: 5, rate_date: '01.12.2026' })]
    const p = plan('supply_rates', rows, { choices: { excluded: [3] } })
    assert.deepEqual(p.rows.map((r) => r.status), ['new', 'error'])
    assert.equal(p.canApply, false)
  })
})

describe('План загрузки: виды работ — как их нормализует сервер', () => {
  const wtRow = (id, work_type) => ({
    id, name: `ООО «Тест ${id.slice(-3)}»`, inn: null, kpp: null, legal_address: null, actual_address: null, website: null, department: null,
    work_type, status: 'active', vat_rate: null, vat_exempt: false, notes: null, deleted_at: null,
  })
  const LEGACY = [wtRow(uid(201), 'Электромонтаж; Кровельные работы'), wtRow(uid(202), 'Электромонтаж, Электромонтаж'), wtRow(uid(203), 'Электромонтаж, электромонтаж'), wtRow(uid(204), 'Электромонтаж,Кровельные работы')]
  const fileRow = (id, work_type) => rowOf('counterparties', { code: id, name: `ООО «Тест ${id.slice(-3)}»`, work_type, status: 'Действующий' })

  it('значения базы с «;», повторами и регистром после выгрузки не дают «изменится»', () => {
    const p = plan('counterparties', LEGACY.map((r) => fileRow(r.id, r.work_type)), { current: LEGACY })
    assert.deepEqual(p.rows.map((r) => r.status), ['same', 'same', 'same', 'same'])
    assert.deepEqual(p.unmatched, [])
  })

  it('«;» вместо запятой, лишние пробелы и повтор в файле — тот же список, что в базе, — «без изменений»', () => {
    const cur = [wtRow(uid(204), 'Электромонтаж,Кровельные работы'), wtRow(uid(205), 'Электромонтаж, Кровельные работы'), wtRow(uid(206), 'Электромонтаж,Электромонтаж')]
    const p = plan('counterparties', [
      fileRow(uid(204), 'Электромонтаж; Кровельные работы'),
      fileRow(uid(205), ' Электромонтаж ,  Кровельные работы,Электромонтаж'),
      fileRow(uid(206), 'Электромонтаж'),
    ], { current: cur })
    assert.deepEqual(p.rows.map((r) => r.status), ['same', 'same', 'same'])
  })

  it('регистр в файле приводится к названию справочника; настоящая правка списка — «изменится»', () => {
    const cur = [wtRow(uid(207), 'Электромонтаж'), wtRow(uid(208), 'Электромонтаж')]
    const p = plan('counterparties', [fileRow(uid(207), 'электромонтаж'), fileRow(uid(208), 'Электромонтаж; кровельные работы')], { current: cur })
    assert.deepEqual(p.rows.map((r) => r.status), ['same', 'update'])
    assert.deepEqual(p.rows[1].values, { work_type: 'Электромонтаж, Кровельные работы' })
  })
})

describe('План загрузки: цены СУ-10 — ключ, который освобождает изменяемая строка, другим строкам не отдаётся', () => {
  const sp = (obj) => rowOf('supply_rates', obj)
  const A = {
    source_name: 'СУ-10', object: 'ЖК Берёзка 1', item_name: 'Провод ПВС 2х1,5', unit: 'м', price: 95.5, tender: '№ 9001', rate_date: '05.10.2026',
    contractor_label: 'Альфа', doc_number: '101', source_file: 'счета/101.pdf', invoice_url: 'https://example.com/i/101',
  }
  const BUSY = /ключ занят строкой 2 этого файла — загрузите изменения в два приёма/

  it('вставка с прежним ключом строки A и правка цены A в том же файле — ошибка вставки', () => {
    const p = plan('supply_rates', [sp({ code: 'a'.repeat(32), ...A, price: 99 }), sp({ ...A })])
    assert.deepEqual(p.rows.map((r) => r.status), ['update', 'error'])
    assert.match(p.rows[1].reason, BUSY)
    assert.equal(p.canApply, false)
  })

  it('то же при другом порядке строк: вставка раньше правки', () => {
    const p = plan('supply_rates', [sp({ ...A }), sp({ code: 'a'.repeat(32), ...A, price: 99 })])
    assert.deepEqual(p.rows.map((r) => r.status), ['error', 'update'])
    assert.match(p.rows[0].reason, /ключ занят строкой 3 этого файла/)
  })

  it('другая изменяемая строка не может занять ключ, который освободила строка A', () => {
    const existing = [...SUPPLY_CURRENT, { ...SUPPLY_CURRENT[0], id: 'd'.repeat(32), price: 100 }]
    const p = plan('supply_rates', [
      sp({ code: 'a'.repeat(32), ...A, price: 99 }),
      sp({ code: 'd'.repeat(32), ...A, price: 95.5 }),
    ], { current: existing })
    assert.deepEqual(p.rows.map((r) => r.status), ['update', 'error'])
    assert.match(p.rows[1].reason, BUSY)
  })

  it('если ключ строки A не меняется, повтор этого ключа — прежняя ошибка «повтор строки», а не «два приёма»', () => {
    const p = plan('supply_rates', [sp({ code: 'a'.repeat(32), ...A, doc_number: '102' }), sp({ ...A })])
    assert.deepEqual(p.rows.map((r) => r.status), ['update', 'error'])
    assert.match(p.rows[1].reason, /повтор строки 2 файла/)
  })
})

describe('План загрузки: удалённые тендеры', () => {
  const del = { ...KP_CURRENT[0], tender_id: TD.gone }

  it('не распознаются по номеру и описанию и не предлагаются кандидатами', () => {
    for (const tender of ['№ 9003', 'Снесённый тендер', '9003']) {
      const p = plan('kp_rates', [kp({ ...KP_NEW, tender })])
      assert.equal(p.unmatched.length, 1, tender)
      assert.equal(p.unmatched[0].type, 'tender')
      assert.ok(!p.unmatched[0].candidates.some((c) => c.id === TD.gone), tender)
      assert.equal(p.canApply, false)
    }
  })

  it('выбор удалённого тендера в окне не засчитывается; живого — засчитывается', () => {
    const rows = [kp({ ...KP_NEW, tender: '№ 9003' })]
    const key = plan('kp_rates', rows).unmatched[0].key
    assert.equal(plan('kp_rates', rows, { choices: { mappings: { [key]: { id: TD.gone } } } }).canApply, false)
    const ok = plan('kp_rates', rows, { choices: { mappings: { [key]: { id: TD.t1 } } } })
    assert.equal(ok.canApply, true)
    assert.equal(ok.rows[0].values.tender_id, TD.t1)
  })

  it('у существующей строки подпись удалённого тендера сохраняется: круг «выгрузка → загрузка» даёт «без изменений», окна нет', () => {
    const { headers, rows } = exportTable('kp_rates', [del], REFS)
    assert.equal(rows[0][headers.indexOf('Тендер')], '№ 9003')
    const parsed = parseRefGrid('kp_rates', [headers, ...rows], { today: TODAY })
    const p = planRefImport({ kind: 'kp_rates', parsed, current: [del], refs: REFS })
    assert.deepEqual(p.rows.map((r) => r.status), ['same'])
    assert.deepEqual(p.unmatched, [])
    // цена поменялась, ячейка тендера нет — тендер сохраняется
    const edited = rows.map((r) => [...r])
    edited[0][headers.indexOf('Цена за ед. с НДС, ₽')] = 1
    const p2 = planRefImport({ kind: 'kp_rates', parsed: parseRefGrid('kp_rates', [headers, ...edited], { today: TODAY }), current: [del], refs: REFS })
    assert.deepEqual(p2.rows[0].values, { price: 1 })
  })

  it('число тендеров объекта для предупреждения о смене статуса считает и удалённые: триггер базы их тоже перепишет', () => {
    const p = plan('objects', [rowOf('objects', { code: OB.romashka, name: 'Корпус Ромашка', address: 'г. Тестоград, ул. Цветочная, 2', status: 'Гарантийное обслуживание', planned_start_date: '15.01.2030', budget: 0 })])
    assert.equal(p.warnings.find((w) => w.code === 'object_status').tenders, 1)
  })
})

describe('План загрузки: цены СУ-10 — только загруженные из файла', () => {
  const foreign = { ...SUPPLY_CURRENT[0], id: 'e'.repeat(32), source_type: 'supply_doc', price: 777 }
  const tenderRow = { ...SUPPLY_CURRENT[0], id: 'f'.repeat(32), source_type: 'supply_tender', item_name: 'Цена из тендера' }
  const own = SUPPLY_CURRENT.map((r) => ({ ...r, source_type: 'supply_import' }))
  const mixed = [foreign, ...own, tenderRow]

  it('код чужой строки представления — «запись с таким кодом не найдена»', () => {
    const p = plan('supply_rates', [rowOf('supply_rates', { code: 'e'.repeat(32), item_name: 'Что угодно', price: 1, rate_date: '01.12.2026' })], { current: mixed })
    assert.equal(p.rows[0].status, 'error')
    assert.equal(p.rows[0].reason, 'запись с таким кодом не найдена')
  })

  it('чужие строки не занимают ключ индекса: такая же строка без кода — новая, а не «уже в реестре»', () => {
    const f = foreign
    const p = plan('supply_rates', [rowOf('supply_rates', {
      source_name: f.source_name, object: 'ЖК Берёзка 1', item_name: f.item_name, unit: f.unit, price: 777, tender: '№ 9001', rate_date: '05.10.2026',
    })], { current: mixed })
    assert.equal(p.rows[0].status, 'new')
    assert.equal(p.rows[0].similar, null)
  })

  it('круг «выгрузка → загрузка» на смеси строк: выгружены и обновляются только свои', () => {
    const { rows } = exportTable('supply_rates', mixed, REFS)
    assert.deepEqual(rows.map((r) => r[0]), own.map((r) => r.id))
    const parsed = parseRefGrid('supply_rates', [schemaOf('supply_rates').columns.map((c) => c.header), ...rows], { today: TODAY })
    const p = planRefImport({ kind: 'supply_rates', parsed, current: mixed, refs: REFS })
    assert.deepEqual(p.rows.map((r) => r.status), ['same', 'same', 'same'])
  })

  it('строки без source_type (не из представления) считаются своими', () => {
    assert.equal(readCurrent('supply_rates', SUPPLY_CURRENT[0]).code, 'a'.repeat(32))
    assert.equal(readCurrent('supply_rates', foreign), null)
    assert.equal(readCurrent('supply_rates', tenderRow), null)
    assert.equal(readCurrent('supply_rates', { ...SUPPLY_CURRENT[0], source_type: 'supply_import' }).code, 'a'.repeat(32))
  })
})

describe('План загрузки: дубли внутри файла у контрагентов и объектов', () => {
  const cp = (obj) => rowOf('counterparties', obj)
  const ob = (obj) => rowOf('objects', obj)

  it('контрагенты с одним ИНН: у второй и дальше строк — «похожее уже есть в строке N файла»; «не добавлять» исключает только их', () => {
    const rows = [
      cp({ name: 'ООО «Новая-1»', inn: '7700000011' }),
      cp({ name: 'ООО «Новая-1 дубль»', inn: '7700000011' }),
      cp({ name: 'ООО «Новая-1 ещё дубль»', inn: '7700000011' }),
    ]
    const p = plan('counterparties', rows)
    assert.deepEqual(p.rows.map((r) => r.status), ['new', 'new', 'new'])
    assert.equal(p.rows[0].similar, null)
    assert.deepEqual(p.rows[1].similar.matches.map((m) => m.label), ['в строке 2 файла'])
    assert.deepEqual(p.rows[2].similar.matches.map((m) => m.label), ['в строке 2 файла'])
    assert.match(p.rows[1].reason, /Похожее уже есть: в строке 2 файла/)
    assert.equal(p.summary.similar, 2)
    assert.equal(p.canApply, true)
    const skipped = plan('counterparties', rows, { choices: { skipSimilar: [3, 4] } })
    assert.deepEqual(skipped.rows.map((r) => r.status), ['new', 'excluded', 'excluded'])
    assert.equal(skipped.summary.excluded, 2)
    // пропущенная строка не становится «первой» для следующей
    const onlySecond = plan('counterparties', rows, { choices: { skipSimilar: [3] } })
    assert.deepEqual(onlySecond.rows.map((r) => r.status), ['new', 'excluded', 'new'])
  })

  it('без ИНН — по нормализованному названию; ИНН и название — разные ключи; изменяемая строка с тем же ИНН — тоже «первая»', () => {
    const p = plan('counterparties', [
      cp({ name: 'ООО «Фиалка»' }),
      cp({ name: 'ооо  фиалка' }),
      cp({ name: 'ООО «Фиалка»', inn: '7700000012' }),
      cp({ code: CP.beta, name: 'ООО «Бета-Монтаж»', inn: '7700000013', work_type: 'Электромонтаж', status: 'Чёрный список' }),
      cp({ name: 'ООО «Новая-4»', inn: '7700000013' }),
    ])
    assert.deepEqual(p.rows.map((r) => !!r.similar), [false, true, false, false, true])
    assert.deepEqual(p.rows[1].similar.matches.map((m) => m.label), ['в строке 2 файла'])
    assert.deepEqual(p.rows[4].similar.matches.map((m) => m.label), ['в строке 5 файла'])
  })

  it('и в базе, и в файле: в «похожих» оба источника', () => {
    const p = plan('counterparties', [cp({ name: 'Х', inn: '7700000014' }), cp({ name: 'ООО «Альфа-Снаб»', inn: '5001000001' }), cp({ name: 'Альфа ещё раз', inn: '5001000001' })])
    assert.equal(p.rows[1].similar.matches.length, 1)
    assert.deepEqual(p.rows[2].similar.matches.map((m) => m.label), [p.rows[2].similar.matches[0].label, 'в строке 3 файла'])
    assert.equal(p.rows[2].similar.matches[0].code, CP.alfa)
  })

  it('объекты: то же нормализованное название в файле', () => {
    const rows = [ob({ name: 'ЖК Тополь', address: 'А' }), ob({ name: 'жк   ТОПОЛЬ!', address: 'Б' }), ob({ name: 'ЖК Ясень', address: 'В' })]
    const p = plan('objects', rows)
    assert.deepEqual(p.rows.map((r) => !!r.similar), [false, true, false])
    assert.deepEqual(p.rows[1].similar.matches.map((m) => m.label), ['в строке 2 файла'])
    const skipped = plan('objects', rows, { choices: { skipSimilar: [3] } })
    assert.deepEqual(skipped.rows.map((r) => r.status), ['new', 'excluded', 'new'])
  })

  it('цены КП правило файла не затрагивает', () => {
    const p = plan('kp_rates', [kp(KP_NEW), kp(KP_NEW)])
    assert.deepEqual(p.rows.map((r) => r.similar), [null, null])
  })
})
