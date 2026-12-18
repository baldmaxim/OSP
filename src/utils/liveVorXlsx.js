// Выгрузка ТЕКУЩЕГО состава живого ВОР EstiMat в xlsx с оформлением книги ВОР EstiMat.
//
// Раскладка и стили повторяют лист «КП» шаблона EstiMat (server/src/templates/kp-export-template.xlsx,
// lib/estimate-export/layout.ts и writer.ts): шапка B2:D6, двухстрочная шапка таблицы 8–9 со строкой
// номеров колонок 10, разделы «категория → вид работ → место» с заливками 7F7F7F / 969696 / AEABAB и
// отступом в «Наименовании», строки «Работа» (EEE9DB) и «Мат», колонки подрядчика (E, I у материала —
// 9CC2E5), живые формулы стоимости, подытоги SUBTOTAL(9) у разделов и строка ИТОГО (FFE598).
// Внешний API EstiMat книгу ВОР не отдаёт (только внутренний портал), поэтому оформление повторено здесь;
// когда EstiMat выдаст книгу по API, кнопку переключить на неё (решение владельца 2026-12-18).
//
// Цены не выгружаются: колонки цен пустые, как в книге EstiMat для подрядчика. Это не выпуск: книга
// выпуска для КП подрядчика (estimatVorBook.js) не меняется.
// Сборка — чистая (tests/tender/live-vor-xlsx.test.mjs); xlsx-js-style грузится лениво.

const FONT = { name: 'Times New Roman', sz: 12, color: { rgb: 'FF000000' } }
const THIN = { style: 'thin', color: { rgb: 'FF000000' } }
const BORDER = { top: THIN, bottom: THIN, left: THIN, right: THIN }
const FILL = {
  head: 'FFD8D8D8', header: 'FFFFFFFF', category: 'FF7F7F7F', type: 'FF969696', location: 'FFAEABAB',
  work: 'FFEEE9DB', contractor: 'FF9CC2E5', itogo: 'FFFFE598',
}
const INDENT = { category: 0, type: 1, location: 2 }
const LEVEL = { category: 0, type: 1, location: 2, work: 3, material: 4 }
const COST_FMT = '#,##0.00'
const UNIT_PRICE_FMT = '#,##0.00##'
const qtyFmt = value => typeof value !== 'number' || !Number.isFinite(value) || Math.round(Math.abs(value) * 1e4) % 1e4 === 0
  ? '#,##0' : '#,##0.####'

// Колонки листа (как COL шаблона EstiMat), 0-based.
const C = { num: 0, code: 1, type: 2, name: 3, contractorNote: 4, unit: 5, volume: 6, coef: 7,
  priceMat: 8, priceSmr: 9, priceTotal: 10, costMat: 11, costSmr: 12, costTotal: 13, note: 14 }
const LAST_COL = 14
const L = 'ABCDEFGHIJKLMNO'
const WIDTHS = [11.57, 23.14, 18, 70, 30.86, 11.43, 18, 19.86, 21.57, 22.86, 21.86, 22.71, 22.71, 35.29, 80.71]
const HEADER_ROW_1 = 7 // строка 8 Excel
const INDEX_ROW = 9 //    строка 10 Excel: номера колонок, по ней автофильтр
const TABLE_START = 10 // строка 11 Excel
const NOTE_CHARS_PER_LINE = 95
const LINE_H = 15.75

const text = value => value == null ? '' : String(value)
const num = value => typeof value === 'number' && Number.isFinite(value) ? value : null
const key = (id, name) => id ? `id:${String(id).toLowerCase()}` : `name:${text(name)}`

// Плоский план листа: разделы, работы и материалы в каноническом порядке сметы. Разделы — по смене
// категории, вида работ или места у идущих подряд работ (как planSections EstiMat).
export function planLiveVorRows(content) {
  const rows = []
  let cat = null, type = null, place = null, workNo = 0
  for (const work of content?.rows || []) {
    const p = work.printed || {}
    const catKey = key(work.costCategoryId, p.costCategoryName)
    const typeKey = JSON.stringify([catKey, key(work.costTypeId, p.costTypeName)])
    const placeKey = JSON.stringify([typeKey, text(p.locationLabel)])
    if (catKey !== cat) {
      rows.push({ kind: 'category', label: text(p.costCategoryName) || 'Без категории' })
      cat = catKey; type = null
    }
    if (typeKey !== type) {
      rows.push({ kind: 'type', label: text(p.costTypeName) || 'Без вида работ' })
      type = typeKey; place = null
    }
    if (placeKey !== place) {
      rows.push({ kind: 'location', label: text(p.locationLabel) || 'Без местоположения' })
      place = placeKey
    }
    const number = ++workNo
    rows.push({ kind: 'work', number: String(number), typeName: text(p.typeName), name: text(work.description),
      unit: text(work.unit), volume: num(work.quantity), note: [p.notes, p.composition].filter(Boolean).join('\n') })
    let matNo = 0
    for (const m of work.materials || []) {
      rows.push({ kind: 'material', number: `${number}.${++matNo}`, name: text(m.description), unit: text(m.unit),
        volume: num(m.quantity), coef: num(m.qtyRatio) })
    }
  }
  return rows
}

const ciphersOf = content => [...new Set((content?.rows || []).flatMap(r => (r.rdCiphers || []).map(c => text(c?.code)).filter(Boolean)))]

// Книга xlsx (ArrayBuffer). meta: { documentName, okAt } — подписи шапки.
export async function buildLiveVorWorkbook(content, meta = {}) {
  const mod = await import('xlsx-js-style')
  const XLSX = mod.utils ? mod : mod.default
  const ws = {}
  const rowsMeta = []
  const merges = []
  const style = (extra = {}) => ({ font: FONT, border: BORDER, ...extra,
    alignment: { vertical: 'center', wrapText: true, ...(extra.alignment || {}) } })
  const fill = rgb => ({ patternType: 'solid', fgColor: { rgb } })
  const put = (r, c, cell) => { ws[XLSX.utils.encode_cell({ r, c })] = cell }
  const str = (r, c, v, s) => put(r, c, { t: 's', v: text(v), s })
  const formula = (r, c, f, s) => put(r, c, { t: 'n', v: 0, f, s })
  const ref = (c, r) => `${L[c]}${r + 1}`

  // Шапка B2:D6 — как на листе «КП» EstiMat; значения в объединённых C:D.
  const head = [
    ['ВОР EstiMat:', [content?.vorNo != null ? `№${content.vorNo}` : '', text(content?.name)].filter(Boolean).join(' · ')],
    ['Документ ВОР:', meta.documentName],
    ['Шифр рабочей документации', ciphersOf(content).join('; ')],
    ['Состав на:', meta.okAt ? `${meta.okAt} · живой состав EstiMat, не выпуск` : 'живой состав EstiMat, не выпуск'],
  ]
  head.forEach(([label, value], i) => {
    const r = 1 + i
    str(r, 1, label, style({ font: { ...FONT, bold: true }, fill: fill(FILL.head), alignment: { horizontal: 'left' } }))
    str(r, 2, value, style({ alignment: { horizontal: 'left' } }))
    str(r, 3, '', style())
    merges.push({ s: { r, c: 2 }, e: { r, c: 3 } })
    rowsMeta[r] = { hpt: i === 0 ? 36.75 : LINE_H }
  })

  // Шапка таблицы: строки 8–9 с объединениями шаблона, строка 10 — номера колонок.
  const hs = style({ font: { ...FONT, bold: true }, fill: fill(FILL.header), alignment: { horizontal: 'center' } })
  const top = ['№ п/п', 'КОД', 'Тип', 'Наименование затрат', 'Примечание (комментарии) от контрагента', 'Ед. изм.',
    'Объем по виду работ/ материалов', 'Коэф. расхода по материалу', 'Цена за единицу, руб.', '',
    'Цена за единицу ИТОГО, руб.', 'Стоимость ИТОГО, руб.', '', 'Общая стоимость, руб.', 'Примечание']
  const sub = { [C.priceMat]: 'Материалы/\nоборудование', [C.priceSmr]: 'СМР, ПНР', [C.costMat]: 'Материалы/\nоборудование', [C.costSmr]: 'СМР, ПНР' }
  for (let c = 0; c <= LAST_COL; c++) {
    str(HEADER_ROW_1, c, top[c], hs)
    str(HEADER_ROW_1 + 1, c, sub[c] ?? '', hs)
    put(INDEX_ROW, c, { t: 'n', v: c + 1, s: style({ alignment: { horizontal: 'center' } }) })
    if (!(c in sub)) merges.push({ s: { r: HEADER_ROW_1, c }, e: { r: HEADER_ROW_1 + 1, c } })
  }
  merges.push({ s: { r: HEADER_ROW_1, c: C.priceMat }, e: { r: HEADER_ROW_1, c: C.priceSmr } })
  merges.push({ s: { r: HEADER_ROW_1, c: C.costMat }, e: { r: HEADER_ROW_1, c: C.costSmr } })
  rowsMeta[HEADER_ROW_1] = { hpt: 15 }
  rowsMeta[HEADER_ROW_1 + 1] = { hpt: 34.5 }

  const plan = planLiveVorRows(content)
  const last = TABLE_START + plan.length - 1
  // Конец раздела — строка перед следующим разделом того же или старшего уровня.
  const sectionEnd = i => {
    const level = LEVEL[plan[i].kind]
    for (let j = i + 1; j < plan.length; j++) {
      const k = plan[j].kind
      if (k !== 'work' && k !== 'material' && LEVEL[k] <= level) return TABLE_START + j - 1
    }
    return last
  }
  const center = { horizontal: 'center' }
  plan.forEach((row, i) => {
    const r = TABLE_START + i
    if (row.kind === 'category' || row.kind === 'type' || row.kind === 'location') {
      const base = { font: { ...FONT, bold: true }, fill: fill(FILL[row.kind]) }
      for (let c = 0; c <= LAST_COL; c++) {
        const alignment = c === C.name ? { horizontal: 'left', indent: INDENT[row.kind] } : c === C.type ? { horizontal: 'left' }
          : c === C.code || c === C.contractorNote || c === C.unit ? {} : center
        const s = style({ ...base, alignment, ...(c >= C.volume && c <= C.costTotal ? { numFmt: COST_FMT } : {}) })
        if (c === C.name) str(r, c, row.label, s)
        else str(r, c, '', s)
      }
      const end = sectionEnd(i)
      if (end > r) for (const c of [C.costMat, C.costSmr, C.costTotal]) {
        formula(r, c, `SUBTOTAL(9,${ref(c, r + 1)}:${ref(c, end)})`, ws[XLSX.utils.encode_cell({ r, c })].s)
      }
      rowsMeta[r] = { hpt: LINE_H, level: LEVEL[row.kind] }
      return
    }
    const isWork = row.kind === 'work'
    const font = isWork ? { ...FONT, bold: true } : FONT
    const rowFill = isWork ? fill(FILL.work) : undefined
    const cell = (extra = {}) => style({ font, ...(rowFill ? { fill: rowFill } : {}), ...extra })
    put(r, C.num, { t: 's', v: row.number, z: '@', s: cell({ alignment: center, numFmt: '@' }) })
    str(r, C.code, isWork ? 'Работа' : 'Мат', cell({ alignment: center }))
    str(r, C.type, isWork ? row.typeName : '', cell())
    str(r, C.name, row.name, cell())
    str(r, C.contractorNote, '', cell({ font: { ...FONT, bold: true }, fill: fill(FILL.contractor) }))
    str(r, C.unit, row.unit, cell({ alignment: center }))
    if (row.volume == null) str(r, C.volume, '', cell({ alignment: center }))
    else put(r, C.volume, { t: 'n', v: row.volume, z: qtyFmt(row.volume), s: cell({ alignment: center, numFmt: qtyFmt(row.volume) }) })
    if (!isWork && row.coef != null) put(r, C.coef, { t: 'n', v: row.coef, z: qtyFmt(row.coef), s: cell({ alignment: center, numFmt: qtyFmt(row.coef) }) })
    else str(r, C.coef, '', cell({ alignment: center }))
    const priceStyle = c => cell({ alignment: center, numFmt: c >= C.costMat ? COST_FMT : UNIT_PRICE_FMT,
      ...(!isWork && c === C.priceMat ? { fill: fill(FILL.contractor) } : {}) })
    for (let c = C.priceMat; c <= C.costTotal; c++) str(r, c, '', priceStyle(c))
    if (isWork) {
      // Цена материалов работы = Σ(объём·цена материала) / объём работы — материалы идут сразу за работой.
      let mLast = i
      while (plan[mLast + 1]?.kind === 'material') mLast++
      if (mLast > i) {
        formula(r, C.priceMat, `IFERROR(SUMPRODUCT(${ref(C.volume, r + 1)}:${ref(C.volume, TABLE_START + mLast)},` +
          `${ref(C.priceMat, r + 1)}:${ref(C.priceMat, TABLE_START + mLast)})/${ref(C.volume, r)},0)`, priceStyle(C.priceMat))
      }
      formula(r, C.priceTotal, `SUM(${ref(C.priceMat, r)}:${ref(C.priceSmr, r)})`, priceStyle(C.priceTotal))
      formula(r, C.costMat, `${ref(C.priceMat, r)}*${ref(C.volume, r)}`, priceStyle(C.costMat))
      formula(r, C.costSmr, `${ref(C.priceSmr, r)}*${ref(C.volume, r)}`, priceStyle(C.costSmr))
      formula(r, C.costTotal, `SUM(${ref(C.costMat, r)}:${ref(C.costSmr, r)})`, priceStyle(C.costTotal))
    }
    str(r, C.note, isWork ? row.note : '', cell({ alignment: { horizontal: 'left', vertical: 'top' } }))
    const lines = isWork && row.note
      ? row.note.split('\n').reduce((n, part) => n + Math.max(1, Math.ceil(part.length / NOTE_CHARS_PER_LINE)), 0) : 1
    rowsMeta[r] = { hpt: Math.max(LINE_H, LINE_H * lines), level: LEVEL[row.kind] }
  })

  // ИТОГО.
  const itogo = last + 1
  const itogoStyle = (c, extra = {}) => style({ font: { ...FONT, bold: c === C.type || c === C.name || c >= C.volume },
    fill: fill(FILL.itogo), alignment: c === C.type || c === C.name || c === C.num ? { horizontal: 'right' } : center, ...extra })
  for (let c = 0; c <= LAST_COL; c++) str(itogo, c, c === C.name ? 'ИТОГО' : '', itogoStyle(c, c >= C.volume && c <= C.costTotal ? { numFmt: COST_FMT } : {}))
  if (plan.length) for (const c of [C.costMat, C.costSmr, C.costTotal]) {
    formula(itogo, c, `SUBTOTAL(9,${ref(c, TABLE_START)}:${ref(c, last)})`, itogoStyle(c, { numFmt: COST_FMT }))
  }
  rowsMeta[itogo] = { hpt: LINE_H }

  ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: itogo, c: LAST_COL } })
  ws['!merges'] = merges
  ws['!cols'] = WIDTHS.map(wch => ({ wch }))
  ws['!rows'] = rowsMeta
  if (plan.length) ws['!autofilter'] = { ref: `A${INDEX_ROW + 1}:${L[LAST_COL]}${last + 1}` }
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'ВОР')
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' })
}

export function liveVorFileName(content, date = new Date()) {
  const parts = ['ВОР EstiMat', content?.vorNo != null ? `№${content.vorNo}` : '', text(content?.name), 'живой состав',
    date.toLocaleDateString('ru-RU')].filter(Boolean)
  return `${parts.join(' — ').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180)}.xlsx`
}
