// Лёгкая проверка файла «карточка компании» (выгрузка одной компании из Контур.Фокуса) в браузере — до отправки на сервер: читается только лист
// «Сводка и история» (пакет xlsx подгружается по требованию, остальные листы книги не разбираются), берётся ИНН компании и сверяется с ИНН
// карточки, из которой запущено обновление. Без React и без сети. Сервер всё равно применяет отчёт по ИНН файла (карточку подменить нельзя):
// эта проверка — защита от ошибочного выбора файла, а не от злоумышленника.
// Формат листа: поля в столбце A, значения в столбце B; ИНН — строка с подписью «ИНН».

export const COMPANY_SHEET = 'Сводка и история'
export const REGISTRY_SHEET = 'Список организаций'

export const COMPANY_FILE_TEXT = {
  not_company: 'Это не карточка компании Контур.Фокуса: в файле нет листа «Сводка и история». Выберите файл, выгруженный из карточки одной компании.',
  registry: 'Это не карточка компании Контур.Фокуса, а выгрузка «Мои контрагенты». Такие файлы загружает кнопка «Импорт» на странице «Контрагенты»; здесь нужен файл одной компании.',
  unreadable: 'Файл не удалось прочитать как книгу XLSX. Выгрузите карточку компании из Контур.Фокуса заново.',
  inn_missing: 'В листе «Сводка и история» не найден ИНН компании. Выгрузите карточку компании из Контур.Фокуса заново.',
  card_without_inn: 'В карточке контрагента не указан ИНН: сверить с ним файл нельзя.',
}

/** Знаки ИНН без пробелов и прочих разделителей: «7701 234567» → «7701234567». */
export const digitsOf = (value) => String(value ?? '').replace(/\D+/g, '')

const labelKey = (value) => String(value ?? '').normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()
const SHEET_KEY = labelKey(COMPANY_SHEET)
const REGISTRY_KEY = labelKey(REGISTRY_SHEET)

// Значение ячейки ИНН: текст или число (Excel мог обрезать ведущий нуль — число из девяти или одиннадцати знаков дополняется до 10 и 12).
function innOf(cell) {
  if (cell === null || cell === undefined) return ''
  let digits = digitsOf(typeof cell === 'number' && Number.isFinite(cell) ? Math.trunc(cell) : cell)
  if (typeof cell === 'number' && (digits.length === 9 || digits.length === 11)) digits = `0${digits}`
  return digits
}

/** ИНН из строк листа «Сводка и история» (массивы ячеек): первая строка с подписью «ИНН» в столбце A. '' — не найден или не ИНН (не 10 и не 12 знаков). */
export function innFromSummaryRows(rows) {
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!Array.isArray(row) || labelKey(row[0]) !== 'инн') continue
    const digits = innOf(row[1])
    return digits.length === 10 || digits.length === 12 ? digits : ''
  }
  return ''
}

/**
 * Что за файл. Читает только лист «Сводка и история».
 * @param {ArrayBuffer | Uint8Array} bytes
 * @param {{loadXlsx?: () => Promise<any>}} [deps] loadXlsx — загрузка пакета xlsx (по умолчанию динамический import: основной пакет не тяжелеет)
 * @returns {Promise<{kind: 'company', inn: string} | {kind: 'registry'} | {kind: 'other'} | {kind: 'unreadable'}>}
 */
export async function inspectCompanyFile(bytes, { loadXlsx = () => import('xlsx') } = {}) {
  // Книга XLSX — ZIP-архив («PK»). Пакет xlsx прочитал бы и любой текст как «книгу без листов», поэтому подпись проверяется до чтения.
  const head = bytes instanceof ArrayBuffer ? new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength)) : bytes.subarray(0, 2)
  if (head.length < 2 || head[0] !== 0x50 || head[1] !== 0x4b) return { kind: 'unreadable' }
  const XLSX = await loadXlsx()
  let names
  try {
    // Первый проход — только имена листов (bookSheets: содержимое не читается). Фильтр sheets пакета сравнивает имя ТОЧНО, а лист в файле может
    // называться иначе по регистру и пробелам («Сводка и  История»), поэтому настоящее имя сначала находится по тому же ключу, что и на сервере.
    const listed = XLSX.read(bytes, { type: 'array', bookSheets: true })
    names = Array.isArray(listed?.SheetNames) ? listed.SheetNames : []
  } catch {
    return { kind: 'unreadable' }
  }
  const keys = names.map(labelKey)
  if (keys.includes(REGISTRY_KEY)) return { kind: 'registry' }
  const at = keys.indexOf(SHEET_KEY)
  if (at < 0) return { kind: 'other' }
  const realName = names[at]
  let book
  try {
    // Второй проход — только этот лист: остальные листы (арбитраж, финансы…) не разбираются.
    book = XLSX.read(bytes, { type: 'array', sheets: [realName], cellDates: false })
  } catch {
    return { kind: 'unreadable' }
  }
  const sheet = book?.Sheets?.[realName]
  if (!sheet) return { kind: 'unreadable' }
  let rows
  try {
    rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null, blankrows: false })
  } catch {
    return { kind: 'unreadable' }
  }
  return { kind: 'company', inn: innFromSummaryRows(rows) }
}

/**
 * Проверка файла перед отправкой. → текст отказа или null (файл той компании, что и карточка).
 * @param {ArrayBuffer | Uint8Array} bytes содержимое файла
 * @param {string | null | undefined} cardInn ИНН карточки (с любыми разделителями)
 * @param {{loadXlsx?: () => Promise<any>}} [deps]
 */
export async function companyFileProblem(bytes, cardInn, deps) {
  const expected = digitsOf(cardInn)
  if (!expected) return COMPANY_FILE_TEXT.card_without_inn
  const found = await inspectCompanyFile(bytes, deps)
  if (found.kind === 'unreadable') return COMPANY_FILE_TEXT.unreadable
  if (found.kind === 'registry') return COMPANY_FILE_TEXT.registry
  if (found.kind !== 'company') return COMPANY_FILE_TEXT.not_company
  if (!found.inn) return COMPANY_FILE_TEXT.inn_missing
  if (found.inn !== expected) return `Файл о другой компании: ИНН ${found.inn}, а в карточке — ИНН ${expected}. Выберите файл этой компании.`
  return null
}
