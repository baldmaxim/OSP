// Значок «Отправка КП» (бумажный самолёт) — тот же outline-стиль, что у значков вкладок экрана тендера (ToolbarIcons).
export const IconSend = ({ size = 18 }) => (
  <svg
    width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
    aria-hidden="true" focusable="false"
  >
    <path d="m22 2-7 20-4-9-9-4z" />
    <path d="M22 2 11 13" />
  </svg>
)
// Уголок блока пакета: смотрит вправо, у раскрытого блока поворачивается вниз (стили .ctp-chev).
export const IconChevron = ({ size = 16 }) => (
  <svg
    width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
    aria-hidden="true" focusable="false"
  >
    <path d="m9 6 6 6-6 6" />
  </svg>
)
