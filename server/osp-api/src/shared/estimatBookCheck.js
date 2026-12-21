// КОПИЯ src/utils/estimatBookCheck.js — не править здесь: правка в оригинале, затем node scripts/sync-osp-api-shared.mjs
// Проверка книги ВОР EstiMat (внешний API getVorBook) перед выпуском: по якорю `_ESTIMAT` и теми читателями, которыми книгу потом
// читают кабинет подрядчика и снабжение. Общий код сайта и службы osp-api (server/osp-api/src/shared — копия,
// scripts/sync-osp-api-shared.mjs): без сервера и БД, только библиотека Excel и соседние общие модули. Тяжёлый разбор службе
// выполняет дочерний процесс (server/osp-api/src/lib/estimatBookCheckChild.js).
//
// Книга EstiMat — это та же книга ВОР отдела (листы «Главный лист», «КП», «МАТЕРИАЛЫ», «РАБОТЫ»), плюс скрытый «ДАННЫЕ» и
// veryHidden `_ESTIMAT` — якорь: A1 `ESTIMAT_VOR`, B1 версия якоря (1), C1 подпись генератора; A2 id ВОР, B2 id текущей версии
// ВОР (пусто, если её нет), C2 поколение генератора; строка 3 — шапка `row | kind | itemId | materialId`; с 4-й строки — номер
// строки листа «КП», `work` / `material`, id строки сметы (rows[].id ответа /content), id строки материала (rows[].materials[].id;
// не каталожный materialId; у работы пусто). Работа с N материалами — N+1 строк подряд: работа, затем её материалы.
//
// Что проверяется (первое расхождение — итог):
//   1. байты — zip, книга читается;
//   2. видимые листы «Главный лист», «КП», «РАБОТЫ», «МАТЕРИАЛЫ» (так их узнаёт findBidSheets) и скрытый `_ESTIMAT`;
//   3. якорь: форма, версия 1, id ВОР, строки — **биекция** с ожиданием из /content (множество (вид, itemId, materialId), без
//      повторов), номера строк «КП» возрастают, материалы стоят сразу за своей работой и занимают подряд идущие строки.
//      Порядок работ и материалов со /content не сверяется (генератор EstiMat группирует работы по категории и сортирует
//      материалы иначе) — расхождение порядка и id версии (B2) уходят только в сводку для журнала;
//   4. пустой состав — нет ни одной строки якоря с наименованием (якорь пуст или все строки без наименования: кабинету нечего
//      показывать; читатель кабинета на такой книге отвечает no_positions — это норма): empty = true, publicationError = empty;
//   5. читатель кабинета readBidFileBytes (тот же путь, что у дочернего разбора кабинета): каждая строка якоря с непустым
//      наименованием должна быть прочитана строкой «КП» того же вида. Строку, которую читатель пропустил из-за наименования
//      («Итого…», одни цифры, слово «наименование»), книга назвать не может — это unsupported_content с номером строки;
//   6. читатель снабжения parseVorFileBytes (так же читает импорт снабжения) и позиции из списков «РАБОТЫ» / «МАТЕРИАЛЫ»;
//   7. сводка для estimatVorPublicationError (как в verifyEstimatVorBook): позиции кабинета, строки структуры, позиции снабжения.
//
// Объёмы, наименования и единицы поячеечно не сверяются: книга и снимок — один токен EstiMat. Результат — компактная сводка без
// позиций и без значений ячеек (наименований, id): она идёт по IPC в службу и в журнал — только номера строк, виды и числа.
import * as XLSX from 'xlsx'
import { detectKpColumns, findBidSheets, kpSkipReason, readBidFileBytes } from './bidVor.js'
import { parseVorFileBytes } from './vorMaterialsSheet.js'
import { estimatBidPositionFits, estimatVorPublicationError } from './estimatVorBook.js'

export const ESTIMAT_BOOK_ANCHOR_SHEET = '_ESTIMAT'
export const ESTIMAT_BOOK_ANCHOR_VERSION = 1
export const ESTIMAT_BOOK_ANCHOR_MARKER = 'ESTIMAT_VOR'
export const ESTIMAT_BOOK_ANCHOR_HEADER = Object.freeze(['row', 'kind', 'itemId', 'materialId'])
export const ESTIMAT_BOOK_REQUIRED_SHEETS = Object.freeze(['Главный лист', 'КП', 'РАБОТЫ', 'МАТЕРИАЛЫ'])

// Итоги проверки: code — null (книга годится) | 'unsupported_content' (читатель кабинета пропускает строку «КП» из-за
// наименования: details.kpRow, details.reason) | 'verification_failed' (mismatch.kind).
export const ESTIMAT_BOOK_CHECK_CODES = Object.freeze(['unsupported_content', 'verification_failed'])
// Виды расхождения, которые называет проверка (mismatch.kind); kpRow — номер строки листа «КП», где он есть.
export const ESTIMAT_BOOK_MISMATCH_KINDS = Object.freeze([
  'broken',          // не zip или книга не читается
  'sheets',          // нет одного из видимых листов «Главный лист» / «КП» / «РАБОТЫ» / «МАТЕРИАЛЫ»
  'anchor_missing',  // нет листа `_ESTIMAT`
  'anchor_visible',  // `_ESTIMAT` не скрыт
  'anchor_form',     // A1 не `ESTIMAT_VOR` или шапка строки 3 не `row | kind | itemId | materialId`
  'anchor_version',  // B1 ≠ 1
  'vor_id',          // A2 ≠ id ВОР связи
  'anchor_row',      // строка якоря негодна: номер «КП», вид, itemId, materialId (kpRow — номер «КП» или строка якоря в листе)
  'row_order',       // номера строк «КП» не возрастают
  'duplicate',       // строка якоря повторяется
  'unexpected_row',  // строки якоря нет в ожидании
  'missing_row',     // строки ожидания нет в якоре
  'material_orphan', // материал не сразу за своей работой или разрыв в номерах строк группы
  'reader_error',    // читатель кабинета не разобрал книгу
  'reader_missed',   // читатель кабинета пропустил строку якоря без видимой причины
  'reader_kind',     // читатель кабинета увидел строку якоря другим видом (работа ↔ материал)
  'reader_count',    // число строк структуры не равно числу строк якоря с наименованием
  'section_on_anchor', // читатель кабинета увидел раздел на строке якоря
  'supply_error',    // читатель снабжения не разобрал книгу с материалами
  'list_missing',    // позиций в списках «РАБОТЫ» / «МАТЕРИАЛЫ» нет, а строки якоря есть
  'exception',       // исключение внутри проверки (текст не сохраняется — в нём бывают значения ячеек)
])
// Виды сбоя процесса проверки (ставит запуск дочернего процесса, server/osp-api/src/lib/estimatBookCheckRun.js).
export const ESTIMAT_BOOK_PROCESS_KINDS = Object.freeze(['timeout', 'memory', 'crash', 'no_answer'])
// Причины пропуска строки «КП» читателем (bidVor.kpSkipReason).
export const ESTIMAT_BOOK_SKIP_REASONS = Object.freeze(['total_word', 'digits_only', 'header_word'])
// Значения publicationError — то, что возвращает estimatVorPublicationError (кроме null).
export const ESTIMAT_BOOK_PUBLICATION_ERRORS = Object.freeze(['empty', 'too_large', 'too_many', 'bid_position_limits'])

const MAX_SHEET_ROW = 1_048_576
const SEP = '\u001f'
const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim()
const keyOf = (kind, itemId, materialId) => `${kind}${SEP}${itemId}${SEP}${materialId}`
const isId = (v) => typeof v === 'string' && v.length > 0

// ── Ожидание из ответа /content ───────────────────────────────────────────────────────────────────────
// data — тело /content (`data`: vorId, currentRevision, rows). Строки — в порядке rows[], у работы сразу её materials[].
// materialId — rows[].materials[].id (id строки материала), у работы ''. nameEmpty — наименование пусто после очистки пробелов
// (NBSP входит в \s): так же чистит читатель кабинета. Неверная форма входа — исключение: это ошибка вызывающего.
export function estimatBookExpectation(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new TypeError('Ожидание книги EstiMat: нужно тело /content')
  if (!isId(data.vorId)) throw new TypeError('Ожидание книги EstiMat: нет vorId')
  if (!Array.isArray(data.rows)) throw new TypeError('Ожидание книги EstiMat: rows — не массив')
  const revision = data.currentRevision
  if (revision != null && (typeof revision !== 'object' || (revision.id != null && typeof revision.id !== 'string'))) {
    throw new TypeError('Ожидание книги EstiMat: currentRevision без строкового id')
  }
  const nameEmpty = (v) => clean(v) === ''
  const rows = []
  for (const row of data.rows) {
    if (!row || typeof row !== 'object' || !isId(row.id)) throw new TypeError('Ожидание книги EstiMat: у строки нет id')
    if (row.materials != null && !Array.isArray(row.materials)) throw new TypeError('Ожидание книги EstiMat: materials — не массив')
    rows.push({ kind: 'work', itemId: row.id, materialId: '', nameEmpty: nameEmpty(row.description) })
    for (const m of row.materials || []) {
      if (!m || typeof m !== 'object' || !isId(m.id)) throw new TypeError('Ожидание книги EstiMat: у материала нет id')
      rows.push({ kind: 'material', itemId: row.id, materialId: m.id, nameEmpty: nameEmpty(m.description) })
    }
  }
  return { vorId: data.vorId, revisionId: revision?.id ?? '', rows }
}

function assertExpectation(expected) {
  if (!expected || typeof expected !== 'object' || !isId(expected.vorId) || typeof expected.revisionId !== 'string' || !Array.isArray(expected.rows)) {
    throw new TypeError('Ожидание книги EstiMat неверной формы')
  }
  for (const r of expected.rows) {
    if (!r || (r.kind !== 'work' && r.kind !== 'material') || !isId(r.itemId) || typeof r.materialId !== 'string'
        || (r.kind === 'material') !== (r.materialId !== '') || typeof r.nameEmpty !== 'boolean') {
      throw new TypeError('Ожидание книги EstiMat: строка неверной формы')
    }
  }
}

// ── Проверка ─────────────────────────────────────────────────────────────────────────────────────────
const isZip = (b) => b instanceof Uint8Array && b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4

// Номер строки «КП» якоря: целое от 1 (число или строка из цифр).
function kpRowNumber(v) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && /^[1-9]\d{0,7}$/.test(v) ? Number(v) : NaN)
  return Number.isInteger(n) && n >= 1 && n <= MAX_SHEET_ROW ? n : null
}

// Наименования строк «КП» так, как их читает parseKpSheet (столбец наименования по detectKpColumns, clean()): row (1-based) → строка.
// Лист читается заново и только по требованию — когда строку якоря читатель кабинета не увидел.
function readKpNames(bytes, sheetName) {
  const wb = XLSX.read(bytes, { type: 'array', cellFormula: false, cellStyles: false, bookVBA: false, cellHTML: false, sheets: [sheetName] })
  const ws = wb.Sheets[sheetName]
  const det = ws ? detectKpColumns(ws) : null
  if (!det) return () => ''
  return (row) => {
    const cell = ws[XLSX.utils.encode_cell({ r: row - 1, c: det.columns.name })]
    return clean(cell ? (cell.v ?? '') : '')
  }
}

const sameSequence = (a, b) => a.length === b.length && a.every((v, i) => v === b[i])

// bytes — книга (Uint8Array), expected — результат estimatBookExpectation. Не бросает: любое исключение — verification_failed /
// exception. Сводка: { ok, code, details?, mismatch?, generation, revisionMatches, orderDiffers, empty, workPositions,
// materialPositions, structureRows, supplyPositions, invalidBidPositions, publicationError }; что не успели посчитать — null.
// empty — «кабинету нечего показать»: в якоре нет строки с наименованием (якорь пуст или все строки без наименования).
export function checkEstimatBook(bytes, expected) {
  const summary = {
    generation: null, revisionMatches: null, orderDiffers: null, empty: null,
    workPositions: null, materialPositions: null, structureRows: null, supplyPositions: null, invalidBidPositions: null,
    publicationError: null,
  }
  const failed = (kind, kpRow) => ({
    ok: false, code: 'verification_failed', mismatch: kpRow == null ? { kind } : { kind, kpRow }, ...summary,
  })
  try {
    return run(bytes, expected, summary, failed)
  } catch {
    return failed('exception')
  }
}

// Шаги 1–3: лист `_ESTIMAT` читается одним чтением — он даёт и якорь, и флаги видимости всех листов (Workbook.Sheets[].Hidden).
// Разбор — отдельной функцией: прочитанная книга (общая таблица строк, листы) недоступна после возврата и освобождается до работы
// читателей кабинета и снабжения. Возвращает { fail: { kind, kpRow? } } или { anchor: [{ kpRow, kind, itemId, nameEmpty }] };
// generation, revisionMatches и orderDiffers пишет в summary (они нужны журналу и при отказе).
function readAnchor(bytes, expected, summary) {
  let wb
  try {
    wb = XLSX.read(bytes, { type: 'array', sheets: [ESTIMAT_BOOK_ANCHOR_SHEET], cellFormula: false, cellStyles: false, bookVBA: false, cellHTML: false })
  } catch {
    return { fail: { kind: 'broken' } }
  }
  const fail = (kind, kpRow) => ({ fail: kpRow == null ? { kind } : { kind, kpRow } })
  const names = wb.SheetNames || []
  const hidden = new Map((wb.Workbook?.Sheets || []).map((s) => [s.name, Number(s.Hidden) || 0]))
  const found = findBidSheets(names.filter((n) => !hidden.get(n)))
  if (!found.main || !found.kp || !found.works || !found.materials) return fail('sheets')
  if (!names.includes(ESTIMAT_BOOK_ANCHOR_SHEET)) return fail('anchor_missing')
  if (!hidden.get(ESTIMAT_BOOK_ANCHOR_SHEET)) return fail('anchor_visible')

  const ws = wb.Sheets[ESTIMAT_BOOK_ANCHOR_SHEET]
  if (!ws) return fail('anchor_missing')
  // Ячейка по 0-based r, c; ошибка Excel и пустая ячейка — ''.
  const raw = (r, c) => {
    const cell = ws[XLSX.utils.encode_cell({ r, c })]
    return cell && cell.t !== 'e' ? (cell.v ?? '') : ''
  }
  if (raw(0, 0) !== ESTIMAT_BOOK_ANCHOR_MARKER || !ESTIMAT_BOOK_ANCHOR_HEADER.every((h, c) => raw(2, c) === h)) return fail('anchor_form')
  const version = raw(0, 1)
  if (version !== ESTIMAT_BOOK_ANCHOR_VERSION && version !== String(ESTIMAT_BOOK_ANCHOR_VERSION)) return fail('anchor_version')
  if (String(raw(1, 0)) !== expected.vorId) return fail('vor_id')
  const generation = raw(1, 2)
  summary.generation = Number.isInteger(generation) && generation >= 0 ? generation
    : (typeof generation === 'string' && /^\d{1,6}$/.test(generation) ? Number(generation) : null)
  // Id версии ВОР — только в журнал: contentToken версию не включает, «Обновить ВОР» меняет её без смены токена.
  summary.revisionMatches = String(raw(1, 1)) === expected.revisionId

  // Строки якоря: с 4-й до последней непустой (ячейки A–D).
  const range = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']) : null
  let last = 3
  for (let r = range ? range.e.r + 1 : 0; r >= 4; r--) {
    if ([0, 1, 2, 3].some((c) => raw(r - 1, c) !== '')) { last = r; break }
  }
  const wanted = new Map(expected.rows.map((r) => [keyOf(r.kind, r.itemId, r.materialId), r]))
  const seen = new Set()
  const anchor = []
  let prevRow = 0
  let work = null // последняя работа якоря: { itemId }
  for (let r = 4; r <= last; r++) {
    const kpRow = kpRowNumber(raw(r - 1, 0))
    const kind = raw(r - 1, 1)
    const itemId = raw(r - 1, 2)
    const materialId = raw(r - 1, 3)
    const idsOk = typeof kind === 'string' && (kind === 'work' || kind === 'material')
      && typeof itemId === 'string' && itemId.trim() !== ''
      && typeof materialId === 'string' && (kind === 'material' ? materialId.trim() !== '' : materialId === '')
    if (kpRow == null || !idsOk) return fail('anchor_row', kpRow ?? r)
    if (kpRow <= prevRow) return fail('row_order', kpRow)
    const key = keyOf(kind, itemId, materialId)
    if (seen.has(key)) return fail('duplicate', kpRow)
    const row = wanted.get(key)
    if (!row) return fail('unexpected_row', kpRow)
    seen.add(key)
    if (kind === 'work') {
      work = { itemId }
    } else if (!work || work.itemId !== itemId || kpRow !== prevRow + 1) {
      // Материал — сразу за своей работой или за предыдущим материалом той же работы, строкой «КП» подряд.
      return fail('material_orphan', kpRow)
    }
    anchor.push({ kpRow, kind, itemId, nameEmpty: row.nameEmpty })
    prevRow = kpRow
  }
  if (seen.size !== expected.rows.length) return fail('missing_row')
  summary.orderDiffers = !sameSequence(anchor.filter((a) => a.kind === 'work').map((a) => a.itemId),
    expected.rows.filter((r) => r.kind === 'work').map((r) => r.itemId))
  return { anchor }
}

function run(input, expected, summary, failed) {
  assertExpectation(expected)
  const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : input
  if (!isZip(bytes)) return failed('broken')
  const head = readAnchor(bytes, expected, summary)
  if (head.fail) return failed(head.fail.kind, head.fail.kpRow)
  const { anchor } = head
  const named = anchor.filter((a) => !a.nameEmpty) // строки с наименованием: их читатель обязан увидеть
  // Пустой состав — кабинету нечего показать: в якоре нет строк с наименованием (читатель на такой книге отвечает no_positions).
  const empty = named.length === 0
  summary.empty = empty

  // Шаг 5. Читатель кабинета — тот же вход, что у дочернего разбора кабинета (bidParseChild.js).
  const parsed = readBidFileBytes(bytes)
  if (parsed.error && !(empty && parsed.error === 'no_positions')) return failed('reader_error')
  const structure = parsed.structure || []
  const byRow = new Map(structure.map((s) => [s.row, s]))
  // Строки якоря, которую читатель не увидел: причина — наименование («Итого…», цифры, «наименование») либо строка обрыва таблицы.
  const unsupported = (kpRow, reason) => ({ ok: false, code: 'unsupported_content', details: { kpRow, reason }, ...summary })
  const missed = (a) => {
    const nameOf = parsed.sheets?.kp ? readKpNames(bytes, parsed.sheets.kp) : null
    if (nameOf) {
      // Первая же строка «Итого…» / «Всего…» после позиций обрывает таблицу (parseKpSheet): все строки якоря ниже не читаются.
      // Обрыв может дать и подпись раздела (категория, вид работ, местоположение — данные EstiMat), а не наименование самой
      // пропущенной строки, поэтому ищем её между последней прочитанной позицией и пропущенной строкой. До первой позиции
      // «Итого…» только пропускается — это причина самой строки.
      let lastPosition = 0
      for (const s of structure) if ((s.type === 'work' || s.type === 'material') && s.row > lastPosition) lastPosition = s.row
      if (lastPosition) {
        for (let r = lastPosition + 1; r <= a.kpRow; r++) if (kpSkipReason(nameOf(r)) === 'total_word') return unsupported(r, 'total_word')
      }
      const reason = kpSkipReason(nameOf(a.kpRow))
      if (reason) return unsupported(a.kpRow, reason)
    }
    return failed('reader_missed', a.kpRow)
  }
  for (const a of named) {
    const s = byRow.get(a.kpRow)
    if (!s) return missed(a)
    if (s.type === 'section') return failed('section_on_anchor', a.kpRow)
    if (s.type !== a.kind) return failed('reader_kind', a.kpRow)
  }
  if (structure.filter((s) => s.type === 'work' || s.type === 'material').length !== named.length) return failed('reader_count')

  // Шаг 6. Читатель снабжения — как настоящий импорт (supplyParseChild.js). Без материалов он отвечает ошибкой (empty): не сбой.
  const supply = parseVorFileBytes(bytes, null)
  const namedOf = (kind) => named.some((a) => a.kind === kind)
  if (supply.error && namedOf('material')) return failed('supply_error')
  const supplyPositions = supply.positions || []
  // Позиции цен берутся из списков «РАБОТЫ» / «МАТЕРИАЛЫ» (sources = 'sheet'); наименования списков с якорем не сопоставляются:
  // свод EstiMat (refNameKey) и ключи ОСП различаются.
  const works = parsed.works || []
  const materials = parsed.materials || []
  if ((namedOf('work') && !(works.length && parsed.sources?.work === 'sheet'))
      || (namedOf('material') && !(materials.length && parsed.sources?.material === 'sheet'))) return failed('list_missing')

  // Шаг 7. Сводка для estimatVorPublicationError — как в verifyEstimatVorBook.
  summary.workPositions = works.length
  summary.materialPositions = materials.length
  summary.structureRows = structure.length
  summary.supplyPositions = supplyPositions.length
  const invalidSupplyVolume = supplyPositions.some((p) => (p.units
    ? p.units.some((u) => !Number.isFinite(u.volume)) : !Number.isFinite(p.volume)))
  summary.invalidBidPositions = invalidSupplyVolume || works.some((p) => !estimatBidPositionFits(p))
    || materials.some((p) => !estimatBidPositionFits(p))
  summary.publicationError = estimatVorPublicationError({
    empty, byteLength: bytes.byteLength, workPositions: works.length, materialPositions: materials.length,
    structureRows: structure.length, supplyPositions: supplyPositions.length, invalidBidPositions: summary.invalidBidPositions,
  })
  return { ok: true, code: null, ...summary }
}

// ── Ответ процесса проверки ────────────────────────────────────────────────────────────────────────────
const isCount = (v) => Number.isSafeInteger(v) && v >= 0
const isRow = (v) => Number.isInteger(v) && v >= 1 && v <= MAX_SHEET_ROW
const SUMMARY_FIELDS = [
  ['generation', (v) => isCount(v), false],
  ['revisionMatches', (v) => typeof v === 'boolean', true],
  ['orderDiffers', (v) => typeof v === 'boolean', true],
  ['empty', (v) => typeof v === 'boolean', true],
  ['workPositions', isCount, true],
  ['materialPositions', isCount, true],
  ['structureRows', isCount, true],
  ['supplyPositions', isCount, true],
  ['invalidBidPositions', (v) => typeof v === 'boolean', true],
  ['publicationError', (v) => ESTIMAT_BOOK_PUBLICATION_ERRORS.includes(v), false],
]

// Ответ процесса (пришёл по IPC — доверять форме нельзя) → новый объект только из полей сводки с проверенными значениями; иначе null.
// Лишние поля, произвольные details и строковые номера не проходят. При ok: true все поля сводки обязательны (generation — целое или
// null, publicationError — из перечня или null, остальные — не null); при отказе недостающие поля — null.
export function normalizeEstimatBookCheck(out) {
  if (!out || typeof out !== 'object' || Array.isArray(out) || typeof out.ok !== 'boolean') return null
  const summary = {}
  for (const [field, valid, required] of SUMMARY_FIELDS) {
    const v = out[field] === undefined ? null : out[field]
    if (v === null ? (out.ok && (required || !Object.hasOwn(out, field))) : !valid(v)) return null
    summary[field] = v
  }
  if (out.ok) return out.code === null ? { ok: true, code: null, ...summary } : null
  if (out.code === 'unsupported_content') {
    const d = out.details
    if (!d || typeof d !== 'object' || !isRow(d.kpRow) || !ESTIMAT_BOOK_SKIP_REASONS.includes(d.reason)) return null
    return { ok: false, code: 'unsupported_content', details: { kpRow: d.kpRow, reason: d.reason }, ...summary }
  }
  if (out.code === 'verification_failed') {
    const m = out.mismatch
    if (!m || typeof m !== 'object' || !ESTIMAT_BOOK_MISMATCH_KINDS.includes(m.kind)) return null
    if (m.kpRow !== undefined && !isRow(m.kpRow)) return null
    return { ok: false, code: 'verification_failed', mismatch: m.kpRow === undefined ? { kind: m.kind } : { kind: m.kind, kpRow: m.kpRow }, ...summary }
  }
  return null
}
