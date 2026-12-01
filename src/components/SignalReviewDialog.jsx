import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { db, signal } from '../api'
import AnchoredPopover from './AnchoredPopover'
import { useIsPhone } from '../hooks/useMediaQuery'
import { DOC_TYPE, DOC_TYPES, DOC_TYPE_LABEL } from '../utils/contractAmendments'
import { contractParties } from '../utils/contractCounterpartyFilter'
import {
  STATE_LABEL, WARN_STATES, attemptKeys, candidateFlagText, candidateReasonText, isCurrentConfirmable, reasonText, softWarningText,
} from '../utils/signalReview'
import { isWebUrl, plural, ruDate, ruDateTime } from '../utils/signalPathRow'
import './SignalReviewDialog.css'

// «Сверка с Signal»: договор слева, папка SIGNAL справа, причины плашками (23.11.2026, интеграция с SIGNAL).
//   <SignalReviewDialog contractId onClose onChanged [contract] [anchor] [returnFocus] />
// Окно живёт по contractId: данные берёт у сервера (signal.contract), строка договора в таблице не нужна. С anchor (значок в
// видимой строке) на компьютере рисуется у значка (AnchoredPopover), без него и на телефоне — самостоятельным окном на весь
// экран, договор и папка один под другим. Оба — в <body>; Escape закрывает, фокус возвращается на значок или на
// returnFocus (элемент или функция), клавиатура — Tab по кругу внутри самостоятельного окна.
//
// Действия — решения человека, пишет их сервер одной транзакцией: «Подтвердить», при другой текущей ссылке — «Заменить на
// предложенную» / «Оставить текущую», «Другая папка…» (поиск папок объекта договора), «Отклонить» с причиной, «Позже».
// Каждое — с версией состояния и ссылкой, какими их видело окно (expectedStateVersion, expectedSignalLink), ревизией очереди
// пересчёта (expectedRevision: сервер не сотрёт строку очереди, появившуюся после открытия окна) и ключом идемпотентности —
// один на попытку «действие + папка»: повтор той же попытки (после ошибки сети или 409) идёт с тем же ключом, смена действия
// или папки и успех, оставивший окно открытым, — новый ключ. Отказ 409 — «Данные изменились — откройте сверку заново» и
// перезагрузка данных окна; 409 hard_conflict — папка противоречит договору (номер, вид документа, организация): подтвердить
// её нельзя, кнопка пропадает, остальное доступно. Права проверяет сервер; кнопки без права правки не показываются.
// Мягкие предупреждения (В-11, С-41): у папки флаг building_mismatch / kind_mismatch или у текущей ссылки attention с такой причиной —
// «Корпус, очередь или секция не совпали — проверьте», «Папка относится к допсоглашению — проверьте»; подтвердить можно, ответ
// несёт warning. Ссылку, которую сервер принял без номера в папке (accepted), можно подтвердить без выбора папки: подтверждается
// текущая.
// onChanged({ contractId, action: 'confirm'|'replace'|'reject', state, stateVersion, signalLink?, warning? }) — после успеха.

const STALE_TEXT = 'Данные изменились — откройте сверку заново'
const HARD_CONFLICT_TEXT = 'Папка противоречит данным договора (номер, вид документа или организация в названии) — подтвердить её нельзя. Выберите другую папку.'
// Типы документов ДС: у ДП в root_contract_id — он сам (триггер базы), его в «ДС: N» не считаем.
const DS_TYPES = DOC_TYPES.filter((t) => t.value !== DOC_TYPE.CONTRACT).map((t) => t.value)
const Svg = ({ children }) => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
)
const ChipIcon = ({ kind }) => {
  if (kind === 'ok') return <Svg><path d="M5 12.5l4.5 4.5L19 7.5" /></Svg>
  if (kind === 'bad') return <Svg><path d="M6 6l12 12M18 6L6 18" /></Svg>
  if (kind === 'warn') return <Svg><path d="M12 6v8M12 18.5v.01" /></Svg>
  return <Svg><path d="M12 11v6M12 7.5v.01" /></Svg>
}

function ContractSide({ contract, dsCount }) {
  if (!contract) return <p className="srd-muted">Загрузка данных договора…</p>
  const parties = contractParties(contract).map((p) => p.name).filter(Boolean)
  const isDp = (contract.record_type || DOC_TYPE.CONTRACT) === DOC_TYPE.CONTRACT
  const date = ruDate(contract.contract_date)
  const kind = isDp
    ? `ДП${dsCount ? ` · ДС: ${dsCount}` : ''}`
    : (DOC_TYPE_LABEL[contract.record_type] || 'ДС')
  return (
    <div className="srd-card">
      <div className="srd-main">
        {contract.contract_number ? `№ ${contract.contract_number}` : 'Без номера'}{date ? ` от ${date}` : ''}
      </div>
      {contract.objects?.name && <div className="srd-line">{contract.objects.name}</div>}
      {parties.length > 0 && <div className="srd-line">{parties.join(', ')}</div>}
      <div className="srd-sub">{kind}{contract.display_id != null ? ` · ID ${contract.display_id}` : ''}</div>
    </div>
  )
}

function useTargetPage(contractId, { q, view, parentId }) {
  const [list, setList] = useState({ items: [], next: null, loading: true, error: '' })
  const request = useRef({ sequence: 0 }).current
  const run = useCallback(async (after) => {
    const mine = ++request.sequence
    setList((l) => ({ ...l, loading: true, error: '' }))
    try {
      const res = await signal.folders(contractId, { q, view, parentId, after })
      if (mine !== request.sequence) return
      setList((l) => ({ items: after ? [...l.items, ...(res.items || [])] : (res.items || []), next: res.next || null, loading: false, error: '' }))
    } catch (err) {
      if (mine !== request.sequence) return
      setList((l) => ({ ...l, loading: false, error: err.message || 'Не удалось загрузить данные Signal' }))
    }
  }, [contractId, q, view, parentId, request])
  useEffect(() => {
    const t = setTimeout(() => run(), q ? 300 : 0)
    return () => { clearTimeout(t); request.sequence++ }
  }, [q, run, request])
  return { list, run }
}

function FolderSearch({ contractId, onPick, onDirty, targetPicker }) {
  const [q, setQ] = useState('')
  const { list, run } = useTargetPage(contractId, { q: q.trim(), view: targetPicker ? 'search' : undefined })
  const inputRef = useRef(null)
  useEffect(() => { inputRef.current?.focus() }, [])
  useEffect(() => { onDirty?.(!!q.trim()); return () => onDirty?.(false) }, [q, onDirty])
  return (
    <>
      <label className="srd-field">
        <span className="srd-k">{targetPicker ? 'Поиск файла или папки' : 'Поиск папки объекта договора'}</span>
        <input
          ref={inputRef}
          type="text"
          className="srd-input"
          value={q}
          maxLength={100}
          onChange={(e) => setQ(e.target.value)}
          placeholder={targetPicker ? 'Название или путь' : 'Название или путь папки'}
          spellCheck={false}
        />
      </label>
      {list.error && <div className="srd-msg is-error" role="alert">{list.error}</div>}
      {!list.error && !list.loading && list.items.length === 0 && <p className="srd-muted">{targetPicker ? 'Файлов и папок не найдено' : 'Папок не найдено'}</p>}
      {list.items.length > 0 && (
        <ul className="srd-folders">
          {list.items.map((f) => (
            <li key={f.nodeId}>
              <button type="button" className="srd-folder" disabled={f.selectable === false} onClick={() => onPick(f)}>
                <span className="srd-path">{f.path}</span>
                {f.kind === 'item' ? <span className="srd-muted">Файл</span>
                  : f.files != null && <span className="srd-muted">{f.files} {plural(f.files, 'файл', 'файла', 'файлов')}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="srd-panel-actions">
        {list.next && <button type="button" className="srd-btn" disabled={list.loading} onClick={() => run(list.next)}>Показать ещё</button>}
        {list.loading && <span className="srd-muted" role="status">Поиск…</span>}
      </div>
    </>
  )
}

function TargetBranch({ contractId, parentId, depth = 0, onPick }) {
  const { list, run } = useTargetPage(contractId, { view: 'tree', parentId })
  return (
    <ul className={`srd-tree-branch${depth > 0 && depth <= 6 ? ' is-nested' : ''}`} aria-busy={list.loading}>
      {list.items.map((node) => <TargetRow key={node.nodeId} contractId={contractId} node={node} depth={depth} onPick={onPick} />)}
      {list.error && <li className="srd-tree-status"><span role="alert">{list.error}</span> <button type="button" className="srd-btn" onClick={() => run()}>Повторить</button></li>}
      {list.loading && <li className="srd-tree-status" role="status">Загрузка…</li>}
      {!list.loading && !list.error && list.items.length === 0 && <li className="srd-tree-status">Нет папок и файлов</li>}
      {list.next && !list.error && (
        <li className="srd-tree-status"><button type="button" className="srd-btn" disabled={list.loading} onClick={() => run(list.next)}>Показать ещё</button></li>
      )}
    </ul>
  )
}

function TargetRow({ contractId, node, depth, onPick }) {
  const [open, setOpen] = useState(false)
  if (node.kind === 'item') {
    return <li><button type="button" className="srd-tree-name" title={node.path} disabled={!node.selectable} onClick={() => onPick(node)}>
      <Svg><path d="M6 3h8l4 4v14H6zM14 3v5h4" /></Svg><span>{node.name}</span>
    </button></li>
  }
  const label = <><Svg><path d="M3 6h7l2 2h9v11H3z" /></Svg><span>{node.name}</span></>
  return (
    <li>
      <div className="srd-tree-row">
        {node.hasChildren ? (
          <button type="button" className="srd-tree-name" title={node.path} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            <Svg><path d={open ? 'M6 9l6 6 6-6' : 'M9 6l6 6-6 6'} /></Svg>{label}
          </button>
        ) : <span className="srd-tree-name" title={node.path}>{label}</span>}
        {node.selectable && <button type="button" className="srd-btn is-quiet" aria-label={`Выбрать папку ${node.name}`} onClick={() => onPick(node)}>Выбрать</button>}
      </div>
      {open && <TargetBranch contractId={contractId} parentId={node.nodeId} depth={depth + 1} onPick={onPick} />}
    </li>
  )
}

function SignalTargetPicker({ contractId, onPick, onCancel, onDirty, targetPicker }) {
  const [view, setView] = useState(targetPicker ? 'tree' : 'search')
  return (
    <div className="srd-panel" role="group" aria-label={targetPicker ? 'Выбор в Signal' : 'Другая папка'}>
      <div className="srd-picker-views" role="group" aria-label="Вид выбора в Signal">
        <button type="button" className="srd-btn" aria-pressed={view === 'search'} onClick={() => setView('search')}>Поиск</button>
        <button type="button" className="srd-btn" aria-pressed={view === 'tree'} onClick={() => setView('tree')}>Дерево</button>
      </div>
      {view === 'search' && <FolderSearch contractId={contractId} onPick={onPick} onDirty={onDirty} targetPicker={targetPicker} />}
      {view === 'tree' && targetPicker && (
        <div className="srd-tree" role="region" aria-label="Дерево папок и файлов">
          <TargetBranch contractId={contractId} onPick={onPick} />
        </div>
      )}
      {view === 'tree' && !targetPicker && <p className="srd-muted" role="status">Для дерева папок и файлов требуется обновление интеграции Signal в ОСП.</p>}
      <button type="button" className="srd-btn is-quiet" onClick={onCancel}>Отмена</button>
    </div>
  )
}

export default function SignalReviewDialog({ contractId, contract: contractProp = null, anchor = null, returnFocus = null, onClose, onChanged }) {
  const isPhone = useIsPhone()
  const asPopover = !!anchor && anchor.isConnected && !isPhone
  const titleId = useId()
  const titleRef = useRef(null)
  const modalRef = useRef(null)
  const openerRef = useRef(typeof document !== 'undefined' ? document.activeElement : null)
  const keysRef = useRef(null)
  if (!keysRef.current) keysRef.current = attemptKeys(() => signal.newKey())

  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [fetchedContract, setFetchedContract] = useState(null)
  const [dsCount, setDsCount] = useState(0)
  const [chosenId, setChosenId] = useState(null)
  const [picked, setPicked] = useState(null)
  const [declined, setDeclined] = useState(false)
  const [searching, setSearching] = useState(false)
  const [searchDirty, setSearchDirty] = useState(false)
  const [rejecting, setRejecting] = useState(false)
  const [note, setNote] = useState('')
  const [refused, setRefused] = useState(() => new Set()) // папки, на которые сервер ответил 409 hard_conflict
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState(null)
  const seq = useRef(0)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  const contract = contractProp || fetchedContract

  const load = useCallback(async () => {
    const mine = ++seq.current
    setLoading(true)
    try {
      const d = await signal.contract(contractId)
      if (mine !== seq.current || !mounted.current) return
      setData(d)
      setLoadError('')
      const open = (d.candidates || []).filter((c) => !c.status || c.status === 'open')
      setChosenId(open[0]?.nodeId || null)
      setPicked(null)
      setDeclined(false)
      setSearching(false)
      setSearchDirty(false)
      setRejecting(false)
    } catch (err) {
      if (mine !== seq.current || !mounted.current) return
      setLoadError(err.message || 'Не удалось загрузить сверку')
    } finally {
      if (mine === seq.current && mounted.current) setLoading(false)
    }
  }, [contractId])
  useEffect(() => { load() }, [load])

  // Договор слева: строку страницы не требуем (окно открывают и по contractId, без строки в DOM).
  useEffect(() => {
    if (contractProp) return undefined
    let cancelled = false
    db.from('contracts')
      .select('id, display_id, record_type, contract_number, contract_date, objects(name), counterparties(id, name), contract_counterparties(sort_order, counterparties(id, name))')
      .eq('id', contractId)
      .maybeSingle()
      .then(({ data: row }) => { if (!cancelled && row) setFetchedContract(row) }, () => {})
    return () => { cancelled = true }
  }, [contractId, contractProp])
  const isDp = !!contract && (contract.record_type || DOC_TYPE.CONTRACT) === DOC_TYPE.CONTRACT
  useEffect(() => {
    if (!isDp) { setDsCount(0); return undefined }
    let cancelled = false
    db.from('contracts')
      .select('id', { count: 'exact', head: true })
      .eq('root_contract_id', contractId)
      .in('record_type', DS_TYPES)
      .is('deleted_at', null)
      .then(({ count }) => { if (!cancelled) setDsCount(Number(count) || 0) }, () => {})
    return () => { cancelled = true }
  }, [contractId, isDp])

  const candidates = useMemo(() => (data?.candidates || []).filter((c) => !c.status || c.status === 'open'), [data])
  const chosen = declined ? null : (picked || candidates.find((c) => c.nodeId === chosenId) || null)
  const link = String(data?.signalLink || '').trim()
  const current = data?.node || null
  const isCurrentChosen = !!chosen && !!current && chosen.nodeId === current.nodeId
  const needsReplace = !!chosen && !!link && !isCurrentChosen
  const canEditHere = !!data?.canEdit
  const targetPicker = data?.targetPicker === true
  const currentConfirmable = isCurrentConfirmable(data?.state, data?.reason)
  // Текущую папку с противоречием, не видную или удалённую подтвердить нельзя (мягкое предупреждение корпуса — можно).
  const currentBlocked = WARN_STATES.includes(data?.state) && !currentConfirmable
  // Подтверждается выбранная папка; нет выбора, но ссылка принята без номера (или с мягким предупреждением) — текущая.
  const confirmNode = chosen || (canEditHere && currentConfirmable && current ? current : null)
  const confirmFile = confirmNode?.kind === 'item'
  const confirmAvailable = confirmFile ? data?.fileConfirmAvailable === true : data?.confirmAvailable !== false
  const confirmIsCurrent = !!confirmNode && !!current && confirmNode.nodeId === current.nodeId
  const canConfirm = canEditHere && !!confirmNode && !needsReplace && !refused.has(confirmNode.nodeId) && !(confirmIsCurrent && currentBlocked)
  const canReplace = canEditHere && needsReplace && !refused.has(chosen.nodeId)
  // Отклоняется предложение сервера (пара «договор — папка»), а не папка, найденная поиском или текущая.
  const canReject = canEditHere && !!chosen && !picked && !isCurrentChosen && candidates.some((c) => c.nodeId === chosen.nodeId)
  const dirty = (rejecting && !!note.trim()) || searchDirty
  const canClose = () => !busy && !dirty

  const focusTarget = () => {
    const back = typeof returnFocus === 'function' ? returnFocus() : returnFocus
    if (back?.isConnected) return back
    if (anchor?.isConnected) return anchor
    return openerRef.current?.isConnected ? openerRef.current : null
  }
  // Фокус возвращается после перерисовки (кнопка, с которой открыли окно, могла исчезнуть вместе с сообщением).
  const close = () => {
    onClose?.()
    setTimeout(() => { focusTarget()?.focus() }, 0)
  }

  // Фокус — в заголовок окна: экранный диктор читает его сразу, Tab ведёт к кнопкам.
  useEffect(() => { titleRef.current?.focus({ preventScroll: true }) }, [])

  // Самостоятельное окно: Escape и Tab по кругу. У окна у значка Escape и возврат фокуса — в AnchoredPopover.
  useEffect(() => {
    if (asPopover) return undefined
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        if (!busy) close()
        return
      }
      if (e.key !== 'Tab' || !modalRef.current) return
      const items = [...modalRef.current.querySelectorAll('a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])')]
        .filter((el) => el.offsetParent !== null)
      if (!items.length) return
      const first = items[0]
      const last = items[items.length - 1]
      if (e.shiftKey && (document.activeElement === first || document.activeElement === titleRef.current)) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }) // обработчик берёт свежие busy и close — переподписка на каждый рендер дешёвая

  const act = async (kind) => {
    const target = kind === 'reject' ? chosen : confirmNode
    if (busy || !data || !target) return
    setBusy(true)
    setMessage(null)
    try {
      let res
      if (kind === 'reject') {
        res = await signal.reject(contractId, {
          nodeId: target.nodeId,
          ...(note.trim() ? { note: note.trim().slice(0, 300) } : {}),
          expectedStateVersion: data.stateVersion,
          idempotencyKey: keysRef.current.keyFor('reject', target.nodeId),
        })
      } else {
        res = await signal.confirm(contractId, {
          nodeId: target.nodeId,
          replace: kind === 'replace',
          expectedSignalLink: link || null,
          expectedStateVersion: data.stateVersion,
          // Ревизия очереди, какой её видело окно: сервер не удалит строку пересчёта, появившуюся позже (С-18).
          ...(Number.isInteger(data.revision) ? { expectedRevision: data.revision } : {}),
          idempotencyKey: keysRef.current.keyFor(kind, target.nodeId),
        })
      }
      onChanged?.({
        contractId,
        action: kind,
        state: res.state,
        stateVersion: res.stateVersion,
        ...(kind === 'reject' ? {} : { signalLink: res.signalLink ?? null, warning: res.warning ?? null }),
      })
      if (kind === 'reject' && res.state === 'suggested') {
        // Остались другие предложения: окно показывает следующее; новое действие — новый ключ.
        keysRef.current.reset()
        setNote('')
        setMessage({ kind: 'ok', text: 'Предложение отклонено — осталось другое' })
        await load()
      } else {
        close()
      }
    } catch (err) {
      if (err?.status === 409 && err.code === 'hard_conflict') {
        // Данные не устарели — папка не подходит договору: подтверждение для неё закрыто, окно и выбор остаются.
        setRefused((prev) => new Set(prev).add(target.nodeId))
        setMessage({ kind: 'error', text: targetPicker ? 'Выбранный документ противоречит данным договора. Выберите другой файл или папку.' : HARD_CONFLICT_TEXT })
      } else if (err?.code === 'choose_document') {
        setRefused((prev) => new Set(prev).add(target.nodeId))
        setMessage({ kind: 'error', text: err.message })
      } else if (err?.status === 409) {
        setMessage({ kind: 'error', text: err.isStale || err.code === 'stale_state' ? STALE_TEXT : (err.message || STALE_TEXT) })
        await load()
      } else {
        setMessage({ kind: 'error', text: err?.message || 'Не удалось сохранить решение' })
      }
    } finally {
      setBusy(false)
    }
  }

  // ── Разметка ───────────────────────────────────────────────────────────────────────────────────────────────────
  const chips = []
  if (chosen) {
    for (const r of chosen.reasons || []) chips.push({ kind: 'ok', text: candidateReasonText(r) })
    for (const f of chosen.flags || []) chips.push({ kind: 'warn', text: candidateFlagText(f) })
  }
  if (data && (!chosen || isCurrentChosen)) {
    const st = data.state
    if (WARN_STATES.includes(st) || st === 'accepted') {
      const text = (st === 'attention' && softWarningText(data.reason)) || reasonText(data.reason) || STATE_LABEL[st].replace(/^Signal: /, '')
      chips.push({ kind: st === 'conflict' ? 'bad' : (st === 'accepted' ? 'info' : 'warn'), text })
    } else if (st === 'unverified' && data.reason !== 'pending' && reasonText(data.reason)) {
      chips.push({ kind: 'info', text: reasonText(data.reason) })
    }
  }
  if (confirmNode && refused.has(confirmNode.nodeId)) chips.push({ kind: 'bad', text: 'папка противоречит данным договора — подтвердить нельзя' })
  if (data?.pending) chips.push({ kind: 'info', text: reasonText('pending') })

  const files = current ? (data.files || []) : []
  const lastModified = files.map((f) => f.modifiedAt).filter(Boolean).sort().pop()
  const filesLine = current && files.length > 0
    ? `${files.length}${data.more ? '+' : ''} ${plural(files.length, 'файл', 'файла', 'файлов')}${lastModified ? ` · последний ${ruDate(lastModified)}` : ''}`
    : ''

  const body = (
    <div className="srd" aria-busy={loading || busy}>
      <div className="srd-head">
        <h3 id={titleId} ref={titleRef} tabIndex={-1} className="srd-title">Сверка с Signal</h3>
        <button type="button" className="srd-x" aria-label="Закрыть" onClick={close} disabled={busy}>×</button>
      </div>

      {message && <div className={`srd-msg is-${message.kind}`} role={message.kind === 'error' ? 'alert' : 'status'}>{message.text}</div>}

      {!data && loading && <p className="srd-muted" role="status">Загрузка…</p>}
      {!data && !loading && loadError && (
        <div className="srd-msg is-error" role="alert">
          {loadError}
          <button type="button" className="srd-btn" onClick={load}>Повторить</button>
        </div>
      )}

      {data && (
        <>
          <div className="srd-grid">
            <section className="srd-col" aria-label="Договор">
              <h4 className="srd-cap">Договор</h4>
              <ContractSide contract={contract} dsCount={dsCount} />
            </section>
            <section className="srd-col" aria-label={targetPicker ? 'Документ в Signal' : 'Папка в Signal'}>
              <h4 className="srd-cap">{targetPicker ? 'Документ в Signal' : 'Папка в Signal'}</h4>
              {needsReplace ? (
                <div className="srd-replace">
                  <div className="srd-row">
                    <span className="srd-k">Сейчас</span>
                    <span className="srd-v">
                      {isWebUrl(link)
                        ? <a href={link} target="_blank" rel="noopener noreferrer" className="srd-url">{link}</a>
                        : <span className="srd-url">{link}</span>}
                      {current?.path && <span className="srd-path">{current.path}</span>}
                    </span>
                  </div>
                  <div className="srd-row">
                    <span className="srd-k">{picked ? 'Выбрано' : 'Предложено'}</span>
                    <span className="srd-v"><span className="srd-path">{chosen.path}</span></span>
                  </div>
                </div>
              ) : chosen ? (
                <div className="srd-card">
                  <div className="srd-path srd-main">{chosen.path}</div>
                  {isCurrentChosen && filesLine && <div className="srd-sub">{filesLine}</div>}
                  {picked && <div className="srd-sub">{picked.kind === 'item' ? 'Файл выбран вручную' : 'Выбрана вручную'}</div>}
                </div>
              ) : current || link ? (
                <div className="srd-card">
                  {current?.path
                    ? <div className="srd-path srd-main">{current.path}</div>
                    : <div className="srd-line">{targetPicker ? 'Ссылка не найдена в данных Signal' : 'Папка не найдена в данных Signal'}</div>}
                  {filesLine && <div className="srd-sub">{filesLine}</div>}
                  {link && (
                    <div className="srd-line">
                      {isWebUrl(link)
                        ? <a href={link} target="_blank" rel="noopener noreferrer" className="srd-url">{link}</a>
                        : <span className="srd-url">{link}</span>}
                    </div>
                  )}
                  {data.dataAt && current?.observed === false && <div className="srd-sub">Не видна в последнем обходе</div>}
                </div>
              ) : (
                <div className="srd-card"><div className="srd-line srd-muted">{targetPicker ? 'Файл или папка не выбраны' : 'Папка не выбрана'}</div></div>
              )}
              {candidates.length > 1 && (
                <fieldset className="srd-cands">
                  <legend className="srd-k">{targetPicker ? 'Предложения' : 'Предложено папок'}: {candidates.length}</legend>
                  {candidates.map((c) => (
                    <label key={c.nodeId} className="srd-cand">
                      <input
                        type="radio"
                        name={`srd-cand-${titleId}`}
                        checked={!picked && !declined && chosen?.nodeId === c.nodeId}
                        onChange={() => { setPicked(null); setDeclined(false); setChosenId(c.nodeId) }}
                        disabled={busy}
                      />
                      <span className="srd-path">{c.path}</span>
                    </label>
                  ))}
                </fieldset>
              )}
            </section>
          </div>

          {chips.length > 0 && (
            <ul className="srd-chips" aria-label="Причины">
              {chips.map((c, i) => (
                <li key={`${c.kind}-${i}`} className={`srd-chip is-${c.kind}`}><ChipIcon kind={c.kind} /><span>{c.text}</span></li>
              ))}
            </ul>
          )}

          {searching && (
            <SignalTargetPicker
              contractId={contractId}
              targetPicker={targetPicker}
              onDirty={setSearchDirty}
              onCancel={() => setSearching(false)}
              onPick={(f) => { setPicked({ nodeId: f.nodeId, path: f.path, kind: f.kind, reasons: [], flags: [] }); setDeclined(false); setSearching(false) }}
            />
          )}

          {rejecting && canReject && (
            <div className="srd-panel" role="group" aria-label="Отклонить предложение">
              <label className="srd-field">
                <span className="srd-k">Причина (необязательно)</span>
                <textarea
                  className="srd-input srd-note"
                  rows={2}
                  maxLength={300}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  disabled={busy}
                />
              </label>
              <div className="srd-panel-actions">
                <button type="button" className="srd-btn is-danger" disabled={busy} onClick={() => act('reject')}>Отклонить предложение</button>
                <button type="button" className="srd-btn is-quiet" disabled={busy} onClick={() => setRejecting(false)}>Отмена</button>
              </div>
            </div>
          )}

          {!canEditHere && <p className="srd-muted">Только просмотр: решения принимает сотрудник с правом правки «Договоров».</p>}
          {canEditHere && !confirmAvailable && (canConfirm || canReplace) && (
            <p className="srd-muted">На сервере нужен шаблон адреса {confirmFile ? 'файлов' : 'папок'} Signal для подтверждения.</p>
          )}

          <div className="srd-actions">
            {needsReplace && canEditHere && (
              <>
                {canReplace && (
                  <button type="button" className="srd-btn is-primary" disabled={busy || !confirmAvailable} onClick={() => act('replace')}>{picked && targetPicker ? 'Заменить ссылку' : 'Заменить на предложенную'}</button>
                )}
                <button type="button" className="srd-btn" disabled={busy} onClick={() => { setDeclined(true); setPicked(null) }}>Оставить текущую</button>
              </>
            )}
            {canConfirm && (
              <button type="button" className="srd-btn is-primary" disabled={busy || !confirmAvailable} onClick={() => act('confirm')}>Подтвердить</button>
            )}
            {canEditHere && (
              <button type="button" className="srd-btn" disabled={busy} aria-expanded={searching} onClick={() => { setSearching((v) => !v); setRejecting(false) }}>{targetPicker ? 'Выбрать в Signal…' : 'Другая папка…'}</button>
            )}
            {canReject && (
              <button type="button" className="srd-btn" disabled={busy} aria-expanded={rejecting} onClick={() => { setRejecting((v) => !v); setSearching(false) }}>Отклонить</button>
            )}
            <span className="srd-spacer" />
            <button type="button" className="srd-btn is-quiet" disabled={busy} onClick={close}>Позже</button>
          </div>

          {data.dataAt && <div className="srd-foot">Данные Signal на {ruDateTime(data.dataAt)}</div>}
        </>
      )}
    </div>
  )

  if (asPopover) {
    return (
      <AnchoredPopover anchor={anchor} onClose={close} canClose={canClose} label="Сверка с Signal" className="srd-pop">
        {body}
      </AnchoredPopover>
    )
  }
  return createPortal(
    <div
      className="srd-overlay"
      onMouseDown={(e) => { if (e.target === e.currentTarget && canClose()) close() }}
      onClick={(e) => e.stopPropagation()}
    >
      <div ref={modalRef} className="srd-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} onMouseDown={(e) => e.stopPropagation()}>
        {body}
      </div>
    </div>,
    document.body,
  )
}
