// Разбор выгрузки «Мои контрагенты» (Контур.Фокус): чистый модуль без БД и сети.
//
// Воркер держит слот withWorkbookResource и вызывает runFocusParseChild (дочерний процесс с пределами времени, памяти и
// результата); parseFocusWorkbook — тот же разбор в текущем процессе (для тестов и дочернего процесса).
//   parseFocusWorkbook(buffer, { limits })   → { ok: true, sheet, columns, warnings, missingOptional, stats, rows } | { ok: false, code, detail }
//   runFocusParseChild(buffer, { limits, timeoutMs, signal }) → тот же результат + parse_timeout | parse_memory | parse_crashed |
//                                                                parse_aborted | result_too_large; промис — после close процесса
//   buildFocusData(row, { fileName, sheet }) → focus_data без source.jobId;  comparableFocusData(focusData, { ogrn, fullName }) → строка для сравнения
//   reconcileRows({ rows, reportDate, cards, jobId, fileName, sheet }) → решения по строкам (reconcile.js; чистая сверка с реестром)
// Коды ошибок файла — FOCUS_FILE_ERRORS; пределы — FOCUS_PARSE_LIMITS; поля и заголовки — FOCUS_FIELDS.
export { parseFocusWorkbook } from './parse.js'
export { runFocusParseChild } from './child.js'
export { buildFocusData, comparableFocusData, canonicalMoney, safeFileName, MAX_FILE_NAME_CHARS, FOCUS_DATA_KEYS } from './focusData.js'
export { FOCUS_PARSE_LIMITS, resolveLimits } from './limits.js'
export {
  FOCUS_SKIP_CODES, reconcileRows, prepareRows, isHistoricalInnForm, normalizeInn, normalizeKpp, normalizeOgrn,
} from './reconcile.js'
export { FOCUS_FILE_ERRORS, FocusParseError } from './errors.js'
export {
  FOCUS_FIELDS, FOCUS_FIELD_BY_ID, FOCUS_SHEET_NAME, CHECK_TONE_RULES, checkTone,
} from './fields.js'
