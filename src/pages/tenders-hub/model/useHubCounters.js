// Хук счётчиков хаба «Тендеры»: одним вызовом fetchTenderHubCounters. Параметры — охват объектов роли, открытые ей
// направления (allowed — массив) и отдельные права «ВОРы и РД» / «Тендеры на материалы»; при смене любого — перезагрузка.
//
// Возвращает { status, counts, failed }:
//   status 'loading' — ждём ответ (counts null);
//   status 'ready'   — counts без поля failed; failed — ключи, чей запрос вернул ошибку (на их месте — чип «— подпись»);
//   status 'error'   — исключение всего вызова: чисел нет, страница работает без них.
import { useEffect, useState } from 'react'
import { fetchTenderHubCounters } from '../../../services/tenderCounters'

const LOADING = { status: 'loading', counts: null, failed: [] }
const ERROR = { status: 'error', counts: null, failed: [] }

export default function useHubCounters({ objectIds, allowed, vors, materials }) {
  const allowedKey = allowed.join(',')
  const [state, setState] = useState(LOADING)

  useEffect(() => {
    let cancelled = false
    setState(LOADING)
    fetchTenderHubCounters(objectIds, { allowed: allowedKey ? allowedKey.split(',') : [], vors, materials })
      .then(({ failed = [], ...counts }) => { if (!cancelled) setState({ status: 'ready', counts, failed }) })
      // Счётчики вспомогательные: остаёмся без них, страница работает.
      .catch((err) => {
        console.error('Не удалось загрузить счётчики тендеров:', err?.message || err)
        if (!cancelled) setState(ERROR)
      })
    return () => { cancelled = true }
  }, [objectIds, allowedKey, vors, materials])

  return state
}
