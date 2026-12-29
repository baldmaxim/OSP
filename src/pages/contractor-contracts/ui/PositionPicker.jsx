// Выбор позиции ПДЦ для строки загруженной КС-2: поле с поиском вместо списка всех строк. В разметке — не больше PAGE позиций,
// поэтому открывается сразу и на ПДЦ в тысячи строк. Клавиатура: стрелки, Enter, Escape; уход из поля закрывает список.
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { nameMatches, searchWords } from '../../../components/vor-table/vorRows'
import { qty } from '../model/format'
import { fromQtyUnits } from '../model/money'
import { withUnit } from './parts'

export const SKIP = 'skip'
const SKIP_LABEL = 'Не переносить'
const PAGE = 50
const titleOf = (option) => `${option.code} ${option.name}${option.part ? ` · ${option.part}` : ''}`

/**
 * options — [{ id, code, name, unit, part, rest: остаток в стотысячных }] всех позиций ПДЦ; byId — они же по ID;
 * value — ID позиции, SKIP или ''; candidates — ID подходящих, когда их несколько; onChange(value).
 */
export default function PositionPicker({ options, byId, value, candidates, label, onChange }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [moved, setMoved] = useState(null) // строка, на которую встали стрелками
  const listId = useId()
  const list = useRef(null)

  const words = searchWords(query)
  const found = useMemo(() => {
    const asked = searchWords(query)
    return open && asked.length ? options.filter((o) => nameMatches(`${o.code} ${o.name} ${o.part}`, asked)) : options
  }, [open, query, options])
  // Пока не искали, вверху — те, между которыми и надо выбрать.
  const offered = !words.length && candidates.length > 0
  const picked = byId.get(value)
  const page = offered ? candidates.map((id) => byId.get(id)) : found.slice(0, PAGE)
  // Пока не искали, выбранная позиция есть в списке всегда: не попала в показанные — стоит первой.
  const shown = !words.length && picked && !page.includes(picked) ? [picked, ...page] : page
  const items = [{ id: SKIP }, ...shown]
  // Без запроса под выбором — текущее значение, а пока ничего не выбрано — ничего: открытие и Enter значения не меняют.
  // После набора — первая находка; «Не переносить» так не выбирается, только стрелкой или нажатием.
  const start = words.length ? (shown.length ? 1 : -1) : items.findIndex((item) => item.id === value)
  const at = moved == null ? start : Math.min(moved, items.length - 1)
  const text = picked ? titleOf(picked) : value === SKIP ? SKIP_LABEL : ''

  const show = (next = '') => {
    setOpen(true)
    setQuery(next)
    setMoved(null)
  }
  const close = () => setOpen(false)
  // Повторный выбор того же значения пометку строки («совпало», «похоже, проверьте») не меняет.
  const choose = (id) => {
    if (id !== value) onChange(id)
    close()
  }

  // Окно закрывается по Escape раньше, чем поле узнаёт о клавише, поэтому список перехватывает её выше.
  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open])
  useEffect(() => {
    if (open) list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [open, at])

  const onKeyDown = (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    if (step) {
      e.preventDefault()
      if (open) setMoved(Math.max(0, Math.min(items.length - 1, at + step)))
      else show()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (!open) show()
      else if (at >= 0) choose(items[at].id)
    }
  }

  return (
    <div className="ccn-pick" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) close() }}>
      <input
        type="text" role="combobox" className="ccn-pick-input" aria-label={label} aria-expanded={open} aria-controls={open ? listId : undefined}
        aria-autocomplete="list" aria-activedescendant={open && at >= 0 ? `${listId}-${at}` : undefined} autoComplete="off" spellCheck={false}
        value={open ? query : text} title={open ? undefined : text} placeholder={open ? 'Номер или наименование' : 'Выберите позицию ПДЦ'}
        onFocus={(e) => e.target.select()} onClick={() => { if (!open) show() }} onKeyDown={onKeyDown}
        onChange={(e) => { if (open) { setQuery(e.target.value); setMoved(null) } else show(e.target.value) }}
      />
      {open && (
        <>
          <ul ref={list} id={listId} role="listbox" aria-label={label} className="ccn-pick-list" tabIndex={-1}>
            {items.map((option, i) => (
              // Клавиши обрабатывает поле; нажатие мышью не должно уводить из него фокус раньше выбора.
              <li key={option.id} id={`${listId}-${i}`} role="option" aria-selected={i === at} data-row={option.id}
                onMouseDown={(e) => e.preventDefault()} onClick={() => choose(option.id)}>
                {option.id === SKIP ? SKIP_LABEL : (
                  <>
                    <span><b>{option.code}</b> {option.name}</span>
                    <small>остаток {withUnit(qty(fromQtyUnits(option.rest)), option.unit)}{option.part && ` · ${option.part}`}</small>
                  </>
                )}
              </li>
            ))}
          </ul>
          <p className="ccn-pick-note" role="status">
            {offered && `Подходят несколько: ${candidates.length}. Другую найдите по номеру или названию.`}
            {!offered && !shown.length && 'Нет позиций по запросу'}
            {!offered && found.length > PAGE && `Показано ${shown.length} из ${found.length} — уточните запрос.`}
          </p>
        </>
      )}
    </div>
  )
}
