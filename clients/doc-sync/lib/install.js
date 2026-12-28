// Установка, смена ключа и удаление программы на ПК (план, п. 6.3 и 6.5). Всё — в профиле пользователя, права
// администратора не нужны: программа в %LOCALAPPDATA%\Programs\osp-doc-sync\, настройки и ключ в %LOCALAPPDATA%\osp-doc-sync\,
// задача Планировщика — текущего пользователя.
//
//   install     спрашивает корень архива и ключ (без отображения), проверяет ключ вызовом GET /me, копирует программу,
//               пишет config.json и key.dpapi, создаёт задачу и запускает её. Повторный запуск поверх — обновление:
//               задача останавливается, ждём выхода процесса (замок архива), программа заменяется, настройки, ключ и буфер
//               сохраняются, задача запускается снова.
//   set-key     новый ключ без отображения, проверка GET /me, сохранение, перезапуск задачи.
//   restart     останавливает программу и запускает задачу снова (после правки proxy в config.json).
//   uninstall   удаляет задачу и программу; настройки и ключ — по подтверждению. Архив и буфер остаются.
//
// Остановка программы (winkit.stopProgram): отключить задачу (чтобы повтор каждые 15 минут не поднял её посреди замены
// файлов), `schtasks /End`, затем команда stop в канал замка, затем — запасной путь по номеру процесса.
// Папка установки помечена файлом osp-doc-sync.install: непустую папку без метки установщик не берёт, а удаление трогает
// только известные ему имена внутри помеченной папки.
//
// Чужая обёртка: если задача «ОСП — выгрузка заявок» запускает не эту программу (или прочитать её действие не удалось),
// установщик не пересоздаёт и не меняет задачу: останавливает, обновляет программу и запускает ту же задачу снова.
//
// «ИИ-анализ» (analysis-setup.js): сайдкар работает тем же node.exe, поэтому занятый node.exe не перезаписывается, а
// отодвигается в сторону. sidecar.json, который запускает эту копию программы, обновление переписывает под новые папки, а
// uninstall убирает; чужой не трогают. uninstall чужую задачу Планировщика тоже не трогает.
//
// Параметры (для автоматической установки и тестов): install --root <папка архива> --dir <папка установки>
// --api-base <адрес> --proxy <адрес> --proxy-from-env --key-stdin; set-key --key-stdin; uninstall --dir <папка> --yes.
// Ключ — только с клавиатуры (скрытый ввод) или из stdin; в аргументах командной строки его нет ни у этой программы,
// ни у schtasks и powershell. В config.json, журнале и в XML задачи ключа нет.
import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { DEFAULT_ROOT, ConfigError, defaultConfig, loadConfig, resolvePaths, validateConfig } from './config.js'
import { createLogger } from './log.js'
import { normalizeKey } from './secret.js'
import { SIDECAR_NAME, sidecarConfig, sidecarFile } from './sidecar-config.js'
import { encodeTaskFile, ownsTaskXml, readTaskTemplate, renderTaskXml, taskArguments, taskScript, unsafePathProblem } from './task.js'
import { CorruptFileError, atomicWriteFile, readJsonFile } from './util.js'
import { VERSION } from './version.js'
import { cmdPath, isInteractive, oneLine, powerShellExe, readFirstLine } from './windows.js'
import {
  KeyRejectedError, UserError, defaultInstallDir, describeKey, probeRoot, rootProblem, samePath, stopProgram, verifyKey,
} from './winkit.js'
import { defaultAnalysisDir, sidecarState, workPaths } from './workdir.js'

const MAX_KEY_ATTEMPTS = 3
const INSTALL_MARKER = 'install.json'
// Метка папки установки: установщик ставит и удаляет только то, что создал сам.
export const LABEL_FILE = 'osp-doc-sync.install'
export const LAUNCHERS = ['Установить.cmd', 'Состояние.cmd', 'Сменить ключ.cmd', 'Проверка.cmd', 'ИИ-анализ.cmd', 'ИИ-анализ — проверка.cmd']
const OLD_NODE_PREFIX = 'node.exe.old-'
const APP_NAME = 'osp-doc-sync'
const YES_RE = /^(д|да|y|yes)$/i

const retryable = new Set(['EPERM', 'EBUSY', 'EACCES'])
async function withRetry(ctx, fn, { attempts = 5 } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn()
    } catch (err) {
      if (attempt >= attempts || !retryable.has(err?.code)) throw err
      await ctx.sleep(200 * attempt)
    }
  }
}

const exists = (ctx, file) => ctx.fsp.stat(file).then(() => true, () => false)
const resultText = (result) => oneLine(result.stderr || result.stdout) || `код ${result.code}`

function appendLog(ctx, paths, level, event, fields, secrets = []) {
  try {
    createLogger({ dir: paths.logDir, now: ctx.now, secrets: () => secrets })[level](event, fields)
  } catch { /* журнал не должен мешать установке */ }
}

// ── Ключ ──────────────────────────────────────────────────────────────────────────────────────────────────────────
// Новый ключ: из stdin (--key-stdin) либо с клавиатуры без отображения. Проверяется порталом; при отказе — до трёх попыток
// ввода с клавиатуры. Возвращает { key, info }.
async function enterAndVerifyKey(ctx, { options, apiBase, prompt = 'Ключ API (ввод не отображается): ' }) {
  if (options['key-stdin']) {
    const line = await readFirstLine(ctx.stdin)
    if (!line) throw new UserError('Ключ не получен: stdin пуст. Передайте ключ первой строкой.')
    const key = normalizeKey(line)
    return { key, info: await verifyKey(ctx, { apiBase, key }) }
  }
  if (!isInteractive(ctx.stdin) && !ctx.deps.readHidden) {
    throw new UserError('Нет окна консоли для ввода ключа. Для автоматической установки передайте ключ через stdin с параметром --key-stdin.')
  }
  for (let attempt = 1; ; attempt++) {
    const typed = await ctx.readHidden({ stdin: ctx.stdin, stdout: ctx.stdout, prompt })
    try {
      const key = normalizeKey(typed)
      return { key, info: await verifyKey(ctx, { apiBase, key }) }
    } catch (err) {
      // Неверный вид ключа (раскладка, лишние знаки) и отказ портала — повод спросить ещё раз; сеть и прочее — нет.
      if (!(err instanceof KeyRejectedError || err?.name === 'SecretError') || attempt >= MAX_KEY_ATTEMPTS) throw err
      ctx.say(`${err.message}\nПопытка ${attempt} из ${MAX_KEY_ATTEMPTS}. Проверьте ключ (раскладка клавиатуры, лишние знаки) и введите ещё раз.`)
    }
  }
}

// ── Задача Планировщика ───────────────────────────────────────────────────────────────────────────────────────────
function currentUser(env) {
  const name = env.USERNAME || os.userInfo().username
  if (!name) throw new UserError('Не удалось определить имя пользователя Windows.')
  const domain = env.USERDOMAIN || env.COMPUTERNAME
  return domain ? `${domain}\\${name}` : name
}

async function registerTask(ctx, { dest, paths, source }) {
  const dataDirOverride = ctx.env.OSP_DOC_SYNC_HOME ? paths.dataDir : null
  const script = taskScript({
    nodeExe: path.join(dest, 'node.exe'),
    appScript: path.join(dest, 'app', 'bin', 'doc-sync.js'),
    configFile: paths.configFile,
    dataDirOverride,
  })
  const xml = renderTaskXml(await readTaskTemplate(path.join(source.appDir, 'windows', 'task.xml'), ctx.fsp), {
    USER: currentUser(ctx.env),
    COMMAND: powerShellExe(ctx.env),
    ARGUMENTS: taskArguments(script),
  })
  const xmlFile = path.join(os.tmpdir(), `osp-doc-sync-task-${crypto.randomBytes(6).toString('hex')}.xml`)
  await ctx.fsp.writeFile(xmlFile, encodeTaskFile(xml))
  try {
    const result = await ctx.scheduler.create(xmlFile)
    if (result.code !== 0) throw new UserError(`Планировщик задач не принял задачу: ${resultText(result)}`)
  } finally {
    await ctx.fsp.rm(xmlFile, { force: true }).catch(() => {})
  }
}

// Чья задача: 'none' — её нет, 'ours' — запускает эту программу, 'foreign' — чужая обёртка или действие не прочитано.
async function taskKind(ctx) {
  if (!(await ctx.scheduler.query()).exists) return 'none'
  const described = await ctx.scheduler.xml().catch(() => null)
  return described?.code === 0 && ownsTaskXml(described.stdout) ? 'ours' : 'foreign'
}

// Возвращает задачу в работу: после отключения для остановки её нужно включить (/Create /F включает сам). Чужую задачу
// не отключали — её только запускают.
async function resumeTask(ctx, { foreign = false } = {}) {
  if (!foreign) await ctx.scheduler.enable().catch(() => {})
  return ctx.scheduler.run().catch((err) => ({ code: 1, stdout: '', stderr: err.message }))
}

// Останавливает программу. Задача сначала отключается — иначе её повтор каждые 15 минут может поднять программу посреди
// замены файлов, — затем /End и остановка по каналу замка (stopProgram). Не вышло — задача возвращается в работу. Чужая
// задача не отключается: только /End.
async function stopTask(ctx, roots, taskExists, { expectedExe, statusFile, foreign = false }) {
  if (taskExists) {
    if (!foreign) await ctx.scheduler.disable()
    await ctx.scheduler.end() // «не запущена» — обычный ненулевой код, не ошибка
  }
  try {
    await stopProgram(ctx, { roots, expectedExe, statusFile })
  } catch (err) {
    if (taskExists) await resumeTask(ctx, { foreign })
    throw err
  }
}

// ── Копирование программы ─────────────────────────────────────────────────────────────────────────────────────────
async function copyProgram(ctx, { source, dest }) {
  if (samePath(source.rootDir, dest)) return false // запуск уже из папки установки: копировать нечего
  const { fsp } = ctx
  await fsp.mkdir(dest, { recursive: true })
  const target = path.join(dest, 'app')
  const staging = path.join(dest, 'app.new')
  const backup = path.join(dest, 'app.old')
  await fsp.rm(staging, { recursive: true, force: true })
  await fsp.rm(backup, { recursive: true, force: true })
  await fsp.cp(source.appDir, staging, { recursive: true })
  const had = await exists(ctx, target)
  if (had) await withRetry(ctx, () => fsp.rename(target, backup))
  try {
    await withRetry(ctx, () => fsp.rename(staging, target))
  } catch (err) {
    if (had) await fsp.rename(backup, target).catch(() => {})
    throw err
  }
  await fsp.rm(backup, { recursive: true, force: true }).catch(() => {})
  await copyNode(ctx, { source, dest })
  for (const name of LAUNCHERS) {
    if (await exists(ctx, path.join(source.rootDir, name))) await withRetry(ctx, () => fsp.copyFile(path.join(source.rootDir, name), path.join(dest, name)))
  }
  return true
}

// node.exe может выполняться сайдкаром Antigravity: тот же файл не заменяется вовсе, а новый ставится на место
// переименованного прежнего (выполняющийся exe Windows переименовать даёт, перезаписать — нет). Отодвинутые копии
// убираются, когда освободятся.
async function copyNode(ctx, { source, dest }) {
  const { fsp } = ctx
  const from = path.join(source.rootDir, 'node.exe')
  const to = path.join(dest, 'node.exe')
  await dropOldNode(ctx, dest)
  const installed = await fsp.readFile(to).catch(() => null)
  if (installed && installed.equals(await fsp.readFile(from))) return
  const nodeNew = path.join(dest, 'node.exe.new')
  await fsp.copyFile(from, nodeNew)
  if (installed) await withRetry(ctx, () => fsp.rename(to, path.join(dest, `${OLD_NODE_PREFIX}${ctx.now().getTime()}`)))
  await withRetry(ctx, () => fsp.rename(nodeNew, to))
  await dropOldNode(ctx, dest)
}

async function dropOldNode(ctx, dest) {
  const names = await ctx.fsp.readdir(dest).catch(() => [])
  for (const name of names.filter((n) => n.startsWith(OLD_NODE_PREFIX))) await ctx.fsp.rm(path.join(dest, name), { force: true }).catch(() => {})
}

// Метка пишется после копирования: она подтверждает, что папку создал установщик.
async function writeLabel(ctx, dest) {
  await atomicWriteFile(path.join(dest, LABEL_FILE), `${JSON.stringify({ name: APP_NAME, version: VERSION }, null, 2)}\n`, { fsp: ctx.fsp })
}

// Папка установки: нет, пуста или с меткой — можно; чужая непустая — отказ (установщик заменяет app и node.exe внутри неё).
async function assertOwnable(ctx, dest) {
  let names
  try {
    names = await ctx.fsp.readdir(dest)
  } catch (err) {
    if (err?.code === 'ENOENT') return
    throw err
  }
  if (names.length && !names.includes(LABEL_FILE)) {
    throw new UserError(`Папка установки «${dest}» не пуста и создана не установщиком (нет файла ${LABEL_FILE}). Укажите пустую или новую папку: --dir <папка>.`)
  }
}

async function assertSource(ctx) {
  const { source } = ctx
  if (!(await exists(ctx, path.join(source.rootDir, 'node.exe'))) || !(await exists(ctx, path.join(source.appDir, 'bin', 'doc-sync.js')))) {
    throw new UserError('Установка запускается из распакованного архива: рядом с папкой app должен лежать node.exe. Распакуйте архив osp-doc-sync-<версия>.zip целиком и запустите Установить.cmd.')
  }
}

// ── install ───────────────────────────────────────────────────────────────────────────────────────────────────────
// Прокси для задачи. Задача Планировщика не видит переменных окружения этого окна: прокси работает у неё, только если он
// записан в config.json. Источники: --proxy, затем HTTPS_PROXY из окружения (с подтверждением; без консоли — флаг
// --proxy-from-env). Прокси с именем и паролем настройки не принимают — об этом говорится прямо.
async function chooseProxy(ctx, { options, existing }) {
  if (options.proxy && options['proxy-from-env']) throw new UserError('Укажите одно из двух: --proxy <адрес> или --proxy-from-env.')
  if (options.proxy) return options.proxy
  const fromEnv = ctx.env.HTTPS_PROXY || ctx.env.https_proxy || null
  if (options['proxy-from-env'] && !fromEnv) throw new UserError('Параметр --proxy-from-env: в окружении нет переменной HTTPS_PROXY.')
  if (!fromEnv || (existing?.proxy && !options['proxy-from-env'])) return null
  let url
  try { url = new URL(fromEnv) } catch { url = null }
  if (!url) {
    if (options['proxy-from-env']) throw new UserError('HTTPS_PROXY в окружении — не адрес вида http://хост:порт.')
    return null
  }
  const shown = `${url.protocol}//${url.host}`
  if (url.username || url.password) {
    ctx.warn(`HTTPS_PROXY (${shown}) задан с именем и паролем: прокси с учётными данными не поддерживается, в настройки он не сохраняется.`)
    if (options['proxy-from-env']) throw new UserError('Прокси с именем и паролем в настройках хранить нельзя.')
    return null
  }
  if (options['proxy-from-env']) return fromEnv
  if (isInteractive(ctx.stdin)) {
    const answer = await ctx.readLine({ stdin: ctx.stdin, stdout: ctx.stdout, prompt: `В окружении задан прокси ${shown}. Сохранить его в настройки, чтобы задача Планировщика тоже работала через прокси? [Д/н]: ` })
    return answer === '' || YES_RE.test(answer) ? fromEnv : null
  }
  ctx.warn(`в окружении задан HTTPS_PROXY (${shown}), но в настройки он не сохранён: задача Планировщика его не увидит. Повторите установку с параметром --proxy-from-env или --proxy <адрес>.`)
  return null
}

export async function runInstall(options, ctx) {
  const paths = resolvePaths({ env: ctx.env })
  // Прежняя папка установки известна по метке в папке данных: обновление без --dir идёт туда же.
  const marker = await readJsonFile(path.join(paths.dataDir, INSTALL_MARKER), { fsp: ctx.fsp }).catch(() => null)
  const previousDir = typeof marker?.installDir === 'string' ? path.resolve(marker.installDir) : null
  const dest = path.resolve(options.dir ?? previousDir ?? defaultInstallDir(ctx.env))
  const pathProblem = unsafePathProblem(dest)
  if (pathProblem) throw new UserError(`Папка установки «${dest}»: ${pathProblem}.`)
  await assertSource(ctx)
  await assertOwnable(ctx, dest)

  let existing = null
  try {
    existing = await readJsonFile(paths.configFile, { fsp: ctx.fsp })
  } catch (err) {
    if (err instanceof CorruptFileError) throw new UserError(`Файл настроек повреждён: ${paths.configFile}. Исправьте его или удалите (ключ при этом сохранится) и повторите установку.`)
    throw err
  }
  if (existing) {
    const { problems } = validateConfig(existing)
    if (problems.length) throw new UserError(`Прежние настройки не приняты, установка поверх остановлена, чтобы их не потерять (${paths.configFile}):\n - ${problems.join('\n - ')}`)
  }
  const update = existing !== null
  ctx.say(update ? `Обновление программы ${VERSION}: настройки, ключ и буфер сохраняются.` : `Установка программы ${VERSION}.`)

  // Корень архива.
  const currentRoot = existing?.root ?? DEFAULT_ROOT
  let root = options.root
  if (!root) root = isInteractive(ctx.stdin) ? (await ctx.readLine({ stdin: ctx.stdin, stdout: ctx.stdout, prompt: `Корневая папка архива [${currentRoot}]: ` })) || currentRoot : currentRoot

  // Настройки: на обновлении меняются только заданные явно поля, остальное — как у владельца файла.
  const next = existing ? { ...existing, root } : { ...defaultConfig(), root }
  if (options['api-base']) next.apiBase = options['api-base']
  const proxy = await chooseProxy(ctx, { options, existing })
  if (proxy) next.proxy = proxy
  const checked = validateConfig(next)
  if (checked.problems.length) throw new UserError(`Настройки не приняты:\n - ${checked.problems.join('\n - ')}`)
  const config = existing
    ? { ...existing, root: checked.config.root, ...(options['api-base'] ? { apiBase: checked.config.apiBase } : {}), ...(proxy ? { proxy: checked.config.proxy } : {}) }
    : checked.config

  if (existing?.root && !samePath(existing.root, config.root)) {
    ctx.warn(`корневая папка архива меняется с «${existing.root}» на «${config.root}». Буфер и файлы остаются в прежней папке, в новой начнётся первая полная выгрузка.`)
  }

  // Ключ: прежний (на обновлении или после удаления без --yes), если он ещё принимается порталом; иначе — новый.
  const secret = ctx.secretFor(paths)
  let key = null
  let info = null
  let keyChanged = false
  if (!options['key-stdin']) {
    const stored = await secret.load().catch((err) => { ctx.warn(`сохранённый ключ не прочитан: ${err.message}`); return null })
    if (stored) {
      try {
        info = await verifyKey(ctx, { apiBase: checked.config.apiBase, key: stored })
        key = stored
      } catch (err) {
        if (!(err instanceof KeyRejectedError)) throw err
        ctx.warn(`сохранённый ключ не принят порталом (${err.message}). Введите новый.`)
      }
    }
  }
  if (!key) {
    const entered = await enterAndVerifyKey(ctx, { options, apiBase: checked.config.apiBase })
    key = entered.key
    info = entered.info
    keyChanged = true
  }
  ctx.say(`Ключ принят порталом: ${describeKey(info)}.`)

  // Корень архива — проверка записи (папка создаётся).
  try {
    await probeRoot(ctx, config.root, { create: true })
  } catch (err) {
    throw new UserError(rootProblem(err, config.root))
  }

  // Ключ — до остановки задачи: если шифрование DPAPI недоступно, ничего ещё не тронуто.
  if (keyChanged || !(await exists(ctx, paths.keyFile))) {
    await ctx.fsp.mkdir(paths.dataDir, { recursive: true })
    await secret.save(key)
  }

  // Остановка прежней задачи — только после всех проверок: при отказе всё продолжает работать.
  const kind = await taskKind(ctx)
  const foreign = kind === 'foreign'
  const stopOptions = { expectedExe: path.join(previousDir ?? dest, 'node.exe'), statusFile: paths.statusFile, foreign }
  let stopped = false
  try {
    ctx.say('Останавливаю прежнюю задачу, если она запущена…')
    await stopTask(ctx, [existing?.root, config.root], kind !== 'none', stopOptions)
    stopped = kind !== 'none'
    ctx.say(`Копирую программу в «${dest}»…`)
    const copied = await copyProgram(ctx, { source: ctx.source, dest })
    if (!copied) ctx.say('Запуск идёт из папки установки: копирование не нужно.')
    await writeLabel(ctx, dest)

    await ctx.fsp.mkdir(paths.dataDir, { recursive: true })
    await atomicWriteFile(paths.configFile, `${JSON.stringify(config, null, 2)}\n`, { fsp: ctx.fsp })
    await atomicWriteFile(path.join(paths.dataDir, INSTALL_MARKER), `${JSON.stringify({ installDir: dest, version: VERSION, installedAt: ctx.now().toISOString() }, null, 2)}\n`, { fsp: ctx.fsp })
    if (!foreign) await registerTask(ctx, { dest, paths, source: ctx.source })
  } catch (err) {
    // Прежняя задача была запущена, а обновление сорвалось — пробуем вернуть её в работу.
    if (stopped) await resumeTask(ctx, { foreign })
    throw err
  }
  const sidecarChanged = await refreshSidecarConfig(ctx, { dirs: [previousDir, dest], dest, dir: checked.config.analysis.dir ?? defaultAnalysisDir({ env: ctx.env }), root: config.root })
  // Папка установки сменилась (--dir): прежняя копия удаляется по тем же правилам, что и при uninstall.
  if (previousDir && !samePath(previousDir, dest)) {
    const old = await removeProgram(ctx, previousDir)
    if (old.foreign) ctx.warn(`прежняя папка программы «${previousDir}» оставлена: в ней нет метки установщика (${LABEL_FILE}).`)
    else if (old.left.length) ctx.warn(`в прежней папке «${previousDir}» остались занятые файлы: ${old.left.map((p) => path.basename(p)).join(', ')}. Удалите их вручную.`)
    else if (old.removed) ctx.say(`Прежняя копия программы удалена: ${previousDir}`)
  }
  appendLog(ctx, paths, 'info', update ? 'updated' : 'installed', { version: VERSION, installDir: dest, root: config.root, keyName: info.name }, [key])

  const started = await ctx.scheduler.run()
  ctx.say('')
  ctx.say(`Готово: ${update ? 'программа обновлена' : 'программа установлена'}.`)
  ctx.say(`  Программа:  ${dest}`)
  ctx.say(`  Настройки:  ${paths.configFile}`)
  ctx.say(`  Журнал:     ${paths.logDir}`)
  ctx.say(`  Архив:      ${config.root}`)
  ctx.say(`  Ключ:       ${describeKey(info)}`)
  if (foreign) {
    ctx.say(`  Задача:     «${ctx.scheduler.name}» запускает не эту программу (чужая обёртка): установщик её не пересоздавал и не менял — остановил на время обновления и запустил снова.`)
    ctx.say('              Если обёртка больше не нужна, удалите задачу в Планировщике и запустите Установить.cmd ещё раз.')
  }
  if (sidecarChanged) ctx.say(`  Сайдкар «ИИ-анализа»: описание переписано под новые папки. Выключите и снова включите сайдкар «${SIDECAR_NAME}» в Antigravity, затем запустите ИИ-анализ.cmd — он проверит права.`)
  else if (sidecarChanged === false && await exists(ctx, sidecarFile({ env: ctx.env }))) ctx.say('  Сайдкар «ИИ-анализа» возьмёт новую версию после перезапуска Antigravity.')
  if (started.code !== 0 && foreign) {
    ctx.say(`Задача «${ctx.scheduler.name}» сразу не запустилась (${resultText(started)}). Проверьте её в Планировщике задач.`)
    return 1
  }
  if (started.code !== 0) {
    ctx.say(`Задача «${ctx.scheduler.name}» создана, но сразу не запустилась (${resultText(started)}). Она стартует при следующем входе в систему; проверить состояние можно через Проверка.cmd.`)
    return 1
  }
  if (!foreign) ctx.say(`  Задача:     «${ctx.scheduler.name}» запущена${update ? '' : '; начинается первая полная выгрузка (может идти несколько часов)'}.`)
  ctx.say('Ход выгрузки — Состояние.cmd; проверка связи — Проверка.cmd. Названия папок объектов: команда objects и поле objectFolders в config.json.')
  return 0
}

// ── Общее для set-key, restart и uninstall ───────────────────────────────────────────────────────────────────────
// Папка установленной программы: параметр --dir, иначе запомненная меткой в папке данных, иначе стандартная.
export async function installedDir(ctx, paths, options) {
  const marker = await readJsonFile(path.join(paths.dataDir, INSTALL_MARKER), { fsp: ctx.fsp }).catch(() => null)
  return path.resolve(options.dir ?? marker?.installDir ?? defaultInstallDir(ctx.env))
}

export async function loadInstalledConfig(ctx) {
  try {
    return await loadConfig({ env: ctx.env })
  } catch (err) {
    if (err instanceof ConfigError) throw new UserError(`${err.message}\nСначала выполните установку (Установить.cmd).`)
    throw err
  }
}

// Перезапуск задачи с остановкой по всем ступеням. Возвращает true — задача запущена, false — задачи нет. Чужую задачу
// не отключает и не включает.
export async function restartTask(ctx, { root, paths, dir }) {
  const kind = await taskKind(ctx)
  if (kind === 'none') return false
  const foreign = kind === 'foreign'
  await stopTask(ctx, [root], true, { expectedExe: path.join(dir, 'node.exe'), statusFile: paths.statusFile, foreign })
  if (!foreign) await ctx.scheduler.enable()
  const started = await ctx.scheduler.run()
  if (started.code !== 0) throw new UserError(`Задача не запустилась: ${resultText(started)}. Она стартует при следующем входе в систему.`)
  return true
}

// ── set-key ───────────────────────────────────────────────────────────────────────────────────────────────────────
export async function runSetKey(options, ctx) {
  const { config, paths } = await loadInstalledConfig(ctx)
  const { key, info } = await enterAndVerifyKey(ctx, { options, apiBase: config.apiBase, prompt: 'Новый ключ API (ввод не отображается): ' })
  ctx.say(`Ключ принят порталом: ${describeKey(info)}.`)
  await ctx.secretFor(paths).save(key)
  appendLog(ctx, paths, 'info', 'key_changed', { keyName: info.name }, [key])
  ctx.say('Ключ сохранён (зашифрован для вашей учётной записи Windows).')

  let restarted
  try {
    restarted = await restartTask(ctx, { root: config.root, paths, dir: await installedDir(ctx, paths, options) })
  } catch (err) {
    if (!(err instanceof UserError)) throw err
    // Новый ключ уже на диске: ошибка перезапуска не означает, что ключ не сохранён.
    throw new UserError(`Новый ключ уже сохранён, но программу перезапустить не удалось: ${err.message}\nРаботающая программа возьмёт новый ключ после перезапуска: выйдите из системы и войдите снова либо повторите Сменить ключ.cmd. Прежний ключ на портале пока не отзывайте.`)
  }
  if (restarted) ctx.say('Задача перезапущена с новым ключом.')
  else ctx.warn(`задача «${ctx.scheduler.name}» не найдена — запустите Установить.cmd, чтобы создать её.`)
  ctx.say('Не забудьте отозвать прежний ключ на портале: «Администрирование → Доступ к API».')
  return 0
}

// ── restart ───────────────────────────────────────────────────────────────────────────────────────────────────────
// Остановка и новый запуск задачи без переустановки: нужен после правки proxy в config.json — задача читает его при запуске.
export async function runRestart(options, ctx) {
  const { config, paths } = await loadInstalledConfig(ctx)
  const restarted = await restartTask(ctx, { root: config.root, paths, dir: await installedDir(ctx, paths, options) })
  if (!restarted) throw new UserError(`Задачи «${ctx.scheduler.name}» нет: запустите Установить.cmd.`)
  ctx.say('Задача перезапущена: настройки (в том числе proxy) прочитаны заново.')
  return 0
}

// ── uninstall ─────────────────────────────────────────────────────────────────────────────────────────────────────
const DATA_ENTRIES = ['config.json', 'key.dpapi', 'status.json', INSTALL_MARKER, 'logs']

// app — наша, только если в app/package.json имя osp-doc-sync.
async function isOurApp(ctx, dir) {
  const info = await readJsonFile(path.join(dir, 'package.json'), { fsp: ctx.fsp }).catch(() => null)
  return info?.name === APP_NAME
}

// Удаляет программу из папки установки: только помеченную и только известные имена. { foreign } — метки нет, не тронуто;
// { left } — файлы, которые не удалось убрать (занятый node.exe).
async function removeProgram(ctx, dest) {
  const { fsp } = ctx
  if (!(await exists(ctx, dest))) return { removed: false, foreign: false, left: [] }
  if (!(await exists(ctx, path.join(dest, LABEL_FILE)))) return { removed: false, foreign: true, left: [] }
  const left = []
  const drop = async (name, { recursive = false } = {}) => {
    const target = path.join(dest, name)
    if (!(await exists(ctx, target))) return
    try {
      await withRetry(ctx, () => fsp.rm(target, { recursive, force: true }), { attempts: 3 })
    } catch {
      left.push(target) // чаще всего node.exe, которым выполняется сама команда
    }
  }
  for (const name of ['app', 'app.new', 'app.old']) {
    if (await exists(ctx, path.join(dest, name)) && await isOurApp(ctx, path.join(dest, name))) await drop(name, { recursive: true })
  }
  const old = (await fsp.readdir(dest).catch(() => [])).filter((n) => n.startsWith(OLD_NODE_PREFIX))
  for (const name of ['node.exe', 'node.exe.new', ...old, ...LAUNCHERS]) await drop(name)
  if (!left.length) {
    await drop(LABEL_FILE)
    await fsp.rmdir(dest).catch(() => {})
  }
  return { removed: true, foreign: false, left }
}

// Остаток (занятый node.exe) убирает отдельная команда cmd.exe — последним действием: она ждёт выхода этого процесса по
// номеру (до 30 проверок с паузой около секунды), затем удаляет файлы и пустую папку. Только известные пути.
// Метка и папка удаляются, только если остатка действительно не стало: node.exe может держать и сайдкар, а без метки
// повторная установка отказалась бы от непустой папки.
export function leftoversCommand({ pid, left, dest, label = path.join(dest, LABEL_FILE) }) {
  const files = left.map((p) => `"${p}"`).join(' ')
  const gone = left.map((p) => `if not exist "${p}" `).join('')
  return `for /l %n in (1,1,30) do (tasklist /FI "PID eq ${pid}" /NH 2>nul | find "${pid}" >nul && ping -n 2 127.0.0.1 >nul) & del /f /q ${files} & ${gone}(del /f /q "${label}" & rmdir "${dest}")`
}

function scheduleLeftovers(ctx, dest, left) {
  const line = leftoversCommand({ pid: ctx.deps.pid ?? process.pid, left, dest })
  const child = ctx.spawn(cmdPath(ctx.env), ['/d', '/c', line], { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true })
  child.unref?.()
}

// sidecar.json, запускающий node.exe из одной из этих папок, — наш; чужой или чужой копии не трогаем. -> { file, config } или null.
async function ownSidecar(ctx, dirs) {
  const file = sidecarFile({ env: ctx.env })
  const config = await readJsonFile(file, { fsp: ctx.fsp }).catch(() => null)
  const command = config?.command
  return typeof command === 'string' && dirs.some((dir) => dir && samePath(path.dirname(command), dir)) ? { file, config } : null
}

// Обновление: свой sidecar.json переписывается под новые папки программы и архива. -> true — содержимое изменилось,
// false — переписывать нечего, null — не удалось (об этом уже сказано).
async function refreshSidecarConfig(ctx, { dirs, dest, dir, root }) {
  const own = await ownSidecar(ctx, dirs)
  if (!own) return false
  try {
    const next = sidecarConfig({ installDir: dest, dir, root })
    if (JSON.stringify(next) === JSON.stringify(own.config)) return false
    await atomicWriteFile(own.file, `${JSON.stringify(next, null, 2)}\n`, { fsp: ctx.fsp })
    return true
  } catch (err) {
    ctx.warn(`описание сайдкара «ИИ-анализа» не обновлено (${err.message}): запустите ИИ-анализ.cmd.`)
    return null
  }
}

// Работающий сайдкар этой копии держит node.exe: до удаления просим его выключить.
async function askToStopSidecar(ctx, dest) {
  const args = (await ownSidecar(ctx, [dest]))?.config.args
  const dir = Array.isArray(args) ? args[args.indexOf('--dir') + 1] : null
  if (typeof dir !== 'string') return
  const alive = await readJsonFile(workPaths(dir).aliveFile, { fsp: ctx.fsp }).catch(() => null)
  if (!sidecarState(alive, ctx.now().getTime()).alive) return
  const request = `Сайдкар «${SIDECAR_NAME}» работает и держит файлы программы: выключите его в Antigravity или закройте приложение`
  if (isInteractive(ctx.stdin)) await ctx.readLine({ stdin: ctx.stdin, stdout: ctx.stdout, prompt: `${request} и нажмите Enter: ` })
  else ctx.warn(`${request}, иначе часть файлов программы останется.`)
}

async function removeSidecarConfig(ctx, dest) {
  const own = await ownSidecar(ctx, [dest])
  if (!own) return
  const { file } = own
  await ctx.fsp.rm(file, { force: true })
  await ctx.fsp.rmdir(path.dirname(file)).catch(() => {})
  ctx.say('Описание сайдкара «ИИ-анализ» удалено из настроек Antigravity (перезапустите приложение).')
}

export async function runUninstall(options, ctx) {
  const paths = resolvePaths({ env: ctx.env })
  const dest = await installedDir(ctx, paths, options)
  const pathProblem = unsafePathProblem(dest)
  if (pathProblem) throw new UserError(`Папка установки «${dest}»: ${pathProblem}.`)

  let root = null
  try {
    root = (await loadConfig({ env: ctx.env })).config.root
  } catch { /* настроек нет или они неверны — замок архива проверить нечем */ }

  // Вопрос — до любых удалений: отмена (Ctrl+C) ничего не оставит наполовину удалённым.
  let removeData = Boolean(options.yes)
  if (!removeData && isInteractive(ctx.stdin)) {
    const answer = await ctx.readLine({ stdin: ctx.stdin, stdout: ctx.stdout, prompt: `Удалить настройки, ключ и журнал («${paths.dataDir}»)? Архив и буфер останутся. [д/Н]: ` })
    removeData = YES_RE.test(answer)
  }

  await askToStopSidecar(ctx, dest)

  // Чужую задачу (не эту программу запускает или действие не прочитано) не трогаем: саму программу останавливаем по замку.
  const kind = await taskKind(ctx)
  const ours = kind === 'ours'
  await stopTask(ctx, [root], ours, { expectedExe: path.join(dest, 'node.exe'), statusFile: paths.statusFile })
  if (ours) {
    const removed = await ctx.scheduler.remove()
    if (removed.code !== 0) {
      await resumeTask(ctx)
      throw new UserError(`Не удалось удалить задачу «${ctx.scheduler.name}»: ${resultText(removed)}`)
    }
    ctx.say(`Задача «${ctx.scheduler.name}» удалена.`)
  } else if (kind === 'foreign') {
    ctx.say(`Задачу «${ctx.scheduler.name}» не трогали: она запускает не эту программу (чужая обёртка) или прочитать её действие не удалось. Если она больше не нужна, удалите её в Планировщике задач.`)
  } else {
    ctx.say(`Задачи «${ctx.scheduler.name}» нет.`)
  }

  if (removeData) {
    for (const name of DATA_ENTRIES) await ctx.fsp.rm(path.join(paths.dataDir, name), { recursive: true, force: true })
    await ctx.fsp.rmdir(paths.dataDir).catch(() => {})
    ctx.say('Настройки, ключ и журнал удалены.')
  } else {
    ctx.say(`Настройки, ключ и журнал оставлены: ${paths.dataDir}. Чтобы удалить и их, запустите uninstall с параметром --yes.`)
  }
  ctx.say(`Архив${root ? ` «${root}»` : ''} и буфер .sync не тронуты.`)

  await removeSidecarConfig(ctx, dest)

  // Программа — последней: занятый node.exe убирает помощник, который запускается самым последним.
  const program = await removeProgram(ctx, dest)
  if (program.foreign) ctx.warn(`в папке «${dest}» нет метки установщика (${LABEL_FILE}): программа не удаляется, чтобы не стереть чужое. Если это ваша установка, удалите файлы вручную.`)
  else if (!program.removed) ctx.say(`Папки программы «${dest}» нет.`)
  else if (!program.left.length) ctx.say(`Программа удалена: ${dest}`)
  else {
    scheduleLeftovers(ctx, dest, program.left)
    ctx.say(`Программа удалена, кроме занятого файла (${program.left.map((p) => path.basename(p)).join(', ')}): отдельная команда попробует удалить его, когда этот процесс завершится.`)
    ctx.say(`Если файл останется (им пользуется сайдкар Antigravity), выключите сайдкар или закройте Antigravity и удалите папку вручную: ${dest}`)
  }
  return 0
}
