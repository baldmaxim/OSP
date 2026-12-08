import { useCallback, useMemo, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
import { STAFF_TABS, parseTabParam, defaultSub } from '../../utils/tenderScreenModel'

// Вкладка и подвкладка экрана тендера живут в адресе: ?tab=pkg|anl|kp|part&sub=… — F5 и прямая ссылка открывают то же место.
// Неизвестное значение молча приводится к умолчанию (parseTabParam). Переключение заменяет запись истории (replace),
// чтобы «Назад» уводил из тендера, а не по вкладкам. Чужие параметры адреса не трогаем.
// Подвкладку, выбранную на вкладке, помним на время сеанса: возврат на вкладку открывает её там же, где ушли.
// tabs — вкладки экрана (у недоступных disabled: true); options.fallback — вкладка, на которую ведёт адрес с недоступной или
// неизвестной вкладкой (умолчание — первая доступная).
export default function useTenderTabParam(tabs = STAFF_TABS, options = {}) {
  const [params, setParams] = useSearchParams()
  const fallback = options.fallback ?? null
  const { tab, sub } = useMemo(() => parseTabParam(params, tabs, { fallback }), [params, tabs, fallback])
  const lastSub = useRef({})
  if (sub) lastSub.current[tab] = sub

  const write = useCallback((nextTab, nextSub) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      next.set('tab', nextTab)
      if (nextSub) next.set('sub', nextSub)
      else next.delete('sub')
      return next
    }, { replace: true })
  }, [setParams])

  const setTab = useCallback((nextTab) => {
    write(nextTab, lastSub.current[nextTab] || defaultSub(nextTab, tabs))
  }, [write, tabs])

  const setSub = useCallback((nextTab, nextSub) => {
    lastSub.current[nextTab] = nextSub
    write(nextTab, nextSub)
  }, [write])

  return { tab, sub, setTab, setSub }
}
