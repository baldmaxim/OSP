// Цены из файла подрядчика → позиции расценки в кабинете (миграция 20261102). Файл — что угодно с таблицей
// «наименование + цена / сумма»: свой прайс («база расценок»), КП, счёт (Excel, CSV, PDF с текстом) или
// заполненный ВОР отдела (листы «Материалы» и «Работы» — их строки сопоставляются только с позициями своего вида).
//
// Разбор строк — тот же, что у расценки снабжением (utils/supplierDoc + supplierDocRead), сопоставление — тот же
// расчёт похожести (utils/supplyDocMatch): сначала точно по наименованию, затем самые похожие; каждое
// сопоставление видит и может поменять человек.
import { cellText, detectGridHeader, gridRows, itemsFromRows, vatFromText } from './supplierDoc.js'
import { gridFromSheet, isSheetFile, readSupplierDoc, readWorkbookBytes, parseSupplierWorkbook } from './supplierDocRead.js'
import { matchDocItems, searchGroups } from './supplyDocMatch.js'
import { nameParts } from './supplySimilarity.js'
import { bidKey, bidPositions } from './bidPrice.js'
import { findBidSheets, hasBidListHeader, visibleBidSheets, kpPositions, parseKpSheet } from './bidVor.js'
import { PRICE_LAYOUT_PROPERTY } from './bidV12.js'

export { SUPPLIER_DOC_ACCEPT as BID_DOC_ACCEPT } from './supplierDocRead.js'

// Копия «ВОР с ценами», отданная порталом (метка в свойствах книги): цены читаются из списков по полному ключу позиции, без поиска
// по похожести и пересчёта НДС; 0 — цена, пустая ячейка — нет цены. Метка не заменяет проверку состава.
function readPriceLayout(XLSX, wb, keepBlank) {
  const invalid = (message = 'Нарушена структура выгрузки ОСП. Скачайте новую копию ВОР.') => ({ error: 'invalid_layout', message })
  const sheets = findBidSheets(visibleBidSheets(wb))
  // «КП» — книга EstiMat, «ВОР» — копия прежнего выпуска живого ВОР (liveVorXlsx).
  if (String(wb.Custprops[PRICE_LAYOUT_PROPERTY]) !== '1' || !['КП', 'ВОР'].includes(sheets.kp) || !sheets.materials || !sheets.works) return invalid()
  const parsed = kpPositions(parseKpSheet(wb.Sheets[sheets.kp]).rows)
  const expected = new Set(bidPositions(parsed).map((p) => p.key))
  const byKey = new Map()
  for (const [kind, sheet] of [['work', sheets.works], ['material', sheets.materials]]) {
    const ws = wb.Sheets[sheet]
    if (!hasBidListHeader(ws, kind)) return invalid()
    const last = XLSX.utils.decode_range(ws['!ref']).e.r + 1
    for (let r = 4; r <= last; r++) {
      if (/^SUBTOTAL\(/i.test(ws[`F${r}`]?.f || '')) break // строка итога списка
      const name = String(ws[`B${r}`]?.v ?? '').trim()
      if (!name) continue
      const unit = String(ws[`C${r}`]?.v ?? '').trim()
      const cell = ws[`E${r}`]
      const at = `ячейке E${r} листа «${sheet}»`
      if (cell?.f || cell?.F) return invalid(`Формула в ${at} — впишите цену числом.`)
      const raw = cell?.v === '' ? null : cell?.v ?? null
      if (raw != null && (cell.t !== 'n' || !Number.isFinite(raw) || raw < 0)) return invalid(`В ${at} не цена.`)
      const price = raw == null ? null : Math.round(raw * 100) / 100
      const key = bidKey(kind, name, unit)
      // Строка, которой нет среди позиций «КП» (разбор пропускает «Всего…», повтор шапки и т. п.): с ценой — в предпросмотре без
      // позиции, без цены — не нужна.
      if (!expected.has(key) && price == null) continue
      const item = { name, unit, qty: ws[`D${r}`]?.v ?? null, kindHint: kind, price, note: ws[`G${r}`]?.v || '', sheet, row: r, layoutKey: key }
      // Одна позиция в двух строках списка (написание через «ё» и «е») — одна цена.
      const prev = byKey.get(key)
      if (prev && prev.price != null && price != null && prev.price !== price) return invalid(`Разные цены одной позиции «${name}» на листе «${sheet}».`)
      if (!prev || prev.price == null) byKey.set(key, item)
    }
  }
  if ([...expected].some((key) => !byKey.has(key))) return invalid()
  const items = [...byKey.values()].filter((it) => keepBlank || it.price != null)
  return { kind: 'excel', items, sheetName: `${sheets.materials} + ${sheets.works}`, vat: null, blank: !items.some((it) => it.price != null) }
}

const VAT_TEXT_MAX = 200000

// Цена в строке есть: цена или сумма больше нуля (у строки с двумя ценами — хотя бы одна). Ноль в ВОР — «не заполнено»: в шаблоне
// отдела колонка цены стоит нулями, пока подрядчик её не заполнил (так в «Сравнении КП»: расценено — ненулевая стоимость).
const positiveNum = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0
export function itemHasPrice(it) {
  if (!it) return false
  if (positiveNum(it.price) || positiveNum(it.sum)) return true
  return !!it.parts && ['material', 'work'].some((k) => positiveNum(it.parts[k]?.price) || positiveNum(it.parts[k]?.sum))
}
// Строка без цены — с пустой ценой, а не нулём: дальше ноль не должен сойти за цену.
const asBlank = (it) => (itemHasPrice(it) ? it : { ...it, price: null, sum: null, parts: it.parts ? null : it.parts })

// Заполненный ВОР отдела: строки листов «Материалы» и «Работы» с видом. Нет таких листов — null; есть, но цены в них не заполнены
// (одни нули и пустые ячейки — подрядчик вписал цены на других листах, например по корпусам) — { blank: true, items } при keepBlank,
// иначе null: тогда цены ищутся по всей книге. keepBlank — оставить и строки без цены (незаполненный ВОР).
export function itemsFromBidWorkbook(XLSX, wb, { keepBlank = false } = {}) {
  const sheets = findBidSheets(wb.SheetNames || [])
  const out = []
  let text = ''
  for (const [kind, name] of [['material', sheets.materials], ['work', sheets.works]]) {
    if (!name || !wb.Sheets[name]) continue
    const grid = gridFromSheet(XLSX, wb.Sheets[name])
    if (text.length < VAT_TEXT_MAX) text += ` ${grid.map((row) => (row || []).map(cellText).filter(Boolean).join(' ')).join(' ')}`
    const header = detectGridHeader(grid)
    if (!header) continue
    for (const it of itemsFromRows(gridRows(grid, header), header.columns, { keepBlank })) out.push({ ...it, kindHint: kind, sheet: name })
  }
  const sheetName = [sheets.materials, sheets.works].filter(Boolean).join(' + ')
  const priced = out.filter(itemHasPrice)
  if (priced.length) return { kind: 'excel', items: keepBlank ? out.map(asBlank) : priced, sheetName, vat: vatFromText(text) }
  return keepBlank && out.length ? { kind: 'excel', items: out.map(asBlank), sheetName, vat: vatFromText(text), blank: true } : null
}

// Файл → { kind, items, vat, sheetName | pages } | { error } (коды ошибок — как у readSupplierDoc).
// Книга: сначала листы «Материалы» / «Работы» ВОР; цен в них нет — вся книга (листы корпусов, «КП», свой прайс). И там цен нет —
// при keepBlank незаполненные строки «Материалов» / «Работ», иначе ответ разбора всей книги.
export async function readBidPriceDoc(bytes, fileName, { keepBlank = false } = {}) {
  if (isSheetFile(fileName) && !/\.csv$/i.test(fileName)) {
    const XLSX = await import('xlsx')
    let wb
    try {
      wb = readWorkbookBytes(XLSX, bytes, fileName, { cellFormula: true, sheetStubs: true })
    } catch (e) {
      return { error: 'broken', message: String(e?.message || e) }
    }
    try {
      if (wb.Custprops?.[PRICE_LAYOUT_PROPERTY] != null) return readPriceLayout(XLSX, wb, keepBlank)
      const lists = itemsFromBidWorkbook(XLSX, wb, { keepBlank })
      if (lists && !lists.blank) return lists
      const whole = parseSupplierWorkbook(XLSX, wb)
      if (!whole.error && whole.items.some(itemHasPrice)) {
        return { ...whole, items: keepBlank ? whole.items.map(asBlank) : whole.items.filter(itemHasPrice) }
      }
      return lists || whole
    } catch (e) {
      return { error: 'broken', message: String(e?.message || e) }
    }
  }
  return readSupplierDoc(bytes, fileName)
}

// Причины, по которым файл не прочитался, — общие с файлами ВОР подрядчика (utils/bidFiles.js).
export { DOC_ERROR_TEXT } from './bidFiles.js'

// Позиции расценки → группы для сопоставления (как positionGroups у снабжения): одна позиция — одна группа.
export function bidGroups(positions) {
  return positions.map((p) => ({
    key: p.key, k: p.itemKey, name: p.name, unit: p.unit, units: null, parts: nameParts(p.name), kind: p.kind, position: p,
  }))
}

// Строки документа → [{ item, match, candidates }]. Строки с видом (лист «Материалы» / «Работы») ищут только
// среди позиций своего вида; одна позиция — одной строке внутри своей группы поиска.
export function matchBidItems(items, groups) {
  const out = new Array(items.length)
  const exact = new Map(groups.map((g) => [g.key, g]))
  const used = new Set()
  items.forEach((item, i) => {
    if (!item.layoutKey) return
    const group = exact.get(item.layoutKey)
    const match = group && !used.has(group.key) ? { group, exact: true, score: 1 } : null
    if (match) used.add(group.key)
    out[i] = { item, match, candidates: [] }
  })
  const run = (filterItem, filterGroup) => {
    const idx = []
    items.forEach((it, i) => { if (!it.layoutKey && filterItem(it)) idx.push(i) })
    if (!idx.length) return
    const res = matchDocItems(idx.map((i) => items[i]), groups.filter((g) => !used.has(g.key) && filterGroup(g)))
    res.forEach((r, j) => { out[idx[j]] = r })
  }
  run((it) => it.kindHint === 'material', (g) => g.kind === 'material')
  run((it) => it.kindHint === 'work', (g) => g.kind === 'work')
  run((it) => !it.kindHint, () => true)
  return out
}

export const searchBidGroups = (query, groups, kind = null, limit = 20) =>
  searchGroups(query, kind ? groups.filter((g) => g.kind === kind) : groups, limit)
