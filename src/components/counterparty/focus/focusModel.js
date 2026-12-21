/**
 * @typedef {'no-inn' | 'empty' | 'loading' | 'unavailable' | 'forbidden' | 'unsupported' | 'error' | 'ready'} FocusState
 * @typedef {'critical' | 'warning' | 'positive' | 'neutral'} FocusCheckTone
 * @typedef {string} CalendarDate Дата в формате YYYY-MM-DD.
 * @typedef {string} Rubles Десятичная строка в рублях без разделителей групп, с точкой перед дробью.
 */

/**
 * @typedef {object} FocusSource
 * @property {string} fileName Имя файла в реестре.
 * @property {string} sheet Название листа.
 * @property {number} row Номер строки файла.
 * @property {string} importedAt Отметка времени в формате ISO 8601 с часовым поясом.
 */

/**
 * @typedef {object} FocusCompany
 * @property {string | null} name Наименование из карточки контрагента.
 * @property {string | null} inn ИНН карточки с ведущими нулями.
 * @property {string | null} kpp КПП карточки с ведущими нулями.
 * @property {string | null} ogrn ОГРН или ОГРНИП карточки с ведущими нулями.
 * @property {string | null} status Полный внешний статус организации.
 * @property {CalendarDate | null} registeredOn Дата образования.
 * @property {CalendarDate | null} liquidatedOn Дата ликвидации.
 * @property {string | null} okvedCode Код ОКВЭД.
 * @property {string | null} okvedName Вид деятельности.
 * @property {string | null} smeCategory Категория МСП.
 * @property {number | null} staff Среднесписочная численность в людях.
 * @property {Rubles | null} authorizedCapital Уставный капитал.
 * @property {string | null} otherInfo Другая информация с переносами строк.
 */

/**
 * @typedef {object} FocusCheck
 * @property {string} text Текст отметки из выгрузки.
 * @property {FocusCheckTone} tone Тон и приоритет отметки.
 */

/**
 * @typedef {object} FocusFinance
 * @property {number | null} year Год финансовых показателей.
 * @property {Rubles | null} revenue Выручка.
 * @property {Rubles | null} netProfit Чистая прибыль со знаком.
 * @property {Rubles | null} balance Баланс.
 */

/**
 * @typedef {object} FocusProceedings
 * @property {number | null} count Число дел или производств.
 * @property {Rubles | null} amount Сумма требований или исполнительных производств.
 */

/**
 * @typedef {object} FocusReport
 * @property {CalendarDate} reportDate Дата отчёта.
 * @property {string | null} refreshWarning Причина, по которой отчёт не обновлён.
 * @property {FocusSource} source Источник отчёта.
 * @property {FocusCompany} company Сведения об организации.
 * @property {FocusCheck[]} checks Отметки в порядке выгрузки.
 * @property {FocusFinance} finance Показатели за год.
 * @property {{defendant: FocusProceedings, plaintiff: FocusProceedings}} arbitration Арбитраж за 12 месяцев.
 * @property {FocusProceedings} enforcement Исполнительные производства.
 */

export const NO_DATA = 'Нет данных'
export const FOCUS_STATE_TEXT = {
  'no-inn': 'В карточке не указан ИНН. Он нужен для сопоставления с отчётом.',
  empty: 'В общем реестре пока нет отчёта Контур.Фокуса.',
  loading: 'Загружаем отчёт…',
  unavailable: 'Карточка недоступна: возможно, её уже удалили.',
  forbidden: 'Нет прав на просмотр отчёта Контур.Фокуса.',
  unsupported: 'Отчёты Контур.Фокуса доступны в новом портале.',
  error: 'Не удалось прочитать отчёт Контур.Фокуса.',
}

const CHECK_PRIORITY = { critical: 0, warning: 1, positive: 2, neutral: 3 }
const INITIAL_CHECK_COUNT = 3
const SPACE = '\u00a0'
const MONEY_PATTERN = /^(-?)(\d+)(?:\.(\d+))?$/
const NUMBER_FORMAT = new Intl.NumberFormat('ru-RU')
const COMPACT_FRACTION_DIGITS = 2
// С этого значения округление в текущей единице даёт 1 000.
const COMPACT_UNIT_LIMIT = 1000 - 0.5 * 10 ** -COMPACT_FRACTION_DIGITS
const COMPACT_FORMAT = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: COMPACT_FRACTION_DIGITS })
const SMALL_AMOUNT_FORMAT = new Intl.NumberFormat('ru-RU', { maximumSignificantDigits: 3 })
const PLURAL_RULES = new Intl.PluralRules('ru-RU')
const IMPORTED_AT_FORMAT = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

export function hasValue(value) {
  return value != null && (typeof value !== 'string' || value.trim() !== '')
}

/**
 * Состояние вкладки. Какое оно, решает сервер (нет ИНН, нет отчёта, отчёт есть); без переданного статуса его определяет
 * наличие отчёта.
 * @param {{status?: FocusState, report?: FocusReport | null}} props
 * @returns {FocusState}
 */
export function getFocusState({ status, report }) {
  if (status === 'ready') return report ? 'ready' : 'empty'
  if (typeof status === 'string' && Object.hasOwn(FOCUS_STATE_TEXT, status)) return status
  return report ? 'ready' : 'empty'
}

/** @param {FocusCheck[] | null} [checks] */
export function getVisibleChecks(checks, expanded = false) {
  const sorted = (Array.isArray(checks) ? checks : [])
    .map((check) => {
      const tone = check?.tone
      if (typeof tone === 'string' && Object.hasOwn(CHECK_PRIORITY, tone)) return check
      return { ...check, tone: 'neutral' }
    })
    .sort((a, b) => CHECK_PRIORITY[a.tone] - CHECK_PRIORITY[b.tone])
  return {
    visible: expanded ? sorted : sorted.slice(0, INITIAL_CHECK_COUNT),
    extraCount: Math.max(0, sorted.length - INITIAL_CHECK_COUNT),
  }
}

function moneyParts(value) {
  return typeof value === 'string' ? MONEY_PATTERN.exec(value) : null
}

export function formatExactMoney(value) {
  const parts = moneyParts(value)
  if (!parts) return NO_DATA
  const [, sign, whole, fraction] = parts
  const rubles = whole.replace(/\B(?=(\d{3})+$)/g, SPACE)
  return `${sign ? '−' : ''}${rubles}${fraction ? `,${fraction}` : ''}${SPACE}₽`
}

export function formatCompactMoney(value) {
  const parts = moneyParts(value)
  if (!parts) return NO_DATA
  if (!/[1-9]/.test(value)) return `0${SPACE}₽`

  const amount = Math.abs(Number(value))
  const sign = parts[1] ? '−' : ''
  const [divisor, unit] = amount / 1e6 >= COMPACT_UNIT_LIMIT
    ? [1e9, 'млрд']
    : amount / 1e3 >= COMPACT_UNIT_LIMIT
      ? [1e6, 'млн']
      : [1e3, 'тыс.']
  const scaled = amount / divisor
  if (!Number.isFinite(scaled) || scaled === 0) return formatExactMoney(value)

  const formatter = amount < 1e3 ? SMALL_AMOUNT_FORMAT : COMPACT_FORMAT
  return `${sign}${formatter.format(scaled)}${SPACE}${unit}${SPACE}₽`
}

export function isNegativeMoney(value) {
  return moneyParts(value)?.[1] === '-' && /[1-9]/.test(value)
}

export function formatCalendarDate(value) {
  const parts = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null
  return parts ? `${parts[3]}.${parts[2]}.${parts[1]}` : NO_DATA
}

export function formatImportedAt(value) {
  if (typeof value !== 'string' || !value.trim()) return NO_DATA
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? NO_DATA : IMPORTED_AT_FORMAT.format(date)
}

export function financeHeading(year) {
  return Number.isInteger(year) ? `Финансы за ${year} год` : 'Финансы · год не указан'
}

export function formatNumber(value) {
  return Number.isInteger(value) ? NUMBER_FORMAT.format(value) : NO_DATA
}

function formatCount(value, forms) {
  if (!Number.isInteger(value)) return NO_DATA
  return `${NUMBER_FORMAT.format(value)} ${forms[PLURAL_RULES.select(value)]}`
}

export function formatCaseCount(value) {
  return formatCount(value, { one: 'дело', few: 'дела', many: 'дел' })
}

export function formatStaffCount(value) {
  return formatCount(value, { one: 'сотрудник', few: 'сотрудника', many: 'сотрудников' })
}
