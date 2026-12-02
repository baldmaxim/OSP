import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { signal } from '../../api'
import { CONTRACTS_REGISTRY_PATH } from '../../utils/contractsHub'
import { ruDateTime } from '../../utils/signalPathRow'
import {
  UPLOAD_MAX_CHAIN, addLink, attemptKeyFor, dropLastLink, pathSegments, pathText, uploadFailure, uploadNameError, uploadOutcome,
} from '../../utils/signalUpload'
import { TargetBranch } from './SignalTree'
import '../SignalReviewDialog.css'
import './SignalUploadDialog.css'

// «Экспорт в Signal»: файл заявки на проверку ДП/ДС загружается в Signal и сразу привязывается к договору заявки (план загрузки,
// К-12). Окно — в <body>, выше окна заявки (.srd-overlay), на телефоне — на весь экран, кнопки 40px; стили srd- (SignalReviewDialog.css).
//   <SignalUploadDialog requestId doc context canViewContracts onClose onUploaded [returnFocus] />
// context — ответ GET /api/signal/requests/:id/upload (договор, текущая ссылка, дата данных); окно заявки читает его один раз.
// Дерево — только папки объекта договора (src/components/signal/SignalTree.jsx), предвыбора нет. «Новая папка» добавляет звено
// черновой цепочки внутри выбранной папки (до пяти), «✕» убирает последнее; в Signal они уходят только по «Загрузить файл».
// Ход: пока идёт запрос — «Загрузка в Signal…», окно не закрывается. Отказ — шаг и причина; «Повторить» и «Проверить» шлют тот же
// ключ (сервер не создаст второй файл), изменили папку, цепочку или имя — новый ключ; «Данные изменились» — окно перечитывает
// контекст и следующая попытка идёт с новым ключом. Итог — текст и ↗ на файл; противоречие с договором (Р-9) — предупреждение;
// «Открыть в реестре» — только при праве смотреть «Договоры». Права проверяет сервер.
export default function SignalUploadDialog({ requestId, doc, context, canViewContracts = false, onClose, onUploaded, returnFocus = null }) {
  const titleId = useId()
  const titleRef = useRef(null)
  const modalRef = useRef(null)
  const draftRef = useRef(null)
  const openerRef = useRef(typeof document !== 'undefined' ? document.activeElement : null)
  const attemptRef = useRef(null)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  const [ctx, setCtx] = useState(context)
  const [folder, setFolder] = useState(null)
  const [chain, setChain] = useState([])
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState('')
  const [fileName, setFileName] = useState(doc?.file_name || '')
  // Привязать к договору (заменить ссылку Signal): по умолчанию — если ссылки у договора ещё нет (решение владельца 02.12.2026);
  // заявления и приложения грузят без привязки. База без 20270312 (linkChoice: false) — отметки нет, привязка всегда.
  const [linkWanted, setLinkWanted] = useState(() => !context?.signalLink)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState(null)
  const [notice, setNotice] = useState('')
  const [result, setResult] = useState(null)

  const loadPage = useCallback((opts) => signal.upload.folders(requestId, { parentId: opts.parentId, after: opts.after }), [requestId])
  const canPickFolder = useCallback(() => !busy && !result, [busy, result])

  const draftError = adding && draft.trim() ? uploadNameError(draft) : null
  const fileError = uploadNameError(fileName)
  const canUpload = !!folder && !fileError && !adding && !busy && !result

  const focusBack = () => {
    const back = typeof returnFocus === 'function' ? returnFocus() : returnFocus
    if (back?.isConnected) return back
    return openerRef.current?.isConnected ? openerRef.current : null
  }
  const close = () => {
    if (busy) return
    onClose?.()
    setTimeout(() => { focusBack()?.focus() }, 0)
  }

  useEffect(() => { titleRef.current?.focus({ preventScroll: true }) }, [])
  useEffect(() => { if (adding) draftRef.current?.focus() }, [adding])
  // Escape закрывает (кроме загрузки), Tab — по кругу внутри окна.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        if (adding && !busy) { setAdding(false); setDraft(''); return }
        close()
        return
      }
      if (e.key !== 'Tab' || !modalRef.current) return
      const items = [...modalRef.current.querySelectorAll('a[href], button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])')]
        .filter((el) => el.offsetParent !== null)
      if (!items.length) return
      const first = items[0]
      const last = items[items.length - 1]
      if (e.shiftKey && (document.activeElement === first || document.activeElement === titleRef.current)) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  })

  const pick = (node) => {
    setFolder({ nodeId: node.nodeId, name: node.name, path: node.path })
    setFailure(null)
  }
  const confirmDraft = () => {
    if (uploadNameError(draft) || chain.length >= UPLOAD_MAX_CHAIN) return
    setChain((c) => addLink(c, draft))
    setDraft('')
    setAdding(false)
    setFailure(null)
  }

  // Данные изменились (409 stale): перечитать контекст; следующая попытка — с новым ключом.
  const reloadContext = async () => {
    try {
      const fresh = await signal.upload.context(requestId)
      if (!mounted.current) return
      setCtx(fresh)
      attemptRef.current = null
      setNotice('Данные договора обновлены — проверьте и загрузите снова')
    } catch (err) {
      if (mounted.current) setFailure({ text: err.message || 'Не удалось обновить данные', retry: null, stepText: null })
    }
  }

  const send = async () => {
    if (!folder || fileError || busy) return
    const body = {
      documentId: doc.id, parentNodeId: folder.nodeId, newPath: chain, fileName: fileName.trim(),
      expectedSignalLink: ctx?.signalLink ?? null, ...(linkChoice ? { link: linkWanted } : {}),
    }
    attemptRef.current = attemptKeyFor(attemptRef.current, body, () => signal.newKey())
    setBusy(true)
    setFailure(null)
    setNotice('')
    try {
      const res = await signal.upload.send(requestId, { ...body, idempotencyKey: attemptRef.current.key })
      if (!mounted.current) return
      setResult(res)
      onUploaded?.(res, { path: `${pathText(folder, chain).replace(/ \(новая\)/g, '')} / ${body.fileName}` })
    } catch (err) {
      if (!mounted.current) return
      const f = uploadFailure(err)
      setFailure(f)
      if (f.retry === 'reload') await reloadContext()
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  const outcome = result ? uploadOutcome(result, { displayId: ctx?.contract?.displayId }) : null
  const displayId = ctx?.contract?.displayId
  const linkChoice = ctx?.linkChoice === true
  const linking = !linkChoice || linkWanted
  const current = ctx?.signalLink ? (ctx.current?.path || ctx.signalLink) : null
  const segments = pathSegments(folder, chain)

  const body = (
    <div className="srd srd-up">
      <div className="srd-head">
        <h3 id={titleId} ref={titleRef} tabIndex={-1} className="srd-title">Экспорт в Signal</h3>
        <button type="button" className="srd-x" aria-label="Закрыть" onClick={close} disabled={busy}>×</button>
      </div>

      <div className="srd-up-file">
        <span className="srd-k">Файл</span>
        <span className="srd-v srd-up-name" title={doc?.file_name}>{doc?.file_name}</span>
        {displayId != null && <span className="srd-muted">· договор ID {displayId}</span>}
      </div>
      {linkChoice && !result && (
        <label className="srd-up-choice">
          <input type="checkbox" checked={linkWanted} disabled={busy} onChange={(e) => { setLinkWanted(e.target.checked); setFailure(null) }} />
          <span>Привязать к договору{displayId != null ? ` ID ${displayId}` : ''} — {current ? 'заменить ссылку Signal' : 'записать ссылку Signal'}</span>
        </label>
      )}
      {current && !result && linking && (
        <p className="srd-up-current" role="note">
          Сейчас: <span className="srd-path">{current}</span>. После загрузки ссылка будет заменена
        </p>
      )}
      {linkChoice && !linking && !result && <p className="srd-muted srd-up-nolink">Ссылка договора не изменится: файл только загрузится в Signal</p>}

      <div className="srd-up-path" aria-live="polite">
        <span className="srd-k">Путь в Signal</span>
        {segments.length ? (
          <span className="srd-v srd-up-crumbs" title={pathText(folder, chain)}>
            {segments.map((s, i) => (
              <span key={i} className="srd-up-crumb">
                {i > 0 && <span className="srd-up-sep" aria-hidden="true"> / </span>}
                <span className="srd-path">{s.text}</span>
                {s.isNew && <span className="srd-up-new">новая</span>}
              </span>
            ))}
          </span>
        ) : <span className="srd-v srd-muted">Выберите папку в дереве</span>}
      </div>

      {!result && (
        <>
          <div className="srd-tree srd-up-tree" role="region" aria-label="Папки Signal">
            <TargetBranch loadPage={loadPage} onPick={pick} canPick={canPickFolder} selectedId={folder?.nodeId ?? null} emptyText="Нет папок" />
          </div>

          <div className="srd-up-chain" role="group" aria-label="Новые папки">
            {chain.length > 0 && (
              <ol className="srd-up-links">
                {chain.map((name, i) => (
                  <li key={`${i}-${name}`} className="srd-up-link">
                    <span className="srd-path">{name}</span><span className="srd-up-new">новая</span>
                    {i === chain.length - 1 && (
                      <button type="button" className="srd-btn is-quiet srd-up-drop" aria-label={`Убрать новую папку ${name}`} disabled={busy}
                        onClick={() => { setChain(dropLastLink); setFailure(null) }}>✕</button>
                    )}
                  </li>
                ))}
              </ol>
            )}
            {adding ? (
              <div className="srd-up-add">
                <label className="srd-field">
                  <span className="srd-k">Имя новой папки</span>
                  <input
                    ref={draftRef}
                    type="text"
                    className="srd-input"
                    value={draft}
                    maxLength={300}
                    aria-invalid={!!draftError}
                    aria-describedby={draftError ? `${titleId}-draft` : undefined}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); confirmDraft() } }}
                    spellCheck={false}
                  />
                </label>
                {draftError && <span id={`${titleId}-draft`} className="srd-up-err">{draftError}</span>}
                <div className="srd-panel-actions">
                  <button type="button" className="srd-btn" disabled={!draft.trim() || !!draftError} onClick={confirmDraft}>Добавить</button>
                  <button type="button" className="srd-btn is-quiet" onClick={() => { setAdding(false); setDraft('') }}>Отмена</button>
                </div>
              </div>
            ) : (
              <button type="button" className="srd-btn" disabled={!folder || busy || chain.length >= UPLOAD_MAX_CHAIN} onClick={() => setAdding(true)}>
                Новая папка
              </button>
            )}
            {chain.length >= UPLOAD_MAX_CHAIN && <span className="srd-muted">Не больше {UPLOAD_MAX_CHAIN} новых папок</span>}
          </div>

          <label className="srd-field srd-up-field">
            <span className="srd-k">Имя в Signal</span>
            <input
              type="text"
              className="srd-input"
              value={fileName}
              maxLength={300}
              disabled={busy}
              aria-invalid={!!fileError}
              aria-describedby={fileError ? `${titleId}-file` : undefined}
              onChange={(e) => { setFileName(e.target.value); setFailure(null) }}
              spellCheck={false}
            />
          </label>
          {fileError && <span id={`${titleId}-file`} className="srd-up-err">{fileError}</span>}
        </>
      )}

      {busy && <p className="srd-up-progress" role="status">Загрузка в Signal…</p>}
      {notice && !busy && <p className="srd-msg" role="status">{notice}</p>}
      {failure && !busy && (
        <div className="srd-msg is-error srd-up-fail" role="alert">
          <span>{failure.stepText ? `${failure.stepText}: ` : ''}{failure.text}</span>
          <span className="srd-panel-actions">
            {failure.suggestedName && (
              <button type="button" className="srd-btn" onClick={() => { setFileName(failure.suggestedName); setFailure(null) }}>
                Взять «{failure.suggestedName}»
              </button>
            )}
            {failure.retry === 'same' && <button type="button" className="srd-btn" onClick={send}>Повторить</button>}
            {failure.retry === 'check' && <button type="button" className="srd-btn" onClick={send}>Проверить</button>}
          </span>
        </div>
      )}
      {outcome && (
        <div className={`srd-notice${outcome.attention ? ' is-warn' : ''}`} role="status">
          <span className="srd-notice-text">
            <span>
              {outcome.title}
              {result?.url && /^https?:\/\//i.test(result.url) && (
                <> <a href={result.url} target="_blank" rel="noopener noreferrer" className="srd-up-out" aria-label="Открыть файл в Signal" title="Открыть файл в Signal">↗</a></>
              )}
            </span>
            {outcome.warning && <small>{outcome.warning}</small>}
          </span>
          {canViewContracts && displayId != null && (
            <span className="srd-notice-actions">
              <Link className="srd-btn" to={`${CONTRACTS_REGISTRY_PATH}?id=${displayId}`}>Открыть в реестре</Link>
            </span>
          )}
        </div>
      )}

      <div className="srd-actions">
        {!result && <button type="button" className="srd-btn is-primary" disabled={!canUpload} onClick={send}>Загрузить файл</button>}
        <span className="srd-spacer" />
        <button type="button" className="srd-btn is-quiet" disabled={busy} onClick={close}>{result ? 'Готово' : 'Отмена'}</button>
      </div>
      {ctx?.dataAt && <div className="srd-foot">Данные Signal на {ruDateTime(ctx.dataAt)}</div>}
    </div>
  )

  return createPortal(
    <div
      className="srd-overlay srd-up-overlay"
      onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) close() }}
      onClick={(e) => e.stopPropagation()}
    >
      <div ref={modalRef} className="srd-modal srd-up-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-busy={busy}
        onMouseDown={(e) => e.stopPropagation()}>
        {body}
      </div>
    </div>,
    document.body,
  )
}
