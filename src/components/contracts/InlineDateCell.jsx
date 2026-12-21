import { useRef } from 'react'
import { formatDateRu } from '../../utils/contractDates'

const CalendarIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="3" y="4" width="18" height="18" rx="2" />
    <path d="M16 2v4M8 2v4M3 10h18" />
  </svg>
)

// Аккуратная инлайн-дата: показывает форматированную дату (или «—») кнопкой,
// клик открывает нативный календарь (showPicker) через визуально скрытый input.
// task 426 — замена «сырых» <input type="date"> в реестре договоров; та же ячейка — в карточке договора.
// Стили `.inline-date*` — в ContractRegistry.css (карточка его подключает).
export default function InlineDateCell({ value, onChange, disabled, overdue }) {
  const ref = useRef(null)
  const openPicker = () => {
    if (disabled) return
    const el = ref.current
    if (!el) return
    try { el.showPicker() } catch { el.focus() }
  }
  return (
    <span className={`inline-date${value ? ' has-value' : ' is-empty'}${overdue ? ' is-overdue' : ''}${disabled ? ' is-disabled' : ''}`}>
      <button type="button" className="inline-date-btn" onClick={openPicker} disabled={disabled} title={value ? 'Изменить дату' : 'Указать дату'}>
        <CalendarIcon />
        <span className="inline-date-text">{value ? formatDateRu(value) : '—'}</span>
      </button>
      <input
        ref={ref}
        type="date"
        className="inline-date-native"
        value={value || ''}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        tabIndex={-1}
        aria-hidden="true"
      />
    </span>
  )
}
