// Цикл опроса — ТЗ, п. 5.3, шаги 0–9. Один вызов runCycle — один цикл.
//
//   0. reconcile(ctx)        свести локальное состояние к желаемому. ДО запроса индекса и независимо от 304.
//                            Здесь (reconcile.js) выполняются отложенные переносы и повторы (.sync/pending.json) и
//                            проверяются правки сотрудников. Ядро вызывает хук и не знает, что внутри; ошибка хука пишется
//                            в журнал и цикл идёт дальше (желаемое состояние не теряется, повторится в следующем цикле).
//   1. GET /index            с If-None-Match из буфера. 304 — цикл окончен.
//   2. сравнение             индекса с принятыми сущностями: новые ID, другой хеш, исчезнувшие ID.
//   3. пакеты                сначала записи реестра, затем заявки. Хеш пакета пересчитывается (hash.js):
//        • не совпал с полем `hash` — до трёх попыток, затем ошибка в журнал: пакет не принят, ETag не сохраняется;
//        • совпал, но отличается от индекса — принять как более новый (индекс отстаёт до 60 с);
//        • 404 — локальное не трогать, ETag не сохранять, перечитать индекс в следующем цикле.
//   4–6. apply(...)          сравнение с прежним пакетом, файлы, папки — через интерфейс ниже (apply.js, registry.js).
//   7. запись сущности       только после успешного apply: сбой — пакет в буфер не попадает и всё повторится.
//   8. исчезнувший ID        ничего не удалять; в сущности отметка marks.missingSince («Нет на портале с <дата>»).
//   9. индекс и ETag         записываются последними и только если все пакеты приняты и ошибок не было.
//
// Итог runCycle: { outcome: 'complete' | 'not_modified' | 'partial' | 'failed', firstSync (индекс ещё не сохранялся — только
// информация), counts, errors [{event, kind, id, http, code, message, retryAfterMs}], indexSaved, retryAfterMs (на сколько
// портал просил отложить следующий запрос: runner не начинает следующий цикл раньше), startedAt, finishedAt, durationMs }.
// ApiAuthError (ключ не принят: 401 или 403 с кодом ключа) и AbortedError цикл не ловит — они прерывают его.
//
// ── Интерфейс apply и reconcile (настоящую раскладку подставляют apply.js и reconcile.js) ───────────────────────────
//
//   apply({ kind, id, prev, next, ctx }) -> Promise<void | { layout?, marks? }>
//   reconcile(ctx)                       -> Promise<void>                                (шаг 0)
//
// Как подставить: runner (runOnce, runLoop) принимает либо готовые `apply` и `reconcile`, либо фабрики
//   makeApply({ api, buffer, log, config, paths }) и makeReconcile({ api, buffer, log, config, paths }),
// где api — клиент API (request, stream, getPackage…), buffer — узкий фасад (см. ниже), config — проверенные
// настройки, paths — пути данных. Фабрики вызываются один раз при запуске, когда ключ, замок и буфер уже готовы.
//
//   kind   'request' | 'contract'
//   id     UUID сущности
//   prev   прежняя ПРИНЯТАЯ запись буфера или null (сущность новая): { kind, id, hash, acceptedAt, marks, layout, package }
//   next   то, что принимается: { hash, package } — пакет уже прошёл проверку хеша. При ctx.reason 'missing' и
//          'restored' next повторяет prev (пакет не менялся, меняется только отметка).
//   ctx    {
//            reason       'new' | 'changed' | 'restored' (ID вернулся в индекс) | 'missing' (ID исчез из индекса)
//            initial      true — сущность принимается впервые (reason 'new'), но она была известна к моменту исходной
//                         выгрузки или восстановления буфера: ID входит в базовый список (первый индекс, state.json)
//                         либо в последний сохранённый индекс. ИИ для такой сущности не запускается (ТЗ, п. 5.7).
//                         Это признак сущности, а не цикла: «ядовитый» ID, который никак не принимается, не делает
//                         исходными все остальные; потерянный файл одной сущности при живом индексе не делает её «новой».
//                         Для reason, отличных от 'new', всегда false
//            layout       самая свежая известная раскладка сущности: действующая контрольная точка прерванного apply,
//                         иначе prev.layout, иначе пустая { folder: null, files: {} }. Начинайте с неё, а не с prev.layout.
//                         Точка действует, только пока layoutRev записи не изменился (принятием пакета или updateLayout
//                         шага 0): устаревшую точку ядро снимает с предупреждением checkpoint_stale (подробности — buffer.js)
//            checkpointLayout(layout) -> Promise<void>  зафиксировать промежуточную раскладку (атомарно, не принимая
//                         пакет): после обрыва уже скачанные и разложенные файлы известны и в следующем apply
//                         придут в ctx.layout. Вызывайте после каждого файла или пачки; передавайте раскладку целиком
//            missingSince для reason 'missing' — время отметки (ISO); иначе null
//            indexHash    хеш этого ID в индексе (при 'missing' — null)
//            newerThanIndex  пакет новее индекса (хеш пакета не равен хешу индекса)
//            api          клиент API (api.stream для файлов, api.request); ключ и политика повторов — общие
//            buffer       узкий фасад буфера (buffer.js): listEntities(kind?), readEntity(kind, id), readLayout(kind, id),
//                         listCheckpoints(), updateLayout(kind, id, layout, marks) — атомарно, без смены hash и package.
//                         updateLayout для СВОЕЙ сущности внутри apply запрещён (исключение): раскладку своей сущности apply
//                         возвращает ({ layout }) и фиксирует checkpointLayout; чужие сущности менять можно
//            settings     проверенные настройки (config.js)
//            now          () => Date
//            log          логгер (журнал); signal  AbortSignal остановки
//            getPackage(kind, id) -> Promise<package | null>  принятый ранее пакет из буфера. Записи реестра
//                         обрабатываются раньше заявок, поэтому при apply заявки пакеты её записей уже приняты
//          }
//   Возврат: { layout } — итоговая раскладка (иначе сохраняется последняя зафиксированная checkpointLayout, а если её нет — ctx.layout); { marks } — отметки: сохраняются вместе с
//   прежними (marks = { ...prev.marks, ...marks, missingSince }; missingSince ведёт только ядро).
//   Исключение — пакет не принят, ETag не сохраняется, цикл идёт дальше; ApiAuthError и AbortedError прерывают цикл.
//   apply может вызываться повторно для той же сущности (все шаги безопасны для повтора) и обязан быть идемпотентным.
//   runCycle без apply только записывает пакет; runner подставляет настоящую раскладку заявок (apply.js) и шаг 0 (reconcile.js).
//
//   reconcile(ctx): ctx — { reason: 'reconcile', api, buffer, settings, now, log, signal, getPackage }. Раскладку принятых
//   сущностей читают через buffer.readLayout (самая свежая, с учётом контрольных точек прерванного apply) и меняют через
//   buffer.updateLayout; сущности, которых в буфере ещё нет, но у которых есть контрольная точка, видны в buffer.listCheckpoints().
import { ApiAuthError, ApiError, CorruptBodyError } from './api.js'
import { stateHash, etagHash } from './hash.js'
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
  retryAfterMs: err instanceof ApiError ? err.retryAfterMs : null,
  ...extra,
})

// Ответ 401 или 403 без кода ключа (прокси, nginx): опрос не останавливается, но по каждому ID спрашивать бессмысленно.
const isProxyDenial = (err) => err instanceof ApiError && err.kind === 'unexpected' && (err.status === 401 || err.status === 403)
const abortsCycle = (err) => err instanceof ApiError && (CYCLE_ABORTING.has(err.kind) || isProxyDenial(err))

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
  // Обёртка вокруг всего, что раскладывает файлы (шаг 0, приём одной сущности): служба анализа собирает пути только между
  // такими участками (analysis.js, createMutex).
  exclusive = (fn) => fn(),
  maxPackageAttempts = MAX_PACKAGE_ATTEMPTS,
} = {}) {
  const startedAt = now()
  const counts = emptyCounts()
  const errors = []
  let outcome = null
  let indexSaved = false

  // Сохранённый индекс (может не быть: первая выгрузка, потерянный буфер) и базовый список исходной выгрузки.
  const stored = storedIndex === undefined ? await buffer.loadIndex() : storedIndex
  const state = await buffer.loadState()
  // Только информация для журнала и статуса: сам признак «исходная» — у каждой сущности (ctx.initial).
  const firstSync = stored === null
  const facade = buffer.facade()
  const baseCtx = {
    settings, now, log, signal, api, buffer: facade,
    getPackage: async (kind, id) => (await buffer.readEntity(kind, id))?.package ?? null,
  }
  log.info('cycle_start', { firstSync, entities: buffer.size })

  let retryAfterMs = 0
  const result = () => {
    const finishedAt = now()
    return {
      outcome, firstSync, counts, errors, indexSaved, retryAfterMs,
      startedAt: startedAt.toISOString(), finishedAt: finishedAt.toISOString(), durationMs: finishedAt - startedAt,
    }
  }
  const fail = (entry, level = 'error') => {
    errors.push(entry)
    if (entry.retryAfterMs > retryAfterMs) retryAfterMs = entry.retryAfterMs
    const { event, ...fields } = entry
    log[level](event ?? 'cycle_error', fields)
  }

  // Шаг 0.
  try {
    await exclusive(() => reconcile({ ...baseCtx, reason: 'reconcile' }))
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

  // Базовый список исходной выгрузки: ID первого индекса (а при потере index.json после завершённой выгрузки —
  // и ID нынешнего индекса: это восстановление буфера). Пока выгрузка не завершена, список не растёт: сущности,
  // появившиеся позже, исходными не считаются, даже если один «ядовитый» ID не даёт выгрузке завершиться.
  if (state.baseline === null || (stored === null && state.baselineDone)) {
    const merged = { requests: new Set(state.baseline?.requests ?? []), contracts: new Set(state.baseline?.contracts ?? []) }
    for (const id of parsed.requests.keys()) merged.requests.add(id)
    for (const id of parsed.contracts.keys()) merged.contracts.add(id)
    state.baseline = { requests: [...merged.requests], contracts: [...merged.contracts] }
    await buffer.saveState(state)
  }
  const known = {
    request: new Set([...state.baseline.requests, ...(stored?.index?.requests ?? []).map((item) => item?.id)]),
    contract: new Set([...state.baseline.contracts, ...(stored?.index?.contracts ?? []).map((item) => item?.id)]),
  }

  // Шаг 2: сравнение с принятыми сущностями.
  const todo = { contract: [], request: [] }
  for (const kind of ['contract', 'request']) {
    const inIndex = parsed[`${kind}s`]
    for (const id of parsed[`${kind}Order`]) {
      const indexHash = inIndex.get(id)
      const header = buffer.header(kind, id)
      if (!header) {
        todo[kind].push({ kind, id, indexHash, reason: 'new', initial: known[kind].has(id) })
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

  // Контекст apply для сущности: общий + её раскладка и контрольная точка. baseRev — layoutRev принятой записи на начало
  // apply: к нему привязана точка, и по нему принятие проверяет, что раскладку не меняли в обход правил. Внутри apply свою
  // сущность через buffer.updateLayout менять нельзя: принятие затёрло бы правку (раскладку возвращает сам apply).
  async function entityCtx(kind, id, prev, targetHash, extra) {
    const layout = await buffer.freshestLayout(kind, id, prev)
    const guarded = Object.freeze({
      ...facade,
      updateLayout: async (k, i, ...rest) => {
        if (k === kind && i === id) {
          throw new Error(`Внутри apply нельзя менять раскладку принимаемой сущности (${kind} ${id}) через buffer.updateLayout: верните { layout } или используйте ctx.checkpointLayout`)
        }
        return facade.updateLayout(k, i, ...rest)
      },
    })
    return {
      ...baseCtx, ...extra, buffer: guarded, layout,
      checkpointLayout: (next) => buffer.checkpointLayout(kind, id, next, { baseRev: prev?.layoutRev ?? 0, targetHash }),
    }
  }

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
    const ctx = await entityCtx(item.kind, item.id, prev, fetched.hash, {
      reason: item.reason, initial: item.reason === 'new' && item.initial === true, indexHash: item.indexHash, newerThanIndex, missingSince: null,
    })
    const out = await apply({ kind: item.kind, id: item.id, prev: prev ?? null, next: { hash: fetched.hash, package: fetched.body }, ctx })
    await buffer.writeEntity({
      kind: item.kind, id: item.id, hash: fetched.hash, package: fetched.body,
      layout: out?.layout ?? await buffer.freshestLayout(item.kind, item.id, prev),
      marks: { ...(prev?.marks ?? {}), ...(out?.marks ?? {}), missingSince: null },
      expectRev: prev?.layoutRev ?? 0,
    })
    await buffer.clearCheckpoint(item.kind, item.id)
    counts.accepted++
    return true
  }

  async function markMissing(item) {
    const prev = await buffer.readEntity(item.kind, item.id)
    if (!prev) return
    const missingSince = now().toISOString()
    const ctx = await entityCtx(item.kind, item.id, prev, prev.hash, {
      reason: 'missing', initial: false, indexHash: null, newerThanIndex: false, missingSince,
    })
    const out = await apply({ kind: item.kind, id: item.id, prev, next: { hash: prev.hash, package: prev.package }, ctx })
    await buffer.writeEntity({
      kind: item.kind, id: item.id, hash: prev.hash, package: prev.package, acceptedAt: prev.acceptedAt,
      layout: out?.layout ?? await buffer.freshestLayout(item.kind, item.id, prev),
      marks: { ...(prev.marks ?? {}), ...(out?.marks ?? {}), missingSince },
      expectRev: prev.layoutRev ?? 0,
    })
    await buffer.clearCheckpoint(item.kind, item.id)
    log.info('entity_missing_marked', { kind: item.kind, id: item.id, missingSince })
  }

  let complete = true
  let stopCycle = false
  for (const item of queue) {
    throwIfAborted(signal)
    try {
      if (!(await exclusive(() => accept(item)))) complete = false
    } catch (err) {
      if (err instanceof AbortedError || err instanceof ApiAuthError) throw err
      complete = false
      counts.failed++
      fail({ event: err instanceof ApiError ? 'package_failed' : 'apply_failed', kind: item.kind, id: item.id, ...errorInfo(err) })
      if (abortsCycle(err)) {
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
        await exclusive(() => markMissing(item))
      } catch (err) {
        if (err instanceof AbortedError || err instanceof ApiAuthError) throw err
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
    if (!state.baselineDone) {
      state.baselineDone = true
      await buffer.saveState(state)
    }
    await buffer.saveIndex({ etag: indexResponse.etag, index: indexResponse.body })
    indexSaved = true
    outcome = 'complete'
  } else {
    outcome = counts.accepted > 0 ? 'partial' : 'failed'
  }
  log.info('cycle_end', { outcome, ...counts })
  return result()
}
