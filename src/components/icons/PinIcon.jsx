// Значок метки на карте — тот же контур, что у иконок действий (ActionIcons.jsx): viewBox 24, штрих currentColor.
// Ставится у адреса объекта на экране тендера как ссылка на карту. Значок декоративный: подпись — у ссылки (aria-label).
export default function PinIcon({ size = 16, className }) {
  return (
    <svg
      width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
      className={className} aria-hidden="true" focusable="false"
    >
      <path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z" />
      <circle cx="12" cy="10" r="2.5" />
    </svg>
  )
}
