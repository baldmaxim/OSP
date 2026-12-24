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
export function buildSheetXml(rows, sst, { omitRefs = false, links = [] } = {}) {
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
  const hyperlinks = links.length ? `<hyperlinks>${links.map((l, i) => `<hyperlink ref="${l.ref}" r:id="rIdLink${i + 1}"/>`).join('')}</hyperlinks>` : ''
  return `${DECL}<worksheet xmlns="${NS}" xmlns:r="${REL_NS}"><sheetData>${out.join('')}</sheetData>${hyperlinks}</worksheet>`
}

// Связи гиперссылок листа: links — [{ ref, target, external = true }] (как в выгрузке — внешняя связь).
const sheetRelsXml = (links) => `${DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
  + links.map((l, i) => `<Relationship Id="rIdLink${i + 1}" Type="${REL_NS}/hyperlink" Target="${esc(l.target)}"${l.external === false ? '' : ' TargetMode="External"'}/>`).join('')
  + '</Relationships>'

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

// sheets: [{ name, rows, state, links }]; options: date1904, sharedStrings (true), styles (true), mainType, omitRefs,
// extraParts [{ name, data, method }], contentTypesExtra (строки <Override …/>), zipOptions, overrides { имя части: поля записи ZIP },
// drop [имена частей, которых не должно быть].
export function buildXlsx({
  sheets = [{ name: 'Список организаций', rows: [] }], date1904 = false, sharedStrings = true, styles = true,
  mainType = MAIN_TYPE, omitRefs = false, extraParts = [], contentTypesExtra = '', zipOptions = {}, method = 8, overrides = {}, drop = [],
} = {}) {
  const sst = sharedStrings ? makeSst() : null
  const sheetXml = sheets.map((s) => buildSheetXml(s.rows, sst, { omitRefs, links: s.links }))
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
    ...sheets.flatMap((s, i) => (s.links?.length ? [{ name: `xl/worksheets/_rels/sheet${i + 1}.xml.rels`, data: sheetRelsXml(s.links) }] : [])),
    ...(sst ? [{ name: 'xl/sharedStrings.xml', data: sst.xml() }] : []),
    ...extraParts,
  ].filter((e) => !drop.includes(e.name)).map((e) => ({ method, ...e, ...(overrides[e.name] ?? {}) }))
  return buildZip(entries, zipOptions)
}

// ── Образец выгрузки ───────────────────────────────────────────────────────────────────────────────────
// Заголовки — по буквам образца: все 59 столбцов A..BG. Переставить или убрать столбец — overrides (null — убрать).
export const HEADERS = {
  A: 'Краткое наименование организации', B: 'ИНН', C: 'КПП', D: 'ОГРН', E: 'Полное наименование организации', F: 'Статус',
  G: 'Дата образования', H: 'Дата ликвидации', I: 'Основной вид деятельности', J: 'Код ОКВЭД', K: 'Категория МСП',
  L: 'Среднесписочная численность, человек', M: 'Руководители', N: 'Бывшие руководители', O: 'Акционеры', P: 'Учредители и участники',
  Q: 'Бывшие акционеры и бывшие учредители', R: 'Доля акций в организациях', S: 'Учрежденные юрлица', T: 'Уставный капитал', U: 'Сайты',
  V: 'Номера телефонов', W: 'Адрес', X: 'Бывшие адреса', Y: 'Отчетный год по финансам', Z: 'Баланс, тыс. руб',
  AA: 'Выручка, тыс. руб', AB: 'Чистая прибыль (убыток), тыс. руб', AC: 'Исп. производства, руб', AD: 'Исп. производства, кол-во',
  AE: 'Ответчик, за 12 мес, тыс. руб', AF: 'Ответчик, за 12 мес, кол-во', AG: 'Истец, за 12 мес, тыс. руб', AH: 'Истец, за 12 мес, кол-во',
  AI: 'Участник госконтрактов, за 12 мес, тыс. руб', AJ: 'Участник госконтрактов, за 12 мес, кол-во',
  AK: 'Участник госзакупок, за 12 мес, тыс. руб', AL: 'Участник госзакупкок, за 12 мес, кол-во',
  AM: 'Заказчик госконтрактов, за 12 мес, тыс. руб', AN: 'Заказчик госконтрактов, за 12 мес, кол-во',
  AO: 'Заказчик госзакупок, за 12 мес, тыс. руб', AP: 'Заказчик госзакупкок, за 12 мес, кол-во',
  AQ: 'ОКПО', AR: 'Рег. номер СФР', AS: 'Рег. номер ПФР', AT: 'Рег. номер ФСС', AU: 'Рег. номер ФОМС', AV: 'ОКАТО', AW: 'ОКТМО',
  AX: 'ОКОПФ', AY: 'ОКОГУ', AZ: 'ОКФС', BA: 'Налоговый орган', BB: 'Предшественники', BC: 'Преемники',
  BD: 'Автоматическая проверка', BE: 'Другая информация', BF: 'Заметки', BG: 'Входит в списки',
}

export function headerRow(overrides = {}, { filler = true } = {}) {
  const map = { ...HEADERS, ...overrides }
  const row = {}
  if (filler) for (let i = 1; i <= colIndex('BG'); i++) row[colLetters(i)] = text(`Прочее ${colLetters(i)}`)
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

// ── Детальная выгрузка одной компании («Сводка и история» и листы) ──────────────────────────────────────────
// Все данные вымышленные. Книга собирается из полей «Сводки» (подпись → строки значений) и по умолчанию содержит все листы образца;
// лист отключается значением null, подменяется массивом строк (массивы ячеек, как в buildSheetXml).
export const COMPANY_INN = fakeInn10('990000101')
export const COMPANY_OGRN = fakeOgrn13('199000000101')
export const COMPANY_KPP = '997701001'
export const COMPANY_HEAD_INN = fakeInn12('9900001001')
export const COMPANY_FOUNDER_INN = fakeInn12('9900001002')
export const COMPANY_FOUNDER_ORG_INN = fakeInn10('990000102')
export const COMPANY_FOUNDER_ORG_OGRN = fakeOgrn13('199000000102')

// Серийная дата Excel (система 1900) для «ГГГГ-ММ-ДД».
export const serial = (iso) => {
  const [y, m, d] = iso.split('-').map(Number)
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000)
}

// Строка-значение: строка текста или { text, since, first } — since (ГГГГ-ММ-ДД) в столбец C, first — в D; cell — готовая ячейка вместо текста.
const valueCell = (v) => (typeof v === 'string' ? text(v) : v.cell ?? text(v.text))
const sinceCell = (v) => (typeof v === 'object' && v.since ? num(serial(v.since)) : null)
const firstCell = (v) => (typeof v === 'object' && v.first ? num(serial(v.first)) : null)

// Поле «Сводки»: подпись в A у первой строки, дальше — строки-продолжения с пустым A.
export function summaryField(label, lines) {
  return lines.map((v, i) => [i === 0 ? text(label) : null, valueCell(v), sinceCell(v), firstCell(v)])
}

// Поля «Сводки» образца (подпись → строки). set — подмена (null — убрать поле), extra — [[подпись, строки], …] в конец.
export function companyFields({ set = {}, extra = [] } = {}) {
  const base = [
    ['Входит в списки', ['Мои контрагенты']],
    ['Полное наименование', [{ text: 'Общество с ограниченной ответственностью «Ромашка»', since: '2019-06-15' }]],
    ['Краткое наименование', [{ text: 'ООО «Ромашка»', since: '2019-06-15' }]],
    ['Иностранное наименование', [{ text: 'Romashka Ltd', since: '2019-06-15' }]],
    ['Статус', ['Действующее предприятие']],
    ['Реестр МСП', ['Малое предприятие']],
    ['Среднесписочная числ.', ['за 2025: 12', 'за 2024: 10', 'за 2023: 3']],
    ['Средняя заработная плата', ['за 2025: 95 000 руб.', 'за 2024: 90 500,50 руб.']],
    ['ИНН', [COMPANY_INN]],
    ['КПП', [{ text: COMPANY_KPP, since: '2019-06-15' }]],
    ['ОГРН', [COMPANY_OGRN]],
    ['Дата регистрации', ['15 июня 2019']],
    ['Юр. адрес', [{ text: '101000, г Москва, ул Вымышленная, д 1, офис 2', since: '2019-06-15' }]],
    ['Код регоргана', ['7700']],
    ['Код налог. органа', ['7701']],
    ['Дата пост. на учет', ['17 июня 2019']],
    ['Сайты', ['romashka.example']],
    ['Телефоны', ['+7 000 000-00-01', '+7 000 000-00-02']],
    ['Электронные почты', ['info@romashka.example', 'buh@romashka.example']],
    ['Генеральный директор', [{ text: `Иванов Иван Иванович, ИНН ${COMPANY_HEAD_INN}`, since: '2024-05-17' }]],
    ['Основной вид деятельности', ['41.20 Строительство жилых и нежилых зданий']],
    ['Дополнительный вид деятельности (заявительный)', ['43.11 Разборка и снос зданий', '43.12.3 Работы по подготовке строительной площадки']],
    ['Уставный капитал', [{ text: '10 000 руб.', since: '2019-06-15' }]],
    ['Учредители и участники', [
      { text: `Петров Пётр Петрович, ИНН ${COMPANY_FOUNDER_INN}, 60%, 6 000 руб.`, since: '2025-07-11', first: '2019-06-15' },
      { text: `ООО «Лютик, Ландыш», ИНН ${COMPANY_FOUNDER_ORG_INN}, ОГРН ${COMPANY_FOUNDER_ORG_OGRN}, 40%, 4 000,50 руб.`, since: '2025-07-11' },
    ]],
    ['Конечные владельцы', [`Петров Пётр Петрович, ИНН: ${COMPANY_FOUNDER_INN}, ~60%`, `Сидорова Анна Петровна, ИНН: ${fakeInn12('9900001003')}, ~40%`]],
    ['ОКПО', ['00000001']],
    ['Рег. номер СФР', ['9900000001']],
    ['ОКАТО', ['45000000000']],
    ['ОКТМО', ['45000000001']],
    ['ОКОПФ', ['12300']],
    ['ОКОГУ', ['4210014']],
    ['ОКФС', ['16']],
    ['Банковские счета', ['АО «Вымышленный банк»', 'Упоминание в опубликованных данных ФНС 9 декабря 2025', 'ПАО «Условный банк»', 'Упоминание в опубликованных данных ФНС 9 декабря 2024']],
    ['Статистика', ['Баланс за 2025: 251 млн р.', 'Выручка за 2025: 330 млн р.', '', 'Лицензии (1)']],
    ['Маркеры', ['Активность в течение года', 'Задолженность по налогам и сборам']],
  ]
  const fields = []
  for (const [label, lines] of base) {
    if (Object.hasOwn(set, label)) { if (set[label] !== null) fields.push([label, set[label]]) } else fields.push([label, lines])
  }
  for (const [label, lines] of Object.entries(set)) if (!base.some(([l]) => l === label) && lines !== null) fields.push([label, lines])
  return [...fields, ...extra]
}

// Строки листа «Сводка и история»: заголовок, затем поля через пустую строку (как в выгрузке).
export function companySummaryRows(fields = companyFields()) {
  const rows = [[text('Наименование поля'), text('Значение'), text('Дата внесения сведений'), text('Дата первой записи')]]
  for (const [label, lines] of fields) {
    rows.push([])
    // Пустая строка значения внутри поля — пустая строка листа (как в образце).
    for (const [i, v] of lines.entries()) rows.push(v === '' ? [] : summaryField(label, [v])[0].map((c, k) => (k === 0 && i > 0 ? null : c)))
  }
  return rows
}

// Лист «Финансы»: формы 1–4 и 6, годы 2024–2025; значения «Начало»/«Конец» в тыс. руб. forms — [{ n, title, rows: [[название, код, { 2024: [нач, кон], 2025: [нач, кон] }]] }].
export function financeSheetRows({ years = [2024, 2025], fns = { year: 2025, income: 215330, expenses: 201870 }, forms } = {}) {
  const defaultForms = [
    { n: 1, title: 'Бухгалтерский баланс', rows: [
      ['Баланс', '1600', { 2024: [100, 120], 2025: [120, 251] }],
      ['Основные средства', '1150', { 2024: [10, 12], 2025: [12, 15] }],
      ['Запасы', '1210', { 2025: [null, 30] }],
    ] },
    { n: 2, title: 'Отчет о финансовых результатах', rows: [
      ['Выручка', '2110', { 2024: [200, 210], 2025: [210, 330] }],
      ['Чистая прибыль (убыток)', '2400', { 2024: [5, 6], 2025: [6, 7.7] }],
    ] },
    { n: 3, title: 'Отчет об изменении капитала', rows: [['Величина капитала', '3300', { 2024: [null, 77], 2025: [null, 88] }]] },
    { n: 4, title: 'Отчет о движении денежных средств', rows: [['Сальдо денежных потоков', '4400', { 2024: [null, 5], 2025: [null, 6] }]] },
    { n: 6, title: 'Отчет о целевом использовании полученных средств', rows: [['Остаток средств на начало периода', '6100', { 2025: [null, 1] }]] },
  ]
  const rows = []
  if (fns) {
    rows.push([text(`Доходы по данным ФНС за ${fns.year} год`), num(fns.income)])
    rows.push([text(`Расходы по данным ФНС за ${fns.year} год`), num(fns.expenses)])
  }
  for (const form of forms ?? defaultForms) {
    rows.push([], [])
    const head = [text(`Форма №${form.n}`), null]
    const sub = [text(form.title), text('Код')]
    for (const y of years) { head.push(num(y), null); sub.push(text('Начало'), text('Конец')) }
    rows.push(head, sub, [])
    for (const [name, code, byYear] of form.rows) {
      const r = [text(name), text(code)]
      for (const y of years) {
        const [begin, end] = byYear[y] ?? [null, null]
        r.push(begin == null ? null : num(begin), end == null ? null : num(end))
      }
      rows.push(r)
    }
  }
  rows.push([], [text('*Все суммы указаны в тысячах рублей.')])
  return rows
}

// Дела арбитража: [{ date: 'ГГГГ-ММ-ДД' | serial, number, category, amount, status }] → строки листа «Арбитраж – истец/ответчик».
export function arbitrationSheetRows(cases) {
  const header = ['Дата', 'Номер', 'Категория', 'Начальная сумма иска', 'Статус', 'Истцы\nНаименование (ИНН, ОГРН)', 'Ответчики\nНаименование (ИНН, ОГРН)',
    'Третьи лица\nНаименование (ИНН, ОГРН)', 'Заинт. лица\nНаименование (ИНН, ОГРН)', 'Инстанции\nДата инстанция, дата документ', 'Аннотация'].map(text)
  const body = cases.map((c) => [
    c.date == null ? null : num(typeof c.date === 'number' ? c.date : serial(c.date)),
    text(c.number ?? 'А99-1/2026'),
    text(c.category ?? 'О неисполнении обязательств'),
    c.amount == null ? null : (typeof c.amount === 'object' ? c.amount : num(c.amount)),
    text(c.status ?? 'Рассматривается'),
    text('ООО «Истец-Вымышленный» (9900000000, 1990000000000)'),
    text('ООО «Ответчик-Вымышленный» (9900000001, 1990000000001)'),
    null, null,
    text('01.01.2026 Первая инстанция\n\n02.01.2026 Иск принят'),
    text('Служебная аннотация'),
  ])
  return [header, ...body]
}

// Простая таблица «подпись + значения по столбцам»: head — заголовки, rows — [подпись, ...значения] (число — num, строка — text, null — пусто).
export function tableSheetRows(head, rows, footnotes = []) {
  const cell = (v) => (v == null ? null : typeof v === 'number' ? num(v) : typeof v === 'string' ? text(v) : v)
  return [head.map(cell), ...rows.map((r) => r.map(cell)), [], ...footnotes.map((f) => [text(f)])]
}

export const COMPANY_SHEET_NAMES = {
  summary: 'Сводка и история',
  plaintiff: 'Арбитраж – истец',
  defendant: 'Арбитраж – ответчик',
  leasing: 'Лизингополучатель',
  finance: 'Финансы',
  taxesPaid: 'Налоги и сборы (уплаченные)',
  taxDebts: 'Налоги и сборы (задолженности)',
  taxBurden: 'Налоговая нагрузка',
  licenses: 'Лицензии',
  ekg: 'ЭКГ-рейтинг',
  sro: 'СРО Нострой',
}

// Листы образца по умолчанию (все данные вымышленные). Ключ — как в COMPANY_SHEET_NAMES; значение — массив строк листа.
export function defaultCompanySheets() {
  return {
    plaintiff: arbitrationSheetRows([
      { date: '2026-06-10', number: 'А99-100/2026', amount: 1000000, status: 'Решение вступило в силу' },
      { date: '2025-01-15', number: 'А99-50/2025', amount: 500 },
    ]),
    defendant: arbitrationSheetRows([
      { date: '2026-11-30', number: 'А99-300/2026', amount: 2500000.5 },
      { date: '2026-01-05', number: 'А99-10/2026', amount: 300000 },
      { date: '2024-03-01', number: 'А99-5/2024', amount: 70000 },
    ]),
    leasing: [
      ['Номер договора', 'Лизингодатель', 'Лизингополучатель', 'Дата начала действия договора лизинга', 'Планируемая дата окончания действия договора лизинга',
        'Предмет лизинга', 'Статуc', 'Дата завершения', 'Причина завершения', 'Признак сублизинга'].map(text),
      [text('ЛД-1/2024'), text('ООО «Вымышленный лизинг» (ИНН 9900000010)'), text('ООО «Ромашка» (ИНН 9900000011)'), num(serial('2024-02-01')), num(serial('2027-02-01')),
        text('Грузовой автомобиль'), text('Действует'), null, null, null],
    ],
    finance: financeSheetRows(),
    taxesPaid: tableSheetRows(
      ['Уплаченные налоги и сборы', 2022, 2023, 2024, 2025],
      [['Налог на добавленную стоимость (НДС)', 1210450, 3120, 980250, 8420100.5], ['Суммы пеней', null, 4510.25, 2150.4, 310200.75], ['Итого', 1210450, 7630.25, 982400.4, 8730301.25]],
      ['*Все суммы указаны в рублях.'],
    ),
    taxDebts: tableSheetRows(
      ['Задолженность по налогам и сборам', 'мар. 2022', 'сен. 2025', 'май 2026', 'окт. 2026'],
      [['Налог на добавленную стоимость (НДС)', 1200.5, 1520300, 1740210.25, 2100500.1], ['Транспортный налог', null, 3510, null, null], ['Итого', 1200.5, 1523810, 1740210.25, 2100500.1]],
      ['*Все суммы указаны в рублях.', '**С апреля 2026 года — сумма задолженности на 1 число указанного месяца.'],
    ),
    taxBurden: tableSheetRows(
      ['Налоговая нагрузка', 2022, 2024, 2025],
      [['НДС', '12,40 %', '2,05 %', '5,10 %'], ['НДС - средняя по отрасли', '2,30 %', '3,95 %', '-']],
    ),
    licenses: [
      ['Источник (по данным на)', '№', 'Дата регистрации', 'Дата начала действия', 'Дата окончания действия', 'Статус', 'Лицензирующий орган', 'Вид деятельности', 'Территория', 'Адреса', 'Другие данные'].map(text),
      [text('По данным ЕГРЮЛ'), text('Л999-00000-77/00000001'), num(serial('2021-06-01') + 0.5), num(serial('2021-06-02')), null, null,
        text('Вымышленное управление'), text('Деятельность по монтажу и обслуживанию'), null, null, text('Другое:\nпрочее')],
    ],
    ekg: [
      ['Оценка', 'Статус', 'Итоговый балл', 'Экология', 'Кадры', 'Государство', 'Подробнее'].map(text),
      [text('BB - Хороший'), text('Присвоен'), text('61'), text('20'), text('7'), text('34'), text('Ссылка на первоисточник')],
    ],
    sro: [
      ['Рег. номер', 'Наименование СРО', 'Статус членства', 'Статус СРО', 'Дата регистрации', 'Прекращено', 'Основание', 'Право в отношении объектов кап. строительства', 'Ответственность', 'Обязательства',
        'Право в отношении особо опасных, тех. сложных и уник. объектов', 'Право в отношении объектов использования атомной энергии',
        'Размер взноса в комп. фонд возмещения вреда:', 'Размер взноса в комп. фонд обеспечения договорных обязательств:'].map(text),
      [text('9999'), text('Вымышленная ассоциация строителей'), text('Член, активно'), text('Действует'), text('01.02.2022'), null, null, text('Есть'), text('Первый уровень ответственности'), null],
    ],
  }
}

// Книга детальной выгрузки: «Сводка и история» из fields (companyFields) и листы образца; sheets — { ключ: строки | null } подменяет или убирает листы.
// Порядок листов — order (по умолчанию как в выгрузке); sheetNames — подмена названий (ключ → название); sheetLinks — гиперссылки листов
// (ключ → [{ ref, target, external }]); extraSheets — [{ name, rows }] в конец;
// buildOptions — в buildXlsx.
export const COMPANY_SHEET_ORDER = ['summary', 'plaintiff', 'defendant', 'leasing', 'finance', 'taxesPaid', 'taxDebts', 'taxBurden', 'licenses', 'ekg', 'sro']
export function focusCompanyBook({ fields = companyFields(), summaryRows, sheets = {}, sheetNames = {}, sheetLinks = {}, order = COMPANY_SHEET_ORDER, extraSheets = [], buildOptions = {} } = {}) {
  const all = { summary: summaryRows ?? companySummaryRows(fields), ...defaultCompanySheets(), ...sheets }
  const list = order.filter((k) => all[k] != null).map((k) => ({ name: sheetNames[k] ?? COMPANY_SHEET_NAMES[k], rows: all[k], links: sheetLinks[k] }))
  return buildXlsx({ sheets: [...list, ...extraSheets], ...buildOptions })
}

// ── «Полные» книги: в каждой ячейке каждого столбца — различимая метка ──────────────────────────────────────
// Для теста полноты разбора и сквозного теста (focusReport, вкладка). markers — что обязано найтись в результате:
// { where: 'лист или столбец', value } — текстовая метка «МЕТКА-…» ищется подстрокой, всё остальное (даты, числа, коды) — точным
// совпадением строки значения. missingMarkers(markers, результат) → список не найденных (пустой — потерь нет).
export function leafStrings(value, out = []) {
  if (Array.isArray(value)) for (const v of value) leafStrings(v, out)
  else if (value && typeof value === 'object') for (const v of Object.values(value)) leafStrings(v, out)
  else if (value !== null && value !== undefined) out.push(String(value))
  return out
}

export function missingMarkers(markers, result) {
  const leaves = leafStrings(result)
  const exact = new Set(leaves)
  const all = leaves.join('\u0001')
  return markers.filter(({ value }) => (String(value).includes('МЕТКА') || String(value).includes('metka') ? !all.includes(String(value)) : !exact.has(String(value))))
}

// firstDay и firstNumber разводят значения двух книг: дата или число одной не должны «находиться» в ответе за счёт другой.
function marking({ firstDay = 0, firstNumber = 7_100_000 } = {}) {
  const markers = []
  let day = firstDay
  let number = firstNumber
  const mark = (where, value) => { markers.push({ where, value }); return value }
  // Неповторяющиеся даты: ISO и «ДД.ММ.ГГГГ».
  const date = (where) => mark(where, new Date(Date.UTC(2001, 0, 1) + (day++) * 86_400_000).toISOString().slice(0, 10))
  const dmy = (iso) => iso.split('-').reverse().join('.')
  const next = () => ++number
  return { markers, mark, date, dmy, next }
}

// Реестр «Мои контрагенты»: одна компания, все 59 столбцов. ИНН, КПП и ОГРН по умолчанию те же, что у fullCompanyBook: обе книги можно
// загрузить в одну карточку. omit — столбцы, которых в файле нет (и их меток); compact — связи без пустых строк между участниками и с
// перечнем названий без реквизитов.
//   override — другое значение ячейки столбца: строка — текст, число — числовая ячейка, объект — ячейка как есть (меток такого столбца нет).
export function fullRegistryBook({ innBody = '990000101', kpp = COMPANY_KPP, ogrn = COMPANY_OGRN, omit = [], compact = false, override = {} } = {}) {
  const { markers, mark, date, dmy, next } = marking()
  const inn = fakeInn10(innBody)
  const row = {}
  const lines = (col, n) => text(Array.from({ length: n }, (_, i) => mark(col, `МЕТКА-${col}-${i + 1}`)).join('\n'))
  const dated = (col) => { const v = date(col); return num(serial(v)) }
  const money = (col, thousands) => { const v = next(); mark(col, thousands ? v * 1000 : v); return num(v) }
  const count = (col) => num(mark(col, next()))
  let party = 0
  const compactRelation = (col) => {
    const parties = [1, 2].map((i) => {
      party++
      const partyInn = mark(col, fakeInn10(`99000${String(3000 + party)}`))
      const share = mark(col, party + 0.5)
      return `${mark(col, `МЕТКА-${col}-имя-${i}`)}, ИНН ${partyInn}\n~${String(share).replace('.', ',')}%, ${dmy(date(col))}`
    })
    // Перечень без реквизитов отдельным блоком: по записи на строку.
    return text([`${mark(col, `МЕТКА-${col}-группа`)}:`, ...parties, '', mark(col, `МЕТКА-${col}-без реквизитов-1`), mark(col, `МЕТКА-${col}-без реквизитов-2`)].join('\n'))
  }
  const relation = (col) => {
    if (compact) return compactRelation(col)
    party++
    const partyInn = mark(col, fakeInn10(`99000${String(3000 + party)}`))
    const partyOgrn = mark(col, fakeOgrn13(`19900000${String(3000 + party)}`))
    const share = mark(col, party + 0.5)
    const amount = mark(col, next())
    const since = date(col)
    const first = date(col)
    return text([
      `${mark(col, `МЕТКА-${col}-группа`)}:`, '',
      `${mark(col, `МЕТКА-${col}-имя`)}, ИНН ${partyInn}, ОГРН ${partyOgrn}`,
      `~${String(share).replace('.', ',')}%, ${amount.toLocaleString('ru-RU')} руб., ${dmy(since)} (первая запись ${dmy(first)})`,
      mark(col, `МЕТКА-${col}-примечание`), '',
      mark(col, `МЕТКА-${col}-еще 5 юрлиц`),
    ].join('\n'))
  }
  row.A = text(mark('A', 'МЕТКА-A'))
  row.B = text(mark('B', inn))
  row.C = text(mark('C', kpp))
  row.D = text(mark('D', ogrn))
  row.E = text(mark('E', 'МЕТКА-E'))
  row.F = text(mark('F', 'МЕТКА-F'))
  row.G = dated('G')
  row.H = dated('H')
  for (const col of ['I', 'J', 'K']) row[col] = text(mark(col, `МЕТКА-${col}`))
  row.L = count('L')
  for (const col of ['M', 'N', 'O', 'P', 'Q', 'R', 'S', 'BB', 'BC']) row[col] = relation(col)
  row.T = money('T', false)
  row.U = lines('U', 2)
  row.V = lines('V', 2)
  const w = [date('W'), date('W')]
  row.W = text(`${mark('W', 'МЕТКА-W-адрес')}\n${dmy(w[0])} (первая запись ${dmy(w[1])})`)
  const x = [date('X'), date('X'), date('X')]
  row.X = text(`${mark('X', 'МЕТКА-X-первый')}, ${dmy(x[0])}\n\n${mark('X', 'МЕТКА-X-второй')}, ${dmy(x[1])} (первая запись ${dmy(x[2])})`)
  row.Y = num(mark('Y', 1999))
  for (const col of ['Z', 'AA', 'AB']) row[col] = money(col, true)
  row.AC = money('AC', false)
  row.AD = count('AD')
  row.AE = money('AE', true)
  row.AF = count('AF')
  row.AG = money('AG', true)
  row.AH = count('AH')
  for (const [amountCol, countCol] of [['AI', 'AJ'], ['AK', 'AL'], ['AM', 'AN'], ['AO', 'AP']]) {
    row[amountCol] = money(amountCol, true)
    row[countCol] = count(countCol)
  }
  // Коды — текстом с ведущими нулями.
  for (const col of ['AQ', 'AR', 'AS', 'AT', 'AU', 'AV', 'AW', 'AX', 'AY', 'AZ']) row[col] = text(mark(col, `00${next()}`))
  row.BA = text(mark('BA', 'МЕТКА-BA'))
  row.BD = lines('BD', 2)
  row.BE = lines('BE', 2)
  row.BF = lines('BF', 3)
  row.BG = text(`${mark('BG', 'МЕТКА-BG-раздел')}:\n${mark('BG', 'МЕТКА-BG-список')}`)
  for (const [col, value] of Object.entries(override)) row[col] = typeof value === 'number' ? num(value) : typeof value === 'string' ? text(value) : value
  for (const col of omit) delete row[col]
  const headers = Object.fromEntries(omit.map((col) => [col, null]))
  return { book: focusBook([row], { headers }), row, markers: markers.filter((m) => !omit.includes(m.where) && !Object.hasOwn(override, m.where)), inn, kpp, ogrn }
}

// Карточка компании: все поля «Сводки» с обеими датами и все столбцы всех остальных листов.
//   omitSheets — листы, которых в книге нет (ключи COMPANY_SHEET_NAMES), и omitFields — поля «Сводки», которых нет (подписи): без них и меток;
//   extraValues — по второму значению у полей «Сводки» с одним значением;
//   textDates — вместо дат и чисел в ячейках текст («Бессрочно»), дробный балл ЭКГ;
//   debtMonths — задолженность по налогам на столько месяцев подряд;
//   renamed — переименованные заголовки листа лицензий: { 'Статус': 'Состояние' }.
export function fullCompanyBook({ innBody = '990000101', omitSheets = [], omitFields = [], extraValues = false, textDates = false, debtMonths = null, renamed = {} } = {}) {
  const { markers, mark, date, dmy, next } = marking({ firstDay: 3000, firstNumber: 8_100_000 })
  const inn = fakeInn10(innBody)
  const t = (where, name) => mark(where, `МЕТКА-${where}-${name}`)
  const n = (where) => mark(where, next())
  const partyInn = (i) => fakeInn12(`99000${String(40000 + i)}`)

  // «Сводка»: у каждой строки — «Дата внесения сведений» и «Дата первой записи».
  const S = 'Сводка'
  const field = (label, ...values) => [label, values.map((value) => ({ text: value, since: date(S), first: date(S) }))]
  const dayText = () => { const iso = date(S); const [y, m, d] = iso.split('-').map(Number); return `${d} ${['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'][m - 1]} ${y}` }
  const headInn = mark(S, partyInn(1))
  const founderInn = mark(S, fakeInn10('990000401'))
  const founderOgrn = mark(S, fakeOgrn13('199000000401'))
  const ownerInn = mark(S, partyInn(2))
  const staffCount = textDates ? null : n(S)
  const salary = textDates ? null : n(S)
  const capital = textDates ? null : n(S)
  const founderAmount = n(S)
  const fields = [
    field('Входит в списки', t(S, 'список')),
    field('Полное наименование', t(S, 'полное')),
    field('Краткое наименование', t(S, 'краткое')),
    field('Иностранное наименование', t(S, 'foreign')),
    field('Статус', t(S, 'статус')),
    field('Реестр МСП', t(S, 'мсп')),
    field('Среднесписочная числ.', textDates ? t(S, 'численность текстом') : `за 2021: ${staffCount}`),
    field('Средняя заработная плата', textDates ? t(S, 'зарплата текстом') : `за 2021: ${salary} руб.`),
    field('ИНН', mark(S, inn)),
    field('КПП', mark(S, COMPANY_KPP)),
    field('ОГРН', mark(S, COMPANY_OGRN)),
    field('Дата регистрации', textDates ? t(S, 'дата текстом') : dayText()),
    field('Дата ликвидации', dayText()),
    field('Юр. адрес', t(S, 'адрес')),
    field('Код регоргана', t(S, 'регорган')),
    field('Код налог. органа', t(S, 'налорган')),
    field('Дата пост. на учет', textDates ? t(S, 'постановка текстом') : dayText()),
    field('Сайты', t(S, 'сайт')),
    field('Телефоны', t(S, 'телефон')),
    field('Электронные почты', t(S, 'почта')),
    field('Генеральный директор', `${t(S, 'руководитель')}, ИНН ${headInn}`),
    field('Основной вид деятельности', `${mark(S, '41.20')} ${t(S, 'оквэд')}`),
    field('Дополнительный вид деятельности (заявительный)', `${mark(S, '43.11')} ${t(S, 'допоквэд')}`),
    field('Уставный капитал', textDates ? t(S, 'капитал текстом') : `${capital} руб.`),
    field('Учредители и участники', `${t(S, 'учредитель')}, ИНН ${founderInn}, ОГРН ${founderOgrn}, ${mark(S, 12.5).toString().replace('.', ',')}%, ${founderAmount} руб.`),
    field('Конечные владельцы', `${t(S, 'владелец')}, ИНН: ${ownerInn}, ~${mark(S, 13.5).toString().replace('.', ',')}%`),
    ...['ОКПО', 'Рег. номер СФР', 'ОКАТО', 'ОКТМО', 'ОКОПФ', 'ОКОГУ', 'ОКФС'].map((label) => field(label, t(S, label))),
    field('Банковские счета', t(S, 'банк'), t(S, 'пометка банка')),
    field('Статистика', t(S, 'статистика')),
    field('Маркеры', t(S, 'маркер')),
  ]
  if (extraValues) {
    const second = ['Полное наименование', 'Краткое наименование', 'Иностранное наименование', 'Статус', 'Реестр МСП', 'Юр. адрес', 'Уставный капитал',
      'Дата регистрации', 'ОКПО', 'Основной вид деятельности', 'Код налог. органа']
    for (const [label, values] of fields) if (second.includes(label)) values.push(field(label, t(S, `второе ${label}`))[1][0])
  }

  const arbitration = (role) => {
    const where = `Арбитраж ${role}`
    const caseDate = date(where)
    const amount = n(where)
    let ids = 0
    const side = (name) => {
      ids++
      const i = mark(where, fakeInn10(`99000${String((role === 'истец' ? 5000 : 6000) + ids)}`))
      const o = mark(where, fakeOgrn13(`19900000${String((role === 'истец' ? 5000 : 6000) + ids)}`))
      const person = mark(where, partyInn((role === 'истец' ? 100 : 200) + ids))
      return text(`${t(where, name)} (${i}, ${o})\n\n${t(where, `${name} физлицо`)} (${person})`)
    }
    const head = arbitrationSheetRows([])[0]
    return [head, [num(serial(caseDate)), text(t(where, 'номер')), text(t(where, 'категория')), num(amount), text(t(where, 'статус')),
      side('истцы'), side('ответчики'), side('третьи лица'), side('заинт лица'),
      text(`${t(where, 'инстанция')}\n\n${t(where, 'документ')}`), text(t(where, 'аннотация'))]]
  }

  const F = 'Финансы'
  const fnsIncome = n(F)
  const fnsExpenses = n(F)
  mark(F, 2023)
  const forms = [1, 2, 3, 4, 6].map((form) => ({
    n: form,
    title: `Отчет ${form}`,
    rows: [
      [t(F, `раздел формы ${form}`), '', {}],
      [t(F, `строка формы ${form}`), mark(F, `${form}151`), { 2024: [n(F), n(F)], 2025: [n(F), n(F)] }],
    ],
  }))
  const finance = financeSheetRows({ fns: { year: 2023, income: fnsIncome, expenses: fnsExpenses }, forms })

  const table = (where, head, values) => tableSheetRows([where, ...head], [[t(where, 'строка'), ...values]], [`*${t(where, 'сноска')}`])
  const paid = 'Налоги уплаченные'
  const debts = 'Налоги задолженность'
  const burden = 'Налоговая нагрузка'
  const taxesPaid = table(paid, [2019, 2020], [n(paid), n(paid)])
  mark(paid, 2019)
  mark(paid, 2020)
  const MONTHS = ['янв.', 'фев.', 'мар.', 'апр.', 'май', 'июн.', 'июл.', 'авг.', 'сен.', 'окт.', 'ноя.', 'дек.']
  const months = debtMonths === null ? [[2022, 3], [2023, 9]] : Array.from({ length: debtMonths }, (_, i) => [2019 + Math.floor(i / 12), (i % 12) + 1])
  const taxDebts = table(debts, months.map(([y, m]) => `${MONTHS[m - 1]} ${y}`), months.map(() => n(debts)))
  for (const [y, m] of months) mark(debts, `${y}-${String(m).padStart(2, '0')}`)
  const taxBurden = tableSheetRows([burden, 2018, 2019], [[t(burden, 'строка'), t(burden, '2018'), t(burden, '2019')]])

  const sheetRow = (head, cells) => [head.map(text), cells]
  const textCell = (where, name) => text(t(where, name))
  const dateCell = (where) => num(serial(date(where)))
  const L = 'Лизинг'
  const leasing = sheetRow(
    ['Номер договора', 'Лизингодатель', 'Лизингополучатель', 'Дата начала действия договора лизинга', 'Планируемая дата окончания действия договора лизинга',
      'Предмет лизинга', 'Статуc', 'Дата завершения', 'Причина завершения', 'Признак сублизинга'],
    [textCell(L, 'номер'), textCell(L, 'лизингодатель'), textCell(L, 'получатель'), dateCell(L), textDates ? textCell(L, 'бессрочно') : dateCell(L),
      textCell(L, 'предмет'), textCell(L, 'статус'), dateCell(L), textCell(L, 'причина'), textCell(L, 'сублизинг')])
  const C = 'Лицензии'
  const licenses = sheetRow(
    ['Источник (по данным на)', '№', 'Дата регистрации', 'Дата начала действия', 'Дата окончания действия', 'Статус', 'Лицензирующий орган',
      'Вид деятельности', 'Территория', 'Адреса', 'Другие данные'].map((title) => renamed[title] ?? title),
    [textCell(C, 'источник'), textCell(C, 'номер'), dateCell(C), dateCell(C), textDates ? textCell(C, 'бессрочно') : dateCell(C), textCell(C, 'статус'), textCell(C, 'орган'),
      textCell(C, 'вид'), textCell(C, 'территория'), textCell(C, 'адреса'), textCell(C, 'другие')])
  const R = 'СРО'
  const sro = sheetRow(
    ['Рег. номер', 'Наименование СРО', 'Статус членства', 'Статус СРО', 'Дата регистрации', 'Прекращено', 'Основание',
      'Право в отношении объектов кап. строительства', 'Право в отношении особо опасных, тех. сложных и уник. объектов кап. строительства',
      'Право в отношении объектов использования атомной энергии', 'Ответственность', 'Обязательства', 'Размер взноса в комп. фонд возмещения вреда:',
      'Размер взноса в комп. фонд обеспечения договорных обязательств:'],
    [textCell(R, 'номер'), textCell(R, 'наименование'), textCell(R, 'членство'), textCell(R, 'статус сро'), dateCell(R), textDates ? textCell(R, 'бессрочно') : dateCell(R),
      textCell(R, 'основание'), textCell(R, 'право кап'), textCell(R, 'право опасные'), textCell(R, 'право атом'), textCell(R, 'ответственность'),
      textCell(R, 'обязательства'), textCell(R, 'взнос вред'), textCell(R, 'взнос договор')])
  const E = 'ЭКГ'
  const ekg = sheetRow(
    ['Оценка', 'Статус', 'Итоговый балл', 'Экология', 'Кадры', 'Государство', 'Подробнее'],
    [textCell(E, 'оценка'), textCell(E, 'статус'), num(textDates ? mark(E, 87.5) : n(E)), textDates ? textCell(E, 'без оценки') : num(n(E)), num(n(E)), num(n(E)),
      text('Ссылка на первоисточник')])
  const sourceUrl = mark(E, 'https://ekg.example/metka-source')

  const sheets = { plaintiff: arbitration('истец'), defendant: arbitration('ответчик'), leasing, finance, taxesPaid, taxDebts, taxBurden, licenses, ekg, sro }
  for (const key of omitSheets) sheets[key] = null
  const sheetWhere = { finance: F, plaintiff: 'Арбитраж истец', defendant: 'Арбитраж ответчик', leasing: L, taxesPaid: paid, taxDebts: debts, taxBurden: burden, licenses: C, ekg: E, sro: R }
  const dropped = new Set(omitSheets.map((key) => sheetWhere[key]))
  // Метки убранных полей «Сводки»: значения и даты их строк.
  const removed = fields.filter(([label]) => omitFields.includes(label)).flatMap(([, values]) => values)
  const inRemoved = ({ value }) => removed.some((v) => v.since === value || v.first === value || String(v.text).includes(String(value)))
  const kept = fields.filter(([label]) => !omitFields.includes(label))
  const book = focusCompanyBook({ fields: kept, sheets, sheetLinks: { ekg: [{ ref: 'G2', target: sourceUrl }] } })
  return { book, markers: markers.filter((m) => !dropped.has(m.where) && !(m.where === S && inRemoved(m))), inn, ogrn: COMPANY_OGRN, dmy }
}
