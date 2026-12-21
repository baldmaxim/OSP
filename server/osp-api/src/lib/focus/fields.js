// Поля выгрузки «Мои контрагенты» (Контур.Фокус): заголовок, ожидаемая буква столбца, вид значения и место в focus_data.
// Столбцы ищутся по заголовку; буква — только контроль образца (расхождение даёт предупреждение, не ошибку).
import { normalizeLabel } from './values.js'

export const FOCUS_SHEET_NAME = 'Список организаций'

// kind: text | inn | kpp | ogrn | date | staff | year | count | money | rubles | checks | multiline
//   money — тыс. руб (в рубли ×1000), rubles — уже рубли.
// path — место значения в values (null — отдельное поле строки результата).
const FIELD_LIST = [
  { id: 'name', letter: 'A', header: 'Краткое наименование организации', kind: 'text', path: null },
  { id: 'inn', letter: 'B', header: 'ИНН', kind: 'inn', required: true, path: null },
  { id: 'kpp', letter: 'C', header: 'КПП', kind: 'kpp', path: null },
  { id: 'ogrn', letter: 'D', header: 'ОГРН', kind: 'ogrn', path: null },
  // Заголовок столбца E образцом не подтверждён: принимаем оба варианта (два сразу — ошибка «header_duplicate»).
  { id: 'fullName', letter: 'E', header: 'Полное наименование организации', aliases: ['Полное наименование'], kind: 'text', path: null },
  { id: 'status', letter: 'F', header: 'Статус', kind: 'text', required: true, path: ['company', 'status'] },
  { id: 'registeredOn', letter: 'G', header: 'Дата образования', kind: 'date', path: ['company', 'registeredOn'] },
  { id: 'liquidatedOn', letter: 'H', header: 'Дата ликвидации', kind: 'date', path: ['company', 'liquidatedOn'] },
  { id: 'okvedName', letter: 'I', header: 'Основной вид деятельности', kind: 'text', path: ['company', 'okvedName'] },
  // Число в ячейке кода ОКВЭД теряет нули и хвост («43.20» → 43.2): только текст.
  { id: 'okvedCode', letter: 'J', header: 'Код ОКВЭД', kind: 'text', textOnly: true, path: ['company', 'okvedCode'] },
  { id: 'smeCategory', letter: 'K', header: 'Категория МСП', kind: 'text', path: ['company', 'smeCategory'] },
  { id: 'staff', letter: 'L', header: 'Среднесписочная численность, человек', kind: 'staff', path: ['company', 'staff'] },
  // Единица уставного капитала образцом не подтверждена: принят рубль (масштаб не применяется).
  { id: 'authorizedCapital', letter: 'T', header: 'Уставный капитал', kind: 'rubles', path: ['company', 'authorizedCapital'] },
  { id: 'financeYear', letter: 'Y', header: 'Отчетный год по финансам', kind: 'year', path: ['finance', 'year'] },
  { id: 'balance', letter: 'Z', header: 'Баланс, тыс. руб', kind: 'money', path: ['finance', 'balance'] },
  { id: 'revenue', letter: 'AA', header: 'Выручка, тыс. руб', kind: 'money', path: ['finance', 'revenue'] },
  { id: 'netProfit', letter: 'AB', header: 'Чистая прибыль (убыток), тыс. руб', kind: 'money', path: ['finance', 'netProfit'] },
  { id: 'enforcementAmount', letter: 'AC', header: 'Исп. производства, руб', kind: 'rubles', path: ['enforcement', 'amount'] },
  { id: 'enforcementCount', letter: 'AD', header: 'Исп. производства, кол-во', kind: 'count', path: ['enforcement', 'count'] },
  { id: 'defendantAmount', letter: 'AE', header: 'Ответчик, за 12 мес, тыс. руб', kind: 'money', path: ['arbitration', 'defendant', 'amount'] },
  { id: 'defendantCount', letter: 'AF', header: 'Ответчик, за 12 мес, кол-во', kind: 'count', path: ['arbitration', 'defendant', 'count'] },
  { id: 'plaintiffAmount', letter: 'AG', header: 'Истец, за 12 мес, тыс. руб', kind: 'money', path: ['arbitration', 'plaintiff', 'amount'] },
  { id: 'plaintiffCount', letter: 'AH', header: 'Истец, за 12 мес, кол-во', kind: 'count', path: ['arbitration', 'plaintiff', 'count'] },
  { id: 'checks', letter: 'BD', header: 'Автоматическая проверка', kind: 'checks', required: true, path: ['checks'] },
  { id: 'otherInfo', letter: 'BE', header: 'Другая информация', kind: 'multiline', path: ['company', 'otherInfo'] },
]

export const FOCUS_FIELDS = Object.freeze(FIELD_LIST.map((f) => Object.freeze({ required: false, aliases: [], textOnly: false, ...f })))
export const FOCUS_FIELD_BY_ID = Object.freeze(Object.fromEntries(FOCUS_FIELDS.map((f) => [f.id, f])))
export const FOCUS_REQUIRED_FIELDS = Object.freeze(FOCUS_FIELDS.filter((f) => f.required).map((f) => f.id))

// Нормализованный заголовок → поле.
export const HEADER_TO_FIELD = new Map()
for (const field of FOCUS_FIELDS) {
  for (const header of [field.header, ...field.aliases]) HEADER_TO_FIELD.set(normalizeLabel(header), field)
}

export const isRequiredField = (id) => FOCUS_FIELD_BY_ID[id]?.required === true

// Столбец → индекс (A=1) и обратно.
export function columnIndex(letters) {
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n
}

export function columnLetters(index) {
  let n = index
  let s = ''
  while (n > 0) {
    const r = (n - 1) % 26
    s = String.fromCharCode(65 + r) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}

// ── Тон отметок «Автоматической проверки» ───────────────────────────────────────────────────────────────
// Тон определяется ТОЛЬКО точным совпадением нормализованного текста отметки (регистр, «ё», пробелы) со списком ниже;
// подстрок не ищем. Подтверждено владельцем одно правило. Остальные формулировки выгрузки (critical / warning /
// positive) будут добавлены по оригинальной выгрузке «Мои контрагенты»; до тех пор все прочие отметки — neutral.
export const CHECK_TONE_RULES = Object.freeze([
  Object.freeze({ text: 'Активность в течение года', tone: 'positive' }),
])
const TONE_BY_TEXT = new Map(CHECK_TONE_RULES.map((rule) => [normalizeLabel(rule.text), rule.tone]))

export const checkTone = (text) => TONE_BY_TEXT.get(normalizeLabel(text)) ?? 'neutral'
