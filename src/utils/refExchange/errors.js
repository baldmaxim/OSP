// Обмен справочников: ответы сервера на запись, отмену и привязку файла — в понятный текст (без запросов и без React).
// Функции базы (migration/yandex/20270316_ref_exchange.sql) отвечают кодами и сообщениями:
//   42501 — нет входа или не администратор;
//   22023 «ref_exchange_row: <номер строки в p_rows, с 1>: <причина>» — ошибка строки, весь файл откатывается;
//   40001 «ref_exchange_stale: <код>: запись изменена после проверки» — запись правили после предпросмотра;
//   22023 «ref_exchange_limit: …» — строк больше предела;
//   P0002 — загрузка не найдена, 55000 — состояние не позволяет (уже отменена, к загрузке уже привязан файл);
//   57014 — база не уложилась в срок;
//   42883 / PGRST202 / 42P01 / PGRST205 — функции или таблицы обмена нет: прежний портал, миграции не применены (только если в сообщении
//   названа функция или таблица обмена: «нет другой функции» — не признак прежнего портала);
//   PGRST000–PGRST003, OSP_* и ответ без кода (обрыв, 502/503/504 шлюза) — до базы не дошло или ответа нет: исход неизвестен;
//   40003 (statement_completion_unknown — итог фиксации транзакции неизвестен) и прочие коды класса 40, кроме 40001, 40002, 40P01, — тоже
//   неизвестный исход, как обрыв связи: номер попытки сохраняется, предлагается «Проверить журнал и повторить»;
//   прочие коды PostgreSQL классов 22 (данные), 23 (ограничения), 42 (синтаксис и права), P0 (PL/pgSQL, в том числе P0001 без префикса
//   ref_exchange) и 40001 (сериализация), 40002 (нарушение ограничения при фиксации), 40P01 (взаимная блокировка) — окончательный отказ
//   базы: показываем её текст, номер попытки сбрасывается, повтор не предлагается.
import { TRUNCATED_RE, explainConflictReason } from './conflicts.js'
import { fileRowOfServerError } from './plan.js'

// Функции или таблицы обмена нет в базе: прежний портал (Supabase) или миграция 20270316 ещё не применена. Признак — код «нет функции /
// таблицы» И название функции или таблицы обмена в сообщении: иначе это другая ошибка базы (её текст и показываем), а не «прежний портал».
export const MISSING_CODES = ['42883', 'PGRST202', 'PGRST205', '42P01']
const EXCHANGE_NAMES_RE = /ref_exchange_(apply|revert|attach_file|imports)/
export function isMissingRefExchange(err) {
  if (!err) return false
  return MISSING_CODES.includes(String(err.code || '')) && EXCHANGE_NAMES_RE.test(String(err.message || err.details || ''))
}

// Исход операции неизвестен: ответа нет (обрыв, отмена запроса, страница ошибки шлюза без кода) или он пришёл не от функции — шлюз не
// дошёл до базы либо оборвал ожидание (PGRST000 — «Сервис данных недоступен», 125 с; PGRST001–003 — соединение, кэш схемы, пул; OSP_* —
// шлюз: права недоступны, запись остановлена, лимит запросов); сюда же 40003 и прочие коды класса 40, кроме окончательных 40001, 40002,
// 40P01: база ответила, но итог фиксации транзакции неизвестен. Запись могла выполниться — повтор безопасен только с тем же operation_id.
const NETWORK_RE = /failed to fetch|networkerror|network error|load failed|network request failed|aborted|timed? ?out|gateway|bad gateway|service unavailable/i
const UNKNOWN_CODE_RE = /^(PGRST00[0-3]|OSP_.+|40(?!001$|002$|P01$)[0-9A-Z]{3})$/
export function isNetworkFailure(err, status = null) {
  if (!err) return false
  const code = String(err.code || '')
  if (code) return UNKNOWN_CODE_RE.test(code)
  if (status === 0 || (Number(status) >= 500 && Number(status) < 600)) return true
  return NETWORK_RE.test(String(err.message || err.details || ''))
}

// Окончательные ответы функции записи: она отказала и ничего не записала — номер попытки (operation_id) больше не нужен. Всё прочее
// (обрыв, 5xx шлюза, незнакомая ошибка) — исход неизвестен: номер попытки сохраняется для повтора.
export const DEFINITE_APPLY_KINDS = ['row', 'stale', 'limit', 'forbidden', 'legacy', 'invalid', 'timeout', 'rejected']
export const isDefiniteApplyFailure = (kind) => DEFINITE_APPLY_KINDS.includes(kind)

const messageOf = (err) => String(err?.message || err?.details || (typeof err === 'string' ? err : '') || '')
// Причина без служебного префикса «ref_exchange…: »
const afterPrefix = (msg, prefix) => msg.replace(new RegExp(`^.*?${prefix}[^:]*:\\s*`), '').trim()

// Окончательный отказ базы по коду PostgreSQL (класс 22, 23, 42 или P0, из класса 40 — только 40001, 40002, 40P01): ответ дала база, а не
// обрыв связи (у обрыва кода нет). Прочие коды класса 40 (40003 — итог фиксации неизвестен) — неизвестный исход, см. UNKNOWN_CODE_RE.
const DB_REFUSAL_RE = /^((22|23|42|P0)[0-9A-Z]{3}|40001|40002|40P01)$/

// Ответ сервера → { kind, text, fileRow }. kind: legacy | forbidden | row | stale | limit | timeout | invalid | rejected | network | other.
// network — ответа нет или он пришёл не от базы (обрыв связи, 502/503/504 шлюза): неизвестно, выполнилась ли операция.
// payload — то, что отправлено (rowNos связывает номер строки сервера с номером строки Excel); action — что делали: apply | revert | attach;
// status — код ответа HTTP, если он известен (0 — до сервера не дошло).
export function explainServerError(err, { payload = null, action = 'apply', status = null } = {}) {
  const code = String(err?.code || '')
  const msg = messageOf(err)
  if (isMissingRefExchange(err)) {
    return { kind: 'legacy', text: 'Загрузка справочников доступна только в новом портале: в этой базе нет нужных функций.', fileRow: null }
  }
  if (code === '42501') {
    return { kind: 'forbidden', text: 'Нужны права администратора.', fileRow: null }
  }
  if (/ref_exchange_row:/.test(msg)) {
    const serverRow = Number((/ref_exchange_row:\s*(\d+)/.exec(msg) || [])[1]) || null
    const fileRow = fileRowOfServerError(payload, msg)
    const reason = msg.replace(/^.*?ref_exchange_row:\s*\d+:\s*/, '').trim() || 'ошибка значения'
    return {
      kind: 'row',
      fileRow,
      text: fileRow != null
        ? `Строка ${fileRow} файла: ${reason}`
        : `Строка ${serverRow ?? '?'} в отправленном списке: ${reason}`,
    }
  }
  // 40001 без названия ref_exchange_stale — обычный откат транзакции (сериализация, взаимная блокировка): текст базы, ниже («rejected»).
  if (/ref_exchange_stale/.test(msg)) {
    return { kind: 'stale', text: 'Запись изменена после проверки — проверьте файл заново.', fileRow: null }
  }
  if (/ref_exchange_limit/.test(msg)) {
    return { kind: 'limit', text: afterPrefix(msg, 'ref_exchange_limit') || 'В файле слишком много строк — разделите его.', fileRow: null }
  }
  if (code === '57014' || /statement timeout|canceling statement/i.test(msg)) {
    return { kind: 'timeout', text: 'Сервер не успел обработать файл — разделите его на части и загрузите по очереди.', fileRow: null }
  }
  if (code === 'P0002') {
    return { kind: 'invalid', text: 'Загрузка не найдена — обновите журнал.', fileRow: null }
  }
  if (/ref_exchange/.test(msg)) {
    const reason = afterPrefix(msg, 'ref_exchange')
    if (action === 'revert' && /уже отменена/.test(reason)) return { kind: 'invalid', text: 'Загрузка уже отменена — обновите журнал.', fileRow: null }
    return { kind: 'invalid', text: reason ? `Сервер отклонил запрос: ${reason}` : 'Сервер отклонил запрос.', fileRow: null }
  }
  if (DB_REFUSAL_RE.test(code) && !isNetworkFailure(err, status)) {
    const label = { apply: 'Сервер отклонил запись', revert: 'Сервер отклонил отмену', attach: 'Файл книги не привязан к загрузке' }[action] || 'Сервер отклонил запрос'
    return { kind: 'rejected', text: msg ? `${label}: ${msg}` : `${label}.`, fileRow: null }
  }
  if (isNetworkFailure(err, status)) {
    const text = {
      apply: 'Связь прервалась — неизвестно, записалась ли загрузка. Нажмите «Проверить журнал и повторить»: повтор не создаст вторую загрузку.',
      revert: 'Связь прервалась — неизвестно, отменена ли загрузка. Обновите журнал и проверьте её состояние.',
    }[action] || 'Связь прервалась — повторите действие.'
    return { kind: 'network', text, fileRow: null }
  }
  // Незнакомый отказ записи: исход неизвестен (kind остаётся other, номер попытки сохраняется — isDefiniteApplyFailure), повтор безопасен.
  if (action === 'apply') {
    return {
      kind: 'other',
      text: `Загрузка не подтверждена сервером${msg ? `: ${msg}` : ''}. Нажмите «Проверить журнал и повторить»: повтор не создаст вторую загрузку.`,
      fileRow: null,
    }
  }
  const label = { revert: 'Загрузка не отменена', attach: 'Файл книги не привязан к загрузке' }[action] || 'Запрос не выполнен'
  return { kind: 'other', text: msg ? `${label}: ${msg}` : label, fileRow: null }
}

// Ответ отмены с конфликтами → строки перечня: код записи и причина по-русски (conflicts.js). Сервер обрезает перечень на 1000 записях и
// добавляет в конец строку «и ещё N записей с конфликтами»: у неё truncated = true, это не запись.
export function conflictLines(conflicts) {
  return (Array.isArray(conflicts) ? conflicts : []).map((c) => {
    const raw = String(c?.reason ?? '').trim()
    return {
      rowId: String(c?.row_id ?? ''),
      reason: raw ? explainConflictReason(raw) : 'причина не названа',
      truncated: TRUNCATED_RE.test(raw),
    }
  })
}

// Сколько всего записей с конфликтами: поле total ответа (дополнение контракта: перечень — до 1000, число — полное); нет поля (прежний
// сервер) — число записей перечня плюс «и ещё N» из его последней строки.
export function conflictTotal(res, lines) {
  const total = Number(res?.total)
  const listed = lines.filter((l) => !l.truncated).length
  if (Number.isFinite(total) && total >= listed) return total
  const more = lines.filter((l) => l.truncated).reduce((n, l) => n + Number((TRUNCATED_RE.exec(l.reason) || [])[1] || 0), 0)
  return listed + more
}
