import { useRef } from 'react'

// Подвкладки внутри вкладки-карточки — переключатель в одну строку (role="tablist", ←/→/Home/End, как у карточек).
// subs: [{ key, label, icon?, count }]; count пустой — без числа; icon — значок перед подписью (декоративный).
export default function TenderSubTabs({ tabKey, subs, active, onSelect, label }) {
  const refs = useRef({})

  const onKeyDown = (e) => {
    const i = subs.findIndex((s) => s.key === active)
    let j = -1
    if (e.key === 'ArrowRight') j = (i + 1) % subs.length
    else if (e.key === 'ArrowLeft') j = (i - 1 + subs.length) % subs.length
    else if (e.key === 'Home') j = 0
    else if (e.key === 'End') j = subs.length - 1
    if (j < 0) return
    e.preventDefault()
    onSelect(subs[j].key)
    refs.current[subs[j].key]?.focus()
  }

  return (
    <div className="tsc-seg" role="tablist" aria-label={label} onKeyDown={onKeyDown} data-seg={tabKey}>
      {subs.map((s) => {
        const selected = s.key === active
        return (
          <button
            key={s.key}
            ref={(el) => { refs.current[s.key] = el }}
            type="button"
            role="tab"
            id={`tsc-sub-${tabKey}-${s.key}`}
            aria-selected={selected}
            aria-controls={selected ? `tsc-pane-${tabKey}-${s.key}` : undefined}
            tabIndex={selected ? 0 : -1}
            className={`btn-view-toggle${selected ? ' active' : ''}`}
            data-sub={s.key}
            onClick={() => onSelect(s.key)}
          >
            {s.icon && <span className="tsc-seg-ic" aria-hidden="true">{s.icon}</span>}
            {s.label}
            {s.count !== '' && s.count != null && <span className="tender-tab-count">{s.count}</span>}
          </button>
        )
      })}
    </div>
  )
}
