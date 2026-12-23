import { useState } from 'react'
import { financeHeading, formatCompactMoney, formatExactMoney, isNegativeMoney } from './focusModel.js'

export default function FocusFinances({ finance, note = null }) {
  const [exact, setExact] = useState(false)
  const formatMoney = exact ? formatExactMoney : formatCompactMoney
  const hasLoss = isNegativeMoney(finance.netProfit)

  return (
    <section className="cpf-card">
      <div className="cpf-section-head">
        <h4 className="cpf-heading">{financeHeading(finance.year)}</h4>
        <button type="button" className="btn-secondary" aria-pressed={exact} onClick={() => setExact((value) => !value)}>
          Точные суммы
        </button>
      </div>
      {note && <p className="cpf-caption">{note}</p>}
      <dl className="cpf-metrics">
        <div>
          <dt>Выручка</dt>
          <dd>{formatMoney(finance.revenue)}</dd>
        </div>
        <div>
          <dt>{hasLoss ? 'Чистый убыток' : 'Чистая прибыль'}</dt>
          <dd className={hasLoss ? 'cpf-loss' : undefined}>{formatMoney(finance.netProfit)}</dd>
        </div>
        <div>
          <dt>Баланс</dt>
          <dd>{formatMoney(finance.balance)}</dd>
        </div>
      </dl>
    </section>
  )
}
