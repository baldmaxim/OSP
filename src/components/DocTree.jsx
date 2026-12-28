import { useId } from 'react'
import './DocTree.css'

// Дерево документов «Объединённый + части» — один вид во всех вкладках экрана тендера: ВОР («Тендерный пакет» → «ВОР»), расценка
// снабжения («Анализ расценок и ПЗ» → «Материалы») и «Сравнение КП» («Сводные КП»). Строка «Объединённого» — на всю ширину, части —
// столбиком под ней с линиями дерева (├─ └─). Образец — прежнее дерево «Объединённый КП» (решение владельца 2026-12-10).
//
//   label    — подпись списка вкладок для экранного диктора (aria-label);
//   selected — 'all' («Объединённый») или key части; onSelect(key);
//   parent   — { label, count, hint, title, addon }: hint — сводка справа в строке «Объединённого»;
//              addonNear — addon стоит сразу после названия, как у частей, а hint — в той же полосе справа, вне кнопки (сводка подрядчика);
//   items    — [{ key, label, count, title, addon, meta, below, rowTitle }]:
//              addon — кнопка вплотную справа от плашки (значок xlsx), класс doc-tree-addon ставит вызывающий;
//              meta  — сведения в той же строке после плашки; below — строки под плашкой (изменения, замечания);
//              rowTitle — подсказка всей строки части (title плашки поверх неё);
//   className — дополнительный класс корня (размер шрифта сведений и т. п.);
//   dense    — плотный вид без рамки вокруг дерева; hint и meta — столбцы сведений по правому краю (сводка расценки подрядчика);
//   parent.action, items[].action — действия справа от плашки, своей колонкой (ширина — --doc-tree-act); есть хоть у одной строки —
//              место держат все строки, столбцы не съезжают;
//   single   — документ один: только строка parent, без частей и без выбора (плашка — не вкладка);
//   arrowKeys — стрелки, Home и End переходят по плашкам и выбирают документ (включено во вкладке ВОР).
//
// ARIA: рядом с плашками стоят свои кнопки (xlsx, действия), а внутри tablist допустимы только вкладки. Поэтому список вкладок — пустой
// элемент, который владеет плашками через aria-owns; плашки стоят в разметке на своих местах.
export default function DocTree({ label, selected, onSelect, parent, items, className = '', arrowKeys = false, dense = false, single = false }) {
  const baseId = useId()
  if (!items || items.length === 0) return null
  const tabId = (i) => `${baseId}-tab-${i}` // 0 — «Объединённый», дальше — части по порядку
  const owns = Array.from({ length: items.length + 1 }, (_, i) => tabId(i)).join(' ')
  const hasAct = !!parent.action || items.some((it) => it.action)
  const act = (node) => (hasAct ? <div className="doc-tree-action">{node || null}</div> : null)
  const rootClass = `doc-tree${dense ? ' is-dense' : ''}${single ? ' is-single' : ''}${className ? ` ${className}` : ''}`
  const plate = (tab, addon) => <span className={`doc-tree-plate${addon ? ' has-addon' : ''}`}>{tab}{addon || null}</span>
  const allOn = selected === 'all'

  const onKeyDown = (e) => {
    if (!arrowKeys || e.target.getAttribute('role') !== 'tab' || e.altKey || e.ctrlKey || e.metaKey) return
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
    if (!step && e.key !== 'Home' && e.key !== 'End') return
    const total = items.length + 1
    const at = Array.from({ length: total }, (_, i) => tabId(i)).indexOf(e.target.id)
    if (at < 0) return
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? total - 1 : (at + step + total) % total
    e.preventDefault()
    document.getElementById(tabId(next))?.focus()
    onSelect(next === 0 ? 'all' : items[next - 1].key)
  }

  const parentBody = (
    <>
      <span className="doc-tree-icon" aria-hidden="true">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 7h18" /><path d="M3 12h18" /><path d="M3 17h18" />
        </svg>
      </span>
      <span className="doc-tree-label">{parent.label}</span>
      {parent.count != null && <span className="doc-tree-count">{parent.count}</span>}
      {parent.hint && !parent.addonNear && <span className="doc-tree-hint">{parent.hint}</span>}
    </>
  )
  // Полоса «Объединённого»: плашка с кнопкой; при addonNear — «название · кнопка … сводка». Щелчок по сводке тоже выбирает документ:
  // это удобство мыши, с клавиатуры — сама вкладка.
  const parentPlate = (tab, onHint) => (parent.addonNear
    ? (
      <span className={`doc-tree-plate is-band${!single && allOn ? ' active' : ''}`}>
        {tab}{parent.addon || null}
        {parent.hint && <span className="doc-tree-hint" onClick={onHint}>{parent.hint}</span>}
      </span>
    )
    : plate(tab, parent.addon))
  if (single) {
    return (
      <div className={rootClass} role="group" aria-label={label}>
        <div className="doc-tree-row is-parent" title={parent.title}>
          {parentPlate(<div className="doc-tree-tab doc-tree-parent">{parentBody}</div>)}
          {act(parent.action)}
        </div>
        {parent.below && <div className="doc-tree-below">{parent.below}</div>}
      </div>
    )
  }

  return (
    <div className={rootClass} onKeyDown={onKeyDown}>
      <div className="doc-tree-tablist" role="tablist" aria-label={label} aria-orientation="vertical" aria-owns={owns} />
      <div className="doc-tree-row is-parent">
        {parentPlate(
          <button
            type="button"
            id={tabId(0)}
            role="tab"
            aria-selected={allOn}
            className={`doc-tree-tab doc-tree-parent${allOn ? ' active' : ''}`}
            onClick={() => onSelect('all')}
            title={parent.title}
          >
            {parentBody}
          </button>,
          () => onSelect('all'),
        )}
        {act(parent.action)}
      </div>
      <div className="doc-tree-children">
        {items.map((it, i) => {
          const on = selected === it.key
          return (
            <div key={it.key} className={`doc-tree-node${i === items.length - 1 ? ' is-last' : ''}`}>
              <div className="doc-tree-row" title={it.rowTitle}>
                {plate(
                  <button
                    type="button"
                    id={tabId(i + 1)}
                    role="tab"
                    aria-selected={on}
                    className={`doc-tree-tab doc-tree-child${on ? ' active' : ''}`}
                    onClick={() => onSelect(it.key)}
                    title={it.title}
                  >
                    <span className="doc-tree-label">{it.label}</span>
                    {it.count != null && <span className="doc-tree-count">{it.count}</span>}
                  </button>,
                  it.addon,
                )}
                {it.meta && <div className="doc-tree-meta">{it.meta}</div>}
                {act(it.action)}
              </div>
              {it.below && <div className="doc-tree-below">{it.below}</div>}
            </div>
          )
        })}
      </div>
    </div>
  )
}
