// Иконки действий в строках таблиц — тот же outline-стиль, что у ToolbarIcons и
// бокового меню: viewBox 24, stroke currentColor. Заменяют эмодзи (✏️ 🗑️ ♻️ ↩️
// ✉️ 📋 🕒 📅 🔗), которые рисовались цветными картинками или квадратами.
// Иконка всегда декоративная (aria-hidden): подпись кнопки — aria-label.
function AiSvg({ size = 16, children }) {
  return (
    <svg
      width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true" focusable="false"
    >
      {children}
    </svg>
  )
}

export const IconPencil = ({ size }) => (
  <AiSvg size={size}><path d="M12 20h9" /><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" /></AiSvg>
)
// Облако Signal — тот же контур, что у строки «Путь к Signal» (SignalPathRow.jsx): экспорт файла заявки в Signal.
export const IconCloud = ({ size }) => (
  <AiSvg size={size}><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" /></AiSvg>
)
export const IconTrash = ({ size }) => (
  <AiSvg size={size}>
    <path d="M3 6h18" /><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6M14 11v6" />
  </AiSvg>
)
export const IconRestore = ({ size }) => (
  <AiSvg size={size}><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /></AiSvg>
)
export const IconLetter = ({ size }) => (
  <AiSvg size={size}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 7 9 6 9-6" /></AiSvg>
)
export const IconChecklist = ({ size }) => (
  <AiSvg size={size}>
    <rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4V3h6v1" />
    <path d="m9 12 2 2 4-4" />
  </AiSvg>
)
export const IconComment = ({ size }) => (
  <AiSvg size={size}><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></AiSvg>
)
export const IconClock = ({ size }) => (
  <AiSvg size={size}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></AiSvg>
)
export const IconCalendar = ({ size }) => (
  <AiSvg size={size}><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></AiSvg>
)
export const IconLink = ({ size }) => (
  <AiSvg size={size}>
    <path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5" />
    <path d="M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5" />
  </AiSvg>
)
// Победитель тендера — кубок в стиле бокового меню (вместо эмодзи).
export const IconTrophy = ({ size }) => (
  <AiSvg size={size}>
    <path d="M8 21h8" /><path d="M12 16v5" />
    <path d="M7 3h10v7a5 5 0 0 1-10 0V3Z" />
    <path d="M7 5H4v2a3 3 0 0 0 3 3" /><path d="M17 5h3v2a3 3 0 0 1-3 3" />
  </AiSvg>
)
export const IconCheck = ({ size }) => (
  <AiSvg size={size}><path d="M20 6 9 17l-5-5" /></AiSvg>
)
export const IconDownload = ({ size }) => (
  <AiSvg size={size}><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" /></AiSvg>
)
export const IconHistory = ({ size }) => (
  <AiSvg size={size}><path d="M3 3v5h5" /><path d="M3.05 13A9 9 0 1 0 6 5.3L3 8" /><path d="M12 7v5l3 2" /></AiSvg>
)
export const IconAlert = ({ size }) => (
  <AiSvg size={size}><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" /><path d="M12 9v4" /><path d="M12 17h.01" /></AiSvg>
)
export const IconAlertCircle = ({ size }) => (
  <AiSvg size={size}><circle cx="12" cy="12" r="9" /><path d="M12 8v4" /><path d="M12 16h.01" /></AiSvg>
)
export const IconInfo = ({ size }) => (
  <AiSvg size={size}><circle cx="12" cy="12" r="9" /><path d="M12 16v-5" /><path d="M12 8h.01" /></AiSvg>
)
// Лампочка — подсказки по экрану.
export const IconBulb = ({ size }) => (
  <AiSvg size={size}><path d="M9 18h6" /><path d="M10 21.5h4" /><path d="M9 14.5h6" /><path d="M15.1 14.5c.2-1 .7-1.7 1.4-2.5A5.9 5.9 0 0 0 18 8 6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.8 1.2 1.5 1.4 2.5" /></AiSvg>
)
export const IconRefresh = ({ size }) => (
  <AiSvg size={size}><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16" /><path d="M3 21v-5h5" /><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8" /><path d="M21 3v5h-5" /></AiSvg>
)
// Меню действий карточки — три точки по вертикали.
export const IconMore = ({ size }) => (
  <AiSvg size={size}><circle cx="12" cy="5" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="12" cy="19" r="1" /></AiSvg>
)
export const IconFlag = ({ size }) => (
  <AiSvg size={size}><path d="M4 22V4" /><path d="M4 4h12l-1.5 4L16 12H4" /></AiSvg>
)
export const IconArchive = ({ size }) => (
  <AiSvg size={size}><rect x="3" y="4" width="18" height="4" rx="1" /><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8" /><path d="M10 12h4" /></AiSvg>
)
export const IconSliders = ({ size }) => (
  <AiSvg size={size}><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12" /><circle cx="16" cy="6" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="18" cy="18" r="2" /></AiSvg>
)
// Порядок списка: свой (ручка перетаскивания), по дате — новые сверху (стрелка вниз), старые сверху (стрелка вверх).
export const IconSortManual = ({ size }) => (
  <AiSvg size={size}>
    <circle cx="9" cy="6" r="1" /><circle cx="15" cy="6" r="1" /><circle cx="9" cy="12" r="1" />
    <circle cx="15" cy="12" r="1" /><circle cx="9" cy="18" r="1" /><circle cx="15" cy="18" r="1" />
  </AiSvg>
)
export const IconSortNewest = ({ size }) => (
  <AiSvg size={size}><path d="M7 4v16" /><path d="m3 16 4 4 4-4" /><path d="M13 6h8M13 12h6M13 18h4" /></AiSvg>
)
export const IconSortOldest = ({ size }) => (
  <AiSvg size={size}><path d="M7 20V4" /><path d="m3 8 4-4 4 4" /><path d="M13 6h4M13 12h6M13 18h8" /></AiSvg>
)
// Свернуть колонку доски в полосу (стрелки к середине) и развернуть обратно (от середины).
export const IconColumnCollapse = ({ size }) => (
  <AiSvg size={size}><path d="M12 4v16" /><path d="m3 8 4 4-4 4" /><path d="m21 8-4 4 4 4" /></AiSvg>
)
export const IconColumnExpand = ({ size }) => (
  <AiSvg size={size}><path d="M12 4v16" /><path d="m7 8-4 4 4 4" /><path d="m17 8 4 4-4 4" /></AiSvg>
)
// Глаз — просмотр файла; перечёркнутый — убрать из списка.
export const IconEye = ({ size }) => (
  <AiSvg size={size}><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8Z" /><circle cx="12" cy="12" r="3" /></AiSvg>
)
export const IconEyeOff = ({ size }) => (
  <AiSvg size={size}>
    <path d="M9.9 4.2A10.9 10.9 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.2 3.2" />
    <path d="M6.6 6.6A18.4 18.4 0 0 0 1 12s4 8 11 8a10.8 10.8 0 0 0 5.4-1.4" />
    <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /><path d="m2 2 20 20" />
  </AiSvg>
)
// Картинка — скриншот в переписке.
export const IconImage = ({ size }) => (
  <AiSvg size={size}><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8.5" cy="9.5" r="1.5" /><path d="m21 16-5-5-9 9" /></AiSvg>
)
// Скачать файл ВОР отдела как есть («Исходный ВОР») и с вписанными ценами подрядчика («Расценённый ВОР», кабинет подрядчика, 25.11.2026):
// значки разные, чтобы кнопки не путались и без подписи.
export const IconFileDown = ({ size }) => (
  <AiSvg size={size}>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" />
    <path d="M12 11v6" /><path d="m9.5 14.5 2.5 2.5 2.5-2.5" />
  </AiSvg>
)
export const IconFileCheck = ({ size }) => (
  <AiSvg size={size}>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" />
    <path d="m9 14.5 2 2 4-4" />
  </AiSvg>
)
// Люди — участники тендера.
export const IconUsers = ({ size }) => (
  <AiSvg size={size}>
    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" />
    <path d="M22 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" />
  </AiSvg>
)
export const IconPlus = ({ size }) => (
  <AiSvg size={size}><path d="M12 5v14" /><path d="M5 12h14" /></AiSvg>
)
// Раскрыть/свернуть вложенные строки: повернуть на 90° (CSS) — «развёрнуто».
export const IconChevronRight = ({ size }) => (
  <AiSvg size={size}><path d="m9 6 6 6-6 6" /></AiSvg>
)
// Файл с загнутым углом («Файлы ВОР») и стрелка вниз у раскрывающихся кнопок (поворачивается CSS при aria-expanded).
export const IconFile = ({ size }) => (
  <AiSvg size={size}><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6" /></AiSvg>
)
export const IconChevronDown = ({ size }) => (
  <AiSvg size={size}><path d="m6 9 6 6 6-6" /></AiSvg>
)
// ГСР объекта (вкладка «ГСР», 09.12.2026): закрыть окно, загрузить файл, выбрать строки, позже срока, сдвиг от исходного
// графика, весь срок в ширину, исходный график, выше/ниже, в группу, подпозиция.
export const IconClose = ({ size }) => (
  <AiSvg size={size}><path d="M18 6 6 18" /><path d="m6 6 12 12" /></AiSvg>
)
export const IconUpload = ({ size }) => (
  <AiSvg size={size}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="m17 8-5-5-5 5" /><path d="M12 3v12" /></AiSvg>
)
export const IconSelect = ({ size }) => (
  <AiSvg size={size}><rect x="3" y="3" width="18" height="18" rx="3" /><path d="m8 12 3 3 5-6" /></AiSvg>
)
export const IconArrowUpRight = ({ size }) => (
  <AiSvg size={size}><path d="M7 17 17 7" /><path d="M8 7h9v9" /></AiSvg>
)
export const IconShift = ({ size }) => (
  <AiSvg size={size}><path d="M4 12h12" /><path d="m12 8 4 4-4 4" /><path d="M20 5v14" /></AiSvg>
)
export const IconFitWidth = ({ size }) => (
  <AiSvg size={size}><path d="M3 12h18" /><path d="m7 8-4 4 4 4" /><path d="m17 8 4 4-4 4" /></AiSvg>
)
export const IconBaseline = ({ size }) => (
  <AiSvg size={size}><path d="M12 3v12" /><path d="m8 11 4 4 4-4" /><path d="M4 21h16" /></AiSvg>
)
export const IconArrowUp = ({ size }) => (
  <AiSvg size={size}><path d="M12 19V5" /><path d="m5 12 7-7 7 7" /></AiSvg>
)
export const IconArrowDown = ({ size }) => (
  <AiSvg size={size}><path d="M12 5v14" /><path d="m19 12-7 7-7-7" /></AiSvg>
)
export const IconFolder = ({ size }) => (
  <AiSvg size={size}><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" /></AiSvg>
)
export const IconSubItem = ({ size }) => (
  <AiSvg size={size}><path d="M6 4v10a2 2 0 0 0 2 2h10" /><path d="m14 12 4 4-4 4" /></AiSvg>
)
