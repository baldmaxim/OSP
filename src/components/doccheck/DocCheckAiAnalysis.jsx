// «ИИ-анализ» заявки ДП/ДС: кнопка в строке вкладок карточки и окно с вердиктом, файлами анализа и комментарием юриста.
// Показывает только состояние с сервера (docs/DOC_CHECK_AI.md, разд. 2): читает при открытии карточки и окна, по
// refreshKey и каждые 20 секунд, пока окно открыто, а анализ ждёт или идёт. Гарантии:
//   • поздний ответ прежнего запроса не заменяет более новое состояние;
//   • пока действие выполняется, второе не отправляется;
//   • набранный, но не сохранённый комментарий опрос не трогает, а чужую правку молча не затирает;
//   • нет функции на сервере — кнопки нет и карточка работает как раньше.
// У заявки на ДС видно, с каким основным договором её сверит ИИ. Договор находит портал; подходят несколько — выбирает юрист.
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Dialog } from '../../shared/ui/dialog'
import { Notice } from '../../shared/ui/notice'
import PaperclipIcon from '../icons/PaperclipIcon'
import { IconAlert, IconAlertCircle, IconClock, IconDownload, IconLink, IconRefresh } from '../icons/ActionIcons'
import S3DocumentPreview from '../S3DocumentPreview'
import { downloadS3File, downloadSignedFile } from '../FileDownload'
import {
  COMMENT_MAX, POLL_MS, analysisFileSource, cancelAnalysis, fetchAnalysis, fetchAnalysisFileLink, isActiveJob,
  requestAnalysis, saveAnalysisComment,
} from '../../services/docCheckAi'
import { fmtDocDate, fmtDocDateTime, formatBytes } from '../../utils/docCheckHelpers'
import './DocCheckAiAnalysis.css'

const SOURCE = { request: 'файл заявки', contract: 'файл договора' }

// Состояние анализа заявки. shown — кнопку уже пора показывать: сервер прислал состояние или не ответил по другой причине,
// чем «функции нет»; дальше она не пропадает, а неудачный опрос оставляет прежнее состояние.
function useAnalysis(requestId, refreshKey) {
  const [view, setView] = useState({ data: null, error: null, loading: true, shown: false })
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  // Номер последнего запроса: ответ с меньшим номером опоздал и отбрасывается.
  const seq = useRef(0)

  const load = useCallback(async () => {
    const n = ++seq.current
    setView((v) => ({ ...v, loading: true }))
    try {
      const data = await fetchAnalysis(requestId)
      if (n === seq.current) setView({ data, error: null, loading: false, shown: true })
    } catch (error) {
      if (n === seq.current) setView((v) => ({ ...v, error, loading: false, shown: v.shown || !error.unavailable }))
    }
  }, [requestId])

  useEffect(() => { load() }, [load, refreshKey])

  // Действие возвращает новое состояние. → { data } или { error }; null — прежнее действие ещё не закончилось.
  const act = useCallback(async (run) => {
    if (busyRef.current) return null
    busyRef.current = true
    setBusy(true)
    try {
      const data = await run()
      seq.current += 1
      setView({ data, error: null, loading: false, shown: true })
      return { data }
    } catch (error) {
      if (error.code === 'comment_conflict') {
        seq.current += 1
        setView((v) => ({ ...v, loading: false, data: v.data && { ...v.data, comment: error.comment, commentVersion: error.commentVersion } }))
      } else {
        // Отказ значит, что на сервере уже другое состояние, — перечитываем.
        load()
      }
      return { error }
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }, [load])

  return { ...view, busy, load, act }
}

// Опрос, пока окно открыто и анализ ждёт или идёт. Скрытая вкладка не опрашивает, а вернувшись, спрашивает сразу.
// Следующий запрос назначается после ответа на прежний: медленный сервер не получает их внахлёст.
function usePolling(active, load) {
  useEffect(() => {
    if (!active) return undefined
    let timer = null
    let stopped = false
    const schedule = () => {
      clearTimeout(timer)
      if (!stopped && document.visibilityState === 'visible') timer = setTimeout(() => load().then(schedule), POLL_MS)
    }
    const onVisibility = () => {
      clearTimeout(timer)
      if (document.visibilityState === 'visible') load().then(schedule)
    }
    schedule()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      stopped = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [active, load])
}

// Подпись состояния на кнопке карточки: без открытия окна видно, есть ли анализ.
function badgeOf(data) {
  const state = data?.job?.state
  if (state === 'waiting') return { text: 'в очереди', tone: 'wait' }
  if (state === 'processing') return { text: 'в работе', tone: 'wait' }
  if (state === 'failed') return { text: 'сбой', tone: 'bad' }
  if (data?.result && data.outdated) return { text: 'устарел', tone: 'warn' }
  return data?.result ? { text: 'готов', tone: 'ok' } : null
}

// Что с анализом сейчас. Прежний вердикт при новой заявке и после сбоя остаётся на экране, поэтому пометка о
// изменившихся документах стоит и под таким уведомлением.
function JobNotice({ data }) {
  const { job, result, outdated } = data
  const previous = (tail) => (result ? tail : '')
  const again = previous(' Ниже прежний вердикт, новый его заменит.')
  return (
    <>
      {job?.state === 'waiting' && <Notice icon={<IconClock />} role="status">Заявка на анализ в очереди: {job.requestedBy}, {fmtDocDateTime(job.requestedAt)}.{again}</Notice>}
      {job?.state === 'processing' && <Notice icon={<IconRefresh />} role="status">Анализ выполняется с {fmtDocDateTime(job.startedAt)}.{again}</Notice>}
      {job?.state === 'failed' && <Notice tone="danger" icon={<IconAlertCircle />} role="status">Анализ не выполнен {fmtDocDateTime(job.failedAt)}: {job.failure?.text}{previous('. Ниже прежний вердикт.')}</Notice>}
      {result && outdated && <Notice tone="warning" icon={<IconAlert />} role="status">Документы изменились после анализа</Notice>}
    </>
  )
}

function ActionError({ children }) {
  return <Notice tone="danger" icon={<IconAlertCircle />} role="alert">{children}</Notice>
}

const contractName = (c) => [`ID ${c.displayId}`, [c.number && `№ ${c.number}`, c.date && `от ${fmtDocDate(c.date)}`].filter(Boolean).join(' '), c.subject]
  .filter(Boolean).join(' · ')

const NO_CONTRACT = {
  none: 'в реестре нет договора с этим контрагентом на объекте',
  no_object: 'в заявке не указан объект или контрагент',
  several: 'не выбран',
}
// Есть из чего выбирать: договоров несколько или портал не взялся решить сам.
const canChoose = (contract) => !!contract && contract.options.length > (contract.selected ? 1 : 0)
const ATTACH = 'Чтобы ИИ учёл договор, приложите его файл к заявке.'

// Основной договор заявки на ДС. Выбирать есть из чего и анализ можно запросить — список, иначе строка.
function MainContract({ contract, editable, value, error, selectRef, onChange }) {
  const { state, selected, options } = contract
  const choosing = editable && canChoose(contract)
  const shown = choosing ? options.find((c) => c.id === value) : selected
  const hint = shown?.files === 0 ? `У договора в реестре нет файлов. ${ATTACH}` : !options.length && !selected && editable ? ATTACH : null
  return (
    <div className="dc-ai-contract">
      {choosing ? (
        <>
          <label htmlFor="dc-ai-contract">Основной договор</label>
          <select id="dc-ai-contract" ref={selectRef} className="dc-ai-select" value={value} aria-invalid={!!error}
            aria-describedby={error ? 'dc-ai-contract-error' : undefined} onChange={(e) => onChange(e.target.value)}>
            <option value="" disabled>Выберите договор</option>
            {options.map((c) => <option key={c.id} value={c.id}>{contractName(c)}</option>)}
            <option value="none">Без договора</option>
          </select>
        </>
      ) : <p>Основной договор: {selected ? contractName(selected) : NO_CONTRACT[state] || NO_CONTRACT.several}</p>}
      {hint && <p className="dc-ai-hint">{hint}</p>}
      {error && <div id="dc-ai-contract-error"><ActionError>{error}</ActionError></div>}
    </div>
  )
}

// Комментарий коллеги, из-за которого сохранение не прошло. Окно длинное — уведомление само попадает на экран.
function CommentConflict({ comment }) {
  const ref = useRef(null)
  useEffect(() => { ref.current?.scrollIntoView({ block: 'nearest' }) }, [comment])
  return (
    <div ref={ref}>
      <Notice tone="warning" icon={<IconAlert />} role="alert" multiline>
        {comment ? `Комментарий изменён: ${comment.by}, ${fmtDocDateTime(comment.at)}\n${comment.text}` : 'Комментарий удалён другим сотрудником'}
      </Notice>
    </div>
  )
}

function AnalysisFiles({ files, onOpen, onGone }) {
  const [error, setError] = useState(null)

  // Ссылка — новая на каждое нажатие: прежняя могла истечь. Файла анализа уже нет (пришёл новый) — перечитываем состояние.
  const download = (file) => {
    setError(null)
    const run = file.source
      ? downloadS3File(file.s3Key, file.name)
      : downloadSignedFile(`doc-check-ai:${file.id}`, file.name, async () => {
        const link = await fetchAnalysisFileLink(file.id, { download: true })
        return { presigned_url: link.url, file_name: link.name }
      })
    run.catch((e) => {
      setError(`Не удалось скачать «${file.name}»: ${e.message}`)
      onGone()
    })
  }

  return (
    <section className="dc-box">
      <h3 className="dc-box-head">Прикреплённые файлы{files.length > 0 && <span className="dc-box-aside">{files.length}</span>}</h3>
      {error && <div className="dc-ai-body"><ActionError>{error}</ActionError></div>}
      {files.length === 0 ? <p className="dc-ai-body dc-ai-empty">Файлов нет</p> : (
        <ul className="dc-files-list dc-ai-files">
          {files.map((f) => (
            <li key={f.id} className="dc-file">
              <span className="dc-file-icon" aria-hidden="true">{f.source ? <IconLink size={14} /> : <PaperclipIcon size={14} />}</span>
              <div className="dc-file-main">
                <button type="button" className="dc-file-name" title={`Открыть: ${f.name}`} onClick={() => onOpen(f)}>{f.name}</button>
                <span className="dc-file-meta">{[SOURCE[f.source], fmtDocDateTime(f.createdAt), formatBytes(f.size)].filter(Boolean).join(' · ')}</span>
              </div>
              <div className="dc-file-actions">
                <button type="button" className="dc-icon-btn dc-file-btn" aria-label={`Скачать ${f.name}`} title="Скачать" onClick={() => download(f)}><IconDownload size={15} /></button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

// Что отдать окну просмотра: файл портала — по ключу хранилища, файл анализа — по ссылке (source).
function previewOf(f) {
  const doc = { id: f.id, file_name: f.name, mime_type: f.mimeType, s3_key: f.source ? f.s3Key : null }
  return { doc, source: f.source ? null : analysisFileSource(f.id) }
}

function AnalysisDialog({ analysis, title, opener, readOnly, onClose }) {
  const { data, error, loading, busy, load, act } = analysis
  const saved = data?.comment?.text || ''
  // draft — набранный и не сохранённый текст; null — поле показывает сохранённый и меняется вместе с ним.
  const [draft, setDraft] = useState(null)
  // Версия комментария, от которой начали набирать: опрос её не меняет, поэтому чужая правка даёт 409, а не затирается.
  const base = useRef(0)
  const [conflict, setConflict] = useState(null)
  const [failure, setFailure] = useState(null) // { place: 'job' | 'contract' | 'comment', text }
  // Договор, выбранный в списке: ID или 'none'; null — не трогали, действует тот, что назвал сервер.
  const [picked, setPicked] = useState(null)
  const contractSelect = useRef(null)
  const [preview, setPreview] = useState(null)
  const area = useRef(null)
  const text = draft ?? saved
  const dirty = draft !== null && draft.trim() !== saved
  const locked = readOnly || !!data?.readOnly
  const job = data?.job
  const result = data?.result
  const active = isActiveJob(job)
  const contract = data?.contract
  // Выбранного договора в свежем списке уже нет — выбирают заново.
  const choice = picked === 'none' || contract?.options.some((c) => c.id === picked) ? picked : null
  const contractValue = choice ?? contract?.selected?.id ?? ''

  // Поле растёт по тексту; появляется оно вместе с состоянием.
  const loaded = !!data
  useEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight + 2}px`
  }, [text, loaded])

  const edit = (value) => {
    if (draft === null) base.current = data.commentVersion
    setDraft(value === saved ? null : value)
  }

  // Действие и разбор ответа. sent — отправленный вместе с ним комментарий (null — не отправляли).
  const perform = async (place, run, sent = null) => {
    setFailure(null)
    const res = await act(run)
    if (!res) return
    if (res.data) {
      setConflict(null)
      if (sent === null) return
      base.current = res.data.commentVersion
      // Пока шёл запрос, могли набрать дальше — это не теряется.
      setDraft((d) => (d === sent ? null : d))
    } else if (res.error.code === 'comment_conflict') {
      base.current = res.error.commentVersion
      setConflict({ comment: res.error.comment })
    } else {
      setFailure({ place, text: res.error.message })
    }
  }

  const save = () => perform('comment', () => saveAnalysisComment(data.requestId, { text: draft.trim(), version: base.current }), draft)
  const request = () => {
    if (canChoose(contract) && !contractValue) {
      setFailure({ place: 'contract', text: 'Выберите основной договор или «Без договора»' })
      contractSelect.current?.focus()
      return undefined
    }
    return perform('job', () => requestAnalysis(data.requestId, {
      ...(dirty ? { comment: draft.trim(), commentVersion: base.current } : {}),
      ...(choice ? { contractId: choice === 'none' ? null : choice } : {}),
    }), dirty ? draft : null)
  }
  const cancel = () => perform('job', () => cancelAnalysis(data.requestId))

  const close = () => {
    if (preview) { setPreview(null); return }
    if (dirty && !window.confirm('Комментарий не сохранён. Закрыть окно?')) return
    onClose()
  }

  return (
    <>
      <Dialog title="ИИ-анализ" size="wide" className="dc-ai" opener={opener} onClose={close}
        footer={<button type="button" className="btn-secondary" onClick={close}>Закрыть</button>}>
        <p className="dc-ai-sub">{title}</p>

        {!data && (loading
          ? <p className="dc-ai-empty" role="status">Загрузка…</p>
          : (
            <>
              <ActionError>Не удалось загрузить анализ: {error?.message}</ActionError>
              <div className="dc-ai-actions"><button type="button" className="btn-primary" onClick={load}>Повторить</button></div>
            </>
          ))}

        {data && (
          <>
            <section className="dc-box">
              <h3 className="dc-box-head">ИИ-вердикт{result && <span className="dc-box-aside">{fmtDocDateTime(result.at)}</span>}</h3>
              <div className="dc-ai-body">
                <JobNotice data={data} />
                {result ? <p className="dc-ai-verdict">{result.verdict}</p>
                  : !job && <p className="dc-ai-empty">Анализа пока нет</p>}
                {contract && (
                  <MainContract contract={contract} editable={!locked && !active} value={contractValue} selectRef={contractSelect}
                    error={failure?.place === 'contract' ? failure.text : null}
                    onChange={(value) => { setPicked(value); setFailure((f) => (f?.place === 'contract' ? null : f)) }} />
                )}
                {failure?.place === 'job' && <ActionError>{failure.text}</ActionError>}
                {!locked && (
                  <div className="dc-ai-actions">
                    {job?.state === 'waiting' && <button type="button" className="btn-secondary" disabled={busy} onClick={cancel}>Отозвать заявку</button>}
                    {!job && !result && <button type="button" className="btn-primary" disabled={busy} onClick={request}>Оставить заявку</button>}
                    {!active && (result || job?.state === 'failed') && (
                      <button type="button" className={data.outdated || job?.state === 'failed' ? 'btn-primary' : 'btn-secondary'} disabled={busy} onClick={request}>Запросить повторно</button>
                    )}
                  </div>
                )}
              </div>
            </section>

            <AnalysisFiles files={result?.files || []} onOpen={(f) => setPreview(previewOf(f))} onGone={load} />

            <section className="dc-box">
              <h3 className="dc-box-head">
                <label htmlFor="dc-ai-comment">Комментарий юриста</label>
                {data.comment && <span className="dc-box-aside">{data.comment.by}, {fmtDocDateTime(data.comment.at)}</span>}
              </h3>
              <div className="dc-ai-body">
                {conflict && <CommentConflict comment={conflict.comment} />}
                <textarea id="dc-ai-comment" ref={area} className="dc-ai-comment" rows={3} maxLength={COMMENT_MAX} value={text} readOnly={locked}
                  placeholder="Введите комментарий" aria-describedby="dc-ai-comment-hint" onChange={(e) => edit(e.target.value)} />
                {failure?.place === 'comment' && <ActionError>{failure.text}</ActionError>}
                <div className="dc-ai-actions">
                  <span id="dc-ai-comment-hint" className="dc-ai-hint">Учитывается при следующем анализе</span>
                  {!locked && <button type="button" className="btn-primary" disabled={!dirty || busy} onClick={save}>Сохранить</button>}
                </div>
              </div>
            </section>
          </>
        )}
      </Dialog>
      {preview && createPortal(
        <div className="dc-ai-preview ui-work"><S3DocumentPreview key={preview.doc.id} doc={preview.doc} source={preview.source} onClose={() => setPreview(null)} /></div>,
        document.body,
      )}
    </>
  )
}

// Кнопка «ИИ-анализ» и её окно. Показывать ли их по роли, решает карточка; readOnly — заявка удалена.
export default function DocCheckAiAnalysis({ requestId, title, readOnly = false, refreshKey }) {
  const analysis = useAnalysis(requestId, refreshKey)
  const [opener, setOpener] = useState(null)
  usePolling(!!opener && isActiveJob(analysis.data?.job), analysis.load)
  if (!analysis.shown) return null
  const badge = badgeOf(analysis.data)
  const open = (e) => {
    setOpener(e.currentTarget)
    analysis.load()
  }
  return (
    <>
      <button type="button" className="btn-secondary dc-ai-open" aria-haspopup="dialog" onClick={open}>
        ИИ-анализ
        {badge && <span className={`dc-ai-badge is-${badge.tone}`}><span>{badge.text}</span></span>}
      </button>
      {opener && <AnalysisDialog analysis={analysis} title={title} opener={opener} readOnly={readOnly} onClose={() => setOpener(null)} />}
    </>
  )
}
