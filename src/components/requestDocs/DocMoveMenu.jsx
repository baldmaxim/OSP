import { useRef, useState } from 'react'
import { ActionMenu } from '../../shared/ui/action-menu'

// «Перенести в…» у файла в окне заявки (RequestDocs): кнопка и меню разделов — для сенсорного экрана и клавиатуры (мышью строку
// перетаскивают). Само меню — общий ActionMenu: в <body>, с меткой data-popup, по ней окно заявки узнаёт, что Escape и щелчок мимо —
// не ему. docId — по нему RequestDocs находит кнопку перенесённого файла и возвращает фокус.
export default function DocMoveMenu({ docId, name, targets, onMove }) {
  const button = useRef(null)
  const [open, setOpen] = useState(false)
  const groups = [{
    key: 'move',
    caption: 'Перенести в…',
    items: targets.map(t => ({ key: t.key, label: t.label, onSelect: () => onMove(t.key) })),
  }]

  return (
    <>
      <button
        ref={button} type="button" data-doc={docId} className={`rq-doc-move${open ? ' is-open' : ''}`} title="Перенести в другой раздел"
        aria-label={`Перенести в другой раздел: ${name}`} aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen(o => !o)}
      >⇅</button>
      {open && <ActionMenu anchor={button.current} width="sm" label={`Перенести: ${name}`} groups={groups} onClose={() => setOpen(false)} />}
    </>
  )
}
