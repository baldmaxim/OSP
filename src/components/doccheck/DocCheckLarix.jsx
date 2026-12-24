import { useEffect, useState } from 'react'
import { db } from '../../api'
import { safeHttpUrl } from '../../utils/publicTenders'
import { IconLink } from '../icons/ActionIcons'

// Блок «Larix» карточки заявки: одна строка со ссылкой, правится прямо здесь (миграция 20270416). Читает и пишет свою колонку
// сам: без миграции блока нет, остальная карточка работает.
export default function DocCheckLarix({ requestId, canEdit, refreshKey }) {
  const [url, setUrl] = useState(undefined) // undefined — не прочитано или колонки нет
  const [draft, setDraft] = useState('')
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    db.from('doc_check_requests').select('larix_url').eq('id', requestId).maybeSingle()
      .then(({ data, error: e }) => {
        if (cancelled) return
        if (e) { console.warn('Не удалось прочитать ссылку Larix:', e.message); return }
        setUrl(data?.larix_url || '')
      })
    return () => { cancelled = true }
  }, [requestId, refreshKey])

  if (url === undefined || (!url && !canEdit)) return null

  const save = async (value) => {
    setBusy(true)
    setError('')
    const { data, error: e } = await db.from('doc_check_requests')
      .update({ larix_url: value || null }).eq('id', requestId).select('id')
    setBusy(false)
    if (e || !data?.length) { setError(`Не сохранено: ${e?.message || 'нет права на изменение'}`); return }
    setUrl(value)
    setDraft('')
    setEditing(false)
  }
  const link = safeHttpUrl(url)
  const showInput = canEdit && (editing || !url)

  return (
    <section className="dc-box dc-larix">
      <h4 className="dc-box-head">Larix</h4>
      {showInput ? (
        <form className="dc-larix-row" onSubmit={(e) => { e.preventDefault(); if (draft.trim()) save(draft.trim()) }}>
          <input type="text" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Вставьте ссылку" aria-label="Ссылка Larix" />
          <button type="submit" className="btn-secondary" disabled={busy || !draft.trim()}>{url ? 'Сохранить' : 'Добавить'}</button>
          {url && <button type="button" className="btn-secondary" disabled={busy} onClick={() => { setEditing(false); setError('') }}>Отмена</button>}
        </form>
      ) : (
        <div className="dc-larix-row">
          {link ? (
            <a className="dc-detail-mail dc-larix-link" href={link} target="_blank" rel="noopener noreferrer" title={url}>
              <IconLink size={14} /><span>{url}</span>
            </a>
          ) : <span className="dc-larix-link" title={url}><span>{url}</span></span>}
          {canEdit && <button type="button" className="btn-secondary" disabled={busy} onClick={() => { setDraft(url); setEditing(true) }}>Заменить</button>}
          {canEdit && <button type="button" className="btn-danger-soft" disabled={busy} onClick={() => save('')}>Удалить</button>}
        </div>
      )}
      {error && <p className="dc-box-text dc-larix-error" role="alert">{error}</p>}
    </section>
  )
}
