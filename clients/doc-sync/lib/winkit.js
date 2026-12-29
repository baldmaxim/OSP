// Общее для команд Windows (install, set-key, check, uninstall, analysis-setup, analysis-check): разбор параметров, окружение с подменой для тестов,
// проверка ключа вызовом GET /me, ожидание завершения программы по замку, проверка записи в корень архива, повторный
// запуск с флагами сети. Правила команд — в install.js и check.js.
//
// Внедряемые зависимости (deps) нужны тестам: platform, spawn, scheduler, fetchImpl, sleep, now, stdin, fsp, secret,
// source, readHidden, readLine, relaunch, execArgv, scriptPath, lockPlatform. Настоящий запуск задаёт всё по умолчанию.
import { spawn as nodeSpawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ApiError, createApiClient } from './api.js'
import { proxyEnv, syncDirOf } from './config.js'
import { LockHeldError, acquireLock, pipeAddress, requestStop } from './lock.js'
import { createDpapiSecretStore } from './secret.js'
import { readJsonFile, sleep as defaultSleep } from './util.js'
import { TASK_NAME, createTaskScheduler, killProcessTree, processImagePath, readHidden, readLine } from './windows.js'

export class UserError extends Error {
  constructor(message, kind = 'user') {
    super(message)
    this.name = 'UserError'
    this.kind = kind
  }
}

// Ключ отвергнут порталом: при вводе с клавиатуры можно спросить ещё раз.
export class KeyRejectedError extends UserError {
  constructor(message) {
    super(message, 'key_rejected')
    this.name = 'KeyRejectedError'
  }
}

const KEY_IN_ARGS = 'Ключ API в командной строке не принимается: он вводится по запросу (без отображения на экране) или передаётся через stdin с параметром --key-stdin.'

const SPEC = {
  install: { values: ['root', 'dir', 'api-base', 'proxy'], flags: ['key-stdin', 'proxy-from-env'] },
  'set-key': { values: ['dir'], flags: ['key-stdin'] },
  restart: { values: ['dir'], flags: [] },
  check: { values: [], flags: [] },
  uninstall: { values: ['dir'], flags: ['yes'] },
  'analysis-setup': { values: ['dir'], flags: [] },
  'analysis-check': { values: [], flags: [] },
}

// Параметры вида --имя значение, --имя=значение и --флаг. Позиционных аргументов нет: всё, что похоже на ключ, отвергается.
export function parseOptions(command, args) {
  const spec = SPEC[command]
  const options = {}
  for (let i = 0; i < args.length; i++) {
    const arg = String(args[i])
    if (/^osp_/.test(arg) || /^--?(api-?)?key(=|$)/i.test(arg)) return { error: KEY_IN_ARGS }
    const match = /^--([a-z][a-z-]*)(?:=(.*))?$/s.exec(arg)
    if (!match) return { error: `Лишний аргумент «${arg.slice(0, 40)}». Справка: doc-sync help` }
    const [, name, inline] = match
    if (spec.flags.includes(name)) {
      if (inline !== undefined) return { error: `Параметр --${name} не принимает значения` }
      options[name] = true
    } else if (spec.values.includes(name)) {
      const value = inline ?? args[++i]
      if (value === undefined || String(value).startsWith('--') || !String(value).trim()) return { error: `Параметру --${name} нужно значение` }
      options[name] = String(value)
    } else {
      return { error: `Команда «${command}» не знает параметра --${name}` }
    }
  }
  return { options }
}

export const defaultInstallDir = (env = process.env) => path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'osp-doc-sync')

// Откуда ставить: распакованный архив — node.exe, app\ и *.cmd лежат рядом; app — папка этой программы.
export function defaultSource() {
  const appDir = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
  return { appDir, rootDir: path.dirname(appDir) }
}

export function makeContext({ env, stdout, stderr, deps = {} }) {
  const platform = deps.platform ?? process.platform
  const spawn = deps.spawn ?? nodeSpawn
  const ctx = {
    env, stdout, stderr, deps, platform, spawn,
    lockPlatform: deps.lockPlatform ?? platform,
    stdin: deps.stdin ?? process.stdin,
    sleep: deps.sleep ?? defaultSleep,
    now: deps.now ?? (() => new Date()),
    fsp: deps.fsp ?? fs.promises,
    execArgv: deps.execArgv ?? process.execArgv,
    scriptPath: deps.scriptPath ?? process.argv[1],
    source: deps.source ?? defaultSource(),
    readHidden: deps.readHidden ?? readHidden,
    readLine: deps.readLine ?? readLine,
    scheduler: deps.scheduler ?? createTaskScheduler({ spawn, env }),
    say: (text = '') => stdout.write(`${text}\n`),
    warn: (text) => stdout.write(`Внимание: ${text}\n`),
  }
  ctx.secretFor = (paths) => deps.secret ?? createDpapiSecretStore({ file: paths.keyFile, spawn, platform, env })
  return ctx
}

export const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()

// ── Проверка ключа ────────────────────────────────────────────────────────────────────────────────────────────────
const TLS_CODE_RE = /CERT|SELF_SIGNED|UNABLE_TO_(VERIFY|GET)|ERR_TLS|SSL/i

export const hasSystemCa = (ctx) => ctx.execArgv.includes('--use-system-ca') || ctx.env.NODE_USE_SYSTEM_CA === '1'

export function tlsAdvice(ctx) {
  return hasSystemCa(ctx)
    ? 'Проверка сертификатов уже идёт по хранилищу Windows (--use-system-ca): вероятно, корневой сертификат организации не установлен в «Доверенные корневые центры сертификации». Обратитесь к администратору.'
    : 'Программа должна запускаться с --use-system-ca (так её запускает задача Планировщика и установщик): тогда корпоративный сертификат берётся из хранилища Windows.'
}

// Перевод ошибки API в понятное сообщение. Ключ в тексты не попадает (api.js его вычищает).
export function explainApiError(err, ctx) {
  if (!(err instanceof ApiError)) return err
  if (err.kind === 'auth') return new KeyRejectedError(`Ключ не принят порталом: ${err.serverMessage || err.message}`)
  if (err.kind === 'not_found') return new UserError('Портал ответил «не найдено» на проверку ключа: выгрузка заявок на портале не включена либо в настройках неверный apiBase.')
  if (err.kind === 'network' && TLS_CODE_RE.test(err.message)) return new UserError(`Ошибка сертификата при соединении с порталом (${err.message.replace(/^Сетевая ошибка:\s*/, '')}). ${tlsAdvice(ctx)}`, 'tls')
  if (err.kind === 'network' || err.kind === 'timeout') {
    return new UserError(`Нет соединения с порталом: ${err.message}. Если выход в интернет только через прокси, задайте proxy в настройках (config.json) или запустите установку с параметром --proxy http://адрес:порт.`, 'network')
  }
  if (err.kind === 'redirect') return new UserError(err.message)
  return new UserError(`Портал ответил ошибкой: ${err.message}`)
}

export async function verifyKey(ctx, { apiBase, key }) {
  const api = createApiClient({ baseUrl: apiBase, getKey: () => key, fetchImpl: ctx.deps.fetchImpl, sleep: ctx.sleep, maxPerMinute: null, maxAttempts: 2, timeoutMs: 20_000 })
  let me
  try {
    me = await api.getMe()
  } catch (err) {
    throw explainApiError(err, ctx)
  }
  const name = me?.key?.name
  if (typeof name !== 'string' || !name) throw new UserError('Портал ответил на проверку ключа неожиданным образом (нет названия ключа). Проверьте адрес apiBase.')
  if (!Array.isArray(me.resources) || !me.resources.includes('doc_review')) {
    throw new UserError(`У ключа «${name}» нет раздела «Заявки на проверку ДП/ДС: выгрузка» (doc_review). Выпустите ключ с этим разделом: «Администрирование → Доступ к API».`)
  }
  return { name, prefix: me.key.prefix ?? null, expiresOn: me.key.expiresOn ?? null }
}

export const describeKey = (info) => `«${info.name}»${info.prefix ? ` (${info.prefix}…)` : ''}${info.expiresOn ? `, действует до ${info.expiresOn}` : ', без срока действия'}`

// ── Замок и корень архива ─────────────────────────────────────────────────────────────────────────────────────────
// Адрес замка архива: именованный канал на Windows; в тестах — адрес из deps.lockAddress(root); null — замок файловый
// (вне Windows), канала для команды остановки нет.
export function lockAddressFor(ctx, root) {
  const fromDeps = ctx.deps.lockAddress?.(root)
  if (fromDeps) return fromDeps
  return ctx.lockPlatform === 'win32' ? pipeAddress(syncDirOf(root)) : null
}

// true — замок свободен (или проверить нечем), false — занят живой программой.
export async function lockIsFree(ctx, root) {
  try {
    const lock = await acquireLock({ dir: syncDirOf(root), platform: ctx.lockPlatform, address: lockAddressFor(ctx, root) ?? undefined })
    await lock.release()
    return true
  } catch (err) {
    return !(err instanceof LockHeldError)
  }
}

// Ждёт освобождения замка архива до timeoutMs.
export async function waitForUnlock(ctx, root, { timeoutMs = 60_000, stepMs = 500 } = {}) {
  for (let waited = 0; ; waited += stepMs) {
    if (await lockIsFree(ctx, root)) return true
    if (waited >= timeoutMs) return false
    await ctx.sleep(stepMs)
  }
}

const normalizeExe = (p) => path.win32.normalize(String(p)).toLowerCase()

// Номер процесса выгрузки из status.json (его пишет run при запуске и сбрасывает при выходе).
async function statusPid(ctx, statusFile) {
  if (!statusFile) return null
  const status = await readJsonFile(statusFile, { fsp: ctx.fsp }).catch(() => null)
  return Number.isInteger(status?.pid) && status.pid > 0 ? status.pid : null
}

// Запасной путь остановки: процесс убивается, только если его файл — наш node.exe (номер мог достаться чужому процессу)
// и это не сама команда установки.
async function killOurs(ctx, pid, expectedExe) {
  if (!pid || pid === (ctx.deps.pid ?? process.pid)) return false
  let image
  try {
    image = await processImagePath(ctx.spawn, ctx.env, pid)
  } catch { image = null }
  if (!image || !expectedExe || normalizeExe(image) !== normalizeExe(expectedExe)) {
    ctx.say(`Процесс ${pid} не похож на программу выгрузки (${image ?? 'путь неизвестен'}): не трогаю.`)
    return false
  }
  ctx.say(`Завершаю процесс программы (${pid}) принудительно…`)
  const result = await killProcessTree(ctx.spawn, ctx.env, pid)
  return result.code === 0
}

// Останавливает работающую программу так, чтобы замок архива освободился. Ступени:
//   1. после `schtasks /End` ждём недолго — Планировщик мог завершить дерево процессов;
//   2. иначе шлём в канал замка команду stop: `run` завершается как по сигналу, текущий шаг доводится;
//   3. запасной путь — номер процесса (из ответа канала или status.json), проверка пути файла, `taskkill /PID <n> /T /F`.
// Не вышло — UserError; решает вызывающий (вернуть задачу в работу, подсказать пользователю).
export async function stopProgram(ctx, { roots, expectedExe = null, statusFile = null, endWaitMs = 3000, stopWaitMs = 30_000, killWaitMs = 15_000 }) {
  for (const root of [...new Set(roots.filter(Boolean))]) {
    if (await waitForUnlock(ctx, root, { timeoutMs: endWaitMs })) continue
    ctx.say('Программа ещё работает: посылаю ей команду остановки…')
    let pid = null
    const address = lockAddressFor(ctx, root)
    if (address) {
      const reply = await (ctx.deps.requestStop ?? requestStop)({ address })
      if (reply.responded) pid = reply.pid
      if (await waitForUnlock(ctx, root, { timeoutMs: stopWaitMs })) continue
    }
    pid ??= await statusPid(ctx, statusFile)
    if (await killOurs(ctx, pid, expectedExe) && await waitForUnlock(ctx, root, { timeoutMs: killWaitMs })) continue
    throw new UserError(`Программа не остановилась: архив «${root}» занят процессом выгрузки. Закройте окно doc-sync (если запускали вручную) или завершите node.exe в диспетчере задач и повторите.`)
  }
}

// Запись в корень: свой временный файл создаётся и удаляется. create — создать папку (установка); без него нет папки — ошибка.
export async function probeRoot(ctx, root, { create = false } = {}) {
  if (create) await ctx.fsp.mkdir(root, { recursive: true })
  const file = path.join(root, `.osp-doc-sync-check-${crypto.randomBytes(4).toString('hex')}.tmp`)
  await ctx.fsp.writeFile(file, 'проверка записи\n')
  await ctx.fsp.rm(file, { force: true })
}

export function rootProblem(err, root) {
  if (err?.code === 'ENOENT') return `Папки «${root}» нет (или нет диска). Укажите существующий диск и папку.`
  if (err?.code === 'EACCES' || err?.code === 'EPERM') return `Нет права записи в «${root}»: ${err.code}.`
  return `Запись в «${root}» не удалась: ${err?.code || err?.message}.`
}

// ── Перезапуск с флагами сети ─────────────────────────────────────────────────────────────────────────────────────
// Команды, которые ходят на портал (install, set-key, check), должны работать так же, как задача Планировщика:
// с --use-system-ca (корпоративный TLS) и --use-env-proxy (прокси). Флаги можно передать только при запуске node.exe,
// а .cmd-файлы запускают его без них, поэтому программа сама запускает себя ещё раз с нужными флагами и переменными.
// Защита от зацикливания — переменная OSP_DOC_SYNC_RELAUNCHED.
export const NETWORK_FLAGS = ['--use-system-ca', '--use-env-proxy']

export function relaunchPlan(ctx, { command, args, proxy }) {
  if (ctx.deps.relaunch === null || ctx.env.OSP_DOC_SYNC_RELAUNCHED === '1') return null
  const missing = NETWORK_FLAGS.filter((flag) => !ctx.execArgv.includes(flag))
  if (!missing.length) return null
  return {
    execPath: ctx.deps.execPath ?? process.execPath,
    args: [...missing, ...ctx.execArgv, ctx.scriptPath, command, ...args],
    env: { ...ctx.env, OSP_DOC_SYNC_RELAUNCHED: '1', ...(proxy ? proxyEnv({ proxy }) : {}) },
  }
}

export function defaultRelaunch({ execPath, args, env }) {
  return new Promise((resolve) => {
    const child = nodeSpawn(execPath, args, { stdio: 'inherit', env })
    // Ctrl+C приходит и родителю: он ждёт дочерний процесс и сам не завершается.
    const ignore = () => {}
    process.on('SIGINT', ignore)
    child.on('error', () => { process.off('SIGINT', ignore); resolve(1) })
    child.on('close', (code) => { process.off('SIGINT', ignore); resolve(code ?? 1) })
  })
}

export { TASK_NAME }
