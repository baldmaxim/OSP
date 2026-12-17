import { Link } from 'react-router-dom'
import { IconArrowRight } from '../../../components/icons/TenderHubIcons'

// Строка списка: <li> → одна ссылка. Внутри нет button и вложенных ссылок.
//
// to    — адрес ссылки;
// icon  — узел-значок (например плитка-иконка), необязательный; в слот размер задаёт список — не передавайте
//         в значок собственный размер;
// title — название строки;
// meta  — узел справа (чипы-счётчики), необязательный: на узкой строке уходит под название.
//
// Доступное имя строки собирается из названия и содержимого meta; разделители («, ») ставит сам meta
// (у CountChip — скрытая запятая), значки и стрелка скрыты от диктора.
export default function LinkListItem({ to, icon, title, meta }) {
  return (
    <li className="sh-link-list__item">
      <Link to={to} className="sh-link-list__link">
        <span className="sh-link-list__main">
          {icon ? <span className="sh-link-list__icon" aria-hidden="true">{icon}</span> : null}
          <span className="sh-link-list__title">{title}</span>
        </span>
        {meta ? <span className="sh-link-list__meta">{meta}</span> : null}
        <span className="sh-link-list__go" aria-hidden="true"><IconArrowRight /></span>
      </Link>
    </li>
  )
}
