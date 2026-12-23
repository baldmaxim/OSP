import { formatCaseCount, formatExactMoney, formatNumber } from './focusModel.js'

function ArbitrationRow({ label, proceedings }) {
  return (
    <div className="cpf-legal-row">
      <dt>{label}</dt>
      <dd className="cpf-case-values">
        <span>{formatCaseCount(proceedings.count)}</span>
        <strong>{formatExactMoney(proceedings.amount)}</strong>
      </dd>
    </div>
  )
}

export default function FocusLegal({ arbitration, enforcement, arbitrationNote = null, enforcementNote = null }) {
  return (
    <div className="cpf-legal">
      <section className="cpf-card">
        <h4 className="cpf-heading">Арбитраж за 12 месяцев</h4>
        {arbitrationNote && <p className="cpf-caption">{arbitrationNote}</p>}
        <dl className="cpf-legal-list">
          <ArbitrationRow label="Ответчик" proceedings={arbitration.defendant} />
          <ArbitrationRow label="Истец" proceedings={arbitration.plaintiff} />
        </dl>
      </section>
      <section className="cpf-card">
        <h4 className="cpf-heading">Исполнительные производства</h4>
        {enforcementNote && <p className="cpf-caption">{enforcementNote}</p>}
        <dl className="cpf-legal-list">
          <div className="cpf-legal-row">
            <dt>Количество</dt>
            <dd>{formatNumber(enforcement.count)}</dd>
          </div>
          <div className="cpf-legal-row">
            <dt>Сумма</dt>
            <dd><strong>{formatExactMoney(enforcement.amount)}</strong></dd>
          </div>
        </dl>
      </section>
    </div>
  )
}
