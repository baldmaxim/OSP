// Адаптер записи SIGNAL для загрузки файла заявки (signalUpload.js). Портал в SIGNAL только создаёт (Э-1, Р-8): папку, объект,
// версию нового файла и элемент-файл. Выжимка спецификации — .local/osp-signal-impl/signal-openapi-digest.md, раздел «Запись».
//
//   const client = createSignalClient({ …, clientId: <ключ записи>, scopes: SIGNAL_WRITE_SCOPES, allow: SIGNAL_WRITE_ALLOW, retries: 0 })
//   const write = createSignalWriteApi({ client })
//   await write.createFolder({ parentId, name })                    // PUT  /folders              → id папки
//   await write.createObject({ projectId, mimeType, size })         // PUT  /objects              → { objectId, signedUrl, ttlSec }
//   await putSignedObject({ url: signedUrl, hosts, body, size })    // PUT  по signedUrl          (отдельный fetch, без токена)
//   await write.commitObject(objectId)                              // POST /objects/{id}/uploading/commit
//   await write.createVersion({ objectId, projectId, name })        // POST /versions             → versionId
//   await write.createFileItem({ folderId, name, versionId })       // PUT  /items/file           → id элемента
//
// Клиент записи — второй экземпляр createSignalClient со списком allow: только эти пять операций и токен. Всё прочее — в том числе
// доступное ключу по его scopes (PUT /items/versions, PUT /items/link, copy-structure, шаблоны имён) — отвергается до сети
// (tests/osp-api/signal-upload-client.test.mjs). Создающие вызовы не повторяются (retries: 0): ключа идемпотентности в SIGNAL нет,
// повтор создал бы второй объект. Повтор после 401 и ожидание после 429 остаются — такой запрос SIGNAL не выполнил.
// Клиент чтения (signalApi.js) не меняется: его набор операций прежний.
import { Readable } from 'node:stream'
import { SignalError } from './signalClient.js'

const V1 = '/public/v1'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UUID_SRC = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'

export const SIGNAL_WRITE_SCOPES = Object.freeze(['docs:folder:create', 'docs:object:create', 'docs:version:create', 'docs:item:create'])
// Точный список «метод + путь» клиента записи. Сверяется метод и путь, а не operationId: у PUT /items/link тот же ItemCreateV1.
export const SIGNAL_WRITE_ALLOW = Object.freeze([
  Object.freeze({ method: 'PUT', path: /^\/public\/v1\/folders$/ }),
  Object.freeze({ method: 'PUT', path: /^\/public\/v1\/objects$/ }),
  Object.freeze({ method: 'POST', path: new RegExp(`^\\/public\\/v1\\/objects\\/${UUID_SRC}\\/uploading\\/commit$`) }),
  Object.freeze({ method: 'POST', path: /^\/public\/v1\/versions$/ }),
  Object.freeze({ method: 'PUT', path: /^\/public\/v1\/items\/file$/ }),
])
export const SIGNAL_WRITE_OPERATIONS = Object.freeze(['createFolder', 'createObject', 'commitObject', 'createVersion', 'createFileItem'])
// Пределы спецификации: имена 1–255, mimeType 1–100, размер объекта от 10 Б до 5 ГиБ.
export const SIGNAL_WRITE_LIMITS = Object.freeze({ nameChars: 255, mimeChars: 100, minBytes: 10, maxBytes: 5 * 1024 ** 3 })

const invalid = (what) => new SignalError('invalid', `SIGNAL: неверный ответ — ${what}`)
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const chars = (s) => [...String(s)].length

function uuidOf(v, what) {
  if (typeof v !== 'string' || !UUID.test(v)) throw invalid(what)
  return v.toLowerCase()
}
function argUuid(v, what) {
  if (typeof v !== 'string' || !UUID.test(v)) throw new SignalError('invalid', `SIGNAL: ${what} — не uuid`)
  return v.toLowerCase()
}
function argName(v, what) {
  if (typeof v !== 'string' || chars(v) < 1 || chars(v) > SIGNAL_WRITE_LIMITS.nameChars) {
    throw new SignalError('invalid', `SIGNAL: ${what} — от 1 до ${SIGNAL_WRITE_LIMITS.nameChars} знаков`)
  }
  return v
}
// { data: uuid } — ответ создающих вызовов папки, версии и элемента.
const dataId = (r, what) => {
  if (!isObject(r)) throw invalid(what)
  return uuidOf(r.data, what)
}

export function createSignalWriteApi({ client }) {
  if (!client) throw new Error('signalWriteApi: нужен клиент')
  const send = (method, path, body, signal, allowEmpty = false) => client.request({ method, path, body, allowEmpty }, { signal })
  return {
    configured: client.configured,
    async getToken({ signal } = {}) {
      return client.ensureToken({ signal })
    },
    async createFolder({ parentId, name }, { signal } = {}) {
      const body = { parentId: argUuid(parentId, 'родитель папки'), name: argName(name, 'название папки') }
      return dataId(await send('PUT', `${V1}/folders`, body, signal), 'id папки')
    },
    async createObject({ projectId, mimeType, size }, { signal } = {}) {
      const mime = String(mimeType || '')
      if (chars(mime) < 1 || chars(mime) > SIGNAL_WRITE_LIMITS.mimeChars) throw new SignalError('invalid', 'SIGNAL: тип файла — от 1 до 100 знаков')
      if (!Number.isSafeInteger(size) || size < SIGNAL_WRITE_LIMITS.minBytes || size > SIGNAL_WRITE_LIMITS.maxBytes) {
        throw new SignalError('invalid', 'SIGNAL: размер файла вне пределов')
      }
      const r = await send('PUT', `${V1}/objects`, { projectId: argUuid(projectId, 'проект'), mimeType: mime, size }, signal)
      if (!isObject(r)) throw invalid('объект')
      if (typeof r.signedUrl !== 'string' || !r.signedUrl || r.signedUrl.length > 8192) throw invalid('адрес передачи файла')
      if (!Number.isInteger(r.ttlSec) || r.ttlSec < 0) throw invalid('срок адреса передачи')
      return { objectId: uuidOf(r.objectId, 'id объекта'), signedUrl: r.signedUrl, ttlSec: r.ttlSec }
    },
    async commitObject(objectId, { signal } = {}) {
      const id = argUuid(objectId, 'объект')
      await send('POST', `${V1}/objects/${id}/uploading/commit`, undefined, signal, true)
      return true
    },
    async createVersion({ objectId, projectId, name }, { signal } = {}) {
      const body = { objectId: argUuid(objectId, 'объект'), projectId: argUuid(projectId, 'проект'), name: argName(name, 'название версии') }
      return dataId(await send('POST', `${V1}/versions`, body, signal), 'id версии')
    },
    async createFileItem({ folderId, name, versionId }, { signal } = {}) {
      const body = { name: argName(name, 'название файла'), folderId: argUuid(folderId, 'папка файла'), versionId: argUuid(versionId, 'версия') }
      return dataId(await send('PUT', `${V1}/items/file`, body, signal), 'id элемента')
    },
  }
}

// ── Передача байтов по signedUrl ─────────────────────────────────────────────────────────────────────────────────────

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost'])
export const SIGNAL_PUT_DEFAULTS = Object.freeze({ idleMs: 30_000, maxResponseBytes: 64 * 1024 })

// Подписанный адрес: только https (http и любой порт — только к этой же машине и только при allowLoopback, для тестов), хост —
// точным сравнением по списку SIGNAL_UPLOAD_HOSTS, без учётки в адресе и нестандартного порта. Текст ошибки адреса не содержит.
export function signedUploadUrl(raw, hosts, { allowLoopback = false } = {}) {
  let u
  try { u = new URL(String(raw || '')) } catch { throw new SignalError('invalid', 'SIGNAL: адрес передачи файла не разобран') }
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  const loopback = allowLoopback && LOOPBACK.has(host)
  if (u.protocol !== 'https:' && !(loopback && u.protocol === 'http:')) throw new SignalError('invalid', 'SIGNAL: адрес передачи файла — только https')
  const list = (hosts || []).map((h) => String(h).trim().toLowerCase()).filter(Boolean)
  if (!list.includes(host)) throw new SignalError('invalid', 'SIGNAL: адрес передачи файла не из списка SIGNAL_UPLOAD_HOSTS')
  if (u.username || u.password) throw new SignalError('invalid', 'SIGNAL: учётка в адресе передачи файла не допускается')
  if (u.port && !loopback) throw new SignalError('invalid', 'SIGNAL: нестандартный порт в адресе передачи файла')
  if (u.hash) throw new SignalError('invalid', 'SIGNAL: адрес передачи файла с фрагментом')
  return u.toString()
}

const toWeb = (body) => {
  if (body instanceof ReadableStream) return body
  if (body && typeof body.pipe === 'function') return Readable.toWeb(body)
  if (body instanceof Uint8Array) return new Blob([body]).stream()
  throw new SignalError('invalid', 'SIGNAL: тело передачи — поток или байты')
}

// PUT байтов файла по signedUrl: отдельный fetch, без Authorization (токен SIGNAL туда не уходит), Content-Length — точный размер,
// перенаправления запрещены, таймаут — по простою (нет нового куска и нет ответа дольше idleMs), отмена — signal. Число переданных
// байтов сверяется с size. Ответ хранилища читается не больше maxResponseBytes и не разбирается. signedUrl не попадает ни в ошибки,
// ни в журнал. → { status, bytes }
export async function putSignedObject({
  url, hosts, body, size, contentType = null, signal, fetch: fetchImpl = globalThis.fetch, allowLoopback = false,
  idleMs = SIGNAL_PUT_DEFAULTS.idleMs,
} = {}) {
  const target = signedUploadUrl(url, hosts, { allowLoopback })
  if (!Number.isSafeInteger(size) || size < 0) throw new SignalError('invalid', 'SIGNAL: размер передачи не число')
  if (signal?.aborted) throw aborted(signal)
  const idle = new AbortController()
  let timer = null
  const touch = () => {
    clearTimeout(timer)
    timer = setTimeout(() => idle.abort(new Error('idle')), Math.max(1, Number(idleMs) || SIGNAL_PUT_DEFAULTS.idleMs))
    timer.unref?.()
  }
  let sent = 0
  let sizeError = null
  const source = toWeb(body)
  const counted = source.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      touch()
      sent += chunk.byteLength
      if (sent > size) { sizeError = new SignalError('invalid', 'SIGNAL: файл длиннее заявленного размера'); controller.error(sizeError); return }
      controller.enqueue(chunk)
    },
    flush(controller) {
      touch()
      if (sent !== size) { sizeError = new SignalError('invalid', 'SIGNAL: файл короче заявленного размера'); controller.error(sizeError) }
    },
  }))
  const headers = { 'content-length': String(size) }
  if (contentType) headers['content-type'] = String(contentType)
  const combined = signal ? AbortSignal.any([signal, idle.signal]) : idle.signal
  touch()
  let res
  try {
    res = await fetchImpl(target, { method: 'PUT', headers, body: counted, duplex: 'half', redirect: 'error', signal: combined })
  } catch (err) {
    if (signal?.aborted) throw aborted(signal)
    if (sizeError) throw sizeError
    if (idle.signal.aborted) throw new SignalError('timeout', 'SIGNAL: передача файла остановилась (нет данных или ответа)')
    const text = `${err?.cause?.message || ''} ${err?.message || ''}`
    if (/redirect/i.test(text)) throw new SignalError('http', 'SIGNAL: перенаправление при передаче файла не разрешено')
    const code = err?.cause?.code || err?.code || ''
    throw new SignalError('http', `SIGNAL: хранилище недоступно${code ? `: ${String(code).slice(0, 40)}` : ''}`)
  } finally {
    clearTimeout(timer)
  }
  try {
    // Тело ответа не нужно: прочитать не больше предела (освободить соединение) и закрыть.
    if (res.body) {
      const reader = res.body.getReader()
      let total = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > SIGNAL_PUT_DEFAULTS.maxResponseBytes) { await reader.cancel().catch(() => {}); break }
      }
    }
  } catch { /* тело ответа не важно */ }
  if (res.status >= 300 && res.status < 400) throw new SignalError('http', 'SIGNAL: перенаправление при передаче файла не разрешено', { status: res.status })
  if (res.status < 200 || res.status >= 300) throw new SignalError('http', `SIGNAL: хранилище не приняло файл (HTTP ${res.status})`, { status: res.status })
  return { status: res.status, bytes: sent }
}

function aborted(signal) {
  const err = new SignalError('aborted', 'SIGNAL: передача файла отменена')
  err.reason = signal?.reason
  return err
}
