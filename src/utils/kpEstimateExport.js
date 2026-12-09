// Выгрузка сметы КП / ПЗ в Excel (13.11.2026 — как на экране, одной таблицей): выбранные строки (или найденные, или
// вся смета) с формулами и заливкой.
//   • «Смета» — КП до перекидок и план затрат в одной строке: стоимость = материалы + работы, цена = стоимость / кол-во ГП,
//     группа — SUBTOTAL(9, …) по своим выгруженным строкам, ИТОГО — SUBTOTAL; справа — актуальный объём, причина,
//     распределено, свободно (= актуальный − распределено), тендер и подрядчик, примечание;
//   • прямые затраты (09.12.2026, владелец: «в выгрузке ПЗ должны быть внутри позиций КП до перекидок вложены, и отмечены
//     так, чтобы не суммировались второй раз»): под позицией — её ресурсы ПЗ, свёрнутой группировкой Excel (уровень 2),
//     «Строка» = «ПЗ: …», серым курсивом. Сумма ресурса — в своём столбце «Ресурс ПЗ: сумма», который ни в какие итоги не
//     входит; «Прямые затраты, ₽» — только у позиции (как в файле и на экране), поэтому ПЗ не считаются дважды ни
//     SUBTOTAL групп, ни суммой столбца;
//   • «Распределение» — каждая строка «тендер + подрядчик + объём» (сумма = объём × цена) или «+ сумма» без объёма;
//   • «Коэффициенты» и «Паспорт» — как в загруженном файле.
// Заливка строки и ячеек переносится; xlsx-js-style грузится лениво. Сборка — чистая (tests/tender/kp-estimate.test.mjs).
// Цены администратора (20270308, ctx.effective): справа — действующая цена за ед., стоимость по ней и актуальная стоимость;
// «Распределение» — по действующей цене; документы цен — в «Паспорт». Без изменённых цен лист — как раньше.
// ctx.details — Map(id строки → ресурсы ПЗ) (services/kpEstimate.loadAllDetails); нет — без вложенных строк.
import { allocAmount, allocQty, allocValueText, allocationText, ancestorsOf, hasVolume, isMoneyAlloc, isPosition, originalQty, unitPrice } from './kpEstimate.js'

const hex = (c) => `FF${String(c || '').replace('#', '').toUpperCase()}`
const border = { style: 'thin', color: { rgb: 'FFD0D5DD' } }
const borders = { top: border, bottom: border, left: border, right: border }
const HEAD = { font: { bold: true }, fill: { fgColor: { rgb: 'FFE8ECF2' } }, border: borders, alignment: { wrapText: true, vertical: 'center', horizontal: 'center' } }

// Строки выгрузки по порядку сметы: выбранные и их предки (группы — для структуры и SUBTOTAL).
export function exportRowIds(tree, picked) {
  if (!picked) return tree.rows.map((r) => r.id)
  const keep = new Set()
  for (const id of picked) {
    keep.add(id)
    for (const a of ancestorsOf(tree, id)) keep.add(a)
  }
  return tree.rows.filter((r) => keep.has(r.id)).map((r) => r.id)
}

// Ячейка: значение, формула (с вычисленным значением), стиль.
const n = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
function cell(v, f) {
  if (f) return { t: 'n', f, v: n(v) ?? 0 }
  if (v === null || v === undefined || v === '') return null
  if (typeof v === 'number') return { t: 'n', v }
  return { t: 's', v: String(v) }
}

// Таблица листа: [[ячейки]], заливки по строкам, жирные строки, ширины.
function sheetFrom(XLSX, { headers, rows, widths, fills = [], bold = [], numFmt = {}, red = [], wrap = [], levels = null, muted = [], freeze = 3 }) {
  const ws = {}
  const put = (r, c, value) => {
    const ref = XLSX.utils.encode_cell({ r, c })
    ws[ref] = value || { t: 's', v: '' }
    return ws[ref]
  }
  headers.forEach((h, c) => { put(0, c, { t: 's', v: h }).s = HEAD })
  rows.forEach((row, i) => {
    const r = i + 1
    for (let c = 0; c < headers.length; c++) {
      const ref = put(r, c, row[c])
      const style = { border: borders, alignment: { vertical: 'top', wrapText: wrap.includes(c) } }
      if (numFmt[c] && ref.t === 'n') ref.z = numFmt[c]
      const fill = fills[i]?.cells?.[c] || fills[i]?.row
      if (fill) style.fill = { fgColor: { rgb: hex(fill) } }
      if (bold[i]) style.font = { bold: true }
      if (muted[i]) style.font = { italic: true, color: { rgb: 'FF667085' } }
      if (red[i]?.includes(c)) style.font = { ...(style.font || {}), color: { rgb: 'FFC62828' } }
      ref.s = style
    }
  })
  ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(rows.length, 1), c: headers.length - 1 } })
  ws['!cols'] = widths.map((w) => ({ wch: w }))
  ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: headers.length - 1 } }) }
  ws['!freeze'] = { xSplit: freeze, ySplit: 1 }
  // Вложенные строки (ресурсы ПЗ под позицией): уровень группировки, свёрнуты; кнопка «+» — у позиции над ними.
  if (levels?.some(Boolean)) {
    ws['!rows'] = [{}, ...rows.map((_, i) => (levels[i] ? { level: levels[i], hidden: true } : {}))]
    ws['!outline'] = { above: true }
  }
  return ws
}

const MONEY = '#,##0.00'
const QTY = '#,##0.####'

// ── Смета ───────────────────────────────────────────────────────────────────
// Столбцы листа по ключам: [ключ, заголовок, ширина, формат]; буквы формул — от номера столбца. 09.12.2026: «Строка» (тип
// строки — фильтр «позиция» оставляет КП, «ПЗ: …» — состав) и три столбца ресурса ПЗ вместо разбивки ПЗ осн./вспом./работы
// (разбивка — фильтром по «Строке» вложенных ресурсов).
const EST_COLS = [
  ['code', 'Код', 10], ['pos', '№ п/п', 8], ['name', 'Наименование', 80], ['kind', 'Строка', 16], ['unit', 'Ед.', 7],
  ['qty', 'Кол-во (ГП)', 12, QTY], ['materials', 'Материалы, ₽', 16, MONEY], ['works', 'Работы, ₽', 16, MONEY],
  ['total', 'Стоимость КП, ₽', 18, MONEY], ['price', 'Цена за ед., ₽', 13, MONEY], ['direct', 'Прямые затраты, ₽', 18, MONEY],
  ['resQty', 'Ресурс ПЗ: кол-во', 12, QTY], ['resPrice', 'Ресурс ПЗ: цена за ед., ₽', 14, MONEY],
  ['resSum', 'Ресурс ПЗ: сумма, ₽ (уже в «Прямые затраты» позиции, не суммировать)', 20, MONEY],
  ['actual', 'Актуальный объём', 12, QTY], ['reason', 'Причина изменения', 26], ['distributed', 'Распределено', 12, QTY],
  ['free', 'Свободно', 12, QTY], ['alloc', 'Тендер и подрядчик', 34], ['note', 'Примечание', 34],
  ['customer', 'Примечание заказчика', 24], ['gp', 'Примечание ГП', 24],
]
export const EST_COL = Object.fromEntries(EST_COLS.map(([k], i) => [k, i]))
const C = EST_COL
const letter = (i) => (i < 26 ? String.fromCharCode(65 + i) : String.fromCharCode(64 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26)))
const L = (key) => letter(C[key])
export const ESTIMATE_HEAD = EST_COLS.map(([, h]) => h)
// Столбец таблицы портала → столбец листа (для заливки ячеек; «direct» — заливки, сделанные до 09.12.2026).
const CELL = { code: C.code, name: C.name, qty_gp: C.qty, total: C.total, direct: C.direct, actual: C.actual, free: C.free, alloc: C.alloc, note: C.note }
// Суммируемые столбцы (SUBTOTAL групп и ИТОГО): ключ свода computeStates. Ресурсы ПЗ сюда не входят.
const SUM_COLS = [['materials', 'materials'], ['works', 'works'], ['total', 'total'], ['direct', 'direct']]

// Столбцы действующих цен (только если цены менялись): номер столбца листа.
export const PRICE_HEAD = ['Действующая цена за ед., ₽', 'Стоимость по действующей цене, ₽', 'Актуальная стоимость, ₽']
const PRICE_COL = ESTIMATE_HEAD.length
const allocText = (allocs) => (allocs || []).map((a) => `${allocationText(a)}: ${allocValueText(a)}`).join('; ')

// Подпись вложенной строки ресурса: «ПЗ: мат, осн.» — тип из файла ПЗ, осн./вспом. — у материалов.
const resKind = (r) => `ПЗ: ${String(r.t || 'ресурс').trim()}${r.m ? (r.m === 'вспом' ? ', вспом.' : ', осн.') : ''}`
const fmtK = (v) => String(v).replace('.', ',')
const resNote = (r) => [r.note, r.k ? `коэфф. расхода ${fmtK(r.k)}` : null, r.dl ? `доставка ${fmtK(r.dl)} ₽ за ед.` : null].filter(Boolean).join('; ')

function estimateSheetRows(ctx, ids) {
  const { tree, marks, allocsByRow, states, sums } = ctx
  const details = ctx.details instanceof Map ? ctx.details : null
  const resOf = (id) => {
    const list = details?.get(id)
    return Array.isArray(list) ? list : []
  }
  const rowsOut = []
  const fills = []
  const bold = []
  const red = []
  const levels = []
  const muted = []
  // Строки листа: строки сметы; под позицией — её ресурсы ПЗ; (27.11.2026) под группой с собственными ресурсами прямых затрат
  // («Событие 6.1»: ресурсы прямо под разделом, до его позиций) — строка с их суммой (и её ресурсы под ней). Строка суммы
  // обычная (не SUBTOTAL), поэтому входит в SUBTOTAL группы, её предков и ИТОГО — как на экране; формулой «SUBTOTAL(…)+свои»
  // у группы её бы потеряли предки (Excel пропускает ячейки с SUBTOTAL целиком).
  const entries = []
  for (const id of ids) {
    entries.push({ id })
    const r = tree.byId.get(id)
    if (tree.children.has(id)) {
      if (Number(r?.pz?.direct_own)) {
        entries.push({ id, own: true })
        for (const res of resOf(id)) entries.push({ id, res })
      }
    } else if (isPosition(r)) {
      for (const res of resOf(id)) entries.push({ id, res })
    }
  }
  // Последняя строка ветки в выгрузке — для SUBTOTAL группы.
  const lastOf = new Map()
  for (let i = entries.length - 1; i >= 0; i--) {
    const { id } = entries[i]
    if (!lastOf.has(id)) lastOf.set(id, i + 2)
    for (const a of ancestorsOf(tree, id)) if (!lastOf.has(a)) lastOf.set(a, i + 2)
  }
  entries.forEach(({ id, own, res }, i) => {
    fills[i] = { row: null, cells: {} }
    bold[i] = false
    if (res) {
      const out = []
      out[C.code] = cell(tree.byId.get(id).code)
      out[C.name] = cell(res.n)
      out[C.kind] = cell(resKind(res))
      out[C.unit] = cell(res.u)
      out[C.resQty] = cell(n(res.q))
      out[C.resPrice] = cell(n(res.p))
      out[C.resSum] = cell(n(res.s) ?? 'без цены')
      out[C.note] = cell(resNote(res))
      rowsOut.push(out)
      levels[i] = 1
      muted[i] = true
      return
    }
    if (own) {
      const out = []
      out[C.code] = cell(tree.byId.get(id).code)
      out[C.name] = cell('Собственные ресурсы прямых затрат (вне позиций)')
      out[C.kind] = cell('ПЗ группы')
      out[C.direct] = cell(n(tree.byId.get(id).pz.direct_own))
      rowsOut.push(out)
      return
    }
    const r = tree.byId.get(id)
    const k = r.kp || {}
    const p = r.pz || {}
    const R = i + 2
    const mark = marks.get(id)
    const s = states.get(id)
    const group = tree.children.has(id)
    const out = []
    out[C.code] = cell(r.code)
    out[C.pos] = cell(r.pos_no && Number.isFinite(Number(r.pos_no)) ? Number(r.pos_no) : r.pos_no)
    out[C.name] = cell(r.name)
    out[C.kind] = cell(group ? 'группа' : isPosition(r) ? 'позиция' : 'строка')
    out[C.unit] = cell(r.unit)
    out[C.qty] = r.unit ? cell(originalQty(r)) : null
    if (group) {
      const last = lastOf.get(id)
      const sum = sums.get(id) || {}
      for (const [key, sumKey] of SUM_COLS) out[C[key]] = last > R ? cell(sum[sumKey], `SUBTOTAL(9,${L(key)}${R + 1}:${L(key)}${last})`) : null
    } else {
      out[C.materials] = cell(n(k.materials))
      out[C.works] = cell(n(k.works))
      const totalV = n(k.total)
      out[C.total] = r.unit && (out[C.materials] || out[C.works]) ? cell(totalV, `${L('materials')}${R}+${L('works')}${R}`) : cell(totalV)
      out[C.direct] = cell(n(p.direct))
    }
    if (r.unit) out[C.price] = cell(unitPrice(r) || null, `IF(${L('qty')}${R}<>0,${L('total')}${R}/${L('qty')}${R},"")`)
    if (isPosition(r) && s) {
      out[C.actual] = cell(s.actual)
      out[C.reason] = cell(mark?.actual_reason)
      out[C.distributed] = cell(s.distributed)
      out[C.free] = cell(s.free, `${L('actual')}${R}-${L('distributed')}${R}`)
      out[C.alloc] = cell(allocText(allocsByRow.get(id)))
      if (s.status === 'over') red[i] = [C.free]
    } else if (hasVolume(r) && mark?.actual_qty !== null && mark?.actual_qty !== undefined) {
      out[C.actual] = cell(Number(mark.actual_qty))
      out[C.reason] = cell(mark?.actual_reason)
    }
    out[C.note] = cell(mark?.note)
    out[C.customer] = cell(r.customer_note)
    out[C.gp] = cell(r.gp_note || p.note)
    if (ctx.effective?.size) {
      const eff = ctx.effective.get(id)
      if (!group && isPosition(r) && r.unit && eff?.unit !== undefined) out[PRICE_COL] = cell(eff.unit)
      if (eff) out[PRICE_COL + 1] = cell(eff.total)
      const current = group ? sums.get(id)?.current : s?.current
      if (current !== undefined && current !== null) out[PRICE_COL + 2] = cell(current)
      if (eff?.changed) red[i] = [...(red[i] || []), PRICE_COL, PRICE_COL + 1]
    }
    rowsOut.push(out)
    fills[i] = { row: mark?.fill, cells: mapCellFills(mark?.cell_fills, CELL) }
    bold[i] = group
  })
  const T = entries.length + 2
  const total = []
  total[C.name] = cell('ИТОГО')
  for (const [key, sumKey] of SUM_COLS) total[C[key]] = cell(ctx.total?.[sumKey], `SUBTOTAL(9,${L(key)}2:${L(key)}${T - 1})`)
  if (ctx.effective?.size) total[PRICE_COL + 2] = cell(ctx.total?.current)
  rowsOut.push(total)
  bold[entries.length] = true
  return { rows: rowsOut, fills, bold, red, levels, muted, resources: entries.filter((e) => e.res).length }
}

function mapCellFills(cf, map) {
  if (!cf) return null
  const out = {}
  for (const [key, color] of Object.entries(cf)) if (key in map) out[map[key]] = color
  return Object.keys(out).length ? out : null
}

export async function buildEstimateWorkbook(ctx, { ids, scopeLabel = '' } = {}) {
  const mod = await import('xlsx-js-style')
  const XLSX = mod.utils ? mod : mod.default
  return buildWith(XLSX, ctx, { ids, scopeLabel })
}

export function buildWith(XLSX, ctx, { ids, scopeLabel = '' }) {
  const wb = XLSX.utils.book_new()
  const e = estimateSheetRows(ctx, ids)
  const withPrices = !!ctx.effective?.size
  const numFmt = {}
  EST_COLS.forEach(([, , , fmt], i) => { if (fmt) numFmt[i] = fmt })
  if (withPrices) Object.assign(numFmt, { [PRICE_COL]: MONEY, [PRICE_COL + 1]: MONEY, [PRICE_COL + 2]: MONEY })
  XLSX.utils.book_append_sheet(wb, sheetFrom(XLSX, {
    headers: withPrices ? [...ESTIMATE_HEAD, ...PRICE_HEAD] : ESTIMATE_HEAD, rows: e.rows, fills: e.fills, bold: e.bold, red: e.red,
    levels: e.levels, muted: e.muted, freeze: C.kind + 1,
    wrap: [C.reason, C.alloc, C.note, C.customer, C.gp], numFmt,
    widths: [...EST_COLS.map(([, , w]) => w), ...(withPrices ? [16, 18, 18] : [])],
  }), 'Смета')

  const rows = []
  for (const id of ids) {
    const r = ctx.tree.byId.get(id)
    // Сумма распределения — по действующей цене (с изменениями администратора), как на экране.
    const price = ctx.effective?.get(id)?.unit ?? unitPrice(r)
    for (const a of ctx.allocsByRow.get(id) || []) {
      const R = rows.length + 2
      const q = allocQty(a)
      // Суммой без объёма (20270314): объёма нет, сумма — как задана.
      const money = isMoneyAlloc(a)
      rows.push([cell(r.code || r.pos_no), cell(r.name), cell(r.unit), cell(a.tender_label), cell(a.counterparty_name), money ? cell('—') : cell(q),
        cell(price || null), money ? cell(allocAmount(a)) : cell(q * price, `F${R}*G${R}`), cell([money ? 'суммой, без объёма' : null, a.note, a.contract_label].filter(Boolean).join('; ')),
        cell(a.updated_by_name || a.created_by_name), cell(a.updated_at ? new Date(a.updated_at).toLocaleString('ru-RU') : '')])
    }
  }
  XLSX.utils.book_append_sheet(wb, sheetFrom(XLSX, {
    headers: ['Код', 'Наименование', 'Ед.', 'Тендер', 'Подрядчик', 'Объём', 'Цена за ед., ₽', 'Сумма, ₽', 'Примечание', 'Изменил', 'Когда'],
    rows, numFmt: { 5: QTY, 6: MONEY, 7: MONEY }, wrap: [1, 8], widths: [12, 60, 7, 14, 34, 12, 14, 16, 30, 22, 18],
  }), 'Распределение')

  if (ctx.meta?.coefficients?.length) {
    const ws = XLSX.utils.aoa_to_sheet(ctx.meta.coefficients)
    ws['!cols'] = [{ wch: 40 }, { wch: 60 }, { wch: 14 }, { wch: 18 }, { wch: 18 }, { wch: 12 }]
    XLSX.utils.book_append_sheet(wb, ws, 'Коэффициенты')
  }
  const est = ctx.estimate || {}
  const lines = [...(ctx.meta?.passport || [])]
  lines.push([], ['Портал: версия загружена', [est.created_by_name, est.activated_at || est.created_at ? new Date(est.activated_at || est.created_at).toLocaleString('ru-RU') : ''].filter(Boolean).join(', ')],
    ['Портал: файлы', [...new Set([est.kp_file_name, est.pz_file_name].filter(Boolean))].join('; ')],
    ['Портал: выгрузка', `${new Date().toLocaleString('ru-RU')}${scopeLabel ? `, ${scopeLabel}` : ''}`],
    ['Как считается остаток', 'Объём — «Количество (ГП)» КП до перекидок (уточнённый — «Актуальный объём»). Свободно = актуальный объём − сумма распределений «тендер + подрядчик»; распределение суммой без объёма — долей объёма по цене за единицу.'])
  if (e.resources) {
    lines.push(['Прямые затраты в составе позиций', `Под позициями — ${e.resources} строк ресурсов ПЗ, свёрнуты группировкой (кнопки «1 / 2» слева). «Строка» = «ПЗ: …», серым курсивом. Их сумма — только в столбце «Ресурс ПЗ: сумма» и уже входит в «Прямые затраты» позиции: в итоги не включайте. Фильтр «Строка» = «позиция» оставляет КП до перекидок.`])
  }
  if (withPrices) {
    lines.push(['Цены', 'Действующая цена — с изменениями администратора: своя цена позиции или новая сумма группы (позиции внутри пересчитаны пропорционально). Стоимость КП — из файла.'])
    for (const d of ctx.priceDocs || []) {
      lines.push([`Документ цен: ${d.title}`, [d.stage, d.applied_by_name, d.applied_at ? new Date(d.applied_at).toLocaleString('ru-RU') : '', d.summary?.applied != null ? `изменено строк ${d.summary.applied}` : ''].filter(Boolean).join(', ')])
    }
  }
  const ws = XLSX.utils.aoa_to_sheet(lines)
  ws['!cols'] = [{ wch: 34 }, { wch: 110 }]
  XLSX.utils.book_append_sheet(wb, ws, 'Паспорт')
  // Сжатие: со вложенными ресурсами ПЗ лист — тысячи строк (смета «Событие 6.2»: 8,6 тыс.), без него файл ~9 МБ.
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx', compression: true })
}
