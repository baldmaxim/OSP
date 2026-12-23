// Блоки «Реестр» и «Действия» стенда /__shared-ui (подключаются из shared-ui-stand.jsx): общая табличная основа
// src/shared/ui/registry-table и примитивы действий. Данные выдуманные, предметной области нет.
import { useState } from 'react'
import { IconPencil, IconTrash, IconArrowUpRight } from '../../../src/components/icons/ActionIcons'
import { IconArrowRight } from '../../../src/components/icons/TenderHubIcons'
import { ActionButton } from '../../../src/shared/ui/action-button'
import { IconAction } from '../../../src/shared/ui/icon-action'
import { ExpandToggle, RegistryTable, RowLead, compareRegistryValues, nextSort } from '../../../src/shared/ui/registry-table'

// Колонка сетки стенда шире телефона (обёртки до 60rem), поэтому ширина блоков — по окну; contain не даёт таблице их растянуть.
const WIDE = { width: 'calc(100vw - 3rem)', maxWidth: '60rem', minWidth: 0, contain: 'inline-size' }

const ROWS = [
  { id: 'r1', num: 3, name: 'Первая запись с длинным названием, которое переносится на вторую и третью строку внутри узкой колонки', amount: 1250000, date: '2026-12-01', parts: 2 },
  { id: 'r2', num: 12, name: 'Вторая запись', amount: null, date: '2026-11-15', parts: 0 },
  { id: 'r3', num: 1, name: 'Третья запись', amount: 1000000000, date: '', parts: 1 },
]

function MainRegistry() {
  const [sort, setSort] = useState({ key: 'start', dir: 'desc' })   // ключа без столбца: ни один заголовок не активен
  const [openId, setOpenId] = useState(null)
  const rows = [...ROWS].sort((a, b) => compareRegistryValues(a[sort.key], b[sort.key], { dir: sort.dir }))
  const columns = [
    {
      key: 'num', header: '№', headerTitle: 'Номер', sortKey: 'num', firstDir: 'asc', align: 'center', phoneLabel: '№',
      cellClassName: 'demo-num', numeric: true, cell: (row) => row.num,
    },
    {
      key: 'name', header: 'Название', sortKey: 'name', cellClassName: 'demo-name',
      cell: (row, ctx) => (
        <RowLead lead={ctx.canOpen
          ? <ExpandToggle label="Показать части" {...ctx.toggleProps()} />
          : <span className="demo-gap" style={{ display: 'inline-block', width: '1.5rem' }} />}>
          {row.name}
        </RowLead>
      ),
    },
    { key: 'amount', header: 'Сумма', sortKey: 'amount', firstDir: 'desc', money: true, cell: (row) => row.amount?.toLocaleString('ru-RU') ?? '—' },
    { key: 'date', header: <>Дата<br />записи</>, headerTitle: 'Дата записи', sortKey: 'date', firstDir: 'desc', numeric: true, cell: (row) => row.date || '—' },
    {
      key: 'actions', header: <span className="ui-sr-only">Действия</span>, role: 'actions', phoneLabel: null,
      cell: (row) => <IconAction label={`Изменить запись ${row.num}`} icon={<IconPencil />} size="sm" />,
    },
  ]
  return (
    <section data-case="registry-main" style={WIDE}>
      <RegistryTable
        label="Записи стенда"
        columns={columns}
        rows={rows}
        rowKey={(row) => row.id}
        rowProps={(row) => ({ 'data-row': row.id })}
        sort={sort}
        onSort={(key, firstDir) => setSort((current) => nextSort(current, key, firstDir))}
        expand={{
          isOpen: (row) => openId === row.id,
          canOpen: (row) => row.parts > 0,
          onToggle: (row) => setOpenId((current) => (current === row.id ? null : row.id)),
          render: (row) => <div>Частей: {row.parts}</div>,
          idPrefix: 'demo-parts-',
          detailRowProps: () => ({ className: 'demo-detail-row' }),
          detailCellProps: () => ({ className: 'demo-detail' }),
        }}
        density="dense"
        phone="cards"
      />
    </section>
  )
}

const PLAIN_COLUMNS = [
  { key: 'a', header: 'Первый', cell: () => null },
  { key: 'b', header: 'Второй', cell: () => null },
]

function States() {
  return (
    <>
      <section data-case="registry-empty" style={WIDE}>
        <RegistryTable label="Пустой список" columns={PLAIN_COLUMNS} rows={[]} rowKey={(row) => row.id} empty="Записей нет." />
      </section>
      <section data-case="registry-loading" style={WIDE}>
        <RegistryTable label="Список загружается" columns={PLAIN_COLUMNS} rows={[]} rowKey={(row) => row.id} status="loading" />
      </section>
      <section data-case="registry-error" style={WIDE}>
        <RegistryTable label="Список с ошибкой" columns={PLAIN_COLUMNS} rows={[]} rowKey={(row) => row.id} status="error"
          error={<>Не удалось прочитать список. <ActionButton>Повторить</ActionButton></>} />
      </section>
    </>
  )
}

function Actions() {
  return (
    <section data-stand-block="actions" style={WIDE}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
        <IconAction label="Изменить" icon={<IconPencil />} />
        <IconAction label="Изменить, плотно" icon={<IconPencil />} size="sm" />
        <IconAction label="Изменить, в ячейке" icon={<IconPencil />} size="xs" />
        <IconAction label="Удалить запись" title="В корзину" icon={<IconTrash />} tone="danger" className="btn-delete" />
        <IconAction label="Недоступно" icon={<IconPencil />} to="/stand/a" disabled />
        <IconAction label="Открыть карточку" icon={<IconArrowRight />} to="/stand/card" />
        <IconAction label="Открыть документ" title="Открыть документ (в новой вкладке)" icon={<IconArrowUpRight />} href="https://example.invalid/doc" target="_blank" />
      </div>
      <div style={{ width: '12rem', marginTop: '0.5rem' }}>
        <ActionButton to="/stand/card" block trailingIcon={<IconArrowRight />} ariaLabel="Перейти к записи № 7">Перейти к записи</ActionButton>
      </div>
      <div style={{ marginTop: '0.5rem' }}><ActionButton>Обычная кнопка</ActionButton></div>
    </section>
  )
}

const MANY = Array.from({ length: 300 }, (_, index) => ({ id: `m${index + 1}`, num: index + 1 }))
const MANY_COLUMNS = [
  { key: 'num', header: '№', numeric: true, cell: (row) => row.num },
  { key: 'name', header: 'Название', cell: (row) => `Запись ${row.num}` },
]

function LongRegistry() {
  return (
    <section data-case="registry-virtual" style={WIDE}>
      <RegistryTable label="Длинный список" columns={MANY_COLUMNS} rows={MANY} rowKey={(row) => row.id} density="dense"
        virtual={{ from: 120, rowHeight: 29, viewport: true }} />
    </section>
  )
}

export default function RegistryDemo() {
  return (
    <>
      <MainRegistry />
      <States />
      <Actions />
      <LongRegistry />
    </>
  )
}
