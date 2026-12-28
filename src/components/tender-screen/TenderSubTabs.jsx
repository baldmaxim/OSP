import { Fragment, useId, useRef } from 'react'
import './TenderSubTabs.css'

// Подвкладки внутри вкладки-карточки — переключатель в одну строку (role="tablist", ←/→/Home/End, как у карточек).
// subs: [{ key, label, icon?, count, group? }]; count пустой — без числа; icon — значок перед подписью (декоративный);
// group — общий заголовок подряд идущих подвкладок («Необходимо расценить» над «Материалы» и «Работы»): остальные занимают обе строки.
export default function TenderSubTabs({ tabKey, subs, active, onSelect, label }) {
  const refs = useRef({})
  const uid = useId()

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

  const button = (s, describedBy) => {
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
        aria-describedby={describedBy}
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
  }

  const parts = []
  for (const s of subs) {
    const last = parts.at(-1)
    if (s.group && last?.group === s.group) last.subs.push(s)
    else parts.push({ group: s.group || '', subs: [s] })
  }
  const grouped = parts.some((p) => p.group)
  return (
    <div className={`tsc-seg${grouped ? ' has-groups' : ''}`} role="tablist" aria-label={label} onKeyDown={onKeyDown} data-seg={tabKey}>
      {parts.map((p, i) => (p.group ? (
        <div key={p.group} className="tsc-seg-group" role="presentation">
          <span className="tsc-seg-title" id={`${uid}-${i}`} role="presentation">{p.group}</span>
          <div className="tsc-seg-row" role="presentation">{p.subs.map((s) => button(s, `${uid}-${i}`))}</div>
        </div>
      ) : <Fragment key={p.subs[0].key}>{p.subs.map((s) => button(s))}</Fragment>))}
    </div>
  )
}
