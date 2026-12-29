import { IconChevron } from './icons.jsx'

// Свёрнутый или раскрытый блок — <details>/<summary> (с клавиатуры). Что свёрнуто, помнит экран: open и onToggle(раскрыт).
// name — в data-block (по нему блоки находят тесты и подсказки); count — «2 файла», без него счётчика нет.
export function Block({ name, title, count, open = true, onToggle, children }) {
  return (
    <details className="ctp-block" data-block={name} open={open} onToggle={onToggle && ((e) => onToggle(e.currentTarget.open))}>
      <summary>
        <span className="ctp-chev"><IconChevron /></span>
        <span className="ctp-block-title">{title}</span>{count && <> <span className="ctp-block-count">· {count}</span></>}
      </summary>
      <div className="ctp-block-body">{children}</div>
    </details>
  )
}

// Пустой блок — только заголовок с пояснением: раскрывать нечего.
export function EmptyBlock({ name, title, text }) {
  return (
    <div className="ctp-block is-empty" data-block={name}>
      <div className="ctp-block-head">
        <span className="ctp-chev" aria-hidden="true" />
        <span className="ctp-block-title">{title}</span> <span className="ctp-block-count">· {text}</span>
      </div>
    </div>
  )
}
