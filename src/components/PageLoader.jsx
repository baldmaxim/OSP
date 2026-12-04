// Заглушка, пока грузится код страницы (запасной вид Suspense в каркасах App.jsx и ContractorLayout.jsx).
export default function PageLoader() {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '50vh', color: 'var(--text-tertiary)' }}>
      Загрузка...
    </div>
  )
}
