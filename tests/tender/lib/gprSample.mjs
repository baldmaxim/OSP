// Вымышленные файлы графика для теста окон правки «ГПР»: HTML прототипа (baseline-data + original-pages), правка книги Excel, загрузка «как у пользователя».
// Настоящих данных нет: названия работ и номера придуманы; даты — по образцу стенда (02.04 «Демонтаж ограждения котлована» до 15.04.2027).
import { Buffer } from 'node:buffer'
import * as XLSX from 'xlsx'
import { pdfText } from './gprFiles.mjs'

// works: [id, no, код, наименование, начало, окончание, родитель, лист]
export const WORKS = [
  ['n-1', '1', '01', 'Подготовительные работы', '2027-01-04', '2027-03-31', null, 139],
  ['n-2', '2', '01.01', 'Устройство временных дорог', '2027-01-04', '2027-01-29', 'n-1', 139],
  ['n-3', '3', '02', 'Земляные работы и ограждение котлована', '2027-01-04', '2027-06-30', null, 140],
  ['n-4', '4', '02.01', 'Разработка котлована', '2027-01-04', '2027-03-10', 'n-3', 140],
  ['n-5', '5', '02.04', 'Демонтаж ограждения котлована', '2027-01-04', '2027-04-15', 'n-3', 140],
  ['n-6', '6', '02.05', 'Обратная засыпка пазух', '2027-04-16', '2027-06-30', 'n-3', 140],
  ['n-7', '7', '03.04', 'Устройство дренажа', '2027-07-10', '2027-06-30', null, 140], // окончание раньше начала
]

export function baseline({ project = 'ЖК Пример, корпус 1', contractNo = 'ДГП-ДЕМО-1', works = WORKS } = {}) {
  return {
    project,
    contractNo,
    revision: 'Первоначальное подписание от 01.09.2026',
    sourceLines: { 5: 'Договор подряда ДГП-ДЕМО-1', 9: '01 сентября 2026 г.', 11: '| 3.2.1. | Начало строительных работ | 04.01.2027 |' },
    works: works.map(([id, no, code, name, start, end, parent, page], i) => ({
      id, no, code, workType: 'Строительные', name, start, end, kind: 'period', page, line: 100 + i * 3, parentId: parent, mdSource: `| ${no} | ${code} | ${name} |`,
    })),
  }
}

const b64 = (text) => Buffer.from(text, 'latin1').toString('base64')

// HTML прототипа: график и два листа (original-pages: страница → PDF в base64).
export function protoHtml(b = baseline(), pages = { 139: b64(pdfText('sheet-139')), 140: b64(pdfText('sheet-140')) }) {
  return `<!DOCTYPE html><html><head><title>t</title></head><body>
<script type="application/json" id="baseline-data">
${JSON.stringify(b)}
</script>
<script type="application/json" id="original-pages">
${JSON.stringify(pages)}
</script></body></html>`
}

// Файл для setInputFiles.
export const htmlFile = (name, html) => ({ name, mimeType: 'text/html', buffer: Buffer.from(html) })
export const pdfFile = (name, tag) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(pdfText(tag)) })
export const xlsxFile = (name, bytes) => ({ name, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(bytes) })
export const mdFile = (name = 'график.md') => ({ name, mimeType: 'text/markdown', buffer: Buffer.from('# График\n') })

const EXCEL_EPOCH = 25569
const serial = (iso) => Date.parse(`${iso}T00:00:00Z`) / 86400000 + EXCEL_EPOCH

// Правка выгруженной книги Excel: edit(строка таблицы {name, start, end, code, id}) → новые значения; withoutPassport — убрать лист «Паспорт»
// (книга «собрана вручную»: ID строк не используются, сопоставление идёт по коду и наименованию); dropCodes — убрать строки с этими кодами.
export function editWorkbook(bytes, { edit = () => null, withoutPassport = false, dropCodes = [] } = {}) {
  const wb = XLSX.read(bytes, { type: 'array' })
  const ws = wb.Sheets['График']
  const range = XLSX.utils.decode_range(ws['!ref'])
  const col = {}
  for (let c = range.s.c; c <= range.e.c; c += 1) col[ws[XLSX.utils.encode_cell({ r: range.s.r, c })]?.v] = c
  const cell = (r, name) => XLSX.utils.encode_cell({ r, c: col[name] })
  const out = []
  for (let r = range.s.r + 1; r <= range.e.r; r += 1) {
    const code = String(ws[cell(r, 'Код')]?.v ?? '')
    if (dropCodes.includes(code)) continue
    const patch = edit({ code, name: ws[cell(r, 'Наименование')]?.v }) || {}
    if (patch.name) ws[cell(r, 'Наименование')].v = patch.name
    if (patch.end) ws[cell(r, 'Окончание')] = { ...ws[cell(r, 'Окончание')], t: 'n', v: serial(patch.end) }
    if (patch.start) ws[cell(r, 'Начало')] = { ...ws[cell(r, 'Начало')], t: 'n', v: serial(patch.start) }
    out.push(r)
  }
  if (dropCodes.length) {
    // Строки без удалённых: пересобираем лист из оставшихся ячеек.
    const rows = out.map((r) => Array.from({ length: range.e.c + 1 }, (_, c) => ws[XLSX.utils.encode_cell({ r, c })]))
    const head = Array.from({ length: range.e.c + 1 }, (_, c) => ws[XLSX.utils.encode_cell({ r: range.s.r, c })])
    const next = {}
    ;[head, ...rows].forEach((cells, i) => cells.forEach((v, c) => { if (v) next[XLSX.utils.encode_cell({ r: i, c })] = v }))
    next['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: range.e.c } })
    next['!cols'] = ws['!cols']
    wb.Sheets['График'] = next
  }
  if (withoutPassport) {
    delete wb.Sheets['Паспорт']
    wb.SheetNames = wb.SheetNames.filter((n) => n !== 'Паспорт')
  }
  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }))
}
