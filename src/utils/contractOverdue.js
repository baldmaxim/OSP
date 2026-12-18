// Правило «Просрочено» для договора и ДС: есть плановая дата подписания (contracts.signed_date), она в прошлом, а документ
// не «Завершено». Одно правило на реестр и карточку договора — раньше оно жило только в ContractsPage.jsx (isOverdue).
//
// today — сегодняшняя дата ГГГГ-ММ-ДД (по умолчанию — дата по UTC, как считал реестр: toISOString().slice(0, 10));
// тесты и вызывающие, которым нужен «сегодня» по-своему, передают её сами. Сама плановая дата сравнивается по первым десяти
// знакам, поэтому подходит и «2026-12-18», и «2026-12-18T00:00:00+00:00».

export const todayIso = () => new Date().toISOString().slice(0, 10)

export function isContractOverdue(doc, today = todayIso()) {
  if (!doc?.signed_date || doc.status === 'completed') return false
  return String(doc.signed_date).slice(0, 10) < today
}
