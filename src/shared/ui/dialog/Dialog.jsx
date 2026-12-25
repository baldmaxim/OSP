import { useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled):not([type=hidden]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

// Сколько окон слоя открыто сейчас: пока открыто другое, закрывшееся окно не возвращает фокус на свою кнопку (её отнимет у нового).
let openCount = 0
// Открытые окна слоя от нижнего к верхнему: клавиши обрабатывает только верхнее.
const stack = []
const MODAL = '[aria-modal="true"]'
// На сколько пикселей надо стянуть панель (`sheet`) вниз, чтобы она закрылась.
const SHEET_CLOSE_PX = 80

/**
 * Модальное окно в `<body>`: `role="dialog"`, `aria-modal`, доступное имя из заголовка, Tab ходит по кругу внутри окна,
 * Escape закрывает (пока не `busy`), фокус после закрытия возвращается тому, кто открыл окно, прокрутка страницы под ним выключена.
 * Клик по подложке окно не закрывает (кнопка закрытия и Escape — единственные пути), если не задан `dismissOnBackdrop`.
 * Клавиши обрабатываются, только если событие — внутри этого окна или окно верхнее в слое, а поверх него нет другого модального
 * окна (`aria-modal`, например входа после истёкшей сессии): клавиши чужого окна окно не перехватывает.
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
 * @param {boolean} [props.sheet] На телефоне — панель у нижнего края: высота по содержимому, закрывается и свайпом вниз за шапку.
 * @param {boolean} [props.dismissOnBackdrop] Клик по подложке закрывает окно (пока не `busy`). Только для окон без ввода:
 *   случайный щелчок мимо не должен стирать набранное.
 */
export default function Dialog({ title, onClose, busy = false, footer = null, opener = null, closeLabel = 'Закрыть', size = 'md', className = '', dismissOnBackdrop = false, sheet = false, children }) {
  const titleId = useId()
  const ref = useRef(null)
  const openerRef = useRef(opener || (typeof document !== 'undefined' ? document.activeElement : null))
  const closeRef = useRef(onClose)
  const busyRef = useRef(busy)
  // Нажатие началось на подложке: выделение текста, отпущенное за окном, его не закрывает.
  const pressedOutside = useRef(false)
  closeRef.current = onClose
  busyRef.current = busy

  useEffect(() => {
    const node = ref.current
    const back = opener || openerRef.current
    openCount += 1
    if (node) stack.push(node)
    // Начальный фокус — на элементе с data-autofocus (если есть), иначе на самом окне.
    ;(node?.querySelector('[data-autofocus]') || node)?.focus({ preventScroll: true })
    // Окно убрано из страницы (а не перемонтировано, как в StrictMode) — фокус возвращается открывшему.
    return () => {
      openCount -= 1
      const at = stack.indexOf(node)
      if (at >= 0) stack.splice(at, 1)
      setTimeout(() => { if (openCount === 0 && !node?.isConnected && back?.isConnected) back.focus() }, 0)
    }
  }, [opener])

  useEffect(() => {
    const onKey = (event) => {
      const node = ref.current
      if (!node || stack[stack.length - 1] !== node) return
      // Событие из другого модального окна — не наше. Событие вне любого окна (фокус на странице) — наше, если чужое окно не лежит поверх:
      // это видно по тому, что лежит в центре экрана (порядок слоёв у окон разных слоёв приложения задают их z-index, а не порядок в DOM).
      const target = event.target instanceof Element ? event.target : null
      const owner = target?.closest(MODAL)
      if (owner) {
        if (owner !== node) return
      } else {
        const topmost = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2)?.closest(MODAL)
        if (topmost && topmost !== node) return
      }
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

  // Свайп вниз за шапку панели: окно идёт за пальцем, отпустили ниже порога — закрывается, иначе возвращается (как и прерванный
  // жест). Операция, начавшаяся посреди жеста, закрыться не даёт.
  const drag = useRef(null)
  const onDragStart = (event) => {
    if (busy || !window.matchMedia('(max-width: 40rem)').matches) return
    drag.current = { y: event.touches[0].clientY, dy: 0 }
  }
  const onDragMove = (event) => {
    if (!drag.current || !ref.current) return
    drag.current.dy = Math.max(0, event.touches[0].clientY - drag.current.y)
    ref.current.style.transition = 'none'
    ref.current.style.transform = `translateY(${drag.current.dy}px)`
  }
  const onDragEnd = (event) => {
    const dy = drag.current?.dy || 0
    drag.current = null
    if (dy > SHEET_CLOSE_PX && event.type !== 'touchcancel' && !busy) { onClose(); return }
    if (ref.current) { ref.current.style.transition = ''; ref.current.style.transform = '' }
  }
  const dragProps = sheet ? { onTouchStart: onDragStart, onTouchMove: onDragMove, onTouchEnd: onDragEnd, onTouchCancel: onDragEnd } : {}

  return createPortal(
    <div
      className={`sh-dialog-overlay${sheet ? ' is-sheet' : ''}`}
      onMouseDown={dismissOnBackdrop ? (event) => { pressedOutside.current = event.target === event.currentTarget } : undefined}
      onClick={dismissOnBackdrop ? (event) => {
        if (event.target === event.currentTarget && pressedOutside.current && !busy) onClose()
        pressedOutside.current = false
      } : undefined}
    >
      <div
        className={`sh-dialog sh-dialog--${size}${sheet ? ' is-sheet' : ''}${className ? ` ${className}` : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={busy || undefined}
        ref={ref}
        tabIndex={-1}
      >
        <div className="sh-dialog__head" {...dragProps}>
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
