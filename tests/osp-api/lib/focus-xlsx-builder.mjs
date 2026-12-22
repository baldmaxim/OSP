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
      ['Рег. номер', 'Наименование СРО', 'Статус членства', 'Статус СРО', 'Дата регистрации', 'Прекращено', 'Основание', 'Право в отношении объектов кап. строительства', 'Ответственность', 'Обязательства'].map(text),
      [text('9999'), text('Вымышленная ассоциация строителей'), text('Член, активно'), text('Действует'), text('01.02.2022'), null, null, text('Есть'), text('Первый уровень ответственности'), null],
    ],
  }
}

// Книга детальной выгрузки: «Сводка и история» из fields (companyFields) и листы образца; sheets — { ключ: строки | null } подменяет или убирает листы.
// Порядок листов — order (по умолчанию как в выгрузке); sheetNames — подмена названий (ключ → название); extraSheets — [{ name, rows }] в конец;
// buildOptions — в buildXlsx.
export const COMPANY_SHEET_ORDER = ['summary', 'plaintiff', 'defendant', 'leasing', 'finance', 'taxesPaid', 'taxDebts', 'taxBurden', 'licenses', 'ekg', 'sro']
export function focusCompanyBook({ fields = companyFields(), summaryRows, sheets = {}, sheetNames = {}, order = COMPANY_SHEET_ORDER, extraSheets = [], buildOptions = {} } = {}) {
  const all = { summary: summaryRows ?? companySummaryRows(fields), ...defaultCompanySheets(), ...sheets }
  const list = order.filter((k) => all[k] != null).map((k) => ({ name: sheetNames[k] ?? COMPANY_SHEET_NAMES[k], rows: all[k] }))
  return buildXlsx({ sheets: [...list, ...extraSheets], ...buildOptions })
}
