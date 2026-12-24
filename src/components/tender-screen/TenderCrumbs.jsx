import { Fragment } from 'react'
import { Link } from 'react-router-dom'

// Путь «Тендеры / Основное строительство / № 200»: ссылки на разделы, последний элемент — текущая страница.
// items — tenderCrumbs() из модели: { key, label, to } и последний { key, label, current: true }.
// Два последних элемента («раздел / № 200»; у подрядчика — только «№ …») — в хвосте tsc-crumb-tail: на узком экране
// он переносится целиком, и номер остаётся в одной строке с разделом.
export default function TenderCrumbs({ items }) {
  const tailFrom = Math.max(items.length - 2, 1)
  const sep = <span className="tsc-sep" aria-hidden="true">/</span>
  const crumb = (item) => (item.current
    ? <span className="tsc-crumb-cur" aria-current="page">{item.label}</span>
    : <Link to={item.to}>{item.label}</Link>)
  const row = (list) => list.map((item, i) => (
    <Fragment key={item.key}>
      {i > 0 && sep}
      {crumb(item)}
    </Fragment>
  ))
  return (
    <nav className="tsc-crumbs" aria-label="Путь">
      {row(items.slice(0, tailFrom))}
      {items.length > tailFrom && (
        <>
          {sep}
          <span className="tsc-crumb-tail">{row(items.slice(tailFrom))}</span>
        </>
      )}
    </nav>
  )
}
