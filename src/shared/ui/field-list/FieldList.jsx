export default function FieldList({ fields, emptyText }) {
  return (
    <dl className="sh-field-list">
      {fields.map(({ label, value, multiline }) => (
        <div className="sh-field-list__row" key={label}>
          <dt>{label}</dt>
          <dd className={multiline ? 'sh-field-list__value--multiline' : undefined}>
            {value == null || (typeof value === 'string' && !value.trim()) ? emptyText : value}
          </dd>
        </div>
      ))}
    </dl>
  )
}
