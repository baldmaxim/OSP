// Выпуск живого ВОР EstiMat в xlsx с оформлением книги ВОР EstiMat: «Скачать выпуск» и история выпусков, а также
// опубликованный выпуск в файлах ВОР тендера — скачивание, архивы, просмотр, «ВОР с ценами» подрядчика
// (estimatReleaseView.js; решения владельца 2026-12-18 и 2026-12-21).
//
// Раскладка и стили повторяют лист «КП» шаблона EstiMat (server/src/templates/kp-export-template.xlsx,
// lib/estimate-export/layout.ts и writer.ts): шапка B2:D6, двухстрочная шапка таблицы 8–9 со строкой
// номеров колонок 10, разделы «категория → вид работ → место» с заливками 7F7F7F / 969696 / AEABAB и
// отступом в «Наименовании», строки «Работа» (EEE9DB) и «Мат», колонки подрядчика (E, I у материала —
// 9CC2E5), живые формулы стоимости, подытоги SUBTOTAL(9) у разделов и строка ИТОГО (FFE598).
// Внешний API EstiMat книгу ВОР не отдаёт (только внутренний портал), поэтому оформление повторено здесь
// (решения владельца 2026-12-18).
//
// Источник — сохранённая сервером машинная книга выпуска (estimatVorBook.js: листы «ВОР», «Работы»,
// «Материалы» с ID). Она не меняется: её же получают участники при публикации и в неё вписываются цены
// подрядчика. При скачивании браузер разбирает её лист «ВОР» и собирает оформленную книгу из трёх листов, как
// исходная: «ВОР» (лист «КП» EstiMat) и справочники «Работы» / «Материалы» (листы РАБОТЫ / МАТЕРИАЛЫ EstiMat: позиции
// сведены по виду, наименованию и ед. изм. — тот же ключ, что у цен кабинета; объём — формула массива SUMPRODUCT по
// «ВОР» с посчитанным значением; цену вписывает подрядчик; цены «ВОР» берутся из справочников LOOKUP); не узнал
// форму — отдаёт файл как есть. Коэффициента расхода в машинной книге нет — колонка H пустая. Цены не
// выгружаются; «ВОР с ценами» подрядчика — его цены и примечания в справочниках, на «ВОР» они приходят формулами;
// сохранённые значения всех формул посчитаны здесь: Excel в защищённом просмотре формулы не пересчитывает.
// Деньги — как на сайте: каждое вхождение «цена × объём» округляется ROUND до копейки, материалы работы складываются напрямую
// (при нулевом объёме работы их стоимость не теряется), итоги — суммы округлённых вхождений.
// Сборка — чистая (tests/tender/live-vor-xlsx.test.mjs); xlsx-js-style грузится лениво.

import { bidKey, lineKopecks } from './bidPrice.js'
import { ESTIMAT_MAIN_SHEET } from './estimatMainSheet.js'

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
// Листы книги: «Главный лист» EstiMat, затем те же имена и порядок, что у машинной книги выпуска.
const MAIN_SHEET = 'Главный лист', VOR_SHEET = 'ВОР', WORKS_SHEET = 'Работы', MATERIALS_SHEET = 'Материалы'
const VAT_LIST = '"0,5,7,10,22,Без НДС"'
const BORDER_KIND = { t: 'thin', m: 'medium' }
const PRICE_LAYOUT = 'OSPBidPriceLayout' // метка копии с ценами (bidV12.PRICE_LAYOUT_PROPERTY): цены читаются из справочников
// Копейки вхождения; нет цены или объёма — 0, как в формуле книги.
const kopecks = (price, volume) => (price == null || volume == null ? 0 : lineKopecks(price, volume) ?? Math.round(price * volume * 100))
const REF_START = 3 // строка 4 Excel: первая позиция справочника
const REF_WIDTHS = [8.71, 67.71, 14.71, 14.71, 14.71, 14.71, 35.71]
const LINE_H = 15.75
// Сохранённый результат формулы — до 1e-6: хвосты сложения float (0.1 + 0.2) не показываются.
const roundCached = v => (Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : 0)

const text = value => value == null ? '' : String(value)
const clean = value => text(value).replace(/\s+/g, ' ').trim()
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
const loadXlsx = async () => {
  const mod = await import('xlsx-js-style')
  return mod.utils ? mod : mod.default
}

// Машинная книга выпуска → состав для листа. Лист «ВОР»: A1 «ВОР EstiMat № N», B1 — название ВОР, B2 — состояние
// источника, строка 3 — шапка; далее разделы «Категория: …» / «Вид: …» (КОД пуст), работы «Р» (F место, G категория,
// H вид работ, I тип, J шифры «код — дата» через перенос строки, K примечание, M состав) и материалы «мат.».
// null — не форма генератора выпуска.
const RELEASE_SHEETS = ['ВОР', 'Работы', 'Материалы']
export const isReleaseSheetNames = names => Array.isArray(names) && names.length === RELEASE_SHEETS.length
  && RELEASE_SHEETS.every((n, i) => names[i] === n)
export function releaseBookContent(wb, XLSX) {
  if (!isReleaseSheetNames(wb?.SheetNames)) return null
  const aoa = XLSX.utils.sheet_to_json(wb.Sheets['ВОР'], { header: 1, raw: true, defval: null, blankrows: true })
  const title = /^ВОР EstiMat № (-?[0-9]+)$/.exec(text(aoa[0]?.[0]))
  const head = aoa[2] || []
  if (!title || text(head[0]) !== '№ п/п' || text(head[1]) !== 'КОД' || text(head[2]) !== 'Наименование') return null
  const rows = [], ciphers = new Set()
  let work = null
  for (const r of aoa.slice(3)) {
    const code = text(r?.[1])
    if (code === 'Р') {
      work = { description: text(r[2]), unit: text(r[3]), quantity: num(r[4]), materials: [],
        printed: { locationLabel: text(r[5]), costCategoryName: text(r[6]), costTypeName: text(r[7]), typeName: text(r[8]),
          notes: text(r[10]), composition: text(r[12]) } }
      for (const line of text(r[9]).split('\n')) {
        const cipher = line.split(' — ')[0].trim()
        if (cipher) ciphers.add(cipher)
      }
      rows.push(work)
    } else if (code === 'мат.') {
      if (!work) return null
      work.materials.push({ description: text(r[2]), unit: text(r[3]), quantity: num(r[4]), qtyRatio: null })
    } else if (code) return null
  }
  return { vorNo: Number(title[1]), name: text(aoa[0]?.[1]), archived: text(aoa[1]?.[1]) === 'В архиве', rows, ciphers: [...ciphers] }
}

// Байты книги выпуска → { content, bytes, name, prices } оформленной книги; null — форма не узнана (тогда отдаётся
// исходный файл). Сначала — только имена листов: чужие книги целиком не читаются.
// opts: { documentName, seq, createdAt (ISO), createdAtText, prices: Map(bidKey → { price, note }) }.
export async function formatReleaseBook(input, opts = {}) {
  const XLSX = await loadXlsx()
  if (!isReleaseSheetNames(XLSX.read(input, { type: 'array', bookSheets: true }).SheetNames)) return null
  const content = releaseBookContent(XLSX.read(input, { type: 'array', sheets: ['ВОР'] }), XLSX)
  if (!content) return null
  const stamp = opts.seq != null
    ? ['Выпуск:', [`№${opts.seq}`, opts.createdAtText ? `от ${opts.createdAtText}` : '', content.archived ? '· источник в архиве' : ''].filter(Boolean).join(' ')]
    : ['Состояние источника:', content.archived ? 'В архиве' : 'Действует']
  const built = await buildSheet(XLSX, content, { documentName: opts.documentName, ciphers: content.ciphers, stamp, prices: opts.prices })
  return { content, bytes: built.bytes, prices: built.prices,
    name: releaseFileName({ name: content.name, vorNo: content.vorNo, seq: opts.seq, createdAt: opts.createdAt }) }
}

// Книга xlsx (ArrayBuffer). meta: { documentName, ciphers?, stamp?: [подпись, значение], prices? } — шапка и цены.
export async function buildLiveVorWorkbook(content, meta = {}) {
  return (await buildSheet(await loadXlsx(), content, meta)).bytes
}

async function buildSheet(XLSX, content, meta) {
  const ws = {}
  const rowsMeta = []
  const merges = []
  const style = (extra = {}) => ({ font: FONT, border: BORDER, ...extra,
    alignment: { vertical: 'center', wrapText: true, ...(extra.alignment || {}) } })
  const fill = rgb => ({ patternType: 'solid', fgColor: { rgb } })
  const put = (r, c, cell) => { ws[XLSX.utils.encode_cell({ r, c })] = cell }
  const str = (r, c, v, s) => put(r, c, { t: 's', v: text(v), s })
  const formula = (r, c, f, s, v = 0, array = false) => put(r, c, { t: 'n', v: roundCached(v), f, s,
    ...(array ? { F: `${XLSX.utils.encode_cell({ r, c })}:${XLSX.utils.encode_cell({ r, c })}` } : {}) })
  const ref = (c, r) => `${L[c]}${r + 1}`

  // Шапка B2:D6 — как на листе «КП» EstiMat; значения в объединённых C:D.
  const head = [
    ['ВОР EstiMat:', [content?.vorNo != null ? `№${content.vorNo}` : '', text(content?.name)].filter(Boolean).join(' · ')],
    ['Документ ВОР:', meta.documentName],
    ['Шифр рабочей документации', (meta.ciphers || ciphersOf(content)).join('; ')],
    meta.stamp || ['Состав:', 'живой состав EstiMat'],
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
  // Справочники: позиции по ключу «вид + наименование + ед.» (как цены кабинета, bidVorFill) в порядке первого
  // появления. На «ВОР» и в справочнике — одно написание группы (первое): формулы сравнивают текст через «=».
  const rateOf = key => {
    const r = meta.prices?.get?.(key)
    const price = r?.price == null ? null : Number(r.price)
    return price != null && Number.isFinite(price) ? { price, note: clean(r.note) } : null
  }
  const refs = { work: [], material: [] }
  const byKey = new Map()
  const groupOf = plan.map(row => {
    if (row.kind !== 'work' && row.kind !== 'material') return null
    const key = bidKey(row.kind, clean(row.name), clean(row.unit))
    let g = byKey.get(key)
    if (!g) {
      g = { kind: row.kind, name: row.name, unit: row.unit, volume: 0, amount: 0, rate: rateOf(key), index: refs[row.kind].length }
      byKey.set(key, g)
      refs[row.kind].push(g)
    }
    g.volume += row.volume || 0
    g.amount += kopecks(g.rate?.price ?? null, row.volume)
    return g
  })
  const priced = refs.work.filter(g => g.rate).length + refs.material.filter(g => g.rate).length
  const calc = plan.map((row, i) => (groupOf[i] ? { rate: groupOf[i].rate } : null))
  plan.forEach((row, i) => {
    if (row.kind !== 'work') return
    let costMat = 0 // стоимости — в копейках
    for (let j = i + 1; plan[j]?.kind === 'material'; j++) costMat += kopecks(calc[j].rate?.price ?? null, plan[j].volume)
    const g = row.volume || 0
    const iPrice = g ? costMat / 100 / g : 0, jPrice = calc[i].rate?.price || 0
    calc[i] = { ...calc[i], iPrice, jPrice, costMat, costSmr: kopecks(calc[i].rate?.price ?? null, row.volume) }
  })
  const sumCosts = (from, to) => {
    const t = { costMat: 0, costSmr: 0 }
    for (let j = from; j <= to; j++) if (plan[j]?.kind === 'work') { t.costMat += calc[j].costMat; t.costSmr += calc[j].costSmr }
    return { [C.costMat]: t.costMat / 100, [C.costSmr]: t.costSmr / 100, [C.costTotal]: (t.costMat + t.costSmr) / 100 }
  }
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
      const totals = sumCosts(i + 1, end - TABLE_START)
      if (end > r) for (const c of [C.costMat, C.costSmr, C.costTotal]) {
        formula(r, c, `SUBTOTAL(9,${ref(c, r + 1)}:${ref(c, end)})`, ws[XLSX.utils.encode_cell({ r, c })].s, totals[c])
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
    const group = groupOf[i]
    str(r, C.name, group.name, cell())
    str(r, C.contractorNote, '', cell({ font: { ...FONT, bold: true }, fill: fill(FILL.contractor) }))
    str(r, C.unit, group.unit, cell({ alignment: center }))
    if (row.volume == null) str(r, C.volume, '', cell({ alignment: center }))
    else put(r, C.volume, { t: 'n', v: row.volume, z: qtyFmt(row.volume), s: cell({ alignment: center, numFmt: qtyFmt(row.volume) }) })
    if (!isWork && row.coef != null) put(r, C.coef, { t: 'n', v: row.coef, z: qtyFmt(row.coef), s: cell({ alignment: center, numFmt: qtyFmt(row.coef) }) })
    else str(r, C.coef, '', cell({ alignment: center }))
    const priceStyle = c => cell({ alignment: center, numFmt: c >= C.costMat ? COST_FMT : UNIT_PRICE_FMT,
      ...(!isWork && c === C.priceMat ? { fill: fill(FILL.contractor) } : {}) })
    for (let c = C.priceMat; c <= C.costTotal; c++) str(r, c, '', priceStyle(c))
    // Цена единицы — из справочника по наименованию и ед. изм. (refLookup EstiMat): работа — «СМР, ПНР», материал —
    // «Материалы/оборудование».
    const refSheet = isWork ? WORKS_SHEET : MATERIALS_SHEET, priceCol = isWork ? C.priceSmr : C.priceMat
    const refLast = REF_START + refs[row.kind].length - 1
    const refRange = col => `'${refSheet}'!$${col}$${REF_START + 1}:$${col}$${refLast + 1}`
    formula(r, priceCol, `IFERROR(LOOKUP(2,1/((${refRange('B')}=${ref(C.name, r)})*(${refRange('C')}=${ref(C.unit, r)})),${refRange('E')}),0)`,
      priceStyle(priceCol), group.rate?.price || 0)
    if (isWork) {
      const v = calc[i]
      // Цена материалов работы = Σ(объём·цена материала) / объём работы — материалы идут сразу за работой.
      let mLast = i
      while (plan[mLast + 1]?.kind === 'material') mLast++
      if (mLast > i) {
        // Формула массива: пустая или текстовая цена материала даёт ноль в своём слагаемом, а не ошибку всей суммы.
        const column = c => `${ref(c, r + 1)}:${ref(c, TABLE_START + mLast)}`
        formula(r, C.costMat, `SUM(IFERROR(ROUND(${column(C.volume)}*${column(C.priceMat)},2),0))`, priceStyle(C.costMat), v.costMat / 100, true)
        formula(r, C.priceMat, `IFERROR(${ref(C.costMat, r)}/${ref(C.volume, r)},0)`, priceStyle(C.priceMat), v.iPrice)
      } else formula(r, C.costMat, `ROUND(${ref(C.priceMat, r)}*${ref(C.volume, r)},2)`, priceStyle(C.costMat), v.costMat / 100)
      formula(r, C.priceTotal, `SUM(${ref(C.priceMat, r)}:${ref(C.priceSmr, r)})`, priceStyle(C.priceTotal), v.iPrice + v.jPrice)
      formula(r, C.costSmr, `ROUND(${ref(C.priceSmr, r)}*${ref(C.volume, r)},2)`, priceStyle(C.costSmr), v.costSmr / 100)
      formula(r, C.costTotal, `SUM(${ref(C.costMat, r)}:${ref(C.costSmr, r)})`, priceStyle(C.costTotal), (v.costMat + v.costSmr) / 100)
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
  const grand = sumCosts(0, plan.length - 1)
  if (plan.length) for (const c of [C.costMat, C.costSmr, C.costTotal]) {
    formula(itogo, c, `SUBTOTAL(9,${ref(c, TABLE_START)}:${ref(c, last)})`, itogoStyle(c, { numFmt: COST_FMT }), grand[c])
  }
  rowsMeta[itogo] = { hpt: LINE_H }

  ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: itogo, c: LAST_COL } })
  ws['!merges'] = merges
  ws['!cols'] = WIDTHS.map(wch => ({ wch }))
  ws['!rows'] = rowsMeta
  if (plan.length) ws['!autofilter'] = { ref: `A${INDEX_ROW + 1}:${L[LAST_COL]}${last + 1}` }

  // Справочники «Работы» / «Материалы» — как листы РАБОТЫ / МАТЕРИАЛЫ EstiMat: строка 1 — заголовок, 2 — шапка,
  // 3 — номера колонок, с 4-й — позиции, за ними — SUBTOTAL стоимости.
  const vorRange = col => `'${VOR_SHEET}'!$${col}$${TABLE_START + 1}:$${col}$${last + 1}`
  const listSheet = kind => {
    const sh = {}, rows = [], list = refs[kind]
    const at = (r, c, cell) => { sh[XLSX.utils.encode_cell({ r, c })] = cell }
    const bold = { ...FONT, bold: true }
    at(0, 0, { t: 's', v: kind === 'work' ? 'Стоимость работ' : 'Стоимость материалов',
      s: { font: { ...FONT, bold: true, sz: 16 }, alignment: { horizontal: 'center', vertical: 'center' } } })
    const head = ['№ п/п', kind === 'work' ? 'Наименование работ' : 'Наименование материала', 'Ед. изм.', 'Объем',
      kind === 'work' ? 'ЦЕНА руб.' : 'ЦЕНА руб., с учетом доставки', 'ИТОГО, руб.', 'Примечание от контрагента']
    head.forEach((h, c) => {
      at(1, c, { t: 's', v: h, s: style({ font: bold, alignment: { horizontal: 'center' } }) })
      at(2, c, { t: 'n', v: c + 1, s: style({ font: bold, alignment: { horizontal: 'center' } }) })
    })
    rows[0] = { hpt: kind === 'work' ? 20.25 : 19.5 }
    rows[1] = { hpt: kind === 'work' ? 47.25 : 63 }
    rows[2] = { hpt: LINE_H }
    const code = kind === 'work' ? 'Работа' : 'Мат'
    let total = 0
    list.forEach((g, i) => {
      const r = REF_START + i, R = r + 1
      const price = g.rate?.price ?? null
      total += g.amount
      at(r, 0, { t: 'n', v: i + 1, s: style({ alignment: { horizontal: 'center' } }) })
      at(r, 1, { t: 's', v: text(g.name), s: style({ alignment: { horizontal: 'left' } }) })
      at(r, 2, { t: 's', v: text(g.unit), s: style({ alignment: { horizontal: 'center' } }) })
      // Объём — сумма объёмов строк «ВОР» того же наименования, ед. изм. и кода; формула массива со значением (EstiMat).
      const volume = plan.length
        ? `SUMPRODUCT(IFERROR((${vorRange('D')}=B${R})*(${vorRange('F')}=C${R})*(${vorRange('B')}="${code}"),0),IFERROR(${vorRange('G')},0))` : '0'
      at(r, 3, { t: 'n', v: roundCached(g.volume), f: volume, F: `D${R}:D${R}`, z: qtyFmt(g.volume),
        s: style({ alignment: { horizontal: 'center' }, numFmt: qtyFmt(g.volume) }) })
      const priceStyle = style({ alignment: { horizontal: 'center' }, numFmt: UNIT_PRICE_FMT })
      at(r, 4, price == null ? { t: 's', v: '', s: priceStyle } : { t: 'n', v: price, z: UNIT_PRICE_FMT, s: priceStyle })
      // Итог позиции — сумма округлённых вхождений «ВОР» (формула массива), а не «цена × общий объём».
      const amount = plan.length
        ? `SUM(IFERROR(ROUND(E${R}*${vorRange('G')},2)*(${vorRange('D')}=B${R})*(${vorRange('F')}=C${R})*(${vorRange('B')}="${code}"),0))` : '0'
      at(r, 5, { t: 'n', v: g.amount / 100, f: amount, F: `F${R}:F${R}`, s: style({ alignment: { horizontal: 'center' }, numFmt: COST_FMT }) })
      at(r, 6, { t: 's', v: g.rate?.note || '', s: style({ alignment: { horizontal: 'left' } }) })
      rows[r] = { hpt: LINE_H }
    })
    const sub = REF_START + list.length
    if (list.length) {
      at(sub, 5, { t: 'n', v: total / 100, f: `SUBTOTAL(9,F${REF_START + 1}:F${sub})`,
        s: style({ font: bold, alignment: { horizontal: 'center' }, numFmt: COST_FMT }) })
    }
    rows[sub] = { hpt: LINE_H }
    sh['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: sub, c: 6 } })
    sh['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 6 } }]
    sh['!cols'] = REF_WIDTHS.map(wch => ({ wch }))
    sh['!rows'] = rows
    return sh
  }

  // «Главный лист» — снимок шаблона EstiMat (estimatMainSheet.js): общая информация, ссылки на справочники, особые
  // условия, анкета подрядчика со ставкой НДС (C26) и перечень «В единичных расценках должно быть учтено». Объекта и
  // адреса в книге выпуска нет — C3/C4 пустые, C5 — шифры РД. Красная строка B7 — без выделения (SheetJS не пишет
  // форматированный текст в ячейке).
  const mainSheet = () => {
    const sh = {}
    for (const [addr, value, st] of ESTIMAT_MAIN_SHEET.cells) {
      const border = st.bd ? Object.fromEntries(['left', 'right', 'top', 'bottom']
        .map((side, k) => [side, BORDER_KIND[st.bd[k]] ? { style: BORDER_KIND[st.bd[k]], color: { rgb: 'FF000000' } } : null])
        .filter(([, b]) => b)) : undefined
      const s = { font: { ...FONT, sz: st.sz || 12, bold: !!st.b, italic: !!st.i, ...(st.c ? { color: { rgb: 'FF' + st.c } } : {}) },
        alignment: { vertical: 'center', wrapText: !!st.w, ...(st.h ? { horizontal: st.h } : {}) },
        ...(st.fill ? { fill: fill('FF' + st.fill) } : {}), ...(border ? { border } : {}) }
      sh[addr] = typeof value === 'number' ? { t: 'n', v: value, s } : { t: 's', v: text(value), s }
    }
    sh.C5 = { ...sh.C5, t: 's', v: (meta.ciphers || ciphersOf(content)).join('; ') }
    for (const [addr, sheet] of [['B8', MATERIALS_SHEET], ['B9', WORKS_SHEET]]) {
      sh[addr] = { ...sh[addr], l: { Target: `#'${sheet}'!A1`, Tooltip: `Перейти на лист «${sheet}»` } }
    }
    sh['!ref'] = 'A1:D68'
    sh['!merges'] = ESTIMAT_MAIN_SHEET.merges.map(m => XLSX.utils.decode_range(m))
    sh['!cols'] = ESTIMAT_MAIN_SHEET.cols.map(wch => ({ wch }))
    sh['!rows'] = Object.entries(ESTIMAT_MAIN_SHEET.rows).reduce((rows, [r, hpt]) => { rows[Number(r) - 1] = { hpt }; return rows }, [])
    return sh
  }

  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, mainSheet(), MAIN_SHEET)
  XLSX.utils.book_append_sheet(wb, ws, VOR_SHEET)
  XLSX.utils.book_append_sheet(wb, listSheet('work'), WORKS_SHEET)
  XLSX.utils.book_append_sheet(wb, listSheet('material'), MATERIALS_SHEET)
  if (meta.prices) wb.Custprops = { [PRICE_LAYOUT]: '1' }
  return { bytes: await finishBook(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })), prices: priced }
}

// Чего SheetJS не пишет — правкой XML книги, как у EstiMat: выпадающий список ставки НДС в C26 «Главного листа»,
// жёлтые ярлыки справочников («ЗАПОЛНИТЬ ЖЕЛТЫЕ ВКЛАДКИ»), активный при открытии лист — «ВОР» (как «КП» у EstiMat).
// Листы SheetJS пишет по порядку: sheet1 — «Главный лист», sheet2 — «ВОР», sheet3/4 — справочники.
async function finishBook(bytes) {
  const mod = await import('pizzip')
  const PizZip = typeof mod.default === 'function' ? mod.default : mod
  const zip = new PizZip(bytes)
  const patch = (path, fn) => { const f = zip.file(path); if (f) zip.file(path, fn(f.asText())) }
  const before = (xml, tags, insert) => {
    const at = tags.map(t => xml.indexOf(t)).filter(i => i >= 0).sort((a, b) => a - b)[0]
    return at == null ? xml : xml.slice(0, at) + insert + xml.slice(at)
  }
  patch('xl/worksheets/sheet1.xml', xml => before(xml,
    ['<hyperlinks', '<printOptions', '<pageMargins', '<pageSetup', '<headerFooter', '<drawing', '<legacyDrawing', '<tableParts', '<extLst', '</worksheet>'],
    `<dataValidations count="1"><dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="C26"><formula1>${VAT_LIST}</formula1></dataValidation></dataValidations>`))
  for (const n of [3, 4]) {
    patch(`xl/worksheets/sheet${n}.xml`, xml => (xml.includes('<sheetPr')
      ? xml.replace(/<sheetPr([^>]*?)\/>/, '<sheetPr$1><tabColor rgb="FFFFFF00"/></sheetPr>').replace(/<sheetPr([^>/]*)>(?!<tabColor)/, '<sheetPr$1><tabColor rgb="FFFFFF00"/>')
      : xml.replace(/(<worksheet[^>]*>)/, '$1<sheetPr><tabColor rgb="FFFFFF00"/></sheetPr>')))
  }
  for (let n = 1; n <= 4; n++) {
    patch(`xl/worksheets/sheet${n}.xml`, xml => xml.replace(/ tabSelected="1"/g, '')
      .replace(/<sheetView /, n === 2 ? '<sheetView tabSelected="1" ' : '<sheetView '))
  }
  // Пустой текст SheetJS пишет ячейкой-строкой, а «"" × число» в Excel — ошибка: незаполненные ячейки должны быть пустыми.
  for (const n of [2, 3, 4]) {
    patch(`xl/worksheets/sheet${n}.xml`, xml => xml.replace(/<c ([^<>]*?) t="str"><v><\/v><\/c>/g, '<c $1/>'))
  }
  patch('xl/workbook.xml', xml => (/<workbookView\b/.test(xml)
    ? xml.replace(/<workbookView\b([^>]*?)(\/?)>/, (m, attrs, close) => `<workbookView${attrs.replace(/ activeTab="\d+"/, '')} activeTab="1"${close}>`)
    : xml.replace('<sheets>', '<bookViews><workbookView activeTab="1"/></bookViews><sheets>')))
  return zip.generate({ type: 'uint8array', compression: 'DEFLATE' })
}

// «ВОР 2026-12-18 — EstiMat №1656 — выпуск 1 от 18.12.2026.xlsx» (решение владельца 2026-12-18). «ВОР» не дублируется,
// если название ВОР уже начинается с него.
export function releaseFileName({ name, vorNo, seq, createdAt } = {}) {
  const title = text(name).trim() || 'ВОР'
  const date = createdAt && Number.isFinite(Date.parse(createdAt)) ? new Date(createdAt).toLocaleDateString('ru-RU') : ''
  const parts = [/^ВОР(?![А-Яа-яЁё])/i.test(title) ? title : `ВОР ${title}`, vorNo != null ? `EstiMat №${vorNo}` : '',
    seq != null ? `выпуск ${seq}${date ? ` от ${date}` : ''}` : '']
  return `${parts.filter(Boolean).join(' — ').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180)}.xlsx`
}
