import { Fragment, memo } from 'react'
import DcBoardCard from './DcBoardCard'
import { IconCalendar, IconSortManual, IconSortNewest, IconSortOldest } from '../../../components/icons/ActionIcons'
import { CLOSED_PAGE, COLUMN_SORTS, nextSort } from '../model/board'

// «Встанет последней»: id карточки таким быть не может.
export const SLOT_AT_END = 'end'
const SORT_ICON = { manual: IconSortManual, newest: IconSortNewest, oldest: IconSortOldest, due: IconCalendar }

function SortButton({ column, sort, canPlace, onSort }) {
  const Icon = SORT_ICON[sort]
  const { label, short } = COLUMN_SORTS[sort]
  const hint = `Порядок: ${label.toLowerCase()}${sort === 'manual' && canPlace ? ' (как расставили мышью)' : ''}. Нажмите — ${COLUMN_SORTS[nextSort(sort)].label.toLowerCase()}`
  return (
    <button
      type="button" className={`dc-icon-btn dc-sort-btn${sort === 'manual' ? '' : ' is-by-date'}`}
      aria-label={hint} title={hint} data-sort={sort} onClick={() => onSort(column)}
    >
      <Icon size={14} />{short && <span className="dc-sort-btn-text">{short}</span>}
    </button>
  )
}

// Колонка доски. list — все её карточки по порядку, limit — сколько показать (закрывающие колонки — по CLOSED_PAGE).
function DcBoardColumn({
  col, setKey, sort, list, limit, isOver, slotBefore, liftedId, canAdd, titleOf, responsibleOf, filesOf, talkOf, canMove, canPlace, tracks,
  onSort, onMore, onOpen, onMenu, onAdd,
}) {
  const cards = list.slice(0, limit)
  const rest = list.length - cards.length
  const slot = <div className="dc-card-slot" aria-hidden="true" />
  return (
    <section className={`dc-column${isOver ? ' is-over' : ''}`} style={{ '--dcs': col.color }} data-status={col.value} data-droppable="true" aria-label={`${col.label}: ${list.length}`}>
      <header className="dc-column-head">
        <div className="dc-column-top">
          <h3 className="dc-column-title" title={col.label}>{col.label}</h3>
          <SortButton column={col.value} sort={sort} canPlace={canPlace} onSort={onSort} />
          <span className="dc-column-count">{list.length}</span>
          {canAdd && (
            <button type="button" className="dc-icon-btn dc-column-add" aria-label={`Добавить заявку: ${col.label}`} title="Добавить заявку" onClick={onAdd}>+</button>
          )}
        </div>
      </header>
      <div className="dc-column-body">
        {cards.map((req) => {
          const person = responsibleOf(req)
          const talk = talkOf(req)
          return (
            <Fragment key={req.id}>
              {slotBefore === req.id && slot}
              <div className="dc-card-wrap" data-card={req.id} hidden={req.id === liftedId}>
                <DcBoardCard
                  req={req} setKey={setKey} title={titleOf(req)} respKey={person.key} respName={person.name} filesCount={filesOf(req)}
                  messages={talk.messages} unread={talk.unread} canMove={canMove} tracks={tracks} onOpen={onOpen} onMenu={onMenu}
                />
              </div>
            </Fragment>
          )
        })}
        {slotBefore === SLOT_AT_END && slot}
        {list.every(r => r.id === liftedId) && !slotBefore && <p className="dc-column-empty">Пусто</p>}
        {rest > 0 && (
          <button type="button" className="dcb-more" onClick={() => onMore(col.value)}>
            Показать ещё {Math.min(CLOSED_PAGE, rest)} · осталось {rest}
          </button>
        )}
      </div>
    </section>
  )
}

export default memo(DcBoardColumn)
