// Сверка строк выгрузки «Контур.Фокус» с реестром контрагентов и решение по актуальности отчёта (план этапа 2, §4 пп. 3–4).
// Чистые функции: без БД, сети и часов. Карточки приходят готовым списком (их читает хранилище очереди, focusImportStore.js),
// результат — решения по строкам: что записать, что не изменилось и что пропущено с машинным кодом причины.
//
//   reconcileRows({ rows, reportDate, cards, jobId, fileName, sheet, kind })
//     → { updates, detailsOnly, unchanged, skips, counts }
//   rows       — строки результата parseFocusWorkbook (row, inn, kpp, ogrn, fullName, values, errors; у детальной выгрузки ещё details);
//   reportDate — дата выгрузки «ГГГГ-ММ-ДД»;
//   kind       — вид выгрузки: 'registry' (по умолчанию) или 'company' (parseFocusWorkbook.kind);
//   cards      — неудалённые карточки, найденные по ИНН файла: { id, inn, kpp, ogrn, fullName, focusReportDate, focusData, focusDetails }; focusData нужен
//                только у карточек той же даты отчёта (для сравнения содержания), у остальных достаточно focusReportDate; focusDetails — сохранённые
//                расширенные сведения (объект с reportDate, либо null/нет) — читаются только для детальной выгрузки;
//   updates    — [{ row, cardId, ogrn, fullName, focusData, focusDetails }] — значения, которые станут значениями карточки (focusData с
//                source.jobId; focusDetails — расширенные сведения детальной выгрузки с reportDate, у реестровой — null: колонка не трогается);
//   detailsOnly — [{ row, cardId, focusDetails }] — карточки, у которых пишутся ТОЛЬКО расширенные сведения: стандартный блок строки не попал
//                в updates (report_older, unchanged, same_date_conflict), а сведения файла новее сохранённых или иные при той же дате;
//                только у детальной выгрузки. Строка при этом остаётся в unchanged или в skips по решению о стандартном блоке;
//   unchanged  — число строк, где та же дата и то же содержание стандартного блока (запись отчёта не нужна);
//   skips      — [{ row, code, field }] — причины пропуска; у строки их может быть несколько (по одной на причину);
//   counts     — { rows, updated, unchanged, skippedRows, byCode } и, только если есть записи одних сведений, detailsUpdated (число таких карточек).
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
//   • актуальность: более ранняя дата — пропуск; та же дата — сравнение содержания (comparableFocusData): равно — unchanged,
//     иначе same_date_conflict; более свежая или первая — замена блока целиком (включая пустые поля);
//   • правило одной даты для видов выгрузки (детальная полнее реестровой): при той же дате детальная поверх реестровой — замена
//     (updated), реестровая поверх детальной — unchanged, детальная поверх детальной и реестровая поверх реестровой — по содержанию, как
//     выше. Вид сохранённого отчёта — source.kind (нет ключа — 'registry'). Новее и старше решает только дата.
//   • расширенные сведения (focus_details) живут со своей датой (reportDate внутри значения), независимо от focus_report_date: детальная выгрузка
//     пишет их, если сохранённых нет, они старше даты файла, либо дата та же, а содержание иное (comparableFocusDetails: канонический JSON без
//     reportDate); сведения новее файла и те же сведения той же даты не трогаются. Это решение не зависит от решения о стандартном блоке: блок
//     отчёта по правилам дат выше не записывается (report_older, unchanged, same_date_conflict) — сведения всё равно пишутся отдельно (detailsOnly).
//     Прочие причины пропуска (нет карточки, неоднозначность, расхождение КПП/ОГРН, ошибки строки) сведений не пишут.
import { isValidInn } from '../../shared/contractorSignupRules.js'
import { buildFocusData, comparableFocusData, comparableFocusDetails, sourceKind } from './focusData.js'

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

// Расширенные сведения для записи: {...details файла, reportDate} либо null — колонку не трогать (строка без сведений, у реестровой выгрузки;
// сохранённые сведения новее файла; та же дата и то же содержание). Дата сохранённых сведений — своя, не focus_report_date. Нет даты (или она не
// строка) — сведения повреждены или прежнего вида: записываются.
function detailsToWrite(row, card, { kind, reportDate }) {
  if (kind !== 'company' || !row.details || typeof row.details !== 'object') return null
  const stored = card.focusDetails
  if (stored && typeof stored === 'object' && typeof stored.reportDate === 'string') {
    if (stored.reportDate > reportDate) return null
    if (stored.reportDate === reportDate && comparableFocusDetails(stored) === comparableFocusDetails(row.details)) return null
  }
  return { ...row.details, reportDate }
}

// Запись об обновлении карточки: расширенные сведения — только у детальной выгрузки (у реестровой null: колонка не трогается).
function update(row, card, ogrn, fullName, focusData, { kind, reportDate }) {
  return { row: row.row, cardId: card.id, ogrn, fullName, focusData, focusDetails: detailsToWrite(row, card, { kind, reportDate }) }
}

export function reconcileRows({ rows, reportDate, cards, jobId, fileName, sheet, kind = 'registry' }) {
  const { duplicates, lostDuplicateRows } = prepareRows(rows)
  const index = indexCards(cards)
  const updates = []
  const detailsOnly = []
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
    const data = buildFocusData(row, { fileName, sheet, kind })
    data.source.jobId = jobId

    // Порядок решает дата отчёта; блок отчёта нужен только для сравнения содержания при той же дате (хранилище читает его лишь тогда).
    // Если стандартный блок не записывается (report_older, unchanged, same_date_conflict), сведения детальной выгрузки решаются отдельно (detailsOnly).
    const onlyDetails = () => {
      const details = detailsToWrite(row, card, { kind, reportDate })
      if (details) detailsOnly.push({ row: row.row, cardId: card.id, focusDetails: details })
    }
    const reportDateOfCard = card.focusReportDate ?? null
    if (reportDateOfCard !== null) {
      if (reportDate < reportDateOfCard) { skip(row, 'report_older'); onlyDetails(); continue }
      if (reportDate === reportDateOfCard) {
        // Блока при той же дате быть не может (CHECK базы); если его нет — сравнить нечем, консервативно не пишем.
        if (!card.focusData) { skip(row, 'same_date_conflict'); onlyDetails(); continue }
        const cardKind = sourceKind(card.focusData)
        if (kind === 'registry' && cardKind === 'company') { unchanged += 1; continue } // детальная выгрузка той же даты полнее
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
  return {
    updates,
    detailsOnly,
    unchanged,
    skips,
    counts: {
      rows: rows.length, updated: updates.length, unchanged, skippedRows: skippedRows.size, byCode,
      ...(detailsOnly.length > 0 ? { detailsUpdated: detailsOnly.length } : {}),
    },
  }
}
