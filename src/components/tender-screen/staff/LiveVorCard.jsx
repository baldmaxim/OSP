import { useEffect, useMemo, useRef, useState } from 'react'
import { estimat } from '../../../api/estimat'
import { ESTIMAT_ERROR_TEXT } from '../../../api/estimatClient'
import { useEstimatLiveDetail } from '../../../hooks/useEstimatLive'
import { liveBadge, displayLinkOf, currentLinkOf, liveActions, publicationReason, estimateVersionFor, beginReleaseIntent, finishReleaseIntent, releasePointerMatches, currentReleaseLink, releasePointerNotice, observedPublication, liveScopeDenied, confirmedAcknowledgement, lastReleaseOf, freshLiveDetail, canShowLivePrices, sameLiveDetailContext, sameLiveDetailState, estimatUnitWarning, releaseOriginLabel, releaseHeaderHint } from '../../../utils/estimatLiveUiModel'
import { downloadSignedFile } from '../../FileDownload'
import { releaseFileName } from '../../../utils/liveVorXlsx'
import { releaseView } from '../../../utils/estimatReleaseView'
import LiveVorTable from './LiveVorTable'
import { ChangeValues } from './liveVorText'
import './LiveVor.css'

const dt = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'
const dateOnly = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleDateString('ru-RU') : ''
export function LiveBadge({ link,intervalSec,now }) {
  const badge = liveBadge(link,intervalSec,now)
  return <span className={`lv-badge lv-${badge.tone}`}>{badge.text}</span>
}
// Происхождение выпуска: «Книга EstiMat» у новых выпусков (estimat-book-1), у прежних — без подписи.
function ReleaseOrigin({ release }) {
  const label = releaseOriginLabel(release)
  return label ? <span className="lv-badge lv-muted lv-origin">{label}</span> : null
}
// Шапка книги читается в момент выпуска; повтор готового выпуска того же состава отдаёт прежний файл.
function ReleaseHeaderHint({ release }) {
  const hint = releaseHeaderHint(release, dateOnly(release?.createdAt))
  return hint ? <div className="lv-note lv-header-hint">{hint}</div> : null
}
function DiffSummary({ detail }) {
  const d = detail?.diff
  if (!d) return null
  const c = d.counts || {}
  const oldFilters=detail.basis?.filters, nextFilters=detail.content?.filters
  const filterChanges=oldFilters&&nextFilters&&(d.filterChanged||d.filterLabelsChanged)
    ? Object.keys(nextFilters).filter(k=>JSON.stringify(oldFilters[k])!==JSON.stringify(nextFilters[k]))
      .map(k=>({field:'filters.'+k,before:oldFilters[k],after:nextFilters[k]})) : []
  return <div className="lv-diff-summary">
    <span>Добавлено: <b>{c.added || 0}</b></span><span>Изменено: <b>{c.changed || 0}</b></span>
    <span>Исключено: <b>{c.excluded || 0}</b></span><span>Порядок: <b>{c.reordered || 0}</b></span>
    {d.filterChanged && <span className="lv-warn">Изменён отбор ВОР</span>}
    {d.filterLabelsChanged && <span>Изменены подписи отбора</span>}
    {d.schemaChanged && <span className="lv-warn">Изменилась схема хэша, сравнение по значениям</span>}
    {d.tokenChanged && !c.added && !c.changed && !c.excluded && !c.reordered && <span className="lv-warn">Токен состава изменился</span>}
    {d.headerChanges?.length > 0 && <ChangeValues changes={d.headerChanges} />}
    <ChangeValues changes={filterChanges}/>
  </div>
}

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
// Выпуск — в оформлении книги ВОР EstiMat: сохранённая машинная книга пересобирается в браузере (liveVorXlsx.js).
// Не узнана или не собралась — отдаём исходный файл. source — { name, vorNo } связи на случай неузнанной книги.
function download(release, source, documentName) {
  const fallback = releaseFileName({ ...source, seq: release.seq, createdAt: release.createdAt })
  return downloadSignedFile(`estimat-release:${release.releaseId}`, fallback, () => estimat.downloadRelease(release.releaseId), async blob => {
    try {
      const built = await releaseView(await blob.arrayBuffer(), { documentName, seq: release.seq, createdAt: release.createdAt, createdAtText: dt(release.createdAt) })
      if (built) return { blob: new Blob([built.bytes], { type: XLSX_MIME }), name: built.name }
    } catch (err) { console.error('Оформление выпуска ВОР:', err) }
    return { blob, name: fallback }
  })
}
// summaryLoading — сводка не подтверждена (ошибка последнего чтения): цены и действия ждут успешного чтения.
// Фоновый опрос сводки сам по себе его не включает.
export default function LiveVorCard({ summary, summaryLoading=false, slot, accessKey, canEdit, canLoad, canPrices, onReload, loadVersions, onLoadPending, onLoadFailed, onLoaded, onPublished, onActionMessage, blockedReleaseLinks, onPointerResult, loadedContent, loadedCount, loadedVersionSeq, loadedConfirmed, onBusyChange, allowLoadedView = true }) {
  const [baselineChoice,setBaselineChoice]=useState(null)
  const [mode, setMode] = useState('live')
  const [onlyChanges, setOnlyChanges] = useState(false)
  const [historyLinkId, setHistoryLinkId] = useState(null)
  const link = slot.links?.find(x => x.linkId === historyLinkId) || displayLinkOf(slot)
  const current = currentLinkOf(slot)
  const baseline=baselineChoice?.linkId===link?.linkId&&lastReleaseOf(link)?baselineChoice.value:'ack'
  // Контекст детали (доступ, объект, целевая версия, состояние связи) — полный сброс. Очередная проверка
  // источника и смена базисов — перечитывание в фоне: таблица и прокрутка остаются до нового ответа.
  const detail = useEstimatLiveDetail({ linkId: link?.linkId, baseline, allowed: !!link,
    accessKey: JSON.stringify([accessKey, summary.enabled, summary.readOnly, summary.objectId, slot.targetVersion, link?.state, link?.current]),
    refreshKey: JSON.stringify([link?.source?.checkedAt, link?.source?.okAt, link?.source?.status, link?.source?.contentToken,
      link?.source?.archived, link?.source?.deletionMarked, link?.fresh, link?.acknowledgedToken, link?.acknowledgedAt,
      link?.releasedToken, link?.lastReleaseId, link?.priceChanged]) })
  const [busy, setBusy] = useState(null)
  const busyRef = useRef(false)
  const actionAbort = useRef(null)
  const alive = useRef(true)
  const [message, setMessage] = useState(null)
  const [loadDialog, setLoadDialog] = useState(null)
  const loadDialogRef = useRef(null)
  const loadDialogOpen = !!loadDialog
  useEffect(() => {
    if (loadDialogOpen) loadDialogRef.current?.focus()
  }, [loadDialogOpen])
  useEffect(() => { alive.current = true; return () => { alive.current = false; actionAbort.current?.abort() } }, [])
  const [historyOpen, setHistoryOpen] = useState(false)
  useEffect(() => { onBusyChange?.(!!busy); return () => onBusyChange?.(false) }, [busy, onBusyChange])
  const now=Date.now() // любой из таймеров сводки/детали обновляет возраст
  const contextValid=sameLiveDetailContext(summary,slot,link,detail.data)
  // Деталь подтверждена: прочитана без ошибки, а при фоновом перечитывании — совпадает со сводкой по состоянию.
  const detailSettled = !detail.error && (!detail.loading || sameLiveDetailState(link, detail.data))
  // Повтор детали не отменяет уже полученный отказ в доступе. Только
  // подтверждённая деталь той же связи снимает его.
  const detailAccess=useRef(new Set())
  if(liveScopeDenied(detail.error))detailAccess.current.add(link?.linkId)
  else if(contextValid&&!detail.error&&!detail.loading)detailAccess.current.delete(link?.linkId)
  const actions = liveActions({ summary, slot, link, detail: mode === 'live' && detailSettled ? detail.data : null, canEdit, canLoad, detailConfirmed: contextValid && detailSettled, detailDenied:detailAccess.current.has(link?.linkId)||!!(detail.data&&!contextValid), busy: !!busy||summaryLoading, now })
  const release = actions.releaseRecord
  const blockReleaseActions=!!blockedReleaseLinks?.has(link?.linkId)
  const currentContent = contextValid?detail.data?.content:null
  // Разные единицы у одного наименования: справочник книги EstiMat берёт первую. Предупреждение, не блокировка.
  const unitWarning = useMemo(() => estimatUnitWarning(currentContent), [currentContent])
  const bookNoteId = `lv-book-note-${slot.slotId}`
  const freshContent = detailSettled && freshLiveDetail(summary, slot, link, detail.data, now)
  const shownPrices = !summaryLoading && canPrices && freshContent && canShowLivePrices(summary,slot,link,detail.data,now) ? detail.data.prices : null
  const notify=(value)=>{if(alive.current)setMessage(value);onActionMessage?.(value)}
  const run = async (name, operation, after) => {
    if (busyRef.current) return
    if((name==='ack'||name==='release')&&!freshLiveDetail(summary,slot,link,detail.data)){
      notify({ok:false,text:'Снимок ВОР устарел. Повторите проверку.'});return
    }
    busyRef.current = true
    setBusy(name); notify(null)
    const ac = new AbortController(); actionAbort.current = ac
    const publicationIntent=name==='publish'?{slotId:slot.slotId,releaseId:release.releaseId,previousId:slot.currentPublication?.publicationId??null}:null
    try {
      let result
      try { result=await operation(ac.signal) }
      catch(err) {
        if(name==='load')await onLoadFailed?.(err)
        if(name==='publish'){
          // Ответ мог потеряться после COMMIT. Не повторяем POST: даже при
          // ошибке перечитываем обычные файлы и подтверждённый указатель.
          const actual=!ac.signal.aborted&&alive.current?await onReload():null
          let filesRead=true
          try{await after?.(actual)}catch{filesRead=false}
          if(!ac.signal.aborted){
            const confirmed=observedPublication(actual,publicationIntent.slotId,publicationIntent.releaseId,{previousId:publicationIntent.previousId,requireNew:true})
            const uncertain=err?.status===0||err?.status>=500
            if(confirmed)notify({ok:filesRead,text:'Текущая публикация этого выпуска подтверждена повторным чтением.'+(filesRead?'':' Не удалось перечитать счётчик или список файлов; повторите чтение.')})
            else notify({ok:false,text:(uncertain?'Исход публикации не подтверждён. '+(actual?'Проверьте текущий файл линии.':'Не удалось перечитать состояние.'):err.message||'Публикация не выполнена.')+(filesRead?'':' Не удалось перечитать счётчик или список файлов; повторите чтение.')})
          }
          return
        }
        if(!ac.signal.aborted&&alive.current){
          await onReload()
          notify({ok:false,text:err.message||'Операция не выполнена'})
        }
        return
      }
      // Успех команды и результат перечитывания — разные факты.
      let readError=false
      if(name!=='publish')try { await after?.() } catch { readError=true }
      if(!alive.current||ac.signal.aborted)return
      const text={ack:'Просмотр отмечен',release:'Выпуск сформирован',publish:'Выпуск опубликован',load:release?.empty ? 'ВОР для сравнения КП очищена' : 'ВОР для сравнения КП обновлена',unlink:'Связь отвязана',
        refresh:result?.refreshedCount>0?'Проверка поставлена в очередь':'Проверка уже выполнена или не поставлена в очередь'}[name]
      const actual=await onReload()
      if(name==='publish')try { await after?.(actual) } catch { readError=true }
      if(!alive.current||ac.signal.aborted)return
      if(name==='release'&&actual&&!releasePointerMatches(actual,slot.slotId,link.linkId,result?.releaseId)) {
        onPointerResult?.(link.linkId,false)
        const actualLink=currentReleaseLink(actual,slot.slotId)
        if(actualLink&&actualLink.linkId!==link.linkId)onPointerResult?.(actualLink.linkId,false)
        notify({ok:false,text:releasePointerNotice(actual,slot.slotId,link.linkId)})
      } else if(name==='publish'&&actual&&!observedPublication(actual,publicationIntent.slotId,publicationIntent.releaseId,{resultId:result?.publicationId||null})) {
        notify({ok:false,text:'Публикация выполнена, но текущий файл линии уже изменился.'+(readError?' Не удалось перечитать счётчик или список файлов.':'')})
      } else {
        if(name==='release'&&actual)onPointerResult?.(link.linkId,true)
        notify({ok:!!actual&&!readError,text:text+(actual&&!readError?'.':'. Не удалось перечитать состояние. Повторите чтение.')})
      }
    } finally { busyRef.current=false;if(alive.current)setBusy(null) }
  }
  const create = () => {
    const token = detail.data.link.source.contentToken
    const idempotencyKey = beginReleaseIntent({accessKey,link,token})
    run('release', async signal => {
      const result=await estimat.createRelease(link.linkId,{expectedContentToken:token},{signal,idempotencyKey})
      finishReleaseIntent(link.linkId,idempotencyKey)
      return result
    })
  }
  const downloadRelease = async (r, source) => {
    try { await download(r, source, slot.name) }
    catch { notify({ok:false,text:'Не удалось скачать выпуск. Повторите скачивание.'}) }
  }
  const prepareLoad = async () => {
    if (busyRef.current || !actions.load || blockReleaseActions) return
    busyRef.current = true; setBusy('load-prepare'); setMessage(null)
    try {
      const versions = await loadVersions()
      if (alive.current) setLoadDialog({ name: slot.estimateName || slot.name, versions, release, targetVersion: slot.targetVersion })
    } catch (err) { if (alive.current) setMessage({ ok: false, text: err.message || 'Не удалось подтвердить версию ВОР' }) }
    finally { busyRef.current = false; if (alive.current) setBusy(null) }
  }
  const performLoad = () => {
    if (!loadDialog || !actions.load || blockReleaseActions || loadDialog.targetVersion !== slot.targetVersion) { setLoadDialog(null); return }
    const name = loadDialog.name.trim()
    let expected
    try { expected = estimateVersionFor(loadDialog.versions, name) } catch (err) { setMessage({ ok: false, text: err.message }); return }
    const chosen = loadDialog
    setLoadDialog(null)
    onLoadPending?.()
    run('load', signal => estimat.loadEstimate(chosen.release.releaseId, {
      expectedTargetVersion: chosen.targetVersion, estimateName: slot.estimateName ? undefined : name, expectedEstimateVersion: expected,
    }, { signal }), () => onLoaded(name))
  }
  const history = (slot.links || []).flatMap(l => (l.releases || []).map(r => ({ ...r, sourceName: l.sourceName, linkId: l.linkId }))).sort((a,b)=>b.seq-a.seq)
  const { publication } = actions
  const publishedRelease = publication && history.find(r => r.releaseId === publication.releaseId)
  let publicationText = 'Публикация не подтверждена'
  if (publication === null) publicationText = 'Выпуск ещё не опубликован'
  else if (publication) publicationText = publishedRelease ? `Выпуск №${publishedRelease.seq} опубликован` : 'Файл опубликован'

  let comparisonText = 'Версия не подтверждена'
  if (loadedConfirmed) {
    if (loadedVersionSeq != null) comparisonText = `Версия ${loadedVersionSeq}`
    else comparisonText = loadedCount > 0 ? 'ВОР загружена' : 'ВОР ещё не загружена'
  }
  const releasePrimary = actions.release && (!release || release.contentToken !== link?.source?.contentToken || !!actions.legacyReleaseNote)
  const canPublishRelease = actions.publish && !blockReleaseActions
  const publishPrimary = canPublishRelease && !releasePrimary
  const loadTitle = loadDialog?.release.empty ? 'Очистить текущий состав' : 'Обновить ВОР для сравнения КП'
  return <section className="lv-card" aria-label="Живая ВОР EstiMat">
    <div className="lv-title-row"><div><h3>{slot.name}</h3><span className="lv-subtitle">Живая ВОР · связь задаётся в EstiMat</span></div></div>
    {!summary.enabled && <div className="lv-alert">{summary.publicationEnabled===true?'Чтение EstiMat недоступно. Готовые выпуски доступны в пределах разрешённых действий.':ESTIMAT_ERROR_TEXT[summary.disabledReason] || 'Интеграция недоступна. Сохранённые данные доступны для просмотра.'}</div>}
    <dl className="lv-statuses" aria-label="Состояние ВОР">
      <div className="lv-status lv-status-source">
        <dt>Состав EstiMat</dt>
        <dd><LiveBadge link={currentContent && contextValid && detailSettled && !freshContent ? { ...link, fresh: false } : link} intervalSec={summary.intervalSec} now={now}/></dd>
        {link?.source?.okAt && <dd className="lv-note">Успешная проверка {dt(link.source.okAt)}</dd>}
        {actions.releaseBookNote && <dd className="lv-note lv-release-reason" id={bookNoteId}>{actions.releaseBookNote}</dd>}
        {actions.legacyReleaseNote && <dd className="lv-note lv-release-legacy">{actions.legacyReleaseNote}</dd>}
        <dd className="lv-status-action"><button type="button" className={releasePrimary ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'} disabled={!actions.release} aria-describedby={actions.releaseBookNote ? bookNoteId : undefined} onClick={create}>Сформировать выпуск</button></dd>
      </div>
      <div className="lv-status lv-status-publication">
        <dt>Файл участникам</dt>
        <dd><span className={`lv-badge ${publication ? 'lv-ok' : 'lv-muted'}`}>{publicationText}</span></dd>
        {release && !actions.samePublication && <>
          <dd className="lv-note">Сформирован выпуск №{release.seq}</dd>
          <dd className="lv-status-action"><button type="button" className={publishPrimary ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'} disabled={!canPublishRelease}
            onClick={()=>window.confirm(`Опубликовать выпуск №${release.seq} участникам? Файл ВОР «${slot.name}» станет новой версией документа сразу. Позиции появятся после штатного разбора (около 10 минут). Прежние файлы и КП сохранятся.`) && run('publish',signal=>estimat.publish(release.releaseId,slot.targetVersion,{signal}),onPublished)}>
            {release.publishedAt ? 'Повторно опубликовать' : 'Опубликовать участникам'}
          </button></dd>
        </>}
      </div>
      {allowLoadedView && <div className="lv-status lv-status-comparison">
        <dt>ВОР для сравнения КП</dt>
        <dd><span className="lv-badge lv-muted">{comparisonText}</span></dd>
        {loadedConfirmed && loadedVersionSeq != null && loadedCount === 0 && <dd className="lv-note">В версии нет строк</dd>}
        {release && <dd className="lv-status-action"><button type="button" className="btn-secondary btn-sm" disabled={!actions.load||blockReleaseActions} onClick={prepareLoad}>
          {release.empty ? 'Очистить загруженный состав' : 'Обновить ВОР для сравнения КП'}
        </button></dd>}
      </div>}
    </dl>
    {unitWarning && <div className="lv-warn lv-unit-warning" role="note">{unitWarning}</div>}
    {link && <div className="lv-meta">
      <div><b>Источник:</b> ВОР EstiMat №{link.sourceVorNo} · {link.source?.name || link.sourceName}</div>
      <div><b>Связь получена:</b> {dt(link.linkedAt)}{link.linkedByName && ` · ${link.linkedByName}`}</div>
      <div><b>Просмотрено:</b> {link.acknowledgedAt ? dt(link.acknowledgedAt) : '—'}{link.acknowledgedByName && ` · ${link.acknowledgedByName}`}</div>
      {!summaryLoading&&freshContent&&confirmedAcknowledgement(summary,slot,link,detail.data,now)&& <div className="lv-note">Просмотр отмечен. Состав отличается от последнего выпуска или ещё не выпущен.</div>}
      {link.priceChanged && <div className="lv-warn">Сметные цены изменились</div>}
    </div>}
    <div className="lv-actions">
      <button className="btn-secondary btn-sm" disabled={!actions.refresh} onClick={()=>run('refresh',signal=>estimat.refresh(summary.tenderId,{signal}))}>Проверить сейчас</button>
      <button className="btn-secondary btn-sm" disabled={!actions.acknowledge} onClick={()=>run('ack',signal=>estimat.acknowledge(link.linkId,detail.data.link.source.contentToken,{signal}))}>Отметить просмотренным</button>
      <button className="btn-secondary btn-sm" disabled={!actions.unlink} onClick={()=>window.confirm('Отвязать источник EstiMat? Загруженный состав и история выпусков сохранятся.') && run('unlink',signal=>estimat.unlink(link.linkId,slot.targetVersion,{signal}))}>Отвязать</button>
    </div>
    {release && <div className="lv-release">
      <div><strong>Выпуск №{release.seq}</strong> · {dt(release.createdAt)}{release.createdByName && ` · ${release.createdByName}`}<ReleaseOrigin release={release}/></div>
      <ReleaseHeaderHint release={release}/>
      {summary.publicationReady!==true&&<div className="lv-warn">Схема публикации и загрузки выпуска недоступна.</div>}
      {summary.publicationReady===true&&summary.publicationEnabled===true&&summary.canPublish!==true&&summary.publicationStorageReady!==true&&<div className="lv-warn">Хранилище публикаций недоступно.</div>}
      {publicationReason(release) && <div className="lv-warn">{publicationReason(release)}</div>}
      <div className="lv-actions">
        <button className="btn-secondary btn-sm" onClick={()=>downloadRelease(release,{name:link?.source?.name||link?.sourceName,vorNo:link?.sourceVorNo})}>Скачать выпуск</button>
      </div>
    </div>}
    {busy && <div role="status" className="lv-note">Выполняется операция…</div>}
    {detail.error && <div role="alert" className="lv-alert">{detail.error.message} <button className="btn-secondary btn-sm" onClick={()=>detail.reload()}>Повторить</button></div>}
    {message && <div role={message.ok ? 'status' : 'alert'} className={message.ok ? 'lv-note' : 'lv-alert'}>{message.text}</div>}
    {loadDialog && <div className="lv-dialog" role="dialog" aria-label={loadTitle} ref={loadDialogRef} tabIndex={-1}>
      <h4>{loadTitle}</h4>
      <label>Документ ВОР <input value={loadDialog.name} onChange={e=>setLoadDialog(v=>({...v,name:e.target.value}))} disabled={!!slot.estimateName} maxLength={500}/></label>
      <p>Выпуск №{loadDialog.release.seq}. {loadDialog.release.empty ? 'Текущие позиции будут очищены.' : (
        loadDialog.versions.some(v=>v.estimate_name===loadDialog.name.trim() && v.superseded_at==null) ? 'Текущая версия для сравнения КП будет заменена.' : 'Будет создана версия для сравнения КП.'
      )} КП прежних версий сохранятся.</p>
      <div className="lv-actions"><button className="btn-secondary" onClick={()=>setLoadDialog(null)}>Отмена</button>
        <button className="btn-primary" disabled={!loadDialog.name.trim() || !!busy || loadDialog.targetVersion!==slot.targetVersion || !actions.load||blockReleaseActions} onClick={performLoad}>Подтвердить</button></div>
    </div>}
    {allowLoadedView && <div className="lv-modes" role="group" aria-label="Состав ВОР">
      <button className={mode==='live'?'active':''} onClick={()=>setMode('live')}>Живая ВОР</button>
      <button className={mode==='loaded'?'active':''} onClick={()=>setMode('loaded')}>Загруженный состав{loadedVersionSeq!=null ? ` · версия ${loadedVersionSeq}` : ''}{loadedCount != null ? ` (${loadedCount})` : ''}</button>
    </div>}
    {mode==='loaded' ? loadedContent : <>
      {slot.links?.length>1 && <label className="lv-select">Связь <select value={link?.linkId || ''} onChange={e=>{setBaselineChoice(null);setHistoryLinkId(e.target.value===current?.linkId?null:e.target.value)}} disabled={!!busy}>
        {slot.links.map(l=><option key={l.linkId} value={l.linkId}>{l.sourceName} · {l.state==='active'?'текущая':l.state==='frozen'?'заморожена':'история'}</option>)}
      </select></label>}
      <div className="lv-compare"><label>Сравнение <select aria-label="Базис сравнения" value={baseline} onChange={e=>setBaselineChoice({linkId:link.linkId,value:e.target.value})} disabled={!!busy}>
        <option value="ack">С последней отметкой о просмотре</option><option value="release" disabled={!lastReleaseOf(link)}>С последним выпуском</option></select></label>
        <label><input type="checkbox" checked={onlyChanges} onChange={e=>setOnlyChanges(e.target.checked)}/> Только изменения</label></div>
      {detail.loading && !detail.data && <div className="lv-note">Загрузка состава…</div>}
      {detail.data&&!contextValid&&<div role="alert" className="lv-alert">Контекст связи изменился. Повторите чтение. <button className="btn-secondary btn-sm" onClick={()=>onReload()}>Повторить</button></div>}
      {detail.data && contextValid && <>
        {currentContent&&!freshContent&&<div className="lv-alert">Последний успешный снимок от {dt(detail.data?.link?.source?.okAt)} · данные не актуализированы.</div>}
        {!currentContent && <div className="lv-note">Сохранённый базис. Текущий состав недоступен.</div>}
        <DiffSummary detail={detail.data}/>
        <LiveVorTable content={currentContent || detail.data.basis} diff={currentContent ? detail.data.diff : null} onlyChanges={currentContent ? onlyChanges : false} prices={shownPrices} isBasis={!currentContent} isStale={!!currentContent&&!freshContent}/>
      </>}
    </>}
    {history.length>0 && <div className="lv-history"><button className="btn-secondary btn-sm" aria-expanded={historyOpen} onClick={()=>setHistoryOpen(v=>!v)}>История выпусков ({history.length})</button>
      {historyOpen && history.map(r=><div className="lv-history-row" key={r.releaseId}><span>№{r.seq} · {r.sourceName} · {dt(r.createdAt)}{r.publishedAt && ` · опубликован ${dt(r.publishedAt)}`}<ReleaseOrigin release={r}/></span>
        <button className="btn-secondary btn-sm" onClick={()=>downloadRelease(r,{name:r.sourceName,vorNo:slot.links?.find(l=>l.linkId===r.linkId)?.sourceVorNo})}>Скачать</button>
        <ReleaseHeaderHint release={r}/>
        {Array.isArray(r.publications)&&r.publications.length>0&&<div className="lv-note">Публикации: {r.publications.map(p=>dt(p.publishedAt)+(p.publicationId===slot.currentPublication?.publicationId?' (текущая)':'')).join('; ')}</div>}
        </div>)}</div> }
  </section>
}
