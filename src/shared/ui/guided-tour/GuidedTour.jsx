import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { IconClose } from '../../../components/icons/ActionIcons'
import { placeCard } from './placeCard'

const PAD = 4 // рамка отступает от подсвеченного на столько
const SHEET = '(max-width: 768px)' // подсказка — панелью у нижнего края
const MARGIN = 16 // запас вокруг места при прокрутке к нему
const WAIT = 1000 // сколько ждать пропавшее место шага, мс

const MODAL = '[aria-modal="true"]'

function find(step) {
  const els = [...document.querySelectorAll(step.target)].filter((el) => el.getClientRects().length)
  return step.first ? els.slice(0, 1) : els
}

// Место закреплено в окне (панель у края) — прокручивать к нему нечего.
function isPinned(el) {
  for (let n = el; n; n = n.parentElement) if (getComputedStyle(n).position === 'fixed') return true
  return false
}

function rectOf(els) {
  const r = els.map((el) => el.getBoundingClientRect()).filter((b) => b.width || b.height)
  if (!r.length) return null
  const x = Math.min(...r.map((b) => b.left)) - PAD
  const y = Math.min(...r.map((b) => b.top)) - PAD
  return { x, y, w: Math.max(...r.map((b) => b.right)) + PAD - x, h: Math.max(...r.map((b) => b.bottom)) + PAD - y }
}

function scrollerOf(el) {
  for (let n = el?.parentElement; n; n = n.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(n).overflowY)) return n
  }
  return document.scrollingElement
}

// Всё в области, кроме подсвеченного, — inert: ни щелчка, ни фокуса, ни чтения диктором, а прокрутка остаётся живой (её получает
// предок). Строки состояния (role="status" / "alert") и слой самих подсказок (при scope = body он внутри области) не трогаем: ход
// подсвеченного действия должен быть слышен. Закрытое показом копится в muted: повторный вызов закрывает то, что появилось позже,
// и открывает то, что стало местом шага. inert, поставленный самой страницей, в muted не попадает и остаётся.
function muteAround(scope, targets, muted) {
  // Место заменили узлом внутри закрытого соседа — закрытое показом на пути к нему и внутри него снова доступно.
  muted.forEach((el) => {
    if (!targets.some((t) => el.contains(t) || t.contains(el))) return
    el.inert = false
    muted.delete(el)
  })
  const walk = (node) => {
    for (const child of node.children) {
      if (targets.includes(child) || child.matches('.sh-tour, [role="status"], [role="alert"]')) continue
      if (targets.some((t) => child.contains(t))) walk(child)
      else if (!child.inert) { child.inert = true; muted.add(child) }
    }
  }
  walk(scope)
}

/**
 * Подсказки по шагам: страница затемнена, светится одно место, рядом — карточка (на телефоне — панель у нижнего края). Подсвеченное
 * остаётся рабочим, остальное в `scope` на время показа недоступно (`inert`). Escape, крестик и «Пропустить» закрывают показ. Модальное
 * окно (открытое подсвеченной кнопкой или само) показ приостанавливает: закрыли окно — он продолжается с того же шага.
 * Место шага пропало со страницы — вместо рамки сплошное затемнение, секунда ожидания: вернулось — шаг тот же, нет — следующий.
 *
 * @param {object} props
 * @param {{ key: string, target: string, title: string, text: string, sides?: string[], first?: boolean, raise?: boolean }[]} props.steps Шаги; `target` — селектор
 *   подсвечиваемого (несколько элементов — общая рамка), `first` — только первый из
 *   найденных, `sides` — стороны карточки по предпочтению, `raise` — на телефоне поднять место к верху экрана. Шаг без места на странице пропускается.
 * @param {(atLast: boolean) => void} props.onClose Закрыть показ; atLast — закрыли на последнем шаге.
 * @param {string} [props.finishLabel] Подпись главной кнопки последнего шага.
 * @param {() => void} [props.onFinish] Её действие; по умолчанию — `onClose`.
 * @param {string} [props.scope] Селектор области, недоступной на время показа.
 * @param {() => (HTMLElement | null)} [props.returnFocus] Кому отдать фокус после закрытия.
 */
export default function GuidedTour({ steps: wanted, onClose, finishLabel = 'Готово', onFinish = () => onClose(true), scope = 'body', returnFocus }) {
  const id = useId()
  // Состав шагов — на момент открытия: счётчик «2 из 4» посреди показа не меняется.
  const [steps] = useState(() => wanted.filter((s) => find(s).length))
  const [index, setIndex] = useState(0)
  const [hole, setHole] = useState(null)
  const [spot, setSpot] = useState(null) // null — место ещё не измерено: карточка прозрачна, но фокус уже принимает
  const [sheet, setSheet] = useState(() => window.matchMedia(SHEET).matches)
  const [lift, setLift] = useState(0) // телефон: подсвечено закреплённое у нижнего края — панель встаёт над ним
  const [paused, setPaused] = useState(() => !!document.querySelector(MODAL))
  const [lost, setLost] = useState(false) // места шага сейчас на странице нет
  const [restarts, setRestarts] = useState(0) // шаг настраивается заново: место появилось после паузы
  const cardRef = useRef(null)
  const mainRef = useRef(null)
  const closeRef = useRef(onClose)
  const focusRef = useRef(returnFocus)
  closeRef.current = onClose
  focusRef.current = returnFocus
  const step = steps[index]
  const last = index === steps.length - 1
  const lastRef = useRef(last)
  lastRef.current = last
  const close = () => onClose(last)

  // Соседний шаг, место которого сейчас есть на странице (подсвеченное живое: вид могли переключить). Дальше мест нет — конец показа.
  const go = useCallback((dir) => {
    let i = index + dir
    while (steps[i] && !find(steps[i]).length) i += dir
    if (steps[i]) setIndex(i)
    else if (dir > 0) closeRef.current(true)
  }, [index, steps])

  const measure = useCallback(() => {
    if (!step) return
    const phone = window.matchMedia(SHEET).matches
    setSheet(phone)
    const next = rectOf(find(step))
    const card = cardRef.current
    setLost(!next)
    if (!next) {
      // Карточка остаётся где была; если её ещё не ставили (или это была панель) — посередине окна.
      if (card && !phone) setSpot((prev) => prev || { x: Math.max(0, (window.innerWidth - card.offsetWidth) / 2), y: Math.max(0, (window.innerHeight - card.offsetHeight) / 2), side: 'inside', arrow: 0 })
      return
    }
    setHole((prev) => (prev && ['x', 'y', 'w', 'h'].every((k) => prev[k] === next[k]) ? prev : next))
    setLift(phone && isPinned(find(step)[0]) ? Math.max(0, window.innerHeight - next.y + 8) : 0)
    if (!card || phone) { setSpot(null); return }
    // Ширина и высота вёрстки: появление карточки (transform) их не искажает.
    const place = placeCard(next, { w: card.offsetWidth, h: card.offsetHeight }, { w: window.innerWidth, h: window.innerHeight }, step.sides)
    setSpot((prev) => (prev && ['x', 'y', 'side', 'arrow'].every((k) => prev[k] === place[k]) ? prev : place))
  }, [step])

  useEffect(() => { if (!steps.length) closeRef.current(true) }, [steps])

  // Шаг: остальное — недоступно, место — в видимую часть, рамка следует за прокруткой и размерами.
  useLayoutEffect(() => {
    if (!step || paused) return undefined
    const targets = find(step) // после паузы места может не оказаться: тогда закрыто всё, а шаг ждёт
    const area = document.querySelector(scope) || document.body
    const muted = new Set()
    muteAround(area, targets, muted)
    const scroller = scrollerOf(targets[0])
    const phone = sheet // телефон повернули посреди шага — шаг настраивается заново: прокрутка и запас под панелью
    const card = cardRef.current
    // Панель закрывает низ страницы — запас прокрутки на её высоту, чтобы и последнее в рамке можно было поднять над ней.
    const padBefore = scroller.style.paddingBottom
    if (phone && card) scroller.style.paddingBottom = `${card.offsetHeight + MARGIN}px`

    const box = rectOf(targets)
    const view = scroller.getBoundingClientRect()
    const top = Math.max(0, view.top) + (phone ? parseFloat(getComputedStyle(scroller).paddingTop) || 0 : MARGIN)
    const bottom = Math.min(window.innerHeight, view.bottom) - MARGIN - (phone && card ? card.offsetHeight : 0)
    if (box && !isPinned(targets[0])) {
      const by = box.y < top || box.h > bottom - top || (phone && step.raise) ? box.y - top : Math.max(0, box.y + box.h - bottom)
      // Высокое место уже видно почти целиком от начала — страницу не двигаем.
      const still = box.y >= top && box.y < top + (bottom - top) / 2 && box.h > bottom - top && !phone
      if (Math.abs(by) > 1 && !still) {
        scroller.scrollBy({ top: by, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
      }
    }
    measure()
    // Набирают в подсвеченном поле (телефон повернули) — фокус не отнимаем: записалась бы половина набранного.
    const active = document.activeElement
    if (!(active?.matches('input, textarea, select') && targets.some((t) => t.contains(active)))) mainRef.current?.focus({ preventScroll: true })

    const watch = new ResizeObserver(measure)
    targets.forEach((el) => watch.observe(el))
    if (card) watch.observe(card)
    if (scroller.firstElementChild) watch.observe(scroller.firstElementChild)
    document.addEventListener('scroll', measure, true)
    // Страница живёт дальше: дорисованное — тоже недоступно, место заменили другим элементом — рамка на нём, убрали — ожидание.
    const sync = () => {
      if (document.querySelector(MODAL)) { setPaused(true); return }
      const now = find(step)
      // Шаг начинался без места, а оно появилось — настраиваем заново: прокрутка к нему и запас под панелью.
      if (now.length && !targets.length) { setRestarts((n) => n + 1); return }
      now.forEach((el) => { if (!targets.includes(el)) watch.observe(el) })
      muteAround(area, now, muted)
      measure()
    }
    window.addEventListener('resize', sync)
    let frame = 0
    const changes = new MutationObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(sync)
    })
    changes.observe(document.body, { childList: true, subtree: true })
    return () => {
      changes.disconnect()
      cancelAnimationFrame(frame)
      watch.disconnect()
      window.removeEventListener('resize', sync)
      document.removeEventListener('scroll', measure, true)
      scroller.style.paddingBottom = padBefore
      muted.forEach((el) => { el.inert = false })
    }
  }, [step, scope, measure, paused, restarts, sheet])

  // Одно правило для пропавшего посреди шага и не найденного после паузы: секунду ждём, потом дальше (с последнего шага — конец).
  // Смена шага, пауза, возвращение места и уход со страницы отсчёт снимают.
  useEffect(() => {
    if (!lost || paused) return undefined
    const timer = setTimeout(() => go(1), WAIT)
    return () => clearTimeout(timer)
  }, [lost, paused, go])

  useEffect(() => {
    if (!paused) return undefined
    const wait = new MutationObserver(() => { if (!document.querySelector(MODAL)) setPaused(false) })
    wait.observe(document.body, { childList: true, subtree: true })
    return () => wait.disconnect()
  }, [paused])

  useEffect(() => {
    const onKey = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      // Поверх показа — чужое модальное окно (вход после истёкшей сессии): Escape — его.
      if (document.querySelector(MODAL)) return
      // В живом поле Escape — отмена набранного, а не выход из подсказок.
      if (event.target.matches?.('input, textarea, select')) return
      event.preventDefault()
      event.stopPropagation()
      closeRef.current(lastRef.current)
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [])

  // Фокус после закрытия: только если он был в карточке (исчез вместе с ней), а не ушёл в другое место.
  useEffect(() => () => {
    setTimeout(() => {
      if (document.querySelector('.sh-tour')) return
      if (!document.activeElement || document.activeElement === document.body) focusRef.current?.()?.focus({ preventScroll: true })
    }, 0)
  }, [])

  if (!step || paused) return null
  return createPortal(
    <div className={`sh-tour${sheet ? ' is-sheet' : ''}`}>
      {/* Затемнение у рамки — её тень и пропало бы вместе с ней: без места оно сплошное. */}
      {lost
        ? <div className="sh-tour__shade" />
        : hole && <div className="sh-tour__hole" style={{ left: hole.x, top: hole.y, width: hole.w, height: hole.h }} />}
      <div
        key={step.key}
        ref={cardRef}
        className="sh-tour__card"
        role="dialog"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-text`}
        data-step={step.key}
        data-side={sheet ? (lift ? 'sheet-up' : 'sheet') : spot?.side}
        style={sheet ? { bottom: lift || undefined } : { left: spot?.x ?? 0, top: spot?.y ?? 0, opacity: spot ? undefined : 0, '--sh-tour-arrow': `${spot?.arrow ?? 0}px` }}
      >
        <h2 className="sh-tour__title" id={`${id}-title`}>{step.title}</h2>
        <p className="sh-tour__text" id={`${id}-text`}>{step.text}</p>
        <div className="sh-tour__foot">
          <span className="sh-tour__count">{index + 1} из {steps.length}</span>
          {index > 0
            ? <button type="button" className="sh-tour__btn" onClick={() => go(-1)}>Назад</button>
            : <button type="button" className="sh-tour__btn" onClick={close}>Пропустить</button>}
          <button ref={mainRef} type="button" className="sh-tour__btn is-main" onClick={last ? onFinish : () => go(1)}>{last ? finishLabel : 'Далее'}</button>
        </div>
        <button type="button" className="sh-tour__close" aria-label="Закрыть подсказки" onClick={close}><IconClose size={16} /></button>
      </div>
    </div>,
    document.body,
  )
}
