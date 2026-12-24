// Разбор выгрузки «Мои контрагенты» (Контур.Фокус): чистый модуль без БД и сети.
//
// Воркер держит слот withWorkbookResource и вызывает runFocusParseChild (дочерний процесс с пределами времени, памяти и
// результата); parseFocusWorkbook — тот же разбор в текущем процессе (для тестов и дочернего процесса).
//   parseFocusWorkbook(buffer, { limits, reportDate }) → { ok: true, kind, sheet, columns, warnings, missingOptional, stats, rows } | { ok: false, code, detail };
//                                            kind — 'registry' (лист «Список организаций») или 'company' (детальная выгрузка, «Сводка и история», company.js)
//                                            строка: values (стандартный блок) и details (расширенные сведения focus_details без reportDate: у
//                                            реестра — часть «registry»); errors — пропуск строки, warnings (только реестр) — замечания; unknownColumns —
//                                            нераспознанные заголовки реестра; present строки — поля стандартного блока, что есть в файле
//   runFocusParseChild(buffer, { limits, timeoutMs, signal, reportDate }) → тот же результат + parse_timeout | parse_memory | parse_crashed |
//                                                                parse_aborted | result_too_large; промис — после close процесса
//   buildFocusData(row, { fileName, sheet, kind }) → focus_data без source.jobId;  comparableFocusData(focusData, { ogrn, fullName }) → строка для сравнения
//   reconcileRows({ rows, reportDate, cards, jobId, fileName, sheet, kind }) → решения по строкам (reconcile.js; чистая сверка с реестром)
// Коды ошибок файла — FOCUS_FILE_ERRORS; пределы — FOCUS_PARSE_LIMITS; поля и заголовки — FOCUS_FIELDS.
export { parseFocusWorkbook } from './parse.js'
export { runFocusParseChild } from './child.js'
export { buildFocusData, comparableFocusData, comparableFocusDetails, canonicalMoney, safeFileName, sourceKind, MAX_FILE_NAME_CHARS, FOCUS_DATA_KEYS, FOCUS_KINDS } from './focusData.js'
export { parseFocusCompanyWorkbook, COMPANY_SUMMARY_SHEET, COMPANY_SHEETS, DETAILS_VERSION } from './company.js'
export { FOCUS_PARSE_LIMITS, DETAILS_LIMITS, resolveLimits, resolveDetailsLimits } from './limits.js'
export {
  FOCUS_SKIP_CODES, reconcileRows, prepareRows, isHistoricalInnForm, normalizeInn, normalizeKpp, normalizeOgrn,
} from './reconcile.js'
export { FOCUS_FILE_ERRORS, FocusParseError } from './errors.js'
export {
  FOCUS_FIELDS, FOCUS_FIELD_BY_ID, FOCUS_SHEET_NAME, CHECK_TONE_RULES, checkTone,
} from './fields.js'
