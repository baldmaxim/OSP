// Ширины столбцов таблицы сметы КП / ПЗ, которые человек меняет сам (09.12.2026, владелец: «сделай такую же как в
// /dc-requests возможность раздвигать столбцы, обязательно должно работать быстро и оптимизированно, также как там»).
// Та же граница в шапке (ColumnResizeHandle: мышь, двойной щелчок — по умолчанию, стрелки, Shift — крупнее, Delete), та же
// кнопка сброса (ColumnWidthsReset), то же хранение (utils/columnWidths: localStorage, rem) и тот же способ быстроты: пока
// тянут, React таблицу не перерисовывает — ширины пишутся прямо в <col>, ширину таблицы и отступы закреплённых справа
// столбцов (CSS-переменные --kpe-r-<ключ> у таблицы: одна запись вместо стиля каждой ячейки), не чаще раза в кадр; в
// состояние — один раз, по отпусканию. Скрывать строки вне экрана, как в /dc-requests (useColumnWidths, createRowFreezer),
// не нужно: таблица сметы и так рисует только видимые (VirtualTableBody).
//
// Сетка своя, не useColumnWidths: наименование — всё место между кодом и числами, столбцы после него закреплены справа;
// мало места — у наименования своя ширина, таблица прокручивается вбок (estimateLayout). Поэтому граница идёт за мышью так
// (boundaryTarget):
//   • между кодом и наименованием — меняется код (место отдаёт или берёт наименование);
//   • правее наименования, когда числа закреплены справа, — столбец справа от границы: правый край чисел стоит у края
//     окна. Наименованию остаётся не меньше MIN_FREE_NAME_REM — дальше граница не идёт, вид посреди перетаскивания не
//     переключается;
//   • без закрепления (узкое окно) — столбец слева от границы, в том числе наименование и последний столбец (его правый
//     край — край таблицы): таблица становится шире или уже. При закреплении у последнего столбца своей границы нет —
//     его правый край стоит у края окна, ширину меняет граница слева от него.
// Верхняя строка на экране стоит на месте: наименование другой ширины переносится иначе, и строки над ней меняют высоту.
import { useCallback, useMemo, useRef, useState } from 'react'
import { COLUMN_WIDTH_MAX, COLUMN_WIDTH_MIN, readColumnWidths, writeColumnWidths } from '../../utils/columnWidths'

export const SEL_W = 2.25
// Места под наименование между кодом и числами ≥ 22rem — числа закреплены справа, наименованию — всё это место. Меньше
// (ноутбук с меню) — наименованию 26rem (или своя ширина), правые столбцы уходят в прокрутку вбок: у «Алии» при 18rem в
// четыре строки не умещалось 12 % наименований, при 26rem — меньше 1 %.
export const MIN_FREE_NAME_REM = 22
export const NARROW_NAME_REM = 26
const NAME_MIN_REM = 12
const HEAD_PX = 44

const round = (rem) => Math.round(rem * 1000) / 1000
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

// Раскладка таблицы: закреплены ли числа справа, ширина наименования и таблицы (px), отступы справа (rem) столбцов после
// наименования. pin — вид, заданный на время перетаскивания (null — по месту).
export function estimateLayout(columns, widthOf, boxPx, rem, pin = null) {
  let leftRem = SEL_W
  let rightRem = 0
  for (const c of columns) {
    if (c.key === 'name') continue
    if (c.left) leftRem += widthOf(c.key)
    else rightRem += widthOf(c.key)
  }
  const room = boxPx - (leftRem + rightRem) * rem
  const pinRight = pin ?? room >= MIN_FREE_NAME_REM * rem
  const nameWidth = pinRight ? Math.max(Math.floor(room) - 1, NAME_MIN_REM * rem) : widthOf('name') * rem
  const offsets = {}
  let r = rightRem
  for (const c of columns) {
    if (c.left || c.key === 'name') continue
    r -= widthOf(c.key)
    offsets[c.key] = round(r)
  }
  return { pinRight, room, nameWidth, tableWidth: (leftRem + rightRem) * rem + nameWidth, offsets }
}

// Какой столбец меняет граница у правого края столбца key: { key, sign } — sign: ширина растёт, когда граница идёт вправо (1)
// или влево (-1); null — границы нет (последний столбец при закреплении справа).
export function boundaryTarget(columns, key, pinRight) {
  const i = columns.findIndex((c) => c.key === key)
  if (i < 0) return null
  const x = columns[i]
  const y = columns[i + 1]
  if (x.left) return { key: x.key, sign: 1 }
  if (pinRight) return y && !y.left ? { key: y.key, sign: -1 } : null
  return { key: x.key, sign: 1 }
}

// Пределы ширины столбца target при раскладке lay: у чисел, закреплённых справа, место берётся у наименования — ему не
// меньше MIN_FREE_NAME_REM.
function limitsOf(target, lay, rem, widthOf) {
  const start = widthOf(target.key)
  let max = COLUMN_WIDTH_MAX
  if (lay.pinRight && target.key !== 'name') max = Math.min(max, start + Math.max(0, lay.room / rem - MIN_FREE_NAME_REM))
  const min = target.key === 'name' ? NAME_MIN_REM : COLUMN_WIDTH_MIN
  return { start, min: Math.min(min, start), max: Math.max(max, start) }
}

// Первая строка, видимая под шапкой, — её держим на месте.
function topRowOf(wrap) {
  const edge = wrap.getBoundingClientRect().top + HEAD_PX
  for (const tr of wrap.querySelectorAll('tbody tr[data-index]')) {
    if (tr.getBoundingClientRect().bottom > edge + 1) return tr
  }
  return null
}

// Перетаскивание границы: e — pointerdown по ColumnResizeHandle. Пишет ширины в DOM раз в кадр; отпустили — onCommit(key,
// ширина) (состояние и запись), отменили (указатель потерян) — вернуть как было. Возвращает false, если тянуть нечего.
export function dragBoundary({ event: e, table, wrap, columns, widthOf, lay, boxPx, rem, target, onCommit, onEnd }) {
  if (e.button !== 0 || !table || !wrap || !target) return false
  const handleEl = e.currentTarget
  try { handleEl.setPointerCapture(e.pointerId) } catch { return false /* указатель уже отпущен — тянуть нечего */ }
  e.preventDefault()
  e.stopPropagation()
  const lim = limitsOf(target, lay, rem, widthOf)
  const colOf = new Map(columns.map((c) => [c.key, table.querySelector(`col[data-col="${c.key}"]`)]))
  const written = new Map() // CSS-переменная → значение: пишется только изменившееся
  const startX = e.clientX
  let x = startX
  let shown = lim.start
  let frame = 0
  let done = false
  let anchor = null

  const paint = (w) => {
    const L = estimateLayout(columns, (k) => (k === target.key ? w : widthOf(k)), boxPx, rem, lay.pinRight)
    if (!anchor?.isConnected) anchor = topRowOf(wrap)
    const before = anchor ? anchor.getBoundingClientRect().top : 0
    if (target.key !== 'name') {
      const col = colOf.get(target.key)
      if (col) col.style.width = `${w}rem`
    }
    const nameCol = colOf.get('name')
    if (nameCol) nameCol.style.width = `${L.nameWidth}px`
    table.style.width = `${L.tableWidth}px`
    for (const [k, v] of Object.entries(L.offsets)) {
      const name = `--kpe-r-${k}`
      const val = `${v}rem`
      if (written.get(name) !== val) { table.style.setProperty(name, val); written.set(name, val) }
    }
    if (anchor) {
      const shift = anchor.getBoundingClientRect().top - before
      if (Math.abs(shift) >= 0.5) wrap.scrollTop += shift
    }
    shown = w
  }
  const step = () => {
    frame = 0
    const w = round(clamp(lim.start + (target.sign * (x - startX)) / rem, lim.min, lim.max))
    if (w !== shown) paint(w)
  }
  const onMove = (ev) => {
    if (ev.clientX === x) return
    x = ev.clientX
    if (!frame) frame = requestAnimationFrame(step)
  }
  const veil = document.createElement('div')
  const finish = (ok) => {
    if (done) return
    done = true
    if (frame) {
      cancelAnimationFrame(frame)
      frame = 0
      if (ok) step()
    }
    handleEl.removeEventListener('pointermove', onMove)
    handleEl.removeEventListener('pointerup', onUp)
    handleEl.removeEventListener('pointercancel', onCancel)
    handleEl.removeEventListener('lostpointercapture', onCancel)
    handleEl.removeAttribute('data-dragging')
    document.body.classList.remove('is-col-resizing')
    veil.remove()
    if (ok && Math.abs(shown - lim.start) >= 0.001) onCommit(target.key, shown)
    else if (shown !== lim.start) paint(lim.start)
    onEnd?.()
  }
  const onUp = () => finish(true)
  const onCancel = () => finish(false)
  handleEl.setAttribute('data-dragging', '')
  // Пока тянут, курсор не мигает над другими элементами (ColumnResizeHandle.css, .col-resize-veil).
  veil.className = 'col-resize-veil'
  document.body.append(veil)
  document.body.classList.add('is-col-resizing')
  handleEl.addEventListener('pointermove', onMove)
  handleEl.addEventListener('pointerup', onUp)
  handleEl.addEventListener('pointercancel', onCancel)
  handleEl.addEventListener('lostpointercapture', onCancel)
  return true
}

// Ширина столбца target на шаг клавишами: delta — сдвиг границы, rem.
export function stepWidth(target, lay, rem, widthOf, delta) {
  const lim = limitsOf(target, lay, rem, widthOf)
  return round(clamp(lim.start + target.sign * delta, lim.min, lim.max))
}

// Свои ширины: в rem, по ключу столбца; равные ширине по умолчанию не хранятся. version меняется при каждой записи —
// таблица перерисовывается один раз; границы и кнопка сброса подписаны отдельно (subscribe).
export default function useEstimateColumnWidths(storageKey, allColumns) {
  const defaults = useMemo(() => {
    const m = new Map(allColumns.filter((c) => c.key !== 'name').map((c) => [c.key, c.width]))
    m.set('name', NARROW_NAME_REM)
    return m
  }, [allColumns])
  const defRef = useRef(defaults)
  defRef.current = defaults
  const custom = useRef(null)
  if (custom.current === null) custom.current = readColumnWidths(storageKey)
  const [version, setVersion] = useState(0)
  const listeners = useRef(new Set())

  const widthOf = useCallback((key) => custom.current[key] ?? defRef.current.get(key) ?? COLUMN_WIDTH_MIN, [])
  const subscribe = useCallback((fn) => {
    listeners.current.add(fn)
    return () => listeners.current.delete(fn)
  }, [])
  const isCustomized = useCallback(() => Object.keys(custom.current).some((k) => defRef.current.has(k)), [])
  const write = useCallback((next) => {
    custom.current = next
    writeColumnWidths(storageKey, next)
    setVersion((n) => n + 1)
    for (const fn of listeners.current) fn()
  }, [storageKey])
  // Ширина столбца key (rem); null — по умолчанию.
  const save = useCallback((key, rem) => {
    const next = { ...custom.current }
    const d = defRef.current.get(key)
    if (rem === null || rem === undefined || (d !== undefined && Math.abs(rem - d) < 0.01)) delete next[key]
    else next[key] = rem
    write(next)
  }, [write])
  const resetAll = useCallback(() => write({}), [write])

  return useMemo(() => ({ version, widthOf, subscribe, isCustomized, save, resetAll }), [version, widthOf, subscribe, isCustomized, save, resetAll])
}
