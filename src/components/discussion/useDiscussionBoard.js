import { useCallback, useEffect, useRef, useState } from 'react'
import { NO_CARD_COUNTS, normalizeTalkReads, readMarkOf, sameCardCounts, withSeen } from '../../utils/discussion'
import { onAnyDraftSent } from './draftStore'

// Обсуждение на доске заявок: число сообщений на карточках и «прочитано» вошедшего.
//   service — services/discussion.js; myId — вошедший;
//   source — откуда отметки «прочитано»: 'db' — база (своя у сотрудника, одна на всех его устройствах); 'browser' — браузер, через local;
//   null — ещё не известно: непрочитанных нет;
//   local — отметки браузера, только у ДП/ДС (utils/docCheckTalkRead.js): { peek, drop, load, mark, key }. При 'db' прежние переносятся в базу;
//   onFilesSent() — ушло сообщение с файлами: разделу пора пересчитать файлы.
export default function useDiscussionBoard({ service, myId, source, local = null, onFilesSent }) {
  const [cardCounts, setCardCounts] = useState(() => new Map())

  // Число, которое открытое окно заявки сообщило, пока шло чтение, новее прочитанного — его не трогаем: у каждого идущего чтения свой
  // набор таких заявок. Чтения пронумерованы: ответ, опоздавший за более поздним, отбрасывается — иначе вернул бы прежние числа.
  const reading = useRef(new Set())
  const countReads = useRef({ started: 0, applied: 0 })
  const readCounts = useCallback(async () => {
    const mine = ++countReads.current.started
    const changed = new Set()
    reading.current.add(changed)
    try {
      const map = await service.fetchCounts(myId)
      if (mine < countReads.current.applied) return
      countReads.current.applied = mine
      setCardCounts(prev => {
        for (const id of changed) map.set(id, prev.get(id) || NO_CARD_COUNTS)
        return map
      })
    } finally {
      reading.current.delete(changed)
    }
  }, [service, myId])
  const onCounts = useCallback((id, counts) => {
    reading.current.forEach(changed => changed.add(id))
    setCardCounts(prev => {
      const cur = prev.get(id) || NO_CARD_COUNTS
      if (sameCardCounts(cur, counts)) return prev
      return new Map(prev).set(id, counts)
    })
  }, [])

  // Отправка дошла: числа на карточках перечитываем — по старым сообщение написали бы снова. И при открытом окне: оно может закрыться
  // раньше, чем прочитает переписку и сообщит числа само.
  const filesSent = useRef(onFilesSent)
  filesSent.current = onFilesSent
  useEffect(() => onAnyDraftSent((sent) => {
    if (sent.service !== service || sent.userId !== myId) return
    readCounts().catch(err => console.warn('Не удалось посчитать сообщения заявок:', err.message))
    if (sent.files) filesSent.current?.()
  }), [service, myId, readCounts])

  const [reads, setReads] = useState(null)
  const readsRef = useRef(null)
  readsRef.current = reads
  const sourceRef = useRef(source)
  sourceRef.current = source
  const seq = useRef(0)
  const loadReads = useCallback(async () => {
    if (!myId) return
    const mine = ++seq.current
    try {
      const old = local?.peek(myId) || null
      const state = normalizeTalkReads(await service.fetchReads(old))
      if (old) local.drop(myId)
      if (mine !== seq.current || !state) return
      // Отметка, поставленная, пока шёл запрос, не теряется.
      setReads(prev => {
        if (!prev) return state
        let next = state
        for (const [id, ms] of Object.entries(prev.seen)) next = withSeen(next, id, ms)
        return next
      })
    } catch (err) {
      console.warn('Не удалось прочитать отметки «прочитано»:', err.message)
    }
  }, [service, myId, local])
  useEffect(() => {
    seq.current += 1
    setReads(null)
    if (!myId || !source) return undefined
    if (source === 'db') {
      loadReads()
      return undefined
    }
    // Другая вкладка узнаёт об отметке из события storage.
    setReads(local.load(myId))
    const onStorage = (e) => { if (e.key === local.key(myId)) setReads(local.load(myId)) }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [myId, source, local, loadReads])

  const onSeen = useCallback((id, at) => {
    if (!myId) return
    if (sourceRef.current === 'db') {
      const prev = readsRef.current
      if (prev && at <= readMarkOf(prev, id)) return
      if (prev) setReads(cur => withSeen(cur, id, at))
      service.saveRead(id, at).catch(err => console.warn('Не удалось отметить сообщения прочитанными:', err.message))
      return
    }
    if (local) setReads(prev => (at > readMarkOf(prev, id) ? local.mark(myId, id, at, prev) : prev))
  }, [service, myId, local])

  return { cardCounts, readCounts, onCounts, reads, loadReads, onSeen }
}
