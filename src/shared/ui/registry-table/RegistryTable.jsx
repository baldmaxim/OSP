import { Fragment, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { LoadingState } from '../loading-state'
import { VirtualTableBody } from '../virtual-table-body'

const cx = (...names) => names.filter(Boolean).join(' ') || undefined

const DEFAULT_SORT_CLASSES = { header: 'sortable-th', active: 'is-sorted' }

/** Подпись значения в карточке телефона: своя, иначе текстовый заголовок; `null` — без подписи. */
const phoneLabelOf = (column) => {
  if (column.phoneLabel !== undefined) return column.phoneLabel ?? undefined
  return typeof column.header === 'string' ? column.header : undefined
}

/** Ширина таблицы больше обёртки: только тогда обёртке нужна остановка Tab, чтобы прокручивать её с клавиатуры. */
function useOverflows(ref, renderKey) {
  const [overflows, setOverflows] = useState(false)
  useLayoutEffect(() => {
    const box = ref.current
    if (!box || typeof ResizeObserver === 'undefined') return undefined
    const measure = () => setOverflows(box.scrollWidth > box.clientWidth + 1)
    const observer = new ResizeObserver(measure)
    observer.observe(box)
    if (box.firstElementChild) observer.observe(box.firstElementChild)
    measure()
    return () => observer.disconnect()
  }, [ref, renderKey])
  return overflows
}

function HeaderCell({ column, sort, onSort, sortClasses }) {
  const { header, headerTitle, headerClassName, sortKey, firstDir = 'asc', align } = column
  if (!sortKey) {
    return <th className={headerClassName || undefined} title={headerTitle} data-align={align}>{header}</th>
  }
  const active = sort?.key === sortKey
  const name = headerTitle ?? (typeof header === 'string' ? header : null)
  return (
    <th
      className={cx(sortClasses.header, active && sortClasses.active, headerClassName)}
      aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
      data-align={align}
      // Нажатие в любом месте ячейки; с клавиатуры — кнопка внутри, её нажатие всплывает сюда.
      onClick={() => onSort?.(sortKey, firstDir)}
      title={name ? `${name}. Нажмите для сортировки` : 'Нажмите для сортировки'}
    >
      <button type="button" className={cx('sh-registry-sort', sortClasses.button)}>
        {header}
        <span className="sh-registry-sort-mark" aria-hidden="true">{active ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}</span>
      </button>
    </th>
  )
}

/**
 * Общая табличная основа реестра. Данные, отбор, сортировку, раскрытие и права держит экран; основа строит колонки,
 * шапку, строки и colSpan из одного описания `columns`. Описание свойств — README слоя.
 */
export default function RegistryTable({
  label,
  columns,
  rows,
  rowKey,
  rowProps,
  cellContext,
  sort,
  onSort,
  sortClassNames,
  expand,
  density,
  className,
  containerRef,
  containerClassName,
  status = 'ready',
  loadingLabel = 'Загружаем записи…',
  error,
  empty,
  virtual,
  phone,
}) {
  const visible = columns.filter(Boolean)
  const colSpan = visible.length
  const sortClasses = sortClassNames ?? DEFAULT_SORT_CLASSES
  const cards = phone === 'cards'
  const boxRef = useRef(null)
  const setBox = useCallback((node) => {
    boxRef.current = node
    if (typeof containerRef === 'function') containerRef(node)
    else if (containerRef) containerRef.current = node
  }, [containerRef])
  const overflows = useOverflows(boxRef, status)

  // Кнопка раскрытия строки; пустой объект — у строки раскрывать нечего.
  const toggleProps = (row) => {
    if (!expand || (expand.canOpen && !expand.canOpen(row))) return {}
    const open = !!expand.isOpen(row)
    return {
      'aria-expanded': open,
      // Только пока раскрытая строка есть в DOM.
      'aria-controls': open ? `${expand.idPrefix}${rowKey(row)}` : undefined,
      // Щелчок по кнопке не должен раскрывать строку второй раз обработчиком самой строки.
      onClick: (event) => {
        event.stopPropagation()
        expand.onToggle(row)
      },
    }
  }

  const renderRow = (row, index) => {
    const key = rowKey(row)
    const canOpen = !!expand && (!expand.canOpen || !!expand.canOpen(row))
    const expanded = canOpen && !!expand.isOpen(row)
    const context = { ...cellContext, index, expanded, canOpen, toggleProps: (target = row) => toggleProps(target) }
    const detailId = expanded ? `${expand.idPrefix}${key}` : undefined
    const detailRow = expanded ? expand.detailRowProps?.(row) : undefined
    return (
      <Fragment key={key}>
        <tr {...rowProps?.(row, { index, expanded })}>
          {visible.map((column) => {
            const own = column.cellProps?.(row, context)
            return (
              <td
                key={column.key}
                data-align={column.align}
                data-label={cards ? phoneLabelOf(column) : undefined}
                {...own}
                className={cx(column.cellClassName, column.numeric && 'ui-num', column.money && 'ui-money',
                  column.role === 'actions' && 'actions-cell', own?.className)}
              >
                {column.cell(row, context)}
              </td>
            )
          })}
        </tr>
        {expanded && (
          // vt-part — раскрытая часть той же записи: окно строк складывает её высоту с высотой строки.
          <tr {...detailRow} id={detailId} className={cx('vt-part', detailRow?.className)}>
            <td {...expand.detailCellProps?.(row)} colSpan={colSpan}>{expand.render(row, { id: detailId, colSpan })}</td>
          </tr>
        )}
      </Fragment>
    )
  }

  const renderBody = () => {
    if (rows.length === 0) {
      return (
        <tbody>
          <tr><td colSpan={colSpan} className="no-data sh-registry-empty">{empty}</td></tr>
        </tbody>
      )
    }
    if (virtual && rows.length > virtual.from) {
      // Окно строк перерисовывается при прокрутке без основы — построенные строки берутся из кэша.
      const cache = new Map()
      const cached = (index) => {
        const key = rowKey(rows[index])
        let element = cache.get(key)
        if (!element) {
          element = renderRow(rows[index], index)
          cache.set(key, element)
        }
        return element
      }
      return (
        <VirtualTableBody
          viewport={virtual.viewport}
          scrollRef={virtual.viewport ? undefined : boxRef}
          rowCount={rows.length}
          renderRow={cached}
          colSpan={colSpan}
          rowHeight={virtual.rowHeight}
        />
      )
    }
    return <tbody>{rows.map(renderRow)}</tbody>
  }

  const renderContent = () => {
    if (status === 'loading') return <LoadingState label={loadingLabel} />
    if (status === 'error') return <div className="sh-registry-error" role="alert">{error}</div>
    return (
      <table
        className={cx('sh-registry', density === 'dense' && 'sh-registry--dense', cards && 'sh-registry--cards', className)}
        aria-label={label}
      >
        <colgroup>
          {visible.map((column) => <col key={column.key} className={column.colClassName} />)}
        </colgroup>
        <thead>
          <tr>
            {visible.map((column) => <HeaderCell key={column.key} column={column} sort={sort} onSort={onSort} sortClasses={sortClasses} />)}
          </tr>
        </thead>
        {renderBody()}
      </table>
    )
  }

  return (
    <div
      ref={setBox}
      className={cx('table-container', 'sh-registry-scroll', cards && 'sh-registry-scroll--cards', containerClassName)}
      role="region"
      aria-label={label}
      tabIndex={overflows ? 0 : undefined}
    >
      {renderContent()}
    </div>
  )
}
