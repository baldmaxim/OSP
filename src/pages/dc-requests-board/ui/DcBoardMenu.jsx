import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { IconHistory, IconPencil, IconTrash } from '../../../components/icons/ActionIcons'

// Меню карточки («⋮»): открыть, переместить в колонку, история, изменить, удалить. На телефоне это единственный способ сменить колонку.
// Рисуется в <body>: колонка прокручивается и обрезала бы его. Закрывается щелчком мимо, Escape и прокруткой.
export default function DcBoardMenu({ req, anchor, set, canMove, blocked, waiting, canEdit, onAction, onClose }) {
  const ref = useRef(null)
  const [pos, setPos] = useState({ top: 0, left: 0 })

  useLayoutEffect(() => {
    const el = ref.current
    const at = anchor.getBoundingClientRect()
    const { width, height } = el.getBoundingClientRect()
    const below = at.bottom + 4
    setPos({
      left: Math.max(8, Math.min(at.right - width, window.innerWidth - width - 8)),
      top: below + height > window.innerHeight - 8 ? Math.max(8, at.top - height - 4) : below,
    })
    el.querySelector('button')?.focus({ preventScroll: true })
  }, [anchor])

  useEffect(() => {
    const onDown = (e) => { if (!ref.current?.contains(e.target)) onClose() }
    const onKey = (e) => {
      if (e.key === 'Escape') { onClose(); anchor.focus({ preventScroll: true }); return }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      e.preventDefault()
      const items = [...ref.current.querySelectorAll('button:not(:disabled)')]
      const at = items.indexOf(document.activeElement)
      items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
    }
    // Прокрутка, которую вызвал сам щелчок по «⋮», меню не закрывает.
    const openedAt = performance.now()
    const onScroll = (e) => { if (performance.now() - openedAt > 250 && !ref.current?.contains(e.target)) onClose() }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onClose)
    }
  }, [onClose, anchor])

  const act = (type, value) => { onClose(); onAction(req, type, value) }
  const current = set.valueOf(req)
  return createPortal(
    <div ref={ref} className="dc-menu" role="menu" aria-label="Действия с заявкой" style={pos}>
      <button type="button" role="menuitem" className="dc-menu-item" onClick={() => act('open')}>Открыть заявку</button>
      {canMove && (
        <div className="dc-menu-group">
          <div className="dc-menu-caption">Переместить в колонку</div>
          {set.columns.map(c => (
            <button
              key={c.value} type="button" role="menuitem" style={{ '--dcs': c.color }}
              className={`dc-menu-item dc-menu-status${c.value === current ? ' is-current' : ''}`}
              disabled={c.value === current || !!blocked || waiting}
              onClick={() => act('move', c.value)}
            >{c.label}</button>
          ))}
          {blocked && <div className="dc-menu-caption dcb-menu-note">{blocked}</div>}
        </div>
      )}
      <div className="dc-menu-group">
        <button type="button" role="menuitem" className="dc-menu-item" onClick={() => act('history')}><IconHistory size={14} />История</button>
        {canEdit && (
          <>
            <button type="button" role="menuitem" className="dc-menu-item" onClick={() => act('edit')}><IconPencil size={14} />Изменить</button>
            <button type="button" role="menuitem" className="dc-menu-item is-danger" onClick={() => act('delete')}><IconTrash size={14} />Удалить</button>
          </>
        )}
      </div>
    </div>,
    document.body,
  )
}
