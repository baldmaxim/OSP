// Общий runtime для обнаружения, админских команд и будущего клиента content (Э5).
// Один ограничитель корзины search на всю интеграцию, независимо от числа экземпляров клиента.
import { ESTIMAT_LIVE_DEFAULTS } from '../config.js'
import { createEstimatClient, createRateLimiter } from './estimatClient.js'
import { createEstimatApi } from './estimatApi.js'
import { createEstimatCapability } from './estimatCapability.js'

export function createEstimatRuntime({ db, config = {}, log, deps = {} } = {}) {
  const errors = [...(config.runtimeConfigErrors || [])]
  const rate = config.liveRatePerMinute ?? ESTIMAT_LIVE_DEFAULTS.ratePerMinute
  if (!Number.isInteger(rate) || rate < 1 || rate > 60) errors.push('ESTIMAT_LIVE_RATE_PER_MIN')
  const limiter = createRateLimiter({ ratePerMinute: Math.min(60, Math.max(1, Number.isFinite(rate) ? rate : ESTIMAT_LIVE_DEFAULTS.ratePerMinute)),
    burst: 1, now: deps.now, sleep: deps.estimatClient?.sleep })
  // Не передаём в context ключ/адрес и legacy-настройки обхода. Только безопасные параметры runtime.
  const cfg = {
    live: config.live === true, inbound: config.inbound === true,
    contentMaxBytes: config.contentMaxBytes ?? ESTIMAT_LIVE_DEFAULTS.contentMaxBytes,
    liveIntervalSec: config.liveIntervalSec ?? ESTIMAT_LIVE_DEFAULTS.liveIntervalSec,
    ratePerMinute: rate,
    configErrors: errors,
  }
  let api = null
  // Все экземпляры получают один gate. В будущих этапах можно задать предел тела и повторы,
  // но нельзя заменить ключ, origin или limiter. deps — только тестовая подмена.
  const makeClient = ({ maxBytes, timeoutMs, retries, maxRateRetries } = {}) => {
    if (!db || errors.length || !config.token) return null
    return createEstimatClient({
      baseUrl: config.baseUrl, hosts: config.hosts, token: config.token,
      timeoutMs: timeoutMs ?? config.timeoutMs, maxBytes: maxBytes ?? config.maxBytes, retries, maxRateRetries,
      ...deps.estimatClient, log, limiter,
    })
  }
  try {
    const client = makeClient()
    if (client) {
      const a = createEstimatApi({ client, strictCapabilities: true })
      api = Object.freeze({ configured: a.configured, capabilities: a.capabilities, openapi: a.openapi,
        listProjects: a.listProjects, getProject: a.getProject })
    }
  } catch {
    errors.push('ESTIMAT_CONNECTION')
  }
  if (errors.length) log?.warn({ vars: errors }, 'estimat: неверные настройки — подключение выключено')
  const capability = createEstimatCapability({ db, api, config: cfg, log, now: deps.now, options: deps.estimatCapability?.options })
  return { config: cfg, capability, api, limiter, makeClient, abortSignal: capability.abortSignal }
}
