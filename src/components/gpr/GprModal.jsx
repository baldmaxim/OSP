// Окно вкладки «ГПР» (общая оболочка): заголовок, «Закрыть», Escape, возврат фокуса. Стили — GprWorkspace.css (gpr-modal*); на телефоне окно
// занимает весь экран. Фон не закрывает окно по щелчку: в окнах правки это стёрло бы набранное. busy — идёт запрос: закрыть окно (✕, кнопка,
// Escape) нельзя, пока он не закончится; footer — кнопки действия слева от «Закрыть» (closeLabel — «Отмена» у окон правки).
import { useEffect, useRef } from 'react'

// Открытые окна по порядку открытия: Escape закрывает только верхнее (редактор договора поверх окна работы).
const stack = []

export default function GprModal({ title, onClose, children, footer = null, wide = false, className = '', busy = false, closeLabel = 'Закрыть' }) {
  const ref = useRef(null)
  const busyRef = useRef(busy)
  busyRef.current = busy
  useEffect(() => {
    const previous = document.activeElement
    ref.current?.focus()
    return () => { if (previous instanceof HTMLElement && document.contains(previous)) previous.focus() }
  }, [])
  const token = useRef({})
  useEffect(() => {
    const mine = token.current
    stack.push(mine)
    return () => { stack.splice(stack.indexOf(mine), 1) }
  }, [])
  useEffect(() => {
    // Поверх окна открыт предпросмотр файла — Escape закрывает только его. Обработчик предпросмотра (document) убирает окно из страницы
    // до того, как событие дойдёт до window, поэтому здесь слушаем на перехвате: предпросмотр ещё на месте.
    const onKey = (e) => {
      if (e.key !== 'Escape' || document.querySelector('.s3-doc-preview-overlay') || stack[stack.length - 1] !== token.current) return
      e.stopPropagation()
      if (!busyRef.current) onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])
  return (
    <div className="gpr-modal-overlay" role="presentation">
      <div ref={ref} tabIndex={-1} className={`gpr-modal${wide ? ' gpr-modal--wide' : ''}${className ? ` ${className}` : ''}`} role="dialog" aria-modal="true" aria-label={title} aria-busy={busy || undefined}>
        <div className="gpr-modal-head">
          <h3 title={title}>{title}</h3>
          <button type="button" className="gpr-icon-btn" onClick={onClose} disabled={busy} aria-label="Закрыть">✕</button>
        </div>
        <div className="gpr-modal-body">{children}</div>
        <div className="gpr-modal-foot">
          {footer}
          <button type="button" className="gpr-btn" onClick={onClose} disabled={busy}>{closeLabel}</button>
        </div>
      </div>
    </div>
  )
}
