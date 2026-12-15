import { useState } from 'react'
import PaperclipIcon from '../icons/PaperclipIcon'
import { IconPencil, IconTrash } from '../icons/ActionIcons'
import { isWebLink, kpEstimateVersionLabel } from '../../utils/kpRegistrySources'
import './KpRates.css'

// Ячейка «Документ (ВОР)» реестра КП (миграция 20261122): откуда взята расценка.
//  • КП из файла — скрепка: файл КП, сохранённый вместе с ценами (открывается просмотром); имя файла и ВОР позиции — в подсказке
//    (10.12.2026, владелец: в ячейке только скрепка); файла нет (загружен не через окно КП или удалён) — прочерк с подсказкой;
//  • цена с сайта — «кабинет подрядчика»;
//  • добавлена вручную — пометка, файл или ссылка (адрес — в новой вкладке, сетевой путь — скопировать), примечание,
//    а с правом правки реестра — «изменить» и «удалить».
// Версия ВОР (Э2: «на версию N от … (прежняя/текущая)») — в той же строке подсказки, ячейка остаётся скрепкой.
const vorLine = (row) => [row.estimate_name ? `ВОР: ${row.estimate_name}` : '', kpEstimateVersionLabel(row)].filter(Boolean).join(' · ')

export default function KpRateDocCell({ row, canEdit, onOpenFile, onEdit, onDelete }) {
  const [copied, setCopied] = useState(false)
  const kind = row.source_kind
  const fileHint = [`Открыть: ${row.source_doc_name || 'файл'}`, vorLine(row)].filter(Boolean).join('\n')
  const file = row.source_doc_id ? (
    <button type="button" className="kpr-doc-file kpr-doc-clip" onClick={() => onOpenFile(row)} title={fileHint} aria-label={fileHint}>
      <PaperclipIcon size={15} />
    </button>
  ) : null
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(row.source_url)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch { /* без доступа к буферу — путь виден в подсказке */ }
  }
  if (kind === 'kp') {
    return (
      <div className="kpr-doc">
        {file || (
          <span className="kpr-doc-muted"
            title={['Файла КП нет: цены загружены без сохранённого файла (или файл удалён)', vorLine(row)].filter(Boolean).join('\n')}>—</span>
        )}
      </div>
    )
  }
  if (kind === 'site') {
    return (
      <div className="kpr-doc">
        <span className="kpr-tag is-site" title="Цена, которую подрядчик ввёл в кабинете на сайте (тендер завершён)">кабинет подрядчика</span>
      </div>
    )
  }
  if (kind === 'manual') {
    return (
      <div className="kpr-doc">
        <span className="kpr-tag is-manual">добавлено вручную</span>
        {file}
        {!file && row.source_url && (isWebLink(row.source_url)
          ? <a className="kpr-doc-file" href={row.source_url} target="_blank" rel="noopener noreferrer" title={row.source_url}><span>Открыть документ</span></a>
          : <button type="button" className="kpr-link-btn" onClick={copy} title={`${row.source_url} — сетевой путь, нажмите, чтобы скопировать`}>
            {copied ? 'Путь скопирован' : 'Скопировать путь к документу'}
          </button>)}
        {row.note && <span className="kpr-doc-note" title={row.note}>{row.note.length > 120 ? `${row.note.slice(0, 120)}…` : row.note}</span>}
        {canEdit && (
          <span className="kpr-doc-actions">
            <button type="button" className="kpr-icon-btn" onClick={() => onEdit(row)} aria-label={`Изменить расценку: ${row.item_name}`} title="Изменить">
              <IconPencil size={14} />
            </button>
            <button type="button" className="kpr-icon-btn is-danger" onClick={() => onDelete(row)} aria-label={`Удалить расценку: ${row.item_name}`} title="Удалить">
              <IconTrash size={14} />
            </button>
          </span>
        )}
      </div>
    )
  }
  return <span className="rr-tender-empty">—</span>
}
