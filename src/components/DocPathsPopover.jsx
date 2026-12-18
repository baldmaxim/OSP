import { useEffect, useRef, useState } from 'react'
import AnchoredPopover from './AnchoredPopover'
import { LARIX_LINK_FIELD, LARIX_NAME } from '../utils/contractLarix'
import './DocPathsPopover.css'

// Окно правки трёх путей договора или ДС — папка, Signal, Larix.CPM — одним окном под кнопкой (anchor). Вынесено из
// DocLinkMarks: окно открывают и значки путей реестра, и кнопка «Изменить пути» карточки договора, а сама правка одна.
//
//   doc      — документ (его пути показываются в полях);
//   anchor   — кнопка, у которой окно открыто (null — окна нет);
//   focus    — поле, куда ставится фокус при открытии (ключ из PATH_FIELDS); не задано — первое;
//   label    — «договора № 5/26»: для заголовка и подписи окна;
//   onSave(поле, значение) — промис записи одного пути: false — не сохранилось, сообщение уже показал вызывающий (так у
//     реестра — alert), окно остаётся открытым; { ok: false, message } — не сохранилось, сообщение показывает само окно (в
//     нём же, красным); всё остальное — сохранилось;
//   onClose  — закрыть окно (после записи, «Отмена», Escape, нажатие мимо, если ничего не набрано);
//   onDirtyChange(bool) — в полях набрано то, чего ещё нет в договоре (вызывающий не уводит человека, не спросив);
//   onBusyChange(bool)  — идёт запись: окно не закрывается, вызывающий не закрывает его своей кнопкой (карандаш у значков).
// Нажатие мимо окна с набранным текстом его не закрывает: набранное не пропадает, закрывают «Отмена» или Escape.

export const PATH_FIELDS = [
  { key: 'folder_path', label: 'Путь к папке', placeholder: '\\\\su10-fs\\Договоры\\ЖК Алия\\СУ-2-АЛ' },
  { key: 'signal_link', label: 'Ссылка на Signal', placeholder: 'https://… папка договора в Signal' },
  { key: LARIX_LINK_FIELD, label: `Ссылка на ${LARIX_NAME}`, placeholder: 'https://cpm.su10.larix.ru/contract/…' },
]

const valueOf = (doc, key) => String(doc?.[key] ?? '').trim()

export default function DocPathsPopover({ doc, anchor, focus = null, label = 'документа', onSave, onClose, onDirtyChange, onBusyChange }) {
  const [draft, setDraft] = useState(() => Object.fromEntries(PATH_FIELDS.map(f => [f.key, valueOf(doc, f.key)])))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  const dirty = PATH_FIELDS.some(f => (draft[f.key] || '').trim() !== valueOf(doc, f.key))
  const close = () => { if (!saving) onClose() }

  // Состояние окна — наверх: «есть несохранённое» и «идёт запись». Окно закрылось — оба сняты.
  const notify = useRef({})
  notify.current = { onDirtyChange, onBusyChange }
  useEffect(() => { notify.current.onDirtyChange?.(dirty) }, [dirty])
  useEffect(() => { notify.current.onBusyChange?.(saving) }, [saving])
  useEffect(() => () => {
    notify.current.onDirtyChange?.(false)
    notify.current.onBusyChange?.(false)
  }, [])

  const save = async (e) => {
    e.preventDefault()
    if (saving) return
    setSaving(true)
    setError('')
    try {
      for (const f of PATH_FIELDS) {
        const next = (draft[f.key] || '').trim()
        if (next === valueOf(doc, f.key)) continue
        const res = await onSave(f.key, next)
        if (res === false) return
        if (res && typeof res === 'object' && res.ok === false) {
          if (mounted.current) setError(res.message || 'Не удалось сохранить')
          return
        }
      }
      onClose()
    } finally {
      if (mounted.current) setSaving(false)
    }
  }

  return (
    <AnchoredPopover anchor={anchor} onClose={close} canClose={() => !dirty && !saving} label={`Пути ${label}`} className="dlm-pop">
      <form onSubmit={save}>
        <div className="dlm-pop-title">Пути {label}</div>
        {PATH_FIELDS.map((f, i) => (
          <label key={f.key} className="dlm-pop-field">
            <span className="dlm-pop-label">{f.label}</span>
            <input
              type="text"
              className="dlm-pop-input"
              value={draft[f.key] || ''}
              onChange={(e) => setDraft(prev => ({ ...prev, [f.key]: e.target.value }))}
              placeholder={f.placeholder}
              autoFocus={focus ? focus === f.key : i === 0}
              disabled={saving}
              spellCheck={false}
            />
          </label>
        ))}
        {error && <p className="dlm-pop-error" role="alert">{error}</p>}
        <div className="dlm-pop-actions">
          <button type="submit" className="dlm-pop-save" disabled={saving || !dirty}>{saving ? 'Сохраняем…' : 'Сохранить'}</button>
          <button type="button" className="dlm-pop-cancel" onClick={close} disabled={saving}>Отмена</button>
          <span className="dlm-pop-hint">Пустое поле — путь не указан</span>
        </div>
      </form>
    </AnchoredPopover>
  )
}
