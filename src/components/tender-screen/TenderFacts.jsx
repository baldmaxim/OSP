// Таблица сведений в шапке: одна строка, столбцы по конфигу. На телефоне строка превращается в карточки с подписями —
// подпись берётся из data-label (CSS), поэтому у каждого столбца label обязателен.
// columns: [{ key, label, icon, width (в процентах), className, content }]; icon — значок перед подписью (декоративный).
// Значок — только в шапке столбца: подпись остаётся строкой (на телефоне она же — data-label карточки).
// variant="line" — сведения шапки строкой «значок подпись значение │ …» (dl), переносятся по словам; ширина столбцов не нужна.
export default function TenderFacts({ columns, className = '', variant = 'table' }) {
  if (variant === 'line') {
    return (
      <dl className={`tsc-facts-line ${className}`.trim()}>
        {columns.map((c) => (
          <div key={c.key} data-col={c.key} className={c.className || undefined}>
            <dt>{c.icon && <span className="tsc-fi" aria-hidden="true">{c.icon}</span>}{c.label}</dt>
            <dd>{c.content}</dd>
          </div>
        ))}
      </dl>
    )
  }
  return (
    <table className={`tsc-facts ${className}`.trim()}>
      <colgroup>
        {columns.map((c) => <col key={c.key} style={c.width ? { width: `${c.width}%` } : undefined} />)}
      </colgroup>
      <thead>
        <tr>
          {columns.map((c) => (
            <th key={c.key} scope="col">
              {c.icon && <span className="tsc-fi" aria-hidden="true">{c.icon}</span>}
              {c.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        <tr>
          {columns.map((c) => (
            <td key={c.key} data-label={c.label} data-col={c.key} className={c.className || undefined}>{c.content}</td>
          ))}
        </tr>
      </tbody>
    </table>
  )
}
