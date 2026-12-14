// Общие помощники тестов программы на ПК: временная папка, настройки, паузы без ожидания, чтение всех файлов.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createApiClient } from '../../../clients/doc-sync/lib/api.js'
import { createBuffer } from '../../../clients/doc-sync/lib/buffer.js'
import { createLogger } from '../../../clients/doc-sync/lib/log.js'
import { makeApply } from '../../../clients/doc-sync/lib/apply.js'
import { makeReconcile } from '../../../clients/doc-sync/lib/reconcile.js'
import { runCycle } from '../../../clients/doc-sync/lib/cycle.js'
import { TEST_KEY, makeFile } from './fake-api.mjs'

export const tempDir = (prefix = 'doc-sync-test-') => fs.mkdtempSync(path.join(os.tmpdir(), prefix))
export const rmDir = (dir) => fs.rmSync(dir, { recursive: true, force: true })

// Пауза, которая ничего не ждёт, но запоминает запрошенное время. Прерывается сигналом, как настоящая.
export function fakeSleep() {
  const waits = []
  const sleep = async (ms, signal) => {
    if (signal?.aborted) {
      const err = new Error('abort')
      err.name = 'AbortError'
      throw err
    }
    waits.push(ms)
  }
  sleep.waits = waits
  return sleep
}

export const baseConfig = (overrides = {}) => ({
  apiBase: 'http://127.0.0.1:1/api/doc-review/v1', root: '/tmp/unused', objectFolders: {}, pollMinutes: 5, downloads: 4, proxy: null,
  registry: { allDs: false },
  ai: { command: null, args: [], statuses: ['new', 'in_progress'], triggers: ['files', 'messages'], timeoutMin: 30 },
  ...overrides,
})

// Каталоги одного теста: корень архива и папка данных.
export function makeDirs() {
  const base = tempDir()
  const root = path.join(base, 'archive')
  const dataDir = path.join(base, 'data')
  fs.mkdirSync(root, { recursive: true })
  fs.mkdirSync(dataDir, { recursive: true })
  return { base, root, dataDir, cleanup: () => rmDir(base) }
}

// Журнал в память: тестам нужны записи, а не файлы.
export function memoryLog() {
  const records = []
  const push = (level) => (event, fields) => { records.push({ level, event, ...(fields ?? {}) }) }
  return { records, debug: push('debug'), info: push('info'), warn: push('warn'), error: push('error') }
}

// Набор для тестов цикла: клиент API на настоящем fetch к фальшивому серверу, буфер в папке, пауза без ожидания.
export async function makeCycleEnv(api, { key = TEST_KEY, apiOptions = {}, root } = {}) {
  const dirs = makeDirs()
  const sleep = fakeSleep()
  const log = memoryLog()
  const client = createApiClient({ baseUrl: api.baseUrl, getKey: () => key, sleep, maxPerMinute: null, ...apiOptions })
  const buffer = createBuffer({ root: root ?? dirs.root, log })
  await buffer.init()
  await buffer.load()
  return { ...dirs, sleep, log, api: client, buffer }
}

// Все файлы в папке (рекурсивно) с содержимым — для поиска строки ключа.
export function readAllFiles(dir) {
  const out = []
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) out.push({ file: full, text: fs.readFileSync(full, 'utf8') })
    }
  }
  walk(dir)
  return out
}

export const fileLogger = (dir, extra = {}) => createLogger({ dir, ...extra })

// Набор для тестов раскладки: настоящий apply заявок против фальшивого API. clock.value — «сейчас» (меняйте между циклами);
// restart() — «перезапуск процесса»: новый клиент, буфер и движок на тех же папках (память о картах и ограничителях пропадает).
// engine — подмены движка: { fsp, platform, hash (хеширование файла), readStream (чтение источника копии), pause }; по умолчанию пауза
// записи .md ничего не ждёт.
export async function makeApplyEnv(api, { objectFolders = {}, downloads = 4, fsp, key = TEST_KEY, apiOptions = {}, apply: customApply, engine = {}, config: configExtra = {} } = {}) {
  const env = await makeCycleEnv(api, { key, apiOptions })
  const clock = { value: new Date('2026-12-14T10:00:00.000Z') }
  const config = baseConfig({ apiBase: api.baseUrl, root: env.root, objectFolders, downloads, ...configExtra })
  const out = { ...env, config, clock, requestIds: [] }
  const wire = () => {
    const deps = { api: out.api, buffer: out.buffer.facade(), log: out.log, config, paths: {} }
    const extra = { pause: async () => {}, ...(fsp ? { fsp } : {}), ...engine }
    out.apply = customApply ?? makeApply(deps, extra)
    out.reconcile = customApply ? undefined : makeReconcile(deps, extra)
  }
  wire()
  out.cycle = (extra = {}) => runCycle({ api: out.api, buffer: out.buffer, log: out.log, apply: out.apply, reconcile: out.reconcile, settings: config, now: () => new Date(clock.value), ...extra })
  out.restart = async () => {
    out.api = createApiClient({ baseUrl: api.baseUrl, getKey: () => key, sleep: out.sleep, maxPerMinute: null, ...apiOptions })
    out.buffer = createBuffer({ root: out.root, log: out.log })
    await out.buffer.init()
    await out.buffer.load()
    wire()
  }
  out.path = (...parts) => path.join(out.root, ...parts)
  return out
}

// Файл пакета с содержимым в «хранилище» фальшивого API: { file (для пакета), content }.
export function storedFile(api, spec) {
  const content = spec.content ?? `содержимое ${spec.n}`
  const file = makeFile({ ...spec, content: spec.declaredContent ?? content })
  api.setFile(file.id, { content, name: file.name, etag: spec.etag, chunkSize: spec.chunkSize, delayMs: spec.delayMs })
  return file
}

// Все файлы архива (без .sync) относительно корня, «/», отсортированы.
export function treeOf(root) {
  const out = []
  const walk = (dir, rel) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (rel === '' && entry.name === '.sync') continue
      const next = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(path.join(dir, entry.name), next)
      else out.push(next)
    }
  }
  walk(root, '')
  return out.sort()
}

// Все папки архива (без .sync) относительно корня.
export function dirsOf(root) {
  const out = []
  const walk = (dir, rel) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (rel === '' && entry.name === '.sync') continue
      if (!entry.isDirectory()) continue
      const next = rel ? `${rel}/${entry.name}` : entry.name
      out.push(next)
      walk(path.join(dir, entry.name), next)
    }
  }
  walk(root, '')
  return out.sort()
}
