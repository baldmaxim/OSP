// Новый контрагент на странице «Контрагенты» (форма и импорт из Excel) — только с ИНН. Прежние карточки без ИНН правятся как раньше.
import { cleanInn } from './counterpartyIdentity.js'
import { innProblem } from './tenderConceptAgreement.js'

// null — ИНН подходит, иначе причина. Контрольную сумму не сверяем: 12 цифр бывают и у БИН.
export function newInnProblem(value) {
  const inn = cleanInn(value)
  return inn ? innProblem(inn) : 'не указан ИНН'
}
