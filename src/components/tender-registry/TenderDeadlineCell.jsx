import { formatUntilDate } from '../../utils/dateRange'

// Ячейка «Приём КП»: срок приёма «до 30.11.2026» (дата целиком, без переноса) и, по свойству, строка «осталось N дн.».
//
// date      — срок приёма, 'YYYY-MM-DD'; нет даты — «—»;
// remaining — сколько дней осталось (число ≥ 0): строка «осталось N дн.» под сроком; null — не показывать
//             (когда и при скольких днях предупреждать, решает страница);
// label     — подпись ячейки на телефоне (data-label); null — без подписи.
export default function TenderDeadlineCell({ date, remaining = null, label = 'Приём КП', className = '' }) {
  const until = formatUntilDate(date)
  return (
    <td className={`tender-period-cell ui-num${className ? ` ${className}` : ''}`} data-label={label ?? undefined}>
      {until ? <span className="rg-until">{until}</span> : '—'}
      {Number.isFinite(remaining) && remaining >= 0 && <div className="rg-soon">осталось {remaining} дн.</div>}
    </td>
  )
}
