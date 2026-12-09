import { useEffect, useRef } from 'react'
import { IconTrophy } from '../../icons/ActionIcons'
import { LAUNCH_CHECKLIST_EVENT } from '../../../utils/tenderLaunchChecklist'

// Окно «История изменений» тендера (раньше — вкладка «История»). Грузит и хранит историю страница (loadAuditLog при первом
// открытии окна): окно только показывает events / loading / error.
// Фокус: при открытии — на «Закрыть»; Esc, щелчок по подложке и «Закрыть» закрывают окно и возвращают фокус на значок
// (anchorRef); Tab ходит по кругу внутри окна.

const ROLE_LABEL = {
  employee: 'Сотрудник',
  contractor: 'Подрядчик',
  admin: 'Администратор',
}

const HISTORY_FIELD_LABELS = {
  work_description: 'Описание работ',
  supply_prices_access: 'Цены снабжения подрядчику',
  start_date: 'Дата начала',
  end_date: 'Дата окончания',
  tender_package_link: 'Ссылка на тендерный пакет',
  summary_proposal_link: 'Ссылка на сводную КП',
  responsible_contact_id: 'Ответственный по тендеру',
  cost_plan_responsible_id: 'Ответственный за план затрат',
  vor_responsible_id: 'Ответственный за ВОРы и РД',
  vor_sto_user_id: 'Ответственный СТО',
  object_id: 'Объект',
  notes: 'Примечание',
  participant_notes: 'Примечание участника',
  completion_letter_sent: 'Письмо о завершении',
  materials_proposal_link: 'Ссылка на КП по материалам',
  folder_path: 'Путь к папке',
}

function formatDateTime(dt) {
  if (!dt) return ''
  const d = new Date(dt)
  const dd = String(d.getDate()).padStart(2, '0')
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mi = String(d.getMinutes()).padStart(2, '0')
  return `${dd}.${mm}.${d.getFullYear()} ${hh}:${mi}`
}

function formatHistoryValue(val) {
  if (val === null || val === undefined) return '—'
  if (typeof val === 'string' || typeof val === 'number') return String(val)
  if (typeof val === 'object') {
    // Примечание участника хранится как { tc_id, cp_name, text } — показываем сам текст. Проверка text должна идти раньше
    // name, иначе вместо примечания отобразилось бы имя контрагента.
    if (val.text !== undefined) return val.text || '—'
    if (val.name) return val.name
    return JSON.stringify(val)
  }
  return String(val)
}

function eventIcon(eventType) {
  switch (eventType) {
    case 'created': return '🟢'
    case 'status_changed': return '🔄'
    case 'winner_assigned': return <span className="winner-icon"><IconTrophy size={14} /></span>
    case 'field_updated': return '📝'
    case 'participant_added': return '➕'
    case 'participant_removed': return '➖'
    case 'participant_status': return '📞'
    // Чек-лист запуска тендерной процедуры закрыт (utils/tenderLaunchChecklist.js).
    case LAUNCH_CHECKLIST_EVENT: return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden className="launch-checklist-icon">
        <path d="M9 6h11" /><path d="M9 12h11" /><path d="M9 18h11" />
        <path d="m3 6 1.5 1.5L7 5" /><path d="m3 12 1.5 1.5L7 11" /><path d="m3 18 1.5 1.5L7 17" />
      </svg>
    )
    default: return '•'
  }
}

const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

export default function TenderHistoryDialog({ open, onClose, anchorRef, events, loading, error }) {
  const dialogRef = useRef(null)
  const closeRef = useRef(null)
  const downOnOverlay = useRef(false)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  const close = () => {
    onCloseRef.current()
    anchorRef?.current?.focus()
  }
  const closeNow = useRef(close)
  closeNow.current = close

  useEffect(() => {
    if (!open) return undefined
    closeRef.current?.focus()
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        closeNow.current()
        return
      }
      if (e.key !== 'Tab') return
      const items = [...(dialogRef.current?.querySelectorAll(FOCUSABLE) || [])]
      if (!items.length) return
      const first = items[0]
      const last = items[items.length - 1]
      if (!dialogRef.current.contains(document.activeElement)) {
        e.preventDefault()
        first.focus()
      } else if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])

  if (!open) return null
  return (
    // Щелчок по подложке закрывает окно, только если и нажали, и отпустили на ней (выделение текста, выведенное за край окна,
    // его не закрывает). Закрываем по click, а не по mousedown: иначе браузер после mousedown уводит фокус с возвращённого значка.
    <div
      className="modal-overlay"
      onMouseDown={(e) => { downOnOverlay.current = e.target === e.currentTarget }}
      onClick={(e) => { if (downOnOverlay.current && e.target === e.currentTarget) close() }}
    >
      <div ref={dialogRef} className="modal tsc-hist-modal" role="dialog" aria-modal="true" aria-labelledby="tsc-hist-title">
        <div className="modal-header">
          <h3 id="tsc-hist-title">История изменений</h3>
          <button ref={closeRef} type="button" className="modal-close" aria-label="Закрыть" onClick={close}>×</button>
        </div>
        <div className="tsc-hist-body history-section">
          {loading ? (
            <div className="empty-state">Загрузка истории...</div>
          ) : error ? (
            <div className="empty-state">
              <p>Не удалось загрузить историю</p>
              <p className="hint">Ошибка: {error}</p>
              <p className="hint">Проверьте, что таблица <code>tender_audit_log</code> создана (миграция <code>20260506_tender_audit_log.sql</code>) и доступна для текущего пользователя.</p>
            </div>
          ) : events.length === 0 ? (
            <div className="empty-state">
              <p>Записей пока нет</p>
              <p className="hint">События будут появляться при создании тендера и изменении его данных</p>
            </div>
          ) : (
            <ul className="tender-history-timeline">
              {events.map((event) => {
                const fieldLabel = event.field_name ? (HISTORY_FIELD_LABELS[event.field_name] || event.field_name) : null
                const author = event.changed_by_name || ROLE_LABEL[event.changed_by_role] || event.changed_by_role || null
                return (
                  <li key={event.id} className={`history-event history-event-${event.event_type}`}>
                    <div className="history-event-marker" aria-hidden>{eventIcon(event.event_type)}</div>
                    <div className="history-event-body">
                      <div className="history-event-title">{event.description || event.event_type}</div>
                      {(event.event_type === 'status_changed' || event.event_type === 'field_updated') && (
                        <div className="history-event-diff">
                          {event.event_type === 'field_updated' && fieldLabel && <span className="history-field-name">{fieldLabel}: </span>}
                          <span className="history-old">{formatHistoryValue(event.old_value)}</span>
                          <span className="history-arrow">→</span>
                          <span className="history-new">{formatHistoryValue(event.new_value)}</span>
                        </div>
                      )}
                      <div className="history-event-meta">
                        <span>{formatDateTime(event.changed_at)}</span>
                        {author && <span> · автор: {author}</span>}
                      </div>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}
