// Ряд подвкладок отчёта (tablist): стрелки, Home и End переключают и переносят фокус, в порядке Tab — только выбранная. Ряд не переносится и
// прокручивается внутри себя: выбранная вкладка остаётся на виду, для мыши по краям — стрелки (клавиатуре они не нужны).
import { useEffect, useRef, useState } from 'react'
import { IconChevronRight } from '../../icons/ActionIcons'
import { formatAmount } from './focusDetailsModel.js'

const ARROW_PX = 44 // ширина стрелки: выбранная вкладка не должна оказаться под ней
const scrollBehavior = () => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth')

export default function FocusTabBar({ tabs, active, onSelect, idBase }) {
  const rowRef = useRef(null)
  const [edge, setEdge] = useState({ left: false, right: false })

  useEffect(() => {
    const row = rowRef.current
    const measure = () => {
      const left = row.scrollLeft > 2
      const right = row.scrollLeft + row.clientWidth < row.scrollWidth - 2
      setEdge((now) => (now.left === left && now.right === right ? now : { left, right }))
    }
    const observer = new ResizeObserver(measure)
    observer.observe(row)
    for (const tab of row.children) observer.observe(tab)
    row.addEventListener('scroll', measure, { passive: true })
    measure()
    return () => {
      observer.disconnect()
      row.removeEventListener('scroll', measure)
    }
  }, [tabs])

  // Набор вкладок: id и числа (от них зависит ширина). Отчёт с тем же набором — не повод двигать ряд, прокрученный мышью или пальцем.
  const layout = tabs.map((tab) => `${tab.id}:${tab.count ?? ''}`).join('|')

  // Выбранная вкладка — на виду и после выбора, и когда обновление отчёта добавило вкладки перед ней. Прокручивается только сам ряд:
  // scrollIntoView сдвинул бы и тело карточки, и страницу.
  useEffect(() => {
    const row = rowRef.current
    const tab = row.querySelector('[aria-selected="true"]')
    if (!tab) return
    const left = tab.getBoundingClientRect().left - row.getBoundingClientRect().left + row.scrollLeft
    const right = left + tab.offsetWidth
    if (left - ARROW_PX < row.scrollLeft) row.scrollTo({ left: left - ARROW_PX, behavior: scrollBehavior() })
    else if (right + ARROW_PX > row.scrollLeft + row.clientWidth) row.scrollTo({ left: right + ARROW_PX - row.clientWidth, behavior: scrollBehavior() })
  }, [active, layout])

  const move = (side) => rowRef.current.scrollBy({ left: side * rowRef.current.clientWidth * 0.7, behavior: scrollBehavior() })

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

  // Нажатие мышью фокус не забирает: стрелка у края исчезает, и он ушёл бы в начало страницы.
  const arrow = (side, title) => (
    <button
      type="button" className={`cpf-tabs-move ${side < 0 ? 'is-left' : 'is-right'}`} tabIndex={-1} aria-hidden="true" title={title}
      onMouseDown={(event) => event.preventDefault()} onClick={() => move(side)}
    >
      <IconChevronRight />
    </button>
  )

  return (
    <div className="cpf-tabrow">
      <div className="cpf-tabs" ref={rowRef} role="tablist" aria-label="Разделы отчёта" onKeyDown={onKeyDown}>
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
      {edge.left && arrow(-1, 'Предыдущие вкладки')}
      {edge.right && arrow(1, 'Следующие вкладки')}
    </div>
  )
}
