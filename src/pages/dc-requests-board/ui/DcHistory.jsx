import { useEffect, useRef, useState } from 'react'
import { db } from '../../../api'
import { formatDateTimeRu } from '../../../utils/taskHelpers'

const EVENT_LABEL = {
  created: 'Создание',
  status_changed: 'Смена статуса',
  field_updated: 'Изменение поля',
  soft_deleted: 'В «Удаленные»',
  restored: 'Восстановление',
  file_attached: 'Файл прикреплён',
  file_replaced: 'Файл заменён',
  file_removed: 'Файл откреплён',
  file_moved: 'Файл перенесён',
}

// История изменений заявки (dc_request_audit_log), только чтение: вкладка «История» окна заявки и отдельное окно реестра. Читает сама
// при показе; revision растёт после каждой новой записи страницы — список перечитывается, прежний остаётся на экране и при сбое.
// Показать нечего, а чтение не удалось — это сбой, а не «Записей нет»: кнопка «Повторить».
export default function DcHistory({ requestId, revision = 0 }) {
  const [rows, setRows] = useState(null) // null — ещё читается или не прочитано
  const [failed, setFailed] = useState(false) // последнее чтение не удалось
  const [attempt, setAttempt] = useState(0)
  const seq = useRef(0)
  useEffect(() => {
    const now = ++seq.current
    const read = async () => {
      try {
        const { data, error } = await db
          .from('dc_request_audit_log')
          .select('*')
          .eq('dc_request_id', requestId)
          .order('changed_at', { ascending: false })
        if (error) throw error
        if (now === seq.current) { setRows(data || []); setFailed(false) }
      } catch (err) {
        console.error('Ошибка загрузки истории заявки:', err.message)
        if (now === seq.current) setFailed(true)
      }
    }
    read()
  }, [requestId, revision, attempt])
  const retry = () => { setRows(null); setFailed(false); setAttempt(n => n + 1) }

  if (failed && !rows?.length) {
    return (
      <div className="dcr-history-empty">
        <p>Не удалось загрузить.{' '}<button type="button" className="dc-retry" onClick={retry}>Повторить</button></p>
      </div>
    )
  }
  if (!rows) return <div className="loading">Загрузка...</div>
  if (!rows.length) {
    return (
      <div className="dcr-history-empty">
        <p>Записей нет.</p>
        <p className="dcr-history-hint">
          История ведётся с момента подключения этой функции — более ранние изменения
          не фиксировались.
        </p>
      </div>
    )
  }
  return (
    <ul className="audit-list">
      {rows.map(ev => (
        <li key={ev.id} className="audit-item">
          <div className="audit-meta">
            <span className="audit-type">{EVENT_LABEL[ev.event_type] || ev.event_type}</span>
            <span className="audit-date">{formatDateTimeRu(ev.changed_at)}</span>
          </div>
          <div className="audit-desc">{ev.description || '—'}</div>
          <div className="audit-who">
            {ev.changed_by_name || 'без имени'}
            {ev.changed_by_role ? ` (${ev.changed_by_role})` : ''}
          </div>
        </li>
      ))}
    </ul>
  )
}
