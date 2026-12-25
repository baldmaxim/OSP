// Вкладка «Юрлица»: учреждённые юрлица из реестра и есть ли они в «Контрагентах». «Найти» открывает список контрагентов с ИНН или названием
// в поиске — компанию выбирает человек.
import { useEffect, useMemo, useState } from 'react'
import { loadCounterpartyNames } from '../../../services/counterpartyInfo'
import { IconAction } from '../../../shared/ui/icon-action'
import { IconSearch } from '../../icons/ToolbarIcons'
import FocusTable from './FocusTable'
import { FocusCard, dated } from './FocusFields'
import { formatAmount, formatPercent } from './focusDetailsModel.js'
import { portalQueries } from './focusSectionsModel.js'

// Названия и ИНН контрагентов — читаются при открытии вкладки; пока не прочитаны и после сбоя — null.
function useCounterpartyNames() {
  const [names, setNames] = useState(null)
  useEffect(() => {
    let alive = true
    loadCounterpartyNames().then(
      (list) => { if (alive) setNames(list) },
      (error) => { console.warn('Контур.Фокус: список контрагентов не прочитан', error) },
    )
    return () => { alive = false }
  }, [])
  return names
}

const nameOf = (row) => row.name ?? row.inn ?? 'без названия'

// queries: запись → текст поиска в «Контрагентах», null — компании в портале нет.
const columns = (queries) => [
  // Переносы строк названия — как в файле.
  { key: 'name', label: 'Название', value: (row) => row.name, width: 'cpf-w-main', render: (row) => (row.name ? <span className="cpf-lines">{row.name}</span> : '—') },
  { key: 'inn', label: 'ИНН', value: (row) => row.inn },
  { key: 'sharePercent', label: 'Доля', value: (row) => row.sharePercent, render: (row) => formatPercent(row.sharePercent), firstDir: 'desc' },
  {
    // Сортировка: сначала найденные.
    key: 'portal', label: 'В портале', value: (row) => (queries.get(row) === null ? 1 : 0),
    render: (row) => {
      const query = queries.get(row)
      if (!query) return 'Нет'
      return (
        <IconAction
          to={`/general/counterparties?q=${encodeURIComponent(query)}`}
          label={`Найти в «Контрагентах»: ${nameOf(row)}`} title="Найти в «Контрагентах»" icon={<IconSearch />}
        />
      )
    },
  },
]

const rest = (row) => [
  { label: 'ОГРН', value: row.ogrn },
  { label: 'Сумма, ₽', value: row.amountRub === null ? null : formatAmount(row.amountRub) },
  { label: 'С даты', value: dated(row.since) },
  { label: 'Первая запись', value: dated(row.firstRecordAt) },
  { label: 'Группа', value: row.group },
  { label: 'Примечание', value: row.note, multiline: true },
]

export default function FocusFoundedTab({ rows, note }) {
  const names = useCounterpartyNames()
  const queries = useMemo(() => {
    const found = portalQueries(rows, names)
    return new Map(rows.map((row, index) => [row, found[index]]))
  }, [rows, names])
  return (
    <FocusCard title="Учреждённые юрлица">
      <FocusTable
        label="Учреждённые юрлица" rows={rows} note={note} columns={columns(queries)} defaultSort={{ key: 'name', dir: 'asc' }}
        details={rest} detailsLabel={(row) => `Подробности: ${nameOf(row)}`}
      />
    </FocusCard>
  )
}
