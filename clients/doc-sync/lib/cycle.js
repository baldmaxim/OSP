// Цикл опроса — ТЗ, п. 5.3, шаги 0–9. Один вызов runCycle — один цикл.
//
//   0. reconcile(ctx)        свести локальное состояние к желаемому. ДО запроса индекса и независимо от 304.
//                            Здесь этап 6 выполнит отложенные переносы и повторы (.sync/pending.json) и проверит
//                            правки сотрудников. Ядро вызывает хук и не знает, что внутри; ошибка хука пишется в
//                            журнал и цикл идёт дальше (желаемое состояние не теряется, повторится в следующем цикле).
//   1. GET /index            с If-None-Match из буфера. 304 — цикл окончен.
//   2. сравнение             индекса с принятыми сущностями: новые ID, другой хеш, исчезнувшие ID.
//   3. пакеты                сначала записи реестра, затем заявки. Хеш пакета пересчитывается (hash.js):
//        • не совпал с полем `hash` — до трёх попыток, затем ошибка в журнал: пакет не принят, ETag не сохраняется;
//        • совпал, но отличается от индекса — принять как более новый (индекс отстаёт до 60 с);
//        • 404 — локальное не трогать, ETag не сохранять, перечитать индекс в следующем цикле.
//   4–6. apply(...)          сравнение с прежним пакетом, файлы, папки — через интерфейс ниже.
//   7. запись сущности       только после успешного apply: сбой — пакет в буфер не попадает и всё повторится.
//   8. исчезнувший ID        ничего не удалять; в сущности отметка marks.missingSince («Нет на портале с <дата>»).
//   9. индекс и ETag         записываются последними и только если все пакеты приняты и ошибок не было.
//
// ── Интерфейс apply (этап 6 подставляет настоящую раскладку) ─────────────────────────────────────────────────────
//
//   apply({ kind, id, prev, next, ctx }) -> Promise<void | { layout?, marks? }>
//
//   kind   'request' | 'contract'
//   id     UUID сущности
//   prev   прежняя запись буфера или null (сущность новая): { kind, id, hash, acceptedAt, marks, layout, package }
//   next   то, что принимается: { hash, package } — пакет уже прошёл проверку хеша. При ctx.reason 'missing' и
//          'restored' next повторяет prev (пакет не менялся, меняется только отметка).
//   ctx    {
//            reason       'new' | 'changed' | 'restored' (ID вернулся в индекс) | 'missing' (ID исчез из индекса)
//            firstSync    true, пока ни один цикл не завершился полностью (индекс ещё не сохранён). Для этапа 7:
//                         первая выгрузка и восстановление буфера — исходное состояние, ИИ не запускается
//            missingSince для reason 'missing' — время отметки (ISO); иначе null
//            indexHash    хеш этого ID в индексе (при 'missing' — null)
//            newerThanIndex  пакет новее индекса (хеш пакета не равен хешу индекса)
//            settings     проверенные настройки (config.js)
//            now          () => Date
//            log          логгер (журнал); signal  AbortSignal остановки
//            getPackage(kind, id) -> Promise<package | null>  принятый ранее пакет из буфера. Записи реестра
//                         обрабатываются раньше заявок, поэтому при apply заявки пакеты её записей уже приняты
//          }
//   Возврат: { layout } — новая локальная раскладка (иначе сохраняется prev.layout); { marks } — дополнительные
//   отметки (missingSince ядро ведёт само). Исключение — пакет не принят, ETag не сохраняется, цикл идёт дальше.
//   apply может вызываться повторно для той же сущности (все шаги безопасны для повтора) и обязан быть идемпотентным.
//   На этапе 5 apply по умолчанию ничего не делает: ядро только записывает пакет.
import { ApiAuthError, ApiError, CorruptBodyError } from './api.js'
import { stateHash, etagHash } from './hash.js'
import { emptyLayout } from './buffer.js'
import { AbortedError, HASH_RE, UUID_RE, isPlainObject, throwIfAborted } from './util.js'

export const MAX_PACKAGE_ATTEMPTS = 3
export const SCHEMA_VERSION = 1

// Эти виды ошибок прерывают цикл целиком: повторять запросы к недоступному порталу по каждому ID бессмысленно.
const CYCLE_ABORTING = new Set(['network', 'timeout', 'rate_limit', 'unavailable', 'server', 'redirect'])

const noopApply = async () => undefined
const noopReconcile = async () => undefined

// Разбор индекса (ТЗ, п. 4.2). Лишние поля пропускаются (п. 4.9). Некорректное — CorruptBodyError.
export function validateIndex(body) {
  if (!isPlainObject(body)) throw new CorruptBodyError('Индекс не объект')
  checkSchema(body, 'Индекс')
  const out = { requests: new Map(), contracts: new Map() }
  for (const [field, kind] of [['requests', 'request'], ['contracts', 'contract']]) {
    if (!Array.isArray(body[field])) throw new CorruptBodyError(`В индексе нет списка ${field}`)
    for (const item of body[field]) {
      if (!isPlainObject(item) || !UUID_RE.test(String(item.id)) || !HASH_RE.test(String(item.hash))) {
        throw new CorruptBodyError(`В индексе (${field}) элемент без корректных id и hash`)
      }
      if (out[field].has(item.id)) throw new CorruptBodyError(`В индексе (${field}) повторяется ID ${item.id}`)
      out[field].set(item.id, item.hash)
    }
    out[`${kind}Order`] = body[field].map((item) => item.id)
  }
  return out
}

function checkSchema(body, what) {
  if (typeof body.schema !== 'number') throw new CorruptBodyError(`${what}: нет номера схемы`)
  if (body.schema !== SCHEMA_VERSION) throw new ApiError('schema', `${what}: схема ${body.schema}, программа понимает только ${SCHEMA_VERSION} — обновите программу`)
}

// Пакет: схема, поле hash, ID внутри, хеш по приложению А. Расхождение хеша — повреждённый ответ (п. 4.7).
export function verifyPackage(kind, id, body) {
  if (!isPlainObject(body)) throw new CorruptBodyError('Пакет не объект')
  checkSchema(body, 'Пакет')
  if (!HASH_RE.test(String(body.hash))) throw new CorruptBodyError('В пакете нет корректного поля hash')
  const inner = body[kind]
  if (!isPlainObject(inner) || inner.id !== id) throw new CorruptBodyError('Пакет не соответствует запрошенному ID')
  const actual = stateHash(body)
  if (actual !== body.hash) throw new CorruptBodyError('Хеш пакета не совпал с полем hash (ответ повреждён)')
  return body.hash
}

const emptyCounts = () => ({
  indexRequests: 0, indexContracts: 0,
  new: 0, changed: 0, restored: 0, missing: 0, unchanged: 0,
  fetched: 0, accepted: 0, newerThanIndex: 0, notFound: 0, rejected: 0, failed: 0,
})

const errorInfo = (err, extra = {}) => ({
  message: err?.message ?? String(err),
  http: err instanceof ApiError ? err.status : null,
  code: err instanceof ApiError ? err.code : null,
  kind: err instanceof ApiError ? err.kind : null,
  ...extra,
})

export async function runCycle({
  api,
  buffer,
  log,
  settings = null,
  apply = noopApply,
  reconcile = noopReconcile,
  now = () => new Date(),
  signal,
  storedIndex = undefined,
  onProgress = () => {},
  maxPackageAttempts = MAX_PACKAGE_ATTEMPTS,
} = {}) {
  const startedAt = now()
  const counts = emptyCounts()
  const errors = []
  let outcome = null
  let indexSaved = false

  // Сохранённый индекс (может не быть: первая выгрузка, потерянный буфер).
  const stored = storedIndex === undefined ? await buffer.loadIndex() : storedIndex
  const firstSync = stored === null
  const baseCtx = {
    firstSync, settings, now, log, signal,
    getPackage: async (kind, id) => (await buffer.readEntity(kind, id))?.package ?? null,
  }
  log.info('cycle_start', { firstSync, entities: buffer.size })

  const result = () => {
    const finishedAt = now()
    return {
      outcome, firstSync, counts, errors, indexSaved,
      startedAt: startedAt.toISOString(), finishedAt: finishedAt.toISOString(), durationMs: finishedAt - startedAt,
    }
  }
  const fail = (entry, level = 'error') => {
    errors.push(entry)
    const { event, ...fields } = entry
    log[level](event ?? 'cycle_error', fields)
  }

  // Шаг 0.
  try {
    await reconcile({ ...baseCtx, reason: 'reconcile' })
  } catch (err) {
    if (err instanceof AbortedError || err instanceof ApiAuthError) throw err
    fail({ event: 'reconcile_failed', ...errorInfo(err) })
  }
  throwIfAborted(signal)

  // Шаг 1: индекс. Повреждённый ответ повторяется так же, как повреждённый пакет.
  const useEtag = stored?.etag && buffer.consistentWith(stored.index) ? stored.etag : null
  let indexResponse = null
  let parsed = null
  for (let attempt = 1; attempt <= maxPackageAttempts; attempt++) {
    try {
      indexResponse = await api.getIndex({ etag: useEtag, signal })
      if (indexResponse.status === 304) break
      parsed = validateIndex(indexResponse.body)
      const headerHash = etagHash(indexResponse.etag)
      if (headerHash && headerHash !== stateHash(indexResponse.body)) throw new CorruptBodyError('ETag индекса не совпал с хешем тела (ответ повреждён)')
      break
    } catch (err) {
      indexResponse = null
      parsed = null
      if (err instanceof CorruptBodyError && attempt < maxPackageAttempts) {
        log.warn('index_corrupt', { attempt, message: err.message })
        continue
      }
      if (err instanceof AbortedError || err instanceof ApiAuthError) throw err
      fail({ event: 'index_failed', ...errorInfo(err), attempt })
      outcome = 'failed'
      return result()
    }
  }
  if (indexResponse.status === 304) {
    outcome = 'not_modified'
    log.info('cycle_end', { outcome, ...counts })
    return result()
  }
  counts.indexRequests = parsed.requests.size
  counts.indexContracts = parsed.contracts.size

  // Шаг 2: сравнение с принятыми сущностями.
  const todo = { contract: [], request: [] }
  for (const kind of ['contract', 'request']) {
    const inIndex = parsed[`${kind}s`]
    for (const id of parsed[`${kind}Order`]) {
      const indexHash = inIndex.get(id)
      const header = buffer.header(kind, id)
      if (!header) {
        todo[kind].push({ kind, id, indexHash, reason: 'new' })
        counts.new++
      } else if (header.hash !== indexHash) {
        todo[kind].push({ kind, id, indexHash, reason: 'changed' })
        counts.changed++
      } else if (header.missingSince) {
        todo[kind].push({ kind, id, indexHash, reason: 'restored' })
        counts.restored++
      } else {
        counts.unchanged++
      }
    }
  }
  const missing = []
  for (const kind of ['contract', 'request']) {
    for (const id of buffer.ids(kind)) {
      if (!parsed[`${kind}s`].has(id) && !buffer.header(kind, id).missingSince) missing.push({ kind, id })
    }
  }
  counts.missing = missing.length
  const queue = [...todo.contract, ...todo.request]
  let done = 0
  onProgress({ done, total: queue.length })

  // Шаги 3–7 для одной сущности. Возвращает true, если пакет принят.
  async function fetchVerified(item) {
    let last = null
    for (let attempt = 1; attempt <= maxPackageAttempts; attempt++) {
      throwIfAborted(signal)
      try {
        const res = await api.getPackage(item.kind, item.id, { signal })
        counts.fetched++
        if (res.status === 404) return { notFound: true }
        const hash = verifyPackage(item.kind, item.id, res.body)
        return { body: res.body, hash }
      } catch (err) {
        if (!(err instanceof CorruptBodyError)) throw err
        last = err
        log.warn('package_corrupt', { kind: item.kind, id: item.id, attempt, message: err.message })
      }
    }
    return { corrupt: last }
  }

  async function accept(item) {
    const prev = await buffer.readEntity(item.kind, item.id)
    // ID вернулся в индекс с тем же хешем, что принят: пакет не менялся, запрашивать его заново незачем.
    const fetched = item.reason === 'restored' && prev ? { body: prev.package, hash: prev.hash } : await fetchVerified(item)
    if (fetched.notFound) {
      counts.notFound++
      fail({ event: 'package_not_found', kind: item.kind, id: item.id, http: 404, code: 'OSP_NOT_FOUND', message: 'Пакет не найден (404): локальные данные не тронуты, индекс будет перечитан' }, 'warn')
      return false
    }
    if (fetched.corrupt) {
      counts.rejected++
      fail({ event: 'package_rejected', kind: item.kind, id: item.id, message: `Пакет не принят: после ${maxPackageAttempts} попыток ${fetched.corrupt.message}` })
      return false
    }
    const newerThanIndex = fetched.hash !== item.indexHash
    if (newerThanIndex) {
      counts.newerThanIndex++
      log.info('package_newer_than_index', { kind: item.kind, id: item.id })
    }
    // Тот же хеш, что уже принят (индекс отставал): записывать и применять заново нечего.
    if (prev && prev.hash === fetched.hash && !prev.marks?.missingSince) return true
    const outcomeOfApply = await apply({
      kind: item.kind, id: item.id, prev: prev ?? null,
      next: { hash: fetched.hash, package: fetched.body },
      ctx: { ...baseCtx, reason: item.reason, indexHash: item.indexHash, newerThanIndex, missingSince: null },
    })
    await buffer.writeEntity({
      kind: item.kind, id: item.id, hash: fetched.hash, package: fetched.body,
      layout: outcomeOfApply?.layout ?? prev?.layout ?? emptyLayout(),
      marks: { ...(outcomeOfApply?.marks ?? {}), missingSince: null },
    })
    counts.accepted++
    return true
  }

  let complete = true
  let stopCycle = false
  for (const item of queue) {
    throwIfAborted(signal)
    try {
      if (!(await accept(item))) complete = false
    } catch (err) {
      if (err instanceof AbortedError || err instanceof ApiAuthError) throw err
      complete = false
      counts.failed++
      fail({ event: err instanceof ApiError ? 'package_failed' : 'apply_failed', kind: item.kind, id: item.id, ...errorInfo(err) })
      if (err instanceof ApiError && CYCLE_ABORTING.has(err.kind)) {
        stopCycle = true
        break
      }
    }
    done++
    if (done % 10 === 0) onProgress({ done, total: queue.length })
  }
  onProgress({ done, total: queue.length })

  // Шаг 8: исчезнувшие ID — ничего не удалять, только отметка.
  if (!stopCycle) {
    for (const item of missing) {
      throwIfAborted(signal)
      try {
        const prev = await buffer.readEntity(item.kind, item.id)
        if (!prev) continue
        const missingSince = now().toISOString()
        const out = await apply({
          kind: item.kind, id: item.id, prev, next: { hash: prev.hash, package: prev.package },
          ctx: { ...baseCtx, reason: 'missing', indexHash: null, newerThanIndex: false, missingSince },
        })
        await buffer.writeEntity({
          kind: item.kind, id: item.id, hash: prev.hash, package: prev.package, acceptedAt: prev.acceptedAt,
          layout: out?.layout ?? prev.layout ?? emptyLayout(),
          marks: { ...(prev.marks ?? {}), ...(out?.marks ?? {}), missingSince },
        })
        log.info('entity_missing_marked', { kind: item.kind, id: item.id, missingSince })
      } catch (err) {
        if (err instanceof AbortedError) throw err
        complete = false
        counts.failed++
        fail({ event: 'missing_mark_failed', kind: item.kind, id: item.id, ...errorInfo(err) })
      }
    }
  } else {
    complete = false
  }

  // Шаг 9: индекс и ETag — последними и только при полном успехе цикла. Иначе следующий цикл не получит 304.
  if (complete) {
    await buffer.saveIndex({ etag: indexResponse.etag, index: indexResponse.body })
    indexSaved = true
    outcome = 'complete'
  } else {
    outcome = counts.accepted > 0 ? 'partial' : 'failed'
  }
  log.info('cycle_end', { outcome, ...counts })
  return result()
}
