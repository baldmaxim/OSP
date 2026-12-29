import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

// «Перенести в…» у файла в окне заявки (RequestDocs): кнопка и меню разделов — для сенсорного экрана и клавиатуры (мышью строку перетаскивают).
// Меню — в <body> (окно прокручивается и обрезало бы его), вид — как у меню «.md» (.doc-md-menu: по нему окно заявки узнаёт, что Escape —
// не ему). Закрывается щелчком мимо, Escape и прокруткой. docId — по нему RequestDocs находит кнопку перенесённого файла и возвращает фокус.
export default function DocMoveMenu({ docId, name, targets, onMove }) {
  const button = useRef(null)
  const menu = useRef(null)
  const [pos, setPos] = useState(null)
  const open = !!pos
  const choose = (key) => {
    setPos(null)
    button.current?.focus({ preventScroll: true })
    onMove(key)
  }

  useLayoutEffect(() => {
    if (!open) return
    const at = button.current.getBoundingClientRect()
    const { width, height } = menu.current.getBoundingClientRect()
    const below = at.bottom + 4
    setPos({
      left: Math.max(8, Math.min(at.right - width, window.innerWidth - width - 8)),
      top: below + height > window.innerHeight - 8 ? Math.max(8, at.top - height - 4) : below,
    })
    menu.current.querySelector('button')?.focus({ preventScroll: true })
  }, [open])

  useEffect(() => {
    if (!open) return undefined
    const close = () => setPos(null)
    const onDown = (e) => { if (!menu.current?.contains(e.target) && !button.current?.contains(e.target)) close() }
    const onKey = (e) => {
      if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); close(); button.current?.focus({ preventScroll: true }); return }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      e.preventDefault()
      const items = [...menu.current.querySelectorAll('button')]
      items[(items.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [open])

  return (
    <>
      <button
        ref={button} type="button" data-doc={docId} className={`rq-doc-move${open ? ' is-open' : ''}`} title="Перенести в другой раздел"
        aria-label={`Перенести в другой раздел: ${name}`} aria-haspopup="menu" aria-expanded={open}
        onClick={() => setPos(open ? null : { top: 0, left: 0 })}
      >⇅</button>
      {open && createPortal(
        <div ref={menu} className="doc-md-menu dc-md-menu" role="menu" aria-label={`Перенести: ${name}`} style={pos}>
          <div className="doc-md-menu-name">Перенести в…</div>
          {targets.map(t => <button key={t.key} type="button" role="menuitem" onClick={() => choose(t.key)}>{t.label}</button>)}
        </div>,
        document.body,
      )}
    </>
  )
}
