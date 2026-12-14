// Скачивание файлов (ТЗ, п. 4.6, 5.4). Файл сначала целиком оказывается во временном `*.part` в `.sync/parts/`, проверяется
// и только потом переносится в папку заявки: неполный файл готовым не считается никогда.
//
//   const dl = createDownloader({ api, syncDir, log, limit })
//   dl.fetchFile({ id, size, sha256, signal })      -> результат (см. ниже)
//   dl.copyForReuse({ id, src, size, sha256 })      -> { ok, part, size, sha256 } | { ok: false, reason }
//   dl.headEtag(id, { signal })                     -> строка ETag объекта или null (HEAD, без чтения содержимого)
//   dl.placePart(id, dest)                          -> перенос проверенного .part на место (атомарно, без записи поверх)
//   dl.discard(id)                                  -> убрать .part и сведения о нём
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
//   • .part лежит в `.sync/parts/<id>.part`, рядом `<id>.part.json` с ETag ответа. Докачка — `Range: bytes=<n>-` и
//     `If-Range: <ETag>`. Ответ 200 вместо 206 (объект изменился) — файл пишется заново; 416 — заново целиком.
//   • Обрыв посреди тела внутри одного вызова возобновляется до resumeAttempts раз; дальше ошибка уходит наверх.
//   • Размер и SHA-256 сверяются с пакетом. Не совпало — ОДНА повторная загрузка с нуля. Снова не совпало — байты
//     сохраняются как есть (status 'mismatch'). Всего загрузок с проверкой не больше MAX_VERIFIED_DOWNLOADS = 2.
//   • Полный .part, оставшийся от прерванного переноса, проверяется без запроса: совпал по SHA-256 — идёт в дело.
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

export function createDownloader({ api, syncDir, log = null, limit = 4, fsp = fs.promises, resumeAttempts = RESUME_ATTEMPTS } = {}) {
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
      return data && typeof data.etag === 'string' && data.etag ? data : null
    } catch {
      return null
    }
  }
  const writeMeta = (id, etag) => fsp.writeFile(metaFile(id), JSON.stringify({ etag }))

  async function discard(id) {
    await fsp.rm(partFile(id), { force: true })
    await fsp.rm(metaFile(id), { force: true })
  }

  // Одна передача: запрос (с докачкой, если можно) и запись тела в .part до конца. Возвращает { status: 'body', etag }
  // или { status: 'changed' | 'missing' | 'not_found', ... } без тела.
  async function transfer({ id, size, signal, allowResume }) {
    let failures = 0
    let restarts = 0
    for (;;) {
      throwIfAborted(signal)
      let have = allowResume ? await sizeOf(partFile(id)) : 0
      const meta = have > 0 ? await readMeta(id) : null
      // Докачивать можно, только зная ETag и пока .part короче файла; иначе — с нуля.
      if (have > 0 && (!meta || (Number.isFinite(size) && have >= size))) {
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
      if (etag) await writeMeta(id, etag)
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

  // Проверка .part по пакету. declared — SHA-256 из пакета или null.
  async function verify({ id, size, sha256 }, signal) {
    const actual = await hashFile(partFile(id), { signal })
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

  async function fetchOne({ id, size, sha256, signal }) {
    await fsp.mkdir(partsDir, { recursive: true })
    // Полный .part от прерванного переноса: если он совпал с пакетом, запрос не нужен.
    if (sha256 && Number.isFinite(size) && size > 0 && (await sizeOf(partFile(id))) === size) {
      const meta = await readMeta(id)
      const check = await verify({ id, size, sha256 }, signal)
      if (check.ok) return { status: 'ok', part: partFile(id), size: check.size, sha256: check.sha256, etag: meta?.etag ?? null, downloads: 0 }
      await discard(id)
    }
    let last = null
    let etag = null
    for (let attempt = 1; attempt <= MAX_VERIFIED_DOWNLOADS; attempt++) {
      const got = await transfer({ id, size, signal, allowResume: attempt === 1 })
      if (got.status !== 'body') return got
      etag = got.etag
      const check = await verify({ id, size, sha256 }, signal)
      if (check.ok) return { status: 'ok', part: partFile(id), size: check.size, sha256: check.sha256, etag, downloads: attempt }
      last = check
      if (attempt < MAX_VERIFIED_DOWNLOADS) {
        warn('file_verify_retry', { fileId: id, reason: check.reason, attempt })
        await discard(id)
      }
    }
    warn('file_hash_mismatch', { fileId: id, reason: last.reason, declared: sha256 ?? null, actual: last.sha256 })
    return { status: 'mismatch', part: partFile(id), size: last.size, sha256: last.sha256, etag, downloads: MAX_VERIFIED_DOWNLOADS, reason: last.reason }
  }

  // Копия локального файла в .part с проверкой: хеш считается по тем самым байтам, которые копируются, поэтому
  // источник, изменённый сотрудником, в дело не попадёт (ТЗ, п. 5.4).
  async function copyForReuse({ id, src, size, sha256, signal }) {
    await fsp.mkdir(partsDir, { recursive: true })
    await discard(id)
    const hash = crypto.createHash('sha256')
    let total = 0
    let handle = null
    let input = null
    try {
      handle = await fsp.open(partFile(id), 'w')
      input = fs.createReadStream(src)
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
    return { ok: true, part: partFile(id), size: total, sha256: actual }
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

  // Перенос проверенного .part на место. Записи поверх существующего файла нет: dest должен быть свободен (вызывающий
  // уже подобрал имя). Занятость Windows (EBUSY, EPERM, EACCES) на долю секунды повторяется.
  async function placePart(id, dest, { overwrite = false } = {}) {
    await fsp.mkdir(path.dirname(dest), { recursive: true })
    if (!overwrite) {
      const exists = await fsp.lstat(dest).then(() => true, (err) => { if (err?.code === 'ENOENT') return false; throw err })
      if (exists) {
        const err = new Error(`Файл уже есть: ${dest}`)
        err.code = 'EEXIST'
        throw err
      }
    }
    for (let attempt = 1; ; attempt++) {
      try {
        await fsp.rename(partFile(id), dest)
        break
      } catch (err) {
        if (attempt >= 3 || !['EBUSY', 'EPERM', 'EACCES'].includes(err?.code)) throw err
        await new Promise((resolve) => setTimeout(resolve, 40 * attempt))
      }
    }
    await fsp.rm(metaFile(id), { force: true })
  }

  return {
    partsDir,
    partFile,
    fetchFile: (spec) => run(() => fetchOne(spec)),
    copyForReuse: (spec) => run(() => copyForReuse(spec)),
    headEtag,
    placePart,
    discard,
  }
}
