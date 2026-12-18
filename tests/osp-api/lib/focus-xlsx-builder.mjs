// Ручная сборка книг XLSX для тестов разбора «Контур.Фокус» (server/osp-api/src/lib/focus). Все данные вымышленные.
// ZIP пишется вручную (store/deflate), XML — из шаблонов: тесты задают типы ячеек, стили, лексемы <v>, формулы,
// форматированный текст, а также «обманывают» ZIP (заниженный размер, чужие флаги, повтор имён).
import zlib from 'node:zlib'

// ── ZIP ─────────────────────────────────────────────────────────────────────────────────────────────────
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n & 0xffff); return b }
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b }

// entries: { name, data (Buffer|string), method (8 по умолчанию, 0 — store), flags, crc, size, compressedSize, raw (готовые
// сжатые байты), centralExtra, localExtra, localName } — размеры и CRC можно подменить, чтобы собрать «лживый» архив.
export function buildZip(entries, { comment = '', diskNumber = 0, totalEntries, cdOffsetOverride, cdSizeOverride, zip64Locator = false } = {}) {
  const parts = []
  const central = []
  let offset = 0
  for (const e of entries) {
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data ?? '', 'utf8')
    const method = e.method ?? 8
    const raw = e.raw ?? (method === 8 ? zlib.deflateRawSync(data) : data)
    const crc = e.crc ?? zlib.crc32(data)
    const size = e.size ?? data.length
    const compressedSize = e.compressedSize ?? raw.length
    const flags = e.flags ?? 0
    const name = Buffer.from(e.name, 'utf8')
    const localName = e.localName ? Buffer.from(e.localName, 'utf8') : name
    const localExtra = e.localExtra ?? Buffer.alloc(0)
    const centralExtra = e.centralExtra ?? Buffer.alloc(0)
    const local = Buffer.concat([
      u32(0x04034b50), u16(20), u16(flags), u16(method), u16(0), u16(0x21), u32(crc), u32(compressedSize), u32(size),
      u16(localName.length), u16(localExtra.length), localName, localExtra,
    ])
    central.push(Buffer.concat([
      u32(0x02014b50), u16(20), u16(20), u16(flags), u16(method), u16(0), u16(0x21), u32(crc), u32(compressedSize), u32(size),
      u16(name.length), u16(centralExtra.length), u16(0), u16(0), u16(0), u32(0), u32(e.localOffset ?? offset), name, centralExtra,
    ]))
    parts.push(local, raw)
    offset += local.length + raw.length
  }
  const cd = Buffer.concat(central)
  const cm = Buffer.from(comment, 'utf8')
  const count = totalEntries ?? entries.length
  const tail = []
  if (zip64Locator) tail.push(Buffer.concat([u32(0x07064b50), u32(0), Buffer.alloc(8), u32(1)]))
  tail.push(Buffer.concat([
    u32(0x06054b50), u16(diskNumber), u16(0), u16(count), u16(count), u32(cdSizeOverride ?? cd.length), u32(cdOffsetOverride ?? offset), u16(cm.length), cm,
  ]))
  return Buffer.concat([...parts, cd, ...tail])
}

// ── XML ─────────────────────────────────────────────────────────────────────────────────────────────────
export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const tEl = (text) => `<t${/^\s|\s$|\n/.test(text) ? ' xml:space="preserve"' : ''}>${esc(text)}</t>`
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'

export const MAIN_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'
export const XLSM_TYPE = 'application/vnd.ms-excel.sheet.macroEnabled.main+xml'

export function colLetters(index) {
  let n = index
  let s = ''
  while (n > 0) { s = String.fromCharCode(65 + ((n - 1) % 26)) + s; n = Math.floor((n - 1) / 26) }
  return s
}
export function colIndex(letters) {
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n
}

// Ячейки.
export const text = (v) => ({ t: 's', v }) // общая строка
export const str = (v) => ({ t: 'str', v }) // t="str" без формулы (так пишет SheetJS)
export const inline = (v) => ({ t: 'inlineStr', v })
export const rich = (...runs) => ({ t: 's', runs }) // общая строка из нескольких фрагментов
export const richInline = (...runs) => ({ t: 'inlineStr', runs })
export const num = (v, s) => ({ t: 'n', v: String(v), s })
export const formula = (f, cached = '0', t = 'n') => ({ t, f, v: String(cached) })
export const errCell = (code = '#DIV/0!') => ({ t: 'e', v: code })
export const bool = (v) => ({ t: 'b', v: v ? '1' : '0' })
export const isoDate = (v) => ({ t: 'd', v })
export const empty = () => ({ t: 'n' })

// Индексы стилей из styles.xml этой сборки.
export const STYLE = { general: 0, zeros10: 1, date: 2, zeros9: 3, zeros13: 4, zeros12: 5, money: 6, zeros15: 7 }

function stylesXml() {
  const fmts = [[164, '0000000000'], [165, '000000000'], [166, '0000000000000'], [167, '000000000000;-000000000000'], [168, '#,##0.00'], [169, '000000000000000']]
  return `${DECL}<styleSheet xmlns="${NS}"><numFmts count="${fmts.length}">${fmts.map(([id, code]) => `<numFmt numFmtId="${id}" formatCode="${esc(code)}"/>`).join('')}</numFmts>`
    + '<cellStyleXfs count="1"><xf numFmtId="0"/></cellStyleXfs>'
    + '<cellXfs count="8"><xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"/><xf numFmtId="14" applyNumberFormat="1"/>'
    + '<xf numFmtId="165" applyNumberFormat="1"/><xf numFmtId="166" applyNumberFormat="1"/><xf numFmtId="167" applyNumberFormat="1"/>'
    + '<xf numFmtId="168" applyNumberFormat="1"/><xf numFmtId="169" applyNumberFormat="1"/></cellXfs></styleSheet>'
}

const runXml = (run) => (typeof run === 'string' ? `<r>${tEl(run)}</r>` : `<r><rPr><b/></rPr>${tEl(run.text)}</r>`)

// rows: массив строк; строка — массив ячеек (с A) или объект { B: ячейка, … }. Номер строки — по порядку с 1;
// { row: N, cells } задаёт номер явно.
export function buildSheetXml(rows, sst, { omitRefs = false } = {}) {
  let rowNo = 0
  const out = []
  for (const r of rows) {
    const spec = Array.isArray(r) || !('cells' in r) ? { cells: r } : r
    rowNo = spec.row ?? rowNo + 1
    const entries = Array.isArray(spec.cells)
      ? spec.cells.map((c, i) => [i + 1, c]).filter(([, c]) => c != null)
      : Object.entries(spec.cells).map(([k, c]) => [colIndex(k), c]).sort((a, b) => a[0] - b[0])
    const cellsXml = entries.map(([ci, c]) => {
      const ref = colLetters(ci) + rowNo
      const attrs = `${omitRefs ? '' : ` r="${ref}"`}${c.s !== undefined ? ` s="${c.s}"` : ''}${c.t && c.t !== 'n' ? ` t="${c.t}"` : ''}`
      if (c.t === 's' && sst) return `<c${attrs}><v>${sst.add(c)}</v></c>`
      if (c.t === 's' || c.t === 'inlineStr') {
        const body = c.runs ? c.runs.map(runXml).join('') : tEl(c.v)
        return `<c${attrs.replace(' t="s"', ' t="inlineStr"')}><is>${body}</is></c>`
      }
      const f = c.f !== undefined ? `<f>${esc(c.f)}</f>` : ''
      const v = c.v !== undefined ? `<v>${esc(c.v)}</v>` : ''
      return `<c${attrs}>${f}${v}</c>`
    }).join('')
    out.push(`<row r="${rowNo}">${cellsXml}</row>`)
  }
  return `${DECL}<worksheet xmlns="${NS}" xmlns:r="${REL_NS}"><sheetData>${out.join('')}</sheetData></worksheet>`
}

function makeSst() {
  const items = []
  return {
    add(c) { items.push(c); return items.length - 1 },
    xml() {
      const si = items.map((c) => `<si>${c.runs ? c.runs.map(runXml).join('') : tEl(c.v)}</si>`).join('')
      return `${DECL}<sst xmlns="${NS}" count="${items.length}" uniqueCount="${items.length}">${si}</sst>`
    },
    size: () => items.length,
  }
}

// sheets: [{ name, rows, state }]; options: date1904, sharedStrings (true), styles (true), mainType, omitRefs,
// extraParts [{ name, data, method }], contentTypesExtra (строки <Override …/>), zipOptions, overrides { имя части: поля записи ZIP },
// drop [имена частей, которых не должно быть].
export function buildXlsx({
  sheets = [{ name: 'Список организаций', rows: [] }], date1904 = false, sharedStrings = true, styles = true,
  mainType = MAIN_TYPE, omitRefs = false, extraParts = [], contentTypesExtra = '', zipOptions = {}, method = 8, overrides = {}, drop = [],
} = {}) {
  const sst = sharedStrings ? makeSst() : null
  const sheetXml = sheets.map((s) => buildSheetXml(s.rows, sst, { omitRefs }))
  const workbook = `${DECL}<workbook xmlns="${NS}" xmlns:r="${REL_NS}"><workbookPr${date1904 ? ' date1904="1"' : ''}/><sheets>`
    + sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}"${s.state ? ` state="${s.state}"` : ''} r:id="rId${i + 1}"/>`).join('')
    + '</sheets></workbook>'
  const relBase = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const wbRels = sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="${relBase}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
  let n = sheets.length
  if (sst) wbRels.push(`<Relationship Id="rId${++n}" Type="${relBase}/sharedStrings" Target="sharedStrings.xml"/>`)
  if (styles) wbRels.push(`<Relationship Id="rId${++n}" Type="${relBase}/styles" Target="styles.xml"/>`)
  const ct = `${DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + `<Override PartName="/xl/workbook.xml" ContentType="${mainType}"/>`
    + sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
    + (sst ? '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' : '')
    + (styles ? '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' : '')
    + `${contentTypesExtra}</Types>`
  const entries = [
    { name: '[Content_Types].xml', data: ct },
    { name: '_rels/.rels', data: `${DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${relBase}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/_rels/workbook.xml.rels', data: `${DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${wbRels.join('')}</Relationships>` },
    ...(styles ? [{ name: 'xl/styles.xml', data: stylesXml() }] : []),
    ...sheetXml.map((data, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data })),
    ...(sst ? [{ name: 'xl/sharedStrings.xml', data: sst.xml() }] : []),
    ...extraParts,
  ].filter((e) => !drop.includes(e.name)).map((e) => ({ method, ...e, ...(overrides[e.name] ?? {}) }))
  return buildZip(entries, zipOptions)
}

// ── Образец выгрузки ───────────────────────────────────────────────────────────────────────────────────
// Заголовки — по буквам образца (бриф B). Остальные столбцы A..BE заполняет «пустышка» с чужим заголовком.
export const HEADERS = {
  A: 'Краткое наименование организации', B: 'ИНН', C: 'КПП', D: 'ОГРН', E: 'Полное наименование организации', F: 'Статус',
  G: 'Дата образования', H: 'Дата ликвидации', I: 'Основной вид деятельности', J: 'Код ОКВЭД', K: 'Категория МСП',
  L: 'Среднесписочная численность, человек', T: 'Уставный капитал', Y: 'Отчетный год по финансам', Z: 'Баланс, тыс. руб',
  AA: 'Выручка, тыс. руб', AB: 'Чистая прибыль (убыток), тыс. руб', AC: 'Исп. производства, руб', AD: 'Исп. производства, кол-во',
  AE: 'Ответчик, за 12 мес, тыс. руб', AF: 'Ответчик, за 12 мес, кол-во', AG: 'Истец, за 12 мес, тыс. руб', AH: 'Истец, за 12 мес, кол-во',
  BD: 'Автоматическая проверка', BE: 'Другая информация',
}

export function headerRow(overrides = {}, { filler = true } = {}) {
  const map = { ...HEADERS, ...overrides }
  const row = {}
  if (filler) for (let i = 1; i <= colIndex('BE'); i++) row[colLetters(i)] = text(`Прочее ${colLetters(i)}`)
  for (const [k, v] of Object.entries(map)) {
    if (v === null) delete row[k]
    else row[k] = typeof v === 'string' ? text(v) : v
  }
  return row
}

// Книга выгрузки: строка 1 — заголовки, дальше — переданные строки (объекты по буквам).
export function focusBook(dataRows, { headers, buildOptions = {}, sheetName = 'Список организаций', filler = true } = {}) {
  return buildXlsx({ sheets: [{ name: sheetName, rows: [headerRow(headers, { filler }), ...dataRows] }], ...buildOptions })
}

// ── Вымышленные реквизиты с верными контрольными цифрами ─────────────────────────────────────────────────
const innDigit = (d, w) => w.reduce((s, k, i) => s + k * d[i], 0) % 11 % 10
export function fakeInn10(body9) {
  const d = [...String(body9).padStart(9, '0')].map(Number)
  return d.join('') + innDigit(d, [2, 4, 10, 3, 5, 9, 4, 6, 8])
}
export function fakeInn12(body10) {
  const d = [...String(body10).padStart(10, '0')].map(Number)
  d.push(innDigit(d, [7, 2, 4, 10, 3, 5, 9, 4, 6, 8]))
  d.push(innDigit(d, [3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8]))
  return d.join('')
}
export function fakeOgrn13(body12) {
  const b = String(body12).padStart(12, '0')
  return b + String(Number(BigInt(b) % 11n % 10n))
}
export function fakeOgrnip15(body14) {
  const b = String(body14).padStart(14, '0')
  return b + String(Number(BigInt(b) % 13n % 10n))
}

export const INN_A = fakeInn10('990000011') // 99-й регион: вымышленный
export const INN_B = fakeInn10('990000022')
export const INN_LEADING_ZERO = fakeInn10('020000033') // 10 цифр с нулём в начале
export const INN_IP = fakeInn12('9900000044')
export const OGRN_A = fakeOgrn13('199000000001')
export const OGRNIP_A = fakeOgrnip15('31990000000002')
export const KPP_A = '770101001'
