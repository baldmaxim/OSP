// Сопоставление файлов снабжения EstiMat для Vite-стенда: настоящий клиент
// с подменным fetch. Без window.__supplyMapping.respond — прежний портал
// (запроса нет), как в остальных тестах стенда.
import { createEstimatSupplyMappingClient } from '../../../src/api/estimatSupplyMappingClient'

const state = window.__supplyMapping ||= { calls: 0, respond: null }
// Клиент принимает только UUID тендера; у стенда id вида «tender-1».
const standUuid = (id) => /^tender-\d+$/.test(id) ? '00000000-0000-4000-8000-' + id.slice(7).padStart(12, '0') : id

const client = createEstimatSupplyMappingClient({
  enabled: () => typeof state.respond === 'function',
  getToken: async () => null,
  fetchImpl: async (url) => {
    state.calls++
    return state.respond(url)
  },
})
export const loadEstimatSupplyMapping = (tenderId) => client(standUuid(tenderId))
export { applyEstimatSupplyMapping } from '../../../src/api/estimatSupplyMappingClient'
