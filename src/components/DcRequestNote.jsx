import { useRef, useState } from 'react'
import AutoGrowTextarea from './AutoGrowTextarea'
import { DC_NOTE_MAX, notePreview } from '../utils/dcRequestNotes'

// Примечание заявки на ДС — выпадающая полоса под заявкой (05.11.2026; образец — примечание юриста в реестре
// договоров): заметки по ходу рассмотрения. Свёрнуто — текст одной строкой, раскрыто — поле: сохраняется при уходе
// из поля и по Ctrl+Enter, Esc отменяет правку. Не сохранилось — текст остаётся в поле, повтор — при следующем уходе.
// onSave(text) → { saved, text } — text отличается от написанного, если коллега успел изменить примечание.
export default function DcRequestNote({ value, open, onToggle, canEdit, onSave }) {
  const [unsaved, setUnsaved] = useState(null)
  const [saving, setSaving] = useState(false)
  const [merged, setMerged] = useState(false)
  const [resetKey, setResetKey] = useState(0)
  const [focusOnOpen, setFocusOnOpen] = useState(false)
  const cancelRef = useRef(false)
  const note = value || ''
  const shown = unsaved ?? note
  const preview = notePreview(shown)

  const handleToggle = () => {
    // Пустое поле открывают, чтобы писать; заполненное — чаще чтобы прочитать.
    setFocusOnOpen(!open && canEdit && !preview)
    onToggle()
  }

  const handleBlur = async (e) => {
    setFocusOnOpen(false)
    const typed = e.target.value
    if (cancelRef.current) {
      cancelRef.current = false
      setUnsaved(null)
      setResetKey(k => k + 1)
      return
    }
    if (typed.trim() === note) { setUnsaved(null); return }
    setSaving(true)
    setMerged(false)
    const result = await onSave(typed)
    if (result.saved) {
      setUnsaved(null)
      setMerged((result.text || '') !== typed.trim())
    } else {
      setUnsaved(typed)
    }
    setSaving(false)
  }

  return (
    <div className={`dcr-note${open ? ' is-open' : ''}`}>
      <div className="dcr-note-head">
        <button type="button" className="dcr-note-toggle" onClick={handleToggle} aria-expanded={open}>
          <span className="dcr-docs-chev" aria-hidden>{open ? '▼' : '▶'}</span>
          <span className="dcr-note-title">Примечание</span>
          {!open && (preview
            ? <span className="dcr-note-preview">{preview}</span>
            : <span className="dcr-note-add">добавить</span>)}
        </button>
        {saving ? <span className="dcr-note-status">Сохранение…</span>
          : unsaved !== null ? <span className="dcr-note-status is-error">Не сохранено</span>
            : merged ? <span className="dcr-note-status is-warn">Коллега изменил примечание, пока вы писали: сохранены оба текста</span>
              : null}
      </div>
      {open && (canEdit ? (
        <AutoGrowTextarea
          key={`${resetKey}:${shown}`}
          className="dcr-note-input"
          minHeight={52}
          rows={2}
          maxLength={DC_NOTE_MAX}
          defaultValue={shown}
          readOnly={saving}
          autoFocus={focusOnOpen}
          placeholder="Заметки по ходу рассмотрения ДС"
          aria-label="Примечание к заявке"
          onBlur={handleBlur}
          onKeyDown={(e) => {
            if (e.key === 'Escape') { cancelRef.current = true; e.currentTarget.blur() }
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) e.currentTarget.blur()
          }}
        />
      ) : (
        <div className="dcr-note-text">{note}</div>
      ))}
    </div>
  )
}

// Примечание заявки на компьютере (03.12.2026: «как в тендерах») — раскрывается кнопкой под номером заявки, блоком как
// «Примечание по тендеру»: заголовок и карандаш, правка — поле с «Сохранить» / «Отмена» (Ctrl+Enter — сохранить,
// Esc — отмена). Не сохранилось — поле остаётся открытым с написанным. onSave(text) → { saved, text }.
export function DcRequestNoteBlock({ value, canEdit, onSave }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [merged, setMerged] = useState(false)
  const [failed, setFailed] = useState(false)
  const typedRef = useRef('')
  const note = value || ''

  const startEdit = () => {
    typedRef.current = note
    setDraft(note)
    setFailed(false)
    setMerged(false)
    setEditing(true)
  }
  const cancel = () => { if (!saving) { setEditing(false); setFailed(false) } }
  const save = async () => {
    const typed = typedRef.current
    if (typed.trim() === note) { setEditing(false); setFailed(false); return }
    setSaving(true)
    setFailed(false)
    const result = await onSave(typed)
    setSaving(false)
    if (result.saved) {
      setEditing(false)
      setMerged((result.text || '') !== typed.trim())
    } else {
      setDraft(typed)
      setFailed(true)
    }
  }

  return (
    <div className="dcr-note-block">
      <div className="dcr-note-block-head">
        <span className="dcr-note-block-title">Примечание</span>
        {saving ? <span className="dcr-note-status">Сохранение…</span>
          : failed ? <span className="dcr-note-status is-error">Не сохранено</span>
            : merged ? <span className="dcr-note-status is-warn">Коллега изменил примечание, пока вы писали: сохранены оба текста</span>
              : null}
        {canEdit && !editing && (
          <button
            type="button"
            className="dcr-note-block-icon"
            onClick={startEdit}
            title={note ? 'Редактировать примечание' : 'Добавить примечание'}
            aria-label={note ? 'Редактировать примечание' : 'Добавить примечание'}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 20h9" />
              <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
            </svg>
          </button>
        )}
      </div>
      {editing ? (
        <div className="dcr-note-block-edit">
          <AutoGrowTextarea
            key={draft}
            className="dcr-note-block-input"
            minHeight={72}
            rows={3}
            maxLength={DC_NOTE_MAX}
            defaultValue={draft}
            readOnly={saving}
            autoFocus
            placeholder="Заметки по ходу рассмотрения ДС"
            aria-label="Примечание к заявке"
            onInput={(e) => { typedRef.current = e.target.value }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') cancel()
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save() }
            }}
          />
          <div className="dcr-note-block-actions">
            <button type="button" className="dcr-note-block-btn is-save" onClick={save} disabled={saving}>
              {saving ? 'Сохранение…' : 'Сохранить'}
            </button>
            <button type="button" className="dcr-note-block-btn" onClick={cancel} disabled={saving}>Отмена</button>
          </div>
        </div>
      ) : (
        <div className={`dcr-note-block-text${note ? '' : ' is-empty'}`}>{note || 'Примечание не заполнено'}</div>
      )}
    </div>
  )
}
