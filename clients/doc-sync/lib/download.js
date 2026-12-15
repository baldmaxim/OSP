// Скачивание файлов (ТЗ, п. 4.6, 5.4). Файл сначала целиком оказывается во временном `*.part` в `.sync/parts/`, проверяется
// и только потом переносится в папку заявки: неполный файл готовым не считается никогда.
//
//   const dl = createDownloader({ api, syncDir, log, limit })
//   dl.fetchFile({ id, size, sha256, signal, priorAttempts })  -> результат (см. ниже)
//   dl.copyForReuse({ id, src, size, sha256 })      -> { ok, part, size, sha256 } | { ok: false, reason: 'missing' | 'changed' | 'busy' }
//   dl.headEtag(id, { signal })                     -> строка ETag объекта или null (HEAD, без чтения содержимого)
//   dl.placePart(id, dest)                          -> перенос проверенного .part на место (атомарно, НИКОГДА не поверх файла)
//   dl.discard(id)                                  -> убрать .part и сведения о нём
//   dl.orphanParts(isKnown, { olderThanMs })        -> убрать осиротевшие .part и .part.json (свои временные файлы)
//
// Результат fetchFile:
//   { status: 'ok',       part, size, sha256, etag, downloads }   проверен (SHA-256 из пакета совпал; при `null` посчитан)
//   { status: 'mismatch', part, size, sha256, etag, downloads, reason: 'sha256' | 'size' }
//                                  две загрузки подряд не совпали с пакетом: байты сохранены, конечное состояние
//   { status: 'changed' | 'missing' | 'not_found', http, code, message }   409, 410, 404: файл не получен
// Временные сбои сети, 5xx и исчерпанные 429/503 пробрасываются как ApiError: apply не принимает пакет, следующий цикл
// продолжит с места обрыва (.part и ETag остаются).
//
// Порядок скачивания (ТЗ, п. 5.4):
//   • .part лежит в `.sync/parts/<id>.part`, рядом `<id>.part.json`: { etag, attempt, complete, verified }. etag — ETag ответа
//     (докачка — `Range: bytes=<n>-` и `If-Range: <ETag>`); attempt — номер загрузки с проверкой (1 или 2), которой принадлежат
//     байты: сбой посреди второй загрузки не даёт третьей; complete — тело получено целиком; verified — фактические размер и
//     SHA-256 после проверки. Ответ 200 вместо 206 (объект изменился) — файл пишется заново; 416 — заново целиком.
//   • Обрыв посреди тела внутри одного вызова возобновляется до resumeAttempts раз; дальше ошибка уходит наверх.
//   • Размер и SHA-256 сверяются с пакетом. Не совпало — ОДНА повторная загрузка с нуля. Снова не совпало — байты
//     сохраняются как есть (status 'mismatch'). Всего загрузок с проверкой не больше MAX_VERIFIED_DOWNLOADS = 2 — и через
//     сбои, и через циклы (номер загрузки хранится в .part.json). priorAttempts — сколько загрузок уже было раньше (файл,
//     у которого позже появился несовпавший SHA-256, получает ОДНУ повторную загрузку: priorAttempts = 1).
//   • Полный .part, оставшийся от прерванного переноса или от занятого места назначения, берётся без запроса: совпал с пакетом
//     — идёт в дело; не совпал, но это уже вторая загрузка — конечное состояние (status 'mismatch').
//   • `sha256: null` в пакете — хеш считается по полученным байтам (проверяется только размер) и возвращается вызывающему.
//   • 429 без Retry-After и прочие повторы до ответа — в клиенте API (api.js). Параллельных скачиваний не больше
//     limit (config.downloads ≤ 4, предел портала на ключ): один общий ограничитель на процесс.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { ApiAuthError, ApiError } from './api.js'
import { AbortedError, throwIfAborted } from './util.js'

export const MAX_VERIFIED_DOWNLOADS = 2
export const RESUME_ATTEMPTS = 3
const RESUMABLE = new Set(['network', 'timeout'])
export const BUSY_CODES = new Set(['EBUSY', 'EPERM', 'EACCES'])
// .part, которого нет ни в одном пакете, но который моложе суток, не трогают: так докачивается первая выгрузка, прерванная посреди файла.
export const ORPHAN_PART_AGE_MS = 24 * 3600 * 1000

// Общий ограничитель параллельности: не больше max задач одновременно, остальные ждут очереди.
export function createLimiter(max) {
  let active = 0
  const queue = []
  const release = () => {
    active -= 1
    const next = queue.shift()
    if (next) next()
  }
  return (task) => new Promise((resolve, reject) => {
    const start = () => {
      active += 1
      Promise.resolve().then(task).then(resolve, reject).finally(release)
    }
    if (active < max) start()
    else queue.push(start)
  })
}

// SHA-256 и размер файла потоком: файл любого размера не читается в память целиком.
export async function hashFile(file, { signal } = {}) {
  const hash = crypto.createHash('sha256')
  let size = 0
  const stream = fs.createReadStream(file)
  try {
    for await (const chunk of stream) {
      throwIfAborted(signal)
      hash.update(chunk)
      size += chunk.length
    }
  } finally {
    stream.destroy()
  }
  return { sha256: hash.digest('hex'), size }
}

// Небольшое тело (JSON ошибки 409 и 410) читается с пределом; поток всегда закрывается.
async function readSmall(body, limit = 8192) {
  if (!body) return ''
  const chunks = []
  let total = 0
  try {
    for await (const chunk of body) {
      chunks.push(Buffer.from(chunk))
      total += chunk.length
      if (total >= limit) break
    }
  } catch {
    // тело не нужно для решения — текст ошибки лишь пояснение
  } finally {
    await body.cancel().catch(() => {})
  }
  return Buffer.concat(chunks).toString('utf8').slice(0, limit)
}

function errorFields(text) {
  try {
    const parsed = JSON.parse(text)
    return {
      code: typeof parsed?.code === 'string' ? parsed.code.slice(0, 80) : null,
      message: typeof parsed?.error === 'string' ? parsed.error.slice(0, 300) : null,
    }
  } catch {
    return { code: null, message: null }
  }
}

const STATUS_KIND = { 404: 'not_found', 409: 'changed', 410: 'missing' }

export function createDownloader({ api, syncDir, log = null, limit = 4, fsp = fs.promises, resumeAttempts = RESUME_ATTEMPTS, readStream = fs.createReadStream } = {}) {
  if (!api || !syncDir) throw new Error('Для скачивания нужны клиент API и папка .sync')
  const partsDir = path.join(syncDir, 'parts')
  const run = createLimiter(limit)
  const partFile = (id) => path.join(partsDir, `${id}.part`)
  const metaFile = (id) => `${partFile(id)}.json`
  const warn = (event, fields) => log?.warn?.(event, fields)

  const sizeOf = async (file) => fsp.stat(file).then((s) => s.size, (err) => { if (err?.code === 'ENOENT') return 0; throw err })

  async function readMeta(id) {
    try {
      const data = JSON.parse(await fsp.readFile(metaFile(id), 'utf8'))
      return data && typeof data === 'object' && !Array.isArray(data) ? data : null
    } catch {
      return null
    }
  }
  const writeMeta = (id, meta) => fsp.writeFile(metaFile(id), JSON.stringify(meta))
  const partExists = (id) => fsp.stat(partFile(id)).then(() => true, (err) => { if (err?.code === 'ENOENT') return false; throw err })

  async function discard(id) {
    await fsp.rm(partFile(id), { force: true })
    await fsp.rm(metaFile(id), { force: true })
  }

  // Одна передача: запрос (с докачкой, если можно) и запись тела в .part до конца. Возвращает { status: 'body', etag }
  // или { status: 'changed' | 'missing' | 'not_found', ... } без тела.
  async function transfer({ id, size, signal, attempt }) {
    let failures = 0
    let restarts = 0
    for (;;) {
      throwIfAborted(signal)
      let have = await sizeOf(partFile(id))
      const meta = have > 0 ? await readMeta(id) : null
      // Докачивать можно, только зная ETag и пока .part короче файла; иначе — с нуля.
      if (have > 0 && (!meta?.etag || meta.complete || (Number.isFinite(size) && have >= size))) {
        await discard(id)
        have = 0
      }
      const headers = have > 0 ? { range: `bytes=${have}-`, 'if-range': meta.etag } : {}
      const res = await api.stream(`/files/${id}`, { headers, accept: [200, 206, 404, 409, 410, 416], signal })

      if (STATUS_KIND[res.status]) {
        const fields = errorFields(await readSmall(res.body))
        return { status: STATUS_KIND[res.status], http: res.status, ...fields }
      }
      if (res.status === 416) {
        // Диапазон вне файла: то, что лежит в .part, не годится — заново целиком (ТЗ, п. 4.8).
        await res.body?.cancel().catch(() => {})
        await discard(id)
        if (restarts++ >= 1) throw new ApiError('unexpected', 'Сервер ответил 416 на запрос файла целиком', { status: 416 })
        continue
      }
      if (res.status === 206) {
        const range = /^bytes (\d+)-\d+\/(?:\d+|\*)$/.exec(res.headers.get('content-range') ?? '')
        if (have === 0 || !range || Number(range[1]) !== have) {
          // Сервер отдал не с того места: тело не годится, начинаем заново.
          await res.body?.cancel().catch(() => {})
          await discard(id)
          if (restarts++ >= 1) throw new ApiError('unexpected', 'Сервер ответил 206 не с запрошенного места', { status: 206 })
          continue
        }
      }
      const etag = res.headers.get('etag') ?? meta?.etag ?? null
      const resumed = res.status === 206
      if (!resumed) {
        await fsp.mkdir(partsDir, { recursive: true })
        await discard(id)
      }
      if (!resumed || !meta) await writeMeta(id, { etag, attempt, complete: false })
      const handle = await fsp.open(partFile(id), resumed ? 'a' : 'w')
      try {
        for await (const chunk of res.body ?? []) {
          throwIfAborted(signal)
          await handle.write(chunk)
        }
        await handle.sync()
        return { status: 'body', etag, resumed }
      } catch (err) {
        if (err instanceof AbortedError || err instanceof ApiAuthError) throw err
        // Обрыв посреди тела: .part и ETag остаются, следующий проход продолжит с места обрыва.
        if (!(err instanceof ApiError) || !RESUMABLE.has(err.kind) || ++failures > resumeAttempts) throw err
        warn('file_resume', { fileId: id, kind: err.kind, failures })
      } finally {
        await handle.close().catch(() => {})
      }
    }
  }

  // Сверка фактических размера и SHA-256 с пакетом. declared — SHA-256 из пакета или null.
  function judge(actual, { id, size, sha256 }) {
    if (sha256) {
      if (actual.sha256 === sha256) {
        if (Number.isFinite(size) && actual.size !== size) warn('file_size_differs', { fileId: id, expected: size, actual: actual.size })
        return { ok: true, ...actual }
      }
      return { ok: false, reason: 'sha256', ...actual }
    }
    if (Number.isFinite(size) && actual.size !== size) return { ok: false, reason: 'size', ...actual }
    return { ok: true, ...actual }
  }

  // Проверка .part по пакету; результат запоминается в .part.json (фактический SHA-256 готового .part).
  async function verify({ id, size, sha256 }, signal) {
    const check = judge(await hashFile(partFile(id), { signal }), { id, size, sha256 })
    const meta = (await readMeta(id)) ?? {}
    await writeMeta(id, { ...meta, complete: true, verified: { sha256: check.sha256, size: check.size } })
    return check
  }

  const okResult = (id, check, etag, downloads) => ({ status: 'ok', part: partFile(id), size: check.size, sha256: check.sha256, etag, downloads })
  const mismatchResult = (id, check, etag, downloads) => ({ status: 'mismatch', part: partFile(id), size: check.size, sha256: check.sha256, etag, downloads, reason: check.reason })

  async function fetchOne({ id, size, sha256, signal, priorAttempts = 0 }) {
    await fsp.mkdir(partsDir, { recursive: true })
    let attempt = Math.min(Math.max(priorAttempts, 0), MAX_VERIFIED_DOWNLOADS) + 1
    if (await partExists(id)) {
      const meta = await readMeta(id)
      const have = (await fsp.stat(partFile(id))).size
      // Тело могло прийти целиком, а процесс — умереть до проверки: .part ровно в размер файла считается полным.
      if (meta?.complete || (meta?.etag && Number.isFinite(size) && size > 0 && have === size)) {
        // Готовый .part (проверен ранее, место назначения было занято или процесс умер до переноса): запрос не нужен.
        const known = meta.complete && meta.verified && meta.verified.size === have && typeof meta.verified.sha256 === 'string'
        const check = judge(known ? { sha256: meta.verified.sha256, size: meta.verified.size } : await hashFile(partFile(id), { signal }), { id, size, sha256 })
        if (check.ok) return okResult(id, check, meta.etag ?? null, 0)
        const done = Number.isInteger(meta.attempt) ? meta.attempt : 1
        if (done >= MAX_VERIFIED_DOWNLOADS) {
          warn('file_hash_mismatch', { fileId: id, reason: check.reason, declared: sha256 ?? null, actual: check.sha256 })
          return mismatchResult(id, check, meta.etag ?? null, 0)
        }
        attempt = Math.max(attempt, done + 1)
        await discard(id)
      } else if (meta?.etag) {
        // Недокачанный .part принадлежит своей загрузке: сбой посреди второй не даёт третьей.
        attempt = Math.max(attempt, Number.isInteger(meta.attempt) ? meta.attempt : 1)
      } else {
        await discard(id)
      }
    }
    let last = null
    let etag = null
    let downloads = 0
    for (; attempt <= MAX_VERIFIED_DOWNLOADS; attempt++) {
      // К началу загрузки .part либо нет (после проверки его убирают), либо это недокачанный остаток ЭТОЙ ЖЕ загрузки: докачиваем.
      const got = await transfer({ id, size, signal, attempt })
      if (got.status !== 'body') return got
      downloads++
      etag = got.etag
      const check = await verify({ id, size, sha256 }, signal)
      if (check.ok) return okResult(id, check, etag, downloads)
      last = check
      if (attempt < MAX_VERIFIED_DOWNLOADS) {
        warn('file_verify_retry', { fileId: id, reason: check.reason, attempt })
        await discard(id)
      }
    }
    warn('file_hash_mismatch', { fileId: id, reason: last.reason, declared: sha256 ?? null, actual: last.sha256 })
    return mismatchResult(id, last, etag, downloads)
  }

  // Копия локального файла в .part с проверкой: хеш считается по тем самым байтам, которые копируются, поэтому
  // источник, изменённый сотрудником, в дело не попадёт (ТЗ, п. 5.4).
  async function copyForReuse({ id, src, size, sha256, signal }) {
    await fsp.mkdir(partsDir, { recursive: true })
    // Готовый .part с тем же SHA-256 (место назначения было занято при прошлой попытке) берётся как есть.
    if (await partExists(id)) {
      const meta = await readMeta(id)
      const have = (await fsp.stat(partFile(id))).size
      if (meta?.complete && meta.verified?.sha256 === sha256 && meta.verified.size === have && (!Number.isFinite(size) || have === size)) {
        return { ok: true, part: partFile(id), size: have, sha256, etag: meta.etag ?? null, kept: true }
      }
    }
    await discard(id)
    const hash = crypto.createHash('sha256')
    let total = 0
    let handle = null
    let input = null
    try {
      handle = await fsp.open(partFile(id), 'w')
      input = readStream(src)
      for await (const chunk of input) {
        throwIfAborted(signal)
        hash.update(chunk)
        total += chunk.length
        await handle.write(chunk)
      }
      await handle.sync()
    } catch (err) {
      input?.destroy()
      if (handle) await handle.close().catch(() => {})
      handle = null
      await discard(id)
      if (err?.code === 'ENOENT') return { ok: false, reason: 'missing' }
      // Источник занят (открыт в Word и т. п.): сейчас он непригоден, но и не «изменён» — файл придётся скачать.
      if (BUSY_CODES.has(err?.code)) return { ok: false, reason: 'busy' }
      throw err
    } finally {
      input?.destroy()
      if (handle) await handle.close().catch(() => {})
    }
    const actual = hash.digest('hex')
    if (actual !== sha256 || (Number.isFinite(size) && total !== size)) {
      await discard(id)
      return { ok: false, reason: 'changed' }
    }
    await writeMeta(id, { etag: null, attempt: 1, complete: true, verified: { sha256: actual, size: total } })
    return { ok: true, part: partFile(id), size: total, sha256: actual, etag: null }
  }

  // HEAD: ETag объекта без чтения содержимого. Любой сбой — null (решение «скачивать ли» остаётся прежним).
  async function headEtag(id, { signal } = {}) {
    try {
      const res = await api.stream(`/files/${id}`, { method: 'HEAD', accept: [200, 404, 409, 410], signal })
      await res.body?.cancel?.().catch(() => {})
      return res.status === 200 ? res.headers.get('etag') : null
    } catch (err) {
      if (err instanceof AbortedError || err instanceof ApiAuthError) throw err
      return null
    }
  }

  // Перенос проверенного .part на место. Записи поверх существующего файла нет НИКОГДА: dest должен быть свободен (вызывающий
  // уже подобрал имя через freeRel), иначе ошибка EEXIST. Занятость Windows (EBUSY, EPERM, EACCES) на долю секунды повторяется;
  // не прошло — исключение с тем же кодом, .part остаётся нетронутым (готовый файл берётся без повторной загрузки).
  async function placePart(id, dest) {
    await fsp.mkdir(path.dirname(dest), { recursive: true })
    const exists = await fsp.lstat(dest).then(() => true, (err) => { if (err?.code === 'ENOENT') return false; throw err })
    if (exists) {
      const err = new Error(`Файл уже есть: ${dest}`)
      err.code = 'EEXIST'
      throw err
    }
    for (let attempt = 1; ; attempt++) {
      try {
        await fsp.rename(partFile(id), dest)
        break
      } catch (err) {
        if (attempt >= 3 || !BUSY_CODES.has(err?.code)) throw err
        await new Promise((resolve) => setTimeout(resolve, 40 * attempt))
      }
    }
    await fsp.rm(metaFile(id), { force: true })
  }

  // Осиротевшие .part и .part.json: ID файла нет ни в одном принятом пакете. Это свои временные файлы программы. Свежие
  // не трогаются (olderThanMs): .part ещё не принятой сущности — докачка прерванной первой выгрузки. Метаданные без .part
  // бесполезны и убираются сразу.
  async function orphanParts(isKnown, { olderThanMs = ORPHAN_PART_AGE_MS, now = Date.now() } = {}) {
    let names
    try {
      names = await fsp.readdir(partsDir)
    } catch (err) {
      if (err?.code === 'ENOENT') return 0
      throw err
    }
    const present = new Set(names)
    let removed = 0
    for (const name of names) {
      const match = /^([0-9a-f-]{36})\.part(\.json)?$/.exec(name)
      if (!match || isKnown(match[1])) continue
      const file = path.join(partsDir, name)
      if (match[2] && !present.has(`${match[1]}.part`)) {
        await fsp.rm(file, { force: true })
        removed++
        continue
      }
      const st = await fsp.stat(file).catch(() => null)
      if (!st || now - st.mtimeMs < olderThanMs) continue
      await fsp.rm(file, { force: true })
      removed++
    }
    return removed
  }

  return {
    partsDir,
    partFile,
    fetchFile: (spec) => run(() => fetchOne(spec)),
    copyForReuse: (spec) => run(() => copyForReuse(spec)),
    headEtag,
    placePart,
    discard,
    orphanParts,
  }
}
