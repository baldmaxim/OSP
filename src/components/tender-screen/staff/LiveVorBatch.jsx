import { useEffect,useRef,useState } from 'react'
import { estimat } from '../../../api/estimat'
import { currentLinkOf, releaseRequestKey, finishReleaseRequest, beginReleaseIntent, finishReleaseIntent, releasePointerMatches, currentReleaseLink, releasePointerNotice, liveScopeDenied, freshLiveLink, releaseBookReady, releaseBookReason } from '../../../utils/estimatLiveUiModel'

export default function LiveVorBatch({summary,summaryError,allowed,reload,blocked=false,onBusyChange,accessKey,onPointerResult}){
  const [busy,setBusy]=useState(false),[result,setResult]=useState([]),[readError,setReadError]=useState(false)
  const batch=useRef(null),controller=useRef(null),running=useRef(false),mounted=useRef(true)
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;controller.current?.abort()}},[accessKey])
  useEffect(()=>{onBusyChange?.(busy);return()=>onBusyChange?.(false)},[busy,onBusyChange])
  const scopeDenied=liveScopeDenied(summaryError)
  // При отказе охвата имена ранее обработанных слотов больше не доступны;
  // убираем их синхронно из рендера, затем сбрасываем и прерываем попытку.
  useEffect(()=>{if(scopeDenied){controller.current?.abort();batch.current=null;setResult([]);setReadError(false);setBusy(false)}},[scopeDenied])
  // Пока идёт фоновый опрос сводки, вызывающий передаёт allowed=false без ошибки, а прежняя сводка остаётся на экране. Право на действие
  // за жизнь компонента не меняется (смена прав меняет accessKey), поэтому подтверждённое право держим до ошибки чтения: кнопку
  // блокирует только своё действие (busy, blocked). Устаревшее основание отсекает сервер по expectedContentToken.
  const confirmedKey=useRef(null)
  if(allowed)confirmedKey.current=accessKey
  else if(summaryError)confirmedKey.current=null
  const granted=allowed||!summaryError&&confirmedKey.current===accessKey
  const slots=summary?.slots||[]
  const targets=slots.filter(s=>!s.archivedAt&&freshLiveLink(currentLinkOf(s),summary?.intervalSec))
    .map(s=>({name:s.name,slotId:s.slotId,link:currentLinkOf(s),token:currentLinkOf(s).source.contentToken}))
  const canBatchBase=!scopeDenied&&granted&&summary?.enabled&&summary.canEdit&&!summary.readOnly&&!summary.deletedAt&&
    ['Заявка на тендер','Подготовка ВОР','Идет тендерная процедура','Подведение итогов'].includes(summary.status)&&targets.length>0
  // Выпуск — книга EstiMat: без операции книги пакет послал бы N запросов, и каждый получил бы отказ.
  const canBatch=!!canBatchBase&&releaseBookReady(summary)
  const bookNote=canBatchBase?releaseBookReason(summary):null
  const createAll=async()=>{
    if(!canBatch||blocked||running.current)return
    running.current=true;setBusy(true);setResult([]);setReadError(false)
    const fingerprint=JSON.stringify(targets.map(t=>[t.link.linkId,t.token]))
    const batchFingerprint='batch:'+accessKey+':'+fingerprint
    if(batch.current?.fingerprint!==batchFingerprint)batch.current={fingerprint:batchFingerprint,batchId:releaseRequestKey(batchFingerprint),done:new Map()}
    const attempt=batch.current
    let allSucceeded=true
    const outcomes=[]
    const ac=new AbortController();controller.current=ac
    const report=row=>{outcomes.push(row);if(mounted.current&&!ac.signal.aborted)setResult([...outcomes])}
    try{
      for(const target of targets){
        if(ac.signal.aborted){allSucceeded=false;break}
        const linkId=target.link.linkId
        if(!freshLiveLink(target.link,summary.intervalSec)){
          allSucceeded=false;report({name:target.name,slotId:target.slotId,linkId,text:'Снимок ВОР устарел. Повторите проверку.',ok:false});continue
        }
        const previous=attempt.done.get(linkId)
        // Ранее выполненный слот допустимо пропустить только пока его
        // указатель совпадает с выпуском этой частично завершённой команды.
        if(previous&&target.link.lastReleaseId===previous){report({name:target.name,slotId:target.slotId,linkId,releaseId:previous,text:'Выпуск сформирован',ok:true});continue}
        attempt.done.delete(linkId)
        const key=beginReleaseIntent({accessKey,link:target.link,token:target.token,batchId:attempt.batchId})
        try{
          const response=await estimat.createRelease(linkId,{expectedContentToken:target.token,batchId:attempt.batchId},
            {signal:ac.signal,idempotencyKey:key})
          finishReleaseIntent(linkId,key)
          if(response?.releaseId)attempt.done.set(linkId,response.releaseId)
          report({name:target.name,slotId:target.slotId,linkId,releaseId:response?.releaseId,text:'Выпуск сформирован',ok:true})
        }catch(err){
          allSucceeded=false
          if(ac.signal.aborted)break
          report({name:target.name,slotId:target.slotId,linkId,text:err.message,ok:false})
        }
      }
      if(ac.signal.aborted)return
      // null — не прочиталось или это чтение вытеснил начавшийся позже фоновый опрос (ответ старого запроса хук отбрасывает,
      // поэтому результат действия он не затрёт). Различить их нечем — читаем ещё раз.
      const actual=await reload()||(ac.signal.aborted?null:await reload())
      if(ac.signal.aborted)return
      if(!actual){allSucceeded=false;if(mounted.current)setReadError(true)}
      else for(const row of outcomes){
        if(!row.ok)continue
        const matches=releasePointerMatches(actual,row.slotId,row.linkId,row.releaseId)
        onPointerResult?.(row.linkId,matches)
        if(matches)continue
        attempt.done.delete(row.linkId);allSucceeded=false
        const actualLink=currentReleaseLink(actual,row.slotId)
        if(actualLink&&actualLink.linkId!==row.linkId)onPointerResult?.(actualLink.linkId,false)
        row.ok=false;row.text=releasePointerNotice(actual,row.slotId,row.linkId)
      }
      if(mounted.current&&!ac.signal.aborted)setResult([...outcomes])
      if(allSucceeded&&!ac.signal.aborted){finishReleaseRequest(batchFingerprint,attempt.batchId);batch.current=null}
    }finally{running.current=false;if(mounted.current)setBusy(false)}
  }
  if(scopeDenied||!slots.length&&!result.length)return null
  return <>
    {!!slots.length&&<div className="lv-batch"><button className="btn-secondary btn-sm" disabled={!canBatch||busy||blocked} aria-describedby={bookNote?'lv-batch-book-note':undefined} onClick={createAll}>{busy?'Формирование…':'Сформировать все'}</button>
      <span className="lv-note">Связь с источником задаётся в EstiMat.</span>
      {bookNote&&<span className="lv-note lv-release-reason" id="lv-batch-book-note">{bookNote}</span>}
      {canBatch&&<span className="lv-note">Проверьте предупреждения о единицах в карточках ВОР.</span>}</div>}
    {result.length>0&&<div role="status" className="lv-note">{result.map((r,i)=><div key={i} className={!r.ok?'lv-alert':''}>{r.name}: {r.text}</div>)}</div>}
    {readError&&<div role="alert" className="lv-alert">Не удалось перечитать состояние выпусков. Повторите чтение.</div>}
  </>
}
