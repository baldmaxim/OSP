import { useCallback, useRef, useState } from 'react'
import { readNoteDrafts, writeNoteDrafts } from '../utils/dcRequestNoteDrafts'

// Черновики примечаний страницы. Текст — в ref: буква в поле не перерисовывает реестр (600 заявок); в состоянии только «у каких
// заявок есть несохранённое» — оно меняется один раз, когда черновик появился или исчез.
export default function useNoteDrafts(userId) {
  const drafts = useRef(null)
  if (drafts.current === null) drafts.current = readNoteDrafts(userId)
  const [unsavedIds, setUnsavedIds] = useState(() => new Set(drafts.current.keys()))

  const draftOf = useCallback((id) => drafts.current.get(id) || null, [])
  // draft null — черновика больше нет (сохранили, отменили, вернули прежний текст).
  const setDraft = useCallback((id, draft) => {
    if (draft) drafts.current.set(id, draft)
    else drafts.current.delete(id)
    writeNoteDrafts(userId, drafts.current)
    setUnsavedIds((prev) => {
      if (prev.has(id) === Boolean(draft)) return prev
      const next = new Set(prev)
      if (draft) next.add(id)
      else next.delete(id)
      return next
    })
  }, [userId])
  return { draftOf, setDraft, unsavedIds }
}
