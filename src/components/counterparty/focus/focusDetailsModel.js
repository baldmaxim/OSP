// Модель раскрывающихся разделов расширенных сведений вкладки «Контур.Фокус» — без React: какие разделы показать, их заголовки и счётчики,
// форматы чисел таблиц, подписи о сокращённых списках. Сами сведения нормализует normalizeDetails (focusModel.js).
import { NO_DATA } from './focusModel.js'

const MINUS = '\u2212'
const NBSP = '\u00a0'
const AMOUNT_FORMAT = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })
const DASH = '—'

/** Разделы в порядке показа: id, заголовок. Пустые разделы не показываются (detailSections). */
export const SECTIONS = [
  { id: 'contacts', title: 'Контакты и регистрация' },
  { id: 'people', title: 'Руководство и владельцы' },
  { id: 'codes', title: 'Коды и виды деятельности' },
  { id: 'bank', title: 'Банковские счета' },
  { id: 'staff', title: 'Численность и статистика' },
  { id: 'finance', title: 'Финансы по годам' },
  { id: 'taxes', title: 'Налоги' },
  { id: 'arbitration', title: 'Арбитраж — списки дел' },
  { id: 'leasing', title: 'Лизинг' },
  { id: 'licenses', title: 'Лицензии' },
  { id: 'sro', title: 'СРО' },
  { id: 'ekg', title: 'ЭКГ-рейтинг' },
  { id: 'warnings', title: 'Замечания разбора файла' },
]

const anyValue = (object) => Object.values(object).some((v) => v !== null)
const anyList = (...lists) => lists.some((list) => list.length > 0)

// Есть ли в разделе что показать и сколько в нём записей (null — счётчик не нужен).
const PRESENCE = {
  contacts: (d) => ({
    has: anyValue(d.names) || anyValue(d.registration) || d.contacts.address !== null || anyList(d.contacts.phones, d.contacts.emails, d.contacts.sites, d.lists),
    count: null,
  }),
  people: (d) => ({ has: anyList(d.heads, d.founders, d.owners), count: d.heads.length + d.founders.length + d.owners.length }),
  codes: (d) => ({ has: anyValue(d.codes) || d.okvedExtra.length > 0, count: d.okvedExtra.length || null }),
  bank: (d) => ({ has: d.bankAccounts.length > 0, count: d.bankAccounts.length }),
  staff: (d) => ({ has: anyList(d.staff, d.statistics), count: null }),
  finance: (d) => ({ has: d.finance.rows.length > 0 || anyValue(d.fns), count: null }),
  taxes: (d) => ({ has: anyList(d.taxesPaid.rows, d.taxDebts.rows, d.taxBurden.rows), count: null }),
  arbitration: (d) => ({ has: anyList(d.arbitration.plaintiff, d.arbitration.defendant), count: d.arbitration.plaintiff.length + d.arbitration.defendant.length }),
  leasing: (d) => ({ has: d.leasing.length > 0, count: d.leasing.length }),
  licenses: (d) => ({ has: d.licenses.length > 0, count: d.licenses.length }),
  sro: (d) => ({ has: d.sro.length > 0, count: d.sro.length }),
  ekg: (d) => ({ has: anyValue(d.ekg), count: null }),
  warnings: (d) => ({ has: d.warnings.length > 0, count: d.warnings.length }),
}

/**
 * Разделы с данными в порядке показа.
 * @param {import('./focusModel.js').FocusDetails | null} details нормализованные сведения (normalizeDetails)
 * @returns {{id: string, title: string, count: number | null}[]}
 */
export function detailSections(details) {
  if (!details) return []
  return SECTIONS.flatMap(({ id, title }) => {
    const { has, count } = PRESENCE[id](details)
    return has ? [{ id, title, count }] : []
  })
}

// ── Форматы ─────────────────────────────────────────────────────────────────────────────────────────────

/** Число с разделителями разрядов; до двух знаков после запятой; минус — «−». Нет числа — «—». */
export function formatAmount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DASH
  const text = AMOUNT_FORMAT.format(Math.abs(value))
  return value < 0 && text !== '0' ? `${MINUS}${text}` : text
}

export const formatRubles = (value) => (typeof value === 'number' && Number.isFinite(value) ? `${formatAmount(value)}${NBSP}₽` : DASH)
export const formatPercent = (value) => (typeof value === 'number' && Number.isFinite(value) ? `${formatAmount(value)}${NBSP}%` : DASH)

/** Значение таблицы: строка как есть, пустое — «—». */
export const cellText = (value) => (typeof value === 'string' && value.trim() !== '' ? value : DASH)

/** «ГГГГ-ММ» → «ММ.ГГГГ» (период задолженности). */
export function formatPeriod(value) {
  const m = typeof value === 'string' ? /^(\d{4})-(\d{2})$/.exec(value) : null
  return m ? `${m[2]}.${m[1]}` : NO_DATA
}

/** Дата ГГГГ-ММ-ДД → ДД.ММ.ГГГГ; нет даты — «—». */
export function formatDay(value) {
  const m = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null
  return m ? `${m[3]}.${m[2]}.${m[1]}` : DASH
}

/** Наименования форм бухгалтерской отчётности. */
export const FORM_TITLE = { 1: 'Форма 1 — бухгалтерский баланс', 2: 'Форма 2 — отчёт о финансовых результатах' }
export const formTitle = (form) => FORM_TITLE[form] ?? `Форма ${form}`

/** Строки финансов по формам: [{ form, title, rows }] в порядке номеров форм. */
export function financeForms(finance) {
  const byForm = new Map()
  for (const row of finance.rows) {
    if (!byForm.has(row.form)) byForm.set(row.form, [])
    byForm.get(row.form).push(row)
  }
  return [...byForm.keys()].sort((a, b) => a - b).map((form) => ({ form, title: formTitle(form), rows: byForm.get(form) }))
}

/**
 * Подпись о сокращённом при загрузке списке: «Показано 300 из 340» — если в сведениях указана исходная длина больше показанной.
 * @param {import('./focusModel.js').FocusDetails} details
 * @param {string[]} keys возможные ключи details.truncated для этого списка
 * @param {number} shown сколько записей в списке
 * @returns {string | null}
 */
export function truncationNote(details, keys, shown) {
  for (const key of keys) {
    const total = details.truncated[key]
    if (Number.isSafeInteger(total) && total > shown) return `Показано ${AMOUNT_FORMAT.format(shown)} из ${AMOUNT_FORMAT.format(total)} — остальное в выгрузке не сохранено.`
  }
  return null
}

/**
 * Подпись о сокращённой оси таблицы (годы, периоды): при сокращении разбор оставляет последние — «Показаны последние 20 из 25 …».
 * @param {import('./focusModel.js').FocusDetails} details
 * @param {string} key ключ details.truncated оси (например, 'finance.years')
 * @param {number} shown сколько значений оси в таблице
 * @param {string} [unit] что считаем: «лет» или «периодов»
 * @returns {string | null}
 */
export function axisTruncationNote(details, key, shown, unit = 'лет') {
  const total = details.truncated[key]
  if (!Number.isSafeInteger(total) || total <= shown) return null
  return `Показаны последние ${AMOUNT_FORMAT.format(shown)} из ${AMOUNT_FORMAT.format(total)} ${unit} — более ранние в выгрузке не сохранены.`
}

/** Несколько подписей в одну (пустые отбрасываются); нет ни одной — null. */
export const joinNotes = (...notes) => notes.filter(Boolean).join(' ') || null

/**
 * Ключи details.truncated — как их пишет разбор детальной выгрузки (server/osp-api/src/lib/focus/company*.js): имя списка, у вложенных — через точку;
 * у таблиц налогов и финансов — строки (`rows`) и ось (`years` или `periods`).
 */
export const TRUNCATION_KEYS = {
  lists: ['lists'],
  phones: ['contacts.phones'],
  emails: ['contacts.emails'],
  sites: ['contacts.sites'],
  heads: ['heads'],
  founders: ['founders'],
  owners: ['owners'],
  okvedExtra: ['okvedExtra'],
  bankAccounts: ['bankAccounts'],
  staff: ['staff'],
  statistics: ['statistics'],
  financeRows: ['finance.rows'],
  taxesPaid: ['taxesPaid.rows'],
  taxDebts: ['taxDebts.rows'],
  taxBurden: ['taxBurden.rows'],
  plaintiff: ['arbitration.plaintiff'],
  defendant: ['arbitration.defendant'],
  leasing: ['leasing'],
  licenses: ['licenses'],
  sro: ['sro'],
  warnings: ['warnings'],
}
