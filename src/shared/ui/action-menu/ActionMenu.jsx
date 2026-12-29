import { useEffect, useId, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

const ITEM = '[role="menuitem"]:not(:disabled)'
const KEYS = ['Escape', 'Tab', 'ArrowDown', 'ArrowUp', 'Home', 'End']
const EDGE = 8
const GAP = 4
// Прокрутка сразу после открытия — от самого щелчка по кнопке у края (браузер докручивает к ней), меню она не закрывает.
const CLICK_SCROLL_MS = 250

// Под кнопкой, правые края вровень; снизу не помещается — над ней; не ближе EDGE к краю окна.
function place(menu, anchor) {
  const at = anchor.getBoundingClientRect()
  const { width, height } = menu.getBoundingClientRect()
  const below = at.bottom + GAP
  const top = below + height > window.innerHeight - EDGE ? at.top - height - GAP : below
  menu.style.left = `${Math.max(EDGE, Math.min(at.right - width, window.innerWidth - width - EDGE))}px`
  menu.style.top = `${Math.max(EDGE, Math.min(top, window.innerHeight - height - EDGE))}px`
}

/**
 * Меню действий у кнопки. Нарисовано, пока открыто: состояние и кнопку держит хозяин. Живёт в `<body>` с `data-popup` —
 * по этой метке окно под меню понимает, что Escape и щелчок мимо сейчас не его.
 *
 * @param {object} props
 * @param {HTMLElement} props.anchor Кнопка, у которой открыто меню.
 * @param {string} props.label Доступное имя меню.
 * @param {Array<object>} props.groups `{ key, caption?, note?, items }`; пункт —
 *   `{ key, label, icon?, tone?: 'danger', mark?, className?, current?, disabled?, onSelect }`, `mark` — цвет точки.
 *   Ложные группы и пункты пропускаются, группа без пунктов не рисуется.
 * @param {() => void} props.onClose Меню просит его убрать.
 * @param {'md' | 'sm'} [props.width] Ширина и вид: 17.5rem или 11rem.
 */
export default function ActionMenu({ anchor, label, groups, onClose, width = 'md' }) {
  const ref = useRef(null)
  const baseId = useId()
  // onClose может быть новой функцией на каждой отрисовке — слушатели из-за этого не переставляются.
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  // Место — после каждой отрисовки: высота меняется вместе с пунктами. Убранную кнопку мерить нечем.
  useLayoutEffect(() => { if (anchor.isConnected) place(ref.current, anchor) })

  useLayoutEffect(() => {
    const menu = ref.current
    const first = menu.querySelector(ITEM) || menu
    first.focus({ preventScroll: true })
  }, [anchor])

  useEffect(() => {
    const menu = ref.current
    const openedAt = performance.now()
    const close = () => closeRef.current()
    const onDown = (event) => { if (!menu.contains(event.target) && !anchor.contains(event.target)) close() }
    const onScroll = (event) => { if (performance.now() - openedAt > CLICK_SCROLL_MS && !menu.contains(event.target)) close() }
    const onKey = (event) => {
      const { key } = event
      if (!KEYS.includes(key) || (key !== 'Escape' && (event.altKey || event.ctrlKey || event.metaKey))) return
      // Клавиша меню дальше не идёт: окно под ним её не видит, в какой бы фазе ни слушало.
      event.preventDefault()
      event.stopImmediatePropagation()
      if (key === 'Escape' || key === 'Tab') {
        close()
        anchor.focus({ preventScroll: true })
        return
      }
      const items = [...menu.querySelectorAll(ITEM)]
      if (!items.length) return
      const at = items.indexOf(document.activeElement)
      const last = items.length - 1
      const next = { Home: 0, End: last, ArrowDown: at === last ? 0 : at + 1, ArrowUp: at <= 0 ? last : at - 1 }[key]
      items[next].focus()
    }
    // mousedown — на всплытии: обработчики окна под меню успевают увидеть его ещё открытым.
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', close)
    }
  }, [anchor])

  const choose = (item) => {
    closeRef.current()
    anchor.focus({ preventScroll: true })
    item.onSelect()
  }

  const shown = groups.filter(Boolean)
    .map((group) => ({ ...group, items: group.items.filter(Boolean) }))
    .filter((group) => group.items.length)

  return createPortal(
    <div ref={ref} className={`sh-action-menu sh-action-menu--${width}`} role="menu" aria-label={label} tabIndex={-1} data-popup="">
      {shown.map((group, index) => {
        const captionId = group.caption ? `${baseId}-${index}` : undefined
        return (
          <div key={group.key} className="sh-action-menu__group" role={captionId && 'group'} aria-labelledby={captionId}>
            {group.caption && <div id={captionId} className="sh-action-menu__caption">{group.caption}</div>}
            {group.items.map((item) => (
              <button
                key={item.key}
                type="button"
                role="menuitem"
                className={[
                  'sh-action-menu__item', item.tone === 'danger' && 'is-danger', item.mark && 'has-mark',
                  item.current && 'is-current', item.className,
                ].filter(Boolean).join(' ')}
                style={item.mark ? { '--sh-action-mark': item.mark } : undefined}
                aria-current={item.current ? 'true' : undefined}
                disabled={item.disabled}
                onClick={() => choose(item)}
              >{item.icon}{item.label}</button>
            ))}
            {group.note && <div className="sh-action-menu__note">{group.note}</div>}
          </div>
        )
      })}
    </div>,
    document.body,
  )
}
