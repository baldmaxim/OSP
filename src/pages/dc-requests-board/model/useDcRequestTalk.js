import { useCallback, useEffect, useRef, useState } from 'react'
import useDiscussionBoard from '../../../components/discussion/useDiscussionBoard'
import { dcRequestTalk, isMissingTalk } from '../../../services/dcRequestTalk'
import { readMarkOf, unreadTalkCount } from '../../../utils/discussion'

const QUIET_RELOAD_MS = 30000
const NO_TALK = Object.freeze({ messages: 0, unread: 0 })

// Обсуждение на доске «Заявок на ДС»: числа для карточек, «прочитано» и обновление при возврате на вкладку браузера.
//   enabled — доска на экране (в реестре обсуждения нет, лишнего не читаем); openId — заявка открытого окна.
//   ready — в базе есть обсуждение (миграция 20270424): числа хоть раз прочитались. Пока нет — карточка и окно как без него; не удалось
//   (сбой, а не отсутствие таблицы) — ещё раз при открытии окна и при возврате на вкладку.
//   onFilesSent() — ушли файлы сообщения (и при открытом окне, и при закрытом);
//   talkOf(req) — { messages, unread }; markOf(id) — граница «прочитано», null — отметки ещё не прочитаны; refreshKey растёт, когда
//   открытому окну пора перечитать сообщения.
export default function useDcRequestTalk({ myId, enabled, openId, onFilesSent }) {
  const [ready, setReady] = useState(false)
  const { cardCounts, readCounts, onCounts, reads, loadReads, onSeen } = useDiscussionBoard({
    service: dcRequestTalk, myId, source: ready ? 'db' : null, onFilesSent,
  })
  const [refreshKey, setRefreshKey] = useState(0)
  const lastRead = useRef(0)
  const missing = useRef(false)
  const busy = useRef(false)

  const refresh = useCallback(async () => {
    if (missing.current || busy.current) return
    busy.current = true
    lastRead.current = Date.now()
    try {
      await readCounts()
      setReady(true)
    } catch (err) {
      missing.current = isMissingTalk(err)
      if (missing.current) return
      lastRead.current = 0
      console.warn('Не удалось посчитать сообщения заявок:', err.message)
    } finally {
      busy.current = false
    }
  }, [readCounts])
  useEffect(() => { if (enabled && myId) refresh() }, [enabled, myId, refresh])
  useEffect(() => { if (enabled && myId && openId && !ready) refresh() }, [enabled, myId, openId, ready, refresh])

  useEffect(() => {
    if (!enabled || !myId) return undefined
    const onBack = () => {
      if (missing.current || document.visibilityState !== 'visible' || Date.now() - lastRead.current < QUIET_RELOAD_MS) return
      refresh()
      if (!ready) return
      // «Прочитано» с другого устройства или вкладки.
      loadReads()
      setRefreshKey(n => n + 1)
    }
    document.addEventListener('visibilitychange', onBack)
    window.addEventListener('focus', onBack)
    return () => {
      document.removeEventListener('visibilitychange', onBack)
      window.removeEventListener('focus', onBack)
    }
  }, [enabled, myId, ready, refresh, loadReads])

  const talkOf = useCallback((req) => {
    const counts = cardCounts.get(req.id)
    return counts ? { messages: counts.commentsCount, unread: unreadTalkCount(counts, readMarkOf(reads, req.id)) } : NO_TALK
  }, [cardCounts, reads])
  const markOf = useCallback(id => (reads ? readMarkOf(reads, id) : null), [reads])

  return { ready, talkOf, markOf, refreshKey, onCounts, onSeen }
}
