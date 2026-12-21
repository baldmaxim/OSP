export default function Notice({ children, icon, tone = 'neutral', role, busy = false, multiline = false }) {
  return (
    <div className={`sh-notice sh-notice--${tone}`} role={role} aria-busy={busy || undefined}>
      <div className="sh-notice__body">
        {icon && <span className="sh-notice__icon" aria-hidden="true">{icon}</span>}
        <div className={`sh-notice__text${multiline ? ' sh-notice__text--multiline' : ''}`}>{children}</div>
      </div>
    </div>
  )
}
