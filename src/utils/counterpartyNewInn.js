// ИНН нового контрагента на странице «Контрагенты» (форма и импорт из Excel): обязателен, если в названии есть форма
// организации (ИП, ООО, АО…). У физического лица его может не быть. Прежние карточки без ИНН правятся как раньше.
import { cleanInn } from './counterpartyIdentity.js'
import { legalFormsOf } from './counterpartySearch.js'
import { innProblem } from './tenderConceptAgreement.js'

export const NEW_INN_HINT = 'Обязателен для ИП, ООО, АО и других организаций. Для физического лица можно не указывать.'

// Форма, из-за которой нужен ИНН, или null. Самозанятый — физическое лицо.
const formNeedingInn = (name) => legalFormsOf(name).find((code) => code !== 'СЗ') ?? null
export const isInnRequired = (name) => formNeedingInn(name) !== null

// null — подходит, иначе причина. Указанный ИНН проверяется у всех; контрольную сумму не сверяем: 12 цифр бывают и у БИН.
export function newInnProblem(name, value) {
  const inn = cleanInn(value)
  if (inn) return innProblem(inn)
  const form = formNeedingInn(name)
  return form ? `не указан ИНН (для ${form} обязателен)` : null
}
