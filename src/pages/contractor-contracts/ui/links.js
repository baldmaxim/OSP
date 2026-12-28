// Адреса раздела: реестр (?tab=contracts), смета по объекту (&object=…) и договор (&contract=…&view=…&act=|&request=…).
import { useCallback } from 'react'
import { useSearchParams } from 'react-router-dom'

const link = (params) => `/contractor?${new URLSearchParams({ tab: 'contracts', ...params })}`
export const registryLink = () => link({})
export const objectLink = (id) => link({ object: id })
export const contractLink = (id, more = {}) => link({ contract: id, ...more })

// Переход внутри раздела; replace — без новой записи истории (переключение вкладок, как на экране тендера).
export function useGo() {
  const [, setParams] = useSearchParams()
  return useCallback((params, replace = false) => setParams({ tab: 'contracts', ...params }, { replace }), [setParams])
}
