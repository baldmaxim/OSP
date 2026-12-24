// «ВОР с ценами» по книге EstiMat (генератор v12). Меняются цены и примечания списков «РАБОТЫ» / «МАТЕРИАЛЫ» и сохранённые значения
// формул, которые от них зависят; строки, порядок, оформление и лист с якорем — как в исходнике. Деньги считаются так же, как на сайте:
// каждое вхождение «цена × объём» округляется ROUND до копейки, поэтому формулы стоимости и НДС получают ROUND, а материалы работы
// складываются напрямую (без «средняя цена × объём», при нулевом объёме работы дававшей ноль). Формулы подстановки цены и объёма
// меняются только там, где наименование стоит в нескольких единицах (исправленная редакция ВОР).
import { bidKey, lineKopecks, vatKopecks, MAX_KOPECKS } from './bidPrice.js'
import { listTitles } from './bidVor.js'
import { vatFromAnswers } from './bidForm.js'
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

const MAIN_VAT = "'Главный лист'!$C$26"
const VAT_UNKNOWN = 'ставка НДС не указана'
const range = (sheet, col, from, to) => `${sheet}!$${col}$${from}:$${col}$${to}`

// Подпись с НДС — формула вида "префикс"&IF(C26="Без НДС",…). Без ответа анкеты в ней и в тексте — «ставка НДС не указана».
function vatHeader(formula, vat) {
  const prefix = /^"([^"]*)"&/.exec(formula)?.[1] || ''
  const amount = formula.includes('"НДС не предъявляется"')
  const rate = vat && String(vat.rate)
  const tail = !vat ? VAT_UNKNOWN
    : vat.exempt ? (amount ? 'НДС не предъявляется' : 'без НДС') : (amount ? `в т.ч. НДС ${rate}%` : `с НДС ${rate}%`)
  const at = formula.indexOf(`IF(${MAIN_VAT}="Без НДС"`)
  // Уже обёрнутую (копия с ценами, залитая повторно) не оборачиваем ещё раз.
  const text = vat || at < 0 || formula.includes(`IF(${MAIN_VAT}="","${VAT_UNKNOWN}"`) ? formula : `${formula.slice(0, at)}IF(${MAIN_VAT}="","${VAT_UNKNOWN}",${formula.slice(at)})`
  return { formula: text, cached: prefix + tail }
}

// fields / answers — анкета (ставка НДС). → { error, message? } | null.
export function writePricedV12({ XLSX, zip, paths, wb, parsed, rates, fields, answers, stats }) {
  const sheets = new Map()
  const put = (sheet, ref, value) => {
    const { r, c } = XLSX.utils.decode_cell(ref)
    if (!sheets.has(sheet)) sheets.set(sheet, new Map())
    const rows = sheets.get(sheet)
    if (!rows.has(r + 1)) rows.set(r + 1, new Map())
    rows.get(r + 1).set(c + 1, value)
  }
  const formula = (sheet, ref, text, cached, array = false) => put(sheet, ref, { formula: text, cached, array })
  const kp = wb.Sheets.КП
  const kpLast = XLSX.utils.decode_range(kp['!ref']).e.r + 1
  const kpRange = (col) => range('КП', col, 11, kpLast)
  const priceOf = (key) => {
    const price = rates.get(key)?.price
    return price == null || !Number.isFinite(Number(price)) ? null : Number(price)
  }
  let overflow = false
  // Копейки вхождения; нет цены или объёма — 0, как в формуле книги.
  const kopecks = (price, volume) => {
    if (price == null) return 0
    const k = lineKopecks(price, volume)
    if (k == null) overflow = true
    return k || 0
  }
  const rubles = (k) => {
    if (Math.abs(k) > MAX_KOPECKS) overflow = true
    return k / 100
  }
  const vat = vatFromAnswers(fields, answers)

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

    let total = 0
    for (const item of listRows) {
      const price = priceOf(item.key)
      const note = String(rates.get(item.key)?.note || '').trim()
      const several = severalUnits(xl(item.name))
      const own = kpRows.filter((r) => (several ? sameRow(item, r) : xl(item.name) === r.name))
      const match = `(${kpRange('D')}=B${item.row})${several ? `*(${kpRange('F')}=C${item.row})` : ''}*(${kpRange('B')}="${KP_KIND_CODE[kind]}")`
      if (several) {
        const volume = own.reduce((sum, r) => sum + r.volume, 0)
        formula(sheet, `D${item.row}`, `SUMPRODUCT(${match},${kpRange('G')})`, Math.round(volume * 10000) / 10000)
      }
      put(sheet, `E${item.row}`, price)
      if (note) put(sheet, `G${item.row}`, note)
      const amount = own.reduce((sum, r) => sum + kopecks(price, r.volume), 0)
      total += amount
      // Итог позиции — сумма округлённых вхождений «КП» (формула массива, устойчивая к сортировке списка).
      if (ws[`F${item.row}`]?.f) formula(sheet, `F${item.row}`, `SUM(IFERROR(ROUND(E${item.row}*${kpRange('G')},2)*${match},0))`, rubles(amount), true)
      if (price != null) stats.prices += 1
      if (note) stats.notes += 1
    }
    const sum = ws[`F${last + 1}`]
    if (sum?.f) formula(sheet, `F${last + 1}`, sum.f, rubles(total))

    const column = KP_PRICE_COLUMN[kind]
    for (const r of kpRows) {
      const cell = kp[`${column}${r.row}`]
      if (!cell?.f) continue
      const several = severalUnits(r.name)
      const match = listRows.find((item) => (several ? sameRow(item, r) : xl(item.name) === r.name))
      const price = match ? priceOf(match.key) : null
      // Цена есть на сайте, а формула книги свою строку списка не найдёт — такую копию не отдаём.
      if (price !== priceOf(r.key)) {
        return { error: 'incompatible', message: `Строка ${r.row} листа «КП» не находит свою цену на листе «${sheet}». Нужна новая редакция ВОР.` }
      }
      const text = several
        ? `IFERROR(LOOKUP(2,1/((${range(sheet, 'B', 4, last)}=D${r.row})*(${range(sheet, 'C', 4, last)}=F${r.row})),${range(sheet, 'E', 4, last)}),0)`
        : cell.f
      formula('КП', `${column}${r.row}`, text, price ?? 0)
    }
  }

  // «КП»: стоимости работ, разделы, итог и НДС. costs — номер строки работы → копейки { L, M, N }.
  const code = (row) => kp[`B${row}`]?.v
  const volume = (row) => Number(kp[`G${row}`]?.v) || 0
  const price = (row, kind) => priceOf(bidKey(kind, String(kp[`D${row}`]?.v ?? '').trim(), String(kp[`F${row}`]?.v ?? '').trim()))
  const costs = new Map()
  const unknownShape = (row) => ({ error: 'incompatible', message: `Формулы стоимости в строке ${row} листа «КП» не распознаны. Нужна новая редакция ВОР.` })
  for (let row = 11; row <= kpLast; row++) {
    if (code(row) !== 'Работа') continue
    // Узнаём формулы исходной книги и уже записанной копии с ценами; любые другие — отказ: итоги без такой работы были бы неверны.
    const lf = kp[`L${row}`]?.f || ''
    const mf = kp[`M${row}`]?.f || ''
    const unitFormula = kp[`I${row}`]?.f || ''
    const summed = new RegExp(`^IFERROR\\(SUMPRODUCT\\(G(\\d+):G(\\d+),I\\1:I\\2\\)/G${row},0\\)$`).exec(unitFormula)
    const rounded = unitFormula === `IFERROR(L${row}/G${row},0)`
      ? /^SUM\(IFERROR\(ROUND\(G(\d+):G(\d+)\*I\1:I\2,2\),0\)\)$/.exec(lf) : null
    const children = summed || rounded
    // Нет ни формул, ни чисел стоимости — книга сама эту работу не считает, и мы не добавляем.
    if (!lf && !mf && !kp[`L${row}`]?.v && !kp[`M${row}`]?.v) continue
    const own = (col) => [`${col}${row}*G${row}`, `ROUND(${col}${row}*G${row},2)`]
    if (!own('J').includes(mf) || (!rounded && !own('I').includes(lf))) return unknownShape(row)
    if (!children && (unitFormula || Number(kp[`I${row}`]?.v))) return unknownShape(row)
    let materials = 0
    if (children) for (let r = Number(children[1]); r <= Number(children[2]); r++) materials += kopecks(price(r, 'material'), volume(r))
    const workPrice = price(row, 'work')
    const work = kopecks(workPrice, volume(row))
    const unit = volume(row) ? materials / 100 / volume(row) : 0
    if (children) {
      const [, a, b] = children
      // Формула массива: пустой или текстовый объём даёт ноль в своём слагаемом, а не ошибку всей суммы.
      formula('КП', `L${row}`, `SUM(IFERROR(ROUND(G${a}:G${b}*I${a}:I${b},2),0))`, rubles(materials), true)
      formula('КП', `I${row}`, `IFERROR(L${row}/G${row},0)`, unit)
    } else formula('КП', `L${row}`, `ROUND(I${row}*G${row},2)`, 0)
    formula('КП', `M${row}`, `ROUND(J${row}*G${row},2)`, rubles(work))
    if (kp[`K${row}`]?.f) formula('КП', `K${row}`, kp[`K${row}`].f, unit + (workPrice ?? 0))
    if (kp[`N${row}`]?.f) formula('КП', `N${row}`, kp[`N${row}`].f, rubles(materials + work))
    costs.set(row, { L: materials, M: work, N: materials + work })
  }
  const sumRows = (col, from, to) => {
    let k = 0
    for (let row = from; row <= to; row++) k += costs.get(row)?.[col] || 0
    return k
  }
  const totals = new Map() // ячейка итога раздела → копейки
  for (const [ref, cell] of Object.entries(kp)) {
    const m = ref[0] !== '!' && /^SUBTOTAL\(9,([LMN])(\d+):\1(\d+)\)$/.exec(cell.f || '')
    if (!m) continue
    totals.set(ref, sumRows(m[1], Number(m[2]), Number(m[3])))
    formula('КП', ref, cell.f, rubles(totals.get(ref)))
  }
  // НДС «в т. ч.»: формула исходной книги или уже записанной копии.
  const vatPart = /^(?:IFERROR\(([LMN]\d+)\*\('Главный лист'!\$C\$26\*1\)\/\(100\+\('Главный лист'!\$C\$26\*1\)\),0\)|IF\('Главный лист'!\$C\$26="","",IFERROR\(ROUND\(([LMN]\d+)\*\('Главный лист'!\$C\$26\*1\)\/\(100\+\('Главный лист'!\$C\$26\*1\)\),2\),0\)\))$/
  const vatCells = new Set()
  for (const [ref, cell] of Object.entries(kp)) {
    const found = ref[0] !== '!' && vatPart.exec(cell.f || '')
    const m = found && [found[0], found[1] || found[2]]
    if (!m || !totals.has(m[1])) continue
    vatCells.add(ref)
    const part = `${m[1]}*(${MAIN_VAT}*1)/(100+(${MAIN_VAT}*1))`
    formula('КП', ref, `IF(${MAIN_VAT}="","",IFERROR(ROUND(${part},2),0))`,
      !vat ? '' : (vat.exempt ? 0 : vatKopecks(totals.get(m[1]), vat.rate) / 100))
  }
  if (overflow) return { error: 'range' }

  // Ставка на «Главном листе»: без ответа — пусто (ставку шаблона не выдаём за ставку подрядчика).
  put('Главный лист', 'C26', !vat ? null : vat.exempt ? 'Без НДС' : vat.rate)
  // Подписи шапок: их сохранённый текст нужен чтению без пересчёта (и защищённому просмотру).
  for (const sheet of ['КП', ...Object.values(listTitles)]) {
    for (const [ref, cell] of Object.entries(wb.Sheets[sheet])) {
      if (ref[0] === '!' || !cell.f?.includes(MAIN_VAT) || cell.t !== 's' || (sheet === 'КП' && vatCells.has(ref))) continue
      const head = vatHeader(cell.f, vat)
      formula(sheet, ref, head.formula, head.cached)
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
