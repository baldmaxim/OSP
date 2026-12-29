// Уголок блока: смотрит вправо, у раскрытого блока поворачивается вниз (стили .ctp-chev).
export const IconChevron = ({ size = 16 }) => (
  <svg
    width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
    aria-hidden="true" focusable="false"
  >
    <path d="m9 6 6 6-6 6" />
  </svg>
)
