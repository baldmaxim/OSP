// Таблица вкладки раздела на общей основе RegistryTable: сортировка по столбцам, «Показать все», раскрытие строк, на телефоне — карточки с
// выбором сортировки (шапки у карточек нет). Столбец, пустой во всех строках, не показывается.
import { useId, useState } from 'react'
import { ExpandToggle, RegistryTable, RowLead, compareRegistryValues, nextSort } from '../../../shared/ui/registry-table'
import { IconArrowDown, IconArrowUp } from '../../icons/ActionIcons'
import { Fields, present } from './FocusFields'
import { formatAmount } from './focusDetailsModel.js'
import { rowKeys } from './focusSectionsModel.js'
import './FocusTable.css'

const LIMIT = 25
const FILE_ORDER = ''
const filled = (value) => value !== null && value !== undefined && value !== ''

/** Плашка статуса: цвет — добавка к слову. */
export function Pill({ tone = 'neutral', children }) {
  return <span className={`cpf-pill is-${tone}`}>{children}</span>
}

/**
 * @param {object} props
 * @param {string} props.label Доступное имя таблицы.
 * @param {{key: string, label: string, value: (row: object) => unknown, render?: (row: object) => import('react').ReactNode,
 *   firstDir?: 'asc' | 'desc', className?: string, width?: string}[]} props.columns value — значение столбца: по нему сортировка и
 *   признак «пусто»; без render показывается оно само.
 * @param {object[]} props.rows записи в порядке файла
 * @param {{key: string, dir: 'asc' | 'desc'}} props.defaultSort скрыт этот столбец — порядок файла («Как в выгрузке»)
 * @param {string | null} [props.note] Пояснение под таблицей.
 * @param {(row: object) => {label: string, value: unknown, multiline?: boolean}[]} [props.details] Поля раскрытой строки; пустых не бывает —
 *   раскрывать нечего, кнопки нет.
 * @param {(row: object) => string} [props.detailsLabel] Доступное имя кнопки раскрытия.
 */
export default function FocusTable({ label, columns, rows, defaultSort, note = null, details, detailsLabel }) {
  const id = useId()
  const [sort, setSort] = useState(defaultSort)
  const [all, setAll] = useState(false)
  const [open, setOpen] = useState(() => new Set())
  const used = columns.filter((column) => rows.some((row) => filled(column.value(row))))
  const keys = rowKeys(rows)
  const items = rows.map((row, index) => ({ row, index, key: keys[index] }))
  const by = used.find((column) => column.key === sort.key)
  const sorted = by ? [...items].sort((a, b) => compareRegistryValues(by.value(a.row), by.value(b.row), sort) || a.index - b.index) : items
  const hiddenDefault = !used.some((column) => column.key === defaultSort.key)
  const canOpen = (item) => !!details && present(details(item.row)).length > 0
  const expandable = items.some(canOpen)
  const toggle = (item) => setOpen((now) => {
    const next = new Set(now)
    if (!next.delete(item.key)) next.add(item.key)
    return next
  })
  const cell = (column, item) => (column.render ? column.render(item.row) : filled(column.value(item.row)) ? column.value(item.row) : '—')

  return (
    <div className="cpf-table-block">
      <div className="cpf-sortbar">
        <label htmlFor={`${id}-sort`}>Сортировка</label>
        <select
          id={`${id}-sort`}
          value={by ? sort.key : FILE_ORDER}
          onChange={(event) => setSort({ key: event.target.value, dir: used.find((c) => c.key === event.target.value)?.firstDir ?? 'asc' })}
        >
          {(hiddenDefault || !by) && <option value={FILE_ORDER}>Как в выгрузке</option>}
          {used.map((column) => <option key={column.key} value={column.key}>{column.label}</option>)}
        </select>
        <button
          type="button" className="btn-secondary" disabled={!by}
          aria-label={sort.dir === 'asc' ? 'По возрастанию' : 'По убыванию'} title={sort.dir === 'asc' ? 'По возрастанию' : 'По убыванию'}
          onClick={() => setSort(nextSort(sort, sort.key))}
        >
          {sort.dir === 'asc' ? <IconArrowUp /> : <IconArrowDown />}
        </button>
      </div>
      <RegistryTable
        label={label}
        phone="cards"
        className="cpf-table cpf-grid"
        containerClassName="cpf-table-wrap"
        rows={all ? sorted : sorted.slice(0, LIMIT)}
        rowKey={(item) => item.key}
        // Нажатие на строку раскрывает её; ссылки и кнопки в ячейках делают своё, выделенный мышью текст — не нажатие.
        rowProps={(item) => (canOpen(item)
          ? { className: 'is-openable', onClick: (event) => { if (!event.target.closest('a, button') && !window.getSelection()?.toString()) toggle(item) } }
          : undefined)}
        sort={by ? sort : null}
        onSort={(key, firstDir) => setSort((now) => nextSort(now, key, firstDir))}
        expand={expandable ? {
          canOpen,
          isOpen: (item) => open.has(item.key),
          onToggle: toggle,
          idPrefix: `${id}-row-`,
          render: (item) => <Fields fields={details(item.row)} />,
          detailRowProps: () => ({ className: 'cpf-detail-row' }),
        } : undefined}
        columns={used.map((column, index) => ({
          key: column.key,
          header: column.label,
          sortKey: column.key,
          firstDir: column.firstDir,
          colClassName: column.width,
          cellClassName: column.className,
          cell: (item, context) => (expandable && index === 0 ? (
            <RowLead
              lead={context.canOpen
                ? <ExpandToggle label={detailsLabel(item.row)} {...context.toggleProps()} />
                : <span className="cpf-toggle-gap" />}
            >
              {cell(column, item)}
            </RowLead>
          ) : cell(column, item)),
        }))}
      />
      {rows.length > LIMIT && (
        <button type="button" className="btn-secondary cpf-more" aria-expanded={all} onClick={() => setAll((now) => !now)}>
          {all ? 'Свернуть' : `Показать все (${formatAmount(rows.length)})`}
        </button>
      )}
      {note && <p className="cpf-note">{note}</p>}
    </div>
  )
}
