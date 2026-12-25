// Вкладка «Сайты»: сайты, почта и телефоны из выгрузок одной таблицей. Разобранное — ссылкой, остальное — текстом; значение — как в файле.
import FocusTable from './FocusTable'
import { FocusCard } from './FocusFields'
import { CONTACT_KINDS, contactHref } from './focusSectionsModel.js'

// Сортировка по виду: сайты, почта, телефоны.
const ORDER = Object.keys(CONTACT_KINDS)

function Contact({ kind, value }) {
  const href = contactHref(kind, value)
  if (!href) return value
  // Сайт — в новой вкладке; почта и телефон открываются своей программой.
  return <a className="cpf-link" href={href} {...(kind === 'site' ? { target: '_blank', rel: 'noopener noreferrer' } : null)}>{value}</a>
}

const COLUMNS = [
  { key: 'value', label: 'Контакт', value: (row) => row.value, width: 'cpf-w-main', render: (row) => <Contact {...row} /> },
  { key: 'kind', label: 'Вид', value: (row) => ORDER.indexOf(row.kind), render: (row) => CONTACT_KINDS[row.kind].label },
]

export default function FocusSitesTab({ rows, note }) {
  return (
    <FocusCard title="Сайты и контакты">
      <FocusTable label="Сайты и контакты" rows={rows} note={note} columns={COLUMNS} defaultSort={{ key: 'kind', dir: 'asc' }} />
    </FocusCard>
  )
}
