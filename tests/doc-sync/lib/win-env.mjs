// Общее для тестов установки на Windows: поддельные schtasks, powershell и cmd вместо настоящих (spawn), «распакованный
// архив» с поддельным node.exe, окружение с временной «%LOCALAPPDATA%» и запуск команд через main(). Платформа в тестах
// выдаётся за win32 (deps.platform), замок архива — файловый (deps.lockPlatform = 'linux'): именованный канал Linux не знает.
// Настоящий Windows этим не проверяется (план, п. 6.7).
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { PassThrough, Readable, Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { collectAppFiles, CLIENT_DIR } from '../../../clients/doc-sync/build/build.js'
import { main } from '../../../clients/doc-sync/lib/cli.js'
import { acquireLock, acquireServerLock } from '../../../clients/doc-sync/lib/lock.js'
import { IMAGE_PATH_SCRIPT } from '../../../clients/doc-sync/lib/windows.js'
import { tempDir, rmDir } from './helpers.mjs'

export const KEY = 'osp_InstallTestKey_0123456789ab'
export const NEW_KEY = 'osp_ReplacedTestKey_9876543210'
export const TASK = 'ОСП — выгрузка заявок'
export const collector = () => { const chunks = []; return { write: (text) => { chunks.push(String(text)); return true }, text: () => chunks.join('') } }

// Всё, что похоже на ключ: сам ключ и его base64 (так он идёт в stdin сценария DPAPI).
export const secretForms = (key) => [key, Buffer.from(key).toString('base64')]

// Распакованный «архив»: node.exe, app/ (состав — как у настоящей сборки), *.cmd из clients/doc-sync/windows.
export async function makeSource(base, { name = 'src', nodeBytes = Buffer.from('MZ поддельный node.exe, версия 1'), mark = 'v1' } = {}) {
  const rootDir = path.join(base, name)
  const appDir = path.join(rootDir, 'app')
  fs.mkdirSync(rootDir, { recursive: true })
  fs.writeFileSync(path.join(rootDir, 'node.exe'), nodeBytes)
  for (const item of await collectAppFiles(CLIENT_DIR)) {
    const target = path.join(appDir, ...item.name.split('/'))
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(item.file, target)
  }
  fs.writeFileSync(path.join(appDir, 'lib', 'mark.txt'), mark)
  for (const file of fs.readdirSync(path.join(CLIENT_DIR, 'windows'))) {
    if (file.endsWith('.cmd')) fs.copyFileSync(path.join(CLIENT_DIR, 'windows', file), path.join(rootDir, file))
  }
  return { rootDir, appDir }
}

// Поддельная система: schtasks.exe (состояние задачи), powershell.exe (DPAPI переворотом байтов), cmd.exe (помощник удаления).
// Действие задачи, которую ставит установщик, — для задачи, «уже бывшей» в системе. taskXml: null — описание не читается.
export const OUR_TASK_XML = `<Task><Actions Context="Author"><Exec><Command>C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe</Command><Arguments>-Command "& 'C:\\p\\node.exe' --use-system-ca 'C:\\p\\app\\bin\\doc-sync.js' run; exit $LASTEXITCODE"</Arguments></Exec></Actions></Task>`

export function fakeSystem({ taskExists = false, taskXml = OUR_TASK_XML, failCreate = false, failRun = false, onEnd = null, processes = {}, onKill = null, killFails = false } = {}) {
  // processes: номер процесса → путь к его файлу (ответ сценария «путь по номеру»); onKill(pid) — «процесс умер».
  const state = { exists: taskExists, taskXml, enabled: true, running: false, xmlRaw: null, xml: null, verbs: [], calls: [], powershell: [], killed: [], imageQueries: [], processes }

  const schtasks = (call) => {
    const verb = call.args[0]
    state.verbs.push(verb === '/Change' ? `Change${call.args[3]}` : call.args.includes('/XML') && verb === '/Query' ? 'QueryXml' : verb.slice(1))
    if (verb === '/Change') {
      if (!state.exists) return { code: 1, stderr: 'ERROR: The system cannot find the file specified.' }
      state.enabled = call.args[3] === '/ENABLE'
      return { code: 0 }
    }
    if (verb === '/Create') {
      if (failCreate) return { code: 1, stderr: 'ОШИБКА: Отказано в доступе.' }
      const file = call.args[call.args.indexOf('/XML') + 1]
      state.xmlRaw = fs.readFileSync(file)
      state.xml = state.xmlRaw.subarray(2).toString('utf16le')
      state.taskXml = state.xml
      state.exists = true
      state.enabled = true // Enabled=true в XML: создание заново включает задачу
      state.running = false
      return { code: 0 }
    }
    if (verb === '/Run') {
      if (state.exists && !state.enabled) return { code: 1, stderr: 'ERROR: The task is disabled.' }
      if (!state.exists || failRun) return { code: 1, stderr: 'ERROR: The system cannot find the file specified.' }
      state.running = true
      return { code: 0 }
    }
    if (verb === '/End') {
      if (!state.running) return { code: 1, stderr: 'ERROR: There are no running instances of the task.' }
      state.running = false
      onEnd?.()
      return { code: 0 }
    }
    if (verb === '/Delete') {
      if (!state.exists) return { code: 1, stderr: 'ERROR: The system cannot find the file specified.' }
      state.exists = false
      state.running = false
      return { code: 0 }
    }
    if (verb === '/Query' && call.args.includes('/XML')) return state.exists && state.taskXml !== null ? { code: 0, stdout: state.taskXml } : { code: 1, stderr: 'ERROR: Access is denied.' }
    if (verb === '/Query') return { code: state.exists ? 0 : 1, stdout: state.exists ? `${TASK}\n` : '', stderr: state.exists ? '' : 'ERROR: The system cannot find the file specified.' }
    return { code: 1, stderr: `неизвестная команда ${verb}` }
  }

  const spawn = (command, args, options) => {
    const call = { command, args: [...args], options, input: '' }
    state.calls.push(call)
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.kill = () => {}
    child.unref = () => {}
    const program = path.win32.basename(command).toLowerCase()
    const reply = (value) => setImmediate(() => {
      if (value.stdout) child.stdout.write(value.stdout)
      if (value.stderr) child.stderr.write(value.stderr)
      child.stdout.end()
      child.stderr.end()
      child.emit('close', value.code ?? 0)
    })
    if (program === 'powershell.exe') {
      state.powershell.push(call)
      const imageQuery = call.args.at(-1) === IMAGE_PATH_SCRIPT
      child.stdin = new Writable({
        write(chunk, _enc, cb) { call.input += chunk.toString('utf8'); cb() },
        final(cb) {
          cb()
          if (!imageQuery) return reply({ stdout: Buffer.from(call.input.trim(), 'base64').reverse().toString('base64') })
          const pid = Number(call.input.trim())
          state.imageQueries.push(pid)
          return reply(state.processes[pid] ? { stdout: state.processes[pid] } : { code: 1 })
        },
      })
    } else if (program === 'taskkill.exe') {
      const pid = Number(call.args[call.args.indexOf('/PID') + 1])
      state.killed.push(pid)
      if (killFails) reply({ code: 1, stderr: 'ERROR: Access is denied.' })
      else {
        delete state.processes[pid]
        onKill?.(pid)
        reply({ code: 0 })
      }
    } else if (program === 'schtasks.exe') reply(schtasks(call))
    else if (program === 'cmd.exe') reply({ code: 0 })
    else reply({ code: 1, stderr: `неизвестная программа ${command}` })
    return child
  }
  return { state, spawn }
}

// Живой «процесс выгрузки»: держит замок архива, пока его не отпустят (в тесте — после остановки задачи).
export async function holdArchiveLock(root) {
  fs.mkdirSync(path.join(root, '.sync'), { recursive: true })
  const lock = await acquireLock({ dir: path.join(root, '.sync'), platform: 'linux' })
  return { release: () => lock.release() }
}

// Процесс выгрузки с замком-каналом (сокет в папке теста): отвечает на stop, как настоящий run. stops — число полученных
// команд; onStop() вызывается при команде (по умолчанию замок отпускается — «процесс вышел»); respond: false — программа
// «старой версии» без команды stop (замок держит, на команду не отвечает).
export async function holdStopChannel(world, { respond = true, onStop = null } = {}) {
  world.lockSocket ??= path.join(world.base, 'lock.sock')
  const holder = { stops: 0, released: false }
  const lock = await acquireServerLock({
    address: world.lockSocket,
    pid: 4242,
    onStop: respond ? () => { holder.stops += 1; if (onStop) onStop(holder); else setImmediate(() => holder.release()) } : null,
  })
  holder.release = async () => { holder.released = true; await lock.release() }
  return holder
}

// Окружение теста: временные «%LOCALAPPDATA%» и архив, «распакованный архив», поддельная система.
export async function makeWorld({ system = {}, source = {} } = {}) {
  const base = tempDir('doc-sync-win-')
  const local = path.join(base, 'AppData', 'Local')
  fs.mkdirSync(local, { recursive: true })
  const env = {
    LOCALAPPDATA: local,
    XDG_DATA_HOME: local, // папка данных: <local>/osp-doc-sync (вне Windows её определяет XDG_DATA_HOME)
    USERNAME: 'Иванов',
    USERDOMAIN: 'PC-305',
    SystemRoot: 'C:\\Windows',
    TEMP: base,
    USERPROFILE: path.join(base, 'profile'), // настройки Antigravity: ~/.gemini — только во временной папке
  }
  const world = {
    base, env, local,
    dataDir: path.join(local, 'osp-doc-sync'),
    installDir: path.join(local, 'Programs', 'osp-doc-sync'),
    root: path.join(base, 'archive'),
    configFile: path.join(local, 'osp-doc-sync', 'config.json'),
    keyFile: path.join(local, 'osp-doc-sync', 'key.dpapi'),
    source: await makeSource(base, source),
    system: fakeSystem(system),
    cleanup: () => rmDir(base),
  }
  return world
}

export const instantSleep = () => {
  const calls = []
  const sleep = async (ms) => { calls.push(ms) }
  sleep.calls = calls
  return sleep
}

// Запуск команды через main(): ввод — не консоль (канал), поэтому ключ — только через --key-stdin или внедрённый readHidden.
export async function runCli(world, args, { stdinText, deps = {}, env = {} } = {}) {
  const out = collector()
  const err = collector()
  const sleep = deps.sleep ?? instantSleep()
  const code = await main(args, {
    env: { ...world.env, ...env },
    stdout: out,
    stderr: err,
    deps: {
      platform: 'win32',
      lockPlatform: 'linux',
      execArgv: ['--use-system-ca', '--use-env-proxy'],
      scriptPath: fileURLToPath(new URL('../../../clients/doc-sync/bin/doc-sync.js', import.meta.url)),
      source: world.source,
      spawn: world.system.spawn,
      ...(world.lockSocket ? { lockAddress: () => world.lockSocket } : {}),
      stdin: Readable.from(stdinText === undefined ? [] : [stdinText]),
      sleep,
      ...deps,
    },
  })
  return { code, out: out.text(), err: err.text(), sleep }
}

// Список всех файлов под папками (для поиска ключа).
export function allFiles(...dirs) {
  const out = []
  const walk = (dir) => {
    let items
    try { items = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const item of items) {
      const full = path.join(dir, item.name)
      if (item.isDirectory()) walk(full)
      else out.push(full)
    }
  }
  for (const dir of dirs) walk(dir)
  return out
}
