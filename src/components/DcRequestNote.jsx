import { useRef, useState } from 'react'
import AutoGrowTextarea from './AutoGrowTextarea'
import { DC_NOTE_MAX, notePreview } from '../utils/dcRequestNotes'

// Примечание заявки на ДС — выпадающая полоса под заявкой (05.11.2026; образец — примечание юриста в реестре
// договоров): заметки по ходу рассмотрения. Свёрнуто — текст одной строкой, раскрыто — поле: сохраняется при уходе
// из поля и по Ctrl+Enter, Esc отменяет правку. Не сохранилось — текст остаётся в поле, повтор — при следующем уходе.
// onSave(text) → { saved, text } — text отличается от написанного, если коллега успел изменить примечание.
// draft — несохранённый текст этой заявки со страницы ({ text, base } | null), onDraft — изменить его: он переживает снятие карточки.
export default function DcRequestNote({ value, open, onToggle, canEdit, onSave, draft = null, onDraft }) {
  const [unsaved, setUnsaved] = useState(draft?.text ?? null)
  const [saving, setSaving] = useState(false)
  const [merged, setMerged] = useState(false)
  const [resetKey, setResetKey] = useState(0)
  const [focusOnOpen, setFocusOnOpen] = useState(false)
  const cancelRef = useRef(false)
  const typedRef = useRef(null) // набрано и ещё не ушло на запись; null — нечего писать
  const baseRef = useRef(draft ? draft.base : null)
  const note = value || ''
  const shown = unsaved ?? note
  const preview = notePreview(shown)

  const handleToggle = () => {
    // Пустое поле открывают, чтобы писать; заполненное — чаще чтобы прочитать.
    setFocusOnOpen(!open && canEdit && !preview)
    // Касание кнопки не всегда уводит фокус из поля (iOS): поле снимется без blur — пишем здесь.
    if (open && typedRef.current !== null) commit(typedRef.current)
    onToggle()
  }

  const commit = async (typed) => {
    typedRef.current = null
    if (typed.trim() === note) { setUnsaved(null); onDraft(null); return }
    setSaving(true)
    setMerged(false)
    const result = await onSave(typed, baseRef.current)
    if (result.saved) {
      setUnsaved(null)
      onDraft(null)
      setMerged((result.text || '') !== typed.trim())
    } else {
      setUnsaved(typed)
    }
    setSaving(false)
  }

  const handleBlur = (e) => {
    setFocusOnOpen(false)
    const typed = e.target.value
    if (cancelRef.current) {
      cancelRef.current = false
      typedRef.current = null
      onDraft(null)
      setUnsaved(null)
      setResetKey(k => k + 1)
      return
    }
    commit(typed)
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
          onInput={(e) => {
            const typed = e.target.value
            if (typedRef.current === null && unsaved === null) baseRef.current = value ?? null
            typedRef.current = typed
            onDraft(typed.trim() === note ? null : { text: typed, base: baseRef.current })
          }}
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
// Esc — отмена). Не сохранилось — поле остаётся открытым с написанным. onSave(text, base) → { saved, text }.
// draft — несохранённый текст этой заявки со страницы ({ text, base } | null): блок сняли со страницы (свернули, фильтр, вкладка,
// прокрутка) и вернули — поле открыто с ним и отметкой «Не сохранено». onDraft — изменить его; убирают только «Сохранить» и «Отмена».
export function DcRequestNoteBlock({ value, canEdit, onSave, draft: kept = null, onDraft }) {
  const [editing, setEditing] = useState(Boolean(kept))
  const [draft, setDraft] = useState(kept?.text ?? '')
  const [restored, setRestored] = useState(Boolean(kept))
  // Фокус — только по карандашу: строка, вернувшаяся при прокрутке, не должна утягивать экран к себе.
  const [focusField, setFocusField] = useState(false)
  const [saving, setSaving] = useState(false)
  const [merged, setMerged] = useState(false)
  const [failed, setFailed] = useState(false)
  const typedRef = useRef(kept?.text ?? '')
  const baseRef = useRef(kept ? kept.base : null)
  const note = value || ''

  const startEdit = () => {
    typedRef.current = note
    baseRef.current = value ?? null
    setDraft(note)
    setFocusField(true)
    setFailed(false)
    setMerged(false)
    setEditing(true)
  }
  const close = () => { onDraft(null); setEditing(false); setFailed(false); setRestored(false) }
  const cancel = () => { if (!saving) close() }
  const save = async () => {
    const typed = typedRef.current
    if (typed.trim() === note) { close(); return }
    setSaving(true)
    setFailed(false)
    const result = await onSave(typed, baseRef.current)
    setSaving(false)
    if (result.saved) {
      close()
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
          : failed || (restored && canEdit) ? <span className="dcr-note-status is-error">Не сохранено</span>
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
      {editing && canEdit ? (
        <div className="dcr-note-block-edit">
          <AutoGrowTextarea
            key={draft}
            className="dcr-note-block-input"
            minHeight={72}
            rows={3}
            maxLength={DC_NOTE_MAX}
            defaultValue={draft}
            readOnly={saving}
            autoFocus={focusField}
            placeholder="Заметки по ходу рассмотрения ДС"
            aria-label="Примечание к заявке"
            onInput={(e) => {
              const typed = e.target.value
              typedRef.current = typed
              onDraft(typed.trim() === note ? null : { text: typed, base: baseRef.current })
            }}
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
