import { auth } from './auth'
import { sessionFetch } from './sessionClient'
import { ownDbEnabled } from './db'
import { createEstimatSupplyMappingClient } from './estimatSupplyMappingClient'

export const loadEstimatSupplyMapping = createEstimatSupplyMappingClient({
  fetchImpl:sessionFetch,getToken:()=>auth.getAccessToken(),enabled:ownDbEnabled,
})
export { applyEstimatSupplyMapping } from './estimatSupplyMappingClient'
