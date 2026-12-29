import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { NO_CARD_COUNTS, cardCountsById, talkTimes } from '../../utils/discussion'

// Переписка открытого окна заявки: чтение, своё сообщение, граница «новое» и отметка о прочтении.
//   load() — сообщения заявки (устойчивая функция: сменилась — читаем заново); enabled — есть ли обсуждение в этой базе;
//   refreshKey — вернулись на вкладку браузера: перечитать сообщения коллег; shown — переписка сейчас на экране;
//   readMark — граница «прочитано» (мс) на момент открытия окна: дальше не меняется; null — ещё не прочитана: подсветки нет, и отметка не
//   ставится, граница — первая известная (иначе у окна, открытого раньше отметок, новое гасло бы непоказанным);
//   onCounts(id, counts) — числа для карточки доски; onSeen(id, at) — сообщения коллег до at показаны.
export default function useDiscussion({ requestId, currentUserId, load, enabled, refreshKey, shown, readMark, onCounts, onSeen }) {
  // Граница на момент открытия окна (окно у каждой заявки своё — key): сообщения коллег позже неё подсвечены, пока окно открыто,
  // хотя заявка уже отмечена прочитанной. Ответил сам — всё до ответа прочитано.
  const [openReadMark, setOpenReadMark] = useState(readMark)
  useEffect(() => { if (openReadMark === null && readMark !== null) setOpenReadMark(readMark) }, [openReadMark, readMark])
  const marksKnown = openReadMark !== null
  const [comments, setComments] = useState([])
  const [state, setState] = useState('loading') // loading | ready | error

  // Ответ, прочитанный до своего сообщения, отбрасывается — иначе вернул бы прежний список.
  const loadSeq = useRef(0)
  const read = useCallback(async () => {
    const seq = ++loadSeq.current
    try {
      const rows = await load()
      if (seq !== loadSeq.current) return
      setComments(rows)
      setState('ready')
    } catch (err) {
      if (seq !== loadSeq.current) return
      console.warn('Не удалось загрузить обсуждение заявки:', err.message)
      setState(prev => (prev === 'ready' ? prev : 'error'))
    }
  }, [load])
  const retry = useCallback(() => { setState('loading'); read() }, [read])
  useEffect(() => { if (enabled) read() }, [enabled, read, refreshKey])

  const change = useCallback((update) => { loadSeq.current += 1; setComments(update) }, [])

  // Число сообщений на карточке доски — сразу, без перечитывания всей доски.
  useEffect(() => {
    if (state !== 'ready') return
    onCounts(requestId, cardCountsById(comments, currentUserId).get(requestId) || NO_CARD_COUNTS)
  }, [state, comments, requestId, currentUserId, onCounts])

  // Переписка на экране — сообщения коллег прочитаны: подсветка на карточке доски гаснет.
  const times = useMemo(() => talkTimes(comments, currentUserId), [comments, currentUserId])
  useEffect(() => {
    if (state !== 'ready' || !shown || !marksKnown || !times.lastOther || !onSeen) return
    onSeen(requestId, times.lastOther)
  }, [state, shown, marksKnown, times, requestId, onSeen])

  return { comments, state, retry, change, unreadAfter: Math.max(openReadMark ?? Number.POSITIVE_INFINITY, times.lastMine) }
}
