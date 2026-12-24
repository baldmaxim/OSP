// Поддельное хранилище S3 для сквозного прогона (tests/doc-sync/e2e.test.mjs): то, что настоящий osp-api берёт у S3 при выдаче файла
// (server/osp-api/src/routes/docReview.js): HeadObject → { ETag, ContentLength }; GetObject с IfMatch (412 при несовпадении) и Range
// ('bytes=a-b') → { Body: Readable }. Устроено, как fakeS3() в tests/osp-api/doc-review-files.test.mjs, плюс внедрение обрыва посреди
// тела: cutBodies(key, { times, after }) — первые `times` вызовов GetObject этого ключа отдают только `after` байт и обрываются
// ошибкой потока (сервер рвёт соединение, клиент остаётся с недокачанным файлом). Каждый вызов пишется в calls.
import crypto from 'node:crypto'
import { Readable } from 'node:stream'

const md5 = (buf) => `"${crypto.createHash('md5').update(buf).digest('hex')}"`
const notFound = () => Object.assign(new Error('NotFound'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } })
const preconditionFailed = () => Object.assign(new Error('PreconditionFailed'), { name: 'PreconditionFailed', $metadata: { httpStatusCode: 412 } })
const PIECE = 4096

export function fakeS3() {
  const objects = new Map()
  const calls = []
  const cuts = new Map()

  async function* cutBody(slice, after, delayMs) {
    let sent = 0
    for (let i = 0; i < slice.length && sent < after; i += PIECE) {
      const piece = slice.subarray(i, Math.min(i + PIECE, slice.length, i + (after - sent)))
      sent += piece.length
      yield piece
    }
    // Пауза перед обрывом: отданные байты успевают дойти до клиента, обрыв приходит «посреди файла».
    await new Promise((resolve) => setTimeout(resolve, delayMs))
    throw new Error('поток хранилища оборвался (внедрено тестом)')
  }

  return {
    calls,
    put(key, bytes) {
      const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes))
      const etag = md5(buf)
      objects.set(key, { buf, etag, size: buf.length })
      return etag
    },
    remove(key) { objects.delete(key) },
    // Первые `times` вызовов GetObject по ключу отдают `after` байт и обрываются.
    cutBodies(key, { times, after, delayMs = 40 }) { cuts.set(key, { times, after, delayMs, done: 0 }) },
    cutsDone: (key) => cuts.get(key)?.done ?? 0,
    count: (name, key = null) => calls.filter((c) => c.name === name && (key === null || c.input.Key === key)).length,
    reset() { calls.length = 0 },
    async send(command) {
      const name = command.constructor.name
      const input = { ...command.input }
      calls.push({ name, input })
      // Запись — только загрузка «.md» (pair-e2e.test.mjs).
      if (name === 'PutObjectCommand') {
        const buf = Buffer.from(input.Body)
        const etag = md5(buf)
        objects.set(input.Key, { buf, etag, size: buf.length })
        return { ETag: etag }
      }
      const object = objects.get(input.Key)
      if (name === 'HeadObjectCommand') {
        if (!object) throw notFound()
        return { ETag: object.etag, ContentLength: object.size, $metadata: { httpStatusCode: 200 } }
      }
      if (name === 'GetObjectCommand') {
        if (!object) throw notFound()
        if (input.IfMatch && input.IfMatch !== object.etag) throw preconditionFailed()
        let from = 0
        let to = object.size - 1
        let ranged = false
        if (input.Range) {
          const m = /^bytes=(\d+)-(\d+)$/.exec(input.Range)
          if (!m) throw new Error(`хранилище не понимает Range ${input.Range}`)
          from = Number(m[1])
          to = Math.min(Number(m[2]), object.size - 1)
          ranged = true
        }
        const slice = object.buf.subarray(from, to + 1)
        const cut = cuts.get(input.Key)
        let body
        if (cut && cut.done < cut.times && slice.length > cut.after) {
          cut.done += 1
          body = Readable.from(cutBody(slice, cut.after, cut.delayMs), { objectMode: false })
        } else {
          const pieces = []
          for (let i = 0; i < slice.length; i += PIECE) pieces.push(slice.subarray(i, i + PIECE))
          body = Readable.from(pieces, { objectMode: false })
        }
        return {
          Body: body, ETag: object.etag, ContentLength: to - from + 1, $metadata: { httpStatusCode: ranged ? 206 : 200 },
          ...(ranged ? { ContentRange: `bytes ${from}-${to}/${object.size}` } : {}),
        }
      }
      throw new Error(`неожиданная команда ${name}`)
    },
  }
}
