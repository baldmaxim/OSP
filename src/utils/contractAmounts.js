// Суммы договора для реестра и карточки: генподрядный коэффициент и его подпись.
import { effectiveDocumentAmount } from './contractAmendments.js'

// Генподрядный коэффициент — наценка: во сколько сумма генподряда больше суммы
// подряда. 100 млн генподряда против 93 млн подряда → 107,5%.
export function gpMarkup(contract) {
  const dp = Number(effectiveDocumentAmount(contract))
  const dgp = Number(contract?.gp_amount)
  if (!Number.isFinite(dp) || !Number.isFinite(dgp) || dp === 0 || !dgp) return null
  return (dgp / dp) * 100
}

export function formatPercent(value) {
  if (value == null) return null
  return `${value.toLocaleString('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`
}
