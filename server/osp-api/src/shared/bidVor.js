// КОПИЯ src/utils/bidVor.js — не править здесь: правка в оригинале, затем node scripts/sync-osp-api-shared.mjs
// Файл ВОР тендера (из «ВОРов и РД») → позиции для расценки подрядчиком в кабинете (миграция 20261102).
//
// Книга, которую отдел рассылает подрядчикам: «Главный лист» (особые условия — показываются подрядчику; анкету
// отсюда не читаем — её поля ведёт администратор), «Материалы» и «Работы» — уникальные позиции с объёмом, где подрядчик ставит цену за
// единицу, и «КП» — полный ВОР: разделы, работы и материалы под ними; суммы листа «КП» считаются от цен листов
// «Материалы» и «Работы». Подрядчик лист «КП» не правит — на сайте он показывается для понимания структуры.
//
// Шапки ищутся по словам (как у расценки снабжением): «Наименование» + «Объём / Кол-во / Расход» (+ «Ед. изм.»);
// у «КП» — ещё «КОД». Нет отдельного листа «Материалы» или «Работы» — позиции этого вида складываются из «КП».
// Объём материала в «КП» — «Общий расход» (объём работы × коэффициент), работы — «Объём по виду работ».
// Заголовок, который начинается с «Коэф.» / «К-т» («Коэф. расхода по материалу» — в книге EstiMat колонка H, рядом с количеством материала
// в G «Объём по виду работ/ материалов»), — не расход, а отдельное поле factor: колонка попадает в columns (её результаты формул
// при заполнении остаются), но в разборе объёма не участвует. У материала книги EstiMat объём — всегда G; прежде такой заголовок
// принимался за «Общий расход», и в малой книге (меньше трёх материалов с обоими числами) объёмом материала становился
// коэффициент (1,05; 2). Книги отдела с «Общий расход» читаются как раньше; «Общий расход (с коэффициентом потерь)» — по-прежнему
// расход (заголовок не с «Коэф.» / «К-т»).
//
// Цена подрядчика одна на позицию тендера: вид (материал / работа) + наименование (normName) + ед. изм.
// (normUnit). Так же их хранит база (tender_bid_rates: kind, item_key, unit_key).
import * as XLSX from 'xlsx'
import { sheetPaths } from './xlsxXml.js'
import { validSectionLevel, sameBidPositions, bidPositions } from './bidPrice.js'
import { detectMaterialsColumns, parseMaterialsSheet, parseVolume } from './vorMaterialsSheet.js'
import { bidItemKey, bidUnitKey, bidKey, roundMoney2, lineTotal, priceStructure, sectionLevel, rateKey, BID_KINDS, BID_KIND_LABEL } from './bidPrice.js'

// Ключи, суммы и структура КП с ценами — в bidPrice.js (без библиотеки Excel: их берёт кабинет, не загружая разбор книги).
export { bidItemKey, bidUnitKey, bidKey, roundMoney2, lineTotal, priceStructure, sectionLevel, rateKey, BID_KINDS, BID_KIND_LABEL }



const norm = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim()
const READ_OPTIONS = { type: 'array', cellFormula: false, cellStyles: false, bookVBA: false, cellHTML: false }
// \b в JS — граница только латинских слов: для кириллицы — явная проверка, что дальше не буква.
const TOTAL_ROW = /^(итого|всего)(?![а-яё])/
// Столбец, который заполняет тот, кому разослали книгу: его не читаем ни как «Примечание» отдела, ни как перечень под таблицей.
const CONTRACTOR_COLUMN = /контрагент|подрядчик|претендент|участник|поставщик|исполнител/
// Предел длины того, что только показывается: книга — чужой файл, а всё это уходит в базу и на экран.
const WORK_TYPE_MAX = 200
const NOTE_MAX = 2000
const NOTES_TEXT_MAX = 1000
const cut = (text, max) => (text.length > max ? `${text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…` : text)

// ── Листы ────────────────────────────────────────────────────────────────────────────────────────────
export function findBidSheets(names) {
  const list = names || []
  const find = (re) => list.find((n) => re.test(norm(n))) || null
  return {
    materials: find(/^материал/),
    works: find(/^работ/),
    kp: find(/^кп(?![а-яё])/) || find(/^вор(?![а-яё])/),
    main: find(/^главн/),
  }
}

// ── Лист «КП»: структура ─────────────────────────────────────────────────────────────────────────────
function kpHeaderKind(text) {
  const t = norm(text)
  if (!t) return null
  if (/^№|п\/п/.test(t)) return { field: 'num', rank: 1 }
  if (/^код(?![а-яё])/.test(t)) return { field: 'code', rank: 1 }
  if (/наименован/.test(t)) return { field: 'name', rank: 1 }
  if (/^ед\.?(\s|$)|ед\.?\s*изм|единиц/.test(t)) return { field: 'unit', rank: 1 }
  if (/цена|стоимост|расценк|сумм/.test(t)) return null
  // «Коэф. расхода по материалу», «К-т расхода» — до «расход»: коэффициент не количество (см. шапку файла). Только заголовок,
  // начинающийся с «коэф» / «к-т»: «Общий расход с учётом коэф.» остаётся расходом, «Объём с коэф. запаса» — объёмом.
  if (/^(коэф|к-т)/.test(t)) return { field: 'factor', rank: 1 }
  if (/расход/.test(t)) return { field: 'consumption', rank: 1 }
  if (/объ[её]м|кол-?во|количеств/.test(t)) return { field: 'volume', rank: 1 }
  // Только для показа в «КП»: «Тип» и «Примечание» отдела («Примечание EstiMat», «Состав»). Примечание контрагента — не сюда.
  // Проверяются после объёма: «Примечание (объём по РД)» остаётся столбцом объёма, иначе у таких книг изменились бы объёмы.
  if (/^тип$/.test(t)) return { field: 'workType', rank: 1 }
  if (/^примечан/.test(t) && !CONTRACTOR_COLUMN.test(t)) return { field: 'note', rank: 1 }
  if (/^состав$/.test(t)) return { field: 'composition', rank: 1 }
  return null
}

const sheetRange = (ws) => (ws?.['!ref'] ? XLSX.utils.decode_range(ws['!ref']) : null)
const cellValue = (ws, r, c) => {
  if (c == null) return ''
  const cell = ws[XLSX.utils.encode_cell({ r, c })]
  return cell ? (cell.v ?? '') : ''
}

export const HEADER_SCAN_ROWS = 40

// Шапка «КП»: { headerRow (1-based), columns: { num, code, name, unit, volume, consumption, factor }, extra: { workType, note, composition } }
// | null. extra — колонки только для показа: заполнение книги (bidVorFill) их не касается, поэтому они не в columns.
// factor — колонка «Коэф. расхода»: в объёме не участвует, нужна, чтобы заполнение книги не трогало результаты её формул.
export function detectKpColumns(ws) {
  const range = sheetRange(ws)
  if (!range) return null
  const lastRow = Math.min(range.e.r, range.s.r + HEADER_SCAN_ROWS - 1)
  for (let r = range.s.r; r <= lastRow; r++) {
    const found = {}
    for (let c = range.s.c; c <= range.e.c; c++) {
      const kind = kpHeaderKind(cellValue(ws, r, c))
      if (kind && found[kind.field] == null) found[kind.field] = c
    }
    if (found.code != null && found.name != null && (found.volume != null || found.consumption != null)) {
      return {
        headerRow: r + 1,
        columns: {
          num: found.num ?? null, code: found.code, name: found.name, unit: found.unit ?? null,
          volume: found.volume ?? null, consumption: found.consumption ?? null, factor: found.factor ?? null,
        },
        extra: { workType: found.workType ?? null, note: found.note ?? null, composition: found.composition ?? null },
      }
    }
  }
  return null
}

// Код строки «КП»: работа («Р», «Р-…», «Работа», «раб.»), материал или оборудование («мат.», «Мат», «Обор.»).
export function kpRowKind(code) {
  const c = norm(code)
  if (!c) return null
  if (/^р(?![а-яё])|^раб/.test(c)) return 'work'
  if (/^мат|^обор/.test(c)) return 'material'
  return 'other'
}

const positive = (v) => (v != null && v > 0 ? v : null)

// «Общий расход» у материалов — коэффициент (1; 1,02; 1,2), а не количество: так в ВОР прежнего вида, где
// количество материала стоит в «Объёме». Признак — почти у всех материалов с обоими числами расход ≤ 3 и меньше объёма.
export function consumptionIsFactor(pairs) {
  const both = pairs.filter((p) => p.volume > 0 && p.consumption > 0)
  if (both.length < 3) return false
  const factors = both.filter((p) => p.consumption <= 3 && p.volume >= p.consumption).length
  return factors / both.length >= 0.8
}

// Почему строку «КП» с таким наименованием читатель пропускает: 'total_word' («Итого…», «Всего…»), 'digits_only' (строка
// номеров колонок под шапкой: 1 | 2 | 3 …), 'header_word' (повтор шапки — слово «наименование»); иначе null. name — уже
// очищенное clean() наименование. Это правила листа «КП»: по ним читает разбор «КП» и проверка книги EstiMat (отказ называет
// причину). У читателя списков «Материалы» / «Работы» свои копии тех же правил (vorMaterialsSheet.js, parseMaterialsSheet: «Итого»,
// цифры, повтор шапки, плюс правило раздела — нет ед. изм. и объёма): они не объединены, правка здесь списков не меняет.
export function kpSkipReason(name) {
  if (TOTAL_ROW.test(name.toLowerCase())) return 'total_word'
  if (/^\d+$/.test(name)) return 'digits_only'
  if (kpHeaderKind(name)?.field === 'name') return 'header_word'
  return null
}

// Строки «КП» по шапке: [{ type: 'section' | 'work' | 'material', num, code, name, unit, volume, row, factor?, workType?, note? }].
// factor («Коэф. расхода»), workType («Тип») и note («Примечание» отдела) — только непустые: они для показа, в расчёт не входят.
// Таблица кончается первой строкой «Итого / Всего» после позиций: дальше — условия и анкета, это не ВОР.
export function parseKpSheet(ws, det = detectKpColumns(ws)) {
  const range = sheetRange(ws)
  const out = { rows: [], skipped: 0, consumptionFactor: false }
  if (!range || !det) return out
  const col = det.columns
  const extra = det.extra || {}
  // Примечание — с переносами строк, как в книге.
  const lines = (r, c) => (c == null ? '' : String(cellValue(ws, r, c)).split(/\r?\n/).map(clean).filter(Boolean).join('\n'))
  const shownOnly = (r, type) => {
    const factor = type === 'material' ? positive(parseVolume(cellValue(ws, r, col.factor))) : null
    const workType = cut(clean(cellValue(ws, r, extra.workType)), WORK_TYPE_MAX)
    const note = cut([lines(r, extra.note), lines(r, extra.composition)].filter(Boolean).join('\n'), NOTE_MAX)
    return { ...(factor != null ? { factor } : {}), ...(workType ? { workType } : {}), ...(note ? { note } : {}) }
  }
  let items = 0
  const outline = ws['!outline']?.above && ws['!rows']
  const levels = []
  const levelAt = (r) => outline?.[r]?.level ?? 0
  for (let r = det.headerRow; r <= range.e.r; r++) {
    const name = clean(cellValue(ws, r, col.name))
    if (!name) {
      // Пустое место после подписанного закрывает его ветку, без выдуманной подписи.
      const level = levelAt(r)
      if (outline && levels.some((l) => l >= level) && levelAt(r + 1) > level && !cellValue(ws, r, col.code)) {
        while (levels.length && levels.at(-1) >= level) levels.pop()
        out.rows.push({ type: 'section', num: '', code: '', name: '', unit: '', volume: null, row: r + 1, sectionLevel: level })
      }
      continue
    }
    const skip = kpSkipReason(name)
    if (skip === 'total_word' && items > 0) break
    // «Итого» до позиций, строка номеров колонок под шапкой и повтор шапки — пропуск.
    if (skip) { out.skipped += 1; continue }
    const code = clean(cellValue(ws, r, col.code))
    const unit = clean(cellValue(ws, r, col.unit))
    const volume = parseVolume(cellValue(ws, r, col.volume))
    const consumption = parseVolume(cellValue(ws, r, col.consumption))
    const num = clean(cellValue(ws, r, col.num))
    let type = kpRowKind(code)
    if (type === 'other') { out.skipped += 1; continue }
    if (!type) {
      // Без кода: с ед. изм. и объёмом — материал (так в части ВОР записаны материалы), иначе раздел.
      type = unit && positive(consumption ?? volume) ? 'material' : 'section'
    }
    if (type === 'section') {
      const section = { type, num, code: '', name, unit: '', volume: null, row: r + 1 }
      // В OOXML уровень 0 обычно опущен. Применяем outline только для итогов сверху.
      const level = levelAt(r)
      if (outline && validSectionLevel(level) && (level > 0 || !num) && levelAt(r + 1) > level) {
        while (levels.length && levels.at(-1) >= level) levels.pop()
        levels.push(level)
        section.sectionLevel = level
      }
      out.rows.push(section)
      continue
    }
    out.rows.push({ type, num, code, name, unit, volume: type === 'work' ? (volume ?? consumption) : null, raw: { volume, consumption }, row: r + 1, ...shownOnly(r, type) })
    items += 1
  }
  const materials = out.rows.filter((r) => r.type === 'material')
  out.consumptionFactor = consumptionIsFactor(materials.map((r) => r.raw))
  for (const r of materials) {
    r.volume = out.consumptionFactor ? (r.raw.volume ?? null) : (positive(r.raw.consumption) ?? r.raw.volume)
    // ВОР прежнего вида: «Общий расход» и есть коэффициент.
    if (out.consumptionFactor && r.factor == null && positive(r.raw.consumption) != null) r.factor = r.raw.consumption
  }
  for (const r of out.rows) delete r.raw
  return out
}

// ── «Главный лист»: особые условия ───────────────────────────────────────────────────────────────────
// Блок «Особые условия, которые …» (ГУ 5 %, гарантия 60 мес., шаблон договора…): заголовок ищется по тексту, условия —
// строки под ним (первая непустая ячейка строки, от колонки заголовка вправо) до пустой строки, анкеты («Квалификационная
// и контактная информация») или сильного заголовка перечня примечаний. Анкету отсюда не читаем — её поля ведёт администратор.
const CONDITIONS_HEAD = /^особые\s+услови/
const NEXT_BLOCK = /квалификац|контактн[а-я]*\s+информац/
const NOTES_MUST = /должн[а-яё]*\s+быть\s+учт[её]н/
const NOTES_NAMED = /^примечания(\s+к\s+вор)?\s*:?$|^примечание(\s+к\s+вор)?\s*:$/
export const CONDITIONS_MAX = 30

// Сила строки как заголовка перечня. STRONG — «!!!!!! … должно быть учтено» или «Примечания» целой строкой: так перечень пишет
// отдел. WEAK — «… должно быть учтено:» без «!»: так может начинаться и обычное условие, поэтому условий она не обрывает и уступает
// сильному заголовку. 0 — не заголовок, в том числе «доставка должна быть учтена в цене».
const STRONG = 2
const WEAK = 1
function notesHead(text) {
  const t = text.toLowerCase()
  const bare = t.replace(/^!+\s*/, '')
  if (NOTES_NAMED.test(bare) || (bare !== t && NOTES_MUST.test(bare))) return STRONG
  return NOTES_MUST.test(t) && t.endsWith(':') ? WEAK : 0
}

// Первая непустая не числовая ячейка строки в колонках from…from+6, кроме skip.
function rowText(ws, range, r, from = range.s.c, skip) {
  for (let c = from; c <= Math.min(range.e.c, from + 6); c++) {
    if (skip?.has(c)) continue
    const v = clean(cellValue(ws, r, c))
    if (v && !/^\d+[.)]?$/.test(v)) return v
  }
  return ''
}

// → { list, rows, cut }: rows — строки (с 0), показанные условиями; cut — { row, textAt } заголовка перечня, на котором условия
// оборвались, иначе null.
function mainConditions(ws) {
  const out = { list: [], rows: new Set(), cut: null }
  const range = sheetRange(ws)
  if (!range) return out
  const lastRow = Math.min(range.e.r, range.s.r + 300)
  for (let r = range.s.r; r <= lastRow; r++) {
    for (let c = range.s.c; c <= Math.min(range.e.c, range.s.c + 30); c++) {
      if (!CONDITIONS_HEAD.test(norm(cellValue(ws, r, c)))) continue
      const textAt = (rr) => rowText(ws, range, rr, c)
      for (let rr = r + 1; rr <= Math.min(range.e.r, r + 100) && out.list.length < CONDITIONS_MAX; rr++) {
        const text = textAt(rr)
        if (!text) { if (out.list.length) break; continue }
        if (NEXT_BLOCK.test(text.toLowerCase())) break
        if (notesHead(text) === STRONG) { out.cut = { row: rr, textAt }; break }
        out.list.push(text)
        out.rows.add(rr)
      }
      return out
    }
  }
  return out
}

export const readMainConditions = (ws) => mainConditions(ws).list

// ── Примечания к ВОР ─────────────────────────────────────────────────────────────────────────────────
// Перечень под таблицей «КП» после «ИТОГО»: заголовок «!!!!!! В единичных расценках должно быть учтено:» (или «Примечания:») и пункты под
// ним; в книгах EstiMat он повторён внизу «Главного листа». Конец — анкета, особые условия или три пустые строки подряд.
// На «КП» перечень ищется только после последней позиции и без столбцов подрядчика: внутри таблицы те же слова — название раздела
// или замечание того, кто книгу заполнял.
// Не NEXT_BLOCK: «повышение квалификации персонала» — пункт перечня, а не заголовок анкеты.
const NOTES_END = /^квалификационн|^контактн[а-яё]*\s+информац/
// Строка «Итого / Всего» таблицы «КП». Уже TOTAL_ROW: пункт перечня «Всего три корпуса…» — не итог.
const TABLE_TOTAL = /^итого(?![а-яё])|^всего(?![а-яё])(\s*:?$|\s+(по|с|без)\s)/i
export const NOTES_MAX = 60

// Первый перечень с заголовком силы strength в строках from…to (с 0) → { title, items } | null. stop — строка, перед которой
// перечень кончается.
function findNotes(textAt, lastRow, { from, to = lastRow, strength, stop }) {
  for (let r = from; r <= to; r++) {
    const head = textAt(r)
    if (!head || notesHead(head) !== strength) continue
    const items = []
    let blank = 0
    for (let rr = r + 1; rr <= lastRow && items.length < NOTES_MAX && blank < 3; rr++) {
      const text = textAt(rr)
      if (!text) { blank += 1; continue }
      if (NOTES_END.test(text.toLowerCase()) || CONDITIONS_HEAD.test(norm(text)) || stop?.test(text)) break
      blank = 0
      items.push(cut(text, NOTES_TEXT_MAX))
    }
    if (items.length) return { title: cut(head.replace(/^!+\s*/, '').replace(/\s*:$/, ''), NOTES_TEXT_MAX), items }
  }
  return null
}

// Перечень листа: сильный заголовок, где бы он ни стоял, важнее слабого. skipRows — строки, которые не читаются.
export function readVorNotes(ws, { skipRows } = {}) {
  const range = sheetRange(ws)
  if (!range) return null
  const textAt = (r) => (skipRows?.has(r) ? '' : rowText(ws, range, r))
  const from = range.s.r
  return findNotes(textAt, range.e.r, { from, strength: STRONG }) || findNotes(textAt, range.e.r, { from, strength: WEAK })
}

// Перечень, на котором оборвались условия «Главного листа» (conditions — ответ mainConditions того же листа), — из тех же колонок.
function readCutNotes(ws, { cut: at }) {
  return at ? findNotes(at.textAt, sheetRange(ws).e.r, { from: at.row, to: at.row, strength: STRONG }) : null
}

// Перечень под таблицей «КП»; rows — строки, прочитанные parseKpSheet с этого листа. Таблица — до последней позиции: по кодам
// всего листа («Итого» бывает по разделам, и разбор на нём останавливается) и по разобранным строкам (материалы без кода).
function readKpNotes(ws, rows) {
  const det = ws && detectKpColumns(ws)
  const positions = rows.filter((r) => r.type !== 'section')
  if (!det || !positions.length) return null
  const range = sheetRange(ws)
  const { num, code, name } = det.columns
  const skip = new Set()
  for (let c = range.s.c; c <= range.e.c; c++) {
    if (![num, code, name].includes(c) && CONTRACTOR_COLUMN.test(norm(cellValue(ws, det.headerRow - 1, c)))) skip.add(c)
  }
  // Номер строки с 1 — он же индекс (с 0) первой строки после неё.
  let after = positions.at(-1).row
  for (let r = after; r <= range.e.r; r++) {
    const kind = kpRowKind(cellValue(ws, r, code))
    if ((kind === 'work' || kind === 'material') && clean(cellValue(ws, r, name))) after = r + 1
  }
  const textAt = (r) => rowText(ws, range, r, range.s.c, skip)
  let below = after
  for (let r = after; r <= range.e.r; r++) {
    if (TABLE_TOTAL.test(textAt(r)) || TABLE_TOTAL.test(clean(cellValue(ws, r, name)))) { below = r + 1; break }
  }
  const find = (from, strength, stop) => findNotes(textAt, range.e.r, { from, strength, stop })
  // Сильный заголовок — под «Итого», а нет там — и между последней позицией и «Итого» (такой перечень кончается на ней, под «Итого»
  // же пункт может начинаться этим словом); слабый — только под «Итого».
  return find(below, STRONG) || find(after, STRONG, TABLE_TOTAL) || find(below, WEAK)
}

// Номер пункта («1. », «1.1) ») у двух копий перечня может различаться.
const unnumbered = (item) => norm(item).replace(/^\d+(\.\d+)*[.)](?!\d)\s*/, '')

// Примечания книги. Есть перечень на «КП» — берётся он один: в книгах EstiMat перечень повторён на «Главном листе», и отдел,
// поправивший только копию «КП», показал бы и старую формулировку, и новую. Исключение — перечень, оборвавший условия: его пункты,
// которых нет в «КП», дописываются, чтобы обрезанное из условий не пропало. На «КП» перечня нет — берётся с «Главного листа»;
// показанное условиями в него не входит.
function bookNotes(kp, main, conditions) {
  const fromCut = main ? readCutNotes(main, conditions) : null
  if (!kp) return fromCut || (main ? readVorNotes(main, { skipRows: conditions.rows }) : null)
  if (!fromCut) return kp
  const seen = new Set(kp.items.map(unnumbered))
  const missing = fromCut.items.filter((item) => !seen.has(unnumbered(item)) && seen.add(unnumbered(item)))
  return { title: kp.title, items: [...kp.items, ...missing] }
}

// ── Позиции ──────────────────────────────────────────────────────────────────────────────────────────
// Строки одного вида → уникальные позиции { kind, key, itemKey, unitKey, name, unit, volume, rows }: тот же ключ —
// объёмы складываются.
export function buildBidPositions(kind, rows) {
  const map = new Map()
  for (const r of rows) {
    const name = clean(r.name)
    if (!name || !bidItemKey(name)) continue
    const unit = clean(r.unit)
    const key = bidKey(kind, name, unit)
    const p = map.get(key) || { kind, key, itemKey: bidItemKey(name), unitKey: bidUnitKey(unit), name, unit: unit || null, volume: null, rows: 0 }
    const v = r.volume == null || r.volume === '' ? null : Number(r.volume)
    if (v != null && Number.isFinite(v)) p.volume = Math.round(((p.volume ?? 0) + v) * 10000) / 10000
    p.rows += 1
    map.set(key, p)
  }
  return [...map.values()]
}

// Лист «Материалы» / «Работы» → строки { name, unit, volume } (шапка — как у расценки снабжением).
function readListSheet(ws) {
  const map = detectMaterialsColumns(ws)
  if (!map) return null
  return parseMaterialsSheet(ws, map).rows
}

// Проверяем именно связи видимых листов внешней v12, без чтения служебного якоря.
export const listTitles = { work: 'РАБОТЫ', material: 'МАТЕРИАЛЫ' }
export function hasBidListHeader(ws, kind) {
  return ws?.B2?.v === (kind === 'work' ? 'Наименование работ' : 'Наименование материала')
    && ws.C2?.v === 'Ед. изм.' && ws.D2?.v === 'Объем' && /^ЦЕНА руб/.test(ws.E2?.v)
    && /^ИТОГО, руб/.test(ws.F2?.v) && ws.G2?.v === 'Примечание от контрагента'
}

export function isExternalV12(wb, rows) {
  const kp = wb.Sheets.КП
  if (!kp || !wb.Sheets['Главный лист']?.B26?.v?.includes?.('НДС') ||
    !['№ п/п', 'КОД', 'Тип', 'Наименование затрат', 'Примечание (комментарии) от контрагента', 'Ед. изм.',
      'Объем по виду работ/ материалов', 'Коэф. расхода по материалу'].every((v, i) => cellValue(kp, 7, i) === v)
    || kp.O8?.v !== 'Примечание') return false
  for (const [kind, name] of Object.entries(listTitles)) {
    const ws = wb.Sheets[name]
    if (!hasBidListHeader(ws, kind)) return false
    const items = rows.filter((r) => r.type === kind)
    if (!items.length) continue
    const end = sheetRange(ws)?.e.r
    if (!end || end < 4 || ws['F' + (end + 1)]?.f !== `SUBTOTAL(9,F4:F${end})`) return false
    for (let i = 4; i <= end; i++) {
      const volume = ws['D' + i]?.f || ''
      if (!ws['B' + i]?.v || ws['E' + i]?.f || !volume.includes('КП!') ||
          !/^(SUMPRODUCT|SUM)\(/.test(volume) || !ws['F' + i]?.f) return false
    }
    for (const r of items) {
      const formula = kp[(kind === 'work' ? 'J' : 'I') + r.row]?.f || ''
      if (!/^(IFERROR\(LOOKUP|IF\(SUMPRODUCT)\(/.test(formula) ||
          !['B', 'E'].every((c) => formula.includes(`${name}!$${c}$4:$${c}$${end}`))) return false
    }
  }
  return true
}

export function kpPositions(structure) {
  return { materials: buildBidPositions('material', structure.filter((r) => r.type === 'material')),
    works: buildBidPositions('work', structure.filter((r) => r.type === 'work')) }
}

// Книга → { materials, works, structure, conditions, notes?, sheets: { materials, works, kp, main }, sources: { material, work } }
// | { error: 'broken' | 'no_positions', sheetNames }. sources — откуда взяты позиции вида: 'sheet' | 'kp'.
export function readBidWorkbook(wb, { legacy = false } = {}) {
  const names = wb?.SheetNames || []
  const sheets = findBidSheets(names)
  let kp = null
  let kpSheet = sheets.kp
  if (kpSheet && wb.Sheets[kpSheet]) kp = parseKpSheet(wb.Sheets[kpSheet])
  // Листа «КП» нет (или в нём нет шапки с «КОД») — первый лист с такой шапкой, кроме списков.
  if (!kp?.rows.length) {
    for (const n of names) {
      if (n === sheets.materials || n === sheets.works || n === sheets.main || !wb.Sheets[n]) continue
      const det = detectKpColumns(wb.Sheets[n])
      if (!det) continue
      const parsed = parseKpSheet(wb.Sheets[n], det)
      if (parsed.rows.some((r) => r.type !== 'section')) { kp = parsed; kpSheet = n; break }
    }
  }
  const structure = kp?.rows.length ? kp.rows : []
  const fromKp = (type) => structure.filter((r) => r.type === type)
  const sources = {}
  const list = (kind, sheetName, type) => {
    const rows = sheetName && wb.Sheets[sheetName] ? readListSheet(wb.Sheets[sheetName]) : null
    if (rows?.length) { sources[kind] = 'sheet'; return buildBidPositions(kind, rows) }
    const own = fromKp(type)
    sources[kind] = own.length ? 'kp' : null
    return buildBidPositions(kind, own)
  }
  const materials = list('material', sheets.materials, 'material')
  const works = list('work', sheets.works, 'work')
  if (!materials.length && !works.length) return { error: 'no_positions', sheetNames: names }
  const main = sheets.main ? wb.Sheets[sheets.main] : null
  const special = main ? mainConditions(main) : null
  const conditions = special?.list || []
  const notes = bookNotes(readKpNotes(wb.Sheets[kpSheet], structure), main, special)
  const parsed = { materials, works, structure, conditions, ...(notes ? { notes } : {}), sheets: { ...sheets, kp: kpSheet || null }, sources }
  if (!isExternalV12(wb, structure)) return parsed
  const canonical = kpPositions(structure)
  const collision = !sameBidPositions(bidPositions(parsed), bidPositions(canonical))
  const result = { ...parsed, v12: true, collision, listSources: sources }
  if (collision || legacy) return result
  return { ...result, ...canonical, sources: { material: materials.length ? 'kp' : null, work: works.length ? 'kp' : null } }
}

// bookSheets не возвращает Hidden. Не предполагаем видимость по имени даже у резервного листа.
export function visibleBidSheets(book) {
  const meta = book.Workbook?.Sheets
  return (book.SheetNames || []).filter((name, i) => meta?.[i]?.name === name && meta[i].Hidden === 0)
}

// SheetJS читает уровни с cellStyles, но не направление outline. В OOXML оно задано в sheetPr.
function outlineSheets(book, names) {
  const text = (path) => {
    const data = book.files?.[path]?.content
    return data && new TextDecoder().decode(data)
  }
  const paths = sheetPaths({ file: (path) => ({ asText: () => text(path) }) })
  return names.filter((name) => {
    const bytes = book.files?.[paths.get(name)]?.content
    return bytes && /<(?:\w+:)?outlinePr\b[^>]*\bsummaryBelow=["'](?:0|false)["']/.test(
      new TextDecoder().decode(bytes.subarray(0, 16384)))
  })
}

export function readBidFileBytes(bytes, options) {
  let names = []
  try {
    const meta = XLSX.read(bytes, { ...READ_OPTIONS, sheets: [], bookFiles: true })
    names = visibleBidSheets(meta)
    const s = findBidSheets(names)
    const wanted = s.kp ? [s.materials, s.works, s.kp, s.main].filter(Boolean) : names
    const outlined = outlineSheets(meta, s.kp ? [s.kp] : names)
    const plain = wanted.filter((name) => !outlined.includes(name))
    const readOptions = { ...READ_OPTIONS, cellFormula: true, sheetStubs: true }
    const sheets = plain.length ? XLSX.read(bytes, { ...readOptions, sheets: plain }).Sheets : {}
    if (outlined.length) {
      const styled = XLSX.read(bytes, { ...readOptions, sheets: outlined, cellStyles: true }).Sheets
      for (const name of outlined) {
        if (!styled[name]?.['!rows']?.some((row) => row?.level > 0)) continue
        styled[name]['!outline'] = { above: true }
      }
      Object.assign(sheets, styled)
    }
    return readBidWorkbook({ SheetNames: names, Sheets: sheets }, options)
  } catch (e) {
    return { error: 'broken', message: String(e?.message || e), sheetNames: names }
  }
}

// ── Несколько файлов ВОР тендера → одна расценка ────────────────────────────────────────────────────────
// files: [{ id, name, parsed }] (parsed — ответ readBidFileBytes без ошибки). Позиции с одним ключом из разных
// файлов — одна позиция (цена одна на тендер), объёмы складываются, docs — в каких ВОР встречается.
export function mergeBidFiles(files) {
  const byKey = new Map()
  for (const f of files) {
    for (const p of [...(f.parsed.materials || []), ...(f.parsed.works || [])]) {
      const cur = byKey.get(p.key)
      if (!cur) {
        byKey.set(p.key, { ...p, docs: [f.name], volumes: { [f.name]: p.volume } })
        continue
      }
      if (p.volume != null) cur.volume = Math.round(((cur.volume ?? 0) + p.volume) * 10000) / 10000
      if (!cur.docs.includes(f.name)) cur.docs.push(f.name)
      cur.volumes[f.name] = p.volume
    }
  }
  const all = [...byKey.values()]
  return {
    materials: all.filter((p) => p.kind === 'material'),
    works: all.filter((p) => p.kind === 'work'),
  }
}
