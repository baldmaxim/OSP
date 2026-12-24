export default function LoadingState({ label = 'Загрузка…' }) {
  return (
    <div className="sh-loading-state" role="status">
      <span className="sh-loading-state__spinner" aria-hidden="true" />
      <span className="sh-loading-state__label">{label}</span>
    </div>
  )
}
