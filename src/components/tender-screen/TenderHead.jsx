import TenderCrumbs from './TenderCrumbs'
import PinIcon from '../icons/PinIcon'

// Верх шапки одной строкой: путь │ заголовок объекта (h1), статус, отметка перезапуска, адрес; справа — плашки документов («ПЗ ↗»,
// «Сводная КП ↗») и значки действий. Не хватает ширины — адрес уходит на свою строку (у сотрудника он там всегда: место занято
// статусом и плашками). view — toTenderView(); marks, links, actions — узлы страницы; lead — плашка между номером и объектом (статус
// участия у подрядчика).
export default function TenderHead({ view, lead = null, marks = null, links = null, actions = null }) {
  return (
    <div className="tsc-title">
      <TenderCrumbs items={view.crumbs} />
      {lead}
      <h1>{view.title}</h1>
      {view.status.text && <span className={`status-badge ${view.status.tone}`}>{view.status.text}</span>}
      {marks}
      {(view.address || view.mapLink) && (
        <p className="tsc-addr">
          {view.mapLink && (
            <a
              className="tsc-pin"
              href={view.mapLink}
              target="_blank"
              rel="noopener noreferrer"
              title="Открыть в Яндекс.Картах"
              aria-label="Месторасположение на карте"
            >
              <PinIcon size={16} />
            </a>
          )}
          {view.address && <span title={view.address}>{view.address}</span>}
        </p>
      )}
      {(links || actions) && (
        <span className="tsc-side">
          {links && <span className="tsc-links">{links}</span>}
          {actions && <span className="tsc-tools">{actions}</span>}
        </span>
      )}
    </div>
  )
}
