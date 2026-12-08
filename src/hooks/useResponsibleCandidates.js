import { useEffect, useState } from 'react'
import { fetchResponsibleCandidates } from '../services/responsibleCandidates'

// Кого можно выбрать ответственным в выборе pickerKey (настройка /admin → «Ответственные», миграция 20270313).
// → { list, missing, loading, error }: missing — миграции нет, страница берёт прежнее правило; list — [{ user_id,
// display_name, role, role_label }] по алфавиту. enabled = false — не грузить (например, у пользователя без права правки).
export function useResponsibleCandidates(pickerKey, { enabled = true } = {}) {
  const [state, setState] = useState({ list: [], missing: false, loading: enabled, error: '' })
  useEffect(() => {
    if (!enabled || !pickerKey) {
      setState({ list: [], missing: false, loading: false, error: '' })
      return undefined
    }
    let alive = true
    setState(s => ({ ...s, loading: true, error: '' }))
    fetchResponsibleCandidates(pickerKey)
      .then(({ list, missing }) => { if (alive) setState({ list, missing, loading: false, error: '' }) })
      .catch((err) => {
        console.error(`Список ответственных (${pickerKey}):`, err?.message || err)
        if (alive) setState({ list: [], missing: false, loading: false, error: 'Не удалось загрузить список сотрудников' })
      })
    return () => { alive = false }
  }, [pickerKey, enabled])
  return state
}
