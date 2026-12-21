import { useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled):not([type=hidden]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

// Сколько окон слоя открыто сейчас: пока открыто другое, закрывшееся окно не возвращает фокус на свою кнопку (её отнимет у нового).
let openCount = 0

/**
 * Модальное окно в `<body>`: `role="dialog"`, `aria-modal`, доступное имя из заголовка, Tab ходит по кругу внутри окна,
 * Escape закрывает (пока не `busy`), фокус после закрытия возвращается тому, кто открыл окно, прокрутка страницы под ним выключена.
 * Клик по подложке окно не закрывает: кнопка закрытия и Escape — единственные пути.
 *
 * @param {object} props
 * @param {string} props.title Заголовок окна (и его доступное имя).
 * @param {() => void} props.onClose Закрыть окно.
 * @param {boolean} [props.busy] Идёт операция, которую нельзя прервать: Escape и кнопка закрытия отключены.
 * @param {import('react').ReactNode} [props.footer] Нижняя полоса действий.
 * @param {HTMLElement | null} [props.opener] Кому вернуть фокус; по умолчанию — элемент в фокусе при открытии.
 * @param {string} [props.closeLabel] Доступное имя кнопки закрытия.
 * @param {'md' | 'wide'} [props.size] Ширина на широком экране: 40rem или 56rem.
 * @param {string} [props.className] Класс хозяина окна на самом окне (для его собственных стилей содержимого).
 */
export default function Dialog({ title, onClose, busy = false, footer = null, opener = null, closeLabel = 'Закрыть', size = 'md', className = '', children }) {
  const titleId = useId()
  const ref = useRef(null)
  const openerRef = useRef(opener || (typeof document !== 'undefined' ? document.activeElement : null))
  const closeRef = useRef(onClose)
  const busyRef = useRef(busy)
  closeRef.current = onClose
  busyRef.current = busy

  useEffect(() => {
    const node = ref.current
    const back = opener || openerRef.current
    openCount += 1
    // Начальный фокус — на элементе с data-autofocus (если есть), иначе на самом окне.
    ;(node?.querySelector('[data-autofocus]') || node)?.focus({ preventScroll: true })
    // Окно убрано из страницы (а не перемонтировано, как в StrictMode) — фокус возвращается открывшему.
    return () => {
      openCount -= 1
      setTimeout(() => { if (openCount === 0 && !node?.isConnected && back?.isConnected) back.focus() }, 0)
    }
  }, [opener])

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') {
        if (busyRef.current) return
        event.stopPropagation()
        closeRef.current()
        return
      }
      if (event.key !== 'Tab' || !ref.current) return
      const items = [...ref.current.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement)
      if (!items.length) { event.preventDefault(); return }
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      const inside = ref.current.contains(active)
      if (!inside) { event.preventDefault(); first.focus() }
      else if (event.shiftKey && (active === first || active === ref.current)) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [])

  useEffect(() => {
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = previous }
  }, [])

  return createPortal(
    <div className="sh-dialog-overlay">
      <div
        className={`sh-dialog sh-dialog--${size}${className ? ` ${className}` : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={busy || undefined}
        ref={ref}
        tabIndex={-1}
      >
        <div className="sh-dialog__head">
          <h2 className="sh-dialog__title" id={titleId}>{title}</h2>
          <button type="button" className="sh-dialog__close" onClick={onClose} disabled={busy} aria-label={closeLabel}>
            <span aria-hidden="true">×</span>
          </button>
        </div>
        <div className="sh-dialog__body">{children}</div>
        {footer && <div className="sh-dialog__foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  )
}
