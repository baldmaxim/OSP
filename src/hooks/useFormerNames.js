import { useEffect, useState } from 'react'
import { fetchFormerNames } from '../services/counterpartyFormerNames'

const NONE = new Map()

// Прежние названия контрагентов для поиска в окнах выбора: Map(id → [{ name, key }]). ready — когда читать (список уже нужен).
// Не прочитались — поиск работает по названию и ИНН, как раньше.
export function useFormerNames(ready = true) {
  const [index, setIndex] = useState(NONE)
  useEffect(() => {
    if (!ready) return undefined
    let alive = true
    fetchFormerNames()
      .then((map) => { if (alive) setIndex(map) })
      .catch((err) => console.error('Прежние названия контрагентов не загрузились:', err.message))
    return () => { alive = false }
  }, [ready])
  return index
}
