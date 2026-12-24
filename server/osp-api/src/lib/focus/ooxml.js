// Узкий адаптер OOXML (книга Excel): типы содержимого, связи, список листов, общие строки, форматы чисел и потоковое
// чтение ячеек листа. Читаются только нужные части; формулы не вычисляются, ссылки (в том числе внешние) не открываются.
import { FocusParseError } from './errors.js'
import { scanXml } from './xml.js'
import { columnIndex } from './fields.js'
import { decodeOoxmlEscapes, isBlankText, normalizeLabel } from './values.js'

export const WORKBOOK_MAIN_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'
const MAX_COLUMN = 16384
const CELL_REF = /^([A-Z]{1,3})(\d{1,7})$/
// Значение общей строки длиннее предела: ячейка, которая на неё ссылается, получает ошибку поля, файл не отклоняется.
export const TOO_LONG = Symbol('too_long')

const notXlsx = (detail) => new FocusParseError('not_xlsx', detail)
const invalid = (detail) => new FocusParseError('xml_invalid', detail)

// ── Пути частей ─────────────────────────────────────────────────────────────────────────────────────────
function resolveTarget(baseDir, target) {
  const parts = (target.startsWith('/') ? target.slice(1) : baseDir + target).split('/')
  const out = []
  for (const part of parts) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (!out.length) throw notXlsx('недопустимая ссылка на часть книги')
      out.pop()
    } else {
      out.push(part)
    }
  }
  return out.join('/')
}

const dirOf = (partName) => (partName.includes('/') ? partName.slice(0, partName.lastIndexOf('/') + 1) : '')

function relsPathOf(partName) {
  const dir = dirOf(partName)
  return `${dir}_rels/${partName.slice(dir.length)}.rels`
}

// ── Части ───────────────────────────────────────────────────────────────────────────────────────────────
async function readContentTypes(zip, limits) {
  const defaults = new Map()
  const overrides = new Map()
  await scanXml(zip.readPart('[Content_Types].xml'), {
    open(name, a) {
      if (name === 'Default' && a.Extension !== undefined && a.ContentType !== undefined) defaults.set(a.Extension.toLowerCase(), a.ContentType)
      if (name === 'Override' && a.PartName !== undefined && a.ContentType !== undefined) overrides.set(a.PartName.toLowerCase(), a.ContentType)
    },
    close() {},
    text() {},
  }, limits)
  return (partName) => {
    const key = `/${partName}`.toLowerCase()
    if (overrides.has(key)) return overrides.get(key)
    const dot = partName.lastIndexOf('.')
    return dot < 0 ? undefined : defaults.get(partName.slice(dot + 1).toLowerCase())
  }
}

async function readRelationships(zip, partName, limits) {
  const rels = []
  if (!zip.has(partName)) return rels
  await scanXml(zip.readPart(partName), {
    open(name, a) {
      if (name === 'Relationship' && a.Id !== undefined && a.Type !== undefined && a.Target !== undefined) {
        rels.push({ id: a.Id, type: a.Type, target: a.Target, external: String(a.TargetMode ?? '').toLowerCase() === 'external' })
      }
    },
    close() {},
    text() {},
  }, limits)
  return rels
}

const relOfType = (rels, suffix) => rels.find((r) => !r.external && r.type.endsWith(suffix))

// Внешние гиперссылки листа: связи части «…/_rels/sheetN.xml.rels» (TargetMode External). → Map(Id → адрес). Адрес не открывается и
// не проверяется здесь: что из него выдавать, решает вызывающий. Нет части связей — пустая карта.
export async function readHyperlinkTargets(zip, sheetPart, limits) {
  const rels = await readRelationships(zip, relsPathOf(sheetPart), limits)
  return new Map(rels.filter((r) => r.external && r.type.endsWith('/hyperlink')).map((r) => [r.id, r.target]))
}

// Описание книги: основная часть, список листов и связанные части.
//   → { date1904, sheets: [{ name, rid }], rels, workbookDir, sharedStringsPart, stylesPart }
async function readWorkbookIndex(zip, limits) {
  if (!zip.has('[Content_Types].xml')) throw notXlsx('нет описания типов содержимого книги')
  const contentTypeOf = await readContentTypes(zip, limits)
  if (!zip.has('_rels/.rels')) throw notXlsx('нет корневых связей книги')
  const rootRel = relOfType(await readRelationships(zip, '_rels/.rels', limits), '/officeDocument')
  if (!rootRel) throw notXlsx('в файле нет основной части книги')
  const workbookPart = resolveTarget('', rootRel.target)
  if (!zip.has(workbookPart)) throw notXlsx('в файле нет основной части книги')
  // Строго тип «книга Excel»: .xlsm, шаблоны и документы других форматов отклоняются.
  if (contentTypeOf(workbookPart) !== WORKBOOK_MAIN_TYPE) throw notXlsx('файл не является книгой Excel (.xlsx)')

  let date1904 = false
  const sheets = []
  await scanXml(zip.readPart(workbookPart), {
    open(name, a) {
      if (name === 'workbookPr') date1904 = a.date1904 === '1' || String(a.date1904).toLowerCase() === 'true'
      if (name === 'sheet' && a.name !== undefined) sheets.push({ name: decodeOoxmlEscapes(a.name), rid: a.id })
    },
    close() {},
    text() {},
  }, limits)

  const workbookDir = dirOf(workbookPart)
  const rels = await readRelationships(zip, relsPathOf(workbookPart), limits)
  const sstRel = relOfType(rels, '/sharedStrings')
  const stylesRel = relOfType(rels, '/styles')
  return {
    date1904,
    sheets,
    rels,
    workbookDir,
    sharedStringsPart: sstRel ? resolveTarget(workbookDir, sstRel.target) : null,
    stylesPart: stylesRel ? resolveTarget(workbookDir, stylesRel.target) : null,
  }
}

// Часть листа по связи книги; не лист данных или нет части — ошибка файла.
function sheetPartOf(zip, index, sheet, wantedLabel) {
  const sheetRel = index.rels.find((r) => !r.external && r.id === sheet.rid && r.type.endsWith('/worksheet'))
  if (!sheetRel) throw new FocusParseError('sheet_missing', `лист «${wantedLabel}» не является листом данных`)
  const sheetPart = resolveTarget(index.workbookDir, sheetRel.target)
  if (!zip.has(sheetPart)) throw notXlsx('в файле нет части листа')
  return sheetPart
}

// Книга: основная часть, список листов и связанные части (выбор листов — по названию, find). Название листа сравнивается ключом
// sheetKey: регистр, «ё», пробелы и вид тире не важны. → { date1904, sharedStringsPart, stylesPart, names: [названия листов],
// find(label) → { name, part } | null }; несколько листов с одним названием — sheet_ambiguous.
export async function openWorkbookSheets(zip, limits) {
  const index = await readWorkbookIndex(zip, limits)
  return {
    date1904: index.date1904,
    sharedStringsPart: index.sharedStringsPart,
    stylesPart: index.stylesPart,
    names: index.sheets.map((s) => s.name),
    find(label) {
      const wanted = sheetKey(label)
      const matches = index.sheets.filter((s) => sheetKey(s.name) === wanted)
      if (!matches.length) return null
      if (matches.length > 1) throw new FocusParseError('sheet_ambiguous', `в книге несколько листов «${label}»`)
      return { name: matches[0].name, part: sheetPartOf(zip, index, matches[0], label) }
    },
  }
}

// Ключ названия листа: как normalizeLabel, плюс любое тире (‐ ‑ ‒ – — ― −) — дефис, пробелы вокруг тире убираются.
export function sheetKey(name) {
  return normalizeLabel(name).replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\s*-\s*/g, '-')
}

// Общие строки: текст каждой записи «si» (включая фрагменты форматированного текста, без фонетической подписи).
export async function readSharedStrings(zip, partName, limits) {
  const strings = []
  if (!partName) return strings
  if (!zip.has(partName)) throw notXlsx('в файле нет таблицы общих строк')
  let inSi = false
  let inT = false
  let phDepth = 0
  let cur = ''
  let long = false
  await scanXml(zip.readPart(partName), {
    open(name) {
      if (name === 'si') { inSi = true; cur = ''; long = false } else if (inSi && name === 'rPh') phDepth++
      else if (inSi && name === 't' && phDepth === 0) inT = true
    },
    close(name) {
      if (name === 'si') { strings.push(long ? TOO_LONG : decodeOoxmlEscapes(cur)); inSi = false; inT = false; phDepth = 0 } else if (name === 'rPh' && phDepth > 0) phDepth--
      else if (name === 't') inT = false
    },
    text(chunk) {
      if (!inT || long) return
      cur += chunk
      if (cur.length > limits.cellChars) { long = true; cur = '' }
    },
  }, limits)
  return strings
}

// Форматы чисел: из них нужно только «ведущие нули» (формат из одних нулей). Результат — функция «стиль → число нулей».
const BUILTIN_FORMATS = { 1: '0' }

export async function readZeroFormats(zip, partName, limits) {
  const custom = new Map()
  const xfs = []
  if (partName) {
    if (!zip.has(partName)) throw notXlsx('в файле нет таблицы стилей')
    let inNumFmts = false
    let inCellXfs = false
    await scanXml(zip.readPart(partName), {
      open(name, a) {
        // numFmt бывает и в <dxfs> (условное форматирование, свой смысл того же id): берём только <numFmts>, при повторе — первый.
        if (name === 'numFmts') inNumFmts = true
        else if (name === 'numFmt' && inNumFmts && a.numFmtId !== undefined && a.formatCode !== undefined) {
          if (!custom.has(Number(a.numFmtId))) custom.set(Number(a.numFmtId), a.formatCode)
        } else if (name === 'cellXfs') inCellXfs = true
        else if (inCellXfs && name === 'xf') xfs.push(Number(a.numFmtId ?? 0))
      },
      close(name) {
        if (name === 'numFmts') inNumFmts = false
        else if (name === 'cellXfs') inCellXfs = false
      },
      text() {},
    }, limits)
  }
  return (styleIndex) => {
    if (styleIndex === null || styleIndex === undefined) return 0
    const id = xfs[styleIndex]
    if (id === undefined) return 0
    const code = custom.get(id) ?? BUILTIN_FORMATS[id]
    // Первая секция формата; «0000000000» — ровно нули. Другие записи (кавычки, текст, разделители) — не восстановление нулей.
    const first = code === undefined ? '' : code.split(';')[0]
    return /^0+$/.test(first) ? first.length : 0
  }
}

// ── Лист ────────────────────────────────────────────────────────────────────────────────────────────────
// Ячейка листа → { kind, text, style }: empty | text | number | bool | error | formula | invalid.
//   empty — нет значения или после удаления пробельных, управляющих и невидимых форматирующих знаков (\p{Cf}) ничего не осталось;
//   invalid — значение есть, но читать его нельзя: слишком длинное, одиночный суррогат (после _xHHHH_), неизвестный тип
//   ячейки (t) или не число в числовой ячейке.
const NUMBER_LEXEME = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/

function makeCell(raw, sst) {
  const cell = { kind: 'empty', text: '', style: raw.style }
  if (raw.hasFormula) { cell.kind = 'formula'; return cell }
  const type = raw.type
  if (type === 'e') { cell.kind = 'error'; return cell }
  if (raw.long) { cell.kind = 'invalid'; return cell }
  let text
  let kind = 'text'
  switch (type) {
    case 's': {
      if (isBlankText(raw.value)) return cell
      const index = /^\d+$/.test(raw.value.trim()) ? Number(raw.value.trim()) : -1
      const found = sst[index]
      if (found === undefined) throw invalid('индекс общей строки вне таблицы')
      if (found === TOO_LONG) { cell.kind = 'invalid'; return cell }
      text = found
      break
    }
    case 'inlineStr':
      text = decodeOoxmlEscapes(raw.inline)
      break
    case 'str':
    case 'd':
      text = decodeOoxmlEscapes(raw.value)
      break
    case 'b':
      text = raw.value
      kind = 'bool'
      break
    case 'n':
      text = raw.value
      kind = 'number'
      break
    default: // неизвестный тип ячейки числом не считаем
      text = raw.value
      kind = 'invalid'
  }
  if (isBlankText(text)) return cell
  if (kind === 'number' && !NUMBER_LEXEME.test(text.trim())) kind = 'invalid'
  // Одиночный суррогат (из _xD800_) не записать в jsonb: значение целиком — ошибка поля, а не отказ всего пакета.
  if (kind === 'text' && !text.isWellFormed()) kind = 'invalid'
  cell.kind = kind
  cell.text = kind === 'invalid' ? '' : text
  return cell
}

// Все столбцы (onHeader → { wanted: ALL_COLUMNS }): листы детальной выгрузки читаются целиком, ограничивает число ячеек предел «cells».
export const ALL_COLUMNS = Object.freeze({ has: () => true })

// Потоковый разбор листа. onHeader(cells: Map<индекс, ячейка>) → { wanted: Set<индекс> } вызывается после строки 1
// (или перед первой строкой, если строки 1 нет) и может бросить ошибку файла. onRow(номер, Map) — для каждой строки
// ниже; хранятся только ячейки нужных столбцов. onHyperlink(ref, rid) — необязательный: гиперссылки листа (диапазон и Id связи).
// Возвращает { rows, cells } — сколько строк и ячеек просмотрено.
export async function scanSheet(zip, partName, { limits, sst, onHeader, onRow, onHyperlink = null }) {
  let rows = 0
  let cells = 0
  let lastRow = 0
  let rowNum = 0
  let lastCol = 0
  let rowCells = null
  let wanted = null
  let headerDone = false
  let cur = null
  let inV = false
  let inIs = false
  let inT = false
  let phDepth = 0

  const finishHeader = (headerCells) => {
    headerDone = true
    wanted = onHeader(headerCells).wanted
  }

  await scanXml(zip.readPart(partName), {
    open(name, a) {
      if (name === 'hyperlink' && onHyperlink) {
        if (a.ref !== undefined && a.id !== undefined) onHyperlink(a.ref, a.id)
      } else if (name === 'row') {
        const n = a.r === undefined ? lastRow + 1 : /^\d{1,7}$/.test(a.r) ? Number(a.r) : 0
        if (n < 1 || n <= lastRow) throw invalid('номера строк листа не возрастают')
        if (++rows > limits.rows) throw new FocusParseError('cells_limit', 'в листе больше строк, чем допускает предел')
        lastRow = n
        rowNum = n
        lastCol = 0
        if (!headerDone && n > 1) finishHeader(new Map())
        rowCells = new Map()
      } else if (name === 'c' && rowCells) {
        if (++cells > limits.cells) throw new FocusParseError('cells_limit', 'в листе больше ячеек, чем допускает предел')
        let col
        if (a.r === undefined) {
          col = lastCol + 1
        } else {
          const m = CELL_REF.exec(a.r)
          if (!m || Number(m[2]) !== rowNum) throw invalid('адрес ячейки не соответствует строке')
          col = columnIndex(m[1])
        }
        if (col > MAX_COLUMN || col <= lastCol) throw invalid('ячейки строки идут не по возрастанию столбцов')
        lastCol = col
        const keep = rowNum === 1 || (wanted !== null && wanted.has(col))
        cur = { col, keep, type: a.t ?? 'n', style: a.s !== undefined && /^\d+$/.test(a.s) ? Number(a.s) : null, hasFormula: false, value: '', inline: '', long: false }
      } else if (cur) {
        if (name === 'v') inV = cur.keep
        else if (name === 'f') cur.hasFormula = true
        else if (name === 'is') inIs = cur.keep
        else if (name === 'rPh' && inIs) phDepth++
        else if (name === 't' && inIs && phDepth === 0) inT = true
      }
    },
    close(name) {
      if (name === 'v') inV = false
      else if (name === 't') inT = false
      else if (name === 'rPh') { if (phDepth > 0) phDepth-- } else if (name === 'is') { inIs = false; inT = false; phDepth = 0 } else if (name === 'c') {
        if (cur) {
          if (cur.keep) rowCells.set(cur.col, makeCell(cur, sst))
          cur = null
          inV = false
          inIs = false
          inT = false
          phDepth = 0
        }
      } else if (name === 'row' && rowCells) {
        const done = rowCells
        rowCells = null
        if (rowNum === 1) finishHeader(done)
        else onRow(rowNum, done)
      }
    },
    text(chunk) {
      if (!cur || cur.long) return
      if (inV) {
        cur.value += chunk
        if (cur.value.length > limits.cellChars) { cur.long = true; cur.value = '' }
      } else if (inT) {
        cur.inline += chunk
        if (cur.inline.length > limits.cellChars) { cur.long = true; cur.inline = '' }
      }
    },
  }, limits)

  if (!headerDone) finishHeader(new Map())
  return { rows, cells }
}
