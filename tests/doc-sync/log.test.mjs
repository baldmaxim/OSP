// Журнал и status.json (log.js): файл в сутки, хранение 30 дней, ключ и секреты не записываются, статус сохраняется.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { LOG_KEEP_DAYS, MAX_STATUS_ERRORS, createLogger, createScrubber, createStatus } from '../../clients/doc-sync/lib/log.js'
import { makeDirs } from './lib/helpers.mjs'

const SECRET = 'osp_LogTestKey_0123456789'
const clockAt = (iso) => { let current = new Date(iso); const now = () => new Date(current); now.set = (value) => { current = new Date(value) }; return now }

describe('Журнал', () => {
  it('JSON-строки, по файлу в сутки (по местному дню), поля ts, level, event', () => {
    const dirs = makeDirs()
    try {
      const now = clockAt('2026-12-14T10:00:00')
      const log = createLogger({ dir: dirs.dataDir, now })
      log.info('cycle_start', { firstSync: true })
      log.error('package_failed', { id: 'x', http: 503, code: 'OSP_UNAVAILABLE' })
      now.set('2026-12-15T09:00:00')
      log.warn('api_retry', { attempt: 1 })
      assert.deepEqual(fs.readdirSync(dirs.dataDir).sort(), ['doc-sync-2026-12-14.log', 'doc-sync-2026-12-15.log'])
      const lines = fs.readFileSync(path.join(dirs.dataDir, 'doc-sync-2026-12-14.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
      assert.equal(lines.length, 2)
      assert.deepEqual(Object.keys(lines[0]).slice(0, 3), ['ts', 'level', 'event'])
      assert.equal(lines[1].http, 503)
      assert.equal(lines[1].code, 'OSP_UNAVAILABLE')
    } finally {
      dirs.cleanup()
    }
  })

  it('отладочные записи по умолчанию не пишутся', () => {
    const dirs = makeDirs()
    try {
      const log = createLogger({ dir: dirs.dataDir, now: clockAt('2026-12-14T10:00:00') })
      log.debug('шум', {})
      assert.deepEqual(fs.readdirSync(dirs.dataDir), [])
    } finally {
      dirs.cleanup()
    }
  })

  it('хранение 30 дней: файл 31 суток давности удаляется, ровно 30 суток остаётся, посторонние файлы не трогаются', () => {
    const dirs = makeDirs()
    try {
      const now = clockAt('2026-12-14T10:00:00')
      for (const name of ['doc-sync-2026-11-10.log', 'doc-sync-2026-11-13.log', 'doc-sync-2026-11-14.log', 'doc-sync-2026-11-15.log', 'doc-sync-2026-12-13.log', 'заметка.log', 'doc-sync-2026-11-01.txt']) {
        fs.writeFileSync(path.join(dirs.dataDir, name), '{}\n')
      }
      createLogger({ dir: dirs.dataDir, now }).info('start', {})
      assert.equal(LOG_KEEP_DAYS, 30)
      assert.deepEqual(fs.readdirSync(dirs.dataDir).sort(), ['doc-sync-2026-11-01.txt', 'doc-sync-2026-11-14.log', 'doc-sync-2026-11-15.log', 'doc-sync-2026-12-13.log', 'doc-sync-2026-12-14.log', 'заметка.log'])
    } finally {
      dirs.cleanup()
    }
  })

  it('ключ не записывается: ни в тексте, ни в полях с именами ключей, ни во вложенных объектах', () => {
    const dirs = makeDirs()
    try {
      const log = createLogger({ dir: dirs.dataDir, now: clockAt('2026-12-14T10:00:00'), secrets: () => [SECRET] })
      log.error('x', { message: `ответ с ${SECRET}`, apiKey: SECRET, headers: { 'X-API-Key': SECRET, accept: 'json' }, nested: [{ text: `a ${SECRET} b` }], authorization: 'Bearer q' })
      const text = fs.readFileSync(path.join(dirs.dataDir, 'doc-sync-2026-12-14.log'), 'utf8')
      assert.ok(!text.includes(SECRET), text)
      const record = JSON.parse(text)
      assert.equal(record.message, 'ответ с ***')
      assert.equal(record.apiKey, undefined)
      assert.equal(record.authorization, undefined)
      assert.deepEqual(record.headers, { accept: 'json' })
    } finally {
      dirs.cleanup()
    }
  })

  it('сбой записи журнала не роняет программу и не повторяется шумом', () => {
    const errors = []
    const fsImpl = { ...fs, appendFileSync: () => { throw Object.assign(new Error('диск полон'), { code: 'ENOSPC' }) } }
    const log = createLogger({ dir: '/nonexistent-log-dir-for-test', now: clockAt('2026-12-14T10:00:00'), fsImpl: { ...fsImpl, mkdirSync: () => {} }, onWriteError: (err) => errors.push(err.code) })
    log.info('a', {})
    log.info('b', {})
    assert.deepEqual(errors, ['ENOSPC'])
  })

  it('createScrubber чистит и JSON-экранированную запись секрета', () => {
    const { scrubText } = createScrubber(() => ['a"b\\c'])
    assert.equal(scrubText('x a"b\\c y'), 'x *** y')
    assert.equal(scrubText('x a\\"b\\\\c y'), 'x *** y')
  })
})

describe('status.json', () => {
  it('пишется атомарно, хранит последний цикл, счётчики и ошибки с HTTP и code; ключа в нём нет', async () => {
    const dirs = makeDirs()
    try {
      const file = path.join(dirs.dataDir, 'status.json')
      const status = await createStatus({ file, now: clockAt('2026-12-14T10:00:00Z'), secrets: () => [SECRET] })
      await status.update((s) => {
        s.state = 'stopped'
        s.stopped = { message: `опрос остановлен: ключ ${SECRET} отозван`, http: 401, code: 'OSP_API_KEY_REVOKED' }
        s.counters.cycles += 1
      })
      await status.addError({ message: 'Пакет не принят', http: 503, code: 'OSP_UNAVAILABLE', kind: 'server' })
      await status.settled()
      const text = fs.readFileSync(file, 'utf8')
      assert.ok(!text.includes(SECRET), text)
      const data = JSON.parse(text)
      assert.equal(data.state, 'stopped')
      assert.equal(data.stopped.http, 401)
      assert.equal(data.stopped.code, 'OSP_API_KEY_REVOKED')
      assert.match(data.stopped.message, /опрос остановлен: ключ \*\*\* отозван/)
      assert.deepEqual(data.errors.map((e) => [e.http, e.code]), [[503, 'OSP_UNAVAILABLE']])
      assert.equal(data.counters.cycles, 1)
      assert.equal(data.counters.errors, 1)
      assert.deepEqual(fs.readdirSync(dirs.dataDir), ['status.json'])
    } finally {
      dirs.cleanup()
    }
  })

  it('счётчики и последние ошибки переживают перезапуск; ошибок хранится не больше предела', async () => {
    const dirs = makeDirs()
    try {
      const file = path.join(dirs.dataDir, 'status.json')
      const first = await createStatus({ file })
      await first.update((s) => { s.counters.cycles = 7; s.lastSuccessAt = '2026-12-14T09:00:00.000Z' })
      for (let i = 0; i < MAX_STATUS_ERRORS + 5; i++) await first.addError({ message: `ошибка ${i}` })
      await first.settled()
      const second = await createStatus({ file })
      assert.equal(second.data.counters.cycles, 7)
      assert.equal(second.data.lastSuccessAt, '2026-12-14T09:00:00.000Z')
      assert.equal(second.data.errors.length, MAX_STATUS_ERRORS)
      assert.equal(second.data.errors.at(-1).message, `ошибка ${MAX_STATUS_ERRORS + 4}`)
    } finally {
      dirs.cleanup()
    }
  })

  it('повреждённый прежний status.json не мешает', async () => {
    const dirs = makeDirs()
    try {
      const file = path.join(dirs.dataDir, 'status.json')
      fs.writeFileSync(file, '{ обрыв')
      const status = await createStatus({ file })
      assert.equal(status.data.counters.cycles, 0)
      await status.update((s) => { s.state = 'idle' })
      await status.settled()
      assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).state, 'idle')
    } finally {
      dirs.cleanup()
    }
  })
})
