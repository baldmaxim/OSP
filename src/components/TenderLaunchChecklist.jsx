import { useEffect, useId, useRef, useState } from 'react'
import { TENDER_PROCEDURE_STATUS } from '../utils/tenderStatuses'
import { tenderObjectName } from '../utils/tenderDepartments'
import {
  LAUNCH_CHECKLIST_ITEMS, allLaunchChecked, launchChecklistMissing, toggleAllLaunch,
} from '../utils/tenderLaunchChecklist'
import './TenderLaunchChecklist.css'

// Окно «Чек-лист: запуск тендерной процедуры» (utils/tenderLaunchChecklist.js). Открывается при выборе статуса
// «Идет тендерная процедура» у тендера основного строительства; пропустить его нельзя: щелчок мимо окна ничего не
// делает, «Отмена», × и Escape оставляют прежний статус. Оформление — как у вторничного напоминания об обзвоне
// (TenderCallReminder) в этом же реестре: .modal, плитка-иконка, подзаголовок, кнопки btn-secondary / btn-primary.
// onConfirm(checked) — запись истории и статуса; исключение — текст ошибки в окне, окно остаётся открытым.

const IconChecklist = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M9 6h11" />
    <path d="M9 12h11" />
    <path d="M9 18h11" />
    <path d="m3 6 1.5 1.5L7 5" />
    <path d="m3 12 1.5 1.5L7 11" />
    <path d="m3 18 1.5 1.5L7 17" />
  </svg>
)

export default function TenderLaunchChecklist({ tender, onConfirm, onCancel }) {
  const titleId = useId()
  const [checked, setChecked] = useState({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const allRef = useRef(null)

  const missing = launchChecklistMissing(checked)
  const doneCount = LAUNCH_CHECKLIST_ITEMS.filter(i => checked[i.key]).length
  const all = allLaunchChecked(checked)
  const some = doneCount > 0 && !all

  useEffect(() => {
    if (allRef.current) allRef.current.indeterminate = some
  }, [some])

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !saving) onCancel() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onCancel, saving])

  const toggle = (key) => setChecked(prev => ({ ...prev, [key]: !prev[key] }))

  const confirm = async () => {
    if (missing.length > 0 || saving) return
    setSaving(true)
    setError('')
    try {
      await onConfirm(checked)
    } catch (err) {
      setError(err?.message || String(err))
      setSaving(false)
    }
  }

  const number = tender.public_tender_number

  return (
    <div className="modal-overlay">
      <div className="modal tlc-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="tlc-head">
          <span className="tlc-icon"><IconChecklist /></span>
          <div>
            <h3 id={titleId}>Чек-лист: запуск тендерной процедуры</h3>
            <p className="tlc-sub">
              {`Тендер № ${number ?? '—'} · ${tenderObjectName(tender, 'Объект не указан')}`}
              {tender.work_description ? ` · ${tender.work_description}` : ''}
            </p>
          </div>
          <button type="button" className="modal-close" onClick={onCancel} disabled={saving} aria-label="Отмена: статус не меняется">×</button>
        </div>

        <div className="tlc-body">
          <p className="tlc-lead">
            Статус «{TENDER_PROCEDURE_STATUS}» ставится после того, как отмечено: документы согласованы. Отметка
            сохранится в истории тендера.
          </p>
          <div className="tlc-toolbar">
            <span className="tlc-count">Согласовано: <b>{doneCount}</b> из {LAUNCH_CHECKLIST_ITEMS.length}</span>
            <label className="tlc-all">
              <input
                ref={allRef}
                type="checkbox"
                checked={all}
                onChange={() => setChecked(toggleAllLaunch)}
                disabled={saving}
              />
              Отметить все
            </label>
          </div>
          <ul className="tlc-list" role="group" aria-label="Пункты чек-листа">
            {LAUNCH_CHECKLIST_ITEMS.map(item => (
              <li key={item.key} className={`tlc-item${item.parent ? ' is-sub' : ''}${checked[item.key] ? ' is-checked' : ''}`}>
                <label className="tlc-row">
                  <span className="tlc-name">
                    {item.label}
                    {item.optional && <span className="tlc-optional">необязательно</span>}
                  </span>
                  <span className="tlc-agree">
                    <input
                      type="checkbox"
                      checked={!!checked[item.key]}
                      onChange={() => toggle(item.key)}
                      disabled={saving}
                      aria-label={`${item.label}: согласовано`}
                    />
                    Согласовано
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {missing.length > 0 && (
            <p className="tlc-blockers">Чтобы запустить тендерную процедуру, отметьте: {missing.join(', ')}.</p>
          )}
          {error && <p className="tlc-error" role="alert">Не сохранено: {error}</p>}
        </div>

        <div className="tlc-actions">
          <button type="button" className="btn-secondary" onClick={onCancel} disabled={saving}>
            Отмена — статус не менять
          </button>
          <button type="button" className="btn-primary" onClick={confirm} disabled={missing.length > 0 || saving}>
            {saving ? 'Сохраняем…' : 'Чек-лист закрыт — запустить'}
          </button>
        </div>
      </div>
    </div>
  )
}
