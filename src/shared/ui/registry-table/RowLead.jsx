/** Строка «переключатель + содержимое»: переключатель — по средней линии первой строки, содержимое переносится справа. */
export default function RowLead({ lead, className, children }) {
  return (
    <div className={className ? `sh-registry-lead ${className}` : 'sh-registry-lead'}>
      <span className="sh-registry-lead__toggle">{lead}</span>
      <div className="sh-registry-lead__body">{children}</div>
    </div>
  )
}
