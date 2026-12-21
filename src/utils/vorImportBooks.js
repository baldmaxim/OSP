// Книги Excel «Файлов ВОР» для импорта позиций в состав тендера (вкладка «ВОР» экрана сотрудника) — без обращения к серверу.
//
// Файл ВОР (вложение s3_documents) и позиции ВОР (строки tender_estimate_items) — разные вещи: позиции появляются только после
// импорта книги. Здесь — какие вложения можно импортировать, как назвать ВОР и когда состав ведёт EstiMat.
import { versionGroups } from './docVersions.js'
import { hasNonEndedLink } from './estimatLiveUiModel.js'

// Книга Excel, которую понимает импорт (xlsx, xlsm, xls). PDF и прочее — только вложение.
export const isExcelFileName = (name) => /\.(xlsx|xlsm|xls)$/i.test(String(name || '').trim())

// Название ВОР при импорте — имя файла без расширения (как в окне импорта; пустое — «ВОР»).
export const estimateNameFromFile = (fileName) => String(fileName || '').replace(/\.[^.]+$/, '').trim() || 'ВОР'

// Актуальная книга: самая свежая текущая версия среди файлов Excel (прежние версии файла не берём). Нет книги — null.
export function currentExcelBook(docs) {
  for (const group of versionGroups(docs)) {
    if (isExcelFileName(group.current.file_name)) return group.current
  }
  return null
}

// Состав ВОР с этим названием ведёт EstiMat: у живого слота то же название и связь не отвязана (как в дереве документов,
// mergeLiveVorTree). Такой состав меняет выпуск в карточке связи, а не загрузка книги.
export const liveManagedEstimate = (slots, estimateName) => (slots || [])
  .some((slot) => !!estimateName && slot?.estimateName === estimateName && hasNonEndedLink(slot))

// Подсказка вместо окна импорта, когда состав ведёт EstiMat.
export const LIVE_MANAGED_HINT = 'Состав ВОР ведёт EstiMat — загрузите выпуск в карточке связи'

// Подсказка, когда связи EstiMat проверить не удалось: окно не открываем, чтобы не затереть состав, который ведёт EstiMat.
export const LIVE_UNKNOWN_HINT = 'Не удалось проверить связь с EstiMat — загрузите позиции позже или через «Импорт из Excel»'

// Подсказка, когда не удалось определить, к какому ВОР относится новая версия книги (иначе сохранение завело бы второй ВОР).
export const BOOK_UNRESOLVED_HINT = 'Не удалось определить ВОР для этой книги — загрузите позиции через «Импорт из Excel»'

// Ответы сводки EstiMat, при которых связей быть не может: интеграции нет у портала или тендера (404 без кода — прежний портал).
const LIVE_ABSENT_CODES = ['no_schema', 'not_configured', 'integration_disabled']

// Можно ли доверять списку живых слотов перед автоимпортом:
//   'absent'  — EstiMat здесь не используется (экран без живых ВОР, интеграция не настроена, прежний портал) — связей нет;
//   'ready'   — сводка прочитана, слоты известны;
//   'loading' — сводку ещё читают: окно не открываем, книга ждёт в очереди;
//   'unknown' — прочитать не удалось (сеть, EstiMat недоступен, чужие данные): окно не открываем, показываем подсказку.
// allowed — у экрана вообще есть живые ВОР; summary — сводка этого тендера (или null); hasData — какая-то сводка пришла, но не этого
// тендера и объекта; error — ошибка чтения (status, code) или null.
export function liveLinkCheck({ allowed, summary = null, hasData = false, error = null } = {}) {
  if (!allowed) return 'absent'
  if (summary) return 'ready'
  if (hasData) return 'unknown'
  if (error) return LIVE_ABSENT_CODES.includes(error.code) || (error.status === 404 && !error.code) ? 'absent' : 'unknown'
  return 'loading'
}
