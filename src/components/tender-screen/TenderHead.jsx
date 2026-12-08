import TenderCrumbs from './TenderCrumbs'
import PinIcon from '../icons/PinIcon'

// Верх шапки: путь и «Создан …», заголовок объекта (h1) со статусом, отметкой перезапуска и значками действий,
// адрес со значком карты. view — toTenderView(); marks — отметка перезапуска; actions — значки справа (✎ «Редактировать»,
// ⟲ «История»): сами действия решает страница.
export default function TenderHead({ view, marks = null, actions = null }) {
  return (
    <>
      <div className="tsc-top">
        <TenderCrumbs items={view.crumbs} />
        {view.createdAt && <span className="tsc-created tender-created-at">Создан {view.createdAt}</span>}
      </div>
      <div className="tsc-title">
        <h1>{view.title}</h1>
        {view.status.text && <span className={`status-badge ${view.status.tone}`}>{view.status.text}</span>}
        {marks}
        {actions && <span className="tsc-tools">{actions}</span>}
      </div>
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
          {view.address && <span>{view.address}</span>}
        </p>
      )}
    </>
  )
}
