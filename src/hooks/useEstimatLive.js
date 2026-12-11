import { useCallback, useEffect, useRef, useState } from 'react'
import { estimat } from '../api/estimat'
import { isLiveTenderOpen, observeReleaseIntents } from '../utils/estimatLiveUiModel'

// Каждый ресурс помечен полным ключом экрана. При смене связи/тендера,
// просмотра или права сразу показываем состояние нового ресурса, не старые
// данные; abort плюс номер запроса защищают и от позднего ответа транспорта.
function useResource(key, enabled, fetcher) {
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
      setState({ key, data: null, loading: false, error })
      return null
    }
  }, [enabled, key, fetcher])
  useEffect(() => {
    if (!enabled) { active.current = null; setState(null); return }
    active.current = key
    reload()
    return () => {
      active.current = null
      request.current += 1
      controller.current?.abort()
    }
  }, [enabled, key, reload])
  return enabled && state?.key === key
    ? { ...state, reload }
    : { data: null, loading: enabled, error: null, reload }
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
  return resource
}

export function useEstimatLiveDetail({ linkId, baseline, allowed, accessKey = '' }) {
  const fetcher = useCallback(signal => estimat.detail(linkId, { baseline, signal }), [linkId, baseline])
  return useResource(`${linkId}:${baseline}:${accessKey}`, !!(allowed && linkId), fetcher)
}
