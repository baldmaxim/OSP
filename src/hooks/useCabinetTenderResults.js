import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchTenderResult } from '../services/contractorTenderResult'
import { RESULT_CONCURRENCY, reconcileResultQueue } from '../utils/cabinetTenderList'

// Итоги завершённых тендеров для строк реестра кабинета подрядчика («Ваше участие» на вкладке «Завершённые»).
//
// Итог отдаёт функция базы bid_tender_result (src/services/contractorTenderResult.js), по одному тендеру за вызов, пакетной у неё нет.
// Поэтому: не больше одного запроса на строку (прочитанное помнится), только для переданных тендеров — страница передаёт видимые
// завершённые строки (после поиска) и только на вкладке «Завершённые» — и не больше RESULT_CONCURRENCY запросов сразу, остальные ждут в
// очереди. Строка, ушедшая из видимых (поиск, другая вкладка), пока ждала в очереди, из неё снимается и при возврате читается заново;
// запрос, который уже идёт, дочитывается и сохраняется.
//
// ids — идентификаторы тендеров видимых завершённых строк; accountId — учётка, от имени которой смотрит администратор (просмотр от
// имени подрядчика; у самого подрядчика пуст); enabled — читать ли вообще; scope — чьи это итоги: строка из организации, учётки и версии
// списка (страница меняет её при смене организации или учётки и при перечитывании реестра): с новым scope прочитанное и очередь
// сбрасываются, запросы прежнего scope, ещё идущие, в результат не попадают.
// → Map(идентификатор тендера → результат | null): ключа нет — итог ещё читается; null — итога нет (функции нет в базе, права на итог нет,
// сбой чтения — тогда строка пишет «Тендер завершён»); иначе { kind, cheaperPct, scopeNote }.
const NO_RESULTS = new Map()

export default function useCabinetTenderResults(ids, { accountId = null, enabled = true, scope = '' } = {}) {
  const [state, setState] = useState({ scope, map: NO_RESULTS })
  // asked — тендеры, итог которых уже запрошен или ждёт в очереди; gen — поколение (меняется вместе со scope).
  const run = useRef({ queue: [], active: 0, alive: true, asked: new Set(), scope, gen: 0 })
  const account = useRef(accountId)
  account.current = accountId

  const pump = useCallback(() => {
    const s = run.current
    while (s.alive && s.active < RESULT_CONCURRENCY && s.queue.length) {
      const id = s.queue.shift()
      const { gen, scope: own } = s
      s.active += 1
      fetchTenderResult(id, { accountId: account.current })
        .catch((e) => { console.error('Итог тендера:', e); return null })
        .then((result) => {
          s.active -= 1
          if (s.alive && gen === s.gen) {
            setState((prev) => ({ scope: own, map: new Map(prev.scope === own ? prev.map : []).set(id, result) }))
          }
          pump()
        })
    }
  }, [])

  const wanted = enabled ? [...new Set(ids)].join('|') : ''
  useEffect(() => {
    const s = run.current
    s.alive = true
    if (s.scope !== scope) { s.scope = scope; s.gen += 1; s.queue = []; s.asked = new Set() }
    // Ушедшие из видимых и ещё не начатые — из очереди и из «запрошенных»: вернутся — прочитаются.
    const next = reconcileResultQueue({ queue: s.queue, asked: s.asked }, wanted ? wanted.split('|') : [])
    s.queue = next.queue
    s.asked = next.asked
    pump()
  }, [wanted, scope, pump])
  useEffect(() => () => { run.current.alive = false }, [])

  return state.scope === scope ? state.map : NO_RESULTS
}
