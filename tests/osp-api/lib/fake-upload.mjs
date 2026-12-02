// Подставные хранилище файлов и журнал загрузок для тестов оркестратора загрузки в SIGNAL (server/osp-api/src/lib/signalUpload.js).
// Только синтетика. Журнал повторяет правила функций базы signal_upload_begin / signal_upload_finish (миграция 20270308_signal_upload):
// одна строка на ключ, захват договора, тот же ключ с другим отпечатком или автором — idempotency_mismatch, завершённая операция —
// сохранённый итог, released снимает захват. Ошибки — как у базы: { code: 'SG409', message: 'upload_in_progress' | … }.
import { Readable } from 'node:stream'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'

const sqlError = (code, message) => Object.assign(new Error(message), { code })

// Хранилище: put(key, bytes) → etag; head / get с IfMatch; change(key) — подмена содержимого (ETag меняется), remove(key).
export function fakeStorage() {
  const objects = new Map()
  const calls = []
  const etagOf = (buf) => `"${createHash('md5').update(buf).digest('hex')}"`
  return {
    calls,
    put(key, bytes) {
      const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes))
      objects.set(key, { buf, etag: etagOf(buf) })
      return etagOf(buf)
    },
    change(key, bytes = 'изменённое содержимое файла') { return this.put(key, bytes) },
    remove(key) { objects.delete(key) },
    async head(key) {
      calls.push(['head', key])
      const o = objects.get(key)
      return o ? { size: o.buf.length, etag: o.etag } : null
    },
    async get(key, { etag } = {}) {
      calls.push(['get', key])
      const o = objects.get(key)
      if (!o) throw Object.assign(new Error('missing'), { code: 'missing' })
      if (etag && etag !== o.etag) throw Object.assign(new Error('precondition'), { code: 'precondition' })
      // Поток кусками по 7 байт: передача идёт потоком, а не одним буфером.
      const pieces = []
      for (let i = 0; i < o.buf.length; i += 7) pieces.push(o.buf.subarray(i, i + 7))
      return Readable.from(pieces)
    },
  }
}

// Журнал загрузок в памяти. journalFor(userId, { contractId, signalLink }) — привязка к вошедшему, как функции базы (auth.uid()).
export function memJournal({ now = () => Date.now(), claimMs = 600_000 } = {}) {
  const rows = new Map()
  const calls = []
  const contracts = new Map() // id → { signalLink }
  return {
    rows,
    calls,
    contracts,
    setLink(contractId, link) { contracts.set(contractId, { signalLink: link }) },
    expire(key) { const r = rows.get(key); if (r) r.claimedUntil = 0 },
    journalFor(userId, { contractId, expectedSignalLink = null } = {}) {
      const live = (r) => r.status !== 'done' && r.claimedUntil > now()
      return {
        async peek(key) {
          calls.push(['peek', key])
          const r = rows.get(key)
          if (!r) return null
          return { mine: r.author === userId, fingerprint: r.fingerprint, status: r.status === 'done' ? 'done' : 'open', startedAt: r.startedAt,
            result: r.result, chain: r.chain, itemId: r.itemId, versionId: r.versionId, error: r.error, step: r.step }
        },
        async begin({ key, fingerprint }) {
          calls.push(['begin', key])
          const link = contracts.get(contractId)?.signalLink ?? null
          const r = rows.get(key)
          if (r && (r.author !== userId || r.fingerprint !== fingerprint)) throw sqlError('SG409', 'idempotency_mismatch')
          if (r?.status === 'done') return { status: 'done', result: r.result }
          for (const other of rows.values()) if (other.contractId === contractId && live(other)) throw sqlError('SG409', 'upload_in_progress')
          // stale — кроме возобновления попытки, чей файл уже создан (item_id в журнале): её довершает finish (uploaded_not_linked).
          if (!(r && r.itemId) && (link ?? null) !== (expectedSignalLink ?? null)) throw sqlError('SG409', 'stale')
          if (r) {
            r.claimedUntil = now() + claimMs
            const before = { status: 'resumed', startedAt: r.startedAt, itemId: r.itemId, versionId: r.versionId, error: r.error, step: r.step, chain: r.chain }
            r.error = null
            r.step = null
            return before
          }
          const row = { key, author: userId, contractId, fingerprint, status: 'open', startedAt: new Date(now()).toISOString(), claimedUntil: now() + claimMs,
            result: null, chain: null, itemId: null, versionId: null, prevLink: link, error: null, step: null }
          rows.set(key, row)
          return { status: 'started', startedAt: row.startedAt }
        },
        async finish(payload) {
          calls.push(['finish', payload.key])
          const r = rows.get(payload.key)
          if (!r || r.author !== userId) throw sqlError('SG404', 'not_found')
          const c = contracts.get(contractId) || { signalLink: null }
          // Без привязки (20270312): договор не трогается, статус uploaded.
          if (payload.link === false) {
            Object.assign(r, { status: 'done', claimedUntil: now(), itemId: payload.itemId, chain: payload.chain })
            r.result = { status: 'uploaded', itemId: payload.itemId, folderId: payload.folderId, url: payload.url, conflict: null }
            return r.result
          }
          const linked = (c.signalLink ?? null) === (r.prevLink ?? null)
          if (linked) contracts.set(contractId, { signalLink: payload.url })
          r.status = 'done'
          r.claimedUntil = now()
          r.itemId = payload.itemId
          r.chain = payload.chain
          r.result = { status: linked ? 'linked' : 'uploaded_not_linked', itemId: payload.itemId, folderId: payload.folderId, url: payload.url,
            conflict: payload.verdict?.state === 'conflict' ? payload.verdict.reason : null }
          return r.result
        },
        async release({ key, step, error, chain, itemId, versionId }) {
          calls.push(['release', key, step, error])
          const r = rows.get(key)
          if (!r || r.author !== userId || r.status === 'done') return false
          r.claimedUntil = now()
          r.step = step
          r.error = error
          if (chain) r.chain = chain
          if (itemId) r.itemId = itemId
          if (versionId) r.versionId = versionId
          return true
        },
      }
    },
  }
}
