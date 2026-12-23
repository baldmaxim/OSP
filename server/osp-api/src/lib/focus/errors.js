// Ошибки разбора выгрузки «Контур.Фокус». Ошибка файла — всегда машинный код и простой текст без содержимого ячеек:
// текст попадает в ответ API и в журнал, а в ячейках — данные организаций.

// Коды ошибок файла (результат { ok: false, code, detail }).
export const FOCUS_FILE_ERRORS = Object.freeze([
  'not_zip', // не ZIP или повреждённый архив
  'not_xlsx', // ZIP, но не книга Excel (в том числе .xlsm и другие форматы Office)
  'zip_unsupported', // шифрование, zip64, метод сжатия кроме 0 и 8, многотомный архив
  'zip_limit', // предел размера, числа частей или распаковки
  'xml_invalid', // XML повреждён или содержит запрещённое (DOCTYPE, сущности)
  'xml_limit', // предел глубины или числа элементов XML
  'cells_limit', // предел числа ячеек или строк листа
  'sheet_missing', // нет листа «Список организаций» (реестр) и листа «Сводка и история» (карточка компании)
  'sheet_ambiguous', // таких листов несколько
  'header_missing', // нет обязательных столбцов
  'header_duplicate', // два столбца одного импортируемого поля
  'parse_timeout', // дочерний процесс снят по времени
  'parse_memory', // достигнут предел кучи дочернего процесса (heapMb): свойство файла, воркер не повторяет
  'parse_crashed', // дочерний процесс упал, снят внешним сигналом (в том числе OOM-killer) или не ответил: временный сбой
  'parse_aborted', // разбор отменён вызывающим
  'result_too_large', // результат больше предела
  'company_inn_missing', // детальная выгрузка: в «Сводке и истории» нет ИНН или он некорректен
  'company_too_large', // детальная выгрузка: сведения больше предела (3 500 000 байт) даже после усечения списков и текстов дел
])

// Ошибка файла внутри разбора: ловится на границе parseFocusWorkbook и превращается в { ok: false, code, detail }.
export class FocusParseError extends Error {
  constructor(code, detail, extra = null) {
    super(detail)
    this.name = 'FocusParseError'
    this.code = code
    this.detail = detail
    this.extra = extra
  }
}

export const fileError = (code, detail, extra = null) => ({ ok: false, code, detail, ...(extra || {}) })
