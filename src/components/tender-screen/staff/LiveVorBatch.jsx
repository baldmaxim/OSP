import { useEffect,useRef,useState } from 'react'
import { estimat } from '../../../api/estimat'
import { currentLinkOf, releaseRequestKey } from '../../../utils/estimatLiveUiModel'

export default function LiveVorBatch({summary,allowed,reload,blocked=false,onBusyChange,accessKey}){
  const [busy,setBusy]=useState(false),[result,setResult]=useState([])
  const batch=useRef(null),controller=useRef(null),running=useRef(false),mounted=useRef(true)
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;controller.current?.abort()}},[accessKey])
  useEffect(()=>{onBusyChange?.(busy);return()=>onBusyChange?.(false)},[busy,onBusyChange])
  const slots=summary?.slots||[]
  const targets=slots.filter(s=>!s.archivedAt&&currentLinkOf(s)?.fresh&&currentLinkOf(s)?.source?.contentToken)
    .map(s=>({name:s.name,linkId:currentLinkOf(s).linkId,token:currentLinkOf(s).source.contentToken}))
  const canBatch=allowed&&summary?.enabled&&summary.canEdit&&!summary.readOnly&&!summary.deletedAt&&
    ['Заявка на тендер','Подготовка ВОР','Идет тендерная процедура','Подведение итогов'].includes(summary.status)&&targets.length>0
  const createAll=async()=>{
    if(!canBatch||blocked||running.current)return
    running.current=true;setBusy(true);setResult([])
    const fingerprint=JSON.stringify(targets.map(t=>[t.linkId,t.token]))
    if(batch.current?.fingerprint!==fingerprint)batch.current={fingerprint,batchId:releaseRequestKey('batch:'+accessKey+':'+fingerprint)}
    const ac=new AbortController();controller.current=ac
    try{
      for(const target of targets){
        if(ac.signal.aborted)break
        const key=releaseRequestKey('batch-slot:'+batch.current.batchId+':'+target.linkId+':'+target.token)
        try{
          await estimat.createRelease(target.linkId,{expectedContentToken:target.token,batchId:batch.current.batchId},
            {signal:ac.signal,idempotencyKey:key})
          if(mounted.current&&!ac.signal.aborted)setResult(rows=>[...rows,{name:target.name,text:'Выпуск сформирован',ok:true}])
        }catch(err){
          if(ac.signal.aborted)break
          if(mounted.current)setResult(rows=>[...rows,{name:target.name,text:err.message,ok:false}])
        }
      }
      if(!ac.signal.aborted)await reload()
    }finally{running.current=false;if(mounted.current)setBusy(false)}
  }
  if(!slots.length)return null
  return <>
    <div className="lv-batch"><button className="btn-secondary btn-sm" disabled={!canBatch||busy||blocked} onClick={createAll}>{busy?'Формирование…':'Сформировать все'}</button>
      <span className="lv-note">Связь с источником задаётся в EstiMat.</span></div>
    {result.length>0&&<div role="status" className="lv-note">{result.map((r,i)=><div key={i} className={!r.ok?'lv-alert':''}>{r.name}: {r.text}</div>)}</div>}
  </>
}
