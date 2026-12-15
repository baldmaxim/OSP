import { useEffect, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { useRole } from '../contexts/RoleContext'
import { useEstimatLiveSummary, useEstimatPublicationRefresh } from '../hooks/useEstimatLive'
import { canViewLivePrices, displayLinkOf, liveSlotFromHash } from '../utils/estimatLiveUiModel'
import DocTree from '../components/DocTree'
import TenderVorRdPanel from '../components/TenderVorRdPanel'
import TenderRdCodesTab from '../components/TenderRdCodesTab'
import AccessDenied from '../components/AccessDenied'
import LiveVorCard, { LiveBadge } from '../components/tender-screen/staff/LiveVorCard'
import LiveVorBatch from '../components/tender-screen/staff/LiveVorBatch'
import useBodyClass from '../hooks/useBodyClass'
import '../components/tender-screen/TenderScreen.css'
import '../components/tender-screen/staff/LiveVor.css'

// Узкий экран для отдела ВОР/РД: не читает состав вкладки ВОР тендера,
// контрагентов, КП, планы затрат или прочие вкладки карточки.
export default function EstimatVorOnlyPage() {
  const {tenderId}=useParams(), location=useLocation(), navigate=useNavigate()
  const {isEmployee,canView,canEdit,scopedObjectIds,previewActive,role,user}=useRole()
  useBodyClass('ui-work-portal')
  const allowed=isEmployee&&canView('vors')&&!previewActive
  const accessKey=JSON.stringify([role,user?.id||null,!!allowed,canView('estimat_prices'),canEdit('vors'),[...scopedObjectIds].sort()])
  const [tenderStatus,setTenderStatus]=useState(null)
  const resource=useEstimatLiveSummary({tenderId,allowed,status:tenderStatus||'Подготовка ВОР',accessKey})
  useEffect(()=>{setTenderStatus(resource.data?.status||null)},[resource.data?.status])
  const summary=resource.data
  const inScope=summary&&summary.tenderId===tenderId&&summary.objectId&&(!scopedObjectIds.length||scopedObjectIds.includes(summary.objectId))
  const canPrices=canViewLivePrices({allowed:inScope&&canView('estimat_prices'),previewActive,scopeIds:scopedObjectIds,objectId:summary?.objectId})
  const selected=liveSlotFromHash(location.hash)
  const slot=inScope?summary.slots?.find(s=>s.slotId===selected):null
  const [batchBusy,setBatchBusy]=useState(false),[cardBusy,setCardBusy]=useState(false)
  const [actionMessage,setActionMessage]=useState(null)
  const [blockedReleaseLinks,setBlockedReleaseLinks]=useState(new Set())
  const onPointerResult=(id,matches)=>setBlockedReleaseLinks(prev=>{const next=new Set(prev);if(matches)next.delete(id);else next.add(id);return next})
  useEffect(()=>{setActionMessage(null);setBlockedReleaseLinks(new Set())},[tenderId,accessKey])
  const [files,setFiles]=useState(null),[filesToken,setFilesToken]=useState(0)
  const refreshPublishedVor=useEstimatPublicationRefresh({summary:inScope?summary:null,loading:resource.loading,error:resource.error,
    allowed:allowed&&!(summary&&!inScope),accessKey:JSON.stringify([tenderId,accessKey,!!(summary&&!inScope)]),onRefresh:()=>setFilesToken(v=>v+1)})
  const select=id=>{
    const search=new URLSearchParams(location.search);search.set('tab','package')
    navigate({pathname:location.pathname,search:'?'+search.toString(),hash:id==='all'?'':'#vor-'+id},{replace:true})
  }
  if(!allowed||summary&&!inScope||resource.error?.status===403||resource.error?.status===404&&!resource.error.unavailable) return <AccessDenied />
  return <main className="tsc ui-work lv-only-page">
    <div className="lv-title-row"><h2>ВОРы и РД тендера</h2><button className="btn-secondary" onClick={()=>navigate('/vors')}>К реестру ВОР и РД</button></div>
    <p className="lv-note">Живые ВОР · связь с источником задаётся в EstiMat. Полная карточка тендера недоступна вашей роли.</p>
    {resource.loading&&!summary&&<div className="lv-note">Загрузка…</div>}
    {!slot&&actionMessage&&<div className={actionMessage.ok?'lv-note':'lv-alert'} role={actionMessage.ok?'status':'alert'}>{actionMessage.text}</div>}
    {resource.error&&<div className="lv-alert" role="alert">{resource.error.message}<button className="btn-secondary btn-sm" onClick={()=>resource.reload()}>Повторить</button></div>}
    {inScope&&<>
      <DocTree label="Живые ВОР" selected={selected||'all'} onSelect={select} parent={{label:'Живые ВОР',count:summary.slots?.length||0}}
        items={(summary.slots||[]).map(s=>{const link=displayLinkOf(s);return {key:s.slotId,label:s.name,meta:<span className="lv-tree-meta"><LiveBadge link={link} intervalSec={summary.intervalSec} now={resource.now}/>{link?.current&&link.priceChanged&&<span className="lv-badge lv-warn">Сметные цены изменились</span>}</span>}})}/>
      <LiveVorBatch key={accessKey} summary={summary} summaryError={resource.error} allowed={canEdit('vors')&&!resource.loading&&!resource.error} reload={resource.reload}
        blocked={cardBusy} onBusyChange={setBatchBusy} onPointerResult={onPointerResult} accessKey={accessKey}/>
      {selected&&!slot&&!resource.loading&&<div className="lv-note">Связь не найдена в этом тендере</div>}
      {slot&&<LiveVorCard key={slot.slotId+accessKey} summary={summary} summaryLoading={resource.loading||!!resource.error} slot={slot}
        accessKey={accessKey} canEdit={canEdit('vors')&&!batchBusy} canLoad={false} allowLoadedView={false} canPrices={canPrices}
        onReload={resource.reload} onActionMessage={setActionMessage} blockedReleaseLinks={blockedReleaseLinks} onPointerResult={onPointerResult} onBusyChange={setCardBusy} onPublished={refreshPublishedVor}/>}
      <div className="lv-actions"><button className="btn-secondary btn-sm" onClick={()=>setFiles(v=>v==='vor'?null:'vor')}>Файлы ВОР</button>
        <button className="btn-secondary btn-sm" onClick={()=>setFiles(v=>v==='rd'?null:'rd')}>РД</button></div>
      {files&&<TenderVorRdPanel tenderId={tenderId} part={files} canEdit={canEdit('vors')} refreshToken={filesToken}/>}
      {files==='rd'&&<TenderRdCodesTab tenderId={tenderId} canEdit={canEdit('vors')}/>}
    </>}
  </main>
}
