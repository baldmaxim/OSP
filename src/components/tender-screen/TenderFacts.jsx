// Таблица сведений в шапке: одна строка, столбцы по конфигу. На телефоне строка превращается в карточки с подписями —
// подпись берётся из data-label (CSS), поэтому у каждого столбца label обязателен.
// columns: [{ key, label, width (в процентах), className, content }].
export default function TenderFacts({ columns, className = '' }) {
  return (
    <table className={`tsc-facts ${className}`.trim()}>
      <colgroup>
        {columns.map((c) => <col key={c.key} style={c.width ? { width: `${c.width}%` } : undefined} />)}
      </colgroup>
      <thead>
        <tr>{columns.map((c) => <th key={c.key} scope="col">{c.label}</th>)}</tr>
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
