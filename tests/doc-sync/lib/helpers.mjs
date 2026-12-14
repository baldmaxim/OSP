// Общие помощники тестов программы на ПК: временная папка, настройки, паузы без ожидания, чтение всех файлов.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createApiClient } from '../../../clients/doc-sync/lib/api.js'
import { createBuffer } from '../../../clients/doc-sync/lib/buffer.js'
import { createLogger } from '../../../clients/doc-sync/lib/log.js'
import { TEST_KEY } from './fake-api.mjs'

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
