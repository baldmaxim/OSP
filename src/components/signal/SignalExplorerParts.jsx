// Мелкие части проводника окна «Экспорт в Signal»: значки папки и расширения файла, метка расширения. Стили — SignalExplorer.css (sgx-).
export const FolderIcon = () => (
  <svg className="sgx-ic-folder" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h5l2 2h8A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" />
  </svg>
)
export const ChevronIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
)
export const UpIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 19V5" /><path d="m5 12 7-7 7 7" /></svg>
)

// Цвет метки по расширению: PDF, таблицы, документы, чертежи; прочее — нейтральный.
export function extClass(ext) {
  const e = String(ext || '').toLowerCase()
  if (e === 'pdf') return 'is-pdf'
  if (/^xls/.test(e)) return 'is-xls'
  if (/^doc/.test(e)) return 'is-doc'
  if (e === 'dwg') return 'is-dwg'
  return ''
}
export const ExtBadge = ({ ext }) => (
  <span className={`sgx-ext ${extClass(ext)}`.trim()} aria-hidden="true">{ext ? String(ext).toUpperCase() : '—'}</span>
)
export const fileTypeText = (ext) => (ext ? `Файл ${String(ext).toUpperCase()}` : 'Файл')
