// Настройки программы и их проверка (ТЗ, п. 5.1; план, п. 3.2 и 6.2).
//
// Файл настроек — config.json в папке данных. Ключа API в нём быть не может: он лежит отдельно, под защитой DPAPI
// (secret.js). Проверка отвергает любое поле, похожее на ключ, и значение, похожее на ключ портала.
//
//   {
//     "apiBase": "https://tender.su10.ru/api/doc-review/v1",
//     "root": "D:\\!Все объекты\\8. Проверка документов",
//     "objectFolders": { "<ID объекта>": "1. Кинг" },
//     "pollMinutes": 5,
//     "downloads": 4,
//     "proxy": null,
//     "registry": { "allDs": false },
//     "markOfTheWeb": true,
//     "ai": { "command": null, "args": [], "statuses": ["new", "in_progress"], "triggers": ["files", "messages"], "timeoutMin": 30 },
//     "analysis": { "enabled": false, "dir": null, "timeoutMin": 60 }
//   }
//
// markOfTheWeb — ставить ли файлам с портала метку «получено из интернета» (Zone.Identifier, только в Windows; по умолчанию да).
// Блок `ai` проверяется здесь, а очередь и запуск команды ведёт ai.js. Триггеры: files (новые файлы) и messages (новые сообщения)
// включены по умолчанию; card (изменились поля карточки) и history (новые записи истории) — по желанию (ТЗ, п. 5.7:
// «изменения только карточки или истории ИИ не запускают (настраивается)»). ai.command — полный путь к исполняемому файлу;
// в ai.args допустимы только {requestId} и {requestNumber} (подробности — ai.js). Незнакомые поля не мешают и попадают в `warnings`.
//
// Блок `analysis` — «ИИ-анализ» заявки по запросу юриста (analysis.js, docs/DOC_CHECK_AI.md). Пока он включён, прежний
// автозапуск по новым файлам и сообщениям выключен: ai.triggers считается пустым, а заданная ai.command — ошибка настроек.
// analysis.dir — рабочая папка анализа (по умолчанию %LOCALAPPDATA%\osp-ai-analysis); агент пишет в неё, поэтому она не может
// пересекаться ни с архивом, ни с папкой данных, где лежит ключ.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ARG_PLACEHOLDERS } from './ai.js'
import { CorruptFileError, UUID_RE, isPlainObject, readJsonFile } from './util.js'
import { defaultAnalysisDir } from './workdir.js'

export const DEFAULT_API_BASE = 'https://tender.su10.ru/api/doc-review/v1'
export const DEFAULT_ROOT = 'D:\\!Все объекты\\8. Проверка документов'
export const MAX_DOWNLOADS = 4
// Этапы доски (ТЗ, раздел 2).
export const BOARD_STATUSES = ['cancelled', 'no_iv_visa', 'new', 'in_progress', 'edo', 'signal', 'accounting', 'done', 'awaiting_scan']
export const AI_TRIGGERS = ['files', 'messages', 'card', 'history']

export const defaultConfig = () => ({
  apiBase: DEFAULT_API_BASE,
  root: DEFAULT_ROOT,
  objectFolders: {},
  pollMinutes: 5,
  downloads: MAX_DOWNLOADS,
  proxy: null,
  registry: { allDs: false },
  markOfTheWeb: true,
  ai: { command: null, args: [], statuses: ['new', 'in_progress'], triggers: ['files', 'messages'], timeoutMin: 30 },
  analysis: { enabled: false, dir: null, timeoutMin: 60 },
})

export class ConfigError extends Error {
  constructor(problems, file = null) {
    super(`Настройки не приняты${file ? ` (${file})` : ''}:\n - ${problems.join('\n - ')}`)
    this.name = 'ConfigError'
    this.problems = problems
    this.file = file
  }
}

// Папка данных и файлы в ней. Порядок выбора: явный `dataDir` (тесты), переменная OSP_DOC_SYNC_HOME, затем
// %LOCALAPPDATA%\osp-doc-sync (план, п. 6.2). Вне Windows — ~/.local/share/osp-doc-sync (только для разработки).
export function resolvePaths({ dataDir, env = process.env, platform = process.platform, homedir = os.homedir() } = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix
  let dir = dataDir || env.OSP_DOC_SYNC_HOME
  if (!dir) {
    dir = platform === 'win32'
      ? p.join(env.LOCALAPPDATA || p.join(homedir, 'AppData', 'Local'), 'osp-doc-sync')
      : p.join(env.XDG_DATA_HOME || p.join(homedir, '.local', 'share'), 'osp-doc-sync')
  }
  return {
    dataDir: dir,
    configFile: p.join(dir, 'config.json'),
    keyFile: p.join(dir, 'key.dpapi'),
    logDir: p.join(dir, 'logs'),
    statusFile: p.join(dir, 'status.json'),
  }
}

// Служебная папка буфера в корне архива.
export const syncDirOf = (root) => path.join(root, '.sync')

// Прокси передаётся процессу Node окружением и флагом --use-env-proxy при запуске (в уже работающем процессе fetch
// его не подхватит): запускающая сторона (задача Планировщика, этап 8) берёт переменные отсюда.
export const proxyEnv = (config) => (config?.proxy
  ? { HTTPS_PROXY: config.proxy, HTTP_PROXY: config.proxy, NODE_USE_ENV_PROXY: '1' }
  : {})
export const proxyActive = ({ env = process.env, execArgv = process.execArgv } = {}) => execArgv.includes('--use-env-proxy') || env.NODE_USE_ENV_PROXY === '1'

// Поля, которые в настройках недопустимы: ключ живёт только в хранилище ключа.
const FORBIDDEN_FIELDS = new Set(['key', 'apikey', 'xapikey', 'secret', 'token', 'password', 'passwd', 'authorization', 'accesskey', 'privatekey', 'credential', 'credentials'])
const KEY_LIKE_VALUE = /osp_[A-Za-z0-9_-]{8,}/
const normalizeFieldName = (name) => String(name).toLowerCase().replace(/[-_\s]/g, '')

function scanForKeys(value, trail, problems) {
  if (typeof value === 'string') {
    if (KEY_LIKE_VALUE.test(value)) problems.push(`${trail || 'значение'}: похоже на ключ API — ключ хранится только в хранилище ключа (set-key)`)
  } else if (Array.isArray(value)) {
    value.forEach((item, i) => scanForKeys(item, `${trail}[${i}]`, problems))
  } else if (isPlainObject(value)) {
    for (const [name, inner] of Object.entries(value)) {
      const here = trail ? `${trail}.${name}` : name
      if (FORBIDDEN_FIELDS.has(normalizeFieldName(name))) problems.push(`${here}: ключа API и других секретов в настройках быть не может — ключ хранится только в хранилище ключа (set-key)`)
      scanForKeys(inner, here, problems)
    }
  }
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])
// Для папки объекта: без разделителей путей и знаков, запрещённых в Windows, без точек и пробелов в конце.
const BAD_FOLDER_NAME = /[<>:"/\\|?*]/
const hasControlChars = (text) => [...text].some((ch) => ch.charCodeAt(0) < 32)
const isInteger = (v) => typeof v === 'number' && Number.isInteger(v)

function checkApiBase(value, problems) {
  if (typeof value !== 'string' || !value.trim()) {
    problems.push('apiBase: нужен адрес API, например https://tender.su10.ru/api/doc-review/v1')
    return DEFAULT_API_BASE
  }
  let url
  try {
    url = new URL(value.trim())
  } catch {
    problems.push('apiBase: не адрес')
    return DEFAULT_API_BASE
  }
  const loopback = url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)
  // Ключ идёт в заголовке, только по HTTPS (ТЗ, п. 3). Исключение — петля на этом же ПК (разработка и тесты).
  if (url.protocol !== 'https:' && !loopback) problems.push('apiBase: ключ передаётся только по HTTPS (http допустим лишь для 127.0.0.1 и localhost)')
  if (url.username || url.password) problems.push('apiBase: в адресе не должно быть имени пользователя и пароля')
  if (url.search || url.hash) problems.push('apiBase: в адресе не должно быть параметров и якоря (ключ в адресе, в том числе ?key=, не принимается)')
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

function checkRoot(value, problems) {
  if (typeof value !== 'string' || !value.trim()) {
    problems.push('root: нужна корневая папка архива')
    return DEFAULT_ROOT
  }
  const root = value.trim()
  if (root.includes('\0')) problems.push('root: недопустимые знаки')
  if (!path.win32.isAbsolute(root) && !path.posix.isAbsolute(root)) problems.push('root: нужен полный путь, например D:\\!Все объекты\\8. Проверка документов')
  return root
}

function checkObjectFolders(value, problems) {
  const out = {}
  if (!isPlainObject(value)) {
    problems.push('objectFolders: нужна таблица «ID объекта → имя папки»')
    return out
  }
  for (const [rawId, rawName] of Object.entries(value)) {
    const id = rawId.toLowerCase()
    if (!UUID_RE.test(id)) {
      problems.push(`objectFolders: «${rawId}» — не ID объекта (UUID)`)
      continue
    }
    const name = typeof rawName === 'string' ? rawName.trim() : ''
    if (!name || name.length > 120 || BAD_FOLDER_NAME.test(name) || hasControlChars(name) || name === '.' || name === '..' || /[. ]$/.test(name)) {
      problems.push(`objectFolders.${id}: имя папки пустое, длиннее 120 знаков, с запрещёнными в Windows знаками или заканчивается точкой либо пробелом`)
      continue
    }
    out[id] = name
  }
  return out
}

function checkProxy(value, problems) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'string') {
    problems.push('proxy: нужен адрес прокси вида http://хост:порт или null')
    return null
  }
  let url
  try {
    url = new URL(value.trim())
  } catch {
    problems.push('proxy: не адрес')
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') problems.push('proxy: поддерживаются http:// и https://')
  if (url.username || url.password) problems.push('proxy: имя и пароль в адресе прокси не хранятся в настройках')
  return url.toString().replace(/\/$/, '')
}

function checkIntegerRange(value, name, min, max, problems, fallback) {
  if (!isInteger(value) || value < min || value > max) {
    problems.push(`${name}: целое число от ${min} до ${max}`)
    return fallback
  }
  return value
}

// В аргументах команды ИИ допустимы только {requestId} и {requestNumber}: пути и имена из данных портала (в них бывают & ' ; % $())
// при обёртке cmd.exe или powershell стали бы кодом. Папка заявки — рабочая папка команды и переменные OSP_REQUEST_DIR, OSP_RESULT_DIR.
const ARG_PLACEHOLDER_RE = /\{([\p{L}_][\p{L}\p{N}_]*)\}/gu

function checkAi(value, problems, platform) {
  const base = defaultConfig().ai
  if (!isPlainObject(value)) {
    problems.push('ai: нужен объект настроек')
    return base
  }
  const out = { ...base }
  if (value.command !== undefined && value.command !== null) {
    if (typeof value.command !== 'string' || !value.command.trim()) problems.push('ai.command: нужна непустая строка или null')
    else {
      const command = value.command.trim()
      // Windows ищет имя без пути сначала в текущей папке, а команда запускается в папке заявки: нужен полный путь.
      const absolute = platform === 'win32' ? path.win32.isAbsolute(command) && /^(?:[A-Za-z]:[\\/]|\\\\)/.test(command) : path.posix.isAbsolute(command)
      if (!absolute || command.includes('\0')) problems.push(`ai.command: нужен полный путь к исполняемому файлу${platform === 'win32' ? ', например C:\\Tools\\ai.exe' : ', например /opt/tools/ai'}`)
      else out.command = command
    }
  }
  if (value.args !== undefined) {
    if (!Array.isArray(value.args) || value.args.some((a) => typeof a !== 'string')) problems.push('ai.args: нужен список строк')
    else {
      let bad = false
      value.args.forEach((arg, i) => {
        for (const match of arg.matchAll(ARG_PLACEHOLDER_RE)) {
          if (!ARG_PLACEHOLDERS.includes(match[1])) {
            bad = true
            problems.push(`ai.args[${i}]: подстановка {${match[1]}} не допускается — в аргументах только ${ARG_PLACEHOLDERS.map((n) => `{${n}}`).join(' и ')}; папка заявки передаётся рабочей папкой и переменными OSP_REQUEST_DIR и OSP_RESULT_DIR`)
          }
        }
      })
      if (!bad) out.args = [...value.args]
    }
  }
  if (value.statuses !== undefined) {
    if (!Array.isArray(value.statuses) || value.statuses.some((s) => !BOARD_STATUSES.includes(s))) problems.push(`ai.statuses: список этапов из ${BOARD_STATUSES.join(', ')}`)
    else out.statuses = [...new Set(value.statuses)]
  }
  if (value.triggers !== undefined) {
    if (!Array.isArray(value.triggers) || value.triggers.some((t) => !AI_TRIGGERS.includes(t))) problems.push(`ai.triggers: список из ${AI_TRIGGERS.join(', ')}`)
    else out.triggers = [...new Set(value.triggers)]
  }
  if (value.timeoutMin !== undefined) out.timeoutMin = checkIntegerRange(value.timeoutMin, 'ai.timeoutMin', 1, 720, problems, base.timeoutMin)
  return out
}

// Одна папка внутри другой или та же самая. Пути Windows сравниваются без учёта регистра.
export function foldersOverlap(a, b) {
  const windows = [a, b].some((v) => /^(?:[A-Za-z]:|\\\\)/.test(v))
  const p = windows ? path.win32 : path.posix
  const norm = (v) => {
    const full = p.resolve(v).replace(/[\\/]+$/, '')
    return windows ? full.toLowerCase() : full
  }
  const x = norm(a)
  const y = norm(b)
  return x === y || x.startsWith(`${y}${p.sep}`) || y.startsWith(`${x}${p.sep}`)
}

function checkAnalysis(value, problems) {
  const base = defaultConfig().analysis
  if (!isPlainObject(value)) {
    problems.push('analysis: нужен объект настроек')
    return base
  }
  const out = { ...base }
  if (value.enabled !== undefined) {
    if (typeof value.enabled !== 'boolean') problems.push('analysis.enabled: true или false')
    else out.enabled = value.enabled
  }
  if (value.dir !== undefined && value.dir !== null) {
    const dir = typeof value.dir === 'string' ? value.dir.trim() : ''
    if (!dir || dir.includes('\0') || (!path.win32.isAbsolute(dir) && !path.posix.isAbsolute(dir))) problems.push('analysis.dir: нужен полный путь к папке или null')
    else out.dir = dir
  }
  if (value.timeoutMin !== undefined) out.timeoutMin = checkIntegerRange(value.timeoutMin, 'analysis.timeoutMin', 5, 720, problems, base.timeoutMin)
  return out
}

const dirOverlapText = (what) => `analysis.dir: рабочая папка анализа не должна пересекаться с ${what} — в неё пишет агент ИИ`

const KNOWN_FIELDS = new Set(['apiBase', 'root', 'objectFolders', 'pollMinutes', 'downloads', 'proxy', 'registry', 'markOfTheWeb', 'ai', 'analysis'])

// Проверка и приведение к рабочему виду. Недостающие поля берутся из значений по умолчанию. Возвращает все
// замечания разом, а не первое: пользователь правит файл руками.
export function validateConfig(raw, { platform = process.platform } = {}) {
  const problems = []
  const warnings = []
  if (!isPlainObject(raw)) return { config: null, problems: ['настройки должны быть JSON-объектом'], warnings }
  scanForKeys(raw, '', problems)
  for (const name of Object.keys(raw)) {
    if (!KNOWN_FIELDS.has(name) && !FORBIDDEN_FIELDS.has(normalizeFieldName(name))) warnings.push(`неизвестное поле «${name}» пропущено`)
  }
  const base = defaultConfig()
  const config = { ...base }
  if (raw.apiBase !== undefined) config.apiBase = checkApiBase(raw.apiBase, problems)
  if (raw.root !== undefined) config.root = checkRoot(raw.root, problems)
  if (raw.objectFolders !== undefined) config.objectFolders = checkObjectFolders(raw.objectFolders, problems)
  if (raw.pollMinutes !== undefined) config.pollMinutes = checkIntegerRange(raw.pollMinutes, 'pollMinutes', 1, 1440, problems, base.pollMinutes)
  if (raw.downloads !== undefined) {
    if (isInteger(raw.downloads) && raw.downloads > MAX_DOWNLOADS) problems.push(`downloads: не больше ${MAX_DOWNLOADS} одновременных скачиваний (предел портала на ключ)`)
    else config.downloads = checkIntegerRange(raw.downloads, 'downloads', 1, MAX_DOWNLOADS, problems, base.downloads)
  }
  if (raw.proxy !== undefined) config.proxy = checkProxy(raw.proxy, problems)
  if (raw.registry !== undefined) {
    if (!isPlainObject(raw.registry) || (raw.registry.allDs !== undefined && typeof raw.registry.allDs !== 'boolean')) problems.push('registry.allDs: true или false')
    else config.registry = { allDs: raw.registry.allDs === true }
  }
  if (raw.markOfTheWeb !== undefined) {
    if (typeof raw.markOfTheWeb !== 'boolean') problems.push('markOfTheWeb: true или false')
    else config.markOfTheWeb = raw.markOfTheWeb
  }
  if (raw.ai !== undefined) config.ai = checkAi(raw.ai, problems, platform)
  if (raw.analysis !== undefined) config.analysis = checkAnalysis(raw.analysis, problems)
  if (config.analysis.enabled) {
    if (config.ai.command) problems.push('ai.command: не задаётся вместе с analysis.enabled — анализ заявки запускает только человек на портале. Уберите команду (null) или выключите analysis')
    config.ai = { ...config.ai, triggers: [] }
    if (config.analysis.dir && foldersOverlap(config.analysis.dir, config.root)) problems.push(dirOverlapText('корнем архива'))
  }
  return { config: problems.length ? null : config, problems, warnings }
}

// Читает и проверяет config.json. Нет файла или файл неверен — ConfigError с понятным текстом.
export async function loadConfig({ dataDir, env, platform, homedir, fsp = fs.promises } = {}) {
  const paths = resolvePaths({ dataDir, env, platform, homedir })
  let raw
  try {
    raw = await readJsonFile(paths.configFile, { fsp })
  } catch (err) {
    if (err instanceof CorruptFileError) throw new ConfigError(['файл не является корректным JSON'], paths.configFile)
    throw err
  }
  if (raw === null) throw new ConfigError(['файла настроек нет — выполните установку (install)'], paths.configFile)
  const { config, problems, warnings } = validateConfig(raw, { platform })
  if (problems.length) throw new ConfigError(problems, paths.configFile)
  config.analysis = { ...config.analysis, dir: config.analysis.dir ?? defaultAnalysisDir({ env, platform, homedir }) }
  if (config.analysis.enabled) {
    const clash = [[config.root, 'корнем архива'], [paths.dataDir, 'папкой данных программы (в ней ключ)']].find(([other]) => foldersOverlap(config.analysis.dir, other))
    if (clash) throw new ConfigError([dirOverlapText(clash[1])], paths.configFile)
  }
  return { config, paths, warnings }
}
