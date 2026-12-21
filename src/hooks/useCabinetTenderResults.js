import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchTenderResult } from '../services/contractorTenderResult'
import { RESULT_CONCURRENCY } from '../utils/cabinetTenderList'

// Итоги завершённых тендеров для строк реестра кабинета подрядчика («Ваше участие» на вкладке «Завершённые»).
//
// Итог отдаёт функция базы bid_tender_result (src/services/contractorTenderResult.js), по одному тендеру за вызов, пакетной у неё нет.
// Поэтому: не больше одного запроса на строку (прочитанное помнится, пока открыта страница), только для переданных тендеров — страница
// передаёт видимые завершённые строки (после поиска) и только на вкладке «Завершённые» — и не больше RESULT_CONCURRENCY запросов
// сразу, остальные ждут в очереди.
//
// ids — идентификаторы тендеров видимых завершённых строк; accountId — учётка, от имени которой смотрит администратор (просмотр от
// имени подрядчика; у самого подрядчика пуст); enabled — читать ли вообще.
// → Map(идентификатор тендера → результат | null): ключа нет — итог ещё читается; null — итога нет (функции нет в базе, права на итог нет,
// сбой чтения — тогда строка пишет «Тендер завершён»); иначе { kind, cheaperPct, scopeNote }.
export default function useCabinetTenderResults(ids, { accountId = null, enabled = true } = {}) {
  const [results, setResults] = useState(() => new Map())
  const asked = useRef(new Set())
  const run = useRef({ queue: [], active: 0, alive: true })
  const account = useRef(accountId)
  account.current = accountId

  const pump = useCallback(() => {
    const s = run.current
    while (s.alive && s.active < RESULT_CONCURRENCY && s.queue.length) {
      const id = s.queue.shift()
      s.active += 1
      fetchTenderResult(id, { accountId: account.current })
        .catch((e) => { console.error('Итог тендера:', e); return null })
        .then((result) => {
          s.active -= 1
          if (s.alive) setResults((prev) => new Map(prev).set(id, result))
          pump()
        })
    }
  }, [])

  const wanted = enabled ? [...new Set(ids)].join('|') : ''
  useEffect(() => {
    const s = run.current
    s.alive = true
    for (const id of wanted ? wanted.split('|') : []) {
      if (asked.current.has(id)) continue
      asked.current.add(id)
      s.queue.push(id)
    }
    pump()
  }, [wanted, pump])
  useEffect(() => () => { run.current.alive = false }, [])

  return results
}
