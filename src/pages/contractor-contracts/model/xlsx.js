// Выгрузки раздела «Договоры» в Excel (§5 плана). Заливки — как у выгрузки ВОР: шапка, раздел, работа, итог.
// Суммы берутся из модели и здесь не пересчитываются: строка акта, закрывающая позицию, отличается от «объём × цена» на копейку.
// build* собирает книгу ({ fileName, bytes }), save* отдаёт её файлом.
import saveAs from 'file-saver'
import { currencySymbol } from '../../../utils/estimateImport.js'
import { safeFileName } from '../../../utils/fileNames.js'
import { WAYS, dmTotalsOf, formName, gapText, requestTitle, sumTotals, totalsOf } from './contracts.js'
import { parseQty, periodLabel, periodRange, ruDate } from './format.js'
import { fromQtyUnits } from './money.js'

const FILL = { head: 'FFD8D8D8', section: 'FFAEABAB', doc: 'FFDCEBF0', work: 'FFEEE9DB', own: 'FF9CC2E5', total: 'FFFFE598' }
const LINE = { style: 'thin', color: { rgb: 'FF7F7F7F' } }
const BORDER = { top: LINE, bottom: LINE, left: LINE, right: LINE }
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
// Скрытый столбец шаблона и КС-2: по нему загрузка находит позицию и при повторных номерах.
const ID_HEADER = 'ID строки'
const ID_COLUMN = { wch: 38, hidden: true }

// ── Ячейки и строки ─────────────────────────────────────────────────────────

// Копейки → число с двумя знаками; неизвестная сумма — прочерк.
const money = (kopecks) => (kopecks == null ? '—' : { t: 'n', v: kopecks / 100, z: '#,##0.00' })
const count = (value) => ({ t: 'n', v: value, z: Number.isInteger(value) ? '#,##0' : '#,##0.#####' })

const plain = (...cells) => ({ cells, plain: true })
const title = (text) => ({ cells: [text], plain: true, title: true })
const head = (...cells) => ({ cells, fill: FILL.head, bold: true })
const total = (cells) => ({ cells, fill: FILL.total, bold: true })

// rows: [{ cells, fill, bold, plain, title, own }] — plain: строка шапки документа без сетки, own: столбец для заполнения.
async function book(sheetName, fileName, columns, rows) {
  const mod = await import('xlsx-js-style')
  const XLSX = mod.default?.utils ? mod.default : mod
  const sheet = XLSX.utils.aoa_to_sheet(rows.map((row) => row.cells))
  rows.forEach((row, r) => {
    for (let c = 0; c < (row.plain ? row.cells.length : columns.length); c += 1) {
      const ref = XLSX.utils.encode_cell({ r, c })
      const cell = sheet[ref] || (sheet[ref] = { t: 's', v: '' })
      const fill = row.own === c ? FILL.own : row.fill
      cell.s = {
        font: { name: 'Arial', sz: row.title ? 12 : 9, bold: !!(row.bold || row.title) },
        // Шапка документа — по левому краю: сумма счёта иначе уезжает к правому краю широкого столбца.
        alignment: { vertical: 'center', wrapText: !row.plain, ...(row.plain ? { horizontal: 'left' } : {}) },
        ...(row.plain ? {} : { border: BORDER }),
        ...(fill ? { fill: { fgColor: { rgb: fill } } } : {}),
      }
    }
  })
  sheet['!cols'] = columns.map((column) => (typeof column === 'number' ? { wch: column } : column))
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, sheet, sheetName)
  return {
    fileName: safeFileName(fileName),
    bytes: XLSX.write(workbook, { type: 'array', bookType: 'xlsx', compression: true }),
  }
}

const download = ({ fileName, bytes }) => saveAs(new Blob([bytes], { type: XLSX_TYPE }), fileName)

// ── Подписи ─────────────────────────────────────────────────────────────────

const contractRef = (contract) => (contract.number ? `№ ${contract.number}` : 'без номера')
const contractCaption = (contract) => `${contractRef(contract)}${contract.date ? ` от ${ruDate(contract.date)}` : ''}`
const objectText = (object) => [object.name, object.address].filter(Boolean).join(', ')

const parties = (contract, organization) => [
  plain('Генподрядчик', 'ООО «СУ-10»'),
  plain('Подрядчик', organization || ''),
  plain('Объект', objectText(contract.object)),
  plain('Договор', contractCaption(contract)),
]

// «ПДЦ неполная» с названием ДС — в ПДЦ, смете, шаблоне и КС-2 (§3.4 плана).
function warning(contract) {
  if (!contract.gaps.length) return []
  return [{ cells: [`ПДЦ неполная: ${contract.gaps.map(gapText).join('; ')}`], plain: true, bold: true, fill: FILL.total }]
}

// Режим цен так же, как в итогах модели: ставка 0 — «без НДС» при любом признаке.
const priceMode = (rate, included) => (included && rate !== 0 ? 'with' : 'without')
const VAT_WORDS = { with: 'с НДС', without: 'без НДС' }
// Заголовок денежного столбца. При смешанных режимах НДС в заголовке нет — он назван у части.
const caption = (name, mode, currency) => `${name}${VAT_WORDS[mode] ? ` ${VAT_WORDS[mode]}` : ''}${currency ? `, ${currencySymbol(currency)}` : ''}`

// Строки итогов: без НДС, НДС (при ставке 0 её нет), всего; key — какая это сумма в Totals.
function footer(totals, label) {
  const zero = totals.rate === 0
  let vat = totals.rate == null ? 'НДС' : `НДС ${String(totals.rate).replace('.', ',')} %`
  if (totals.unknown.length) vat = 'НДС: ставка не указана'
  return [
    { label: `${label} без НДС`, key: 'net' },
    ...(zero ? [] : [{ label: vat, key: 'vat' }]),
    { label: zero ? 'Всего' : 'Всего с НДС', key: 'gross' },
  ]
}

// Строки документа (акт, заявка). У договора из нескольких частей перед строками части — её название.
function lineRows(contract, lines, labelColumn, cellsOf) {
  const labels = new Map(contract.refs.filter((ref) => ref.psdcId).map((ref) => [ref.documentId, ref.label]))
  const modes = lines.map((line) => priceMode(line.vatRate, line.vatIncluded))
  const mixed = new Set(modes).size > 1
  return lines.flatMap((line, i) => {
    const row = { cells: cellsOf(line, i) }
    if (labels.size < 2 || line.documentId === lines[i - 1]?.documentId) return [row]
    const cells = Array(labelColumn).fill('')
    cells.push(`${labels.get(line.documentId) || ''}${mixed ? ` · цены ${VAT_WORDS[modes[i]]}` : ''}`)
    return [{ cells, fill: FILL.doc, bold: true }, row]
  })
}

// ── ПДЦ ─────────────────────────────────────────────────────────────────────

export function buildPdc(contract, derived, partKeys) {
  const parts = derived.parts.filter((part) => partKeys.includes(part.ref.key))
  const totals = totalsOf(derived, derived.rows.filter((row) => partKeys.includes(row.partKey)))
  const of = (name) => caption(name, totals.mode, contract.currency)
  const rows = [
    title(`ПДЦ · договор ${contractCaption(contract)}`), plain(contract.subject), plain('Объект', '', objectText(contract.object)),
    ...warning(contract), plain(),
    head('№ п/п', 'ДМ', 'Наименование работ и материалов', 'Ед. изм.', 'Объём', 'Норма расхода', of('Цена материала'), of('Цена работ'),
      of('Единичная расценка'), of('Стоимость материалов'), of('Стоимость работ'), of('Общая стоимость'), 'Предъявлено, объём', 'Завод-изготовитель'),
  ]
  for (const part of parts) {
    const note = totals.mode === 'mixed' ? ` · цены ${VAT_WORDS[priceMode(part.vat.rate, part.vat.included)]}` : ''
    rows.push({ cells: ['', '', `${part.ref.label}${note}`], fill: FILL.doc, bold: true })
    for (const section of part.sections) {
      const sum = totalsOf(derived, derived.subtreeRows.get(section.id) || [])
      rows.push({
        cells: [section.num, '', section.name, '', '', '', '', '', '', money(sum.materials), money(sum.works), money(sum.own)],
        fill: FILL.section, bold: true,
      })
      for (const row of derived.rowsBySection.get(section.id) || []) {
        const dm = row.dm ? 'ДМ' : ''
        rows.push({
          cells: [row.code, dm, row.name, row.unit, count(row.volume), '', row.dm ? '' : money(row.matPrice), money(row.workPrice),
            money(row.unitPrice), row.dm ? '' : money(row.matCost), money(row.workCost), money(row.total), count(derived.presented(row.id)),
            row.hasMaterial ? '' : row.maker],
          fill: FILL.work, bold: true,
        })
        // Строка материала: его количество по норме и цена за единицу материала.
        if (row.hasMaterial) {
          rows.push({
            // Давальческий — «не в цене», как на экране: столбец стоимости складывается в итог раздела.
            cells: ['', dm, row.material, row.unit, count(row.need), count(row.norm), money(row.matUnitPrice), '', '',
              row.dm ? 'не в цене' : money(row.matCost), '', '', '', row.maker],
          })
        }
      }
    }
  }
  for (const line of footer(totals, 'ИТОГО')) rows.push(total(['', '', line.label, '', '', '', '', '', '', '', '', money(totals[line.key])]))
  return book('ПДЦ', `ПДЦ — договор ${contractRef(contract)}.xlsx`, [8, 5, 52, 8, 11, 9, 14, 14, 15, 17, 17, 17, 13, 24], rows)
}

// ── Материалы ───────────────────────────────────────────────────────────────

export function buildMaterials(items, name) {
  const list = items.flatMap(({ contract, derived }) => derived.rows.filter((row) => row.hasMaterial).map((row) => {
    const vat = derived.vatOf(row.partKey)
    return { contract, derived, row, mode: priceMode(vat.rate, vat.included) }
  }))
  // Режим и валюта одни на всю выгрузку — в заголовке, разные — отдельным столбцом у каждой строки.
  const uniform = new Set(list.map((x) => `${x.mode} ${x.contract.currency}`)).size < 2
  const of = (label) => (uniform ? caption(label, list[0]?.mode, list[0]?.contract.currency) : label)
  const rows = [
    title(`Материалы по ПДЦ · ${name}`), plain(),
    head('Договор', '№ позиции', 'Материал', 'Позиция ПДЦ', 'Завод-изготовитель', 'Приобретатель', 'Ед. изм.', 'По ПДЦ', 'Заказано',
      'В черновиках', of('Цена'), of('Стоимость'), ...(uniform ? [] : ['Цены указаны'])),
  ]
  for (const { contract, derived, row, mode } of list) {
    rows.push({
      cells: [contractRef(contract), row.code, row.material, row.name, row.maker, row.dm ? 'СУ-10 (ДМ)' : 'Подрядчик', row.unit,
        count(row.need), count(derived.ordered(row.id)), count(derived.drafted(row.id)), money(row.matUnitPrice),
        row.dm ? 'не в цене' : money(row.matCost),
        ...(uniform ? [] : [`${VAT_WORDS[mode]}, ${currencySymbol(contract.currency)}`])],
    })
  }
  return book('Материалы', `Материалы — ${name}.xlsx`, [16, 10, 42, 42, 24, 14, 8, 12, 12, 13, 14, 17, ...(uniform ? [] : [15])], rows)
}

// ── Смета по объекту ────────────────────────────────────────────────────────

// selection — чем отобраны договоры («договор № …», «действующие договоры»); пусто — все.
export function buildEstimate(object, items, organization, selection = '') {
  // Договор без ПДЦ в общий итог не входит: его нули сменили бы режим НДС итога.
  const list = items.map((item) => ({ ...item, sums: item.derived.pdc ? totalsOf(item.derived, item.derived.rows) : null }))
  const grand = sumTotals(list.map((x) => x.sums))
  // Один режим и одна валюта — в заголовке, иначе подписаны у каждого договора.
  const uniform = !!grand?.currency && grand.mode !== 'mixed'
  const of = (label) => (uniform ? caption(label, grand.mode, grand.currency) : label)
  const rows = [
    title(`Смета по объекту · ${object.name}`), plain(organization || ''), plain(object.address || ''),
    ...(selection ? [plain(`Отбор: ${selection}`)] : []), plain(),
    head('Договор', '№', 'Раздел / позиция', 'Ед. изм.', 'Объём', of('Материалы'), of('Работы'), of('Общая стоимость'), of('Предъявлено по КС')),
  ]
  for (const { contract, derived, sums } of list) {
    const ref = contractRef(contract)
    const line = (cells, t, more) => ({
      cells: [...cells, money(t.materials), money(t.works), money(t.mode === 'mixed' ? t.net : t.own), money(t.done)], ...more,
    })
    let note = ''
    if (!uniform && sums) {
      const prices = sums.mode === 'mixed' ? 'суммы без НДС' : `цены ${VAT_WORDS[sums.mode]}`
      note = ` · ${prices}, ${currencySymbol(contract.currency)}`
    }
    const cells = [ref, '', `${contract.subject}${note}`, '', '']
    rows.push(sums ? line(cells, sums, { fill: FILL.doc, bold: true })
      : { cells: [...cells, '—', '—', '—', '—'], fill: FILL.doc, bold: true }, ...warning(contract))
    if (!sums) {
      rows.push({ cells: [ref, '', 'ПДЦ не загружена'] })
      continue
    }
    for (const part of derived.parts) {
      if (derived.parts.length > 1) {
        const mode = sums.mode === 'mixed' ? ` · цены ${VAT_WORDS[priceMode(part.vat.rate, part.vat.included)]}` : ''
        rows.push({ cells: [ref, '', `${part.ref.label}${mode}`], fill: FILL.work, bold: true })
      }
      for (const section of part.sections) {
        rows.push(line([ref, section.num, section.name, '', ''], totalsOf(derived, derived.subtreeRows.get(section.id) || []),
          { fill: FILL.section, bold: true }))
        for (const row of derived.rowsBySection.get(section.id) || []) {
          rows.push({
            cells: [ref, row.code, row.name, row.unit, count(row.volume), row.dm ? 'ДМ' : money(row.matCost), money(row.workCost),
              money(row.total), money(derived.presentedAmount(row.id))],
          })
        }
      }
    }
  }
  if (grand && !grand.currency) rows.push(total(['', '', 'Договоры в разных валютах — общий итог не считается']))
  else if (grand) {
    // Материалы, работы и предъявленное стоят в строке той же базы, что и они сами.
    const base = grand.mode === 'with' ? 'gross' : 'net'
    for (const line of footer(grand, 'ИТОГО')) {
      const own = line.key === base
      rows.push(total(['', '', line.label, '', '', own ? money(grand.materials) : '', own ? money(grand.works) : '', money(grand[line.key]),
        own ? money(grand.done) : '']))
    }
  }
  // Материалы СУ-10 в итоги не входят — отдельной строкой, по тем же правилам НДС и валют, что на экране.
  const dm = sumTotals(list.filter((x) => x.sums && x.derived.rows.some((row) => row.dm)).map((x) => dmTotalsOf(x.derived, x.derived.rows)))
  const value = dm && (dm.mode === 'mixed' ? dm.net : dm.own)
  if (dm?.currency && value !== 0) {
    const words = `${VAT_WORDS[dm.mode === 'mixed' ? 'without' : dm.mode]}, ${currencySymbol(dm.currency)}`
    rows.push({ cells: ['', '', `Материалы СУ-10, в цену не входят (${words})`, '', '', money(value)] })
  }
  return book('Смета', `Смета по объекту — ${object.name}.xlsx`, [18, 8, 52, 8, 11, 18, 18, 20, 21], rows)
}

// ── КС-2, КС-3, заявка ──────────────────────────────────────────────────────

export function buildKs2Template(contract, derived, act) {
  const rows = [
    title(`Шаблон КС-2 по ПДЦ · договор ${contractCaption(contract)}`), plain('Период', act ? periodLabel(act.periodFrom.slice(0, 7)) : ''),
    ...warning(contract), plain(),
    head('№ позиции ПДЦ', 'Наименование работ', 'Ед. изм.', 'Объём по ПДЦ', 'Предъявлено ранее', 'Остаток', 'Объём за период', ID_HEADER),
  ]
  const labels = new Map(contract.refs.filter((ref) => ref.psdcId).map((ref) => [ref.key, ref.label]))
  let partKey = null
  for (const row of derived.rows) {
    const before = derived.presentedUnits(row.id, act?.number)
    const left = row.volumeUnits - before
    if (left <= 0) continue
    if (labels.size > 1 && row.partKey !== partKey) rows.push({ cells: ['', labels.get(row.partKey)], fill: FILL.doc, bold: true })
    partKey = row.partKey
    rows.push({
      cells: [row.code, row.name, row.unit, count(row.volume), count(fromQtyUnits(before)), count(fromQtyUnits(left)), '', row.id], own: 6,
    })
  }
  return book('КС-2', `Шаблон КС-2 — договор ${contractRef(contract)}.xlsx`, [14, 54, 8, 13, 17, 13, 16, ID_COLUMN], rows)
}

export function buildKs2(contract, derived, act, organization) {
  const totals = derived.actTotals(act)
  const of = (label) => caption(label, totals.mode, contract.currency)
  const rows = [
    title(`Акт № ${act.number} о приёмке выполненных работ (форма КС-2)`), plain('Период', periodRange(act.periodFrom.slice(0, 7))),
    ...parties(contract, organization), ...warning(contract), plain(),
    head('№ п/п', '№ позиции ПДЦ', 'Наименование работ', 'Ед. изм.', 'Количество', of('Цена за единицу'), of('Стоимость'), ID_HEADER),
    ...lineRows(contract, derived.actLines(act), 2, (line, i) => [count(i + 1), line.number, line.name, line.unit, count(line.volume),
      money(line.unitPrice), money(line.amount), line.psdcRowId]),
    ...footer(totals, 'ИТОГО').map((line) => total(['', '', line.label, '', '', '', money(totals[line.key])])),
    plain(), plain('Сдал', '', '____________________'), plain('Принял', '', '____________________'),
  ]
  return book('КС-2', formName('КС-2', act), [14, 15, 54, 8, 13, 18, 18, ID_COLUMN], rows)
}

export function buildKs3(contract, derived, act, organization) {
  const { start, year, period } = derived.ks3(act)
  const unit = currencySymbol(contract.currency)
  const rows = [
    title(`Справка № ${act.number} о стоимости выполненных работ (форма КС-3)`),
    plain('Период', periodRange(act.periodFrom.slice(0, 7))), ...parties(contract, organization), plain(),
    head('Наименование', `С начала работ, ${unit}`, `С начала года, ${unit}`, `За отчётный период, ${unit}`),
    // Подпись НДС задают все акты с начала работ: они включают и год, и период.
    ...footer(start, 'Стоимость выполненных работ').map((line) => {
      const cells = [line.label, money(start[line.key]), money(year[line.key]), money(period[line.key])]
      return line.key === 'gross' ? total(cells) : { cells }
    }),
    plain(), plain('Сдал', '____________________'), plain('Принял', '____________________'),
  ]
  return book('КС-3', formName('КС-3', act), [48, 24, 24, 26], rows)
}

export function buildRequest(contract, derived, request, organization) {
  const totals = derived.requestTotals(request)
  const of = (label) => caption(label, totals.mode, contract.currency)
  const way = WAYS[request.way]
  const fields = request.fields || {}
  const value = (key) => String(fields[key] ?? '')
  const date = (key) => ruDate(fields[key])
  const invoiceSum = parseQty(fields.invoiceSum)
  let details = []
  if (request.way === 'rp') {
    details = [
      ['Поставщик', value('supplier')], ['ИНН', value('inn')],
      ['Счёт', [value('invoice') && `№ ${value('invoice')}`, date('invoiceDate') && `от ${date('invoiceDate')}`].filter(Boolean).join(' ')],
      ['Сумма счёта с НДС', invoiceSum > 0 ? { t: 'n', v: invoiceSum, z: '#,##0.00' } : value('invoiceSum')],
      ['Оплатить до', date('payTo')], ['Условия отгрузки', value('shipping')], ['Место поставки', value('place')],
    ]
  } else if (request.way === 'su10') {
    details = [['Поставка к', date('due')], ['Место поставки', value('place')], ['Комментарий', value('note')]]
  }
  const rows = [
    title([`${requestTitle(request)}${request.sentAt ? ` от ${ruDate(request.sentAt)}` : ''}`, way?.title].filter(Boolean).join(' · ')),
    ...parties(contract, organization), plain(),
    head('№ позиции ПДЦ', 'Материал', 'Позиция ПДЦ', 'Приобретатель', 'Ед. изм.', 'Количество', of('Цена по ПДЦ'), of('Сумма')),
    ...lineRows(contract, derived.requestLines(request), 1, (line) => [line.number, line.material, line.name,
      line.isCustomerMaterial ? 'СУ-10 (ДМ)' : 'Подрядчик', line.unit, count(line.volume), money(line.unitPrice), money(line.amount)]),
    ...footer(totals, 'ИТОГО по ценам ПДЦ').map((line) => total(['', line.label, '', '', '', '', '', money(totals[line.key])])),
    plain(),
    ...details.map(([label, detail]) => plain(label, detail)),
  ]
  return book('Заявка', `${requestTitle(request)} — договор ${contractRef(contract)}.xlsx`, [18, 44, 44, 15, 8, 12, 18, 18], rows)
}

export const savePdc = async (contract, derived, partKeys) => download(await buildPdc(contract, derived, partKeys))
export const saveMaterials = async (items, name) => download(await buildMaterials(items, name))
export const saveEstimate = async (object, items, organization, selection) => download(await buildEstimate(object, items, organization, selection))
export const saveKs2Template = async (contract, derived, act) => download(await buildKs2Template(contract, derived, act))
export const saveKs2 = async (contract, derived, act, organization) => download(await buildKs2(contract, derived, act, organization))
export const saveKs3 = async (contract, derived, act, organization) => download(await buildKs3(contract, derived, act, organization))
export const saveRequest = async (contract, derived, request, organization) => download(await buildRequest(contract, derived, request, organization))
