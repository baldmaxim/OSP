import { Link } from 'react-router-dom'
import { IconArrowRight } from '../../../components/icons/TenderHubIcons'

// Баннер-ссылка во всю ширину области: заголовок, необязательная строка-пояснение, «кнопка» и необязательный декор.
// Весь баннер — одна ссылка (Tab, Enter, средняя кнопка и Ctrl+клик работают); внутри нет ни button, ни вложенных
// ссылок, «кнопка» — span со стрелкой.
//
// to        — адрес ссылки;
// title     — заголовок баннера;
// meta      — узел под заголовком («23 в работе»); оборачивается .sh-link-banner__meta; разделитель для диктора
//             (скрытая запятая, как у CountChip) ставит сам узел;
// cta       — текст «кнопки» («Открыть реестр»);
// decor     — узел-декор, например <BlueprintDecor />: кладётся соседним слоем с текстом, под него;
// linkTitle — атрибут title ссылки (подсказка при наведении);
// className — дополнительный класс корня.
//
// Корень — контейнер по ширине (container-type: inline-size): раскладка и декор перестраиваются по ширине самого
// баннера, а не окна и не страницы.
export default function LinkBanner({ to, title, meta, cta, decor, linkTitle, className = '' }) {
  return (
    <Link to={to} title={linkTitle} className={`sh-link-banner ${className}`.trim()}>
      {decor}
      <span className="sh-link-banner__body">
        <span className="sh-link-banner__text">
          <span className="sh-link-banner__title">{title}</span>
          {meta ? <span className="sh-link-banner__meta">{meta}</span> : null}
          <span className="sh-link-banner__cta">
            <span>{cta}</span>
            <IconArrowRight />
          </span>
        </span>
      </span>
    </Link>
  )
}
