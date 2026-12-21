// «Ответственный» в приложениях к договору (contract_appendices.responsible) хранит ФИО текстом, поэтому варианты выбора —
// имена сотрудников из справочника «Сотрудники» (contacts). Правила перенесены из реестра договоров (ContractsPage.jsx):
// одно ФИО — одна запись, пробелы сжаты, сравнение без регистра, по алфавиту.

// ФИО для сравнения: обрезать края и сжать пробелы.
export function normalizeName(s) {
  return String(s || '').trim().replace(/\s+/g, ' ')
}

// Дедуплицированный список сотрудников: [{ id, name }], по алфавиту (русская сортировка).
export function dedupContacts(contacts) {
  const byName = new Map()
  for (const c of contacts || []) {
    const name = normalizeName(c?.full_name)
    if (!name) continue
    const key = name.toLowerCase()
    if (!byName.has(key)) byName.set(key, { id: c.id, name })
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'))
}

// Варианты выпадающего списка «Ответственный»: «Не назначен» и сотрудники по ФИО.
export function appendixResponsibleOptions(contacts) {
  return [{ value: '', label: 'Не назначен' }, ...dedupContacts(contacts).map(c => ({ value: c.name, label: c.name }))]
}

// Список вариантов под текущее значение: ФИО, которого нет в справочнике (сотрудник удалён, имя вписано вручную), показываем
// отдельным вариантом «… (вне реестра)», чтобы не потерять его при просмотре.
export function optionsWithCurrent(options, value) {
  const val = value || ''
  if (val === '' || options.some(o => o.value === val)) return options
  return [...options, { value: val, label: `${val} (вне реестра)` }]
}
