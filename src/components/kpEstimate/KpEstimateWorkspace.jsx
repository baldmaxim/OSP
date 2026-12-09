// Смета КП / ПЗ объекта — совместная работа экономистов с одним загруженным документом (вкладка «Смета» карточки
// объекта, миграция 20270215). 13.11.2026 упрощено по просьбе пользователя: одна таблица (КП до перекидок и план затрат
// вместе, без переключателя и переходов КП ↔ ПЗ), объём — только «Количество (ГП)», без ответственного; строка
// открывается окном — там тендер (может не быть) и подрядчик-победитель с объёмом; «Показать» вместо фильтров и
// плиток; «во весь экран» — значок справа сверху. Всё сохраняется само; правки коллег приходят по истории (раз в 10 с,
// пока вкладка открыта). Правила — utils/kpEstimate.js, запросы — services/kpEstimate.js.
// Цены (27.11.2026, миграция 20270308): администратор меняет цену позиции или сумму группы (состав — пропорционально) в
// режиме «Цены» или документом («Цены по документу…»); деньги таблицы, окна и выгрузки — по действующей цене
// (utils/kpEstimatePrices.js). Кнопок нет у не-администратора; запись проверяет база (kp_estimate_price_apply).
// 27.11.2026: состав позиции (ресурсы прямых затрат, миграция 20270309) — окном строки по запросу; итоги — целыми рублями;
// заливка — «полностью забрано» / «частично забрано»; после сброса поиска или «Показать» таблица остаётся на той строке,
// с которой работали (или на верхней видимой); загрузка: строки всеми страницами сразу, без ключей строк и паспорта всех
// версий (ключи — только окнам загрузки и цен, паспорт — показанной версии).
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { saveAs } from 'file-saver'
import { useRole } from '../../contexts/RoleContext'
import { downloadS3File } from '../FileDownload'
import {
  FILL_COLORS, SHOW_OPTIONS, ancestorsOf, buildTree, collapseToLevel, computeStates, descendantsOf, fmtMoney, fmtMoneyWhole, isPosition,
  markPayload, planTenderAllocation, rowHaystack, rowMatchesShow, searchTokens, showActive, visibleRowIds,
} from '../../utils/kpEstimate'
import { mergeNote } from '../../utils/dcRequestNotes'
import {
  allocAmountReady, deleteAllocation, deleteEstimate, fetchMark, insertAllocations, loadAllDetails, loadAllocations, loadEstimateInfo, loadEstimateMeta, loadLatestLogId, loadLog,
  loadLogSince, loadMarks, loadPickers, loadPrices, loadRowDetails, loadRowKeys, loadRows, loadSourceFiles, reloadForRows, saveMark,
  updateAllocation, applyPrices, resetPrices,
} from '../../services/kpEstimate'
import { effectivePrices } from '../../utils/kpEstimatePrices'
import { COLUMNS, FILLABLE } from './columns'
import KpEstimateTable from './KpEstimateTable'
import KpEstimateRowDialog from './KpEstimateRowDialog'
import { HistoryDialog, PassportDialog, TenderBulkDialog } from './KpEstimateDialogs'
import useEstimateColumnWidths from './useEstimateColumnWidths'
import { ColumnWidthsReset } from '../ColumnResizeHandle'
import './KpEstimate.css'

// Окно документа цен — только администратору и только по нажатию: разбор файлов и сопоставление грузятся с ним.
const KpEstimatePriceDocDialog = lazy(() => import('./KpEstimatePriceDocDialog'))
// Окно загрузки — тоже по нажатию: разбор книг (kpEstimateImport) не нужен, чтобы открыть смету.
const KpEstimateImportDialog = lazy(() => import('./KpEstimateImportDialog'))
const DialogFallback = () => <div className="kpe-modal-overlay" role="presentation"><div className="kpe-modal"><div className="kpe-modal-body"><p className="kpe-muted">Открываем окно…</p></div></div></div>

const POLL_MS = 10_000
// Свои ширины столбцов таблицы (09.12.2026, как в /dc-requests) — в браузере, под этим ключом.
const WIDTHS_KEY = 'kpEstimate:colWidths:v1'
const byRowId = (list) => new Map((list || []).map((p) => [p.row_id, p]))

const groupAllocs = (list) => {
  const m = new Map()
  for (const a of list || []) {
    if (!m.has(a.row_id)) m.set(a.row_id, [])
    m.get(a.row_id).push(a)
  }
  return m
}
const errText = (e) => {
  const msg = String(e?.message || e || '')
  if (/kp_estimate_not_active/.test(msg)) return 'Смета заменена новой версией — правка закрыта. Обновите страницу.'
  if (/kp_estimate_allocations_pair|duplicate key/.test(msg)) return 'Этот тендер с этим подрядчиком у позиции уже есть — поправьте объём или сумму в его строке.'
  if (/kp_estimate_price_admin/.test(msg)) return 'Цены сметы меняет только администратор.'
  if (e?.code === '42501' || /row-level security|permission/i.test(msg)) return 'Нет права менять смету (раздел «Объекты: смета КП/ПЗ»).'
  return msg || 'Не удалось сохранить'
}

// История — значок «часы со стрелкой назад», как у заявок на ДС; загрузка версии — стрелка вверх в лоток.
const HistoryIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 3v5h5" /><path d="M3.05 13A9 9 0 1 0 6 5.3L3 8" /><path d="M12 7v5l3 2" />
  </svg>
)
const UploadIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 15V3" /><path d="m7 8 5-5 5 5" /><path d="M5 15v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4" />
  </svg>
)
// Название версии без расширения файла (у старых версий оно могло остаться в названии).
const cleanTitle = (t) => String(t || '').replace(/\.(xlsx|xlsm|xls)$/i, '')

const ExpandIcon = ({ on }) => (
  <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    {on
      ? <path d="M6 2v4H2M10 2v4h4M6 14v-4H2M10 14v-4h4" />
      : <path d="M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4" />}
  </svg>
)

// Разбивка «Стоимости КП» сметы: материалы и работы позиций КП (то, что без разбивки в файле, — отдельной строкой).
function KpSplit({ total }) {
  const all = total.total || 0
  const pct = (v) => (all ? `${(Math.round((v / all) * 1000) / 10).toLocaleString('ru-RU')} %` : '')
  const rest = Math.round((all - (total.materials || 0) - (total.works || 0)) * 100) / 100
  return (
    <div className="kpe-menu kpe-kp-split" role="dialog" aria-label="Стоимость КП: материалы и работы">
      <dl className="kpe-split">
        <div><dt><span className="kpe-rd-tag kpe-rd-tag--mat">мат.</span> Материалы</dt><dd><b>{fmtMoneyWhole(total.materials)}</b><span className="kpe-muted">{pct(total.materials)}</span></dd></div>
        <div><dt><span className="kpe-rd-tag kpe-rd-tag--work">раб.</span> Работы</dt><dd><b>{fmtMoneyWhole(total.works)}</b><span className="kpe-muted">{pct(total.works)}</span></dd></div>
        {Math.abs(rest) >= 1 && <div><dt>Без разбивки</dt><dd><b>{fmtMoneyWhole(rest)}</b><span className="kpe-muted">{pct(rest)}</span></dd></div>}
        <div className="kpe-split-total"><dt>Стоимость КП</dt><dd><b title={`${fmtMoney(all)} ₽`}>{fmtMoneyWhole(all)}</b></dd></div>
      </dl>
    </div>
  )
}

export default function KpEstimateWorkspace({ objectId, objectName = '' }) {
  const { canEdit, isAdmin, isSuperAdmin, user } = useRole()
  const editRight = canEdit('kp_estimate')
  const myId = user?.id || null

  const [info, setInfo] = useState({ loading: true, estimate: null, versions: [], missing: false, error: '' })
  const [viewEstimateId, setViewEstimateId] = useState(null)
  const [rows, setRows] = useState(null)
  const [marks, setMarks] = useState(() => new Map())
  const [allocsByRow, setAllocsByRow] = useState(() => new Map())
  const [loadError, setLoadError] = useState('')
  const [collapsed, setCollapsed] = useState(() => new Set())
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [show, setShow] = useState('all')
  const [selection, setSelection] = useState(() => new Set())
  const anchorRef = useRef(null)
  const [cellSel, setCellSel] = useState(null)
  const [brush, setBrush] = useState(false)
  const [activeId, setActiveId] = useState(null)
  const [highlight, setHighlight] = useState(() => new Set())
  const [scrollTo, setScrollTo] = useState(null)
  const [remoteIds, setRemoteIds] = useState(() => new Set())
  const [notice, setNotice] = useState(null)
  const [dialog, setDialog] = useState(null)
  // Вкладка «Смета» открывается во весь экран (08.12.2026); «Свернуть» — значок справа сверху или Esc.
  const [fullscreen, setFullscreen] = useState(true)
  // Меню значка «Загрузить новую версию»: действующая версия (номер, дата, кто загрузил) и загрузка.
  const [versionMenu, setVersionMenu] = useState(false)
  const versionMenuRef = useRef(null)
  // Разбивка «Стоимости КП» на материалы и работы — по нажатию на плашку итога (09.12.2026).
  const [kpSplit, setKpSplit] = useState(false)
  const kpSplitRef = useRef(null)
  const colWidths = useEstimateColumnWidths(WIDTHS_KEY, COLUMNS)
  const [pickers, setPickers] = useState(null)
  const [saveState, setSaveState] = useState({ pending: 0, errors: 0, message: '' })
  const [logVersion, setLogVersion] = useState(0)
  const [newVersion, setNewVersion] = useState(null)
  const [sourceFiles, setSourceFiles] = useState([])
  const [transferNote, setTransferNote] = useState(null)
  const [exporting, setExporting] = useState(false)
  const [prices, setPrices] = useState(() => new Map())
  const [priceDocs, setPriceDocs] = useState([])
  const [pricesMissing, setPricesMissing] = useState(false)
  const [meta, setMeta] = useState(null)
  const [detailsById, setDetailsById] = useState(() => new Map())
  const [opening, setOpening] = useState('')
  const viewRef = useRef(null)
  const lastTouched = useRef(null)
  const pendingAnchor = useRef(null)
  // Состав всех строк для выгрузки (ресурсы ПЗ под позициями): читается при первой выгрузке версии, потом из памяти.
  const exportDetails = useRef({ id: null, map: null })

  const shown = useMemo(() => {
    if (viewEstimateId) return info.versions.find((v) => v.id === viewEstimateId) || null
    return info.estimate
  }, [info, viewEstimateId])
  const estimateId = shown?.id || null
  // Показанная версия с паспортом (meta читается отдельно — у списка версий его нет).
  const shownFull = useMemo(() => (shown ? { ...shown, meta: meta || shown.meta || {} } : null), [shown, meta])
  const writable = editRight && shown?.status === 'active'
  // Цены меняет только администратор (база проверяет сама: kp_estimate_price_apply), у действующей версии.
  const adminUser = !!(isAdmin || isSuperAdmin)
  const canPrice = adminUser && shown?.status === 'active' && !pricesMissing

  // ── Загрузка ────────────────────────────────────────────────────────────
  const loadInfo = useCallback(async () => {
    try {
      const res = await loadEstimateInfo(objectId)
      setInfo({ loading: false, ...res, error: '' })
      return res
    } catch (e) {
      setInfo({ loading: false, estimate: null, versions: [], missing: false, error: e.message || String(e) })
      return null
    }
  }, [objectId])
  useEffect(() => { loadInfo() }, [loadInfo])

  const serverMarks = useRef(new Map())
  const pending = useRef(new Map())
  const inflight = useRef(new Set())
  const timers = useRef(new Map())
  const failed = useRef(new Set())
  const lastLogId = useRef(0)

  useEffect(() => {
    let alive = true
    setRows(null)
    setLoadError('')
    setSelection(new Set())
    setCellSel(null)
    setActiveId(null)
    setMeta(null)
    setDetailsById(new Map())
    if (!estimateId) return undefined
    ;(async () => {
      try {
        // Паспорт версии — параллельно со строками; не прочитался — смета работает, паспорт пустой.
        loadEstimateMeta(estimateId).then((m) => { if (alive) setMeta(m) }).catch(() => {})
        const [r, m, a, logId, files, pr] = await Promise.all([
          loadRows(estimateId, shown.row_count), loadMarks(estimateId), loadAllocations(estimateId), loadLatestLogId(estimateId).catch(() => 0),
          loadSourceFiles([...new Set([shown.kp_s3_document_id, shown.pz_s3_document_id])]).catch(() => []),
          // Цены администратора: нет таблиц (база раньше 20270308) или не прочитались — смета по ценам файла.
          loadPrices(estimateId).catch(() => ({ prices: [], docs: [], missing: false, failed: true })),
        ])
        if (!alive) return
        setPrices(byRowId(pr.prices))
        setPriceDocs(pr.docs)
        setPricesMissing(!!pr.missing)
        if (pr.failed) setNotice({ kind: 'error', text: 'Изменённые цены не загрузились — суммы показаны по ценам файла. Обновите страницу.' })
        lastLogId.current = logId
        serverMarks.current = new Map(m.map((x) => [x.row_id, x]))
        pending.current = new Map()
        setMarks(new Map(m.map((x) => [x.row_id, x])))
        setAllocsByRow(groupAllocs(a))
        setSourceFiles(files)
        setRows(r)
      } catch (e) {
        if (alive) setLoadError(e.message || String(e))
      }
    })()
    return () => { alive = false }
  }, [estimateId]) // eslint-disable-line react-hooks/exhaustive-deps

  const tree = useMemo(() => (rows ? buildTree(rows) : null), [rows])
  useEffect(() => { if (tree) setCollapsed(collapseToLevel(tree, 2)) }, [tree])
  const effective = useMemo(() => (tree ? effectivePrices(tree, prices) : new Map()), [tree, prices])
  const computed = useMemo(() => (tree ? computeStates(tree, marks, allocsByRow, effective) : null), [tree, marks, allocsByRow, effective])
  const priceDocById = useMemo(() => new Map(priceDocs.map((d) => [d.id, d])), [priceDocs])
  // Столбцы: «Актуальная стоимость» — только когда цены менялись.
  // Режим «Цены» убран 08.12.2026 (владелец: «не нужен»): цену позиции или сумму группы администратор меняет в окне строки.
  const columns = useMemo(() => (prices.size ? COLUMNS : COLUMNS.filter((c) => !c.priceOnly)), [prices.size])
  // «Паспорт и коэффициенты» (09.12.2026, владелец: «перенеси в Прямые затраты») — во вкладке «Прямые затраты» окна позиции;
  // у сметы без плана затрат такой вкладки нет — тогда, как прежде, в шапке. Одно место у каждой сметы.
  const hasPz = useMemo(() => !!tree?.rows.some((r) => r.pz), [tree])

  // ── Поиск и «Показать» ──────────────────────────────────────────────────
  useEffect(() => {
    const t = setTimeout(() => setSearch(query), 200)
    return () => clearTimeout(t)
  }, [query])
  const match = useMemo(() => {
    if (!tree || !computed) return null
    const tokens = searchTokens(search)
    const on = showActive(show)
    if (!tokens.length && !on) return null
    const out = new Set()
    for (const r of tree.rows) {
      const mark = marks.get(r.id)
      if (on && !rowMatchesShow(r, mark, computed.states.get(r.id), show)) continue
      if (tokens.length) {
        const hay = rowHaystack(r, mark, allocsByRow.get(r.id))
        if (!tokens.every((t) => hay.includes(t))) continue
      }
      out.add(r.id)
    }
    return out
  }, [tree, computed, marks, allocsByRow, search, show])
  const ids = useMemo(() => (tree ? visibleRowIds(tree, { match, collapsed }) : []), [tree, match, collapsed])
  useEffect(() => { setCellSel(null) }, [ids])

  // ── Сохранение отметок ──────────────────────────────────────────────────
  const syncSaveState = useCallback((message) => {
    setSaveState((s) => ({
      pending: pending.current.size + inflight.current.size,
      errors: failed.current.size,
      message: message !== undefined ? message : (failed.current.size ? s.message : ''),
    }))
  }, [])

  const flushRef = useRef(null)
  const schedule = useCallback((rowId, delay) => {
    const t = timers.current.get(rowId)
    if (t) clearTimeout(t)
    timers.current.set(rowId, setTimeout(() => { timers.current.delete(rowId); flushRef.current(rowId) }, delay))
  }, [])

  const flush = useCallback(async (rowId) => {
    if (inflight.current.has(rowId)) return
    const patch = pending.current.get(rowId)
    if (!patch) return
    pending.current.delete(rowId)
    inflight.current.add(rowId)
    syncSaveState()
    let server = serverMarks.current.get(rowId) || null
    const toSend = { ...patch }
    try {
      let res
      for (let attempt = 0; ; attempt++) {
        res = await saveMark({ estimateId, objectId, rowId, mark: server, patch: toSend })
        if (!res.conflict) break
        if (attempt >= 2) throw new Error('Позицию одновременно меняют несколько человек — повторите правку')
        // Коллега успел раньше: его текст примечания и причины не теряется — своё дописывается к нему.
        const fresh = await fetchMark(rowId)
        if ('note' in toSend) toSend.note = mergeNote(server?.note ?? null, toSend.note, fresh?.note ?? null)
        if ('actual_reason' in toSend) toSend.actual_reason = mergeNote(server?.actual_reason ?? null, toSend.actual_reason, fresh?.actual_reason ?? null)
        server = fresh
        setNotice({ kind: 'info', text: `${fresh?.updated_by_name || 'Коллега'} одновременно правил эту позицию: его изменения сохранены, ваши — поверх (всё видно в истории).` })
      }
      serverMarks.current.set(rowId, res.mark)
      failed.current.delete(rowId)
      setMarks((prev) => {
        const next = new Map(prev)
        next.set(rowId, { ...res.mark, ...(pending.current.get(rowId) || {}) })
        return next
      })
      setLogVersion((v) => v + 1)
      syncSaveState('')
    } catch (e) {
      pending.current.set(rowId, { ...patch, ...(pending.current.get(rowId) || {}) })
      failed.current.add(rowId)
      syncSaveState(errText(e))
    } finally {
      inflight.current.delete(rowId)
      if (pending.current.has(rowId) && !failed.current.has(rowId)) schedule(rowId, 0)
      syncSaveState()
    }
  }, [estimateId, objectId, schedule, syncSaveState])
  flushRef.current = flush

  const editMark = useCallback((rowId, patch, delay = 0) => {
    if (!writable) return
    const clean = markPayload(patch)
    if (!Object.keys(clean).length) return
    setMarks((prev) => {
      const next = new Map(prev)
      next.set(rowId, { row_id: rowId, cell_fills: {}, ...(prev.get(rowId) || {}), ...clean })
      return next
    })
    pending.current.set(rowId, { ...(pending.current.get(rowId) || {}), ...clean })
    failed.current.delete(rowId)
    syncSaveState()
    schedule(rowId, delay)
  }, [writable, schedule, syncSaveState])

  const retryFailed = () => {
    for (const id of [...failed.current]) { failed.current.delete(id); schedule(id, 0) }
    syncSaveState('')
  }

  // Закрыли вкладку с несохранённым — браузер спросит.
  useEffect(() => {
    const onBefore = (e) => { if (pending.current.size || inflight.current.size) { e.preventDefault(); e.returnValue = '' } }
    window.addEventListener('beforeunload', onBefore)
    return () => window.removeEventListener('beforeunload', onBefore)
  }, [])

  // ── Распределения ───────────────────────────────────────────────────────
  const putAllocs = useCallback((list, removeIds = []) => {
    setAllocsByRow((prev) => {
      const next = new Map(prev)
      const touched = new Set([...list.map((a) => a.row_id)])
      for (const id of removeIds) for (const [rowId, arr] of next) if (arr.some((a) => a.id === id)) touched.add(rowId)
      for (const rowId of touched) {
        let arr = (next.get(rowId) || []).filter((a) => !removeIds.includes(a.id))
        for (const a of list.filter((x) => x.row_id === rowId)) {
          const i = arr.findIndex((x) => x.id === a.id)
          if (i >= 0) arr[i] = a; else arr = [...arr, a]
        }
        if (arr.length) next.set(rowId, arr); else next.delete(rowId)
      }
      return next
    })
    setLogVersion((v) => v + 1)
  }, [])

  const onAllocInsert = useCallback(async (rowId, payload) => {
    try {
      const created = await insertAllocations(estimateId, objectId, [{ row_id: rowId, ...payload }])
      putAllocs(created)
      return true
    } catch (e) {
      setNotice({ kind: 'error', text: errText(e) })
      return false
    }
  }, [estimateId, objectId, putAllocs])
  const onAllocUpdate = useCallback(async (alloc, patch) => {
    try {
      const res = await updateAllocation(alloc, patch)
      if (res.conflict) {
        const fresh = await reloadForRows([alloc.row_id])
        setAllocsByRow((prev) => { const next = new Map(prev); next.set(alloc.row_id, fresh.allocs.filter((a) => a.row_id === alloc.row_id)); return next })
        setNotice({ kind: 'info', text: 'Это распределение только что изменил коллега — показано его значение, повторите правку.' })
        return
      }
      putAllocs([res.allocation])
    } catch (e) {
      setNotice({ kind: 'error', text: errText(e) })
    }
  }, [putAllocs])
  const onAllocDelete = useCallback(async (alloc) => {
    if (!window.confirm(`Удалить распределение «${[alloc.tender_label, alloc.counterparty_name].filter(Boolean).join(' · ')}»?`)) return
    try {
      await deleteAllocation(alloc.id)
      putAllocs([], [alloc.id])
    } catch (e) {
      setNotice({ kind: 'error', text: errText(e) })
    }
  }, [putAllocs])

  const ensurePickers = useCallback(() => {
    if (pickers || !writable) return
    setPickers({ loading: true, tenders: [], counterparties: [], winners: [] })
    loadPickers(objectId).then(setPickers).catch(() => setPickers({ tenders: [], counterparties: [], winners: [] }))
  }, [pickers, writable, objectId])

  // Состав строки (ресурсы прямых затрат) — по запросу окна строки, один раз за показ версии.
  const detailsRef = useRef(detailsById)
  detailsRef.current = detailsById
  const ensureDetails = useCallback((rowId) => {
    if (!rowId || detailsRef.current.has(rowId)) return
    const put = (v) => setDetailsById((prev) => { const next = new Map(prev); next.set(rowId, v); return next })
    put({ loading: true })
    loadRowDetails(rowId)
      .then((res) => put({ details: res.details, missing: res.missing }))
      .catch((e) => put({ error: e.message || String(e) }))
  }, [])

  // Ключи строк (row_key) в таблицу не грузятся; окнам новой версии (сколько отметок перейдёт) и цен по документу
  // (сопоставление по ключу) они нужны — дочитываются перед открытием окна и дописываются в строки.
  const ensureRowKeys = useCallback(async () => {
    if (!rows?.length || rows.every((r) => r.row_key)) return
    const keys = await loadRowKeys(estimateId, rows.length)
    for (const r of rows) r.row_key = keys.get(r.id) || r.row_key
  }, [rows, estimateId])
  const openWithKeys = async (name) => {
    setOpening(name)
    try {
      await ensureRowKeys()
      setDialog(name)
    } catch (e) {
      setNotice({ kind: 'error', text: `Не удалось подготовить окно: ${e.message || e}` })
    } finally {
      setOpening('')
    }
  }

  // ── Правки коллег: по истории ───────────────────────────────────────────
  useEffect(() => {
    if (!estimateId || !rows || shown?.status !== 'active') return undefined
    let stop = false
    const tick = async () => {
      if (stop || document.visibilityState !== 'visible') return
      try {
        const entries = await loadLogSince(estimateId, lastLogId.current)
        if (!entries.length) return
        lastLogId.current = entries[entries.length - 1].id
        const foreign = entries.filter((e) => e.changed_by !== myId)
        const activation = foreign.find((e) => e.entity === 'estimate' && e.action === 'activate')
        if (activation) { setNewVersion(activation); return }
        // Цены поменял администратор (другой или в другой вкладке) — перечитать цены целиком (их немного).
        const priceEntries = foreign.filter((e) => e.entity === 'price')
        if (priceEntries.length) {
          const pr = await loadPrices(estimateId)
          if (stop) return
          setPrices(byRowId(pr.prices))
          setPriceDocs(pr.docs)
          const who = [...new Set(priceEntries.map((e) => e.changed_by_name).filter(Boolean))].join(', ')
          setNotice({ kind: 'remote', text: `Цены изменены${who ? ` (${who})` : ''}: строк — ${new Set(priceEntries.map((e) => e.row_id).filter(Boolean)).size}.` })
        }
        const rowIds = [...new Set(foreign.filter((e) => e.entity !== 'price').map((e) => e.row_id).filter(Boolean))]
        if (!rowIds.length) return
        const fresh = await reloadForRows(rowIds)
        if (stop) return
        const busy = new Set([...pending.current.keys(), ...inflight.current])
        setMarks((prev) => {
          const next = new Map(prev)
          for (const id of rowIds) {
            const m = fresh.marks.find((x) => x.row_id === id)
            if (m) serverMarks.current.set(id, m); else serverMarks.current.delete(id)
            if (busy.has(id)) continue
            if (m) next.set(id, m); else next.delete(id)
          }
          return next
        })
        setAllocsByRow((prev) => {
          const next = new Map(prev)
          for (const id of rowIds) {
            const list = fresh.allocs.filter((a) => a.row_id === id)
            if (list.length) next.set(id, list); else next.delete(id)
          }
          return next
        })
        const who = [...new Set(foreign.map((e) => e.changed_by_name).filter(Boolean))].join(', ')
        setRemoteIds(new Set(rowIds))
        setNotice({ kind: 'remote', text: `Изменения коллег${who ? ` (${who})` : ''}: позиций — ${rowIds.length}. Строки подсвечены.` })
        setLogVersion((v) => v + 1)
        setTimeout(() => setRemoteIds(new Set()), 6000)
      } catch { /* сеть — в следующий раз */ }
    }
    const timer = setInterval(tick, POLL_MS)
    const onVisible = () => { if (document.visibilityState === 'visible') tick() }
    document.addEventListener('visibilitychange', onVisible)
    return () => { stop = true; clearInterval(timer); document.removeEventListener('visibilitychange', onVisible) }
  }, [estimateId, rows, shown?.status, myId])

  // ── Выделение и заливка ─────────────────────────────────────────────────
  const onSelect = useCallback((id, { shift }) => {
    setSelection((prev) => {
      const next = new Set(prev)
      const withBranch = (x) => [x, ...(tree.children.has(x) ? descendantsOf(tree, x) : [])]
      const on = !prev.has(id)
      if (shift && anchorRef.current && ids.includes(anchorRef.current)) {
        const a = ids.indexOf(anchorRef.current)
        const b = ids.indexOf(id)
        for (const x of ids.slice(Math.min(a, b), Math.max(a, b) + 1)) for (const y of withBranch(x)) next.add(y)
      } else {
        for (const y of withBranch(id)) { if (on) next.add(y); else next.delete(y) }
      }
      return next
    })
    anchorRef.current = id
  }, [tree, ids])
  const clearSelection = () => { setSelection(new Set()); setCellSel(null) }

  const applyFill = (color) => {
    if (!writable) return
    if (cellSel) {
      const keys = columns.slice(cellSel.c1, cellSel.c2 + 1).map((c) => c.key).filter((k) => FILLABLE.has(k))
      for (const id of ids.slice(cellSel.r1, cellSel.r2 + 1)) {
        const cf = { ...(marks.get(id)?.cell_fills || {}) }
        for (const k of keys) { if (color) cf[k] = color; else delete cf[k] }
        editMark(id, { cell_fills: cf })
      }
      return
    }
    for (const id of selection) {
      if (color) editMark(id, { fill: color })
      else editMark(id, { fill: null, cell_fills: {} })
    }
  }

  // ── Сброс поиска и «Показать» — на том же месте ─────────────────────────
  // 27.11.2026 (пользователь: «после выбора определённого блока в смете нужно, чтобы после сброса фильтра оставался на том
  // же месте»): строка, с которой работали последней (открыли, отметили, раскрыли), остаётся на экране там же; не была
  // видна — верхняя видимая строка. Её группы раскрываются. Запоминается до сброса (по экрану), ставится после.
  const touch = useCallback((id) => { lastTouched.current = id }, [])
  const captureAnchor = () => {
    const view = viewRef.current
    const last = lastTouched.current
    const offset = last && view ? view.offsetOf(last) : null
    if (last && offset !== null) return { id: last, offset }
    if (last && ids.includes(last)) return { id: last, offset: null }
    return view?.topRow() || null
  }
  const resetFilters = ({ keepQuery = false, keepShow = false } = {}) => {
    pendingAnchor.current = captureAnchor()
    if (!keepQuery) { setQuery(''); setSearch('') }
    if (!keepShow) setShow('all')
  }
  useEffect(() => {
    if (match || !pendingAnchor.current || !tree) return
    const { id, offset } = pendingAnchor.current
    pendingAnchor.current = null
    if (!tree.byId.has(id)) return
    setCollapsed((prev) => {
      const next = new Set(prev)
      for (const a of ancestorsOf(tree, id)) next.delete(a)
      return next
    })
    setScrollTo({ id, offset, t: Date.now() })
  }, [match, tree])
  const onOpenRow = useCallback((id) => { touch(id); setActiveId(id) }, [touch])
  const onSelectRow = useCallback((id, opts) => { touch(id); onSelect(id, opts) }, [touch, onSelect])

  // ── Переход к строке (из истории, ↑ ↓ в окне строки) ────────────────────
  const goTo = useCallback((id) => {
    if (!tree?.byId.has(id)) return
    if (match && !match.has(id)) { setQuery(''); setSearch(''); setShow('all') }
    setCollapsed((prev) => {
      const next = new Set(prev)
      for (const a of ancestorsOf(tree, id)) next.delete(a)
      return next
    })
    setActiveId(id)
    setHighlight(new Set([id]))
    setScrollTo({ id, t: Date.now() })
    setTimeout(() => setHighlight(new Set()), 4000)
  }, [tree, match])
  const onPrevNext = useCallback((dir) => {
    const i = ids.indexOf(activeId)
    const next = ids[i + dir]
    if (next) { lastTouched.current = next; setActiveId(next); setScrollTo({ id: next, t: Date.now() }) }
  }, [ids, activeId])

  const toggle = useCallback((id) => {
    lastTouched.current = id
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }, [])

  // ── Цены (администратор) ───────────────────────────────────────────────
  const reloadPrices = useCallback(async () => {
    if (!estimateId) return
    const pr = await loadPrices(estimateId)
    setPrices(byRowId(pr.prices))
    setPriceDocs(pr.docs)
    setPricesMissing(!!pr.missing)
  }, [estimateId])
  // Цена позиции (kind 'price') или сумма группы / позиции без кол-ва ('group_total'); null — вернуть цену файла.
  const savePrice = useCallback(async (rowId, kind, value) => {
    if (!canPrice) return
    const own = prices.get(rowId) || null
    try {
      if (value === null) {
        if (!own) return
        await resetPrices(estimateId, [rowId])
      } else {
        const item = { row_id: rowId, row_version: own ? own.row_version : null, ...(kind === 'group_total' ? { total: value } : { unit_price: value }) }
        const res = await applyPrices(estimateId, null, [item])
        if (res.conflicts.length) setNotice({ kind: 'info', text: 'Эту цену только что изменил другой администратор — показана его цена, повторите правку.' })
        else if (res.skipped.length) setNotice({ kind: 'error', text: 'Цену этой строки так не задать: у позиции — цена за единицу, у группы и позиции без кол-ва — сумма.' })
      }
      await reloadPrices()
      setLogVersion((v) => v + 1)
    } catch (e) {
      setNotice({ kind: 'error', text: errText(e) })
    }
  }, [canPrice, prices, estimateId, reloadPrices])
  const resetSelectedPrices = async () => {
    const rowIds = [...selection].filter((id) => prices.has(id))
    if (!rowIds.length) { setNotice({ kind: 'info', text: 'У выделенных строк цены как в файле.' }); return }
    if (!window.confirm(`Вернуть цены файла у выделенных строк (${rowIds.length})?`)) return
    try {
      const n = await resetPrices(estimateId, rowIds)
      await reloadPrices()
      setLogVersion((v) => v + 1)
      setNotice({ kind: 'info', text: `Цены файла возвращены: ${n}.` })
    } catch (e) {
      setNotice({ kind: 'error', text: errText(e) })
    }
  }

  const onEditCell = useCallback((id, patch) => {
    if (patch.invalid) { setNotice({ kind: 'error', text: patch.invalid }); return }
    if (patch.priceKind) { savePrice(id, patch.priceKind, patch.price); return }
    editMark(id, patch)
  }, [editMark, savePrice])

  const openPassport = useCallback(() => setDialog('passport'), [])

  const loadRowLog = useCallback((rowId) => (estimateId ? loadLog(estimateId, { rowId, limit: 30 }) : Promise.resolve([])), [estimateId])

  // ── Выгрузка: выделенное, иначе найденное, иначе вся смета ──────────────
  const exportScope = selection.size ? 'selected' : (match ? 'found' : 'all')
  const exportTitle = exportScope === 'selected' ? `Выгрузить в Excel выделенные строки (${selection.size})`
    : exportScope === 'found' ? `Выгрузить в Excel найденное (${match.size})` : 'Выгрузить в Excel всю смету'
  const doExport = async () => {
    setExporting(true)
    try {
      const { exportRowIds, buildEstimateWorkbook } = await import('../../utils/kpEstimateExport')
      if (exportDetails.current.id !== estimateId) {
        exportDetails.current = { id: estimateId, map: await loadAllDetails(estimateId, shown.row_count) }
      }
      const details = exportDetails.current.map
      const picked = exportScope === 'selected' ? [...selection] : (exportScope === 'found' ? [...match] : null)
      const label = exportScope === 'selected' ? `выделенные строки (${selection.size})` : (exportScope === 'found' ? `найденные (${match.size})` : 'вся смета')
      const buf = await buildEstimateWorkbook({ tree, marks, allocsByRow, states: computed.states, sums: computed.sums, total: computed.total, meta: shownFull.meta, estimate: shownFull, effective, priceDocs, details },
        { ids: exportRowIds(tree, picked), scopeLabel: label })
      const day = new Date().toLocaleDateString('ru-RU')
      const name = `Смета КП-ПЗ — ${(shown.title || objectName || 'объект').replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 80)} — ${day}.xlsx`
      saveAs(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), name)
    } catch (e) {
      setNotice({ kind: 'error', text: `Выгрузка не получилась: ${e.message || e}` })
    } finally {
      setExporting(false)
    }
  }

  const applyBulk = async (target) => {
    const plan = planTenderAllocation({ rowIds: [...selection], tree, states: computed.states, allocsByRow, target })
    const created = plan.inserts.length ? await insertAllocations(estimateId, objectId, plan.inserts) : []
    const updated = []
    for (const u of plan.updates) {
      const alloc = (allocsByRow.get(u.row_id) || []).find((a) => a.id === u.id)
      const patch = u.amount !== undefined ? { amount: u.amount } : { pz_qty: u.pz_qty, ...(Number(alloc?.contract_qty) ? { contract_qty: 0 } : {}) }
      const res = await updateAllocation(alloc, patch)
      if (res.allocation) updated.push(res.allocation)
    }
    putAllocs([...created, ...updated])
    setNotice({ kind: 'info', text: `Распределено позиций: ${created.length + updated.length}${plan.skipped.length ? `; без свободного остатка — ${plan.skipped.length}` : ''}.` })
  }

  // ── Escape: снять выделение, выйти из «во весь экран» (окна закрываются сами) ──
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape' || dialog || activeId) return
      if (versionMenu) { setVersionMenu(false); return }
      if (kpSplit) { setKpSplit(false); return }
      // Esc в поле (поиск, правка ячейки) относится к полю: «во весь экран» по умолчанию — не сворачивать случайно.
      if (e.target instanceof Element && e.target.closest('input, textarea, select')) return
      if (cellSel || selection.size) { setCellSel(null); setSelection(new Set()); return }
      if (brush) { setBrush(false); return }
      if (fullscreen) setFullscreen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [dialog, activeId, cellSel, selection, brush, fullscreen, versionMenu, kpSplit])
  // Меню версии и разбивка «Стоимости КП» закрываются щелчком мимо.
  useEffect(() => {
    if (!versionMenu) return undefined
    const onDown = (e) => { if (!versionMenuRef.current?.contains(e.target)) setVersionMenu(false) }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [versionMenu])
  useEffect(() => {
    if (!kpSplit) return undefined
    const onDown = (e) => { if (!kpSplitRef.current?.contains(e.target)) setKpSplit(false) }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [kpSplit])

  // ── Отрисовка ───────────────────────────────────────────────────────────
  if (info.loading) return <section className="kpe-root kpe-root--empty"><p className="kpe-muted">Загрузка сметы КП / ПЗ…</p></section>
  if (info.missing) {
    return (
      <section className="kpe-root kpe-root--empty">
        <h3 className="kpe-h">Смета КП / ПЗ</h3>
        <p className="kpe-muted">Раздел появится после обновления базы (миграция 20270215: смета, отметки, распределения, история).</p>
      </section>
    )
  }
  const versions = info.versions.filter((v) => v.status !== 'draft')
  // Номер действующей версии — по порядку загрузки (список версий — последние 50).
  const activeNo = info.estimate ? versions.filter((v) => new Date(v.created_at) <= new Date(info.estimate.created_at)).length : 0
  // «Во весь экран» — только когда строки уже есть: до них нет и значка «Свернуть».
  const fsOn = fullscreen && !!tree
  const total = computed?.total
  const share = total?.total ? Math.round((total.distributedMoney / total.total) * 1000) / 10 : 0

  return (
    <section className={`kpe-root${fsOn ? ' is-fullscreen' : ''}`} aria-label="Смета КП / ПЗ">
      {/* Шапка (08.12.2026): название версии без расширения и без повтора имени файла; история и загрузка версии —
          значками; номер версии, дата и кто загрузил — в меню значка загрузки; режима «Цены» нет. */}
      <header className="kpe-head">
        <div className="kpe-head-title">
          <h3 className="kpe-h">Смета КП / ПЗ{shown ? <span className="kpe-h-sub"> — {cleanTitle(shown.title)}</span> : null}</h3>
          {shown && tree && !hasPz && <button type="button" className="kpe-text-btn kpe-head-link" onClick={() => setDialog('passport')}>Паспорт и коэффициенты</button>}
        </div>
        <div className="kpe-head-actions">
          {versions.length > 1 && (
            <select className="kpe-field kpe-field--compact" value={viewEstimateId || ''} aria-label="Версия документа"
              onChange={(e) => setViewEstimateId(e.target.value || null)}>
              <option value="">Действующая версия</option>
              {versions.filter((v) => v.status === 'archived').map((v) => (
                <option key={v.id} value={v.id}>Прежняя от {new Date(v.activated_at || v.created_at).toLocaleDateString('ru-RU')} — {cleanTitle(v.title)}</option>
              ))}
            </select>
          )}
          {shown && (
            <button type="button" className="kpe-icon-btn kpe-head-icon kpe-history-btn" aria-label="История изменений сметы" title="История изменений"
              onClick={() => setDialog('history')}><HistoryIcon /></button>
          )}
          {shown && tree && <button type="button" className="kpe-btn" title={exportTitle} disabled={exporting} onClick={doExport}>{exporting ? 'Excel…' : 'Excel'}</button>}
          {editRight && !viewEstimateId && !info.estimate && (
            <button type="button" className="kpe-btn kpe-btn--primary" disabled={opening === 'import'} onClick={() => openWithKeys('import')}>{opening === 'import' ? 'Готовим…' : 'Загрузить смету'}</button>
          )}
          {info.estimate && !viewEstimateId && (editRight || (canPrice && tree)) && (
            <span className="kpe-menu-wrap" ref={versionMenuRef}>
              <button type="button" className="kpe-icon-btn kpe-head-icon kpe-upload-btn" aria-haspopup="dialog" aria-expanded={versionMenu}
                aria-label={editRight ? 'Загрузить новую версию' : 'Версия сметы и цены по документу'} title={editRight ? 'Загрузить новую версию' : 'Версия сметы и цены по документу'}
                onClick={() => setVersionMenu((v) => !v)}><UploadIcon /></button>
              {versionMenu && (
                <div className="kpe-menu" role="dialog" aria-label="Версия сметы">
                  <div className="kpe-menu-title">Действующая версия{activeNo ? ` № ${activeNo}` : ''}</div>
                  <dl className="kpe-menu-dl">
                    <div><dt>Загружена</dt><dd>{new Date(info.estimate.activated_at || info.estimate.created_at).toLocaleDateString('ru-RU')}</dd></div>
                    {info.estimate.created_by_name && <div><dt>Загрузил(а)</dt><dd>{info.estimate.created_by_name}</dd></div>}
                  </dl>
                  <div className="kpe-menu-actions">
                    {editRight && (
                      <button type="button" className="kpe-btn kpe-btn--primary" disabled={opening === 'import'}
                        onClick={() => { setVersionMenu(false); openWithKeys('import') }}>{opening === 'import' ? 'Готовим…' : 'Загрузить новую версию'}</button>
                    )}
                    {canPrice && tree && (
                      <button type="button" className="kpe-btn" disabled={opening === 'prices'} title="Изменить цены позиций по документу (только администратор)"
                        onClick={() => { setVersionMenu(false); openWithKeys('prices') }}>{opening === 'prices' ? 'Готовим…' : 'Цены по документу…'}</button>
                    )}
                  </div>
                </div>
              )}
            </span>
          )}
          {shown && (isAdmin || isSuperAdmin) && shown.status === 'archived' && (
            <button type="button" className="kpe-btn kpe-btn--danger-ghost" onClick={async () => {
              if (!window.confirm('Удалить прежнюю версию вместе с её отметками и историей?')) return
              try { await deleteEstimate(shown.id); setViewEstimateId(null); loadInfo() } catch (e) { setNotice({ kind: 'error', text: errText(e) }) }
            }}>Удалить версию</button>
          )}
          {tree && (
            <button type="button" className="kpe-icon-btn kpe-fs-btn" aria-pressed={fsOn} onClick={() => setFullscreen((f) => !f)}
              aria-label={fsOn ? 'Свернуть (Esc)' : 'Во весь экран'} title={fsOn ? 'Свернуть (Esc)' : 'Во весь экран'}>
              <ExpandIcon on={fsOn} />
            </button>
          )}
        </div>
      </header>

      {info.error && <div className="kpe-warn">Смета не загрузилась: {info.error}</div>}
      {loadError && <div className="kpe-warn">Строки сметы не загрузились: {loadError}</div>}
      {newVersion && (
        <div className="kpe-banner">
          {newVersion.changed_by_name || 'Коллега'} загрузил(а) новую версию документа.
          <button type="button" className="kpe-btn kpe-btn--primary" onClick={() => { setNewVersion(null); setViewEstimateId(null); loadInfo() }}>Открыть новую версию</button>
        </div>
      )}
      {shown?.status === 'archived' && (
        <div className="kpe-banner kpe-banner--muted">
          Прежняя версия — только просмотр. Здесь остались отметки и распределения позиций, которых нет в новом файле.
          <button type="button" className="kpe-btn" onClick={() => setViewEstimateId(null)}>К действующей версии</button>
        </div>
      )}
      {transferNote && (
        <div className="kpe-banner kpe-banner--ok">
          {transferNote}
          <button type="button" className="kpe-icon-btn" aria-label="Скрыть" onClick={() => setTransferNote(null)}>✕</button>
        </div>
      )}

      {!shown && (
        <div className="kpe-empty">
          <p><b>Смета КП / ПЗ не загружена.</b></p>
          <p className="kpe-muted">Один документ для всех экономистов объекта: КП до перекидок и план затрат. По каждой позиции — примечание, заливка, уточнённый объём и причина, тендер и подрядчик-победитель с объёмом, свободный остаток.</p>
          {!editRight && <p className="kpe-muted">Загружает экономист с правом «Объекты: смета КП/ПЗ».</p>}
        </div>
      )}

      {shown && !tree && !loadError && <p className="kpe-muted">Загрузка строк…</p>}

      {tree && computed && (
        <>
          {/* Итоги (08.12.2026): КП, распределено и свободно — разным цветом полосы, у распределённого — шкала доли. */}
          <div className="kpe-summary" role="group" aria-label="Итоги">
            {/* Стоимость КП — нажатием: сколько в ней материалов и сколько работ (09.12.2026). */}
            <span className="kpe-menu-wrap kpe-sum-wrap" ref={kpSplitRef}>
              <button type="button" className="kpe-sum kpe-sum--kp kpe-sum--btn" aria-expanded={kpSplit} aria-haspopup="dialog"
                title="Материалы и работы" onClick={() => setKpSplit((v) => !v)}>
                <span className="kpe-sum-k">Стоимость КП</span> <b title={`${fmtMoney(total.total)} ₽`}>{fmtMoneyWhole(total.total)}</b>
                <svg className="kpe-sum-caret" viewBox="0 0 16 16" width="10" height="10" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
              </button>
              {kpSplit && <KpSplit total={total} />}
            </span>
            {prices.size ? <span className="kpe-sum kpe-sum--cur" title="Актуальный объём × действующая цена (с изменениями цен администратором)"><span className="kpe-sum-k">Актуальная стоимость</span> <b title={`${fmtMoney(total.current)} ₽`}>{fmtMoneyWhole(total.current)}</b></span> : null}
            {total.direct ? <span className="kpe-sum kpe-sum--pz"><span className="kpe-sum-k">Прямые затраты</span> <b title={`${fmtMoney(total.direct)} ₽`}>{fmtMoneyWhole(total.direct)}</b></span> : null}
            <span className="kpe-sum kpe-sum--dist"><span className="kpe-sum-k">Распределено</span> <b title={`${fmtMoney(total.distributedMoney)} ₽`}>{fmtMoneyWhole(total.distributedMoney)}</b>
              <span className="kpe-sum-pct">{share.toLocaleString('ru-RU')} %</span>
              <span className="kpe-sum-bar" aria-hidden="true"><span style={{ width: `${Math.min(100, Math.max(0, share))}%` }} /></span>
            </span>
            <span className="kpe-sum kpe-sum--free"><span className="kpe-sum-k">Свободно</span> <b title={`${fmtMoney(total.freeMoney)} ₽`}>{fmtMoneyWhole(total.freeMoney)}</b></span>
            {total.counts.over ? <button type="button" className="kpe-sum kpe-sum--over" onClick={() => setShow('over')}>Превышение: {total.counts.over}</button> : null}
          </div>

          <div className="kpe-toolbar">
            {/* Уровни свёртки — слева, перед поиском (просьба владельца 08.12.2026). */}
            <div className="kpe-seg" role="group" aria-label="Свернуть до уровня" title="Свернуть до уровня">
              {[1, 2, 3].map((lv) => <button key={lv} type="button" title={`Свернуть до уровня ${lv}`} onClick={() => setCollapsed(collapseToLevel(tree, lv))}>{lv}</button>)}
              <button type="button" title="Развернуть всё" onClick={() => setCollapsed(new Set())}>Все</button>
            </div>
            <input type="search" className="kpe-field kpe-search" value={query}
              onChange={(e) => { if (!e.target.value && query && !showActive(show)) resetFilters(); else setQuery(e.target.value) }}
              placeholder="Поиск: код, наименование, примечание, тендер, подрядчик" aria-label="Поиск по смете" />
            <select className={`kpe-field kpe-field--compact${showActive(show) ? ' is-on' : ''}`} value={show} aria-label="Показать"
              onChange={(e) => { if (e.target.value === 'all' && !search) resetFilters({ keepQuery: true }); else setShow(e.target.value) }}>
              {SHOW_OPTIONS.filter((o) => o.menu || show === o.key)
                .map((o) => <option key={o.key} value={o.key}>{o.key === 'all' ? 'Показать: все строки' : `${o.label} (${o.count(total)})`}</option>)}
            </select>
            {match && <span className="kpe-muted kpe-found">Найдено: {[...match].filter((id) => isPosition(tree.byId.get(id))).length} поз.
              <button type="button" className="kpe-text-btn" onClick={() => resetFilters()}>сбросить</button></span>}
            {/* Ширины столбцов, выставленные перетаскиванием границ, — вернуть как было (как в /dc-requests). */}
            <ColumnWidthsReset widths={colWidths} className="kpe-text-btn kpe-widths-reset" title="Вернуть ширины столбцов по умолчанию">
              Ширина столбцов по умолчанию
            </ColumnWidthsReset>
            <span className={`kpe-save${saveState.errors ? ' is-error' : ''}`} role="status" aria-live="polite">
              {!writable ? (shown.status === 'archived' ? 'Только просмотр' : 'Только просмотр: нет права правки сметы')
                : saveState.errors ? <>Не сохранено: {saveState.errors}{saveState.message ? ` — ${saveState.message}` : ''} <button type="button" className="kpe-text-btn" onClick={retryFailed}>Повторить</button></>
                  : saveState.pending ? 'Сохраняем…' : 'Все изменения сохранены'}
            </span>
          </div>

          {writable && (
            <div className="kpe-selbar" role="toolbar" aria-label="Выделенное">
              {(cellSel || selection.size > 0) && (
                <span className="kpe-muted">{cellSel ? `Ячеек: ${(cellSel.r2 - cellSel.r1 + 1) * (cellSel.c2 - cellSel.c1 + 1)}` : `Выделено строк: ${selection.size}`}</span>
              )}
              <button type="button" className={`kpe-btn kpe-btn--sm${brush ? ' is-on' : ''}`} aria-pressed={brush} onClick={() => { setBrush((b) => !b); setCellSel(null) }}
                title="Заливка ячеек: протяните мышью по ячейкам, затем выберите цвет (строки — флажками, Shift — диапазон)">Ячейки</button>
              <span className="kpe-palette" role="group" aria-label="Заливка">
                {FILL_COLORS.map((c) => (
                  <button key={c.key} type="button" className="kpe-fill-btn" style={{ '--sw': c.key }} aria-label={`Залить: ${c.label}`}
                    disabled={!cellSel && !selection.size} onClick={() => applyFill(c.key)}><span className="kpe-fill-dot" aria-hidden="true" />{c.label}</button>
                ))}
                <button type="button" className="kpe-fill-btn kpe-fill-btn--none" aria-label="Снять заливку" disabled={!cellSel && !selection.size} onClick={() => applyFill(null)}>Снять</button>
              </span>
              {selection.size > 0 && <button type="button" className="kpe-btn kpe-btn--sm" onClick={() => { ensurePickers(); setDialog('bulk') }}>Тендер и подрядчик…</button>}
              {/* Вернуть цены файла выделенным — администратору (раньше было в режиме «Цены»). */}
              {canPrice && [...selection].some((id) => prices.has(id)) && <button type="button" className="kpe-btn kpe-btn--sm" onClick={resetSelectedPrices}>Вернуть цены файла</button>}
              {(selection.size > 0 || cellSel) && <button type="button" className="kpe-text-btn" onClick={clearSelection}>Снять выделение</button>}
            </div>
          )}

          {notice && (
            <div className={`kpe-notice kpe-notice--${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
              {notice.text}
              <button type="button" className="kpe-icon-btn" aria-label="Скрыть" onClick={() => setNotice(null)}>✕</button>
            </div>
          )}

          <div className="kpe-main">
            <KpEstimateTable tree={tree} ids={ids} columns={columns} marks={marks} allocsByRow={allocsByRow}
              priceEdit={false} effective={effective} priceDocs={priceDocById}
              states={computed.states} sums={computed.sums} collapsed={collapsed} selection={selection} activeId={activeId}
              highlight={highlight} remoteIds={remoteIds} cellSel={cellSel} setCellSel={setCellSel} brush={brush} canEdit={writable}
              scrollTo={scrollTo} onToggle={toggle} onSelect={onSelectRow} onOpen={onOpenRow} onEdit={onEditCell} viewRef={viewRef} widths={colWidths} />
          </div>
        </>
      )}

      {activeId && tree?.byId.has(activeId) && (
        <KpEstimateRowDialog tree={tree} rowId={activeId} marks={marks} allocsByRow={allocsByRow}
          states={computed.states} sums={computed.sums} canEdit={writable} pickers={pickers}
          effPrice={effective.get(activeId) || null} priceDoc={priceDocById.get(prices.get(activeId)?.doc_id) || null} canPrice={canPrice} onPrice={savePrice}
          onNeedPickers={ensurePickers} onMark={editMark} onAllocInsert={onAllocInsert} onAllocUpdate={onAllocUpdate}
          onAllocDelete={onAllocDelete} onClose={() => setActiveId(null)}
          loadRowLog={loadRowLog} logVersion={logVersion} onPrevNext={onPrevNext}
          detailsState={detailsById.get(activeId)} onNeedDetails={ensureDetails} amountReady={allocAmountReady()}
          onPassport={hasPz ? openPassport : null} paused={dialog === 'passport'} />
      )}
      {dialog === 'import' && (
        <Suspense fallback={<DialogFallback />}>
          <KpEstimateImportDialog objectId={objectId} current={info.estimate} currentRows={rows} currentMarks={marks} currentAllocs={allocsByRow} currentPrices={prices}
            onClose={() => setDialog(null)}
            onDone={(res) => {
              setDialog(null)
              const t = res.transfer || {}
              const parts = [`Версия «${res.estimate.title}» загружена: строк ${Number(t.rows || res.estimate.row_count || 0).toLocaleString('ru-RU')}.`]
              if (t.previous_id) parts.push(`Перенесено отметок ${t.moved_marks || 0}, распределений ${t.moved_allocations || 0}${t.moved_prices ? `, изменённых цен ${t.moved_prices}` : ''}.`)
              if (t.left_marks || t.left_allocations || t.left_prices) parts.push(`У прежней версии остались (позиций нет в новом файле): отметок ${t.left_marks || 0}, распределений ${t.left_allocations || 0}${t.left_prices ? `, изменённых цен ${t.left_prices}` : ''}.`)
              if (res.mastered) parts.push(`Списания листа «Освоение» — распределениями: ${res.mastered}.`)
              const tk = res.taken
              if (tk?.error) parts.push(`«Забрано» из файла не записано: ${tk.error} — смета при этом загружена, распределения можно внести в окне позиции.`)
              else if (tk) {
                parts.push(`«Забрано» из файла — распределениями: ${tk.inserted}${tk.dup ? `; уже были у позиций (тот же тендер) — ${tk.dup}` : ''}.`)
                if (tk.missing?.length) parts.push(`Тендеры без карточки у объекта (записаны номером, подрядчика выберите в окне позиции): ${tk.missing.map((x) => `№ ${x}`).join(', ')}.`)
                if (tk.moneySkipped) parts.push(`Частично забранные (${tk.moneySkipped}) не записаны: сумма без объёма заработает после обновления базы (миграция 20270314) — затем загрузите файл заново.`)
              }
              if (res.fileErrors?.length) parts.push(`Исходные файлы не сохранились: ${res.fileErrors.join('; ')} — смета при этом рабочая.`)
              if (res.detailsSkipped) parts.push('Состав позиций (ресурсы) не сохранён: база ещё без миграции 20270309 — после её применения загрузите файлы заново.')
              setTransferNote(parts.join(' '))
              setViewEstimateId(null)
              loadInfo()
            }} />
        </Suspense>
      )}
      {dialog === 'history' && shown && <HistoryDialog estimateId={shown.id} onClose={() => setDialog(null)} onGoto={(rowId) => { setDialog(null); goTo(rowId) }} />}
      {dialog === 'passport' && shown && <PassportDialog estimate={shownFull} onClose={() => setDialog(null)} files={sourceFiles}
        onDownload={(f) => downloadS3File(f.s3_key, f.file_name).catch((e) => setNotice({ kind: 'error', text: e.message || String(e) }))} />}
      {dialog === 'prices' && canPrice && tree && (
        <Suspense fallback={<DialogFallback />}>
          <KpEstimatePriceDocDialog tree={tree} estimate={shownFull} effective={effective} prices={prices} states={computed.states} marks={marks}
            onClose={() => setDialog(null)}
            onApplied={async (res) => {
              setDialog(null)
              await reloadPrices().catch(() => {})
              if (res.volumes) {
                const fresh = await loadMarks(estimateId).catch(() => null)
                if (fresh) { serverMarks.current = new Map(fresh.map((x) => [x.row_id, x])); setMarks(new Map(fresh.map((x) => [x.row_id, x]))) }
              }
              setLogVersion((v) => v + 1)
              setNotice({ kind: 'info', text: `Цены по документу «${res.title}»: изменено строк ${res.applied}${res.volumes ? `, актуальный объём — ${res.volumes}` : ''}${res.same ? `, без изменений ${res.same}` : ''}${res.conflicts?.length ? `; не записано (цену одновременно менял другой администратор) — ${res.conflicts.length}` : ''}.` })
            }} />
        </Suspense>
      )}
      {dialog === 'bulk' && (
        <TenderBulkDialog count={selection.size} pickers={pickers} onClose={() => setDialog(null)} onApply={applyBulk}
          preview={(target) => planTenderAllocation({ rowIds: [...selection], tree, states: computed.states, allocsByRow, target })} />
      )}
    </section>
  )
}
