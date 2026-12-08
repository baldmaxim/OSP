// Вкладка «ГПР»: разбор источников графика ДГП и выгрузка шаблона Excel. Чистые функции без React и сети (работают в браузере и
// под node; проверяются tests/tender/gpr-model.test.mjs). Отпечаток (sha256) набора считает только база, здесь его нет.
//
// Три источника (окно «Добавить график ДГП» предлагает их в этом порядке):
//   1. MD документа карточки — parseGprMarkdown(text, { firstSheet });
//   2. HTML или JSON прототипа (baseline-data, original-pages) — parsePrototypeHtml(html), parsePrototypeJson(json);
//   3. Excel по шаблону — parseGprExcel(bytes, { objectId }) (objectId обязателен) и выгрузка действующей редакции exportGprExcel({ rows, passport }).
//
// Каждый разборщик возвращает один и тот же вид результата (не бросает исключений на содержимом файла):
//   { format: 'md'|'prototype'|'xlsx', ok, errors: [{ line, message }], warnings: [{ line, message }],
//     rows: [строка контракта gpr_import], meta: { project, contract_no, contract_date, revision_label },
//     milestones: [{ no, label, date }], source_lines: { '<строка MD>': 'текст' },
//     sheets: [{ page, filename, mime, data: Uint8Array }]  — листы подписанного приложения (HTML прототипа),
//     sheet_numbers: [номера листов строк], sheet_groups: число листов по разрывам (MD),
//     skipped_lines: [{ line, reason }] — строки таблицы MD, пропущенные с предупреждением (подписи, «Итого», колонтитулы),
//     passport: {...} | null, file_keys: { source_id: ID строки из файла } | null }.
// line в ошибках — номер строки MD, строки Excel либо порядковый номер строки в baseline-data; null — ошибка файла целиком.
// Строка контракта: { source_id, parent_source_id, sort_no, pos_no, code, work_type, name, start, end, sheet, md_line, md_text,
// name_clarified } — ровно эти поля.

import * as XLSX from 'xlsx'
import { GPR_MAX_ROWS, GPR_LIMITS, rowKind, needsClarification, parseRuDate, isoToDay, dayToIso, formatDateRu, startOf, endOf } from './gprModel.js'

export const GPR_SHEET_MAIN = 'График'
export const GPR_SHEET_PASSPORT = 'Паспорт'

// Столбцы листа «График» в порядке выгрузки; aliases — как их допускает чтение (после normHeader).
const COLUMNS = [
  { key: 'id', title: 'ID строки', width: 16, aliases: ['id строки', 'id', 'идентификатор строки'] },
  { key: 'parent', title: 'Родитель', width: 16, aliases: ['родитель', 'id родителя', 'родитель id'] },
  { key: 'pos_no', title: '№ п/п', width: 8, aliases: ['№ п п', '№ пп', 'п п', 'номер п п', '№'] },
  { key: 'code', title: 'Код', width: 16, aliases: ['код'] },
  { key: 'work_type', title: 'Вид работ', width: 14, aliases: ['вид работ'] },
  { key: 'name', title: 'Наименование', width: 70, aliases: ['наименование', 'наименование работ'] },
  { key: 'start', title: 'Начало', width: 12, aliases: ['начало', 'дата начала'] },
  { key: 'end', title: 'Окончание', width: 12, aliases: ['окончание', 'дата окончания'] },
  { key: 'sheet', title: 'Лист', width: 7, aliases: ['лист'] },
  { key: 'md_line', title: 'Строка MD', width: 10, aliases: ['строка md'] },
  { key: 'md_text', title: 'Текст строки MD', width: 40, aliases: ['текст строки md'], hidden: true },
]

const PASSPORT_LABELS = [
  { key: 'object_id', title: 'ID объекта', aliases: ['id объекта'] },
  { key: 'object_name', title: 'Название объекта', aliases: ['название объекта', 'объект'] },
  { key: 'contract_no', title: 'Номер ДГП', aliases: ['номер дгп', 'дгп'] },
  { key: 'revision_id', title: 'ID редакции', aliases: ['id редакции'] },
  { key: 'revision_no', title: 'Номер редакции', aliases: ['номер редакции'] },
  { key: 'fingerprint', title: 'Отпечаток выгрузки', aliases: ['отпечаток выгрузки', 'отпечаток'] },
]

const normHeader = (s) => String(s ?? '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}№]+/gu, ' ').trim()

// Ключ строки в пространстве портала (r<номер редакции>-<n>): файл с таким ID не может сам назначать ключи строк.
const PORTAL_KEY_RE = /^r\d+-/i

// Текстовые поля строки (№ п/п, код, вид работ, наименование) во всех источниках приводятся к одному виду: любые пробельные
// символы, в том числе переводы строк и «\r», — один пробел, края обрезаны. Иначе выгрузка в Excel меняла бы переводы строк
// («А\r\nБ» → «А\nБ»), а отпечаток базы берёт наименование как есть: неизменённая выгрузка потребовала бы основание ДС.
const cleanText = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()

// ———— Общее ————

function newResult(format) {
  return {
    format,
    ok: false,
    errors: [],
    warnings: [],
    rows: [],
    meta: { project: null, contract_no: null, contract_date: null, revision_label: null },
    milestones: [],
    source_lines: {},
    sheets: [],
    sheet_numbers: [],
    sheet_groups: 0,
    skipped_lines: [],
    passport: null,
    file_keys: null,
  }
}

function finish(res) {
  res.sheet_numbers = [...new Set(res.rows.map((r) => r.sheet).filter((s) => Number.isInteger(s)))].sort((a, b) => a - b)
  res.ok = res.errors.length === 0
  return res
}

const addError = (res, line, message) => res.errors.push({ line: line ?? null, message })
const addWarning = (res, line, message) => res.warnings.push({ line: line ?? null, message })

// Длина в символах (кодовых точках), как её считает база; строка короче предела по UTF-16 заведомо проходит.
const charLen = (s, max) => (s.length <= max ? s.length : Array.from(s).length)

// Проверки набора строк, общие для всех источников, — те же, что у gpr_import (пределы — GPR_LIMITS в gprModel.js): от 1 до
// GPR_MAX_ROWS строк; source_id без пробелов, уникальный, не длиннее предела; длины наименования, кода, № п/п, вида работ и текста
// строки MD; лист, строка MD и порядок — целые в пределах; даты календарные и в пределах 2000…2100; родители существуют, без
// циклов и не глубже предела. lineOf(row, index) — номер строки файла для сообщения.
function checkRows(res, lineOf) {
  const rows = res.rows
  const L = GPR_LIMITS
  if (!rows.length) addError(res, null, 'В файле нет строк графика')
  if (rows.length > GPR_MAX_ROWS) addError(res, null, `В файле больше ${GPR_MAX_ROWS} строк: столько за одну загрузку принять нельзя`)
  const byId = new Map()
  const tooLong = (r, i, label, value, max) => {
    if (typeof value === 'string' && charLen(value, max) > max) addError(res, lineOf(r, i), `«${label}» длиннее ${max} символов (${charLen(value, max)})`)
  }
  const outOfRange = (r, i, label, value, min, max) => {
    if (value != null && !(Number.isInteger(value) && value >= min && value <= max)) {
      addError(res, lineOf(r, i), `«${label}»: ${value} вне допустимых значений (целое от ${min} до ${max})`)
    }
  }
  rows.forEach((r, i) => {
    if (byId.has(r.source_id)) addError(res, lineOf(r, i), `Повторяющийся идентификатор строки «${r.source_id}»`)
    else byId.set(r.source_id, r)
    if (!r.source_id) addError(res, lineOf(r, i), 'У строки нет идентификатора')
    else if (/\s/.test(r.source_id)) addError(res, lineOf(r, i), `Идентификатор строки «${r.source_id}» не должен содержать пробелов`)
    else if (PORTAL_KEY_RE.test(r.source_id)) addError(res, lineOf(r, i), `Идентификатор строки «${r.source_id}» занят порталом (вид r<число>-…)`)
    tooLong(r, i, 'ID строки', r.source_id, L.sourceId)
    tooLong(r, i, 'Родитель', r.parent_source_id, L.sourceId)
    if (!r.name) addError(res, lineOf(r, i), 'Пустое наименование')
    tooLong(r, i, 'Наименование', r.name, L.name)
    tooLong(r, i, 'Код', r.code, L.code)
    tooLong(r, i, '№ п/п', r.pos_no, L.posNo)
    tooLong(r, i, 'Вид работ', r.work_type, L.workType)
    tooLong(r, i, 'Текст строки MD', r.md_text, L.mdText)
    outOfRange(r, i, 'Лист', r.sheet, 1, L.sheet)
    outOfRange(r, i, 'Строка MD', r.md_line, 1, L.mdLine)
    outOfRange(r, i, 'Порядок', r.sort_no, 1, L.sortNo)
    for (const [field, value] of [['начало', r.start], ['окончание', r.end]]) {
      if (value == null) continue
      if (Number.isNaN(isoToDay(value))) addError(res, lineOf(r, i), `Дата ${field} «${value}» не календарная`)
      else if (value < L.dateMin || value > L.dateMax) {
        addError(res, lineOf(r, i), `Дата ${field} ${formatDateRu(value)} вне допустимых лет (2000…2100)`)
      }
    }
  })
  rows.forEach((r, i) => {
    if (r.parent_source_id != null && !byId.has(r.parent_source_id)) {
      addError(res, lineOf(r, i), `Родитель «${r.parent_source_id}» не найден среди строк файла`)
    }
  })
  if (!res.errors.length) {
    for (const [i, r] of rows.entries()) {
      const seen = new Set([r.source_id])
      let depth = 1
      for (let p = r.parent_source_id; p != null; p = byId.get(p)?.parent_source_id) {
        if (seen.has(p)) { addError(res, lineOf(r, i), 'Родители строк образуют цикл'); break }
        seen.add(p)
        depth += 1
        if (depth > L.depth) { addError(res, lineOf(r, i), `Вложенность строк глубже ${L.depth} уровней`); break }
      }
    }
  }
}

// Сведения источника (не строки): номер и дата ДГП, основание, контрольные сроки, строки договора-основания — в пределах
// gpr_norm_source. Справочное (дата ДГП вне 2000…2100, слишком длинные основание и текст строки договора) обрезается или
// сбрасывается с предупреждением: окно загрузки подставит свои значения; остальное — ошибка.
function checkSource(res) {
  const L = GPR_LIMITS
  const clip = (text, max, what) => {
    if (charLen(text, max) <= max) return text
    addWarning(res, null, `${what} обрезан до ${max} символов`)
    return Array.from(text).slice(0, max).join('')
  }
  if (res.meta.contract_date && (res.meta.contract_date < L.dateMin || res.meta.contract_date > L.dateMax)) {
    addWarning(res, null, `Дата ДГП ${formatDateRu(res.meta.contract_date)} вне допустимых лет (2000…2100) и не используется: укажите её в окне загрузки`)
    res.meta.contract_date = null
  }
  if (res.meta.revision_label) res.meta.revision_label = clip(res.meta.revision_label, L.basisLabel, 'Основание редакции')
  if (res.milestones.length > L.milestones) addError(res, null, `Контрольных сроков больше ${L.milestones}`)
  for (const m of res.milestones) {
    if (charLen(m.no, L.milestoneNo) > L.milestoneNo) addError(res, null, `Номер контрольного срока «${m.no}» длиннее ${L.milestoneNo} символов`)
    if (charLen(m.label, L.milestoneLabel) > L.milestoneLabel) addError(res, null, `Подпись контрольного срока ${m.no} длиннее ${L.milestoneLabel} символов`)
    if (m.date < L.dateMin || m.date > L.dateMax) addError(res, null, `Дата контрольного срока ${m.no} вне допустимых лет (2000…2100)`)
  }
  const keys = Object.keys(res.source_lines)
  if (keys.length > L.sourceLines) addError(res, null, `Строк договора-основания больше ${L.sourceLines}`)
  for (const k of keys) {
    if (k.length > L.sourceLineKey) addError(res, null, `Номер строки договора «${k}» длиннее ${L.sourceLineKey} символов`)
    if (charLen(res.source_lines[k], L.sourceLineText) > L.sourceLineText) {
      res.source_lines[k] = Array.from(res.source_lines[k]).slice(0, L.sourceLineText).join('')
      addWarning(res, Number(k) || null, `Строка договора обрезана до ${L.sourceLineText} символов`)
    }
  }
  if (res.meta.contract_no && charLen(res.meta.contract_no, L.contractNo) > L.contractNo) addError(res, null, `Номер ДГП длиннее ${L.contractNo} символов`)
}

// ———— Сводка и сверка с объектом ————

// Сводка перед загрузкой: строк, вех, «Требует уточнения», листы, номер ДГП из файла.
export function summarizeParsed(parsed) {
  const kinds = { period: 0, milestone: 0, conflict: 0, undated: 0 }
  for (const r of parsed.rows) kinds[rowKind(r)] += 1
  return {
    total: parsed.rows.length,
    periods: kinds.period,
    milestones: kinds.milestone,
    conflicts: kinds.conflict,
    undated: kinds.undated,
    clarify: kinds.conflict + kinds.undated,
    clarifyRows: parsed.rows.filter(needsClarification).map((r) => r.source_id),
    sheets: parsed.sheet_numbers,
    sheetFiles: parsed.sheets.map((s) => s.page),
    contractNo: parsed.meta.contract_no,
    project: parsed.meta.project,
    errors: parsed.errors.length,
    warnings: parsed.warnings.length,
  }
}

const normId = (s) => String(s ?? '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, '')

// Сверка с карточкой: требуется ли подтверждение «Это график другого объекта?». Причины — если номер ДГП из файла не совпадает
// ни с одним номером ДГП из документов карточки или название проекта из файла не совпадает с названием карточки (после
// нормализации). Паспорт Excel с id этого объекта доказывает объект сам — сверка не нужна; паспорт ДРУГОГО объекта (или без id
// объекта, или при неизвестном объекте карточки) — жёсткий отказ reject, а не подтверждение. Пустое сравнение (в файле нет
// номера или названия, в карточке нет ДГП с номером) причиной не считается.
// opts: { objectId, objectName, contractNumbers: [номера ДГП документов карточки], contractNo: номер, введённый в окне }.
// Результат: { needsConfirm, reject, reasons: [текст] }.
export function checkAgainstObject(parsed, { objectId = null, objectName = '', contractNumbers = [], contractNo = null } = {}) {
  if (parsed.passport) {
    if (!objectId) return { needsConfirm: false, reject: true, reasons: ['Не указан объект карточки: паспорт файла нельзя сверить'] }
    if (parsed.passport.object_id !== objectId) {
      const who = parsed.passport.object_name ? ` «${parsed.passport.object_name}»` : ''
      return { needsConfirm: false, reject: true, reasons: [`Файл выгружен из графика другого объекта${who}. Выгрузите график этого объекта и загрузите его`] }
    }
    return { needsConfirm: false, reject: false, reasons: [] }
  }
  const reasons = []
  const fileNo = contractNo || parsed.meta.contract_no
  const known = (contractNumbers || []).map(normId).filter(Boolean)
  if (fileNo && known.length && !known.includes(normId(fileNo))) {
    reasons.push(`Номер ДГП в файле («${fileNo}») не совпадает с номерами ДГП в документах карточки`)
  }
  const project = parsed.meta.project
  if (project && objectName && normId(project) !== normId(objectName)) {
    reasons.push(`Название проекта в файле («${project}») не совпадает с названием карточки («${objectName}»)`)
  }
  return { needsConfirm: reasons.length > 0, reject: false, reasons }
}

// ———— Строки договора-основания, контрольные сроки ————

const RU_MONTHS = {
  января: 1, февраля: 2, марта: 3, апреля: 4, мая: 5, июня: 6, июля: 7, августа: 8, сентября: 9, октября: 10, ноября: 11, декабря: 12,
}

// «03 июля 2026 г.» → '2026-07-03'; иначе null.
export function parseRuLongDate(text) {
  const m = /^\s*[*#\s]*(\d{1,2})\s+([а-яё]+)\s+(\d{4})\s*г?\.?[*\s]*$/i.exec(String(text ?? ''))
  const month = m && RU_MONTHS[m[2].toLowerCase()]
  if (!month) return null
  const iso = `${m[3]}-${String(month).padStart(2, '0')}-${m[1].padStart(2, '0')}`
  return Number.isNaN(isoToDay(iso)) ? null : iso
}

const stripMark = (s) => String(s ?? '').replace(/<br\s*\/?>/gi, ' ').replace(/\*+/g, '').replace(/\s+/g, ' ').trim()

// Контрольные сроки ДГП — строки вида «| 3.2.N. | подпись | ДД.ММ.ГГГГ |» → [{ no, label, date }] в порядке пункта.
export function parseMilestoneLine(text) {
  const m = /^\s*\|\s*(3\.2\.\d+)\.?\s*\|(.*)\|\s*([\d.*\s]+?)\s*\|?\s*$/.exec(String(text ?? ''))
  if (!m) return null
  const date = parseRuDate(m[3])
  const label = stripMark(m[2])
  return date && label ? { no: m[1], label, date } : null
}

export function milestonesFromLines(entries) {
  const seen = new Set()
  const out = []
  for (const [, text] of entries) {
    const ms = parseMilestoneLine(text)
    if (ms && !seen.has(ms.no)) { seen.add(ms.no); out.push(ms) }
  }
  return out.sort((a, b) => Number(a.no.split('.')[2]) - Number(b.no.split('.')[2]))
}

const HEADING_RE = /^[#*\s]*график\s+строительных\s+работ[\s*:.]*$/i
const CONTRACT_HEAD_RE = /ДОГОВОР\s+ПОДРЯДА\s*№\s*([^\s|*#,;]+)/i
// Пункты договора-основания, которые показывает список «Основания»: 3.1–3.3 и 3.8 (абзацем или строкой таблицы).
const GROUND_RE = /^3\.(?:1|2|3|8)(?:\.\d+)*\.?(?:\s|\||$)/

// Из строк документа (пары [номер строки, текст], по возрастанию) выбирает строки договора-основания: шапку «ДОГОВОР ПОДРЯДА
// № …» и дату под ней, пункты 3.1–3.3 и 3.8 до заголовка графика, сам заголовок и примечание после таблицы (lastRowLine —
// номер последней строки графика; примечание — до трёх строк подряд после неё). Прочие строки (стороны, ФИО) не берём.
// Результат: { source_lines, contract_no, contract_date, headingLine }.
function pickGroundLines(entries, lastRowLine) {
  const picked = {}
  let contractNo = null
  let contractDate = null
  let headingLine = null
  let headLine = null
  for (const [no, text] of entries) {
    if (headingLine == null && HEADING_RE.test(text.trim()) && !text.trim().startsWith('|')) headingLine = no
  }
  for (const [no, text] of entries) {
    const m = headLine == null ? CONTRACT_HEAD_RE.exec(text) : null
    if (m) {
      headLine = no
      contractNo = m[1].replace(/[.,]+$/, '')
      picked[no] = text
      continue
    }
    if (headLine != null && contractDate == null && no > headLine && no <= headLine + 10) {
      const d = parseRuLongDate(text)
      if (d) { contractDate = d; picked[no] = text; continue }
    }
    const bare = text.replace(/^[\s|#*]+/, '')
    if ((headingLine == null || no < headingLine) && GROUND_RE.test(bare)) picked[no] = text
    else if (no === headingLine) picked[no] = text
  }
  if (lastRowLine != null) {
    // Примечание: первая непустая строка не дальше пяти строк от таблицы, следующие — вплотную (до трёх строк всего).
    let taken = 0
    let prevNo = lastRowLine
    for (const [no, text] of entries) {
      if (no <= lastRowLine) continue
      const t = text.trim()
      if (t.startsWith('|') || t.startsWith('#') || taken >= 3 || no - prevNo > (taken ? 2 : 5)) break
      picked[no] = text
      taken += 1
      prevNo = no
    }
  }
  return { source_lines: picked, contract_no: contractNo, contract_date: contractDate, headingLine }
}

// ———— MD ————

// Разбивает строку таблицы MD на ячейки: «\|» — не граница; крайние «|» отбрасываются. Строка таблицы — начинающаяся с «|»
// либо строка с тремя и более «|», у которой первая ячейка — № п/п вида 12 или 1.1 (OCR иногда теряет крайнюю черту; абзац
// «Примечание: сроки | указаны | в днях» таблицей не считается); иначе null.
function splitMdRow(line) {
  let s = line.trim()
  if (!s.startsWith('|')) {
    if ((s.match(/\|/g) || []).length < 3 || !POS_RE.test(stripMark(s.slice(0, s.indexOf('|'))))) return null
    s = `|${s}`
  }
  const cells = []
  let cur = ''
  for (let i = 1; i < s.length; i += 1) {
    const ch = s[i]
    if (ch === '\\' && s[i + 1] === '|') { cur += '|'; i += 1 } else if (ch === '|') { cells.push(cur.trim()); cur = '' } else cur += ch
  }
  if (cur.trim() !== '' || !s.endsWith('|')) cells.push(cur.trim())
  return cells
}

// Расстояние между строками графика в MD (в строках файла) больше этого — зона графика закончилась.
const MD_ZONE_GAP = 40

const POS_RE = /^\d+(?:\.\d+)*\.?$/
// Дата «ДД.ММ.ГГГГ» в начале ячейки (и несуществующая, вроде 31.02.2026: такая строка — работа с ошибкой даты, а не мусор).
const DATE_SHAPE_RE = /^\d{1,2}\.\d{1,2}\.\d{4}(?!\d)/
// Ячейка, где вместо пустого значения стоит прочерк («—», «–», «-»).
const DASH_RE = /^[—–−-]+$/
const cleanCell = (c) => { const t = stripMark(c); return DASH_RE.test(t) ? '' : t }
// Слова шапки таблицы: ячейки продолжения шапки состоят только из них.
const HEAD_WORD_RE = /^(?:№|№ ?п\/?п|п\/?п|вид(?: работ)?|код|шифр|наименование(?: работ)?|срок(?:и| выполнения)?|дата|начало(?: работ)?|окончание(?: работ)?|с|по|ед\.? ?изм\.?|единица измерения|объ[её]м|этап|раздел|ответственный|примечание)[.:]?$/
const TOTAL_RE = /^(?:итого|всего)\s*:?$/i
const TOTAL_PO_RE = /^(?:итого|всего)\s+по(?![\p{L}\p{N}])/iu

const normCell = (c) => stripMark(c).toLowerCase().replace(/ё/g, 'е')
// Подпись шапки: число ячеек и их нормализованные тексты.
const headerSig = (cells) => `${cells.length}\u0001${cells.map(normCell).join('\u0001')}`

// Шапка таблицы графика (П5): в строке есть «начал» и «окончан», нет дат, первая ячейка не № п/п вида 12 или 1.1.
function isHeaderLike(cells) {
  if (cells.length < 3) return false
  const cl = cells.map(cleanCell)
  const low = cl.join(' ').toLowerCase()
  return /начал/.test(low) && /окончан/.test(low) && !cl.some((c) => DATE_SHAPE_RE.test(c)) && !(cl[0] !== '' && POS_RE.test(cl[0]))
}

// Строка таблицы внутри зоны графика → её роль. Принципы (проверяются tests/tender/gpr-model.test.mjs):
//  П1  строка таблицы не пропадает молча: она либо служебная, либо шапка, либо работа (ошибка разбора — тоже след, с номером
//      строки), либо пропущена с предупреждением и причиной;
//  П3  от 5 ячеек и непустая ячейка наименования (третья с конца), не шапка — строка работы; без дат это «Требует уточнения»
//      (разделы без № и кода, коды без цифр, прочерки вместо пустых № и дат);
//  П4  № п/п вида 12 или 1.1 либо дата ДД.ММ.ГГГГ в любой ячейке при любом числе ячеек — работа: не разобралась (меньше 6 ячеек,
//      склеенные ячейки) — ошибка с номером строки;
//  П5  шапка — строка со словами «начал» и «окончан» без дат и № п/п; первая такая строка зоны — шапка зоны, следующие — шапка
//      только с той же подписью (число и тексты ячеек), иначе это обычная строка («Начало и окончание работ…» — работа);
//  П6  «Итого / Всего» — только если наименование или первая непустая ячейка целиком «Итого» / «Всего» (с двоеточием или
//      без) либо начинается с «Итого по» / «Всего по»; проверяется раньше № п/п.
// Виды: 'service' (разделитель, пустая строка, нумерация столбцов «| 1 | 2 | 3 |» — без следа), 'header' (шапка зоны),
// 'header-repeat' (повторная шапка с той же подписью), 'cont' (ячейки из слов шапки: продолжение шапки только вплотную к ней),
// 'work', 'total', 'skip' (с причиной reason). state.firstSig — подпись первой шапки зоны.
function classifyTableRow(cells, state) {
  const cl = cells.map(cleanCell)
  if (cells.map(stripMark).every((c) => c === '' || /^:?-{2,}:?$/.test(c)) || cl.every((c) => c === '')) return { kind: 'service' }
  const filled = cl.filter((c) => c !== '')
  if (filled.length >= 4 && filled.every((c) => /^\d+$/.test(c))) return { kind: 'service' }
  const n = cl.length
  const nameCell = n >= 5 ? cl[n - 3] : ''
  if ([filled[0], nameCell].some((c) => c && (TOTAL_RE.test(c) || TOTAL_PO_RE.test(c)))) return { kind: 'total', reason: 'строка «Итого / Всего» не входит в график' }
  if (isHeaderLike(cells)) {
    const sig = headerSig(cells)
    if (!state.firstSig) { state.firstSig = sig; return { kind: 'header' } }
    if (sig === state.firstSig) return { kind: 'header-repeat' }
  }
  if ((cl[0] !== '' && POS_RE.test(cl[0])) || cl.some((c) => DATE_SHAPE_RE.test(c))) return { kind: 'work' }
  if (n >= 5 && filled.every((c) => HEAD_WORD_RE.test(c.toLowerCase().replace(/ё/g, 'е')))) return { kind: 'cont', named: nameCell !== '' }
  if (n >= 5 && nameCell !== '') return { kind: 'work' }
  return {
    kind: 'skip',
    reason: n < 5 ? `ячеек: ${n}, для строки работы нужно не меньше 5` : 'нет наименования, № п/п и дат — не похоже на строку работы',
  }
}

// Зона графика после заголовка h. Результат: { rows, groups (номер листа по порядку у каждой строки), errs, warns, skipped }.
// Лист (П2) меняется на разрыве: между двумя разобранными строками стоит строка НЕ из таблицы (пустая, метка страницы, абзац,
// заголовок) либо повторная шапка с подписью первой шапки зоны. Никакая строка таблицы — разобранная, ошибочная, пропущенная,
// короткая, «Итого» — лист не начинает: одна плохая строка не сдвигает листы остальных.
// Зона заканчивается через MD_ZONE_GAP строк после последней строки работы либо на чужом заголовке «#…» (П7), если сразу за ним
// (через пустые строки и заголовки «График строительных работ») нет шапки с подписью первой шапки зоны. Продолжение шапки
// (многострочная шапка) признаётся только вплотную к шапке — до или после неё без строк работ между, иначе это обычная строка.
function scanScheduleZone(lines, h) {
  const recs = []
  const state = { firstSig: null }
  let last = h
  for (let n = h + 1; n <= lines.length; n += 1) {
    if (n - last > MD_ZONE_GAP) break
    const t = lines[n - 1]
    if (/^\s*#{1,6}\s/.test(t)) {
      if (!HEADING_RE.test(t.trim())) {
        let m = n + 1
        while (m <= lines.length && (lines[m - 1].trim() === '' || HEADING_RE.test(lines[m - 1].trim()))) m += 1
        const next = m <= lines.length ? splitMdRow(lines[m - 1]) : null
        if (!state.firstSig || !next || !isHeaderLike(next) || headerSig(next) !== state.firstSig) break
      }
      recs.push({ n, kind: 'text' })
      continue
    }
    const cells = splitMdRow(t)
    if (!cells) { recs.push({ n, kind: 'text' }); continue }
    const c = classifyTableRow(cells, state)
    recs.push({ n, ...c })
    if (c.kind === 'work' || c.kind === 'total') last = n
  }

  // Продолжение шапки — вплотную к шапке: идя от строки к шапке, можно проходить служебные и не табличные строки и другие
  // продолжения, но не строки работы.
  const isHead = (r) => r.kind === 'header' || r.kind === 'header-repeat'
  const passable = new Set(['service', 'text', 'cont'])
  recs.forEach((r, i) => {
    if (r.kind !== 'cont') return
    const reach = (step) => {
      for (let j = i + step; j >= 0 && j < recs.length; j += step) {
        if (isHead(recs[j])) return true
        if (!passable.has(recs[j].kind)) return false
      }
      return false
    }
    r.adjacent = reach(-1) || reach(1)
  })

  const rows = []
  const groups = []
  const errs = []
  const warns = []
  const skipped = []
  const skip = (n, reason) => { skipped.push({ line: n, reason }); warns.push({ line: n, message: `Строка таблицы пропущена: ${reason}` }) }
  let broken = false
  let group = 0
  for (const r of recs) {
    if (r.kind === 'text' || r.kind === 'header-repeat' || r.kind === 'header') { broken = true; continue }
    if (r.kind === 'service') continue
    if (r.kind === 'total' || r.kind === 'skip') { skip(r.n, r.reason); continue }
    if (r.kind === 'cont') {
      if (r.adjacent) continue
      if (!r.named) { skip(r.n, 'похоже на продолжение шапки, но шапки рядом нет'); continue }
    }
    const row = parseMdRow(lines[r.n - 1], r.n, errs)
    if (!row) continue
    if (rows.length && broken) group += 1
    rows.push(row)
    groups.push(group)
    broken = false
  }
  return { rows, groups, errs, warns, skipped }
}

// Родитель строки — ближайшая строка выше, чей код является началом кода строки ПО ЧАСТЯМ: за совпавшим началом в коде
// строки идёт «.» или «-» («05-10» относится к «05», а не к «05-1»; «09.04-00» — к «09.04.»). Точки в конце кода не в счёт.
// Строки без кода — вехи и разделы вроде «1.1» — родителя не получают.
function assignParentsByCode(rows) {
  const latest = new Map() // код без конечных точек → индекс последней строки с этим кодом
  rows.forEach((row, i) => {
    const code = row.code.replace(/\.+$/, '')
    let best = -1
    if (code) {
      for (let k = 1; k < code.length; k += 1) {
        if (code[k] !== '.' && code[k] !== '-') continue
        const at = latest.get(code.slice(0, k))
        if (at !== undefined && at > best) best = at
      }
    }
    row.parent_source_id = best >= 0 ? rows[best].source_id : null
    if (code) latest.set(code, i)
  })
}

// MD документа карточки. Таблица — после заголовка «График строительных работ», строки вида
// «| № п/п | вид работ | код | … | наименование | начало | окончание |» (шесть-семь столбцов: наименование и две даты — последние три;
// жирное наименование — укрупнённая строка, звёздочки убираются). source_id = «a3-<номер строки MD>» (с 1), md_line и md_text —
// номер и текст строки MD. Родители — по коду (assignParentsByCode).
//
// Листы. Настоящих меток страниц в MD нет (вид меток неизвестен), поэтому запасной путь: пользователь задаёт первый лист
// (firstSheet), новый лист начинается на РАЗРЫВЕ между соседними строками таблицы: внутри листа строки идут подряд (номера строк
// MD различаются на 1), а между листами лежат метка страницы и повторная шапка таблицы (в данных пилота — по 11 строк:
// 4606 → 4617, 4679 → 4690, 4741 → 4752, 4815 → 4826). Разрыв — это не просто пропуск номеров строк: между строками должна стоять
// строка НЕ из таблицы (пустая, метка страницы, заголовок) либо повторная шапка. Строка таблицы, которую не удалось разобрать
// (число ячеек вне 6…12, № п/п не вида «12» или «1.1», дата не ДД.ММ.ГГГГ), даёт ошибку с номером строки MD и лист не начинает.
// Без firstSheet лист строк null, а число листов по разрывам — в sheet_groups (окно подсказывает «найдено листов: N, укажите
// первый»). Ошибки — с номером строки MD.
export function parseGprMarkdown(text, { firstSheet = null } = {}) {
  const res = newResult('md')
  const lines = String(text ?? '').split(/\r\n|\n|\r/)
  const entries = lines.map((t, i) => [i + 1, t]).filter(([, t]) => t.trim() !== '')

  const headings = entries.filter(([, t]) => HEADING_RE.test(t.trim()) && !t.trim().startsWith('|')).map(([n]) => n)
  if (!headings.length) {
    addError(res, null, 'В файле нет заголовка «График строительных работ»')
    return finish(res)
  }

  const firstPage = Number.isInteger(Number(firstSheet)) && Number(firstSheet) > 0 ? Number(firstSheet) : null
  // Настоящая зона графика — первая, где разобраны строки без ошибок (перечень приложений тоже может содержать строку «График
  // строительных работ»); ошибки и предупреждения берутся только из выбранной зоны. Таких нет — первая зона со строками (с
  // ошибками дат), затем первая зона, где есть ошибки.
  let zone = null
  let weak = null
  let withErrors = null
  let heading = headings[0]
  const headingOf = new Map()
  for (const h of headings) {
    const got = scanScheduleZone(lines, h)
    headingOf.set(got, h)
    const bad = new Set(got.errs.map((e) => e.line))
    if (got.rows.some((r) => !bad.has(r.md_line))) { zone = got; break }
    if (!weak && got.rows.length) weak = got
    if (!withErrors && got.errs.length) withErrors = got
  }
  const chosen = zone || weak || withErrors
  if (chosen) heading = headingOf.get(chosen)
  const { rows, groups } = chosen || { rows: [], groups: [], errs: [], warns: [] }
  res.errors.push(...(chosen || { errs: [] }).errs)
  res.warnings.push(...(chosen || { warns: [] }).warns)
  res.skipped_lines = (chosen || { skipped: [] }).skipped
  if (!rows.length) {
    if (!chosen) addError(res, heading, 'После заголовка «График строительных работ» нет строк таблицы')
    return finish(res)
  }
  rows.forEach((row, i) => {
    row.sheet = firstPage ? firstPage + groups[i] : null
    row.sort_no = i + 1
  })
  const group = groups[groups.length - 1]
  res.sheet_groups = group + 1
  assignParentsByCode(rows)
  res.rows = rows
  checkRows(res, (r) => r.md_line)

  const picked = pickGroundLines(entries, rows[rows.length - 1].md_line)
  res.source_lines = picked.source_lines
  res.meta.contract_no = picked.contract_no
  res.meta.contract_date = picked.contract_date
  res.milestones = milestonesFromLines(entries)
  checkSource(res)
  if (!firstPage) addWarning(res, null, `Листы по разрывам строк: найдено ${group + 1}. Укажите номер первого листа`)
  return finish(res)
}

// Строка работы в таблице графика → строка контракта. Не удалось разобрать (число ячеек, № п/п) — null и ошибка в errs с номером
// строки MD; ошибка даты оставляет строку (дата null) и тоже даёт ошибку. Наименование и две даты — последние три ячейки;
// № п/п, вид работ и код — первые три. Прочерк вместо значения («—») — пустое значение.
function parseMdRow(line, lineNo, errs) {
  const fail = (message) => { errs.push({ line: lineNo, message }); return null }
  const cells = splitMdRow(line)
  if (cells.length < 6 || cells.length > 12) {
    return fail(`Строка таблицы не разобрана: ожидается от 6 до 12 ячеек («№ п/п», вид работ, код, наименование, начало, окончание), найдено ${cells.length}`)
  }
  const pos = cleanCell(cells[0])
  if (pos !== '' && !POS_RE.test(pos)) return fail(`Строка таблицы не разобрана: № п/п «${pos}» должен быть числом вида 12 или 1.1`)
  const n = cells.length
  const startText = cleanCell(cells[n - 2])
  const endText = cleanCell(cells[n - 1])
  const row = {
    source_id: `a3-${lineNo}`,
    parent_source_id: null,
    sort_no: 0,
    pos_no: pos,
    code: cleanCell(cells[2]),
    work_type: cleanCell(cells[1]),
    name: cleanCell(cells[n - 3]),
    start: null,
    end: null,
    sheet: null,
    md_line: lineNo,
    md_text: line.trim(),
    name_clarified: false,
  }
  for (const [field, value] of [['start', startText], ['end', endText]]) {
    if (!value) continue
    const iso = parseRuDate(value)
    if (iso) row[field] = iso
    else errs.push({ line: lineNo, message: `Дата «${value}» не распознана (ожидается ДД.ММ.ГГГГ)` })
  }
  return row
}

// ———— Прототип (HTML, JSON) ————

function extractScriptBlock(html, id) {
  const open = new RegExp(`<script\\b[^>]*\\bid\\s*=\\s*["']${id}["'][^>]*>`, 'i').exec(html)
  if (!open) return null
  const from = open.index + open[0].length
  const close = /<\/script/gi
  close.lastIndex = from
  const end = close.exec(html)
  return html.slice(from, end ? end.index : html.length).trim()
}

function base64ToBytes(b64) {
  const bin = atob(b64.replace(/\s+/g, ''))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i)
  return out
}

function sniffMime(bytes, declared) {
  if (bytes.length > 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return 'application/pdf'
  if (bytes.length > 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  return declared || 'application/octet-stream'
}

const MIME_EXT = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg' }

// original-pages: { "<лист>": "<base64 файла листа>" } (в данных пилота — PDF, по одному файлу на лист) → список файлов листов
// { page, filename, mime, data } по возрастанию листа; их загружают файлами объекта. Значение может быть и data-URI.
function parsePages(pages, res) {
  const out = []
  for (const [key, value] of Object.entries(pages || {})) {
    const page = Number(key)
    if (!Number.isInteger(page) || page < 1 || typeof value !== 'string') {
      addWarning(res, null, `Лист «${key}» пропущен: нет номера листа или данных`)
      continue
    }
    try {
      const uri = /^data:([^;,]*)(?:;base64)?,/.exec(value)
      const data = base64ToBytes(uri ? value.slice(uri[0].length) : value)
      const mime = sniffMime(data, uri?.[1])
      out.push({ page, filename: `ГПР, лист ${page}.${MIME_EXT[mime] || 'bin'}`, mime, data })
    } catch {
      addWarning(res, null, `Лист ${page} не удалось прочитать (повреждённые данные)`)
    }
  }
  return out.sort((a, b) => a.page - b.page)
}

// baseline-data прототипа → результат разбора. id → source_id, parentId → parent_source_id, no → pos_no, workType → work_type,
// page → sheet, line → md_line, mdSource → md_text, originalClarification → name_clarified; sort_no — порядок строк.
// Вид строки (kind) прототипа не берётся: его вычисляет rowKind по датам.
function fromBaseline(baseline, pages) {
  const res = newResult('prototype')
  if (!baseline || typeof baseline !== 'object' || !Array.isArray(baseline.works)) {
    addError(res, null, 'В данных нет списка строк «works» (ожидается baseline-data прототипа)')
    return finish(res)
  }
  const notObject = baseline.works.map((w, i) => (w && typeof w === 'object' && !Array.isArray(w) ? -1 : i)).filter((i) => i >= 0)
  if (notObject.length) {
    for (const i of notObject) addError(res, i + 1, 'Строка не является объектом (ожидается запись строки графика)')
    return finish(res)
  }
  res.rows = baseline.works.map((w, i) => ({
    source_id: String(w.id ?? ''),
    parent_source_id: w.parentId == null || w.parentId === '' ? null : String(w.parentId),
    sort_no: i + 1,
    pos_no: cleanText(w.no),
    code: cleanText(w.code),
    work_type: cleanText(w.workType),
    name: cleanText(w.name),
    start: w.start || null,
    end: w.end || null,
    sheet: Number.isInteger(w.page) ? w.page : null,
    md_line: Number.isInteger(w.line) ? w.line : null,
    md_text: typeof w.mdSource === 'string' ? w.mdSource : null,
    name_clarified: w.originalClarification === true,
  }))
  res.rows.forEach((r, i) => { if (!r.source_id) addError(res, i + 1, 'У строки нет идентификатора') })
  checkRows(res, (r, i) => i + 1)

  const lineEntries = Object.entries(baseline.sourceLines || {})
    .map(([n, t]) => [Number(n), String(t)])
    .filter(([n]) => Number.isInteger(n))
    .sort((a, b) => a[0] - b[0])
  const lastLine = res.rows.reduce((m, r) => (r.md_line != null && r.md_line > m ? r.md_line : m), 0) || null
  const picked = pickGroundLines(lineEntries, lastLine)
  res.source_lines = picked.source_lines
  res.milestones = milestonesFromLines(lineEntries)
  const revision = typeof baseline.revision === 'string' ? baseline.revision : null
  res.meta = {
    project: baseline.project ? String(baseline.project) : null,
    contract_no: baseline.contractNo ? String(baseline.contractNo) : picked.contract_no,
    contract_date: picked.contract_date,
    revision_label: revision,
  }
  if (!res.meta.contract_date && revision) res.meta.contract_date = parseRuDate((/\bот\s+(\d{1,2}\.\d{1,2}\.\d{4})/.exec(revision) || [])[1])
  checkSource(res)
  res.sheets = parsePages(pages, res)
  const have = new Set(res.sheets.map((s) => s.page))
  const used = [...new Set(res.rows.map((r) => r.sheet).filter((s) => s != null))].sort((a, b) => a - b)
  const absent = used.filter((s) => !have.has(s))
  if (res.sheets.length && absent.length) addWarning(res, null, `Нет файлов листов: ${absent.join(', ')}`)
  return finish(res)
}

// JSON-файл прототипа: объект baseline-data (текст или уже разобранный объект); листов в нём нет.
export function parsePrototypeJson(input) {
  let data = input
  if (typeof input === 'string') {
    try {
      data = JSON.parse(input)
    } catch {
      const res = newResult('prototype')
      addError(res, null, 'Файл не читается как JSON')
      return finish(res)
    }
  }
  return fromBaseline(data, null)
}

// HTML прототипа: блоки <script type="application/json" id="baseline-data"> и id="original-pages" разбираются строковым поиском
// (без DOMParser — работает и под node).
export function parsePrototypeHtml(html) {
  const text = String(html ?? '')
  const res = newResult('prototype')
  const baseText = extractScriptBlock(text, 'baseline-data')
  if (baseText == null) {
    addError(res, null, 'В HTML нет блока baseline-data: это не файл графика прототипа')
    return finish(res)
  }
  let baseline
  try {
    baseline = JSON.parse(baseText)
  } catch {
    addError(res, null, 'Блок baseline-data не читается как JSON')
    return finish(res)
  }
  let pages = null
  const pagesText = extractScriptBlock(text, 'original-pages')
  if (pagesText) {
    try {
      pages = JSON.parse(pagesText)
    } catch {
      const parsed = fromBaseline(baseline, null)
      addWarning(parsed, null, 'Блок original-pages не читается как JSON: листы не загружены')
      return parsed
    }
  }
  return fromBaseline(baseline, pages)
}

// ———— Excel ————

const EXCEL_EPOCH_SERIAL = 25569 // 1970-01-01 в серийных датах Excel
// Формат даты в выгрузке: «дд.мм.гггг»; точки экранированы, как их пишет сам Excel (без этого SheetJS не форматирует такие даты).
const DATE_FORMAT = 'dd\\.mm\\.yyyy'

// В книге с системой дат 1904 (Excel для Mac, старые книги) отсчёт серийных дат смещён на 1462 дня.
const EXCEL_1904_SHIFT = 1462

// Значение ячейки Excel → { iso } либо { error }. Читает серийные даты (число; date1904 — система дат книги), текст «ДД.ММ.ГГГГ»
// и «ГГГГ-ММ-ДД»; пусто — null.
function excelDate(v, date1904 = false) {
  if (v == null || v === '') return { iso: null }
  if (v instanceof Date) return { iso: dayToIso(Math.round(Date.UTC(v.getFullYear(), v.getMonth(), v.getDate()) / 86400000)) }
  if (typeof v === 'number') {
    const serial = date1904 ? v + EXCEL_1904_SHIFT : v
    if (serial >= 20000 && serial < 80000) return { iso: dayToIso(Math.floor(serial) - EXCEL_EPOCH_SERIAL) }
    return { error: true }
  }
  const s = String(v).trim()
  if (!s) return { iso: null }
  const ru = parseRuDate(s)
  if (ru) return { iso: ru }
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/.exec(s)
  if (m && !Number.isNaN(isoToDay(`${m[1]}-${m[2]}-${m[3]}`))) return { iso: `${m[1]}-${m[2]}-${m[3]}` }
  return { error: true }
}

const cellText = (v) => (v == null ? '' : typeof v === 'string' ? v.trim() : String(v))

function readPassport(wb) {
  const name = wb.SheetNames.find((n) => normHeader(n) === normHeader(GPR_SHEET_PASSPORT))
  if (!name) return null
  const aoa = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '' })
  const out = {}
  for (const line of aoa) {
    const label = normHeader(line[0])
    const def = PASSPORT_LABELS.find((p) => p.aliases.includes(label))
    if (def && out[def.key] === undefined) out[def.key] = cellText(line[1])
  }
  const passport = Object.fromEntries(PASSPORT_LABELS.map((p) => [p.key, out[p.key] || null]))
  return passport.object_id || passport.revision_id || passport.fingerprint ? passport : null
}

// Excel по шаблону: лист «График» (столбцы ID строки, Родитель, № п/п, Код, Вид работ, Наименование, Начало, Окончание, Лист,
// Строка MD, Текст строки MD) и необязательный лист «Паспорт». opts.objectId — id объекта карточки — ОБЯЗАТЕЛЕН: без него файл
// нельзя сверить с объектом, и разбор отказывает; паспорт другого объекта (или без id объекта) — тоже отказ с понятным текстом.
// Ошибки — с номером строки Excel. Повтор любого непустого ID строки (в том числе ключа портала вида «r2-5») — ошибка.
// source_id строки — её ID из файла; пустой ID, а также ключ портала вида «r<число>-…» (его назначает только база) заменяются
// сгенерированным «xl-<строка Excel>». Исходный ID каждой строки — в file_keys (ступень 0 сопоставления, если паспорт совпал).
export function parseGprExcel(bytes, { objectId = null } = {}) {
  const res = newResult('xlsx')
  if (!objectId) {
    addError(res, null, 'Не указан объект карточки: файл нельзя сверить с объектом')
    return finish(res)
  }
  let wb
  try {
    wb = XLSX.read(bytes, { type: 'array' })
  } catch {
    addError(res, null, 'Файл не читается как Excel (.xlsx)')
    return finish(res)
  }
  const passport = readPassport(wb)
  if (passport && !passport.object_id) {
    addError(res, null, 'В паспорте файла нет ID объекта: выгрузите график заново («Выгрузить в Excel»)')
    return finish(res)
  }
  if (passport && passport.object_id !== objectId) {
    const who = passport.object_name ? ` «${passport.object_name}»` : ''
    addError(res, null, `Файл выгружен из графика другого объекта${who}. Выгрузите график этого объекта и загрузите его`)
    return finish(res)
  }
  const date1904 = Boolean(wb.Workbook?.WBProps?.date1904)
  res.passport = passport
  res.meta.contract_no = passport?.contract_no || null
  res.meta.project = passport?.object_name || null

  const sheetName = wb.SheetNames.find((n) => normHeader(n) === normHeader(GPR_SHEET_MAIN))
    ?? (wb.SheetNames.length === 1 ? wb.SheetNames[0] : null)
  if (!sheetName) {
    addError(res, null, `В книге нет листа «${GPR_SHEET_MAIN}»`)
    return finish(res)
  }
  const ws = wb.Sheets[sheetName]
  const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' })
  const firstRow = (ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']).s.r : 0) + 1 // номер строки Excel у aoa[0]

  const cols = {}
  let headerAt = -1
  for (let i = 0; i < Math.min(aoa.length, 10) && headerAt < 0; i += 1) {
    const found = {}
    aoa[i].forEach((v, c) => {
      const label = normHeader(v)
      const def = COLUMNS.find((d) => d.aliases.includes(label))
      if (def && found[def.key] === undefined) found[def.key] = c
    })
    if (['name', 'start', 'end'].every((k) => found[k] !== undefined)) { headerAt = i; Object.assign(cols, found) }
  }
  if (headerAt < 0) {
    addError(res, null, 'Не найдены заголовки столбцов: нужны «Наименование», «Начало», «Окончание» (шаблон — «Выгрузить в Excel»)')
    return finish(res)
  }

  const rawIds = []
  const excelLines = []
  const raw = []
  for (let i = headerAt + 1; i < aoa.length; i += 1) {
    const line = aoa[i]
    const get = (key) => (cols[key] === undefined ? '' : line[cols[key]] ?? '')
    if (COLUMNS.every((d) => cellText(get(d.key)) === '')) continue
    const xlRow = firstRow + i
    raw.push({ xlRow, get })
    excelLines.push(xlRow)
    rawIds.push(cellText(get('id')))
  }

  const taken = new Set(rawIds.filter((id) => id && !PORTAL_KEY_RE.test(id)))
  const idMap = new Map() // ID из файла → source_id (первого вхождения)
  const firstLine = new Map() // ID из файла → строка Excel первого вхождения
  const rows = []
  const fileKeys = {}
  raw.forEach(({ xlRow, get }, k) => {
    const fileId = rawIds[k]
    const duplicate = Boolean(fileId) && firstLine.has(fileId)
    let sourceId = fileId
    if (!sourceId || PORTAL_KEY_RE.test(sourceId) || duplicate) {
      sourceId = `xl-${xlRow}`
      for (let n = 2; taken.has(sourceId); n += 1) sourceId = `xl-${xlRow}-${n}`
      taken.add(sourceId)
    }
    if (duplicate) {
      addError(res, xlRow, `Повторяющийся ID строки «${fileId}» (первый раз — в строке ${firstLine.get(fileId)}); ID должен быть уникальным`)
    } else if (fileId) {
      firstLine.set(fileId, xlRow)
      idMap.set(fileId, sourceId)
      fileKeys[sourceId] = fileId
    }
    const row = {
      source_id: sourceId,
      parent_source_id: null,
      sort_no: k + 1,
      pos_no: cleanText(get('pos_no')),
      code: cleanText(get('code')),
      work_type: cleanText(get('work_type')),
      name: cleanText(get('name')),
      start: null,
      end: null,
      sheet: null,
      md_line: null,
      md_text: cellText(get('md_text')) || null,
      name_clarified: false,
    }
    for (const [field, label] of [['start', 'начала'], ['end', 'окончания']]) {
      const d = excelDate(get(field), date1904)
      if (d.error) addError(res, xlRow, `Дата ${label} «${cellText(get(field))}» не распознана (ожидается ДД.ММ.ГГГГ)`)
      else row[field] = d.iso
    }
    for (const [field, label] of [['sheet', 'Лист'], ['md_line', 'Строка MD']]) {
      const v = cellText(get(field))
      if (!v) continue
      const num = Number(v)
      if (Number.isInteger(num) && num > 0) row[field] = num
      else addError(res, xlRow, `«${label}»: «${v}» — не целое положительное число`)
    }
    rows.push(row)
  })
  raw.forEach(({ xlRow, get }, k) => {
    const parent = cellText(get('parent'))
    if (!parent) return
    if (!idMap.has(parent)) addError(res, xlRow, `Родитель «${parent}» не найден среди ID строк файла`)
    else rows[k].parent_source_id = idMap.get(parent)
  })
  res.rows = rows
  res.file_keys = fileKeys
  checkRows(res, (r, i) => excelLines[i])
  checkSource(res)
  return finish(res)
}

// Выгрузка действующей редакции в шаблон Excel. rows — строки БД (row_key, parent_key, pos_no, code, work_type, name, start|
// start_date, end|end_date, sheet, md_line, md_text, sort_no; функция сама сортирует их по sort_no); passport — { object_id, object_name, contract_no,
// revision_id, revision_no, fingerprint }. Даты пишутся серийными числами с форматом «дд.мм.гггг» (без часовых поясов), чтение
// возвращает те же даты. Столбец «Текст строки MD» скрыт. Результат — байты книги .xlsx (Uint8Array).
export function exportGprExcel({ rows: given, passport = null }) {
  // Порядок выгрузки — sort_no (порядок строк в файле определяет отпечаток набора), а не порядок, в котором строки пришли.
  const rows = [...(given || [])].map((r, i) => [r, i]).sort((a, b) => (a[0].sort_no ?? 0) - (b[0].sort_no ?? 0) || a[1] - b[1]).map(([r]) => r)
  const aoa = [COLUMNS.map((c) => c.title)]
  for (const r of rows) {
    aoa.push([
      r.row_key ?? r.source_id ?? '', r.parent_key ?? r.parent_source_id ?? '', r.pos_no ?? '', r.code ?? '', r.work_type ?? '', r.name ?? '',
      null, null, r.sheet ?? '', r.md_line ?? '', r.md_text ?? '',
    ])
  }
  const ws = XLSX.utils.aoa_to_sheet(aoa)
  const colStart = COLUMNS.findIndex((c) => c.key === 'start')
  const colEnd = COLUMNS.findIndex((c) => c.key === 'end')
  rows.forEach((r, i) => {
    for (const [col, iso] of [[colStart, startOf(r)], [colEnd, endOf(r)]]) {
      if (iso) ws[XLSX.utils.encode_cell({ r: i + 1, c: col })] = { t: 'n', v: isoToDay(iso) + EXCEL_EPOCH_SERIAL, z: DATE_FORMAT }
    }
  })
  ws['!cols'] = COLUMNS.map((c) => ({ wch: c.width, hidden: Boolean(c.hidden) }))
  ws['!autofilter'] = { ref: ws['!ref'] }
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, GPR_SHEET_MAIN)
  const p = passport || {}
  const pass = [['Поле', 'Значение'], ...PASSPORT_LABELS.map((d) => [d.title, p[d.key] == null ? '' : String(p[d.key])])]
  const wsp = XLSX.utils.aoa_to_sheet(pass)
  wsp['!cols'] = [{ wch: 24 }, { wch: 60 }]
  XLSX.utils.book_append_sheet(wb, wsp, GPR_SHEET_PASSPORT)
  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }))
}

// ———— Вспомогательное для окна загрузки ————

// Источник по имени файла: 'md' | 'prototype-html' | 'prototype-json' | 'xlsx' | null.
export function detectGprSource(fileName) {
  const ext = /\.([a-z0-9]+)$/i.exec(String(fileName || '').trim())?.[1]?.toLowerCase()
  if (ext === 'md' || ext === 'markdown' || ext === 'txt') return 'md'
  if (ext === 'html' || ext === 'htm') return 'prototype-html'
  if (ext === 'json') return 'prototype-json'
  if (ext === 'xlsx' || ext === 'xlsm') return 'xlsx'
  return null
}

// p_source для gpr_import (контракт этапов 2 и 3а). opts: { title, contractNo, contractDate, basisLabel, sourceDocumentId,
// sheetMode: 'document'|'offset', firstPage, sheets: [{ page, s3_document_id }] } — значения окна переопределяют файл.
export function buildSourcePayload(parsed, opts = {}) {
  const L = GPR_LIMITS
  const no = opts.contractNo ?? parsed.meta.contract_no ?? null
  const date = opts.contractDate ?? parsed.meta.contract_date ?? null
  const title = opts.title ?? `График строительных работ${no ? ` к ДГП № ${no}` : ''}${date ? ` от ${formatDateRu(date)}` : ''}`
  const clip = (text, max) => (typeof text === 'string' && charLen(text, max) > max ? Array.from(text).slice(0, max).join('') : text)
  return {
    title: clip(title, L.title),
    contract_no: clip(no, L.contractNo),
    contract_date: date,
    basis_label: clip(opts.basisLabel ?? parsed.meta.revision_label ?? null, L.basisLabel),
    format: parsed.format,
    source_document_id: opts.sourceDocumentId ?? null,
    sheet_mode: opts.sheetMode ?? 'document',
    first_page: opts.firstPage ?? null,
    sheets: opts.sheets ?? [],
    milestones: parsed.milestones,
    source_lines: parsed.source_lines,
    passport: parsed.passport
      ? { object_id: parsed.passport.object_id, revision_id: parsed.passport.revision_id, fingerprint: parsed.passport.fingerprint }
      : null,
  }
}

// Строки для p_rows: ровно поля контракта, в порядке файла.
export function toRowsPayload(parsed) {
  return parsed.rows.map((r) => ({
    source_id: r.source_id,
    parent_source_id: r.parent_source_id,
    sort_no: r.sort_no,
    pos_no: r.pos_no,
    code: r.code,
    work_type: r.work_type,
    name: r.name,
    start: r.start,
    end: r.end,
    sheet: r.sheet,
    md_line: r.md_line,
    md_text: r.md_text,
    name_clarified: r.name_clarified,
  }))
}

