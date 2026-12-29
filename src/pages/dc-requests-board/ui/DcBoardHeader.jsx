import { useState } from 'react'
import IconTile from '../../../components/IconTile'
import { IconDcRequest } from '../../../components/icons/NavIcons'
import { IconFilter, IconSearch } from '../../../components/icons/ToolbarIcons'
import { IconEyeOff } from '../../../components/icons/ActionIcons'
import { BOARD_SETS } from '../model/board'

// «Доска | Реестр» — в шапке обоих видов.
export function ViewSwitch({ view, onChange }) {
  return (
    <div className="dc-view-switch" role="group" aria-label="Вид">
      {[['board', 'Доска'], ['list', 'Реестр']].map(([key, label]) => (
        <button key={key} type="button" aria-pressed={view === key} className={`dc-view-btn${view === key ? ' is-active' : ''}`} onClick={() => onChange(key)}>{label}</button>
      ))}
    </div>
  )
}

// Шапка доски — две низкие строки, как у «Заявок на проверку ДП/ДС»; на телефоне фильтры и редкие кнопки — под «Фильтры».
export default function DcBoardHeader({
  isPhone, view, onView, search, onSearch, actions, onAdd, filters, filtersOn, onReset,
  sets, setKey, onSet, moveNote, hideDone, doneCount, onHideDone, deleted,
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <div className="page-header dc-head">
        <h2><IconTile tone="coral" className="page-icon-tile"><IconDcRequest /></IconTile>Заявка на ДС</h2>
        <ViewSwitch view={view} onChange={onView} />
        <div className="dc-search-wrap">
          <IconSearch size={15} />
          <input
            type="search" className="dc-search" value={search} onChange={e => onSearch(e.target.value)}
            placeholder={isPhone ? 'Поиск заявок' : 'Поиск: контрагент, № ДС, объект, работы…'}
            aria-label="Поиск по номеру заявки, объекту, контрагенту, номеру ДС и описанию работ"
          />
        </div>
        <div className="dc-header-actions">
          {!isPhone && actions}
          {isPhone && (
            <button type="button" className={`dc-mode-toggle dc-filters-btn${open ? ' is-active' : ''}`} aria-expanded={open} onClick={() => setOpen(o => !o)}>
              <IconFilter size={15} />Фильтры{filtersOn > 0 ? ` (${filtersOn})` : ''}
            </button>
          )}
          {onAdd && <button type="button" className="btn-primary dc-new-btn" onClick={onAdd}>{isPhone ? '+ Заявка' : '+ Добавить заявку'}</button>}
        </div>
      </div>
      {(!isPhone || open) && (
        <div className="dc-toolbar dcb-toolbar">
          {isPhone && <div className="dc-toolbar-modes dcb-modes">{actions}</div>}
          {!deleted && (
            <div className="dcb-by">
              <span id="dcb-by-label">Колонки:</span>
              <div className="dc-view-switch" role="group" aria-labelledby="dcb-by-label">
                {sets.map(key => (
                  <button key={key} type="button" aria-pressed={setKey === key} className={`dc-view-btn${setKey === key ? ' is-active' : ''}`} onClick={() => onSet(key)}>{BOARD_SETS[key].label}</button>
                ))}
              </div>
            </div>
          )}
          {filters}
          {!deleted && setKey === 'stage' && (
            <button
              type="button" className={`dc-mode-toggle dc-hide-col${hideDone ? ' is-active' : ''}`} aria-pressed={hideDone} onClick={onHideDone}
              title={hideDone ? 'Показать колонку «Завершено»' : 'Убрать колонку «Завершено» с доски'}
            ><IconEyeOff size={15} />Скрыть «Завершено» ({doneCount})</button>
          )}
          {filtersOn > 0 && <button type="button" className="dc-reset" onClick={onReset}>Сбросить</button>}
          {!deleted && moveNote && <span className="dcb-note">{moveNote}</span>}
        </div>
      )}
    </>
  )
}
