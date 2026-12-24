// Поле поиска по наименованию над таблицей ВОР и расценки.
export default function VorSearch({ value, onChange, label = 'Поиск по позициям' }) {
  return <input type="search" className="vor-search" value={value} placeholder={label} aria-label={label}
    onChange={(event) => onChange(event.target.value)} />
}
