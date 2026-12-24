// Выпуск живого ВОР EstiMat в xlsx с оформлением книги EstiMat (src/utils/liveVorXlsx.js): раскладка и оформление листа
// «КП» — шапка, разделы «категория → вид → место» с заливками и отступами, строки «Работа»/«Мат», формулы стоимости,
// подытоги SUBTOTAL и ИТОГО; цен нет. Разбор машинной книги выпуска — на книге настоящего генератора (estimatVorBook.js)
// из образца ответа EstiMat; остальные данные — вымышленные.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import XLSX from 'xlsx-js-style'
import { buildLiveVorWorkbook, formatReleaseBook, isReleaseSheetNames, planLiveVorRows, releaseBookContent, releaseFileName } from '../../src/utils/liveVorXlsx.js'
import { releaseArchiveTransform, releaseDownloadTransform, releaseView, isVorWorkbookDoc } from '../../src/utils/estimatReleaseView.js'
import { buildTenderArchive } from '../../src/utils/tenderFilesArchive.js'
import { pricedVor } from '../../src/utils/bidVorArchive.js'
import { bidKey } from '../../src/utils/bidPrice.js'
import { readBidPriceDoc } from '../../src/utils/bidImport.js'
import PizZip from 'pizzip'
import { createEstimatReleaseSnapshot } from '../../src/utils/estimatVorBook.js'
import { buildEstimatVorBook } from './lib/estimat-vor-machine-book.mjs'
import { bookSample, bookSamples } from './lib/estimat-book-samples.mjs'

const work = (id, cat, type, place, extra = {}) => ({
  itemId: id, description: `Работа ${id}`, unit: 'м2', quantity: 12.5, costCategoryId: cat, costTypeId: type,
  rdCiphers: [{ code: 'РД-01' }],
  printed: { costCategoryName: `Категория ${cat}`, costTypeName: `Вид ${type}`, locationLabel: place, typeName: 'Квартира' },
  materials: [], ...extra,
})
const content = {
  vorNo: 7, name: 'Отделка', rows: [
    work('w1', 'c1', 't1', 'Секция 1', {
      printed: { costCategoryName: 'Категория c1', costTypeName: 'Вид t1', locationLabel: 'Секция 1', typeName: 'Квартира', notes: 'Комментарий', composition: 'Состав' },
      materials: [{ id: 'm1', description: 'Клей', unit: 'кг', quantity: 0.0014, qtyRatio: 1.05 }, { id: 'm2', description: 'Грунт', unit: 'л', quantity: 3, qtyRatio: 1 }],
    }),
    work('w2', 'c1', 't1', 'Секция 2'),
    work('w3', 'c2', 't2', 'Секция 1'),
  ],
}

describe('живой ВОР → xlsx в оформлении EstiMat', () => {
  it('план: разделы по смене категории, вида и места; нумерация работ и материалов', () => {
    const plan = planLiveVorRows(content)
    assert.deepEqual(plan.map(r => r.kind === 'work' || r.kind === 'material' ? `${r.kind}:${r.number}` : `${r.kind}:${r.label}`), [
      'category:Категория c1', 'type:Вид t1', 'location:Секция 1', 'work:1', 'material:1.1', 'material:1.2',
      'location:Секция 2', 'work:2', 'category:Категория c2', 'type:Вид t2', 'location:Секция 1', 'work:3',
    ])
    assert.equal(plan[3].note, 'Комментарий\nСостав')
  })

  it('книга: шапка, формулы, подытоги, стили и форматы', async () => {
    const wb = XLSX.read(await buildLiveVorWorkbook(content, { documentName: 'ВОР отделка', stamp: ['Выпуск:', '№1 от 18.12.2026, 10:00'] }),
      { type: 'array', cellFormula: true, cellStyles: true })
    assert.deepEqual(wb.SheetNames, ['Главный лист', 'ВОР', 'Работы', 'Материалы'])
    // «Главный лист» — снимок шаблона EstiMat: шапка, ссылки на справочники, анкета со ставкой НДС, перечень.
    const main = wb.Sheets['Главный лист']
    assert.equal(main.B1.v, 'Общая информация по тендеру')
    assert.equal(main.B2.v, 'Предмет тендера:')
    assert.equal(main.C5.v, 'РД-01')
    assert.equal(main.C26.v, 22)
    assert.equal(main.B68.v, '29. Иные непредвиденные расходы.')
    assert.equal(main.B8.l.Target, "#'Материалы'!A1")
    const zip = new PizZip(await buildLiveVorWorkbook(content, { documentName: 'ВОР отделка' }))
    assert.match(zip.file('xl/worksheets/sheet1.xml').asText(), /<dataValidation type="list"[^>]*sqref="C26"><formula1>"0,5,7,10,22,Без НДС"<\/formula1>/)
    for (const n of [3, 4]) assert.match(zip.file(`xl/worksheets/sheet${n}.xml`).asText(), /<sheetPr><tabColor rgb="FFFFFF00"\/>/)
    assert.match(zip.file('xl/workbook.xml').asText(), /<workbookView activeTab="1"\/>/)
    const ws = wb.Sheets['ВОР']
    const v = ref => ws[ref]?.v
    assert.equal(v('B2'), 'ВОР EstiMat:')
    assert.equal(v('C2'), '№7 · Отделка')
    assert.equal(v('C3'), 'ВОР отделка')
    assert.equal(v('C4'), 'РД-01')
    assert.equal(v('B5'), 'Выпуск:')
    assert.equal(v('C5'), '№1 от 18.12.2026, 10:00')
    assert.equal(v('D8'), 'Наименование затрат')
    assert.equal(v('I9'), 'Материалы/\nоборудование')
    assert.equal(v('O10'), 15)
    // Разделы: категория (11), вид (12), место (13), работа 14, материалы 15–16.
    assert.equal(v('D11'), 'Категория c1')
    assert.equal(ws.D11.s.fgColor.rgb, '7F7F7F')
    assert.equal(ws.D12.s.fgColor.rgb, '969696')
    assert.equal(ws.D13.s.fgColor.rgb, 'AEABAB')
    assert.equal(ws.L11.f, 'SUBTOTAL(9,L12:L18)')
    assert.equal(ws.L13.f, 'SUBTOTAL(9,L14:L16)')
    assert.equal(v('A14'), '1')
    assert.equal(v('B14'), 'Работа')
    assert.equal(v('C14'), 'Квартира')
    assert.equal(ws.D14.s.fgColor.rgb, 'EEE9DB')
    assert.equal(ws.E14.s.fgColor.rgb, '9CC2E5')
    assert.equal(ws.L14.f, 'SUM(IFERROR(ROUND(G15:G16*I15:I16,2),0))')
    assert.equal(ws.L14.F, 'L14:L14', 'формула массива')
    assert.equal(ws.I14.f, 'IFERROR(L14/G14,0)')
    assert.equal(ws.M14.f, 'ROUND(J14*G14,2)')
    assert.equal(ws.N14.f, 'SUM(L14:M14)')
    assert.equal(v('O14'), 'Комментарий\nСостав')
    assert.equal(v('A15'), '1.1')
    assert.equal(v('B15'), 'Мат')
    assert.equal(v('G15'), 0.0014)
    assert.equal(ws.G15.z, '#,##0.####')
    assert.equal(v('H15'), 1.05)
    assert.equal(ws.I15.s.fgColor.rgb, '9CC2E5')
    assert.equal(ws.L15?.f, undefined)
    assert.equal(ws.J14.f, "IFERROR(LOOKUP(2,1/(('Работы'!$B$4:$B$6=D14)*('Работы'!$C$4:$C$6=F14)),'Работы'!$E$4:$E$6),0)")
    assert.match(ws.I15.f, /^IFERROR\(LOOKUP\(2,1\/\(\('Материалы'!\$B\$4:\$B\$5=D15\)/)
    // Справочники: позиции сведены, объём — формула массива по «ВОР» со значением, ИТОГО — цена × объём, SUBTOTAL.
    const works = wb.Sheets['Работы'], mats = wb.Sheets['Материалы']
    assert.equal(works.A1.v, 'Стоимость работ')
    assert.equal(works.B2.v, 'Наименование работ')
    assert.deepEqual([works.B4.v, works.B5.v, works.B6.v], ['Работа w1', 'Работа w2', 'Работа w3'])
    assert.equal(works.D4.v, 12.5)
    assert.match(works.D4.f, /^SUMPRODUCT\(IFERROR\(\('ВОР'!\$D\$11:\$D\$22=B4\)\*\('ВОР'!\$F\$11:\$F\$22=C4\)\*\('ВОР'!\$B\$11:\$B\$22="Работа"\),0\)/)
    assert.equal(works.D4.F, 'D4:D4')
    assert.match(works.F4.f, /^SUM\(IFERROR\(ROUND\(E4\*'ВОР'!\$G\$11:\$G\$22,2\)\*\('ВОР'!\$D\$11:\$D\$22=B4\)/)
    assert.equal(works.F7.f, 'SUBTOTAL(9,F4:F6)')
    assert.equal(mats.A1.v, 'Стоимость материалов')
    assert.deepEqual([mats.B4.v, mats.D4.v, mats.B5.v], ['Клей', 0.0014, 'Грунт'])
    // ИТОГО — строка за таблицей (11 + 12 строк плана = 23).
    assert.equal(v('D23'), 'ИТОГО')
    assert.equal(ws.N23.f, 'SUBTOTAL(9,N11:N22)')
    assert.equal(ws.N23.s.fgColor.rgb, 'FFE598')
    const merges = ws['!merges'].map(m => XLSX.utils.encode_range(m))
    for (const m of ['C2:D2', 'A8:A9', 'I8:J8', 'L8:M8', 'N8:N9']) assert.ok(merges.includes(m), m)
    assert.equal(ws['!autofilter'].ref, 'A10:O22')
    // Цены не выгружаются: в колонках цен нет значений, кроме формул.
    for (const r of [14, 15, 16, 18, 22]) for (const c of 'IJK') assert.ok(!ws[`${c}${r}`]?.v, `${c}${r}`)
  })

  it('книга выпуска генератора → разбор и оформленная книга', async () => {
    const data = JSON.parse(fs.readFileSync(new URL('../../integration/osp-tender/samples/content-200-regular.json', import.meta.url), 'utf8')).response.body.data
    const snapshot = createEstimatReleaseSnapshot(data)
    const machine = buildEstimatVorBook(snapshot)
    const parsed = releaseBookContent(XLSX.read(machine, { type: 'array' }), XLSX)
    assert.equal(parsed.vorNo, data.vorNo)
    assert.equal(parsed.name, data.name)
    assert.equal(parsed.rows.length, snapshot.rows.length)
    assert.deepEqual(parsed.rows.map(r => [r.description, r.unit, r.quantity, r.materials.length]),
      snapshot.rows.map(r => [r.description, r.unit, r.quantity, r.materials.length]))
    assert.deepEqual(parsed.rows.map(r => r.printed.costCategoryName), snapshot.rows.map(r => r.printed.costCategoryName))
    const codes = [...new Set(snapshot.rows.flatMap(r => r.rdCiphers.map(c => c.code)))]
    assert.deepEqual(parsed.ciphers, codes)

    const built = await formatReleaseBook(machine, { documentName: 'Документ', seq: 2, createdAt: new Date(2026, 11, 18).toISOString(), createdAtText: '18.12.2026, 12:41' })
    assert.equal(built.name, releaseFileName({ name: data.name, vorNo: data.vorNo, seq: 2, createdAt: new Date(2026, 11, 18).toISOString() }))
    const ws = XLSX.read(built.bytes, { type: 'array', cellFormula: true }).Sheets['ВОР']
    assert.equal(ws.C2.v, `№${data.vorNo} · ${data.name}`)
    assert.equal(ws.C5.v, '№2 от 18.12.2026, 12:41')
    const works = Object.keys(ws).filter(k => /^B\d+$/.test(k) && ws[k].v === 'Работа').length
    const mats = Object.keys(ws).filter(k => /^B\d+$/.test(k) && ws[k].v === 'Мат').length
    assert.equal(works, snapshot.rows.length)
    assert.equal(mats, snapshot.rows.reduce((n, r) => n + r.materials.length, 0))
  })

  it('чужая книга не узнаётся — отдаётся исходный файл', async () => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['№', 'Наименование']]), 'КП')
    assert.equal(await formatReleaseBook(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })), null)
    assert.equal(await releaseView(new TextEncoder().encode('%PDF-1.7')), null)
  })

  it('опубликованный выпуск: понятное имя, архив, «ВОР с ценами» с посчитанными итогами', async () => {
    const data = JSON.parse(fs.readFileSync(new URL('../../integration/osp-tender/samples/content-200-regular.json', import.meta.url), 'utf8')).response.body.data
    const snapshot = createEstimatReleaseSnapshot(data)
    const machine = buildEstimatVorBook(snapshot)
    assert.equal(isVorWorkbookDoc({ doc_category: 'vor_statement', file_name: 'ВОР ВОР 1 — abc.xlsx' }), true)
    assert.equal(isVorWorkbookDoc({ doc_category: 'vor_statement', file_name: 'ВОР.pdf' }), false)
    assert.equal(isVorWorkbookDoc({ doc_category: 'rd', file_name: 'ВОР.xlsx' }), false)
    const view = await releaseView(machine)
    assert.equal(view.name, releaseFileName({ name: data.name, vorNo: data.vorNo }))
    assert.equal(XLSX.read(view.bytes, { type: 'array' }).Sheets['ВОР'].B5.v, 'Состояние источника:')

    const swapped = await releaseArchiveTransform({ path: 'ВОР/ВОР ВОР x — 0123.xlsx' }, machine)
    assert.equal(swapped.path, `ВОР/${view.name}`)
    const archive = await buildTenderArchive([
      { path: 'ВОР/ВОР ВОР x — 0123.xlsx', s3Key: 'k1', createdAt: '2026-12-18' },
      { path: 'ВОР/Отдел.pdf', s3Key: 'k2', createdAt: '2026-12-18' },
    ], (entry) => (entry.s3Key === 'k1' ? machine : new TextEncoder().encode('%PDF-1.7')), { transform: releaseArchiveTransform })
    assert.deepEqual(Object.keys(new PizZip(archive.bytes).files).filter(n => !n.endsWith('/')).sort(), [`ВОР/${view.name}`, 'ВОР/Отдел.pdf'].sort())

    // Цены подрядчика: работа — J, материал — I; стоимость работы = Σ(объём·цена материалов) + объём·цена работы.
    const w = snapshot.rows[0], m = w.materials[0]
    const clean = v => String(v ?? '').replace(/\s+/g, ' ').trim()
    const rates = new Map([
      [bidKey('work', clean(w.description), clean(w.unit)), { price: 100, note: 'с НДС' }],
      [bidKey('material', clean(m.description), clean(m.unit)), { price: 10 }],
    ])
    const priced = await pricedVor({ file_name: 'ВОР ВОР x — 0123.xlsx' }, machine, { rates, fields: [], answers: {} }, 'ООО Альфа')
    assert.equal(priced.name, `${view.name.replace(/\.xlsx$/, '')} — ООО Альфа.xlsx`)
    assert.equal(priced.stats.prices, 2)
    const ws = XLSX.read(priced.bytes, { type: 'array', cellFormula: true }).Sheets['ВОР']
    const workRow = Object.keys(ws).find(k => /^B\d+$/.test(k) && ws[k].v === 'Работа').slice(1)
    assert.equal(ws[`J${workRow}`].v, 100)
    const works = XLSX.read(priced.bytes, { type: 'array' }).Sheets['Работы']
    assert.equal(works.E4.v, 100)
    assert.equal(works.G4.v, 'с НДС')
    assert.ok(Math.abs(works.F4.v - 100 * w.quantity) < 1e-6)
    assert.equal(ws[`I${+workRow + 1}`].v, 10)
    const matCost = w.materials[0].quantity * 10
    assert.ok(Math.abs(ws[`L${workRow}`].v - matCost) < 1e-6)
    assert.ok(Math.abs(ws[`M${workRow}`].v - 100 * w.quantity) < 1e-6)
    const itogo = Object.keys(ws).find(k => /^D\d+$/.test(k) && ws[k].v === 'ИТОГО').slice(1)
    assert.ok(Math.abs(ws[`N${itogo}`].v - (matCost + 100 * w.quantity)) < 1e-6)

    // Копия читается обратно: цены своих позиций, без подбора по похожести.
    const back = await readBidPriceDoc(priced.bytes, priced.name)
    assert.equal(back.kind, 'excel', back.message)
    assert.deepEqual(back.items.map(i => [i.layoutKey, i.price]).sort(), [...rates].map(([k, r]) => [k, r.price]).sort())
    // Пустые цены — пустые ячейки, а не пустой текст (в Excel «"" × число» — ошибка).
    const zip = new PizZip(priced.bytes)
    for (const n of [2, 3, 4]) assert.ok(!zip.file(`xl/worksheets/sheet${n}.xml`).asText().includes('<v></v>'), `sheet${n}`)
  })

  it('строка списка, которой нет среди позиций «ВОР» (разбор считает её шапкой), обратной загрузке не мешает', async () => {
    const one = { vorNo: 1, name: 'К', rows: [work('a', 'c', 't', 'Секция 1', { description: 'Монтаж', quantity: 1,
      materials: [{ id: 'x', description: 'Табличка с наименованием помещения', unit: 'шт', quantity: 2 }, { id: 'y', description: 'Клей', unit: 'кг', quantity: 1 }] })] }
    const prices = new Map([[bidKey('work', 'Монтаж', 'м2'), { price: 10 }], [bidKey('material', 'Клей', 'кг'), { price: 5 }]])
    const back = await readBidPriceDoc(await buildLiveVorWorkbook(one, { prices }), 'ВОР.xlsx')
    assert.equal(back.kind, 'excel', back.message)
    assert.deepEqual(back.items.map((i) => i.price).sort((a, b) => a - b), [5, 10])
  })

  it('копейки: каждое вхождение округляется отдельно; материалы работы при нулевом объёме не теряются', async () => {
    const one = { vorNo: 1, name: 'К', rows: [
      work('a', 'c', 't', 'Секция 1', { description: 'Стяжка', quantity: 0, materials: [{ id: 'x', description: 'Смесь', unit: 'кг', quantity: 0.07 }] }),
      work('b', 'c', 't', 'Секция 1', { description: 'Стяжка', quantity: 0.07, materials: [{ id: 'y', description: 'Смесь', unit: 'кг', quantity: 0.07 }] }),
    ] }
    const prices = new Map([[bidKey('work', 'Стяжка', 'м2'), { price: 107.5 }], [bidKey('material', 'Смесь', 'кг'), { price: 1.5 }]])
    const wb = XLSX.read(await buildLiveVorWorkbook(one, { prices }), { type: 'array', cellFormula: true })
    const ws = wb.Sheets['ВОР']
    const rows = Object.keys(ws).filter(k => /^B\d+$/.test(k) && ws[k].v === 'Работа').map(k => k.slice(1))
    assert.deepEqual(rows.map(r => [ws[`L${r}`].v, ws[`M${r}`].v]), [[0.11, 0], [0.11, 7.53]])
    // 0.105 + 0.105: по вхождениям 0.11 + 0.11 = 0.22, а не round(1.5 × 0.14) = 0.21.
    assert.equal(wb.Sheets['Материалы'].F4.v, 0.22)
    assert.equal(wb.Sheets['Работы'].F4.v, 7.53)
    const itogo = Object.keys(ws).find(k => /^D\d+$/.test(k) && ws[k].v === 'ИТОГО').slice(1)
    assert.equal(ws[`N${itogo}`].v, 7.75)
  })

  // Выпуск нового образца — книга EstiMat (getVorBook, generatorVersion 'estimat-book-1'): ОСП хранит и публикует её как есть,
  // поэтому оформление пересобирает только машинную книгу прежних выпусков. Книга EstiMat узнаётся по именам листов — до чтения листов.
  describe('книга EstiMat (getVorBook) не пересобирается', () => {
    const sheetNames = bytes => XLSX.read(bytes, { type: 'buffer', bookSheets: true }).SheetNames
    const same = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0

    it('образцы: имена листов — не формы выпуска; releaseView, формат и преобразователи отдают null / исходный файл', async () => {
      const samples = bookSamples()
      assert.ok(samples.length >= 5, 'образцы книг на месте')
      for (const { name, bytes } of samples) {
        const names = sheetNames(bytes)
        assert.ok(names.includes('КП') && names.includes('_ESTIMAT'), `${name}: книга EstiMat — листы «КП» и «_ESTIMAT»`)
        assert.equal(isReleaseSheetNames(names), false, name)
        assert.equal(await formatReleaseBook(bytes), null, name)
        assert.equal(await releaseView(bytes), null, name)
        const before = Buffer.from(bytes)
        const blob = new Blob([bytes])
        const out = await releaseDownloadTransform(blob, `ВОР ${name} — 0123abcd.xlsx`)
        assert.equal(out.blob, blob, `${name}: тот же Blob`)
        assert.equal(out.name, `ВОР ${name} — 0123abcd.xlsx`)
        assert.ok(same(Buffer.from(await out.blob.arrayBuffer()), before), `${name}: байты те же`)
        assert.equal(await releaseArchiveTransform({ path: `ВОР/ВОР ${name} — 0123abcd.xlsx` }, new Uint8Array(bytes)), null, name)
      }
    })

    it('отказ по именам листов до чтения листов: для книги EstiMat — ровно одно чтение, и только имена листов (bookSheets)', async () => {
      // Читает книги тот же экземпляр xlsx-js-style, что и liveVorXlsx.loadXlsx (default-экспорт модуля): подменяем его read
      // записывающей обёрткой и возвращаем на место. Полное чтение такой книги не бросает, поэтому по результату «не читали»
      // не отличить — считаем вызовы.
      const original = XLSX.read
      const recorded = []
      const run = async fn => {
        recorded.length = 0
        XLSX.read = function (data, opts) { recorded.push(opts); return original.call(this, data, opts) }
        try { return await fn() } finally { XLSX.read = original }
      }
      try {
        for (const { name, bytes } of bookSamples()) {
          assert.equal(await run(() => formatReleaseBook(bytes)), null, name)
          assert.equal(recorded.length, 1, `${name}: formatReleaseBook читает книгу EstiMat ровно один раз`)
          assert.equal(recorded[0].bookSheets, true, `${name}: чтение — только имена листов`)
          assert.equal(recorded[0].sheets, undefined, `${name}: листы по именам не выбираются`)
          assert.equal(await run(() => releaseView(bytes)), null, name)
          assert.equal(recorded.length, 1, `${name}: releaseView — тот же единственный вызов`)
          assert.equal(recorded[0].bookSheets, true, name)
        }
        // Контроль записи: машинная книга прежних выпусков — два чтения (имена листов, затем лист «ВОР»).
        const data = JSON.parse(fs.readFileSync(new URL('../../integration/osp-tender/samples/content-200-regular.json', import.meta.url), 'utf8')).response.body.data
        const machine = buildEstimatVorBook(createEstimatReleaseSnapshot(data))
        assert.ok(await run(() => formatReleaseBook(machine)))
        assert.deepEqual(recorded.map(o => [o.bookSheets === true, o.sheets?.join()]), [[true, undefined], [false, 'ВОР']])
      } finally { XLSX.read = original }
      assert.equal(XLSX.read, original, 'XLSX.read возвращён')
    })

    it('имя скачивания — releaseFileName по названию и номеру ВОР из состава того же снимка', () => {
      const createdAt = new Date(2026, 11, 21, 12, 0).toISOString()
      for (const { name, content } of bookSamples()) {
        const data = content.data
        const expected = releaseFileName({ name: data.name, vorNo: data.vorNo, seq: 3, createdAt })
        assert.match(expected, /^ВОР .+ — EstiMat №\d+ — выпуск 3 от 21\.12\.2026\.xlsx$/, name)
        assert.ok(!/[\\/:*?"<>|]/.test(expected), `${name}: в имени файла нет запрещённых символов`)
        // Без номера выпуска (нет записи выпуска) — имя без «выпуск N»; запасное имя карточки собирается тем же помощником.
        assert.equal(releaseFileName({ name: data.name, vorNo: data.vorNo }), expected.replace(' — выпуск 3 от 21.12.2026', ''), name)
      }
    })
  })

  it('имя файла выпуска: название, EstiMat №, выпуск и дата; «ВОР» не дублируется', () => {
    const at = new Date(2026, 11, 18, 12, 41).toISOString()
    assert.equal(releaseFileName({ name: 'ВОР 2026-12-18', vorNo: 1656, seq: 1, createdAt: at }), 'ВОР 2026-12-18 — EstiMat №1656 — выпуск 1 от 18.12.2026.xlsx')
    assert.equal(releaseFileName({ name: 'Отделка: А/Б', vorNo: 7, seq: 3, createdAt: at }), 'ВОР Отделка А Б — EstiMat №7 — выпуск 3 от 18.12.2026.xlsx')
    assert.equal(releaseFileName({ name: 'ВОРота', seq: 1 }), 'ВОР ВОРота — выпуск 1.xlsx')
  })
})
