import { useCallback, useEffect, useRef, useState } from 'react'
import { contractNumbers } from '../api/contractNumbers'

// Следующий номер договора подряда для выбранного объекта — с сервера (src/api/contractNumbers.js), для подстановки в форму.
//   state: 'idle' — номер не нужен; 'loading'; 'ready' — number ('' — номера нет, причина в reason); 'failed' — не ответил (error).
//   reload() — спросить заново, settle() — дождаться идущего запроса; оба отдают итог, поэтому «Сохранить» можно нажать, не дожидаясь
//   подстановки. Объект сменили — ответ по прежнему отбрасывается.
// requestId — заявка, которую правят: документ реестра по ней уже есть и останется — reason 'has_contract'.
const IDLE = { state: 'idle', number: '', reason: null, code: null, year: null, error: '' }

async function ask(objectId, requestId) {
  if (!objectId) return { ...IDLE, state: 'ready', reason: 'no_object' }
  try {
    const r = await contractNumbers.next(objectId, { requestId })
    return { ...IDLE, state: 'ready', number: r.number || '', reason: r.reason || null, code: r.code ?? null, year: r.year ?? null }
  } catch (err) {
    return { ...IDLE, state: 'failed', error: err?.message || String(err) }
  }
}

export function useNextContractNumber({ objectId, requestId = null, enabled }) {
  const [result, setResult] = useState(IDLE)
  const run = useRef({ seq: 0, promise: Promise.resolve(IDLE) })

  const reload = useCallback(() => {
    const seq = ++run.current.seq
    if (!enabled) {
      run.current.promise = Promise.resolve(IDLE)
      setResult(IDLE)
      return run.current.promise
    }
    if (objectId) setResult({ ...IDLE, state: 'loading' })
    const promise = ask(objectId, requestId)
    run.current.promise = promise
    promise.then((r) => { if (run.current.seq === seq) setResult(r) })
    return promise
  }, [enabled, objectId, requestId])

  useEffect(() => {
    const current = run.current
    reload()
    return () => { current.seq += 1 }
  }, [reload])

  const settle = useCallback(() => run.current.promise, [])
  return { ...result, reload, settle }
}
