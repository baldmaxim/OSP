// Подключение импорта «Контур.Фокус» к службе (src/app.js): объект app.focusImport, флаг и граница выпуска, запуск и остановка фонового
// воркера вместе со службой. База подменена: важно, ходит ли воркер в базу и когда. Журнал службы — только коды и причины.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { GUARD_CAPABILITY } from '../../server/osp-api/src/lib/dbProtectedColumns.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SERVER = path.join(ROOT, 'server', 'osp-api')
const skip = fs.existsSync(path.join(SERVER, 'node_modules', 'fastify')) ? false : 'нет зависимостей: npm ci --prefix server/osp-api'
const KEY = crypto.randomBytes(32).toString('base64')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function startApp(env, { pinned = null } = {}) {
  const { buildApp } = await import(path.join(SERVER, 'src', 'app.js'))
  const { loadConfig } = await import(path.join(SERVER, 'src', 'config.js'))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-focus-app-'))
  if (pinned !== null) fs.writeFileSync(path.join(dir, 'required-capabilities'), pinned)
  const config = loadConfig({
    OSP_DB_URL: 'postgres://api_login:x@127.0.0.1:1/db', OSP_PGRST_URL: 'http://127.0.0.1:9', OSP_PGRST_JWT_SECRET: 'gateway-secret-0123456789-abcdefghij',
    OSP_PGRST_DB_ROLE: 'api_login', OSP_DB_READONLY_FILE: path.join(dir, 'db-readonly'), AUTH_MODE: 'own', OSP_AUTH_KEYS: `t1:${KEY}`,
    OSP_PUBLIC_ORIGIN: 'https://tender.test', ...env,
  })
  const calls = []
  const logs = []
  // В calls — только обращения к таблице заданий импорта: остальные службы (ключи API и др.) ходят в базу по своим делам.
  const tx = { query: async (text) => { if (/counterparty_focus_import_jobs/.test(String(text))) calls.push(String(text).slice(0, 60)); return { rows: [{ work: false }], rowCount: 0 } }, mark: async () => {} }
  const app = buildApp({
    config,
    deps: {
      createDb: () => ({
        read: async (_who, fn) => fn(tx), write: async (_who, fn) => fn(tx), recovery: () => null, stats: () => ({ max: 1, total: 0, idle: 0, waiting: 0 }), close: async () => {},
      }),
      focusImport: { options: { worker: { firstDelayMs: 10, tickMs: 20 } } },
    },
    logger: { level: 'info', stream: { write: (line) => logs.push(JSON.parse(line)) } },
  })
  await app.ready()
  return { app, calls, logs, dir, close: async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }) } }
}

describe('osp-api: импорт «Контур.Фокус» в службе', { skip }, () => {
  // Уборка по сроку хранения: две команды (закрыть исчерпанные, удалить просроченные). Больше ничего воркер при выключенном импорте не делает.
  const onlyCleanup = (calls) => calls.length > 0 && calls.every((c) => /^(update|delete)/i.test(c)) && !calls.some((c) => /exists|insert|skip locked/i.test(c))

  it('по умолчанию выключен: объект есть, приём отказывает кодом disabled, воркер не берёт задания — только убирает по сроку хранения', async () => {
    const s = await startApp({}, { pinned: `${GUARD_CAPABILITY}\n` })
    try {
      assert.ok(s.app.focusImport)
      assert.equal(s.app.focusImport.gate.enabled, false)
      assert.deepEqual(s.app.focusImport.gate.resolve(), { ok: false, reason: 'flag_off' })
      const buf = Buffer.from('x')
      await assert.rejects(s.app.focusImport.enqueue({ owner: { type: 'apiKey', id: '11111111-1111-4111-8111-111111111111' }, fileName: 'a.xlsx', reportDate: '2026-12-10', bytes: buf, sha256: crypto.createHash('sha256').update(buf).digest('hex') }),
        (e) => e.code === 'disabled' && e.reason === 'flag_off')
      await sleep(150)
      assert.equal(onlyCleanup(s.calls), true, `выключенный импорт: только уборка (${JSON.stringify(s.calls)})`)
      assert.equal(s.logs.filter((l) => /воркер простаивает/.test(l.msg ?? '')).length, 0, 'выключенный импорт не шумит в журнале')
    } finally { await s.close() }
  })

  it('флаг включён и граница закреплена: воркер стартует вместе со службой и останавливается при закрытии', async () => {
    const s = await startApp({ OSP_FOCUS_IMPORT: '1' }, { pinned: `${GUARD_CAPABILITY}\n` })
    try {
      assert.deepEqual(s.app.focusImport.gate.resolve(), { ok: true })
      const until = Date.now() + 5000
      while (!s.calls.length && Date.now() < until) await sleep(10)
      assert.ok(s.calls.length > 0, 'воркер спросил базу, есть ли работа')
    } finally { await s.close() }
    const after = s.calls.length
    await sleep(100)
    assert.equal(s.calls.length, after, 'после закрытия службы воркер молчит')
  })

  it('флаг включён, граница не закреплена (нет файла, чужое имя, повреждён): воркер простаивает с одним предупреждением, из базы только уборка', async () => {
    for (const pinned of [null, 'other-capability\n', 'не имя!\n']) {
      const s = await startApp({ OSP_FOCUS_IMPORT: '1' }, { pinned })
      try {
        await sleep(150)
        assert.equal(onlyCleanup(s.calls), true, `${pinned}: ${JSON.stringify(s.calls)}`)
        const idle = s.logs.filter((l) => /воркер простаивает/.test(l.msg ?? ''))
        assert.equal(idle.length, 1, String(pinned))
        assert.ok(['gate_missing', 'gate_not_pinned', 'gate_corrupt'].includes(idle[0].reason))
      } finally { await s.close() }
    }
  })

  it('флаг включён, но путь к границе не задан (нет OSP_DB_READONLY_FILE и OSP_FOCUS_CAPABILITIES_FILE): предупреждение при запуске, импорт выключен', async () => {
    const s = await startApp({ OSP_FOCUS_IMPORT: '1', OSP_DB_READONLY_FILE: '', OSP_PGRST_URL: '', AUTH_MODE: 'supabase' })
    try {
      await sleep(100)
      assert.deepEqual(s.app.focusImport.gate.resolve(), { ok: false, reason: 'no_file_configured' })
      assert.ok(s.logs.some((l) => /путь к файлу границы выпуска/.test(l.msg ?? '')))
      assert.equal(onlyCleanup(s.calls), true)
    } finally { await s.close() }
  })

  it('явный путь к файлу границы (OSP_FOCUS_CAPABILITIES_FILE) действует, когда OSP_DB_READONLY_FILE не задан', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-focus-caps-'))
    const file = path.join(dir, 'caps')
    fs.writeFileSync(file, `${GUARD_CAPABILITY}\n`)
    const s = await startApp({ OSP_FOCUS_IMPORT: '1', OSP_DB_READONLY_FILE: '', OSP_PGRST_URL: '', AUTH_MODE: 'supabase', OSP_FOCUS_CAPABILITIES_FILE: file })
    try {
      assert.deepEqual(s.app.focusImport.gate.resolve(), { ok: true })
    } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }) }
  })
})
