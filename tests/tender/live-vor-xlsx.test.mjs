// Выгрузка текущего состава живого ВОР EstiMat в xlsx (src/utils/liveVorXlsx.js): раскладка и оформление листа «КП»
// книги ВОР EstiMat — шапка, разделы «категория → вид → место» с заливками и отступами, строки «Работа»/«Мат», формулы
// стоимости, подытоги SUBTOTAL и ИТОГО; цен нет. Данные — вымышленные.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import XLSX from 'xlsx-js-style'
import { buildLiveVorWorkbook, liveVorFileName, planLiveVorRows } from '../../src/utils/liveVorXlsx.js'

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
    const wb = XLSX.read(await buildLiveVorWorkbook(content, { documentName: 'ВОР отделка', okAt: '18.12.2026, 10:00' }),
      { type: 'array', cellFormula: true, cellStyles: true })
    assert.deepEqual(wb.SheetNames, ['ВОР'])
    const ws = wb.Sheets['ВОР']
    const v = ref => ws[ref]?.v
    assert.equal(v('B2'), 'ВОР EstiMat:')
    assert.equal(v('C2'), '№7 · Отделка')
    assert.equal(v('C3'), 'ВОР отделка')
    assert.equal(v('C4'), 'РД-01')
    assert.match(v('C5'), /не выпуск/)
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
    assert.equal(ws.I14.f, 'IFERROR(SUMPRODUCT(G15:G16,I15:I16)/G14,0)')
    assert.equal(ws.N14.f, 'SUM(L14:M14)')
    assert.equal(v('O14'), 'Комментарий\nСостав')
    assert.equal(v('A15'), '1.1')
    assert.equal(v('B15'), 'Мат')
    assert.equal(v('G15'), 0.0014)
    assert.equal(ws.G15.z, '#,##0.####')
    assert.equal(v('H15'), 1.05)
    assert.equal(ws.I15.s.fgColor.rgb, '9CC2E5')
    assert.equal(ws.L15?.f, undefined)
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

  it('имя файла без запрещённых символов', () => {
    assert.equal(liveVorFileName({ vorNo: 3, name: 'А/Б: "В"' }, new Date(2026, 11, 18)), 'ВОР EstiMat — №3 — А Б В — живой состав — 18.12.2026.xlsx')
  })
})
