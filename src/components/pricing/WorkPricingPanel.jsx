import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import VirtualTableBody from '../VirtualTableBody'
import SupplyMoneyCell from '../supply/SupplyMoneyCell'
import SupplyConflictDialog from '../supply/SupplyConflictDialog'
import SupplyRateHistory from '../supply/SupplyRateHistory'
import SupplyLinkDialog from '../supply/SupplyLinkDialog'
import WorkImportReport from './WorkImportReport'
import { IconAlert, IconAlertCircle, IconCheck, IconClock, IconHistory, IconPencil, IconTrash } from '../icons/ActionIcons'
import { IconFileSpreadsheet, IconUpload } from '../icons/BsmIcons'
import { IconSearch } from '../icons/ToolbarIcons'
import PaperclipIcon from '../icons/PaperclipIcon'
import { downloadS3File } from '../FileDownload'
import { fetchEmployees, employeesById } from '../../services/employees'
import { loadDocsByIds, isWebLink } from '../../services/supplyPricing'
import {
  WORK_COMMENT_MAX, classifyWorkError, clearWorkRate, insertWorkRates, loadWorkDocs, loadWorkNotes, loadWorkRateHistory, loadWorkRates,
  saveWorkNote, saveWorkRate, uploadWorkDoc,
} from '../../services/workPricing'
import { chunkList } from '../../utils/inChunks'
import { formatAmount, parseAmount, roundMoney } from '../../utils/money'
import {
  buildRows, buildWorkPositions, composeRow, countRows, exactPrice, exportSheets, filterRows, grandTotal, indexNotes, indexRates,
  keyOfRow, matchImport, noteIsEmpty, orphanRates, planCommit, posKey, targetView, vorSummaries, workKey,
} from '../../utils/workPricingModel'
import {
  detectStartRow, loadPriceColumnMap, parsePriceRows, readPriceWorkbook, savePriceColumnMap, sheetRows,
} from '../../utils/priceExcelImport'
import '../supply/SupplyPricing.css'
import './WorkPricing.css'
// Рабочий стиль (docs/UI_GUIDELINES.md): корень панели — .ui-work, и в карточке тендера тоже.
import '../../styles/fonts.css'
import '../../styles/workUi.css'

// Окно «лист и столбцы» — по требованию (тянет разбор таблицы и подписи столбцов).
const PriceSheetConfigDialog = lazy(() => import('./PriceSheetConfigDialog'))

// Расценка работ ВОР: подвкладка «Работы» вкладки «Анализ расценок и ПЗ» экрана тендера (этап (г) задачи «Экран тендера (сотрудник)»).
// Устроена как расценка снабжения (SupplyPricingPanel) — те же ячейки, окна и стили sp-*, — но таблицы и права свои: цены пишет только
// правка «Тендеров», позиции — работы строк ВОР карточки (без отдельной загрузки), цену и сумму считает база.
//   tenderId, estimateItems — тендер и строки его вкладки «ВОР» (позиции — работы, isWorkItem);
//   editable — можно править (право правки «Тендеров» и тендер не удалён); без права цены, комментарии и документы только читаются;
//   tender — { public_tender_number, work_description } для имени файла выгрузки.
// Панель монтируется при первом открытии подвкладки и остаётся смонтированной (скрытой): до первого открытия выборок цен нет, ввод не теряется.
const SAVED_FLASH_MS = 1600
const RETRY_DELAYS = [5000, 15000, 30000, 60000]
const VIRTUALIZE_FROM = 150
const WORK_COLS_LS_KEY = 'work-rates-cols'
const WORK_HEADER_WORDS = ['наименование', 'вид работ', 'работа']
const ACTIVE_STATUSES = new Set(['saving', 'queued', 'error', 'conflict'])
const VOLUME_FMT = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 4 })
const fmtVolume = (v) => (v == null || v === '' ? '—' : VOLUME_FMT.format(Number(v)))
const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '')
const fmtClock = (iso) => (iso ? new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : '')
const rowLabel = (row) => (row.vorTag ? `ВОР «${row.vorTag}»` : row.targets.length === 1 ? `ВОР «${row.targets[0].estimateName}»` : `ВОР: ${row.targets.length}`)
const targetKey = (t) => posKey(t.estimateName, t.key)
// Подпись строки для экранного диктора и подсказок: наименование и ед. изм. — одно наименование бывает в разных единицах («Монтаж откосов», м2 и пог. м).
const titleOf = (row) => (row.unit ? `${row.name}, ${row.unit}` : row.name)

// Состояние, у которого последнее значение нужно сразу (до отрисовки): ref обновляется в момент записи.
function useSynced(initial) {
  const [value, setValue] = useState(initial)
  const ref = useRef(initial)
  const set = useCallback((next) => {
    const v = typeof next === 'function' ? next(ref.current) : next
    ref.current = v
    setValue(v)
  }, [])
  return [value, set, ref]
}

// В базе уже то, что хотели записать (например, первая попытка прошла, а ответ потерялся) — это не конфликт.
function reached(current, intent) {
  if (intent.mode === 'clear') return !current
  return !!current && current.price_input === intent.mode && Number(current.input_value) === Number(intent.value)
}

export default function WorkPricingPanel({ tenderId, estimateItems, editable: editableProp = false, tender = null }) {
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [missing, setMissing] = useState(false)
  const [rates, setRates, ratesRef] = useSynced([])
  const [notes, setNotes, notesRef] = useSynced(null) // null — таблицы комментариев и документов ещё нет
  const [drafts, setDrafts, draftsRef] = useSynced({})
  const [flash, setFlash] = useState({})
  const [docs, setDocs] = useState(() => new Map()) // файлы документов позиций: id → строка s3_documents
  const [employees, setEmployees] = useState(() => new Map())
  const [filter, setFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [viewMode, setViewMode] = useState('merged')
  const [selected, setSelected] = useState(() => new Set())
  const [lastSavedAt, setLastSavedAt] = useState(null)
  const [notice, setNotice] = useState(null) // { text, kind: 'warn' | 'info' }
  const [conflict, setConflict] = useState(null)
  const [historyFor, setHistoryFor] = useState(null)
  const [linkDialog, setLinkDialog] = useState(null)
  const [linkBusy, setLinkBusy] = useState(false)
  const [linkError, setLinkError] = useState('')
  const [importConfig, setImportConfig] = useState(null) // окно «лист и столбцы»
  const [importReport, setImportReport] = useState(null)
  const [importing, setImporting] = useState(false)
  const fileInputRef = useRef(null)
  const importDocRef = useRef('')
  const tableWrapRef = useRef(null)
  const inflight = useRef(new Set())
  const queued = useRef(new Map())
  const retryTimers = useRef(new Map())
  const bulk = useRef(0) // идёт импорт: вспышки «сохранено» у строк не нужны

  const editable = editableProp && !missing

  // ── Загрузка: после первого открытия подвкладки (панель монтируется тогда) ──────────────────────────
  useEffect(() => {
    if (!tenderId) return undefined
    let alive = true
    setLoading(true)
    setLoadError('')
    Promise.all([loadWorkRates(tenderId), loadWorkNotes(tenderId)])
      .then(([r, n]) => {
        if (!alive) return
        setMissing(r === null)
        setRates(r || [])
        setNotes(r === null ? null : n)
      })
      .catch((e) => { if (alive) setLoadError(e.message || 'Не удалось загрузить цены работ') })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [tenderId, setRates, setNotes])

  useEffect(() => {
    if (!tenderId) return
    fetchEmployees().then((list) => setEmployees(employeesById(list))).catch(() => {})
  }, [tenderId])
  const nameOf = useCallback((userId) => {
    if (!userId) return null
    const e = employees.get(userId)
    return e?.display_name || e?.full_name || null
  }, [employees])

  // Файлы документов позиций — подгружаются по мере появления ссылок на них.
  useEffect(() => {
    const ids = [...new Set((notes || []).map((n) => n.s3_document_id).filter(Boolean))].filter((id) => !docs.has(id))
    if (!ids.length) return undefined
    let alive = true
    loadDocsByIds(ids).then((list) => {
      if (alive) setDocs((prev) => new Map([...prev, ...list.map((d) => [d.id, d])]))
    }).catch(() => {})
    return () => { alive = false }
  }, [notes, docs])

  useEffect(() => {
    const onBeforeUnload = (e) => {
      if (Object.values(draftsRef.current).some((d) => ACTIVE_STATUSES.has(d.status))) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [draftsRef])
  useEffect(() => () => { for (const t of retryTimers.current.values()) clearTimeout(t) }, [])

  // ── Позиции и строки ────────────────────────────────────────────────────────────────────────────────
  const model = useMemo(() => buildWorkPositions(estimateItems), [estimateItems])
  const rateIndex = useMemo(() => indexRates(rates), [rates])
  const noteIndex = useMemo(() => indexNotes(notes), [notes])
  const byVor = viewMode === 'byVor' && model.docs.length > 1
  const baseRows = useMemo(() => buildRows(model, byVor ? 'byVor' : 'merged'), [model, byVor])
  const allRows = useMemo(() => baseRows.map((row, index) => {
    const keys = row.targets.map(targetKey)
    const rateList = keys.map((k) => rateIndex.get(k) || null)
    const draftList = keys.map((k) => drafts[k] || null)
    const views = row.targets.map((t, i) => targetView(t, rateList[i], draftList[i]))
    return { ...row, index, gi: index, keys, rateList, draftList, views, view: composeRow(row, views, draftList) }
  }), [baseRows, rateIndex, drafts])
  const counts = useMemo(() => countRows(allRows.map((r) => r.view)), [allRows])
  // gi — место в показанном списке (по нему Enter находит поле строки ниже), index — номер позиции в ВОР (не меняется от фильтра).
  const rows = useMemo(() => filterRows(allRows, { query: search, filter }).map((r, gi) => (r.gi === gi ? r : { ...r, gi })), [allRows, search, filter])
  const summaries = useMemo(() => vorSummaries(model, rateIndex, drafts), [model, rateIndex, drafts])
  const grand = useMemo(() => grandTotal(summaries), [summaries])
  const orphans = useMemo(() => orphanRates(model, rates), [model, rates])
  const virtual = rows.length >= VIRTUALIZE_FROM
  const groupOf = useMemo(() => new Map(model.groups.map((g) => [g.key, g])), [model])
  const notesOn = notes !== null && !missing

  // ── Сохранение цен ──────────────────────────────────────────────────────────────────────────────────
  const setDraft = useCallback((key, value) => {
    setDrafts((prev) => {
      const next = { ...prev }
      if (value) next[key] = { ...value, at: value.at || new Date().toISOString() }
      else delete next[key]
      return next
    })
  }, [setDrafts])

  const flashRow = useCallback((key, ms) => {
    if (bulk.current) return
    setFlash((prev) => ({ ...prev, [key]: 'saved' }))
    setTimeout(() => setFlash((prev) => {
      if (!prev[key]) return prev
      const next = { ...prev }
      delete next[key]
      return next
    }), ms)
  }, [])

  // Строка с сервера — в список цен: заменить свою по id, добавить новую; oldRate без row — цена удалена.
  const applyRow = useCallback((oldRate, row) => {
    setRates((prev) => {
      if (oldRate && !row) return prev.filter((r) => r.id !== oldRate.id)
      if (!row) return prev
      const i = prev.findIndex((r) => r.id === row.id)
      return i === -1 ? [...prev, row] : prev.map((r) => (r.id === row.id ? row : r))
    })
  }, [setRates])

  const rateAt = useCallback((key) => {
    let best = null
    for (const r of ratesRef.current) {
      if (posKey(r.estimate_name, keyOfRow(r)) === key && (!best || String(r.updated_at || '') > String(best.updated_at || ''))) best = r
    }
    return best
  }, [ratesRef])

  const runSaveRef = useRef(null)
  const runSave = useCallback(async (key, intent) => {
    if (inflight.current.has(key)) {
      queued.current.set(key, intent)
      setDraft(key, { ...intent, status: 'queued' })
      return
    }
    const timer = retryTimers.current.get(key)
    if (timer) { clearTimeout(timer); retryTimers.current.delete(key) }
    inflight.current.add(key)
    setDraft(key, { ...intent, status: 'saving' })
    // Последняя версия строки — из ratesRef: он обновлён ответом предыдущей записи ещё до отрисовки.
    const rate = rateAt(key)
    try {
      const res = intent.mode === 'clear'
        ? (rate ? await clearWorkRate(rate) : { status: 'ok', row: null })
        : await saveWorkRate({ rate, tenderId, estimateName: intent.estimateName, position: intent.position, mode: intent.mode, value: intent.value })
      const ok = res.status === 'ok' || reached(res.current, intent)
      const row = res.status === 'ok' ? res.row : res.current
      if (ok) {
        if (row) applyRow(null, row)
        else if (rate) applyRow(rate, null)
        if (!queued.current.has(key)) setDraft(key, null)
        flashRow(key, SAVED_FLASH_MS)
        if (!bulk.current) setLastSavedAt(new Date().toISOString())
      } else {
        // Строку изменил другой: очередь этой строки не пишем поверх него — спрашиваем (последнее введённое).
        const mine = queued.current.get(key) || intent
        queued.current.delete(key)
        if (res.current) applyRow(null, res.current)
        else if (rate) applyRow(rate, null)
        setDraft(key, { ...mine, status: 'conflict' })
        setConflict({ key, intent: mine, current: res.current, position: mine.position })
      }
    } catch (e) {
      const kind = e.kind || classifyWorkError(e)?.kind || 'error'
      const attempts = (draftsRef.current[key]?.attempts || 0) + 1
      setDraft(key, { ...intent, status: 'error', kind, message: e.message, attempts })
      if (kind === 'retry') {
        const delay = RETRY_DELAYS[Math.min(attempts - 1, RETRY_DELAYS.length - 1)]
        retryTimers.current.set(key, setTimeout(() => {
          retryTimers.current.delete(key)
          const d = draftsRef.current[key]
          if (d?.status === 'error' && d.kind === 'retry') {
            runSaveRef.current(key, { mode: d.mode, value: d.value, estimateName: d.estimateName, position: d.position })
          }
        }, delay))
      }
    } finally {
      inflight.current.delete(key)
      const next = queued.current.get(key)
      if (next) {
        queued.current.delete(key)
        runSaveRef.current(key, next)
      }
    }
  }, [tenderId, rateAt, draftsRef, applyRow, setDraft, flashRow])
  runSaveRef.current = runSave

  // Цена или сумма одной цели строки (позиция в одном ВОР). Строка и черновик — последние известные, а не с прошлой отрисовки.
  const commitTarget = useCallback((t, mode, value) => {
    const key = targetKey(t)
    const rate = rateAt(key)
    const draft = draftsRef.current[key] || null
    const view = targetView(t, rate, draft)
    const base = { estimateName: t.estimateName, position: t }
    if (mode === 'clear') {
      if (!rate && !inflight.current.has(key) && !queued.current.has(key)) {
        if (draft) setDraft(key, null)
        return
      }
      runSave(key, { ...base, mode: 'clear', value: null })
      return
    }
    const fail = (message) => setDraft(key, { ...base, mode, value, status: 'error', kind: 'invalid', message })
    if (!(value > 0)) { fail('Цена и сумма должны быть больше нуля'); return }
    if (mode === 'total' && !view.hasVolume) { fail('Сумму можно ввести только у позиции с объёмом'); return }
    // То же, что уже сохранено или сохраняется, — не писать ещё раз.
    const pending = !!draft && (draft.status === 'saving' || draft.status === 'queued')
    const shown = mode === 'total' ? view.total : view.unitPrice
    if (shown != null && roundMoney(value) === roundMoney(shown) && (!draft || pending) && !view.volumeChanged) return
    runSave(key, { ...base, mode, value })
  }, [rateAt, draftsRef, runSave, setDraft])

  // Ячейка отдала набранное (через секунду после ввода, при уходе из поля): цена — всем ВОР строки; сумма на строку из нескольких
  // ВОР делится по объёму (planCommit): цена за единицу одна, суммы ВОР складываются в введённую до копейки.
  const commit = useCallback((row, field, raw) => {
    const value = parseAmount(raw)
    for (const step of planCommit(row, field, value)) commitTarget(step.target, step.mode, step.value)
  }, [commitTarget])

  const retryRow = (row) => {
    for (const t of row.targets) {
      const d = draftsRef.current[targetKey(t)]
      if (d?.status === 'error') runSave(targetKey(t), { mode: d.mode, value: d.value, estimateName: t.estimateName, position: t })
    }
  }
  const discardRow = (row) => {
    for (const t of row.targets) {
      const key = targetKey(t)
      if (!draftsRef.current[key]) continue
      const timer = retryTimers.current.get(key)
      if (timer) { clearTimeout(timer); retryTimers.current.delete(key) }
      queued.current.delete(key)
      setDraft(key, null)
    }
  }
  // Объём в ВОР изменился: цена за единицу та же, сумма пересчитана — принять = записать с новым объёмом.
  const acceptVolume = (row) => {
    row.targets.forEach((t, i) => {
      const rate = row.rateList[i]
      if (!rate || !row.views[i].volumeChanged) return
      if (rate.price_input === 'total' && t.volume > 0) {
        runSave(targetKey(t), { estimateName: t.estimateName, position: t, mode: 'total', value: roundMoney(exactPrice(rate) * t.volume) })
      } else {
        runSave(targetKey(t), { estimateName: t.estimateName, position: t, mode: 'unit', value: Number(rate.input_value ?? rate.work_price) })
      }
    })
  }

  // ── Комментарий и документ позиции ──────────────────────────────────────────────────────────────────
  const applyNote = useCallback((key, row) => {
    setNotes((prev) => {
      const rest = (prev || []).filter((n) => keyOfRow(n) !== key)
      return row ? [...rest, row] : rest
    })
  }, [setNotes])

  const saveRowComment = useCallback(async (row, { seen, text }) => {
    const position = { key: row.key, name: row.name, unit: row.unit }
    const note = notesRef.current && indexNotes(notesRef.current).get(row.key) || null
    try {
      const res = await saveWorkNote({
        note, tenderId, position, seen,
        fields: { comment: text, url: note?.url, s3_document_id: note?.s3_document_id },
      })
      applyNote(row.key, res.row && !noteIsEmpty(res.row) ? res.row : null)
      return { ok: true, text: res.row?.comment || '' }
    } catch (e) {
      return { ok: false, message: e.message || 'Комментарий не сохранился' }
    }
  }, [tenderId, notesRef, applyNote])

  // «+ документ» / карандаш / отмеченные строки: цели окна — позиция в каждом ВОР, где она есть (документ — на позицию тендера).
  const openLinkDialog = (list) => {
    const targets = list.flatMap((r) => (groupOf.get(r.key)?.targets || r.targets).map((t) => ({
      key: r.key, name: r.name, estimateName: t.estimateName, link: noteIndex.get(r.key)?.url || noteIndex.get(r.key)?.s3_document_id ? noteIndex.get(r.key) : null,
    })))
    setLinkError('')
    setLinkDialog({ targets, rowCount: list.length, title: list[0]?.name || '', rows: list })
  }
  const saveLink = async (doc) => {
    const { rows: list, rowCount } = linkDialog
    setLinkBusy(true)
    setLinkError('')
    try {
      let fields
      if (doc.file) {
        const uploaded = await uploadWorkDoc(tenderId, doc.file)
        setDocs((prev) => new Map(prev).set(uploaded.id, uploaded))
        fields = { url: null, s3_document_id: uploaded.id }
      } else if (doc.docId) {
        fields = { url: null, s3_document_id: doc.docId }
        if (doc.doc) setDocs((prev) => new Map(prev).set(doc.doc.id, doc.doc))
      } else {
        fields = { url: doc.url, s3_document_id: null }
      }
      for (const r of list) {
        const note = noteIndex.get(r.key) || null
        const res = await saveWorkNote({
          note: notesRef.current && indexNotes(notesRef.current).get(r.key) || note, tenderId,
          position: { key: r.key, name: r.name, unit: r.unit }, fields: { comment: note?.comment, ...fields },
        })
        applyNote(r.key, res.row)
      }
      if (rowCount > 1) setSelected(new Set())
      setLinkDialog(null)
    } catch (e) {
      setLinkError(e.message)
    } finally {
      setLinkBusy(false)
    }
  }
  const removeLink = async () => {
    const { rows: list, rowCount } = linkDialog
    setLinkBusy(true)
    setLinkError('')
    try {
      for (const r of list) {
        const note = notesRef.current && indexNotes(notesRef.current).get(r.key) || null
        if (!note) continue
        const res = await saveWorkNote({
          note, tenderId, position: { key: r.key, name: r.name, unit: r.unit }, fields: { comment: note.comment, url: null, s3_document_id: null },
        })
        applyNote(r.key, res.row)
      }
      if (rowCount > 1) setSelected(new Set())
      setLinkDialog(null)
    } catch (e) {
      setLinkError(e.message)
    } finally {
      setLinkBusy(false)
    }
  }
  const openFile = async (doc) => {
    try {
      await downloadS3File(doc.s3_key, doc.file_name)
    } catch (e) {
      setNotice({ kind: 'warn', text: `Файл не скачался: ${e.message}` })
    }
  }

  // ── «Нет в ВОР» ─────────────────────────────────────────────────────────────────────────────────────
  const removeOrphan = async (rate, { ask = true } = {}) => {
    if (ask && !window.confirm(`Удалить цену «${rate.work_name}»? Такой работы в ВОР «${rate.estimate_name}» нет. Удаление записывается в журнал.`)) return false
    try {
      const res = await clearWorkRate(rate)
      if (res.status === 'ok') applyRow(rate, null)
      else {
        if (res.current) applyRow(null, res.current)
        else applyRow(rate, null)
        setNotice({ kind: 'warn', text: 'Цену уже изменил другой пользователь — проверьте.' })
        return false
      }
      return true
    } catch (e) {
      setNotice({ kind: 'warn', text: e.message })
      return false
    }
  }
  const removeAllOrphans = async () => {
    if (!window.confirm(`Удалить все цены без позиции в ВОР (${orphans.length})? Удаление записывается в журнал.`)) return
    for (const r of orphans) { if (!(await removeOrphan(r, { ask: false }))) break }
  }

  // ── Excel: выгрузка и загрузка цен по ВОР ───────────────────────────────────────────────────────────
  const exportExcel = async ({ onlyUnpriced = false } = {}) => {
    const sheets = exportSheets(model, rateIndex, { onlyUnpriced })
    if (!sheets.length) {
      setNotice({ kind: 'info', text: onlyUnpriced ? 'Все работы расценены — выгружать нечего.' : 'Работ для выгрузки нет.' })
      return
    }
    let XLSX
    try {
      XLSX = await import('xlsx')
    } catch (e) {
      setNotice({ kind: 'warn', text: `Выгрузка не открылась: ${e.message}` })
      return
    }
    const wb = XLSX.utils.book_new()
    for (const s of sheets) {
      const ws = XLSX.utils.aoa_to_sheet(s.rows)
      ws['!cols'] = s.widths.map((wch) => ({ wch }))
      XLSX.utils.book_append_sheet(wb, ws, s.name)
    }
    const num = tender?.public_tender_number ?? ''
    const desc = String(tender?.work_description || '').slice(0, 40).replace(/[\\/:*?"<>|]/g, '')
    XLSX.writeFile(wb, `${onlyUnpriced ? 'Работы без цены' : 'Расценки работ'}_№${num}_${desc}.xlsx`)
  }

  const startImport = (docName) => {
    importDocRef.current = docName
    fileInputRef.current?.click()
  }
  const onImportFile = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    const docName = importDocRef.current
    try {
      const workbook = readPriceWorkbook(new Uint8Array(await file.arrayBuffer()))
      const sheetName = workbook.SheetNames[0]
      setImportConfig({
        workbook,
        sheetNames: workbook.SheetNames,
        sheetName,
        startRow: detectStartRow(sheetRows(workbook, sheetName), WORK_HEADER_WORDS),
        endRow: '',
        columnMap: loadPriceColumnMap(WORK_COLS_LS_KEY),
        fileName: file.name,
        docName,
      })
    } catch (err) {
      setNotice({ kind: 'warn', text: `Ошибка чтения файла: ${err.message}` })
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }
  const buildImportReport = () => {
    const { workbook, sheetName, startRow, endRow, columnMap, fileName, docName } = importConfig
    if (columnMap.name == null || columnMap.price == null) {
      setNotice({ kind: 'warn', text: 'Укажите столбцы «Наименование» и «Цена».' })
      return
    }
    const positions = model.docs.find((d) => d.name === docName)?.positions || []
    const { items, totalsSkipped } = parsePriceRows(sheetRows(workbook, sheetName), {
      startRow, endRow, columnMap, skipTotals: true, keyOf: (it) => workKey(it.name, it.unit),
    })
    const matched = matchImport(items, positions, rateIndex, docName)
    if (!matched.newItems.length && !matched.sameItems.length && !matched.conflictItems.length) {
      setNotice({ kind: 'warn', text: items.length
        ? `Ни одна работа файла не найдена в ВОР «${docName}»: проверьте ВОР, лист и столбцы.`
        : 'Не найдено цен для импорта. Проверьте выбранный лист, диапазон строк и столбцы.' })
      return
    }
    savePriceColumnMap(WORK_COLS_LS_KEY, columnMap)
    setImportReport({ fileName, docName, totalParsed: items.length, totalsSkipped, ...matched })
    setImportConfig(null)
  }
  // Применить: новые — вставкой, «обновить» у конфликтов — правкой с версией; ручная цена без согласия не меняется.
  const applyImport = async (decisions) => {
    const { docName, newItems, conflictItems, sameItems } = importReport
    setImporting(true)
    bulk.current += 1
    let added = 0
    let updated = 0
    let raced = 0
    let kept = 0
    const errors = []
    const one = async (rate, position, value) => {
      try {
        const res = await saveWorkRate({ rate, tenderId, estimateName: docName, position, mode: 'import', value })
        if (res.status === 'ok') { applyRow(null, res.row); return 'ok' }
        if (res.current) applyRow(null, res.current)
        return 'raced'
      } catch (e) {
        errors.push(e.message)
        return 'error'
      }
    }
    try {
      for (const chunk of chunkList(newItems, 100)) {
        try {
          const written = await insertWorkRates(tenderId, chunk.map((it) => ({ estimateName: docName, position: it.position, mode: 'import', value: it.price })))
          written.forEach((row) => applyRow(null, row))
          added += written.length
        } catch {
          // Вставка целиком отказала (позицию успел расценить другой или сбой): по одной — что записалось, что уже занято.
          for (const it of chunk) {
            const r = await one(null, it.position, it.price)
            if (r === 'ok') added += 1
            else if (r === 'raced') raced += 1
          }
        }
      }
      for (let idx = 0; idx < conflictItems.length; idx += 1) {
        const it = conflictItems[idx]
        if (decisions[idx] !== 'update') { kept += 1; continue }
        const r = await one(rateAt(posKey(docName, it.position.key)) || it.rate, it.position, it.price)
        if (r === 'ok') updated += 1
        else if (r === 'raced') raced += 1
      }
      setLastSavedAt(new Date().toISOString())
      const parts = [`добавлено ${added}`, `обновлено ${updated}`, `без изменений ${kept + sameItems.length}`]
      if (raced) parts.push(`уже изменены другим пользователем (пропущены — проверьте): ${raced}`)
      if (errors.length) parts.push(`ошибок: ${errors.length} (${errors[0]})`)
      setNotice({ kind: errors.length || raced ? 'warn' : 'info', text: `Загрузка цен работ «${docName}» из Excel завершена: ${parts.join(', ')}.` })
      setImportReport(null)
    } finally {
      bulk.current -= 1
      setImporting(false)
    }
  }

  // ── Действия строк: одна стабильная функция, чтобы строки (memo) не перерисовывались зря ─────────────
  const toggleSelect = (id) => setSelected((prev) => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  const actionsRef = useRef(null)
  actionsRef.current = {
    commit,
    retry: retryRow,
    discard: discardRow,
    acceptVolume,
    toggleSelect,
    editLink: (row) => openLinkDialog([row]),
    openFile,
    saveComment: saveRowComment,
    conflict: (row) => {
      const i = row.draftList.findIndex((d) => d?.status === 'conflict')
      if (i === -1) return
      const d = row.draftList[i]
      setConflict({ key: row.keys[i], intent: { mode: d.mode, value: d.value, estimateName: d.estimateName, position: d.position }, current: row.rateList[i], position: d.position })
    },
    history: (row) => {
      const rateIds = row.rateList.filter(Boolean).map((r) => r.id)
      if (rateIds.length) setHistoryFor({ position: { name: row.name }, rate: row.rateList.find(Boolean), rateIds, showVor: rateIds.length > 1, key: row.id, row })
    },
  }
  const act = useCallback((name, ...args) => actionsRef.current[name](...args), [])

  // ── Отрисовка ─────────────────────────────────────────────────────────────────────────────────────
  if (loading) return <div className="sp-loading">Загрузка цен работ…</div>
  if (loadError) return <p className="sp-error-text">{loadError}</p>

  const draftList = Object.values(drafts)
  const savingCount = draftList.filter((d) => d.status === 'saving' || d.status === 'queued').length
  const failedCount = draftList.filter((d) => d.status === 'error' || d.status === 'conflict').length
  const selectable = editable && notesOn
  const colCount = 7 + (notesOn ? 2 : 0) + (selectable ? 1 : 0)
  const shownIds = rows.map((r) => r.id)
  const shownSelected = shownIds.filter((id) => selected.has(id)).length
  const setSelectedIds = (ids, on) => setSelected((prev) => {
    const next = new Set(prev)
    for (const id of ids) { if (on) next.add(id); else next.delete(id) }
    return next
  })

  const renderRow = (row) => {
    const note = noteIndex.get(row.key) || null
    return (
      <WorkRow key={row.id} row={row} flash={row.keys.map((k) => flash[k]).find(Boolean) || null} editable={editable} notesOn={notesOn}
        note={note} noteDoc={note?.s3_document_id ? docs.get(note.s3_document_id) || null : null} selectable={selectable} selected={selected.has(row.id)}
        nameOf={nameOf} act={act} />
    )
  }

  return (
    <div className="ui-work sp-panel sp-panel-card wp-panel">
      <input ref={fileInputRef} type="file" accept=".xlsx,.xls" hidden data-wp-file onChange={onImportFile} />
      {missing && (
        <div className="sp-banner is-warn" role="status">
          <IconAlert size={16} />
          <span>Цены работ появятся после обновления базы: на сервере оно ещё не применено. Позиции и объёмы видны, ввода пока нет.</span>
        </div>
      )}
      {!editableProp && !missing && (
        <div className="sp-banner" role="status">
          <IconAlertCircle size={16} />
          <span>Только просмотр: цены работ вводит тот, у кого есть право правки раздела «Тендеры».</span>
        </div>
      )}
      {notice && (
        <div className={`sp-banner${notice.kind === 'info' ? ' is-info' : ' is-warn'}`} role="alert">
          {notice.kind === 'info' ? <IconCheck size={16} /> : <IconAlert size={16} />}<span>{notice.text}</span>
          <button type="button" className="sp-link-btn" onClick={() => setNotice(null)}>Скрыть</button>
        </div>
      )}
      {model.count === 0 && (
        <div className="sp-empty">
          <p>Работ для расценки нет.</p>
          <p className="sp-muted">Во вкладке «ВОР» тендера нет строк с кодом работы («Р»). Загрузите ВОР — работы появятся здесь.</p>
        </div>
      )}

      {model.count > 0 && (
        <>
          <div className="sp-toolbar">
            <label className="ui-search sp-search">
              <IconSearch size={16} />
              <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Поиск по наименованию" aria-label="Поиск по наименованию работы" />
            </label>
            <div className="sp-filter" role="group" aria-label="Показать позиции">
              {[['all', `Все (${counts.all})`], ['unpriced', `Не расценены (${counts.unpriced})`], ['priced', `Расценены (${counts.priced})`]].map(([k, label]) => (
                <button key={k} type="button" className={`sp-filter-btn${filter === k ? ' active' : ''}`} aria-pressed={filter === k} onClick={() => setFilter(k)}>{label}</button>
              ))}
            </div>
            {model.docs.length > 1 && (
              <div className="sp-filter sp-view-mode" role="group" aria-label="Как показать позиции ВОР">
                {[['merged', 'Собранные', 'Одинаковые работы всех ВОР — одной строкой: объём сложен, цена пишется во все ВОР'],
                  ['byVor', 'По ВОРам', 'Работы каждого ВОР — своими строками: цена пишется только в этот ВОР']].map(([k, label, title]) => (
                  <button key={k} type="button" className={`sp-filter-btn${viewMode === k ? ' active' : ''}`} aria-pressed={viewMode === k} title={title}
                    onClick={() => { if (viewMode !== k) { setViewMode(k); setSelected(new Set()) } }}>{label}</button>
                ))}
              </div>
            )}
            <div className="sp-toolbar-right">
              <button type="button" className="btn-secondary" onClick={() => exportExcel()}
                title="Все работы по ВОРам, лист на ВОР; цена собранной работы проставлена во все её ВОР">
                <IconFileSpreadsheet size={16} /> Скачать Excel
              </button>
              <button type="button" className="ui-btn is-icon-only sp-export-unpriced" onClick={() => exportExcel({ onlyUnpriced: true })}
                aria-label="Нерасценённые работы в Excel" title="Excel только с работами без цены, по ВОРам">
                <IconFileSpreadsheet size={16} />
              </button>
            </div>
          </div>

          {/* Строка постоянной высоты под панелью: ВОРы слева, состояние справа — сообщения не сдвигают таблицу под курсором. */}
          <div className="sp-subbar">
            <details className="sp-vors">
              <summary>{summaries.length > 1 ? `ВОРы тендера: ${summaries.length}` : `ВОР «${summaries[0]?.name}»`}</summary>
              <ul>
                {summaries.map((d) => (
                  <li key={d.name}>
                    <div className="sp-vor-line" title="вкладка «ВОР» карточки тендера">
                      <span className="sp-vor-name">ВОР «{d.name}»</span>
                      <span className="sp-vor-count ui-num">расценено {d.priced} из {d.count}</span>
                      <span className="sp-vor-sum ui-num">{formatAmount(d.total)} ₽</span>
                      <span className="sp-vor-actions">
                        <span className="sp-muted">вкладка «ВОР» карточки</span>
                        {editable && (
                          <button type="button" className="sp-link-btn" onClick={() => startImport(d.name)} aria-label={`Загрузить цены из Excel: ВОР «${d.name}»`}>
                            <IconUpload size={14} /> загрузить цены из Excel
                          </button>
                        )}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            </details>
            {editable && (
              <div className="sp-statusbar" role="status" aria-live="polite">
                {selectable && selected.size > 0 ? (
                  <span className="sp-sel-bar">
                    <span>Отмечено: <b className="ui-num">{selected.size}</b></span>
                    <button type="button" className="btn-secondary sp-sel-action" onClick={() => openLinkDialog(allRows.filter((r) => selected.has(r.id)))}>
                      <PaperclipIcon size={16} /> Документ
                    </button>
                    <button type="button" className="sp-link-btn" onClick={() => setSelected(new Set())}>Снять отметку</button>
                  </span>
                ) : failedCount > 0 ? (
                  <span className="sp-save-status is-error"><IconAlertCircle size={16} /> Не сохранено: {failedCount} — нажмите красный значок в строке</span>
                ) : savingCount > 0 ? (
                  <span className="sp-save-status is-saving"><IconClock size={16} /> Сохраняем…</span>
                ) : lastSavedAt ? (
                  <span className="sp-save-status is-ok"><IconCheck size={16} /> Все цены сохранены · {fmtClock(lastSavedAt)}</span>
                ) : null}
              </div>
            )}
          </div>

          <div ref={tableWrapRef} className={`table-container sp-table-wrap${virtual ? ' is-virtual' : ''}`}>
            <table className={`data-table sp-table${notesOn ? ' has-links has-comments' : ''}`} data-wp-table>
              <colgroup>
                {selectable && <col className="sp-c-sel" />}
                <col className="sp-c-num" /><col className="sp-c-name" /><col className="sp-c-unit" /><col className="sp-c-vol" />
                <col className="sp-c-price" /><col className="sp-c-total" />
                {notesOn && <col className="sp-c-doc" />}
                {notesOn && <col className="sp-c-comment" />}
                <col className="sp-c-state" />
              </colgroup>
              <thead>
                <tr>
                  {selectable && (
                    <th className="sp-sel">
                      <SelectBox checked={shownIds.length > 0 && shownSelected === shownIds.length}
                        indeterminate={shownSelected > 0 && shownSelected < shownIds.length} disabled={!shownIds.length}
                        onChange={(on) => setSelectedIds(shownIds, on)} label="Отметить все показанные позиции" />
                    </th>
                  )}
                  <th>№</th>
                  <th>Наименование</th>
                  <th>Ед. изм.</th>
                  <th className="ui-money">Объём</th>
                  <th className="ui-money" title="Цена работы за единицу, с НДС">Цена за ед. с НДС, ₽</th>
                  <th className="ui-money" title="Объём × цена за единицу, с НДС">Итого с НДС, ₽</th>
                  {notesOn && <th title="Ссылка на КП или смету подрядчика, файл">Документ</th>}
                  {notesOn && (
                    <th title={editable ? 'Комментарий к расценке работы: виден всем, кто открывает расценку. Enter — сохранить, Shift+Enter — новая строка, Esc — отменить'
                      : 'Комментарий к расценке работы'}>Комментарий</th>
                  )}
                  <th><span className="ui-sr-only">Состояние</span></th>
                </tr>
              </thead>
              {virtual
                ? <VirtualTableBody rowCount={rows.length} renderRow={(i) => renderRow(rows[i])} colSpan={colCount} scrollRef={tableWrapRef} rowHeight={44} />
                : <tbody>{rows.length ? rows.map(renderRow) : <tr><td colSpan={colCount} className="no-data">Позиций нет</td></tr>}</tbody>}
              <tfoot>
                <tr>
                  <td colSpan={selectable ? 5 : 4}>Итого</td>
                  <td />
                  <td className="ui-money"><b>{formatAmount(grand)}</b></td>
                  {notesOn && <td />}
                  {notesOn && <td />}
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        </>
      )}

      {orphans.length > 0 && (
        <details className="sp-orphans" data-wp-orphans>
          <summary>Нет в ВОР ({orphans.length})</summary>
          <p className="sp-muted">
            Цены, у которых в ВОРах тендера нет работы с таким наименованием и единицей. Сами они не удаляются.
            {editable && <button type="button" className="sp-link-btn" onClick={removeAllOrphans}>Удалить все</button>}
          </p>
          <ul>
            {orphans.map((r) => (
              <li key={r.id}>
                <span>{r.work_name} <span className="sp-muted">· ВОР «{r.estimate_name}»</span></span>
                <span className="sp-muted">{r.unit || ''}</span>
                <span className="ui-num">{formatAmount(exactPrice(r))} ₽ за ед.</span>
                {editable ? (
                  <button type="button" className="sp-icon-btn" aria-label={`Удалить цену: ${r.work_name} (ВОР «${r.estimate_name}»)`} onClick={() => removeOrphan(r)}>
                    <IconTrash size={16} />
                  </button>
                ) : <span />}
              </li>
            ))}
          </ul>
        </details>
      )}

      {importConfig && (
        <Suspense fallback={null}>
          <PriceSheetConfigDialog
            title={`Загрузка цен работ из Excel — «${importConfig.docName}»`}
            config={importConfig}
            onChange={setImportConfig}
            onCancel={() => setImportConfig(null)}
            onConfirm={buildImportReport}
          />
        </Suspense>
      )}
      {importReport && (
        <WorkImportReport report={importReport} busy={importing} onCancel={() => { if (!importing) setImportReport(null) }} onApply={applyImport} />
      )}
      {linkDialog && (
        <SupplyLinkDialog
          mainId={tenderId}
          targets={linkDialog.targets}
          rowCount={linkDialog.rowCount}
          title={linkDialog.title}
          busy={linkBusy}
          error={linkError}
          filesOn
          loadDocs={loadWorkDocs}
          texts={WORK_LINK_TEXTS}
          onSave={saveLink}
          onRemove={removeLink}
          onClose={() => { if (!linkBusy) setLinkDialog(null) }}
        />
      )}
      {conflict && (
        <SupplyConflictDialog
          conflict={{ position: conflict.position, mine: conflict.intent.mode === 'clear' ? null : conflict.intent, current: conflict.current }}
          nameOf={nameOf}
          priceOf={exactPrice}
          totalOf={(r) => r.work_total}
          onClose={() => setConflict(null)}
          onKeepTheirs={() => { setDraft(conflict.key, null); setConflict(null) }}
          onWriteMine={() => { const c = conflict; setConflict(null); runSave(c.key, c.intent) }}
        />
      )}
      {historyFor && (
        <SupplyRateHistory
          mainId={tenderId}
          target={historyFor}
          load={(t) => loadWorkRateHistory(tenderId, t.rateIds)}
          canRestore={editable}
          onClose={() => setHistoryFor(null)}
          onRestore={(v) => {
            const h = historyFor
            setHistoryFor(null)
            // Строка из нескольких ВОР — та же цена всем; одна — как её вводили.
            for (const t of h.row.targets) {
              const intent = h.row.targets.length === 1 && v.input === 'total' && v.total != null && t.volume > 0
                ? { mode: 'total', value: Number(v.total) }
                : { mode: 'unit', value: Number(v.price) }
              runSave(targetKey(t), { ...intent, estimateName: t.estimateName, position: t })
            }
          }}
        />
      )}
    </div>
  )
}

const WORK_LINK_TEXTS = {
  link: 'КП или смета подрядчика — ссылка https://… или сетевой путь \\\\сервер\\папка',
  hint: 'Файл останется у этого тендера: его можно выбрать и у других работ.',
  empty: 'Файлов документов к работам у тендера пока нет.',
  drop: 'или перетащите файл сюда · КП, смета — PDF, Excel, фото; до',
}

function SelectBox({ checked, indeterminate = false, disabled = false, onChange, label }) {
  const ref = useRef(null)
  useEffect(() => { if (ref.current) ref.current.indeterminate = indeterminate }, [indeterminate])
  return (
    <input ref={ref} type="checkbox" className="sp-select" checked={checked} disabled={disabled} aria-label={label} title={label}
      onChange={(e) => onChange(e.target.checked)} />
  )
}

// Строка перерисовывается, только когда меняются её позиции, цены, черновики, подсветка, отметка, комментарий или документ.
const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])
const sameWorkRow = (a, b) => a.row.id === b.row.id && a.row.gi === b.row.gi && a.row.index === b.row.index && sameList(a.row.rateList, b.row.rateList)
  && sameList(a.row.draftList, b.row.draftList) && sameList(a.row.targets, b.row.targets)
  && a.flash === b.flash && a.editable === b.editable && a.notesOn === b.notesOn && a.note === b.note && a.noteDoc === b.noteDoc
  && a.selectable === b.selectable && a.selected === b.selected && a.nameOf === b.nameOf && a.act === b.act

const WorkRow = memo(function WorkRow({ row, flash, editable, notesOn, note, noteDoc, selectable, selected, nameOf, act }) {
  const { view, gi, index } = row
  const label = rowLabel(row)
  const draft = view.draft
  const first = row.targets[0]
  const noVolume = !view.hasVolume
  const vorsTitle = row.targets.map((t) => `${t.estimateName}: ${fmtVolume(t.volume)} ${t.unit || ''}`).join('\n')
  const unit = row.unit || first.unit
  const shownPrice = view.unitPrice
  return (
    <tr
      className={[
        !view.allPriced && 'is-unpriced',
        draft?.status === 'error' && 'is-error',
        draft?.status === 'conflict' && 'is-conflict',
        selected && 'is-selected',
        gi % 2 === 1 && 'is-alt',
      ].filter(Boolean).join(' ')}
    >
      {selectable && (
        <td className="sp-sel" data-label="">
          <SelectBox checked={selected} onChange={() => act('toggleSelect', row.id)} label={`Отметить: ${titleOf(row)} (${label})`} />
        </td>
      )}
      <td className="ui-rownum" data-label="№">{index + 1}</td>
      <td className="sp-name" data-label="Наименование">
        <span className="sp-name-text">{row.name}</span>
        {row.vorTag && <span className="sp-hint sp-vor-tag">ВОР «{row.vorTag}»</span>}
        {view.mixed && !draft && (
          <span className="sp-hint is-warn" title={vorsTitle}>
            в ВОР разные цены: <span className="ui-num">{view.prices.slice(0, 3).map((x) => formatAmount(x)).join(' · ')}</span>
          </span>
        )}
        {view.partial && !view.mixed && !draft && <span className="sp-hint is-warn" title={vorsTitle}>цена не во всех ВОР</span>}
      </td>
      <td data-label="Ед. изм.">{unit || '—'}</td>
      <td className="ui-money" data-label="Объём" title={vorsTitle}>
        {fmtVolume(view.volume)}
        {row.targets.length > 1 && <div className="sp-was">{row.targets.length} ВОР</div>}
      </td>
      <td className="sp-input-cell sp-price-cell" data-label="Цена с НДС, ₽">
        {editable ? (
          <SupplyMoneyCell
            value={shownPrice}
            derived={view.primary === 'total' && shownPrice != null}
            disabled={false}
            cellId={`unit-${gi}`}
            label={`Цена за единицу: ${titleOf(row)} (${label})`}
            placeholder={view.mixed ? 'разные' : '—'}
            title={view.primary === 'total' && shownPrice != null ? 'Посчитано из суммы: сумма ÷ объём' : undefined}
            invalid={draft?.status === 'error' && draft.mode !== 'total'}
            onCommit={(raw) => act('commit', row, 'unit', raw)}
          />
        ) : <span className="wp-money-text ui-num" title={view.mixed ? 'Цены ВОР различаются' : undefined}>{view.mixed ? 'разные' : shownPrice != null ? formatAmount(shownPrice) : '—'}</span>}
      </td>
      <td className="sp-input-cell" data-label="Итого с НДС, ₽">
        {editable ? (
          <SupplyMoneyCell
            value={view.total}
            derived={view.primary === 'unit' && view.pricedCount > 0}
            disabled={noVolume}
            cellId={`total-${gi}`}
            label={`Сумма: ${titleOf(row)} (${label})`}
            placeholder={noVolume ? 'нет объёма' : '—'}
            title={noVolume ? 'Сумму не ввести: в ВОР у работы нет объёма — введите цену за единицу'
              : view.primary === 'unit' && view.pricedCount > 0 ? 'Посчитано из цены: цена × объём' : undefined}
            invalid={draft?.status === 'error' && draft.mode === 'total'}
            onCommit={(raw) => act('commit', row, 'total', raw)}
          />
        ) : <span className="wp-money-text ui-num">{view.total != null ? formatAmount(view.total) : '—'}</span>}
      </td>
      {notesOn && (
        <td className="sp-doc" data-label="Документ">
          <WorkDocCell note={note} file={noteDoc} editable={editable} name={titleOf(row)} label={label} nameOf={nameOf}
            onEdit={() => act('editLink', row)} onOpenFile={(d) => act('openFile', d)} />
        </td>
      )}
      {notesOn && (
        <td className="sp-comment" data-label="Комментарий">
          <WorkCommentCell row={row} note={note} editable={editable} label={label} act={act} />
        </td>
      )}
      <td className="sp-state" data-label="">
        <WorkRowState row={row} flash={flash} editable={editable} nameOf={nameOf} act={act} />
      </td>
    </tr>
  )
}, sameWorkRow)

// Значки состояния — три постоянных места: запись, «объём изменился» / «отменить ввод», история. Галочка стоит, пока цена сохранена.
function WorkRowState({ row, flash, editable, nameOf, act }) {
  const { view } = row
  const draft = view.draft
  const rate = row.rateList.filter(Boolean).sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))[0] || null
  let status = null
  let middle = null
  if (draft?.status === 'saving' || draft?.status === 'queued') {
    status = <span className="sp-st is-saving" role="img" aria-label="Сохраняется" title="Сохраняется"><IconClock size={16} /></span>
  } else if (draft?.status === 'conflict') {
    status = (
      <button type="button" className="sp-icon-btn is-warn" onClick={() => act('conflict', row)} aria-label="Цену изменил другой пользователь — выбрать значение" title="Цену изменил другой пользователь — выбрать значение">
        <IconAlert size={16} />
      </button>
    )
  } else if (draft?.status === 'error') {
    // Повторить можно всё, кроме отказа проверки (значение надо поменять): нет права, сессия, сеть — и значение не теряется.
    const canRetry = draft.kind !== 'invalid'
    status = canRetry
      ? (
        <button type="button" className="sp-icon-btn is-error" onClick={() => act('retry', row)} aria-label={`Не сохранено: ${draft.message}. Повторить`} title={`Не сохранено: ${draft.message}. Нажмите, чтобы повторить`}>
          <IconAlertCircle size={16} />
        </button>
      )
      : <span className="sp-st is-error" role="img" title={draft.message} aria-label={`Не сохранено: ${draft.message}`}><IconAlertCircle size={16} /></span>
    middle = <button type="button" className="sp-icon-btn" onClick={() => act('discard', row)} aria-label="Отменить ввод" title="Отменить ввод">×</button>
  } else if (rate) {
    const who = nameOf(rate.updated_by)
    const text = `Сохранено${rate.updated_at ? ` ${fmtTime(rate.updated_at)}` : ''}${who ? `, ${who}` : ''}`
    status = <span className={`sp-st is-saved${flash ? ' is-fresh' : ''}`} role="img" aria-label={text} title={text}><IconCheck size={16} /></span>
  }
  if (view.volumeChanged && !draft) {
    const text = 'Объём изменился. Цена за единицу та же, сумма пересчитана'
    middle = editable
      ? <button type="button" className="sp-icon-btn is-warn" onClick={() => act('acceptVolume', row)} aria-label={`${text}. Принять`} title={`${text}. Нажмите, чтобы принять`}><IconAlert size={16} /></button>
      : <span className="sp-st is-warn" role="img" title={text} aria-label={text}><IconAlert size={16} /></span>
  }
  const history = (rate || draft?.status === 'conflict') && (
    <button type="button" className="sp-icon-btn" onClick={() => act('history', row)} aria-label={`История цены: ${titleOf(row)}`} title="История цены">
      <IconHistory size={16} />
    </button>
  )
  return (
    <div className="sp-state-inner">
      <span className="sp-slot">{status}</span>
      <span className="sp-slot">{middle}</span>
      <span className="sp-slot">{history}</span>
    </div>
  )
}

// Документ позиции: ссылка — «Открыть» (адрес http(s), новая вкладка) или «Скопировать» (сетевой путь); файл — скрепка и имя,
// скачивается. Правка — карандаш; нет — «+ документ» у того, у кого есть право правки, иначе «—».
function WorkDocCell({ note, file, editable, name, label, nameOf, onEdit, onOpenFile }) {
  const [copied, setCopied] = useState(false)
  const has = note && (note.url || note.s3_document_id)
  if (!has) {
    return editable
      ? <button type="button" className="tp-add-link" onClick={onEdit} title="Прикрепить документ: ссылку или файл" aria-label={`Прикрепить документ: ${name} (${label})`}>+ документ</button>
      : <span className="sp-muted">—</span>
  }
  const who = nameOf(note.updated_by)
  const stamp = `${note.updated_at ? ` · ${fmtTime(note.updated_at)}` : ''}${who ? `, ${who}` : ''}`
  const edit = editable && (
    <button type="button" className="sp-icon-btn sp-doc-edit" onClick={onEdit} title="Изменить документ" aria-label={`Изменить документ: ${name} (${label})`}>
      <IconPencil size={14} />
    </button>
  )
  if (note.s3_document_id) {
    const fileName = file?.file_name || 'файл'
    return (
      <span className="sp-doc-cell">
        <button type="button" className="link sp-doc-copy sp-doc-file" disabled={!file?.s3_key} onClick={() => onOpenFile(file)}
          title={`${fileName}${stamp}`} aria-label={`Скачать файл документа «${fileName}» к «${name}»`}>
          <PaperclipIcon size={14} /><span className="sp-doc-file-name">{fileName}</span>
        </button>
        {edit}
      </span>
    )
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(note.url)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch { /* без доступа к буферу — путь виден в подсказке */ }
  }
  return (
    <span className="sp-doc-cell">
      {isWebLink(note.url)
        ? <a href={note.url} target="_blank" rel="noopener noreferrer" className="link" title={`${note.url}${stamp}`} aria-label={`Открыть документ к «${name}»`}>Открыть</a>
        : <button type="button" className="link sp-doc-copy" onClick={copy} title={`${note.url}${stamp} — сетевой путь, нажмите, чтобы скопировать`}
          aria-label={`Скопировать путь к документу «${name}»`}>{copied ? 'Скопировано' : 'Скопировать'}</button>}
      {edit}
    </span>
  )
}

// Комментарий позиции: поле прямо в строке. Сохраняется при уходе из поля и по Enter (следом — поле строки ниже; Shift+Enter —
// новая строка), Esc отменяет правку. Не сохранилось — текст остаётся в поле с красной рамкой, повтор — при следующем уходе из поля.
// Коллега успел написать своё, пока вы писали, — сохраняются оба текста. Без права правки — просто текст.
function WorkCommentCell({ row, note, editable, label, act }) {
  const value = note?.comment || ''
  const [focused, setFocused] = useState(false)
  const [draft, setDraft] = useState('')
  const [unsaved, setUnsaved] = useState(null)
  const [status, setStatus] = useState(null) // null | 'saving' | 'merged' | { error }
  const seen = useRef('')
  const live = useRef({ draft: '', dirty: false })
  const cancel = useRef(false)
  const rowRef = useRef(row)
  rowRef.current = row
  const actRef = useRef(act)
  actRef.current = act

  const save = async (text) => {
    setUnsaved(text)
    setStatus('saving')
    const res = await actRef.current('saveComment', rowRef.current, { seen: seen.current, text })
    if (res.ok) {
      setUnsaved(null)
      setStatus(res.text !== text.trim() ? 'merged' : null)
    } else {
      setStatus({ error: res.message })
    }
  }
  // Строка ушла из таблицы (прокрутка длинного списка) с набранным текстом — сохранить.
  useEffect(() => () => {
    if (live.current.dirty) actRef.current('saveComment', rowRef.current, { seen: seen.current, text: live.current.draft })
  }, [])

  if (!editable) {
    return value ? <div className="sp-comment-text" title={value}>{value}</div> : <span className="sp-muted">—</span>
  }
  const shown = focused ? draft : (unsaved ?? value)
  const error = status?.error || ''
  return (
    <>
      <textarea
        className={`sp-comment-input${error ? ' is-invalid' : ''}`}
        rows={1}
        maxLength={WORK_COMMENT_MAX}
        value={shown}
        readOnly={status === 'saving'}
        placeholder="—"
        aria-label={`Комментарий: ${titleOf(row)} (${label})`}
        aria-invalid={error ? true : undefined}
        title={error ? `Не сохранено: ${error}` : undefined}
        data-sp-cell={`comment-${row.gi}`}
        onFocus={() => {
          if (unsaved == null) seen.current = value
          if (status === 'merged') setStatus(null)
          const text = unsaved ?? value
          live.current = { draft: text, dirty: false }
          setDraft(text)
          setFocused(true)
        }}
        onChange={(e) => {
          live.current = { draft: e.target.value, dirty: true }
          setDraft(e.target.value)
        }}
        onBlur={() => {
          setFocused(false)
          const text = live.current.draft
          live.current = { draft: '', dirty: false }
          if (cancel.current) {
            cancel.current = false
            setUnsaved(null)
            setStatus(null)
            return
          }
          if (text.trim() === value.trim()) {
            if (unsaved != null) { setUnsaved(null); setStatus(null) }
            return
          }
          save(text)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            cancel.current = true
            e.currentTarget.blur()
          } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            const el = e.currentTarget
            el.blur()
            const next = el.closest('table')?.querySelector(`[data-sp-cell="comment-${row.gi + 1}"]`)
            if (next && !next.readOnly) requestAnimationFrame(() => next.focus())
          }
        }}
      />
      {status === 'saving' && <span className="sp-comment-note">Сохраняем…</span>}
      {error && <span className="sp-comment-note is-error">Не сохранено: {error}</span>}
      {status === 'merged' && <span className="sp-comment-note is-warn">Коллега изменил комментарий, пока вы писали: сохранены оба текста</span>}
    </>
  )
}
