import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import DcBoardColumn, { SLOT_AT_END } from './DcBoardColumn'
import DcBoardMenu from './DcBoardMenu'
import { dragCard, panByDrag, pressedScrollbar } from '../../../components/doccheck/boardGestures'
import { CLOSED_PAGE, COLUMN_SORTS, KEYS, firstHidden, nextSort, readStored, sortKey, sortOf, writeStored } from '../model/board'
import '../../../components/requests/requestWindow.css'
import '../../DocCheckRequestsPage.css'
import './dcBoard.css'

// Доска «Заявок на ДС» — по образцу доски «Заявки на проверку ДП/ДС» (те же жесты и классы dc-*). Карточку тащат мышью за любое место,
// Escape отменяет, пустое место двигает доску. Порядок колонки — кнопкой в её шапке: свой (как расставили мышью), новые, старые; выбор
// хранится в браузере. В колонке, показанной по дате, место решает дата: бросок в неё меняет только колонку; так же — без права
// расставлять (canPlace). Пока перенос пишется (waiting), новый не начинается.
const CONTROLS = 'button:not(.dc-card-title), input, select, textarea, label'
const EMPTY = []

function DcBoard({
  set, requests, hideClosed, canMove, canPlace, windowOpen, waiting, tracks, blockedReason, canEdit, titleOf, responsibleOf, filesOf, talkOf,
  onMove, onOpen, onAdd, onAction,
}) {
  const [drag, setDrag] = useState(null) // { id, origin: { column, beforeId }, target: { column, beforeId } | null }
  const [menu, setMenu] = useState(null) // { req, anchor }
  const [sorts, setSorts] = useState(() => readStored(KEYS.sorts, {}))
  const [limits, setLimits] = useState({})
  const boardRef = useRef(null)
  const stopGesture = useRef(null)
  const closeMenu = useCallback(() => setMenu(null), [])
  // Повторное нажатие на ту же «⋮» меню закрывает.
  const openMenu = useCallback((req, anchor) => setMenu(prev => (prev?.anchor === anchor ? null : { req, anchor })), [])
  useEffect(() => { writeStored(KEYS.sorts, sorts) }, [sorts])
  const changeSort = useCallback(column => setSorts(prev => {
    const key = sortKey(set, column)
    return { ...prev, [key]: nextSort(sortOf(prev, key)) }
  }), [set])
  const showMore = useCallback(column => setLimits(prev => {
    const key = sortKey(set, column)
    return { ...prev, [key]: (prev[key] || CLOSED_PAGE) + CLOSED_PAGE }
  }), [set])

  const columns = useMemo(() => set.columns.filter(c => !(hideClosed && c.closed)), [set, hideClosed])
  // Неизменившаяся колонка остаётся тем же массивом: перерисовываются только задетые переносом.
  const shownRef = useRef(new Map())
  const byColumn = useMemo(() => {
    const map = new Map(columns.map(c => [c.value, []]))
    for (const r of requests) map.get(set.valueOf(r))?.push(r)
    for (const [value, list] of map) {
      list.sort(COLUMN_SORTS[sortOf(sorts, sortKey(set, value))].compare(set))
      const old = shownRef.current.get(value)
      if (old && old.length === list.length && old.every((r, i) => r === list[i])) map.set(value, old)
    }
    shownRef.current = map
    return map
  }, [requests, columns, set, sorts])
  // Подписи карточек зависят от всех заявок (одноимённые контрагенты, ответственные), а функции для них меняются с каждой правкой.
  // Колонке — устойчивые функции и строка подписей: она перерисовывается, когда изменились её карточки или их подписи.
  const texts = useRef(null)
  texts.current = { titleOf, responsibleOf, filesOf, talkOf }
  const stable = useMemo(() => Object.fromEntries(
    ['titleOf', 'responsibleOf', 'filesOf', 'talkOf'].map(name => [name, req => texts.current[name](req)]),
  ), [])
  const labels = useMemo(() => new Map([...byColumn].map(([value, list]) => [value, list.map((r) => {
    const person = responsibleOf(r)
    const talk = talkOf(r)
    return [titleOf(r), person.key, person.name, filesOf(r), talk.messages, talk.unread].join('\u0001')
  }).join('\u0002')])), [byColumn, titleOf, responsibleOf, filesOf, talkOf])
  const limitOf = col => (col.closed ? limits[sortKey(set, col.value)] || CLOSED_PAGE : Infinity)

  const find = (id) => {
    for (const list of byColumn.values()) {
      const found = list.find(r => r.id === id)
      if (found) return found
    }
    return null
  }
  // Соседка снизу в своей колонке: бросок на прежнее место ничего не меняет.
  const placeOf = (req) => {
    const list = byColumn.get(set.valueOf(req)) || EMPTY
    return { column: set.valueOf(req), beforeId: list[list.findIndex(r => r.id === req.id) + 1]?.id ?? null }
  }
  // Под последней показанной карточкой стоят ещё не показанные: «в конец» — это перед первой из них.
  const realTarget = (target, draggedId) => {
    if (target.beforeId) return target
    const col = columns.find(c => c.value === target.column)
    return { ...target, beforeId: firstHidden(byColumn.get(target.column) || EMPTY, draggedId, limitOf(col)) }
  }

  // Пока несут карточку, заявки могли перечитаться: бросок решается по свежим данным.
  const latest = useRef(null)
  latest.current = { find, placeOf, realTarget, sorts, set, canPlace, onMove }
  // Ожидание записи — отметкой, а не через canMove: карточки не перерисовываются, а нажатие на них не двигает доску.
  const waitingRef = useRef(waiting)
  waitingRef.current = waiting

  const handlePointerDown = useCallback((e) => {
    if (e.button !== 0 || e.pointerType !== 'mouse' || stopGesture.current || e.target.closest(CONTROLS)) return
    const box = boardRef.current
    const onEnd = () => { stopGesture.current = null }
    const card = e.target.closest('.dc-card[data-movable]')
    if (!card) {
      if (!pressedScrollbar(e)) stopGesture.current = panByDrag(e, box, onEnd)
      return
    }
    const id = card.dataset.id
    const req = latest.current.find(id)
    if (!req || waitingRef.current) return
    // Статус, который человек видел в начале переноса, — условие записи.
    const seen = req[latest.current.set.field] ?? null
    const column = latest.current.set.valueOf(req)
    stopGesture.current = dragCard(e, {
      box, card, draggedId: id,
      onStart: () => setDrag({ id, origin: latest.current.placeOf(req), target: null }),
      onTarget: target => setDrag(prev => (prev ? { ...prev, target } : prev)),
      onDrop: (dropped) => {
        const now = latest.current
        setDrag(null)
        const fresh = now.find(id)
        if (!dropped || !fresh) return
        const moved = dropped.column !== column
        if (!now.canPlace || sortOf(now.sorts, sortKey(now.set, dropped.column)) !== 'manual') {
          if (moved) now.onMove(fresh, dropped.column, undefined, seen)
          return
        }
        const target = now.realTarget(dropped, id)
        const from = now.placeOf(fresh)
        if (!moved && target.column === from.column && target.beforeId === from.beforeId) return
        now.onMove(fresh, target.column, target.beforeId, seen)
      },
      onCancel: () => setDrag(null),
      onEnd,
    })
  }, [])
  useEffect(() => () => stopGesture.current?.(), [])

  // После «Переместить» и «Удалить» из меню фокус — на названии карточки, а нет её на доске — на самой доске. Карточка переезжает,
  // возвращается при отказе и пропадает после удаления — фокус восстанавливается, пока человек не ушёл сам (щелчок мимо окна,
  // открытие карточки, другой пункт меню). Перенос открыл «Результат проверки» (windowOpen) — фокус в него, после закрытия обратно.
  // Перед действием меню само ставит фокус на свою «⋮» (from) — это не уход человека.
  const returnFocus = useRef(null)
  const act = useCallback((req, type, value) => {
    returnFocus.current = type === 'move' || type === 'delete' ? { id: req.id, from: document.activeElement } : null
    onAction(req, type, value)
  }, [onAction])
  const openCard = useCallback((id) => {
    returnFocus.current = null
    onOpen(id)
  }, [onOpen])
  useEffect(() => {
    const forget = (e) => { if (!e.target.closest?.('.modal-overlay')) returnFocus.current = null }
    document.addEventListener('pointerdown', forget, true)
    return () => document.removeEventListener('pointerdown', forget, true)
  }, [])
  useLayoutEffect(() => {
    const back = returnFocus.current
    if (!back || menu) return
    const active = document.activeElement
    const overlay = document.querySelector('.modal-overlay')
    if (overlay) {
      // Пока открыто окно, фокус за него не уводим.
      const dialog = windowOpen ? overlay.firstElementChild : null
      if (dialog && !dialog.contains(active)) {
        dialog.setAttribute('tabindex', '-1')
        dialog.focus({ preventScroll: true })
      }
      return
    }
    const box = boardRef.current
    const title = box.querySelector(`.dc-card[data-id="${CSS.escape(back.id)}"] .dc-card-title`)
    const target = title?.offsetParent ? title : box
    if (active && active !== document.body && active !== box && active !== target && active !== back.from) returnFocus.current = null
    else {
      // Дальше «⋮» — обычный элемент: перешли на неё сами — фокус не возвращаем.
      back.from = null
      if (active !== target) target.focus({ preventScroll: true })
    }
  }, [byColumn, menu, windowOpen])

  // Положение доски переживает переход в реестр и обновление страницы — у каждого набора колонок своё.
  useLayoutEffect(() => {
    const box = boardRef.current
    const key = `${KEYS.scroll}:${set.key}`
    try { box.scrollLeft = Number(sessionStorage.getItem(key)) || 0 } catch { /* приватный режим */ }
    let timer = null
    const save = () => {
      timer = null
      try { sessionStorage.setItem(key, String(Math.round(box.scrollLeft))) } catch { /* приватный режим */ }
    }
    const onScroll = () => { if (!timer) timer = setTimeout(save, 150) }
    box.addEventListener('scroll', onScroll, { passive: true })
    return () => { box.removeEventListener('scroll', onScroll); clearTimeout(timer) }
  }, [set])

  const slot = drag ? (drag.target || drag.origin) : null
  const dragged = drag ? find(drag.id) : null
  const slotIn = (col, mode) => {
    if (slot?.column !== col.value) return null
    if (!dragged) return slot.beforeId ?? SLOT_AT_END
    const shown = (byColumn.get(col.value) || EMPTY).slice(0, limitOf(col))
    if (!canPlace && drag.target) {
      // Без права расставлять: в своей колонке бросок ничего не меняет, в другой — карточка встанет наверх.
      if (col.value === drag.origin.column) return null
      if (mode === 'manual') return shown.find(r => r.id !== dragged.id)?.id ?? SLOT_AT_END
    }
    if (mode === 'manual') return slot.beforeId ?? SLOT_AT_END
    // По дате: заглушка там, куда карточка встанет сама.
    const compare = COLUMN_SORTS[mode].compare(set)
    return shown.find(r => r.id !== dragged.id && compare(dragged, r) < 0)?.id ?? SLOT_AT_END
  }

  return (
    <div
      ref={boardRef} className={`dc-board dcb-board${drag ? ' is-dragging' : ''}${waiting ? ' is-waiting' : ''}`} tabIndex={-1}
      aria-label={`Доска заявок: ${set.label.toLowerCase()}`} aria-busy={waiting || undefined}
      onPointerDown={handlePointerDown} onDragStart={e => e.preventDefault()}
    >
      {columns.map(col => {
        const mode = sortOf(sorts, sortKey(set, col.value))
        return (
          <DcBoardColumn
            key={`${set.key}:${col.value}`} col={col} setKey={set.key} sort={mode} list={byColumn.get(col.value) || EMPTY} limit={limitOf(col)}
            isOver={drag?.target?.column === col.value} slotBefore={slotIn(col, mode)} liftedId={drag?.origin.column === col.value ? drag.id : null}
            canAdd={canEdit && set.key === 'stage' && col.value === 'contract_check'}
            labels={labels.get(col.value)} {...stable} canMove={canMove} canPlace={canPlace} tracks={tracks}
            onSort={changeSort} onMore={showMore} onOpen={openCard} onMenu={openMenu} onAdd={onAdd}
          />
        )
      })}
      {menu && (
        <DcBoardMenu
          req={find(menu.req.id) || menu.req} anchor={menu.anchor} set={set} canMove={canMove} canEdit={canEdit}
          blocked={blockedReason(find(menu.req.id) || menu.req)} waiting={waiting} onAction={act} onClose={closeMenu}
        />
      )}
    </div>
  )
}

export default memo(DcBoard)
