import { useCallback, useEffect, useRef, useState } from 'react'
import { estimat } from '../api/estimat'
import { isLiveTenderOpen, observeReleaseIntents, currentPublicationSignature, liveScopeDenied, nextLiveExpiry } from '../utils/estimatLiveUiModel'

// Каждый ресурс помечен полным ключом экрана. При смене связи/тендера,
// просмотра или права сразу показываем состояние нового ресурса, не старые
// данные; abort плюс номер запроса защищают и от позднего ответа транспорта.
// refreshKey — новое состояние того же ресурса: перечитываем в фоне, прежние
// данные остаются до ответа. Временный сбой (сеть, 5xx) тоже оставляет
// последние данные с ошибкой; отказ доступа (401/403/404) их сбрасывает.
function useResource(key, enabled, fetcher, refreshKey = '') {
  const [state, setState] = useState(null)
  const request = useRef(0)
  const controller = useRef(null)
  const active = useRef(null)
  const reload = useCallback(async () => {
    if (!enabled || active.current !== key) return null
    const n = ++request.current
    controller.current?.abort()
    const ac = new AbortController()
    controller.current = ac
    setState(prev => ({ key, data: prev?.key === key ? prev.data : null, loading: true, error: null }))
    try {
      const data = await fetcher(ac.signal)
      if (n !== request.current || ac.signal.aborted || active.current !== key) return null
      setState({ key, data, loading: false, error: null })
      return data
    } catch (error) {
      if (n !== request.current || ac.signal.aborted || active.current !== key) return null
      const kept = !liveScopeDenied(error)
      setState(prev => ({ key, data: kept && prev?.key === key ? prev.data : null, loading: false, error }))
      return null
    }
  }, [enabled, key, fetcher])
  const seenRefresh = useRef(refreshKey)
  const latestRefresh = useRef(refreshKey)
  latestRefresh.current = refreshKey
  useEffect(() => {
    if (!enabled) { active.current = null; setState(null); return }
    active.current = key
    // Полное чтение нового ключа уже учитывает текущее состояние источника.
    seenRefresh.current = latestRefresh.current
    reload()
    return () => {
      active.current = null
      request.current += 1
      controller.current?.abort()
    }
  }, [enabled, key, reload])
  useEffect(() => {
    if (seenRefresh.current === refreshKey) return
    seenRefresh.current = refreshKey
    if (enabled && active.current === key) reload()
  }, [enabled, key, refreshKey, reload])
  return enabled && state?.key === key
    ? { ...state, reload }
    : { data: null, loading: enabled, error: null, reload }
}

// Не ждём очередного GET для истечения свежести. Таймер только меняет
// время рендера; тяжёлую деталь не перезапрашивает. Возвращение из фона
// пересчитывает возраст сразу, даже если браузер приостановил таймер.
function useLiveFreshnessClock(links,intervalSec,enabled,onResume) {
  const [tick,setTick]=useState(0)
  const resume=useRef(onResume)
  resume.current=onResume
  const now=Date.now()
  const expiry=enabled?nextLiveExpiry(links,intervalSec,now):null
  useEffect(()=>{
    if(expiry===null)return
    const timer=setTimeout(()=>setTick(n=>n+1),Math.min(2147483647,Math.max(1,expiry-Date.now())))
    return ()=>clearTimeout(timer)
  },[expiry,tick])
  useEffect(()=>{
    if(!enabled)return
    let lastResume=-Infinity
    const wake=()=>{
      if(document.visibilityState!=='visible')return
      setTick(n=>n+1)
      const at=performance.now()
      if(at-lastResume<250)return
      lastResume=at
      resume.current?.()
    }
    document.addEventListener('visibilitychange',wake)
    window.addEventListener('focus',wake)
    return ()=>{document.removeEventListener('visibilitychange',wake);window.removeEventListener('focus',wake)}
  },[enabled])
  return now
}

export function useEstimatLiveSummary({ tenderId, allowed, status, deletedAt, accessKey = '' }) {
  const enabled = !!(tenderId && allowed)
  const fetcher = useCallback(signal => estimat.summary(tenderId, { signal }), [tenderId])
  const resource = useResource(`${tenderId}:${accessKey}`, enabled, fetcher)
  useEffect(()=>{if(resource.data&&!resource.loading&&!resource.error)observeReleaseIntents(resource.data,accessKey)},[resource.data,resource.loading,resource.error,accessKey])
  const open = !deletedAt && !resource.data?.deletedAt && isLiveTenderOpen(resource.data?.status || status)
  const initial = useRef(null)
  useEffect(() => {
    if (!enabled || !open || resource.data?.enabled !== true || resource.data?.readOnly) return
    const key = `${tenderId}:${accessKey}`
    if (initial.current === key) return
    initial.current = key
    const abort = new AbortController()
    // Открытие не ждёт EstiMat: сервер только ускоряет следующий опрос.
    estimat.refresh(tenderId, { signal: abort.signal }).catch(() => {})
    return () => abort.abort()
  }, [enabled, open, tenderId, accessKey, resource.data?.enabled, resource.data?.readOnly])
  const reload = resource.reload
  useEffect(() => {
    if (!enabled || !open) return
    const refresh = () => { if (document.visibilityState === 'visible') reload() }
    const timer = setInterval(refresh, 60_000)
    return () => clearInterval(timer)
  }, [enabled, open, reload])
  const now=useLiveFreshnessClock(resource.data?.slots?.flatMap(s=>s.links||[]),resource.data?.intervalSec,enabled,
    ()=>{if(open&&!resource.loading)reload()})
  return {...resource,now}
}

// accessKey — контекст детали (смена — полный сброс), refreshKey — состояние
// источника и связи (смена — фоновое перечитывание без сброса таблицы).
export function useEstimatLiveDetail({ linkId, baseline, allowed, accessKey = '', refreshKey = '' }) {
  const fetcher = useCallback(signal => estimat.detail(linkId, { baseline, signal }), [linkId, baseline])
  const enabled=!!(allowed&&linkId)
  const resource=useResource(`${linkId}:${baseline}:${accessKey}`,enabled,fetcher,refreshKey)
  const now=useLiveFreshnessClock(resource.data?.link?[resource.data.link]:[],resource.data?.intervalSec,enabled)
  return {...resource,now}
}

// Один наблюдатель на тендер, независимо от выбранного слота. Явная
// команда и эффект одного подтверждённого GET делят одно перечитывание.
export function useEstimatPublicationRefresh({summary,loading,error,allowed,accessKey,onRefresh}) {
  const state=useRef({key:accessKey,signature:null,last:null,task:null})
  const callback=useRef(onRefresh)
  callback.current=onRefresh
  if(state.current.key!==accessKey||!allowed)state.current={key:accessKey,signature:null,last:null,task:null}
  const refresh=useCallback(actual=>{
    const entry=state.current
    if(!allowed||entry.key!==accessKey)return Promise.resolve()
    if(actual&&entry.last===actual&&entry.task)return entry.task
    const signature=currentPublicationSignature(actual)
    if(signature!==null)entry.signature=signature
    entry.last=actual
    entry.task=Promise.resolve().then(()=>{
      if(state.current!==entry)return
      return callback.current()
    })
    return entry.task
  },[accessKey,allowed])
  useEffect(()=>{
    if(!allowed)return
    if(liveScopeDenied(error)){
      state.current={key:accessKey,signature:null,last:null,task:null}
      return
    }
    if(loading||error||!summary)return
    const signature=currentPublicationSignature(summary),entry=state.current
    if(signature===null){entry.signature=null;return}
    if(entry.signature===null){entry.signature=signature;return}
    if(entry.signature!==signature)refresh(summary).catch(()=>{})
  },[summary,loading,error,allowed,accessKey,refresh])
  return refresh
}
