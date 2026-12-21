// Запись полей и статуса договора с записью в «Историю» (contract_audit_log) — одна реализация на реестр договоров и
// карточку договора. Раньше «Историю» писали два свои кода (logContractEvent реестра и logEvent карточки), а правка
// поля, подписи юриста и подразделения и понятные ошибки миграций жили только в ContractsPage.jsx.
//
// Модуль не показывает сообщений (alert) и не трогает состояние React: он возвращает результат, а вызывающий сам
// обновляет таблицу или карточку, показывает message и после смены signal_link запускает сверку Signal
// (реестр: markSignalPending + checkSignalAfterSave). Доступ к базе — только через db из src/api.
import { db } from '../api'
import { LARIX_LINK_FIELD, LARIX_LINK_LABEL } from '../utils/contractLarix'
import { contractDivisionSaveError } from '../utils/contractDivision'
import { LAWYER_FIELD, LAWYER_LABEL, contractLawyerSaveError, lawyerNameById } from '../utils/contractLawyer'
import { STATUS_LABEL } from '../utils/contractStatus'
import { VOR_DIVISION_LABEL } from '../utils/vorDivisions'

// Задача 391: подписи полей, которые правят прямо в таблице и карточке (юрист, даты, примечание, пути, подразделение).
export const INLINE_FIELD_LABEL = {
  [LAWYER_FIELD]: LAWYER_LABEL,
  accepted_date: 'Дата принятия в работу ДП',
  signed_date: 'Дата подписания',
  notes: 'Примечание',
  folder_path: 'Путь к папке',
  signal_link: 'Путь к Signal',
  [LARIX_LINK_FIELD]: LARIX_LINK_LABEL,
  division: 'Подразделение',
}

export const SIGNAL_LINK_MIGRATION_HINT =
  'Не удалось сохранить путь к Signal: в базе не применена миграция 20260919_contract_signal_link.'

const currentRole = () => {
  try { return localStorage.getItem('userRole') || null } catch { return null }
}

// Универсальная запись в аудит-лог (task 187): одна строка «Истории» договора. Сбой журнала не роняет действие.
// Исключение при записи (сеть, сбой клиента) ловится и уходит в консоль как ошибка. Ответ базы `{ error }` адаптер db не
// бросает: строка «Истории» тогда не записана, а след — предупреждение (console.warn) в консоли; не ошибка, потому что
// тесты страниц падают на ошибках консоли. payload: { fieldName, oldValue, newValue, description }; actorName — ФИО автора.
export async function logContractEvent(contractId, eventType, payload = {}, actorName = null) {
  if (!contractId || !eventType) return
  try {
    const res = await db.from('contract_audit_log').insert([{
      contract_id: contractId,
      event_type: eventType,
      field_name: payload.fieldName || null,
      old_value: payload.oldValue ?? null,
      new_value: payload.newValue ?? null,
      description: payload.description || null,
      changed_by_role: currentRole(),
      changed_by_name: actorName || null,
    }])
    if (res?.error) console.warn('Ошибка записи истории договора:', res.error.message)
  } catch (err) {
    console.error('Ошибка записи истории договора:', err.message)
  }
}

// Текст отказа при записи поля: колонки ещё нет в базе — называем миграцию, а не сырой текст PostgREST.
export function contractFieldSaveError(field, error) {
  if (field === 'division') return contractDivisionSaveError(error)
  if (field === LAWYER_FIELD) return contractLawyerSaveError(error)
  if (field === 'signal_link' && (error?.code === 'PGRST204' || /signal_link/.test(error?.message || ''))) {
    return SIGNAL_LINK_MIGRATION_HINT
  }
  return 'Ошибка: ' + error?.message
}

// Правка одного поля договора. Параметры:
//   contractId, field, value — что писать (пустая строка → null);
//   contract — документ как он сейчас показан (по нему видно, изменилось ли значение; нет документа — ничего не пишем);
//   employees — справочник юристов (employeesById), чтобы в «Истории» юрист был ФИО, а не id;
//   actorName — ФИО автора для «Истории»;
//   onSaved(value) — необязательно: зовётся сразу после успешной записи в contracts, ДО записи в «Историю»
//     (реестр обновляет строку, не дожидаясь журнала).
// Результат: { ok: true, changed: false } — писать было нечего; { ok: true, changed: true, value } — записано;
// { ok: false, message, error } — не записано, message — готовый текст для показа.
export async function saveContractField({ contractId, field, value: rawValue, contract, employees, actorName, onSaved }) {
  const value = rawValue === '' ? null : rawValue
  if (!contract || (contract[field] ?? null) === value) return { ok: true, changed: false }
  try {
    const { error } = await db.from('contracts').update({ [field]: value }).eq('id', contractId)
    if (error) throw error
    if (onSaved) onSaved(value)
    // Подразделение и юрист — подписями, а не кодами: история читается людьми.
    const shown = (v) => (field === 'division' ? (VOR_DIVISION_LABEL[v] || null)
      : field === LAWYER_FIELD ? (lawyerNameById(employees, v) || null) : v)
    const before = shown(contract[field] ?? null)
    const after = shown(value)
    await logContractEvent(contractId, 'field_updated', {
      fieldName: field,
      oldValue: before,
      newValue: after,
      description: field === LAWYER_FIELD
        ? `${LAWYER_LABEL}: ${before || '—'} → ${after || '—'}`
        : `Изменено: ${INLINE_FIELD_LABEL[field] || field}`,
    }, actorName)
    return { ok: true, changed: true, value }
  } catch (error) {
    console.error('Ошибка сохранения:', error?.message)
    return { ok: false, message: contractFieldSaveError(field, error), error }
  }
}

// Смена статуса договора или ДС. oldStatus — статус, который был показан (для строки «Истории»).
// Результат: { ok: true } или { ok: false, message, error }.
export async function saveContractStatus({ contractId, status, oldStatus, actorName }) {
  try {
    const { error } = await db.from('contracts').update({ status }).eq('id', contractId)
    if (error) throw error
    await logContractEvent(contractId, 'status_changed', {
      fieldName: 'status',
      oldValue: oldStatus,
      newValue: status,
      description: `Статус изменён: ${STATUS_LABEL[oldStatus] || oldStatus} → ${STATUS_LABEL[status] || status}`,
    }, actorName)
    return { ok: true }
  } catch (error) {
    console.error('Ошибка изменения статуса:', error?.message)
    return { ok: false, message: 'Ошибка изменения статуса: ' + error?.message, error }
  }
}
