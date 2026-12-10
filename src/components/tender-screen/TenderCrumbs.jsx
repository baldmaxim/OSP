import { Fragment } from 'react'
import { Link } from 'react-router-dom'

// Путь «Тендеры / Основное строительство / № 200»: ссылки на разделы, последний элемент — текущая страница.
// items — tenderCrumbs() из модели: { key, label, to } и последний { key, label, current: true }.
export default function TenderCrumbs({ items }) {
  return (
    <nav className="tsc-crumbs" aria-label="Путь">
      {items.map((item, i) => (
        <Fragment key={item.key}>
          {i > 0 && <span className="tsc-sep" aria-hidden="true">/</span>}
          {item.current
            ? <span className="tsc-crumb-cur" aria-current="page">{item.label}</span>
            : <Link to={item.to}>{item.label}</Link>}
        </Fragment>
      ))}
    </nav>
  )
}
