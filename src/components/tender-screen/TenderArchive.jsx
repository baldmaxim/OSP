import PersonName from '../PersonName'
import PaperclipIcon from '../icons/PaperclipIcon'
import { IconArchive } from '../icons/ActionIcons'

const isHttp = (href) => /^https?:\/\/\S+$/i.test(String(href || '').trim())

function ChevronDown({ size = 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="m6 9 6 6 6-6" />
    </svg>
  )
}

function ExternalIcon({ size = 12 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
    </svg>
  )
}

// «Архив» — прежние блоки шапки (тендерный пакет, ВОРы и РД, тендер на материалы) одной раскрывающейся таблицей.
// Без строк нет и кнопки: пустой «Архив» только отвлекает. Кнопка встаёт в строку вкладок панели, таблица — под неё
// (панель переносит её на следующую строку). rows — archiveRows() из модели; onDocs(row) — «Документы (N)».
export default function TenderArchive({ id, rows, open, onToggle, onDocs }) {
  if (!rows || rows.length === 0) return null
  return (
    <>
      <button type="button" className="tsc-arch-btn" aria-expanded={open} aria-controls={id} onClick={onToggle}>
        <IconArchive size={15} />
        Архив
        <span className="tender-tab-count">{rows.length}</span>
        <ChevronDown />
      </button>
      {open && (
        <div className="tsc-arch" id={id}>
          <table className="tsc-arch-t">
            <colgroup><col style={{ width: '20%' }} /><col style={{ width: '14%' }} /><col style={{ width: '24%' }} /><col style={{ width: '18%' }} /><col style={{ width: '24%' }} /></colgroup>
            <thead>
              <tr><th>Прежний блок шапки</th><th>Статус</th><th>Срок</th><th>Ответственный</th><th>Документы</th></tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key} data-archive={row.key}>
                  <td data-label="Прежний блок шапки">{row.title}</td>
                  <td data-label="Статус" className={row.status ? undefined : 'tsc-muted'}>{row.status || '—'}</td>
                  <td data-label="Срок" className={row.term ? 'ui-num' : 'tsc-muted'}>{row.term || '—'}</td>
                  <td data-label="Ответственный" className={row.who ? undefined : 'tsc-muted'}>{row.who ? <PersonName full={row.who} /> : '—'}</td>
                  <td data-label="Документы" className="tsc-arch-docs">
                    {row.link && (isHttp(row.link.href)
                      ? (
                        <a href={row.link.href} target="_blank" rel="noopener noreferrer">
                          {row.link.label}{row.link.external && <> <ExternalIcon /></>}
                        </a>
                      )
                      : <span className="tsc-path" title={row.link.href}>{row.link.href}</span>)}
                    {row.docs && onDocs && (
                      <button type="button" className="tsc-docs-btn" title={row.docs.label} onClick={() => onDocs(row)}>
                        <PaperclipIcon size={12} />
                        Документы ({row.docs.count===null?'…':row.docs.count||0})
                      </button>
                    )}
                    {!row.link && !(row.docs && onDocs) && <span className="tsc-muted">—</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}
