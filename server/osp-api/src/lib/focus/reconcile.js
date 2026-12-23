// Сверка строк выгрузки «Контур.Фокус» с реестром контрагентов и решение по актуальности отчёта (план этапа 2, §4 пп. 3–4).
// Чистые функции: без БД, сети и часов. Карточки приходят готовым списком (их читает хранилище очереди, focusImportStore.js),
// результат — решения по строкам: что записать, что не изменилось и что пропущено с машинным кодом причины.
//
//   reconcileRows({ rows, reportDate, cards, jobId, fileName, sheet, kind })
//     → { updates, detailsOnly, gaps, unchanged, skips, counts }
//   rows       — строки результата parseFocusWorkbook (row, inn, kpp, ogrn, fullName, values, errors; present — пути полей стандартного блока,
//                что есть в файле (нет — есть все); details — расширенные сведения строки, может отсутствовать; warnings — замечания разбора
//                второстепенных полей реестра, строку НЕ пропускают);
//   reportDate — дата выгрузки «ГГГГ-ММ-ДД»;
//   kind       — вид выгрузки: 'registry' (по умолчанию) или 'company' (parseFocusWorkbook.kind);
//   cards      — неудалённые карточки, найденные по ИНН файла: { id, inn, kpp, ogrn, fullName, focusReportDate, focusData, focusDetails }; focusData —
//                сохранённый блок отчёта (для переноса полей, которых в файле нет, и сравнения содержания той же даты). focusDetails — сохранённые
//                расширенные сведения (объект либо null/нет): у детальной выгрузки — прежняя часть карточки компании (ключ registry не нужен),
//                у реестровой — только { registry: { reportDate, … } }, где остальное содержимое части нужно лишь при той же дате;
//   updates    — [{ row, cardId, ogrn, fullName, focusData, focusDetails }] — значения, которые станут значениями карточки (focusData с
//                source.jobId). focusDetails — часть расширенных сведений этой выгрузки с reportDate либо null (колонку не менять): у
//                детальной — часть карточки компании целиком (после слияния с прежней), у реестровой — часть ключа registry;
//   detailsOnly — [{ row, cardId, focusDetails }] — карточки, у которых пишутся ТОЛЬКО расширенные сведения: стандартный блок строки не попал
//                в updates (report_older, unchanged, same_date_conflict), а часть файла новее сохранённой или иная при той же дате.
//                Строка при этом остаётся в unchanged или в skips по решению о стандартном блоке;
//   gaps       — [{ row, cardId, focusData, ogrn, fullName }] — карточки, где выгрузка другого вида, не заменившая блок, дописывает в него
//                пустое (см. правила); дата отчёта и время загрузки карточки не меняются; ogrn и fullName null — не менять;
//   unchanged  — число строк, где та же дата и то же содержание стандартного блока (запись отчёта не нужна);
//   skips      — [{ row, code, field }] — причины пропуска; у строки их может быть несколько (по одной на причину);
//   counts     — { rows, updated, unchanged, skippedRows, byCode } и, только если не ноль, detailsUpdated (карточки без замены отчёта, которым
//                дописаны сведения и (или) пустые поля блока) и warned (карточки, записанные — целиком или частично — с замечаниями разбора:
//                у реестра row.warnings, у карточки компании row.details.warnings).
//
// Правила:
//   • ИНН строки уже проверен разбором; здесь он проверяется ещё раз (10/12 цифр и контрольные цифры, isValidInn);
//   • дубли ИНН считаются по всему файлу ДО исключения строк с прочими ошибками: обе строки пары получают inn_duplicate; строка с
//     потерянным нулём (inn_digits_lost) дублирует годную, если их цифры совпадают с точностью до ведущих нулей;
//   • карточка — по ТОЧНОМУ ИНН (без пробельных знаков): ровно одна строка файла и ровно одна карточка. Исторические формы
//     (ИНН без ведущего нуля, с КПП через «/», несколько ИНН в одной ячейке — SAME_INN из lib/auth/signup.js) только
//     признак неоднозначности, но не основание для записи;
//   • КПП и ОГРН/ОГРНИП, заполненные с обеих сторон, должны совпасть; пустой ОГРН карточки заполняется значением файла;
//     полное наименование (столбец E) обновляется при непустом значении;
//   • выгрузка обновляет только то, что в ней есть (mergeFocusData): поля, которых в файле нет (row.present), берутся из прежнего блока —
//     так и до записи, и до сравнения той же даты. Связанные поля (FOCUS_BLOCK_GROUPS) — только группой; у каждого перенесённого поля
//     своя дата и вид выгрузки происхождения (source.kept);
//   • актуальность: более ранняя дата — пропуск; та же дата — сравнение содержания (comparableFocusData): равно — unchanged,
//     иначе same_date_conflict; более свежая или первая — замена блока (поля файла, в том числе пустые, и перенесённые);
//   • правило одной даты для видов выгрузки (детальная полнее реестровой): при той же дате детальная поверх реестровой — замена
//     (updated), реестровая поверх детальной — unchanged, детальная поверх детальной и реестровая поверх реестровой — по содержанию, как
//     выше. Вид сохранённого отчёта — source.kind (нет ключа — 'registry'). Новее и старше решает только дата;
//   • выгрузка другого вида, не заменившая блок, дописывает в него только то, чего не было в файле блока (gaps: fillFocusGaps, пустые ОГРН и
//     полное наименование) — итог не зависит от порядка загрузки двух выгрузок. Перенесённое поле переписывается, только если дата файла
//     не раньше даты этого поля;
//   • расширенные сведения (focus_details) — две части со СВОИМИ датами: карточка компании (reportDate на верхнем уровне) и реестр
//     (registry.reportDate). Выгрузка пишет только свою часть: если части нет, она старше даты файла, либо дата та же, а содержание
//     после слияния иное; часть новее файла и то же содержание той же даты не трогаются. Это решение не зависит от решения о стандартном
//     блоке: блок по правилам выше не записывается — сведения всё равно пишутся отдельно (detailsOnly). Прочие причины пропуска (нет
//     карточки, неоднозначность, расхождение КПП/ОГРН, ошибки строки) сведений не пишут.
//   • слияние части карточки компании (mergeCompanyDetails): ключи листов, которых в новом файле нет (и роли арбитража), берутся из
//     прежней части, ключи «Сводки» заменяются целиком. Слияние части реестра (mergeRegistryPart, так же сливает SQL хранилища,
//     focusImportStore.js) — неглубокое: ключи столбцов, которых в файле нет, остаются прежними вместе с отметками усечения, а их дата —
//     в keptDates[ключ] (дата ключа = keptDates[ключ] ?? reportDate);
//   • слитая часть компании держится в том же пределе, что и у разбора (DETAILS_LIMITS.totalBytes): перенесённое вместе с новым могло бы не
//     пройти CHECK базы. Укладывает та же fitDetails (companyCells.js): инстанции и аннотации самых старых дел (truncated.caseTexts), затем
//     самые длинные тексты листов (truncated.strings), затем сами самые старые дела (truncated['arbitration.<роль>']), а при слиянии — ещё и
//     самые объёмные списки, так что результат слияния всегда в пределе.
import { isValidInn } from '../../shared/contractorSignupRules.js'
import { REPORT_DATE_SLACK, fitDetails, jsonbTextBytes } from './companyCells.js'
import { buildFocusData, comparableFocusData, comparableFocusDetails, fillFocusGaps, mergeFocusData, sourceKind } from './focusData.js'
import { DETAILS_LIMITS } from './limits.js'

// Причины пропуска, которые называет эта сверка. Остальные коды строки приходят из разбора (<поле>_invalid, <поле>_digits_lost,
// inn_missing, formula_cell, cell_error) и передаются как есть, с полем файла.
export const FOCUS_SKIP_CODES = Object.freeze([
  'inn_duplicate', // тот же ИНН в нескольких строках файла
  'card_not_found', // в реестре нет неудалённой карточки с таким ИНН
  'card_historical_form', // точной карточки нет, ИНН найден только в исторической записи (без нуля, с КПП, среди нескольких)
  'card_ambiguous', // несколько карточек с точным ИНН, либо кроме точной есть карточка с этим ИНН в исторической форме
  'kpp_mismatch', // КПП файла и карточки заполнены и различаются
  'ogrn_mismatch', // ОГРН/ОГРНИП файла и карточки заполнены и различаются
  'report_older', // в карточке отчёт с более поздней датой
  'same_date_conflict', // в карточке отчёт той же даты, но другого содержания
])

// Пробельные знаки — как \s в JavaScript и как в триггере инвалидации базы (20270330): в ИНН, КПП и ОГРН их нет.
const stripSpaces = (v) => String(v ?? '').replace(/\s+/g, '')
const emptyToNull = (s) => (s === '' ? null : s)
export const normalizeInn = (v) => emptyToNull(stripSpaces(v))
export const normalizeKpp = (v) => emptyToNull(stripSpaces(v).toUpperCase())
export const normalizeOgrn = (v) => emptyToNull(stripSpaces(v))
const nonEmptyText = (v) => (typeof v === 'string' && v.trim() !== '' ? v : null)
const trimZeros = (s) => s.replace(/^0+/, '')

// Тот же ИНН в реестре, в каком бы виде его ни записали — зеркало SAME_INN из lib/auth/signup.js (проверяется тестом на базе):
// только цифры карточки равны ИНН, либо ИНН (с точностью до ведущих нулей) стоит в записи отдельным числом.
export function isHistoricalInnForm(cardInn, inn) {
  const text = String(cardInn ?? '')
  if (text.replace(/[^0-9]/g, '') === inn) return true
  const trimmed = trimZeros(inn)
  if (trimmed === '') return false
  return new RegExp(`(^|[^0-9])0*${trimmed}([^0-9]|$)`).test(text)
}

// Подготовка строк файла до обращения к реестру (чистая, без карточек): дубли ИНН и ИНН для запроса карточек.
//   • дубли считаются по всему файлу ДО исключения строк с прочими ошибками;
//   • строка с «потерянным нулём» (inn_digits_lost: число в ячейке без формата с нулями, innRaw — то, что осталось) по ИНН не годится,
//     но «ровно одна строка XLSX» относится и к ней: если её цифры без ведущих нулей совпадают с годным ИНН другой строки, обе строки
//     дубли (lostDuplicateRows — номера строк с потерянным нулём; годный ИНН попадает в duplicates).
// → { duplicates: Set ИНН, lostDuplicateRows: Set номеров строк, matchableInns: [ИНН для запроса карточек] }
export function prepareRows(rows) {
  const counts = new Map()
  const byTrimmed = new Map() // ИНН без ведущих нулей → годные ИНН файла с таким видом
  for (const row of rows) {
    const inn = normalizeInn(row.inn)
    if (inn === null || !isValidInn(inn)) continue
    counts.set(inn, (counts.get(inn) ?? 0) + 1)
    const key = trimZeros(inn)
    if (!byTrimmed.has(key)) byTrimmed.set(key, new Set())
    byTrimmed.get(key).add(inn)
  }
  const duplicates = new Set([...counts].filter(([, n]) => n > 1).map(([inn]) => inn))
  const lostDuplicateRows = new Set()
  for (const row of rows) {
    if (!row.errors?.some((e) => e.code === 'inn_digits_lost')) continue
    const digits = stripSpaces(row.innRaw)
    if (!/^\d{1,12}$/.test(digits)) continue
    const same = byTrimmed.get(trimZeros(digits))
    if (!same) continue
    lostDuplicateRows.add(row.row)
    for (const inn of same) duplicates.add(inn)
  }
  const matchable = []
  const seen = new Set()
  for (const row of rows) {
    const inn = normalizeInn(row.inn)
    if (inn === null || !isValidInn(inn) || duplicates.has(inn) || (row.errors?.length ?? 0) > 0) continue
    if (!seen.has(inn)) { seen.add(inn); matchable.push(inn) }
  }
  return { duplicates, lostDuplicateRows, matchableInns: matchable }
}

// Индекс карточек: точный ИНН и ключи исторических форм. Лишние карточки (не относящиеся ни к одному ИНН) безвредны.
function indexCards(cards) {
  const exact = new Map()
  const loose = new Map() // ключ → карточки: «T:<число без ведущих нулей>» для чисел внутри записи и «D:<все цифры>»
  const add = (map, key, card) => {
    const list = map.get(key)
    if (!list) map.set(key, [card])
    else if (!list.includes(card)) list.push(card)
  }
  for (const card of cards) {
    const inn = normalizeInn(card.inn)
    if (inn !== null) add(exact, inn, card)
    const text = String(card.inn ?? '')
    for (const token of text.match(/[0-9]+/g) ?? []) {
      const key = trimZeros(token)
      if (key !== '') add(loose, `T:${key}`, card)
    }
    const digits = text.replace(/[^0-9]/g, '')
    if (digits !== '') add(loose, `D:${digits}`, card)
  }
  return {
    // → { exact: [карточки], historical: [карточки] }
    lookup(inn) {
      const exactCards = exact.get(inn) ?? []
      const near = new Set([...(loose.get(`D:${inn}`) ?? []), ...(loose.get(`T:${trimZeros(inn)}`) ?? [])])
      const historical = [...near].filter((card) => !exactCards.includes(card) && isHistoricalInnForm(card.inn, inn))
      return { exact: exactCards, historical }
    },
  }
}

// Ключи части карточки компании, которые приходят из отдельных листов (контракт §1): листа в новом файле нет — ключа нет, значение
// берётся из прежней части. Остальные ключи — из «Сводки и истории» и заменяются целиком. Арбитраж — по ролям (два листа).
export const COMPANY_SHEET_KEYS = Object.freeze(['fns', 'finance', 'taxesPaid', 'taxDebts', 'taxBurden', 'leasing', 'licenses', 'sro', 'ekg'])
export const ARBITRATION_ROLES = Object.freeze(['plaintiff', 'defendant'])

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const hasContent = (v) => (Array.isArray(v) ? v.length > 0 : v !== null && v !== undefined)

// Новая часть карточки компании поверх прежней: next — details строки, prev — прежняя часть (без registry) или null. Вместе с
// перенесённым списком переносятся и его отметки усечения (truncated «<ключ>», «<ключ>.…»): иначе неполный список выглядел бы полным.
// Отметки без имени списка (strings — укороченные значения, caseTexts — дела без текстов) переносятся, если перенесено что-то непустое.
export function mergeCompanyDetails(next, prev = null) {
  const merged = { ...next }
  delete merged.reportDate
  delete merged.registry
  if (!isObject(prev)) return merged
  const kept = []
  let keptContent = false
  let keptCases = false
  for (const key of COMPANY_SHEET_KEYS) {
    if (Object.hasOwn(merged, key) || !Object.hasOwn(prev, key)) continue
    merged[key] = prev[key]
    kept.push(key)
    keptContent ||= hasContent(prev[key])
  }
  const before = isObject(prev.arbitration) ? prev.arbitration : {}
  const roles = isObject(merged.arbitration) ? { ...merged.arbitration } : {}
  for (const role of ARBITRATION_ROLES) {
    if (Object.hasOwn(roles, role) || !Object.hasOwn(before, role)) continue
    roles[role] = before[role]
    kept.push(`arbitration.${role}`)
    keptCases ||= hasContent(before[role])
    merged.arbitration = roles
  }
  const old = isObject(prev.truncated) ? prev.truncated : {}
  const marks = Object.entries(old).filter(([key]) => kept.some((k) => key === k || key.startsWith(`${k}.`)))
  for (const [key, needed] of [['strings', keptContent || keptCases], ['caseTexts', keptCases]]) {
    if (needed && Number.isSafeInteger(old[key])) marks.push([key, Math.max(old[key], merged.truncated?.[key] ?? 0)])
  }
  if (marks.length > 0) merged.truncated = { ...merged.truncated, ...Object.fromEntries(marks) }
  return merged
}

// Слитая часть компании больше предела — укладывается так же, как при разборе (fitDetails), а при нехватке — и за счёт самых объёмных
// списков: результат слияния всегда не больше предела (без прежней части сливать нечего — в предел уже уложил разбор). Изменяется копия:
// прежняя часть нужна для сравнения как есть, а строки разбора — для повтора применения. Счёт truncated.caseTexts складывается из убранных при
// разборе файла, убранных раньше у перенесённых ролей и убранных сейчас.
function fitCompanyPart(merged, next, prev) {
  const max = DETAILS_LIMITS.totalBytes - REPORT_DATE_SLACK
  if (!isObject(prev)) return merged
  const fit = (source, before) => {
    if (jsonbTextBytes(source) <= max) return source
    const part = structuredClone(source)
    part.truncated ??= {}
    delete part.truncated.caseTexts
    const carriedEmpty = ARBITRATION_ROLES
      .filter((role) => !Object.hasOwn(next.arbitration ?? {}, role))
      .flatMap((role) => part.arbitration?.[role] ?? [])
      .filter((c) => (c.instances ?? null) === null && (c.annotation ?? null) === null).length
    const already = (next.truncated?.caseTexts ?? 0) + Math.min(before.truncated?.caseTexts ?? 0, carriedEmpty)
    if (already > 0) part.truncated.caseTexts = already
    fitDetails(part, max, { already, stringsBase: next.truncated?.strings ?? 0, textFloor: DETAILS_LIMITS.stringChars, trimLists: true })
    return part
  }
  const first = fit(merged, prev)
  if (first === merged) return merged
  // Повтор того же файла сливается уже с уложенной частью, где перенесённое меньше и для нового остаётся чуть больше места. Второй
  // проход делает это сразу — повтор даёт то же значение («без изменений»).
  return fit(mergeCompanyDetails(next, first), first)
}

// Часть карточки компании для записи: {...слитые сведения, reportDate} либо null — колонку не трогать (сохранённая часть новее файла; та же
// дата и то же содержание). Дата части — своя, не focus_report_date. Нет даты (или она не строка) — части ещё нет (запись создана реестром)
// либо она повреждена: записывается без слияния.
function companyPartToWrite(details, stored, reportDate) {
  const prev = isObject(stored) && typeof stored.reportDate === 'string' ? { ...stored } : null
  if (prev) delete prev.registry
  if (prev && prev.reportDate > reportDate) return null
  const merged = fitCompanyPart(mergeCompanyDetails(details, prev), details, prev)
  if (prev && prev.reportDate === reportDate && comparableFocusDetails(prev) === comparableFocusDetails(merged)) return null
  return { ...merged, reportDate }
}

// Ключи части реестра, которые не переносятся из прежней части: служебные и те, что целиком приходят с новым файлом.
export const REGISTRY_SERVICE_KEYS = Object.freeze(['reportDate', 'keptDates', 'warnings', 'truncated'])

// Новая часть реестра поверх прежней — то же, что делает SQL хранилища (focusImportStore.js, DETAILS_VALUE.registry). Ключи столбцов,
// которых в новом файле нет, остаются; их дата — keptDates[ключ] = прежний keptDates[ключ], иначе прежняя reportDate (запись, равная дате
// новой части, не нужна: дата ключа и так берётся из reportDate). Ключ, пришедший в новой части, из keptDates выбывает. Отметки усечения
// перенесённых ключей («<ключ>», «<ключ>.…») переносятся.
export function mergeRegistryPart(stored, part) {
  const prev = isObject(stored) ? stored : {}
  const merged = { ...prev, ...part }
  delete merged.keptDates
  const kept = Object.keys(prev).filter((key) => !REGISTRY_SERVICE_KEYS.includes(key) && !Object.hasOwn(part, key))
  const dates = kept
    .map((key) => [key, prev.keptDates?.[key] ?? prev.reportDate])
    .filter(([, date]) => typeof date === 'string' && date !== part.reportDate)
  if (dates.length > 0) merged.keptDates = Object.fromEntries(dates)
  const marks = Object.entries(isObject(prev.truncated) ? prev.truncated : {}).filter(([key]) => kept.includes(key.split('.')[0]))
  if (marks.length > 0) merged.truncated = { ...part.truncated, ...Object.fromEntries(marks) }
  return merged
}

// Часть реестра для записи (значение ключа registry): {...details строки, reportDate} либо null. Сравнение при той же дате — с результатом
// слияния: дописывает ли файл что-то новое или меняет. Пустая ячейка (null) и отсутствие ключа здесь различаются.
function registryPartToWrite(details, stored, reportDate) {
  const part = { ...details, reportDate }
  delete part.keptDates
  if (isObject(stored) && typeof stored.reportDate === 'string') {
    if (stored.reportDate > reportDate) return null
    const presence = { keepNull: true }
    if (stored.reportDate === reportDate
      && comparableFocusDetails(stored, presence) === comparableFocusDetails(mergeRegistryPart(stored, part), presence)) return null
  }
  return part
}

// Что дописать в карточку из выгрузки, не попавшей в стандартный блок: пустые полное наименование и ОГРН и поля блока, которых не было в его
// файле (fillFocusGaps). Только выгрузка другого вида и не старее сохранённой части расширенных сведений своего вида (иначе это устаревшие
// данные своей же выгрузки). → { focusData, ogrn, fullName } или null.
function gapsToWrite(row, card, block, { kind, reportDate }) {
  if (!card.focusData || sourceKind(card.focusData) === kind) return null
  const part = kind === 'company' ? card.focusDetails : card.focusDetails?.registry
  if (typeof part?.reportDate === 'string' && part.reportDate > reportDate) return null
  const focusData = fillFocusGaps(card.focusData, block, row.present, { kind, reportDate })
  const ogrn = normalizeOgrn(card.ogrn) === null ? normalizeOgrn(row.ogrn) : null
  const fullName = nonEmptyText(card.fullName) === null ? nonEmptyText(row.fullName) : null
  if (focusData === null && ogrn === null && fullName === null) return null
  return { focusData: focusData ?? card.focusData, ogrn, fullName }
}

function detailsToWrite(row, card, { kind, reportDate }) {
  if (!isObject(row.details)) return null
  return kind === 'company'
    ? companyPartToWrite(row.details, card.focusDetails, reportDate)
    : registryPartToWrite(row.details, card.focusDetails?.registry, reportDate)
}

// Запись об обновлении карточки: вместе с отчётом — часть расширенных сведений этой выгрузки (null — колонка не меняется).
function update(row, card, ogrn, fullName, focusData, { kind, reportDate }) {
  return { row: row.row, cardId: card.id, ogrn, fullName, focusData, focusDetails: detailsToWrite(row, card, { kind, reportDate }) }
}

export function reconcileRows({ rows, reportDate, cards, jobId, fileName, sheet, kind = 'registry' }) {
  const { duplicates, lostDuplicateRows } = prepareRows(rows)
  const index = indexCards(cards)
  const updates = []
  const detailsOnly = []
  const gaps = []
  const skips = []
  const skippedRows = new Set()
  let unchanged = 0
  const skip = (row, code, field = null) => { skips.push({ row: row.row, code, field }); skippedRows.add(row.row) }

  for (const row of rows) {
    const inn = normalizeInn(row.inn)
    const validInn = inn !== null && isValidInn(inn)
    const errors = row.errors ?? []
    // Ошибки самой строки: по одной записи на причину, с полем файла.
    for (const err of errors) skip(row, err.code, err.field ?? null)
    if ((validInn && duplicates.has(inn)) || lostDuplicateRows.has(row.row)) skip(row, 'inn_duplicate', 'inn')
    if (errors.length > 0 || (validInn && duplicates.has(inn))) continue
    if (!validInn) { skip(row, inn === null ? 'inn_missing' : 'inn_invalid', 'inn'); continue } // защита: разбор уже пометил такую строку

    const { exact, historical } = index.lookup(inn)
    if (exact.length === 0) { skip(row, historical.length === 0 ? 'card_not_found' : 'card_historical_form', 'inn'); continue }
    if (exact.length > 1 || historical.length > 0) { skip(row, 'card_ambiguous', 'inn'); continue }
    const card = exact[0]

    const mismatch = []
    const fileKpp = normalizeKpp(row.kpp)
    const cardKpp = normalizeKpp(card.kpp)
    if (fileKpp !== null && cardKpp !== null && fileKpp !== cardKpp) mismatch.push(['kpp_mismatch', 'kpp'])
    const fileOgrn = normalizeOgrn(row.ogrn)
    const cardOgrn = normalizeOgrn(card.ogrn)
    if (fileOgrn !== null && cardOgrn !== null && fileOgrn !== cardOgrn) mismatch.push(['ogrn_mismatch', 'ogrn'])
    if (mismatch.length > 0) { for (const [code, field] of mismatch) skip(row, code, field); continue }

    // Значения карточки после записи: ОГРН — свой, если заполнен, иначе из файла; полное наименование — из файла, если оно есть.
    const ogrn = cardOgrn ?? fileOgrn
    const fullName = nonEmptyText(row.fullName) ?? nonEmptyText(card.fullName)
    const built = buildFocusData(row, { fileName, sheet, kind })
    built.source.jobId = jobId
    // Поля, которых в файле нет, — из прежнего блока: и для записи, и для сравнения той же даты.
    const data = mergeFocusData(built, row.present, card.focusData, { kind, prevReportDate: card.focusReportDate ?? null })

    // Порядок решает дата отчёта; блок отчёта нужен только для сравнения содержания при той же дате (хранилище читает его лишь тогда).
    // Если стандартный блок не записывается (report_older, unchanged, same_date_conflict), расширенные сведения решаются отдельно (detailsOnly),
    // а пустые поля блока другого вида дописываются (gaps).
    const onlyDetails = () => {
      const details = detailsToWrite(row, card, { kind, reportDate })
      if (details) detailsOnly.push({ row: row.row, cardId: card.id, focusDetails: details })
      const gap = gapsToWrite(row, card, built, { kind, reportDate })
      if (gap) gaps.push({ row: row.row, cardId: card.id, ...gap })
    }
    const reportDateOfCard = card.focusReportDate ?? null
    if (reportDateOfCard !== null) {
      if (reportDate < reportDateOfCard) { skip(row, 'report_older'); onlyDetails(); continue }
      if (reportDate === reportDateOfCard) {
        // Блока при той же дате быть не может (CHECK базы); если его нет — сравнить нечем, консервативно не пишем.
        if (!card.focusData) { skip(row, 'same_date_conflict'); onlyDetails(); continue }
        const cardKind = sourceKind(card.focusData)
        if (kind === 'registry' && cardKind === 'company') { unchanged += 1; onlyDetails(); continue } // детальная той же даты полнее
        if (kind === 'company' && cardKind === 'registry') { updates.push(update(row, card, ogrn, fullName, data, { kind, reportDate })); continue }
        const before = comparableFocusData(card.focusData, { ogrn: card.ogrn, fullName: card.fullName })
        const after = comparableFocusData(data, { ogrn, fullName })
        if (before === after) unchanged += 1
        else skip(row, 'same_date_conflict')
        onlyDetails()
        continue
      }
    }
    updates.push(update(row, card, ogrn, fullName, data, { kind, reportDate }))
  }

  skips.sort((a, b) => a.row - b.row || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))
  const byCode = {}
  for (const s of skips) byCode[s.code] = (byCode[s.code] ?? 0) + 1
  const written = new Set([...updates, ...detailsOnly, ...gaps].map((u) => u.row))
  // Карточки без записи отчёта, которым всё же что-то дописано (сведения и (или) пустые поля блока).
  const partly = new Set([...detailsOnly, ...gaps].map((u) => u.cardId)).size
  const notesOf = (r) => (kind === 'company' ? r.details?.warnings : r.warnings)
  const warned = rows.filter((r) => written.has(r.row) && (notesOf(r)?.length ?? 0) > 0).length
  return {
    updates,
    detailsOnly,
    gaps,
    unchanged,
    skips,
    counts: {
      rows: rows.length, updated: updates.length, unchanged, skippedRows: skippedRows.size, byCode,
      ...(partly > 0 ? { detailsUpdated: partly } : {}),
      ...(warned > 0 ? { warned } : {}),
    },
  }
}
