// Файл, брошенный мимо частей окна заявки (документы, переписка), браузер не открывает вместо страницы: недописанное не теряется.
// Свойства — на само окно: <div role="dialog" {...blockStrayDrop}>.
const withFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files')
export const blockStrayDrop = {
  onDragOver: (e) => { if (withFiles(e) && !e.defaultPrevented) { e.preventDefault(); e.dataTransfer.dropEffect = 'none' } },
  onDrop: (e) => { if (withFiles(e) && !e.defaultPrevented) e.preventDefault() },
}
