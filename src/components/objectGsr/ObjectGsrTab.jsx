// ГПР объекта — вкладка «ГПР» карточки объекта (/general/objects/:id?tab=gpr, прежний адрес ?tab=gsr; миграции 20270315,
// 20270321). 11.12.2026 (владелец): «ГСР и ГПР — одно и то же» — одна вкладка на основе бывшей «ГСР» (правка по позициям,
// история, обе базы); из прежней «ГПР» (components/gpr) взяты № п/п и вид работ, поиск и выгрузка в Excel.
// Диаграмма «заказчик / подрядчик» по позициям: у позиции
// линия заказчика и тонкие линии подрядчиков на одной шкале, позже срока — красным с «+N», столбец «Откл.», сдвиг от
// исходного графика — значком и светлым участком полосы. Сворачивание — уровнями «1 2 3 Все» (запоминается по объекту) и
// стрелкой у заголовка; «Позже срока: N» — она же фильтр. Нажатие на строку — окно позиции (ObjectGsrItemDialog).
// Читает право «Объекты» (и охват объекта), правит только администратор — проверяет база. Расчёты — utils/objectGsr.js,
// запросы — services/objectGsr.js (2 запроса при открытии). Загрузка из Excel — своим чанком по нажатию.
// 15.12.2026 (владелец): у разделов свои цвета (gsrSectionHues), легенда — только то, что нарисовано (gsrLegend), высота
// диаграммы — по окну (одна вертикальная прокрутка; см. fitHeight), на телефоне — в высоту окна под полосой меню.
// data-gsr-state у корня (loading | missing | denied | error | empty | ready) — по нему стенд ждёт вкладку.
import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useRole } from '../../contexts/RoleContext'
import useBodyClass from '../../hooks/useBodyClass'
import {
  GSR_HUES, MONTH_PX, buildGsrTree, fmtDay, groupPlan, gsrExportRows, gsrLegend, gsrRange, gsrScale, gsrSearchCount, gsrSectionHues,
  gsrSummary, headerLevels, isGroupOpen, nodePath, plural, todayDay, ungroupPlan, visibleGsrRows,
} from '../../utils/objectGsr'
import { applyGsrPlacement, deleteGsrItem, groupGsrItems, loadGsr } from '../../services/objectGsr'
import {
  IconArrowUpRight, IconCalendar, IconClose, IconFileDown, IconFitWidth, IconHistory, IconPlus, IconSelect, IconUpload,
} from '../icons/ActionIcons'
import { IconSearch } from '../icons/ToolbarIcons'
import ObjectGsrChart, { GsrTip } from './ObjectGsrChart'
import ObjectGsrItemDialog from './ObjectGsrItemDialog'
import { GsrConfirmDialog, GsrLogDialog, GsrModal, GsrNameDialog, GsrNewItemDialog } from './ObjectGsrDialogs'
import './ObjectGsr.css'
import '../../styles/fonts.css'
import '../../styles/workUi.css'

const ObjectGsrImportDialog = lazy(() => import('./ObjectGsrImportDialog'))

const PHONE_W = 640
const COMPACT_W = 900
// Диаграмма занимает окно до низа: страница не прокручивается, прокрутка одна — у диаграммы. Если до низа окна осталось
// меньше FIT_MIN (низкое окно, крупная шапка) и на телефоне — высота в окно под полосой меню: страница сначала докручивает
// до диаграммы, дальше прокручивается она (шкала месяцев закреплена), у края колесо и палец снова двигают страницу.
const FIT_MIN = 360
const FIT_GAP = 16

// Кто прокручивает страницу: в приложении — .main-content (у .layout высота окна и overflow: hidden), без обвязки — окно.
function scrollParent(el) {
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY
    if (oy === 'auto' || oy === 'scroll') return p
  }
  return null
}

// Высота области прокрутки: от её верха до низа видимой части страницы минус то, что под ней (рамка вкладки, отступ
// страницы). Отступ снизу меряется, только когда страница длиннее видимой части (иначе в нём пустое место) — до того
// берётся прежний. Положение — в координатах содержимого страницы: прокрутка страницы его не меняет.
function fitHeight(el, belowRef, phone) {
  const sp = scrollParent(el)
  const r = el.getBoundingClientRect()
  const doc = document.documentElement
  const origin = sp ? sp.getBoundingClientRect().top - sp.scrollTop : -window.scrollY
  const scrollH = sp ? sp.scrollHeight : doc.scrollHeight
  const viewH = sp ? sp.clientHeight : window.innerHeight
  if (scrollH > (sp ? sp.clientHeight : doc.clientHeight) + 1) belowRef.current = Math.max(0, Math.round(scrollH - (r.bottom - origin)))
  const below = belowRef.current ?? FIT_GAP
  const h = Math.floor(viewH - (r.top - origin) - below)
  if (h >= FIT_MIN && !phone) return h
  const bar = document.querySelector('.mobile-topbar')
  const top = bar && getComputedStyle(bar).position === 'fixed' ? bar.getBoundingClientRect().height : 0
  return Math.max(FIT_MIN - 80, Math.floor(viewH - top - FIT_GAP))
}

// Уровень сворачивания — в браузере, по объекту: 1–3 или 'all'. Первый экран — уровень 1 (только разделы).
const levelKey = (objectId) => `osp:gsr-level:${objectId}`
function readLevel(objectId) {
  try {
    const v = window.localStorage.getItem(levelKey(objectId))
    if (v === 'all') return null
    const n = Number(v)
    return n >= 1 && n <= 3 ? n : 1
  } catch {
    return 1
  }
}
function saveLevel(objectId, level) {
  try { window.localStorage.setItem(levelKey(objectId), level === null ? 'all' : String(level)) } catch { /* приватный режим */ }
}

const EMPTY = { loading: true, loaded: false, available: false, reason: null, items: [], contractors: [], error: '' }

// Легенда — образцы линий серым (цвет — раздел, кроме красного «позже срока»); строки — только для того, что есть на диаграмме.
function Legend({ has }) {
  return (
    <div className="gsr-legend" aria-label="Обозначения">
      {has.cust && <span><i className="gsr-lg gsr-ln is-cust dot-s dot-e" />Срок заказчика</span>}
      {has.group && <span><i className="gsr-lg gsr-ln is-grp dot-s dot-e" />Общий срок раздела или группы</span>}
      {has.ctr && <span><i className="gsr-lg gsr-ln is-ctr dot-s dot-e" />Подрядчик</span>}
      {has.late && <span><i className="gsr-lg gsr-ln is-late dot-e" />Подрядчик позже срока</span>}
      {has.shift && <span><i className="gsr-lg gsr-ln is-base dot-s dot-e" />Сдвиг от исходного графика</span>}
      {has.ms && <span><i className="gsr-lg is-ms" />Веха</span>}
      {has.today && <span><i className="gsr-lg is-today" />Сегодня</span>}
      <span className="gsr-lg-hues">
        <i className="gsr-lg-dots" aria-hidden="true">
          {Array.from({ length: GSR_HUES }, (_, i) => <b key={i} className={`gsr-hue-${i}`} />)}
        </i>
        Цвет — раздел ГПР
      </span>
    </div>
  )
}

const DialogFallback = ({ onClose }) => (
  <GsrModal title="Загрузка ГПР из Excel" size="narrow" onClose={onClose}><p className="gsr-hint">Открываем окно…</p></GsrModal>
)

// Выгрузка в Excel (из прежней «ГПР»): все позиции в порядке дерева; библиотека xlsx — только по нажатию.
// Столбцы «№ п/п … Окончание» читает «Загрузить из Excel» (файл загружается обратно в пустой ГПР).
const EXPORT_DATE_COLS = [4, 5, 7, 8]
async function exportGsrExcel(tree, objectName) {
  const XLSX = await import('xlsx')
  const rows = gsrExportRows(tree)
  const ws = XLSX.utils.aoa_to_sheet(rows)
  for (let r = 1; r < rows.length; r++) {
    for (const c of EXPORT_DATE_COLS) {
      const cell = ws[XLSX.utils.encode_cell({ r, c })]
      if (cell && typeof cell.v === 'number') cell.z = 'dd.mm.yyyy'
    }
  }
  ws['!cols'] = [8, 10, 14, 70, 11, 11, 8, 11, 11, 40, 10, 30].map((wch) => ({ wch }))
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'ГПР')
  const safe = String(objectName || 'объект').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)
  XLSX.writeFile(wb, `ГПР ${safe} ${fmtDay(todayDay())}.xlsx`)
}

export default function ObjectGsrTab({ objectId, objectName = '' }) {
  useBodyClass('ui-work-portal')
  const { isAdmin, isSuperAdmin } = useRole()
  const admin = !!(isAdmin || isSuperAdmin)

  // ── Данные ──
  const [data, setData] = useState(EMPTY)
  const seq = useRef(0)
  const load = useCallback(async () => {
    const my = ++seq.current
    try {
      const res = await loadGsr(objectId)
      if (my === seq.current) setData({ loading: false, loaded: true, error: '', ...res })
    } catch (e) {
      if (my === seq.current) setData((d) => ({ ...d, loading: false, error: e?.message || String(e) }))
    }
  }, [objectId])
  useEffect(() => {
    setData(EMPTY)
    load()
  }, [load])

  const tree = useMemo(() => buildGsrTree(data.items, data.contractors), [data.items, data.contractors])
  const hues = useMemo(() => gsrSectionHues(tree), [tree])
  const summary = useMemo(() => gsrSummary(tree), [tree])
  const levelsN = useMemo(() => headerLevels(tree), [tree])
  const today = useMemo(() => todayDay(), [])

  // ── Сворачивание и фильтр ──
  const [level, setLevelState] = useState(() => readLevel(objectId))
  const [openSet, setOpenSet] = useState(() => new Set())
  const [closedSet, setClosedSet] = useState(() => new Set())
  const [lateOnly, setLateOnly] = useState(false)
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query)
  useEffect(() => {
    setLevelState(readLevel(objectId))
    setOpenSet(new Set())
    setClosedSet(new Set())
    setLateOnly(false)
    setQuery('')
  }, [objectId])
  useEffect(() => { if (lateOnly && summary.lateN === 0) setLateOnly(false) }, [lateOnly, summary.lateN])
  const view = useMemo(() => ({ level, open: openSet, closed: closedSet, lateOnly, query: deferredQuery }),
    [level, openSet, closedSet, lateOnly, deferredQuery])
  const searchN = useMemo(() => gsrSearchCount(tree, deferredQuery), [tree, deferredQuery])
  const searching = deferredQuery.trim() !== ''
  const rows = useMemo(() => visibleGsrRows(tree, view), [tree, view])
  const isOpen = useCallback((n) => isGroupOpen(n, view), [view])
  const treeRef = useRef(tree)
  treeRef.current = tree
  const viewRef = useRef(view)
  viewRef.current = view

  const setLevel = (l) => {
    setLevelState(l)
    setOpenSet(new Set())
    setClosedSet(new Set())
    saveLevel(objectId, l)
  }
  const onToggle = useCallback((id) => {
    const n = treeRef.current.byId.get(id)
    if (!n || !n.isGroup) return
    const wasOpen = isGroupOpen(n, viewRef.current)
    setOpenSet((s) => { const x = new Set(s); if (wasOpen) x.delete(id); else x.add(id); return x })
    setClosedSet((s) => { const x = new Set(s); if (wasOpen) x.add(id); else x.delete(id); return x })
  }, [])
  // Раскрыть путь к позиции (после добавления подпозиции).
  const reveal = useCallback((ids) => {
    setOpenSet((s) => { const x = new Set(s); ids.forEach((i) => x.add(i)); return x })
    setClosedSet((s) => { const x = new Set(s); ids.forEach((i) => x.delete(i)); return x })
  }, [])

  // ── Ширина: вкладка (узкая / телефон) и область прокрутки (дорожка «Весь срок») ──
  const gsrRef = useRef(null)
  const scrollRef = useRef(null)
  const belowRef = useRef(null)
  const [boxW, setBoxW] = useState(0)
  const [scrollW, setScrollW] = useState(0)
  const [fitH, setFitH] = useState(null)
  const measure = useCallback(() => {
    const g = gsrRef.current
    const s = scrollRef.current
    if (g) setBoxW((w) => (w === g.clientWidth ? w : g.clientWidth))
    if (s) {
      setScrollW((w) => (w === s.clientWidth ? w : s.clientWidth))
      const h = fitHeight(s, belowRef, g ? g.clientWidth <= PHONE_W : false)
      setFitH((v) => (v === h ? v : h))
    }
  }, [])
  // Каждый проход: после отрисовки строк появляется вертикальная прокрутка — ширина дорожки меньше (второй проход «Весь срок»).
  useLayoutEffect(() => { measure() })
  const hasChart = data.available && tree.list.length > 0
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(() => measure())
    if (gsrRef.current) ro.observe(gsrRef.current)
    if (scrollRef.current) ro.observe(scrollRef.current)
    // Окно ниже или выше при той же ширине вкладки ResizeObserver не замечает.
    window.addEventListener('resize', measure)
    return () => { ro.disconnect(); window.removeEventListener('resize', measure) }
  }, [measure, hasChart, data.available])

  const phone = boxW > 0 && boxW <= PHONE_W
  const compact = boxW > 0 && boxW <= COMPACT_W
  // «Откл.» — только когда в ГПР есть подрядчики: без них столбец из одних «—», место отдаём наименованию.
  const dev = summary.contractorsN > 0
  const layout = useMemo(() => ({
    lw: phone ? 216 : compact ? 300 : 552,
    cols: compact ? (dev ? '1fr 3.25rem' : '1fr') : (dev ? '1fr 6.25rem 6.25rem 4rem' : '1fr 6.25rem 6.25rem'),
    compact,
    dev,
  }), [phone, compact, dev])
  const scrollStyle = useMemo(() => (fitH ? { maxHeight: fitH } : undefined), [fitH])
  const [scaleMode, setScaleMode] = useState(null) // null — по ширине: телефон — «Месяцы», иначе «Весь срок»
  const mode = scaleMode || (phone ? 'months' : 'fit')
  const range = useMemo(() => gsrRange(tree) || { lo: today - 15, hi: today + 75 }, [tree, today])
  const trackWidth = Math.max(120, scrollW - layout.lw - 2)
  const sc = useMemo(() => gsrScale(range, { mode, trackWidth }), [range, mode, trackWidth])
  const legend = useMemo(() => gsrLegend(tree, sc, today), [tree, sc, today])

  // «Месяцы» — прокрутить к «сегодня» (один раз на переключение).
  const scrolledFor = useRef(null)
  useEffect(() => {
    if (!hasChart || mode !== 'months' || !scrollRef.current) return
    const key = `${objectId}:${mode}`
    if (scrolledFor.current === key) return
    scrolledFor.current = key
    if (today >= sc.start && today <= sc.end) scrollRef.current.scrollLeft = Math.max(0, sc.x(today) - 3 * MONTH_PX)
  }, [hasChart, mode, objectId, sc, today])
  const pickScale = (m) => {
    if (m !== mode) scrolledFor.current = null
    setScaleMode(m)
  }

  // ── Окна, выбор, уведомления ──
  const [dialog, setDialog] = useState(null)
  const closeDialog = useCallback(() => setDialog(null), [])
  const onOpen = useCallback((id) => setDialog({ kind: 'item', id }), [])
  const [selectMode, setSelectMode] = useState(false)
  const [checked, setChecked] = useState(() => new Set())
  const onCheck = useCallback((id) => setChecked((s) => { const x = new Set(s); if (x.has(id)) x.delete(id); else x.add(id); return x }), [])
  const exitSelect = () => { setSelectMode(false); setChecked(new Set()) }
  // Выбранные строки, которых больше нет (удалены, другой загрузкой), из выбора уходят.
  useEffect(() => {
    setChecked((s) => {
      let changed = false
      const x = new Set()
      s.forEach((id) => { if (tree.byId.has(id)) x.add(id); else changed = true })
      return changed ? x : s
    })
  }, [tree])

  const [toast, setToast] = useState('')
  const toastTimer = useRef(null)
  const notify = useCallback((text) => {
    setToast(text)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(''), 2600)
  }, [])
  useEffect(() => () => clearTimeout(toastTimer.current), [])
  const [notice, setNotice] = useState('')
  const tipRef = useRef(null)

  const checkedGroups = useMemo(() => [...checked].filter((id) => tree.byId.get(id)?.isGroup), [checked, tree])
  const startGroup = () => {
    const plan = groupPlan(tree, [...checked])
    if (plan.error) { setNotice(plan.error); return }
    setNotice('')
    setDialog({ kind: 'group', plan })
  }

  // ── Состояния без диаграммы ──
  if (data.loading && !data.loaded) {
    return <div className="gsr-tab ui-work" data-gsr-state="loading"><p className="gsr-state">Загрузка ГПР…</p></div>
  }
  if (data.loaded && !data.available) {
    return (
      <div className="gsr-tab ui-work" data-gsr-state={data.reason === 'denied' ? 'denied' : 'missing'}>
        {data.reason === 'denied'
          ? <div className="gsr-state"><p className="gsr-state-title">Нет доступа к ГПР</p><p>Нужен просмотр раздела «Объекты» для этого объекта.</p></div>
          : <div className="gsr-state"><p>ГПР появится после обновления базы.</p></div>}
      </div>
    )
  }
  if (!data.loaded) {
    return (
      <div className="gsr-tab ui-work" data-gsr-state="error">
        <div className="gsr-state is-error">
          <p>ГПР не загрузился: {data.error}</p>
          <button type="button" className="gsr-btn" onClick={() => { setData(EMPTY); load() }}>Повторить</button>
        </div>
      </div>
    )
  }

  const empty = tree.list.length === 0
  const levelOn = (l) => (l === null ? (level === null || level > levelsN) : level === l)
  const dialogItem = dialog?.kind === 'item' ? dialog.id : null

  const bar = (
    <div className="gsr-bar">
      <div className="gsr-term">
        <span className="gsr-term-lbl">Срок по графику заказчика</span>
        <span className="gsr-term-val gsr-num">{summary.start !== null ? `${fmtDay(summary.start)} — ${fmtDay(summary.end)}` : 'не задан'}</span>
      </div>
      <label className="gsr-search">
        <IconSearch size={16} />
        <input
          type="search" value={query} onChange={(e) => setQuery(e.target.value)}
          placeholder="Поиск" title="Поиск по № п/п, шифру, виду работ и названию" aria-label="Поиск по ГПР: № п/п, шифр, вид работ, название"
        />
        {searching && <span className="gsr-search-n gsr-num" aria-live="polite">{searchN ? `${searchN}` : 'нет'}</span>}
      </label>
      {summary.lateN > 0 ? (
        <button
          type="button" className={`gsr-chip is-late${lateOnly ? ' is-on' : ''}`} aria-pressed={lateOnly}
          title={lateOnly ? 'Показать все позиции' : 'Показать только позиции, где подрядчик позже срока'}
          onClick={() => setLateOnly((v) => !v)}
        >
          <IconArrowUpRight size={16} />Позже срока: <span className="gsr-num">{summary.lateN}</span>
        </button>
      ) : summary.contractorsN > 0 ? (
        <span className="gsr-chip is-muted">Все подрядчики в сроке</span>
      ) : null}
      {levelsN > 0 && (
        <span className="gsr-seg" role="group" aria-label="Уровни заголовков">
          {Array.from({ length: levelsN }, (_, i) => i + 1).map((l) => (
            <button
              key={l} type="button" className={levelOn(l) ? 'is-on' : ''} aria-pressed={levelOn(l)} disabled={lateOnly || searching}
              title={l === 1 ? 'Только разделы' : `Заголовки до ${l}-го уровня`} onClick={() => setLevel(l)}
            >{l}</button>
          ))}
          <button type="button" className={levelOn(null) ? 'is-on' : ''} aria-pressed={levelOn(null)} disabled={lateOnly || searching} title="Развернуть всё" onClick={() => setLevel(null)}>Все</button>
        </span>
      )}
      <span className="gsr-seg" role="group" aria-label="Масштаб">
        <button type="button" className={mode === 'fit' ? 'is-on' : ''} aria-pressed={mode === 'fit'} title="Весь срок на экране" aria-label="Весь срок" onClick={() => pickScale('fit')}>
          <IconFitWidth size={16} /><span className="gsr-tx">Весь срок</span>
        </button>
        <button type="button" className={mode === 'months' ? 'is-on' : ''} aria-pressed={mode === 'months'} title="По месяцам" aria-label="Месяцы" onClick={() => pickScale('months')}>
          <IconCalendar size={16} /><span className="gsr-tx">Месяцы</span>
        </button>
      </span>
      <button type="button" className="gsr-ibtn" title="История ГПР" aria-label="История ГПР" onClick={() => setDialog({ kind: 'log' })}>
        <IconHistory size={16} />
      </button>
      <button
        type="button" className="gsr-ibtn" title="Выгрузить ГПР в Excel" aria-label="Выгрузить в Excel"
        onClick={() => exportGsrExcel(tree, objectName).catch((e) => setNotice(`Не удалось выгрузить: ${e?.message || e}`))}
      >
        <IconFileDown size={16} />
      </button>
      {admin && (
        <>
          <button
            type="button" className="gsr-btn" aria-pressed={selectMode} aria-label="Выбрать" title="Выбрать позиции, чтобы сгруппировать или разгруппировать"
            onClick={() => (selectMode ? exitSelect() : setSelectMode(true))}
          >
            <IconSelect size={16} /><span className="gsr-tx">Выбрать</span>
          </button>
          <button type="button" className="gsr-btn is-primary" title="Новая позиция верхнего уровня" aria-label="Позиция" onClick={() => setDialog({ kind: 'new', parentId: null })}>
            <IconPlus size={16} /><span className="gsr-tx">Позиция</span>
          </button>
        </>
      )}
    </div>
  )

  return (
    <div className="gsr-tab ui-work" data-gsr-state={empty ? 'empty' : 'ready'}>
      <section className="gsr" ref={gsrRef} aria-label="ГПР объекта">
        {empty ? (
          <div className="gsr-state">
            <p className="gsr-state-title">ГПР не заполнен</p>
            {admin ? (
              <>
                <p>Загрузите график из Excel или добавьте позиции вручную.</p>
                <div className="gsr-state-acts">
                  <button type="button" className="gsr-btn is-primary keep-tx" onClick={() => setDialog({ kind: 'import' })}>
                    <IconUpload size={16} /><span className="gsr-tx">Загрузить из Excel</span>
                  </button>
                  <button type="button" className="gsr-btn keep-tx" onClick={() => setDialog({ kind: 'new', parentId: null })}>
                    <IconPlus size={16} /><span className="gsr-tx">Позиция</span>
                  </button>
                  <button type="button" className="gsr-ibtn" title="История ГПР" aria-label="История ГПР" onClick={() => setDialog({ kind: 'log' })}>
                    <IconHistory size={16} />
                  </button>
                </div>
              </>
            ) : <p>График производства работ по этому объекту ещё не загружен.</p>}
          </div>
        ) : (
          <>
            {bar}
            {selectMode && (
              <div className="gsr-sel-bar">
                <span className="gsr-sel-n gsr-num">
                  {checked.size ? `Выбрано: ${checked.size}` : 'Отметьте позиции галочками'}
                </span>
                <button type="button" className="gsr-btn" disabled={!checked.size} onClick={startGroup}>Сгруппировать</button>
                <button type="button" className="gsr-btn" disabled={!checkedGroups.length} onClick={() => setDialog({ kind: 'ungroup', ids: checkedGroups })}>
                  Разгруппировать{checkedGroups.length > 1 ? ` (${checkedGroups.length})` : ''}
                </button>
                <button type="button" className="gsr-btn" onClick={exitSelect}>Готово</button>
              </div>
            )}
            <Legend has={legend} />
            {(notice || (data.error && data.loaded)) && (
              <div className="gsr-notice is-error" role="alert">
                <span>{notice || `ГПР не обновился: ${data.error}`}</span>
                <button type="button" className="gsr-ibtn gsr-notice-x" aria-label="Скрыть" onClick={() => { setNotice(''); setData((d) => ({ ...d, error: '' })) }}>
                  <IconClose size={14} />
                </button>
              </div>
            )}
            {searching && rows.length === 0 && <p className="gsr-state">Ничего не найдено по «{deferredQuery.trim()}».</p>}
            <ObjectGsrChart
              tree={tree} hues={hues} rows={rows} sc={sc} layout={layout} view={view} isOpen={isOpen} today={today}
              selectedId={dialogItem} selectMode={selectMode} checked={checked}
              scrollRef={scrollRef} scrollStyle={scrollStyle} tipRef={tipRef} onToggle={onToggle} onOpen={onOpen} onCheck={onCheck}
            />
          </>
        )}
      </section>
      <GsrTip ref={tipRef} />

      {dialog?.kind === 'item' && (
        <ObjectGsrItemDialog
          key={dialog.id} objectId={objectId} tree={tree} nodeId={dialog.id} hue={hues.get(dialog.id) ?? 0} admin={admin} positions={data.positions !== false}
          onClose={closeDialog} reload={load} notify={notify}
          onAddChild={(parentId) => setDialog({ kind: 'new', parentId })}
        />
      )}
      {dialog?.kind === 'log' && (
        <GsrLogDialog objectId={objectId} tree={tree} onClose={closeDialog} onOpenItem={(id) => setDialog({ kind: 'item', id })} />
      )}
      {dialog?.kind === 'new' && (
        <GsrNewItemDialog
          objectId={objectId} tree={tree} parentId={dialog.parentId} onClose={closeDialog}
          onCreated={async (row) => {
            const parent = row?.parent_id ? tree.byId.get(row.parent_id) : null
            await load()
            if (parent) reveal([parent.id, ...nodePath(parent).map((p) => p.id)])
            setDialog(null)
            notify(parent ? 'Подпозиция добавлена' : 'Позиция добавлена')
          }}
        />
      )}
      {dialog?.kind === 'group' && (
        <GsrNameDialog
          title="Новая группа" count={dialog.plan.ids.length} onClose={closeDialog}
          onSubmit={async (name) => {
            // Не атомарно: группа создаётся, потом позиции переносятся по одной — при ошибке ГПР перечитывается.
            let group
            try {
              group = await groupGsrItems(objectId, dialog.plan, name)
            } catch (e) {
              await load()
              throw e
            }
            await load()
            const parent = dialog.plan.parentId ? tree.byId.get(dialog.plan.parentId) : null
            reveal([group.id, ...(parent ? [parent.id, ...nodePath(parent).map((p) => p.id)] : [])])
            exitSelect()
            setDialog(null)
            notify('Группа создана')
          }}
        />
      )}
      {dialog?.kind === 'ungroup' && (
        <GsrConfirmDialog
          title="Разгруппировать"
          text={dialog.ids.length === 1
            ? `«${tree.byId.get(dialog.ids[0])?.name || ''}»: подпозиции встанут на место группы, сама группа удалится.`
            : `${dialog.ids.length} ${plural(dialog.ids.length, 'группа', 'группы', 'групп')}: подпозиции встанут на их место, сами группы удалятся.`}
          confirmLabel="Разгруппировать" danger={false}
          onClose={closeDialog}
          onConfirm={async () => {
            let fresh = tree
            try {
              for (const id of dialog.ids) {
                if (!fresh.byId.get(id)?.isGroup) continue
                await applyGsrPlacement(ungroupPlan(fresh, id))
                await deleteGsrItem(id)
                const res = await loadGsr(objectId)
                fresh = buildGsrTree(res.items, res.contractors)
              }
            } catch (e) {
              await load()
              throw e
            }
            await load()
            exitSelect()
            setDialog(null)
            notify(dialog.ids.length === 1 ? 'Группа разгруппирована' : 'Группы разгруппированы')
          }}
        />
      )}
      {dialog?.kind === 'import' && (
        <Suspense fallback={<DialogFallback onClose={closeDialog} />}>
          <ObjectGsrImportDialog
            objectId={objectId} onClose={closeDialog}
            onDone={async (n) => {
              await load()
              setDialog(null)
              notify(`Загружено ${n} ${plural(n, 'позиция', 'позиции', 'позиций')}`)
            }}
          />
        </Suspense>
      )}
      {toast && <div className="gsr-toast" role="status">{toast}</div>}
    </div>
  )
}
