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
