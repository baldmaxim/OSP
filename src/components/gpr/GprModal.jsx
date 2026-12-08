// Окно вкладки «ГПР» (общая оболочка): заголовок, «Закрыть», Escape, возврат фокуса. Стили — GprWorkspace.css (gpr-modal*); на телефоне окно
// занимает весь экран. Фон не закрывает окно по щелчку: в окнах правки (этап 3в) это стёрло бы набранное.
import { useEffect, useRef } from 'react'

export default function GprModal({ title, onClose, children, footer = null, wide = false, className = '' }) {
  const ref = useRef(null)
  useEffect(() => {
    const previous = document.activeElement
    ref.current?.focus()
    return () => { if (previous instanceof HTMLElement && document.contains(previous)) previous.focus() }
  }, [])
  useEffect(() => {
    // Поверх окна открыт предпросмотр файла — Escape закрывает только его. Обработчик предпросмотра (document) убирает окно из страницы
    // до того, как событие дойдёт до window, поэтому здесь слушаем на перехвате: предпросмотр ещё на месте.
    const onKey = (e) => {
      if (e.key !== 'Escape' || document.querySelector('.s3-doc-preview-overlay')) return
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])
  return (
    <div className="gpr-modal-overlay" role="presentation">
      <div ref={ref} tabIndex={-1} className={`gpr-modal${wide ? ' gpr-modal--wide' : ''}${className ? ` ${className}` : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="gpr-modal-head">
          <h3 title={title}>{title}</h3>
          <button type="button" className="gpr-icon-btn" onClick={onClose} aria-label="Закрыть">✕</button>
        </div>
        <div className="gpr-modal-body">{children}</div>
        <div className="gpr-modal-foot">
          {footer}
          <button type="button" className="gpr-btn" onClick={onClose}>Закрыть</button>
        </div>
      </div>
    </div>
  )
}
