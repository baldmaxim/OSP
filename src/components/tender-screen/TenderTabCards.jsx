import { useEffect, useRef } from 'react'

// Куски сводки: число — жирным, отказы — красным (tabSummaries из модели).
export function SummaryParts({ summary }) {
  if (!summary) return null
  return summary.parts.map((p, i) => (
    <span key={i} className={p.strong ? `tsc-n${p.bad ? ' is-bad' : ''}` : undefined}>{p.text}</span>
  ))
}

// Вкладки-карточки со сводкой состояния (role="tablist"): ←/→ переходят между доступными карточками по кругу, Home/End — к
// первой и последней доступной; выбранная карточка одна в порядке Tab (roving tabindex). Панель вкладки — у TenderScreen
// (id tsc-panel-<ключ>).
// tabs: [{ key, title, icon?, summary, disabled?, disabledReason? }]; icon — значок в плитке слева (декоративный). Недоступная вкладка видна и серая (aria-disabled, подсказка —
// причина): щелчок по ней не выбирает её, а вызывает onDisabledSelect(key) — экран решает, как показать причину; стрелки
// и Home/End её пропускают. У доступных вкладок лишних атрибутов нет.
export default function TenderTabCards({ tabs, active, onSelect, onDisabledSelect, label = 'Разделы тендера' }) {
  const refs = useRef({})
  const boxRef = useRef(null)

  // На телефоне карточки прокручиваются вбок: выбранная (в том числе по адресу ?tab=part) не должна оставаться за краем.
  useEffect(() => {
    const box = boxRef.current
    const el = refs.current[active]
    if (!box || !el || box.scrollWidth <= box.clientWidth) return
    const r = el.getBoundingClientRect()
    const b = box.getBoundingClientRect()
    box.scrollLeft += (r.left - b.left) - (b.width - r.width) / 2
  }, [active])

  // Следующая доступная вкладка от позиции from в направлении dir (по кругу); null — доступных нет.
  const stepFrom = (from, dir) => {
    for (let n = 1; n <= tabs.length; n++) {
      const t = tabs[(((from + dir * n) % tabs.length) + tabs.length) % tabs.length]
      if (!t.disabled) return t
    }
    return null
  }

  const onKeyDown = (e) => {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return
    const focused = e.target.closest?.('[data-tab]')?.dataset.tab
    let from = tabs.findIndex((t) => t.key === (focused || active))
    if (from < 0) from = tabs.findIndex((t) => t.key === active)
    if (from < 0) return
    let next = null
    if (e.key === 'ArrowRight') next = stepFrom(from, 1)
    else if (e.key === 'ArrowLeft') next = stepFrom(from, -1)
    else if (e.key === 'Home') next = tabs.find((t) => !t.disabled) || null
    else next = [...tabs].reverse().find((t) => !t.disabled) || null
    e.preventDefault()
    if (!next) return
    onSelect(next.key)
    refs.current[next.key]?.focus()
  }

  return (
    <div ref={boxRef} className={`tsc-tabs${tabs.length > 2 ? ' is-many' : ''}`} role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {tabs.map((t) => {
        const selected = !t.disabled && t.key === active
        return (
          <button
            key={t.key}
            ref={(el) => { refs.current[t.key] = el }}
            type="button"
            role="tab"
            id={`tsc-tab-${t.key}`}
            aria-selected={selected}
            aria-controls={selected ? `tsc-panel-${t.key}` : undefined}
            aria-disabled={t.disabled ? 'true' : undefined}
            title={t.disabled ? t.disabledReason : undefined}
            tabIndex={selected ? 0 : -1}
            className={`tsc-tab${selected ? ' active' : ''}`}
            data-tab={t.key}
            onClick={() => (t.disabled ? onDisabledSelect?.(t.key) : onSelect(t.key))}
          >
            {t.icon && <span className="tsc-tab-ic" aria-hidden="true">{t.icon}</span>}
            <span className="tsc-tab-txt">
              <b>{t.title}</b>{' '}
              <small><SummaryParts summary={t.summary} /></small>
            </span>
          </button>
        )
      })}
    </div>
  )
}
