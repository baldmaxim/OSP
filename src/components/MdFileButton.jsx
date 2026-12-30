import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { isMdFileName } from '../services/objectDocMd'
import { IconDownload, IconEye, IconRefresh, IconTrash } from './icons/ActionIcons'
import './MdFileButton.css'

// Кнопка файла «.md» у документа (один файл на документ): его нет — выбор файла, есть — меню «Посмотреть / Скачать /
// Заменить / Удалить». Без права правки остаются «Посмотреть» и «Скачать»; действие одно — оно и выполняется по нажатию,
// а без файла вместо кнопки отметка. Вид (классы, значки, подсказки) задаёт хозяин: столбец «.md» документов объекта
// (ObjectDocMdCell) и файлы заявки ДП/ДС (DocCheckFiles).

const MENU_WIDTH = 176 // rem-значение в CSS — 11rem

function menuPosition(button, height) {
  const r = button.getBoundingClientRect()
  const left = Math.max(8, Math.min(r.left + r.width / 2 - MENU_WIDTH / 2, window.innerWidth - MENU_WIDTH - 8))
  const fitsBelow = r.bottom + 4 + height <= window.innerHeight
  return fitsBelow ? { top: r.bottom + 4, left } : { bottom: window.innerHeight - r.top + 4, left }
}

export default function MdFileButton({
  title, // чей файл — для подписей «Файл .md: <title>»
  file = null, // { name } или null — файла нет
  canEdit = false,
  busy = false,
  onPick, // (File) — выбран непустой файл .md
  onView, // (кнопка) — необязательно: пункт «Посмотреть»
  onDownload,
  onRemove,
  presentContent,
  absentContent,
  presentClass,
  absentClass,
  absentStaticClass = absentClass,
  busyClass,
  presentHint, // подсказка кнопки, когда файл есть (без неё — имя файла)
  menuNote = null, // строка под именем в меню: кто и когда загрузил (на телефоне подсказок нет)
  menuClass = '',
}) {
  const inputRef = useRef(null)
  const buttonRef = useRef(null)
  const menuRef = useRef(null)
  const [menu, setMenu] = useState(null) // положение открытого меню

  const run = (action) => () => { setMenu(null); action() }
  const actions = file ? [
    onView && { key: 'view', label: 'Посмотреть', icon: <IconEye size={14} />, run: () => onView(buttonRef.current) },
    { key: 'download', label: 'Скачать', icon: <IconDownload size={14} />, run: onDownload },
    canEdit && { key: 'replace', label: 'Заменить', icon: <IconRefresh size={14} />, run: () => inputRef.current?.click() },
    canEdit && { key: 'remove', label: 'Удалить', icon: <IconTrash size={14} />, run: onRemove, danger: true },
  ].filter(Boolean) : []
  const single = actions.length === 1 ? actions[0] : null

  useEffect(() => {
    if (!menu) return undefined
    const close = () => setMenu(null)
    const onPointer = (e) => {
      if (!menuRef.current?.contains(e.target) && !buttonRef.current?.contains(e.target)) close()
    }
    const onKey = (e) => {
      if (e.key === 'Escape') { close(); buttonRef.current?.focus() }
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [menu])

  // Вниз или вверх — по настоящей высоте меню (до отрисовки на экране); фокус — на первый пункт, один раз на открытие.
  const open = !!menu
  useLayoutEffect(() => {
    if (!open || !menuRef.current) return
    setMenu(menuPosition(buttonRef.current, menuRef.current.offsetHeight))
    menuRef.current.querySelector('button')?.focus({ preventScroll: true })
  }, [open])

  const onFile = (e) => {
    const picked = e.target.files?.[0]
    e.target.value = '' // тот же файл можно выбрать снова
    if (!picked) return
    if (!isMdFileName(picked.name)) { alert('Нужен файл с расширением .md'); return }
    if (!picked.size) { alert('Файл .md пустой'); return }
    onPick(picked)
  }

  const onFileButton = () => {
    if (single) { single.run(); return }
    setMenu((current) => (current ? null : menuPosition(buttonRef.current, 0)))
  }

  return (
    <>
      {canEdit && (
        <input ref={inputRef} type="file" accept=".md,text/markdown" hidden onChange={onFile} aria-label={`Файл .md: ${title}`} />
      )}
      {busy ? (
        <span className={busyClass} role="status" aria-label={`Файл .md: ${title}, идёт операция`}>…</span>
      ) : file ? (
        <button
          ref={buttonRef}
          type="button"
          className={presentClass}
          onClick={onFileButton}
          title={presentHint || file.name}
          aria-label={`Файл .md есть: ${title}`}
          aria-haspopup={single ? undefined : 'menu'}
          aria-expanded={single ? undefined : open}
        >
          {presentContent}
        </button>
      ) : canEdit ? (
        <button
          type="button"
          className={absentClass}
          onClick={() => inputRef.current?.click()}
          title="Файла .md нет — нажмите, чтобы загрузить"
          aria-label={`Загрузить файл .md: ${title}`}
        >
          {absentContent}
        </button>
      ) : (
        <span className={absentStaticClass} title="Файла .md нет" role="img" aria-label={`Файла .md нет: ${title}`}>
          {absentContent}
        </span>
      )}
      {menu && file && createPortal(
        <div ref={menuRef} className={`doc-md-menu${menuClass ? ` ${menuClass}` : ''}`} role="menu" aria-label={`Файл .md: ${title}`} style={menu} data-popup="">
          <div className="doc-md-menu-name" title={file.name}>{file.name}</div>
          {menuNote && <div className="doc-md-menu-note">{menuNote}</div>}
          {actions.map((a) => (
            <button key={a.key} type="button" role="menuitem" className={a.danger ? 'doc-md-menu-danger' : undefined} onClick={run(a.run)}>
              {a.icon} {a.label}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  )
}
