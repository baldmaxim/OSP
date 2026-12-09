// Обмен справочников: ответы сервера на запись, отмену и привязку файла — в понятный текст (без запросов и без React).
// Функции базы (migration/yandex/20270316_ref_exchange.sql) отвечают кодами и сообщениями:
//   42501 — нет входа или не администратор;
//   22023 «ref_exchange_row: <номер строки в p_rows, с 1>: <причина>» — ошибка строки, весь файл откатывается;
//   40001 «ref_exchange_stale: <код>: запись изменена после проверки» — запись правили после предпросмотра;
//   22023 «ref_exchange_limit: …» — строк больше предела;
//   P0002 — загрузка не найдена, 55000 — состояние не позволяет (уже отменена, к загрузке уже привязан файл);
//   57014 — база не уложилась в срок;
//   42883 / PGRST202 / 42P01 / PGRST205 — функции или таблицы нет: прежний портал, миграции не применены.
import { fileRowOfServerError } from './plan.js'

// Функции или таблицы обмена нет в базе: прежний портал (Supabase) или миграция 20270316 ещё не применена.
export const MISSING_CODES = ['42883', 'PGRST202', 'PGRST205', '42P01']
export function isMissingRefExchange(err) {
  if (!err) return false
  if (MISSING_CODES.includes(String(err.code || ''))) return true
  const msg = String(err.message || '')
  return /ref_exchange/.test(msg) && /does not exist|schema cache|could not find/i.test(msg)
}

// Ответа базы нет: обрыв связи, отмена запроса, страница ошибки шлюза (у ответа базы всегда есть код ошибки).
const NETWORK_RE = /failed to fetch|networkerror|network error|load failed|network request failed|aborted|timed? ?out|gateway|bad gateway|service unavailable/i
export function isNetworkFailure(err, status = null) {
  if (!err || String(err.code || '')) return false
  if (status === 0 || (Number(status) >= 500 && Number(status) < 600)) return true
  return NETWORK_RE.test(String(err.message || err.details || ''))
}

const messageOf = (err) => String(err?.message || err?.details || err || '')
// Причина без служебного префикса «ref_exchange…: »
const afterPrefix = (msg, prefix) => msg.replace(new RegExp(`^.*?${prefix}[^:]*:\\s*`), '').trim()

// Ответ сервера → { kind, text, fileRow }. kind: legacy | forbidden | row | stale | limit | timeout | invalid | network | other.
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
  if (/ref_exchange_stale/.test(msg) || code === '40001') {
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
  if (isNetworkFailure(err, status)) {
    const text = {
      apply: 'Связь прервалась — неизвестно, записалась ли загрузка. Нажмите «Проверить журнал и повторить»: повтор не создаст вторую загрузку.',
      revert: 'Связь прервалась — неизвестно, отменена ли загрузка. Обновите журнал и проверьте её состояние.',
    }[action] || 'Связь прервалась — повторите действие.'
    return { kind: 'network', text, fileRow: null }
  }
  const label = { apply: 'Загрузка не записана', revert: 'Загрузка не отменена', attach: 'Файл книги не привязан к загрузке' }[action] || 'Запрос не выполнен'
  return { kind: 'other', text: msg ? `${label}: ${msg}` : label, fileRow: null }
}

// Ответ отмены с конфликтами → строки для списка: «<код>: <причина>». Сервер обрезает список на 1000 записях и сам пишет «и ещё N».
export function conflictLines(conflicts) {
  return (Array.isArray(conflicts) ? conflicts : []).map((c) => ({
    rowId: String(c?.row_id ?? ''),
    reason: String(c?.reason ?? '').trim() || 'причина не названа',
  }))
}
