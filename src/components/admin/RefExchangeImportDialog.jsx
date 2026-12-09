import { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { saveAs } from 'file-saver'
import { applyImport, attachImportFile, loadRefContext } from '../../services/refExchange'
import { REF_ACCEPT, parseRefWorkbook } from '../../utils/refExchange/parse'
import { ROW_STATUS_LABEL, planRefImport, summaryText } from '../../utils/refExchange/plan'
import { tenderText } from '../../utils/refExchange/refs'
import { REF_SCHEMAS, REF_ROWS_MAX } from '../../utils/refExchange/schemas'
import { bookToBytes, buildReportBook, reportFileName } from '../../utils/refExchange/workbook'
import { groupInt } from '../../utils/refExchange/normalize'
import { createAttemptStore, fingerprintOf } from '../../utils/refExchange/attempts'
import { isDefiniteApplyFailure } from '../../utils/refExchange/errors'
import { findRecentImport, importSummary } from '../../utils/refExchange/journal'
import { ruDateTime } from '../../utils/signalPathRow'
import './RefExchangeTab.css'

// «Обмен справочников» → «Загрузить…»: файл → разбор → итог → сопоставление ссылок → таблица строк со статусом и причиной →
// «Скачать отчёт» → «Записать». Вся логика (разбор, план, p_rows) — src/utils/refExchange/*; запросы — services/refExchange.js.
// Окно рисуется в <body> (оно выше таблиц и обрезок вкладки). Записать можно, только если в файле нет ошибок и значений без
// сопоставления («всё или ничего»); исключить можно строку с несопоставленной ссылкой («не загружать») и похожую («не добавлять»).

const PARSE_MAX_BYTES = 30 * 1024 * 1024
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const ROWS_STEP = 200
const FILTERS = [['all', 'Все'], ['error', 'Ошибки'], ['new', 'Новые'], ['update', 'Изменятся'], ['same', 'Без изменений'], ['excluded', 'Исключены'], ['similar', 'Похожие']]
const STATUS_TONE = { new: 'is-ok', update: 'is-info', same: '', error: 'is-bad', excluded: 'is-warn' }
const TITLE_KEY = { kp_rates: 'item_name', supply_rates: 'item_name', counterparties: 'name', objects: 'name' }

const lowRu = (s) => String(s ?? '').toLowerCase().replace(/ё/g, 'е')

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled):not([type=hidden]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

// Окно поверх страницы, в <body>: Escape закрывает (пока не идёт запрос; в непустом поле поиска Escape очищает поле — окно остаётся),
// Tab ходит по кругу внутри окна, после закрытия фокус возвращается на кнопку, которой окно открыли; прокрутка страницы под ним выключена.
export function RxModal({ title, onClose, busy = false, wide = false, footer = null, opener = null, children }) {
  const titleId = useId()
  const ref = useRef(null)
  const openerRef = useRef(opener || (typeof document !== 'undefined' ? document.activeElement : null))
  useEffect(() => {
    const node = ref.current
    const back = openerRef.current
    node?.focus({ preventScroll: true })
    // Окно убрано из страницы (а не просто перемонтировано, как в StrictMode) — фокус возвращается на кнопку-открыватель.
    return () => { setTimeout(() => { if (!node?.isConnected && back?.isConnected) back.focus() }, 0) }
  }, [])
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') {
        const t = e.target
        if (t instanceof Element && t.matches('input[type=search]') && t.value !== '') return
        if (busy) return
        e.stopPropagation()
        onClose()
        return
      }
      if (e.key !== 'Tab' || !ref.current) return
      const items = [...ref.current.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement)
      if (!items.length) { e.preventDefault(); return }
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      const inside = ref.current.contains(active)
      if (!inside) { e.preventDefault(); first.focus() }
      else if (e.shiftKey && (active === first || active === ref.current)) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [busy, onClose])
  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [])
  return createPortal(
    <div className="rx-overlay">
      <div className={`rx-dialog${wide ? ' is-wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} ref={ref} tabIndex={-1}>
        <div className="rx-dialog-head">
          <h3 id={titleId}>{title}</h3>
          <button type="button" className="rx-close" onClick={onClose} disabled={busy} aria-label="Закрыть">×</button>
        </div>
        <div className="rx-dialog-body">{children}</div>
        {footer && <div className="rx-dialog-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  )
}

// ── Сопоставление ─────────────────────────────────────────────────────────────────────────────────────
const cpLabel = (c) => `${c.name}${c.inn ? ` (ИНН ${c.inn})` : ''}`
// Записи портала по виду ссылки (для поиска в окне сопоставления): удалённые подрядчики и тендеры не предлагаются.
function refItems(refs) {
  return {
    counterparty: (refs.counterparties || []).filter((c) => !c.deleted_at).map((c) => ({ id: c.id, label: cpLabel(c) })),
    object: (refs.objects || []).map((o) => ({ id: o.id, label: o.name })),
    tender: (refs.tenders || []).filter((t) => !t.deleted_at)
      .map((t) => ({ id: t.id, label: `${tenderText(t)}${t.public_tender_number && t.work_description ? ` · ${t.work_description}` : ''}` })),
    workType: (refs.workTypes || []).map((w) => ({ id: w.id ?? w.name, label: w.name })),
  }
}
const choiceValue = (choice) => (!choice ? '' : choice.exclude ? 'exclude' : choice.text ? 'text' : `id:${choice.id}`)

// Одно значение из файла: что это, сколько строк, выбор записи портала (подходящие + поиск по справочнику),
// «оставить текстом» (цены СУ-10) и «не загружать все такие строки».
function MapRow({ group, items, selected, locked, onChoose }) {
  const [query, setQuery] = useState('')
  const found = useMemo(() => {
    const q = lowRu(query).trim()
    if (q.length < 2) return []
    return (items[group.type] || []).filter((it) => lowRu(it.label).includes(q)).slice(0, 30)
  }, [query, items, group.type])
  const candidateIds = new Set(group.candidates.map((c) => c.id))
  const extra = found.filter((it) => !candidateIds.has(it.id))
  // Выбранная запись, которой нет ни среди подходящих, ни в поиске, остаётся в списке (иначе select покажет пустое значение).
  const chosenId = selected?.id
  const chosenItem = chosenId != null && !candidateIds.has(chosenId) && !extra.some((it) => it.id === chosenId)
    ? (items[group.type] || []).find((it) => it.id === chosenId) : null
  const value = choiceValue(selected)
  const onSelect = (e) => {
    const v = e.target.value
    if (!v) onChoose(group.key, null)
    else if (v === 'exclude') onChoose(group.key, { exclude: true })
    else if (v === 'text') onChoose(group.key, { text: true })
    else {
      const id = v.slice(3)
      const all = [...group.candidates, ...extra, ...(chosenItem ? [chosenItem] : [])]
      const hit = all.find((it) => String(it.id) === id)
      onChoose(group.key, { id: hit ? hit.id : id })
    }
  }
  return (
    <li className={`rx-map${group.open ? ' is-open' : ''}`} data-map={group.key}>
      <div className="rx-map-what">
        <span className="rx-map-text">{group.typeLabel}: «{group.text}»{group.inn ? ` · ИНН ${group.inn}` : ''}</span>
        <span className="rx-map-meta">{group.reason} · строк: {group.rowNos.length}</span>
      </div>
      <div className="rx-map-pick">
        <input
          className="rx-input" type="search" value={query} onChange={(e) => setQuery(e.target.value)}
          placeholder="Найти запись в портале (от 2 знаков)" aria-label={`Найти запись для «${group.text}»`} disabled={locked}
        />
        <select className="rx-select" value={value} onChange={onSelect} disabled={locked} aria-label={`Запись портала для «${group.text}»`}>
          <option value="">— выберите —</option>
          {group.candidates.length > 0 && (
            <optgroup label="Подходящие">
              {group.candidates.map((c) => <option key={c.id} value={`id:${c.id}`}>{c.label}</option>)}
            </optgroup>
          )}
          {extra.length > 0 && (
            <optgroup label="Найдено в портале">
              {extra.map((c) => <option key={c.id} value={`id:${c.id}`}>{c.label}</option>)}
            </optgroup>
          )}
          {chosenItem && <option value={`id:${chosenItem.id}`}>{chosenItem.label}</option>}
          {group.allowText && <option value="text">Оставить текстом, как в файле</option>}
          <option value="exclude">Не загружать строки с этим значением</option>
        </select>
      </div>
    </li>
  )
}

// ── Строки ────────────────────────────────────────────────────────────────────────────────────────────
function RowReason({ row }) {
  if (row.status === 'error') return <span className="rx-reason is-bad">{row.reason}</span>
  if (row.status === 'update' && row.changes.length) {
    return (
      <ul className="rx-changes">
        {row.changes.map((c) => (
          <li key={c.key}>
            <b>{c.header}</b>: <span className="rx-from">{c.before || '—'}</span> → {c.after || '—'}
          </li>
        ))}
      </ul>
    )
  }
  if (row.status === 'new') {
    return (
      <span className="rx-reason">
        {row.similar ? row.reason : 'Новая запись'}
        {row.pending.length > 0 && ' · ждёт сопоставления значений'}
      </span>
    )
  }
  if (row.status === 'same') return <span className="rx-reason">Совпадает с записью в портале</span>
  if (row.status === 'update') return <span className="rx-reason">{row.pending.length ? 'Ждёт сопоставления значений' : 'Изменится'}</span>
  return <span className="rx-reason">{row.reason}</span>
}

function WarningBlock({ warning }) {
  const items = warning.items || []
  return (
    <div className={warning.level === 'info' ? 'rx-info' : 'rx-warn'} role="note" data-warning={warning.code}>
      <p style={{ margin: 0 }}>{warning.text}</p>
      {items.length > 0 && (
        <ul>
          {items.slice(0, 8).map((it) => (
            <li key={`${it.rowNo}-${it.code || ''}`}>
              Строка {it.rowNo}: {it.name}
              {it.inn ? ` (ИНН ${it.inn})` : ''}
              {it.accounts != null ? `, учёток: ${it.accounts}` : ''}
              {it.tenders != null ? `, тендеров: ${it.tenders}` : ''}
            </li>
          ))}
          {items.length > 8 && <li>и ещё {items.length - 8}</li>}
        </ul>
      )}
    </div>
  )
}

// Окно загрузки справочника. onImported({ import_id, added, updated, unchanged, fileSaved }) — после записи и сохранения файла книги;
// onLegacy() — сервер ответил, что функций обмена нет (прежний портал); onCheckJournal() — перечитать первую страницу журнала и вернуть её
// строки (перед повтором записи после обрыва связи); attempts — хранилище номеров попыток записи (utils/refExchange/attempts.js) выше окна;
// opener — кнопка, которой окно открыли (фокус вернётся на неё).
// Запись — одной попыткой с operation_id (p_file.operation_id): после обрыва связи или любого неокончательного ответа повтор идёт с тем же
// номером, пока план тот же (и после закрытия окна — номер лежит в attempts), — сервер на повтор отвечает прежним ответом и вторую
// загрузку не пишет. Окончательный отказ функции (строка, stale, права…) номер сбрасывает.
export default function RefExchangeImportDialog({ kind, attempts = null, opener = null, onClose, onImported, onLegacy, onCheckJournal }) {
  const schema = REF_SCHEMAS[kind]
  const [ctx, setCtx] = useState({ status: 'loading' })
  const [ctxToken, setCtxToken] = useState(0)
  const [phase, setPhase] = useState('pick') // pick | reading | review | saving | done
  // Файл хранится вместе с разобранной книгой: имя и книга для плана, журнала и хранилища берутся отсюда, а не из «последнего выбранного».
  const [book, setBook] = useState(null) // { file, parsed }
  const [parseError, setParseError] = useState(null) // { text, items }
  const [mappings, setMappings] = useState({})
  const [excluded, setExcluded] = useState([])
  const [skipSimilar, setSkipSimilar] = useState([])
  const [filter, setFilter] = useState(null)
  const [shown, setShown] = useState(ROWS_STEP)
  const [saveError, setSaveError] = useState(null) // { text, kind, fileRow }
  const [reportError, setReportError] = useState('')
  const [result, setResult] = useState(null)
  const [over, setOver] = useState(false)
  const [closeAsk, setCloseAsk] = useState(null) // 'unknown' | 'preview'
  const [checking, setChecking] = useState(false)
  const [journalHit, setJournalHit] = useState(null)
  const fileInput = useRef(null)
  const reading = useRef(false)
  const readSeq = useRef(0)
  const fallbackAttempts = useRef(null)
  const attemptStore = attempts || (fallbackAttempts.current ||= createAttemptStore())
  const parsed = book?.parsed || null
  const fileName = book?.file.name || ''
  const saving = phase === 'saving'
  const busy = phase === 'reading' || saving || (phase === 'done' && result?.fileState === 'pending')

  // Закрыли окно во время чтения — результат чтения отбрасывается.
  useEffect(() => () => { readSeq.current += 1 }, [])

  // Данные для предпросмотра: текущие строки справочника и справочники ссылок (и число учёток для предупреждения о ЧС).
  useEffect(() => {
    let alive = true
    setCtx({ status: 'loading' })
    loadRefContext(kind)
      .then((c) => { if (alive) setCtx({ status: 'ready', ...c }) })
      .catch((e) => { if (alive) setCtx({ status: 'error', error: e?.message || String(e) }) })
    return () => { alive = false }
  }, [kind, ctxToken])

  // План пересчитывается при каждом флажке и выборе — на больших файлах это ощутимо: ввод и отметки отзываются сразу, план догоняет
  // отложенно (useDeferredValue); пока он не догнал, «Записать» недоступна (запись шла бы по плану без последней отметки).
  const choices = useMemo(() => ({ mappings, excluded, skipSimilar }), [mappings, excluded, skipSimilar])
  const deferredChoices = useDeferredValue(choices)
  const planPending = deferredChoices !== choices
  const plan = useMemo(() => {
    if (!parsed || ctx.status !== 'ready') return null
    return planRefImport({
      kind, parsed, current: ctx.current, refs: ctx.refs, accountCounts: ctx.accountCounts, fileName, choices: deferredChoices,
    })
  }, [kind, parsed, ctx, fileName, deferredChoices])
  const items = useMemo(() => (ctx.status === 'ready' ? refItems(ctx.refs) : {}), [ctx])
  const canSave = !!plan?.canApply && !planPending && phase === 'review'

  // Файл принимается, только пока другой не читается; чтения нумеруются: устаревший результат (закрыли окно, выбрали заново) отбрасывается.
  const readFile = useCallback(async (f) => {
    if (!f || reading.current) return
    reading.current = true
    readSeq.current += 1
    const seq = readSeq.current
    setParseError(null)
    setSaveError(null)
    setJournalHit(null)
    if (f.size > PARSE_MAX_BYTES) {
      reading.current = false
      setParseError({ text: 'Файл больше 30 МБ — разделите его.', items: [] })
      return
    }
    setPhase('reading')
    try {
      const XLSX = await import('xlsx')
      const bytes = new Uint8Array(await f.arrayBuffer())
      const res = parseRefWorkbook(XLSX, bytes, f.name, kind)
      if (seq !== readSeq.current) return
      if (!res.ok) {
        setParseError({ text: res.error.message, items: (res.headerErrors || []).map((e) => `${e.message[0].toUpperCase()}${e.message.slice(1)}.`) })
        setPhase('pick')
        return
      }
      setBook({ file: f, parsed: res })
      setMappings({})
      setExcluded([])
      setSkipSimilar([])
      setFilter(null)
      setShown(ROWS_STEP)
      setPhase('review')
    } catch (e) {
      if (seq !== readSeq.current) return
      console.error('Обмен справочников: файл не прочитан', e)
      setParseError({ text: 'Файл не читается — это точно книга Excel (.xlsx) или CSV?', items: [] })
      setPhase('pick')
    } finally {
      if (seq === readSeq.current) reading.current = false
    }
  }, [kind])

  const resetFile = () => {
    readSeq.current += 1
    reading.current = false
    setBook(null)
    setParseError(null)
    setSaveError(null)
    setJournalHit(null)
    setCloseAsk(null)
    setPhase('pick')
    if (fileInput.current) fileInput.current.value = ''
  }

  const choose = (key, choice) => setMappings((m) => {
    const next = { ...m }
    if (choice) next[key] = choice
    else delete next[key]
    return next
  })
  const toggle = (setter) => (rowNo) => setter((list) => (list.includes(rowNo) ? list.filter((n) => n !== rowNo) : [...list, rowNo]))

  const downloadReport = async () => {
    setReportError('')
    try {
      const XLSX = await import('xlsx')
      const bytes = bookToBytes(XLSX, buildReportBook(XLSX, plan))
      saveAs(new Blob([bytes], { type: XLSX_MIME }), reportFileName(kind, fileName))
    } catch (e) {
      setReportError(`Отчёт не собран: ${e?.message || e}`)
    }
  }

  // Исход записи неизвестен (обрыв связи, 5xx шлюза, незнакомый ответ): запись могла пройти. Номер попытки лежит в attempts.
  const unknownOutcome = !!saveError && !isDefiniteApplyFailure(saveError.kind)

  const save = async () => {
    if (!canSave || !book) return
    const { file } = book
    setSaveError(null)
    setJournalHit(null)
    setCloseAsk(null)
    setPhase('saving')
    // p_rows собираются здесь, а не при каждом пересчёте плана. Номер попытки привязан к содержимому запроса (отпечаток): тот же запрос —
    // тот же номер (и после закрытия окна), изменённый план — новая попытка.
    const { payload } = plan
    const key = fingerprintOf(payload.rpcArgs)
    const operationId = attemptStore.idFor(key)
    let res
    try {
      res = await applyImport(payload, operationId)
      attemptStore.forget(key)
    } catch (e) {
      // Окончательный ответ функции — попытка закончена; всё прочее (обрыв, 5xx шлюза, незнакомая ошибка) — исход неизвестен, номер остаётся.
      if (isDefiniteApplyFailure(e.kind)) attemptStore.forget(key)
      setPhase('review')
      setSaveError({ text: e.message || String(e), kind: e.kind || 'other', fileRow: e.fileRow ?? null })
      if (e.legacy) onLegacy?.()
      return
    }
    setResult({
      importId: res.import_id, added: res.added ?? 0, updated: res.updated ?? 0, unchanged: res.unchanged ?? 0, fileState: 'pending', fileError: '',
    })
    setPhase('done')
    // Книга — в журнал: не сохранилась — загрузка остаётся, в журнале пометка «файл не сохранён».
    const att = await attachImportFile(res.import_id, file)
    setResult((r) => ({ ...r, fileState: att.ok ? 'ok' : 'failed', fileError: att.error || '' }))
    onImported?.({ import_id: res.import_id, added: res.added, updated: res.updated, unchanged: res.unchanged, fileSaved: att.ok })
  }

  // «Проверить журнал и повторить»: сначала перечитываем журнал; есть загрузка того же вида и с тем же именем файла за последние 15 минут —
  // показываем её итоги и спрашиваем, повторять ли; нет — повторяем сразу (с тем же номером попытки).
  const checkAndRetry = async () => {
    setChecking(true)
    let rows = []
    try { rows = (await onCheckJournal?.()) || [] } catch { rows = [] }
    setChecking(false)
    const hit = findRecentImport(rows, { kind, fileName })
    if (hit) setJournalHit(hit)
    else save()
  }

  // Закрытие окна (кнопка, «×», Esc): после неизвестного исхода записи и на этапе предпросмотра — с вопросом.
  const requestClose = () => {
    if (busy) return
    if (closeAsk) { setCloseAsk(null); return }
    if (phase === 'review' && unknownOutcome) setCloseAsk('unknown')
    else if (phase === 'review' && plan) setCloseAsk('preview')
    else onClose()
  }

  const activeFilter = filter ?? (plan?.summary.error ? 'error' : 'all')
  const filtered = useMemo(() => {
    const rows = plan?.rows || []
    if (activeFilter === 'all') return rows
    if (activeFilter === 'similar') return rows.filter((r) => r.similar)
    return rows.filter((r) => r.status === activeFilter)
  }, [plan, activeFilter])
  const filterCount = (key) => {
    if (!plan) return 0
    const s = plan.summary
    return key === 'all' ? s.total : key === 'similar' ? s.similar : s[key]
  }

  const footer = closeAsk ? (
    <div className="rx-confirm" role="alert" data-testid="rx-close-ask">
      <p className="rx-confirm-text">
        {closeAsk === 'unknown'
          ? 'Неизвестно, записалась ли загрузка — закрыть? Загрузка могла записаться: проверьте журнал. Если снова откроете окно с тем же файлом и тем же выбором, повтор уйдёт с тем же номером попытки.'
          : 'Закрыть окно? Выбор значений и отметки в этой загрузке не сохранятся.'}
      </p>
      <div className="rx-foot-group">
        <button type="button" className="rx-btn" autoFocus onClick={() => setCloseAsk(null)}>Остаться</button>
        <button type="button" className="rx-btn rx-btn-primary" onClick={onClose}>Закрыть окно</button>
      </div>
    </div>
  ) : (
    <>
      <div className="rx-foot-group">
        {phase === 'review' && (
          <button type="button" className="rx-btn" onClick={downloadReport} disabled={!plan}>Скачать отчёт</button>
        )}
      </div>
      <div className="rx-foot-group">
        {phase === 'done' ? (
          <button type="button" className="rx-btn rx-btn-primary" onClick={onClose} disabled={busy}>Готово</button>
        ) : (
          <>
            <button type="button" className="rx-btn" onClick={requestClose} disabled={busy}>Закрыть</button>
            {phase !== 'pick' && phase !== 'reading' && (
              <button
                type="button" className="rx-btn rx-btn-primary" onClick={save} disabled={!canSave}
                title={plan && !plan.canApply ? `Записать нельзя: ${plan.blockers.join('; ')}` : undefined}
              >
                {saving ? 'Записываем…' : 'Записать'}
              </button>
            )}
          </>
        )}
      </div>
    </>
  )

  return (
    <RxModal title={`Загрузка: ${schema.title}`} onClose={requestClose} busy={busy} wide footer={footer} opener={opener}>
      {ctx.status === 'error' && (
        <div className="rx-error" role="alert">
          {ctx.error}{' '}
          <button type="button" className="rx-link" onClick={() => setCtxToken((t) => t + 1)}>Повторить</button>
        </div>
      )}

      {(phase === 'pick' || phase === 'reading') && (
        <div className="rx-pick">
          <div
            className={`rx-drop${over ? ' is-over' : ''}`}
            onDragOver={(e) => { e.preventDefault(); setOver(true) }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => { e.preventDefault(); setOver(false); readFile(e.dataTransfer.files?.[0]) }}
          >
            <p className="rx-note">
              Выберите книгу Excel: выгрузку этого справочника или таблицу, заполненную по шаблону (не больше {groupInt(REF_ROWS_MAX)} строк).
              Портал добавляет и обновляет записи, ничего не удаляет; записать можно, только если в файле нет ошибок.
            </p>
            <label className="rx-btn rx-btn-primary">
              {phase === 'reading' ? 'Читаем файл…' : 'Выбрать файл'}
              <input
                ref={fileInput} className="rx-file-input" type="file" accept={REF_ACCEPT} disabled={phase === 'reading'}
                aria-label="Файл книги" onChange={(e) => readFile(e.target.files?.[0])}
              />
            </label>
          </div>
          {parseError && (
            <div className="rx-error" role="alert">
              <div>{parseError.text}</div>
              {parseError.items.length > 0 && <ul>{parseError.items.map((t, i) => <li key={i}>{t}</li>)}</ul>}
            </div>
          )}
          {ctx.status === 'loading' && <p className="rx-muted">Читаем справочники портала…</p>}
        </div>
      )}

      {(phase === 'review' || saving) && parsed && (
        <>
          <div className="rx-file-line">
            <span>Файл: <span className="rx-file-name" data-testid="rx-file-name">{fileName}</span></span>
            <span>лист «{parsed.sheetName}»</span>
            <span>строк: {groupInt(parsed.total)}</span>
            <button type="button" className="rx-btn" onClick={resetFile} disabled={saving}>Выбрать другой файл</button>
          </div>

          {ctx.status === 'loading' && <p className="rx-muted" role="status">Читаем справочники портала…</p>}

          {plan && (
            <>
              <p className="rx-summary" data-testid="rx-summary">{summaryText(plan.summary)}</p>
              {!plan.canApply && (
                <p className="rx-blockers" role="status" data-testid="rx-blockers">Записать нельзя: {plan.blockers.join('; ')}.</p>
              )}
              {plan.warnings.map((w) => <WarningBlock key={w.code} warning={w} />)}

              {plan.unmatched.length > 0 && (
                <section className="rx-section" aria-label="Сопоставление значений">
                  <h4>Сопоставить значения из файла ({plan.unmatched.filter((g) => g.open).length} из {plan.unmatched.length} ждут выбора)</h4>
                  <p className="rx-hint">Выбор записи портала применяется ко всем строкам файла с этим значением.</p>
                  <ul className="rx-maps">
                    {plan.unmatched.map((g) => <MapRow key={g.key} group={g} items={items} selected={mappings[g.key] || null} locked={saving} onChoose={choose} />)}
                  </ul>
                </section>
              )}

              <section className="rx-section" aria-label="Строки файла">
                <div className="rx-filters" role="group" aria-label="Показать строки">
                  {FILTERS.map(([key, label]) => (
                    <button
                      key={key} type="button" className="rx-filter" aria-pressed={activeFilter === key}
                      onClick={() => { setFilter(key); setShown(ROWS_STEP) }}
                    >
                      {label} ({filterCount(key)})
                    </button>
                  ))}
                </div>
                <div className="rx-table-wrap">
                  <table className="rx-table rx-rows-table">
                    <thead>
                      <tr>
                        <th className="rx-col-row">Строка</th>
                        <th className="rx-col-status">Статус</th>
                        <th>Запись</th>
                        <th>Что произойдёт</th>
                        <th className="rx-col-act">Действие</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filtered.slice(0, shown).map((r) => (
                        <tr key={r.rowNo} data-row={r.rowNo} data-status={r.status} className={r.status === 'error' ? 'is-error' : r.status === 'excluded' ? 'is-excluded' : ''}>
                          <td data-label="Строка" className="rx-num">{r.rowNo}</td>
                          <td data-label="Статус"><span className={`rx-chip ${STATUS_TONE[r.status]}`}>{ROW_STATUS_LABEL[r.status]}</span></td>
                          <td data-label="Запись">{r.cells[TITLE_KEY[kind]] || '—'}</td>
                          <td data-label="Что произойдёт"><RowReason row={r} /></td>
                          <td data-label="Действие">
                            {r.canExclude && (
                              <label className="rx-check">
                                <input type="checkbox" checked={excluded.includes(r.rowNo)} disabled={saving} onChange={() => toggle(setExcluded)(r.rowNo)} />
                                <span>не загружать</span>
                              </label>
                            )}
                            {r.canSkipSimilar && (
                              <label className="rx-check">
                                <input type="checkbox" checked={skipSimilar.includes(r.rowNo)} disabled={saving} onChange={() => toggle(setSkipSimilar)(r.rowNo)} />
                                <span>не добавлять</span>
                              </label>
                            )}
                          </td>
                        </tr>
                      ))}
                      {filtered.length === 0 && (
                        <tr><td colSpan={5} className="rx-muted">Строк с таким статусом нет.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
                {filtered.length > shown && (
                  <button type="button" className="rx-btn rx-more" onClick={() => setShown((n) => n + ROWS_STEP)}>
                    Показать ещё (осталось {groupInt(filtered.length - shown)})
                  </button>
                )}
                <p className="rx-hint">Перед записью можно скачать отчёт: строки файла со статусом и причиной — исправьте ошибки в нём и загрузите снова.</p>
              </section>
            </>
          )}

          {reportError && <p className="rx-error" role="alert">{reportError}</p>}
          {saveError && (
            <div className="rx-error" role="alert" data-testid="rx-save-error">
              {saveError.text}
              {unknownOutcome && (
                <>
                  {' '}
                  <button type="button" className="rx-link" disabled={saving || checking || !!journalHit} onClick={checkAndRetry}>
                    {checking ? 'Читаем журнал…' : 'Проверить журнал и повторить'}
                  </button>
                </>
              )}
              {saveError.kind === 'stale' && (
                <>
                  {' '}
                  <button type="button" className="rx-link" onClick={() => { setSaveError(null); setCtxToken((t) => t + 1) }}>Проверить файл заново</button>
                </>
              )}
            </div>
          )}
          {journalHit && (
            <div className="rx-warn" role="alert" data-testid="rx-journal-hit">
              <p style={{ margin: 0 }}>
                В журнале уже есть загрузка этого файла: {ruDateTime(journalHit.created_at)}{journalHit.created_by_name ? `, ${journalHit.created_by_name}` : ''} —
                {' '}{importSummary(journalHit)}{journalHit.status === 'reverted' ? ' (отменена)' : ''}. Возможно, это и есть та запись, исход которой неизвестен.
                Повторить запись? Повтор уйдёт с тем же номером попытки: если загрузка уже записана, сервер вернёт её же, вторая не появится.
              </p>
              <div className="rx-foot-group" style={{ marginTop: '0.5rem' }}>
                <button type="button" className="rx-btn rx-btn-primary" onClick={save} disabled={!canSave}>Повторить запись</button>
                <button type="button" className="rx-btn" onClick={() => setJournalHit(null)}>Не повторять</button>
              </div>
            </div>
          )}
        </>
      )}

      {phase === 'done' && result && (
        <>
          <p className="rx-ok" role="status" data-testid="rx-done">
            Загрузка записана: добавлено {result.added}, изменено {result.updated}, без изменений {result.unchanged}.
          </p>
          {result.fileState === 'pending' && <p className="rx-muted" role="status">Сохраняем файл книги в журнале…</p>}
          {result.fileState === 'ok' && <p className="rx-note">Файл книги сохранён в журнале: его можно скачать оттуда.</p>}
          {result.fileState === 'failed' && (
            <p className="rx-warn" role="alert">
              Загрузка записана, но файл книги не сохранён{result.fileError ? ` (${result.fileError})` : ''}. В журнале у неё будет пометка «файл не сохранён».
            </p>
          )}
          <p className="rx-hint">Загрузку можно отменить целиком в журнале на вкладке «Обмен справочников».</p>
        </>
      )}
    </RxModal>
  )
}
