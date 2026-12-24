// «ВОР с ценами» по книге EstiMat (генератор v12). Меняются цены и примечания списков «РАБОТЫ» / «МАТЕРИАЛЫ» и сохранённые значения
// формул, которые от них зависят; строки, порядок, оформление и лист с якорем — как в исходнике. Формулы переписываются только там, где
// исходная сопоставляет по одному наименованию, а в книге оно стоит в нескольких единицах (исправленная редакция ВОР).
import { bidKey } from './bidPrice.js'
import { listTitles } from './bidVor.js'
import { patchSheetXml, setFullCalcOnLoad } from './xlsxXml.js'

export const PRICE_LAYOUT_PROPERTY = 'OSPBidPriceLayout'

// Метка в свойствах книги: по ней обратная загрузка читает цены точно (пустая ячейка и 0 различаются). Это признак формата, не прав.
export function markPriceLayout(zip) {
  const path = 'docProps/custom.xml'
  const old = zip.file(path)?.asText()
  if (old?.includes(`name="${PRICE_LAYOUT_PROPERTY}"`)) return
  const empty = '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"></Properties>'
  const props = (old || empty).replace(/<Properties\b([^>]*?)\/>/, '<Properties$1></Properties>')
  const pid = Math.max(1, ...Array.from(props.matchAll(/pid="(\d+)"/g), (m) => +m[1])) + 1
  const marker = `<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="${pid}" name="${PRICE_LAYOUT_PROPERTY}"><vt:i4>1</vt:i4></property>`
  zip.file(path, props.replace('</Properties>', `${marker}</Properties>`))
  if (old) return
  const rel = '_rels/.rels'
  zip.file(rel, zip.file(rel).asText().replace('</Relationships>',
    '<Relationship Id="ospBidPrice" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties" Target="docProps/custom.xml"/></Relationships>'))
  const types = '[Content_Types].xml'
  zip.file(types, zip.file(types).asText().replace('</Types>',
    '<Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/></Types>'))
}

// Сравнение строк в Excel («=»): без учёта регистра, пробелы значимы.
const xl = (v) => String(v ?? '').toLowerCase()
const KP_PRICE_COLUMN = { material: 'I', work: 'J' }
const KP_KIND_CODE = { material: 'Мат', work: 'Работа' }

// edits — уже вписанные ответы анкеты (Map(лист → Map(строка → Map(колонка → значение)))): от ставки НДС зависят подписи шапок.
// → { error, message } | null.
export function writePricedV12({ XLSX, zip, paths, wb, parsed, rates, evaluator, stats }) {
  const sheets = new Map()
  const put = (sheet, ref, value) => {
    const { r, c } = XLSX.utils.decode_cell(ref)
    if (!sheets.has(sheet)) sheets.set(sheet, new Map())
    const rows = sheets.get(sheet)
    if (!rows.has(r + 1)) rows.set(r + 1, new Map())
    rows.get(r + 1).set(c + 1, value)
  }
  const formula = (sheet, ref, text, cached) => put(sheet, ref, { formula: text, cached })
  const kp = wb.Sheets.КП
  const kpLast = XLSX.utils.decode_range(kp['!ref']).e.r + 1
  const priceOf = (key) => {
    const price = rates.get(key)?.price
    return price == null || !Number.isFinite(Number(price)) ? null : Number(price)
  }

  for (const [kind, sheet] of Object.entries(listTitles)) {
    const ws = wb.Sheets[sheet]
    const last = XLSX.utils.decode_range(ws['!ref']).e.r // номер с 1 последней строки данных; ниже — SUBTOTAL
    const listRows = []
    for (let row = 4; row <= last; row++) {
      const name = ws[`B${row}`]?.v
      if (name == null || name === '') continue
      const unit = ws[`C${row}`]?.v ?? ''
      listRows.push({ row, name, unit, key: bidKey(kind, String(name).trim(), String(unit).trim()), volume: Number(ws[`D${row}`]?.v) || 0 })
    }
    if (!listRows.length) continue
    const kpRows = parsed.structure.filter((r) => r.type === kind && r.name)
      .map((r) => ({ row: r.row, key: bidKey(kind, r.name, r.unit), name: xl(kp[`D${r.row}`]?.v), unit: xl(kp[`F${r.row}`]?.v), volume: Number(kp[`G${r.row}`]?.v) || 0 }))
    const units = new Map()
    for (const r of kpRows) {
      if (!units.has(r.name)) units.set(r.name, new Set())
      units.get(r.name).add(r.unit)
    }
    const severalUnits = (name) => (units.get(name)?.size || 0) > 1
    const sameRow = (a, b) => xl(a.name) === b.name && xl(a.unit) === b.unit
    const range = (col) => `${sheet}!$${col}$4:$${col}$${last}`

    let total = 0
    for (const item of listRows) {
      const price = priceOf(item.key)
      const note = String(rates.get(item.key)?.note || '').trim()
      let volume = item.volume
      if (severalUnits(xl(item.name))) {
        volume = kpRows.filter((r) => sameRow(item, r)).reduce((sum, r) => sum + r.volume, 0)
        formula(sheet, `D${item.row}`,
          `SUMPRODUCT((КП!$D$11:$D$${kpLast}=B${item.row})*(КП!$F$11:$F$${kpLast}=C${item.row})*(КП!$B$11:$B$${kpLast}="${KP_KIND_CODE[kind]}"),КП!$G$11:$G$${kpLast})`,
          Math.round(volume * 10000) / 10000)
      }
      put(sheet, `E${item.row}`, price)
      if (note) put(sheet, `G${item.row}`, note)
      const amount = price == null ? 0 : price * volume
      total += amount
      if (ws[`F${item.row}`]?.f) formula(sheet, `F${item.row}`, ws[`F${item.row}`].f, amount)
      if (price != null) stats.prices += 1
      if (note) stats.notes += 1
    }
    const sum = ws[`F${last + 1}`]
    if (sum?.f) formula(sheet, `F${last + 1}`, sum.f, total)

    const column = KP_PRICE_COLUMN[kind]
    for (const r of kpRows) {
      const cell = kp[`${column}${r.row}`]
      if (!cell?.f) continue
      const several = severalUnits(r.name)
      const match = listRows.find((item) => (several ? sameRow(item, r) : xl(item.name) === r.name))
      const price = match ? priceOf(match.key) : null
      // Цена есть на сайте, а формула книги свою строку списка не найдёт — такую копию не отдаём.
      if ((price ?? null) !== priceOf(r.key)) {
        return { error: 'incompatible', message: `Строка ${r.row} листа «КП» не находит свою цену на листе «${sheet}». Нужна новая редакция ВОР.` }
      }
      const text = several
        ? `IFERROR(LOOKUP(2,1/((${range('B')}=D${r.row})*(${range('C')}=F${r.row})),${range('E')}),0)`
        : cell.f
      formula('КП', `${column}${r.row}`, text, price ?? 0)
    }
  }

  // Подписи шапок зависят от ставки НДС на «Главном листе»: их сохранённый текст нужен чтению без пересчёта (и защищённому просмотру).
  for (const sheet of ['КП', ...Object.values(listTitles)]) {
    for (const [ref, cell] of Object.entries(wb.Sheets[sheet])) {
      if (ref[0] === '!' || !cell.f?.includes("'Главный лист'!$C$26") || cell.t !== 's') continue
      const { r, c } = XLSX.utils.decode_cell(ref)
      const res = evaluator.value(sheet, r, c)
      formula(sheet, ref, cell.f, res.ok && typeof res.value === 'string' ? res.value : null)
    }
  }

  for (const [sheet, rows] of sheets) {
    const path = paths.get(sheet)
    zip.file(path, patchSheetXml(zip.file(path).asText(), rows, { replaceFormulas: true }).xml)
  }
  markPriceLayout(zip)
  zip.file('xl/workbook.xml', setFullCalcOnLoad(zip.file('xl/workbook.xml').asText()))
  return null
}
