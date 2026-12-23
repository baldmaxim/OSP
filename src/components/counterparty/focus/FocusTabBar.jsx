// Ряд подвкладок отчёта (tablist): стрелки, Home и End переключают и переносят фокус, в порядке Tab — только выбранная. На телефоне ряд
// прокручивается по горизонтали.
import { formatAmount } from './focusDetailsModel.js'

export default function FocusTabBar({ tabs, active, onSelect, idBase }) {
  const onKeyDown = (event) => {
    const index = tabs.findIndex((tab) => tab.id === active)
    const next = {
      ArrowRight: (index + 1) % tabs.length,
      ArrowLeft: (index + tabs.length - 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[event.key]
    if (next === undefined) return
    event.preventDefault()
    onSelect(tabs[next].id)
    document.getElementById(`${idBase}-tab-${tabs[next].id}`)?.focus()
  }
  return (
    <div className="cpf-tabs" role="tablist" aria-label="Разделы отчёта" onKeyDown={onKeyDown}>
      {tabs.map((tab) => (
        <button
          key={tab.id}
          id={`${idBase}-tab-${tab.id}`}
          type="button"
          role="tab"
          className="cpf-tab"
          data-tab={tab.id}
          aria-selected={tab.id === active}
          aria-controls={`${idBase}-panel`}
          tabIndex={tab.id === active ? 0 : -1}
          onClick={() => onSelect(tab.id)}
        >
          {tab.title}
          {tab.count != null && <span className="cpf-tab-count">{formatAmount(tab.count)}</span>}
        </button>
      ))}
    </div>
  )
}
