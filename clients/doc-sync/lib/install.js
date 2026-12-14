// Установка, смена ключа и удаление программы на ПК (план, п. 6.3 и 6.5). Всё — в профиле пользователя, права
// администратора не нужны: программа в %LOCALAPPDATA%\Programs\osp-doc-sync\, настройки и ключ в %LOCALAPPDATA%\osp-doc-sync\,
// задача Планировщика — текущего пользователя.
//
//   install     спрашивает корень архива и ключ (без отображения), проверяет ключ вызовом GET /me, копирует программу,
//               пишет config.json и key.dpapi, создаёт задачу и запускает её. Повторный запуск поверх — обновление:
//               задача останавливается, ждём выхода процесса (замок архива), программа заменяется, настройки, ключ и буфер
//               сохраняются, задача запускается снова.
//   set-key     новый ключ без отображения, проверка GET /me, сохранение, перезапуск задачи.
//   uninstall   удаляет задачу и программу; настройки и ключ — по подтверждению. Архив и буфер остаются.
//
// Параметры (для автоматической установки и тестов): install --root <папка архива> --dir <папка установки>
// --api-base <адрес> --proxy <адрес> --key-stdin; set-key --key-stdin; uninstall --dir <папка> --yes.
// Ключ — только с клавиатуры (скрытый ввод) или из stdin; в аргументах командной строки его нет ни у этой программы,
// ни у schtasks и powershell. В config.json, журнале и в XML задачи ключа нет.
import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { DEFAULT_ROOT, ConfigError, defaultConfig, loadConfig, resolvePaths, validateConfig } from './config.js'
import { createLogger } from './log.js'
import { normalizeKey } from './secret.js'
import { encodeTaskFile, readTaskTemplate, renderTaskXml, taskArguments, taskScript, unsafePathProblem } from './task.js'
import { CorruptFileError, atomicWriteFile, readJsonFile } from './util.js'
import { VERSION } from './version.js'
import { cmdPath, isInteractive, oneLine, powerShellExe, readFirstLine } from './windows.js'
import {
  KeyRejectedError, UserError, defaultInstallDir, describeKey, probeRoot, rootProblem, samePath, verifyKey, waitForUnlock,
} from './winkit.js'

const MAX_KEY_ATTEMPTS = 3
const INSTALL_MARKER = 'install.json'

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

// Останавливает задачу (если она есть) и ждёт выхода процесса. roots — корни архива, где мог держаться замок. Не дождались —
// задача запускается снова (ничего не менялось) и ошибка объясняет, что делать.
async function stopTask(ctx, roots, taskExists) {
  if (taskExists) await ctx.scheduler.end() // «не запущена» — обычный ненулевой код, не ошибка
  for (const root of [...new Set(roots.filter(Boolean))]) {
    if (!(await waitForUnlock(ctx, root))) {
      if (taskExists) await ctx.scheduler.run().catch(() => {})
      throw new UserError(`Программа не остановилась за 60 с: архив «${root}» занят. Закройте окно doc-sync (если запускали вручную) или завершите node.exe в диспетчере задач и повторите.`)
    }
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
  const nodeNew = path.join(dest, 'node.exe.new')
  await fsp.copyFile(path.join(source.rootDir, 'node.exe'), nodeNew)
  await withRetry(ctx, () => fsp.rename(nodeNew, path.join(dest, 'node.exe')))
  for (const name of await fsp.readdir(source.rootDir)) {
    if (/\.cmd$/i.test(name)) await withRetry(ctx, () => fsp.copyFile(path.join(source.rootDir, name), path.join(dest, name)))
  }
  return true
}

async function assertSource(ctx) {
  const { source } = ctx
  if (!(await exists(ctx, path.join(source.rootDir, 'node.exe'))) || !(await exists(ctx, path.join(source.appDir, 'bin', 'doc-sync.js')))) {
    throw new UserError('Установка запускается из распакованного архива: рядом с папкой app должен лежать node.exe. Распакуйте архив osp-doc-sync-<версия>.zip целиком и запустите Установить.cmd.')
  }
}

// ── install ───────────────────────────────────────────────────────────────────────────────────────────────────────
export async function runInstall(options, ctx) {
  const paths = resolvePaths({ env: ctx.env })
  const dest = path.resolve(options.dir ?? defaultInstallDir(ctx.env))
  const pathProblem = unsafePathProblem(dest)
  if (pathProblem) throw new UserError(`Папка установки «${dest}»: ${pathProblem}.`)
  await assertSource(ctx)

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
  if (options.proxy) next.proxy = options.proxy
  const checked = validateConfig(next)
  if (checked.problems.length) throw new UserError(`Настройки не приняты:\n - ${checked.problems.join('\n - ')}`)
  const config = existing
    ? { ...existing, root: checked.config.root, ...(options['api-base'] ? { apiBase: checked.config.apiBase } : {}), ...(options.proxy ? { proxy: checked.config.proxy } : {}) }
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
  const task = await ctx.scheduler.query()
  let stopped = false
  try {
    ctx.say('Останавливаю прежнюю задачу, если она запущена…')
    await stopTask(ctx, [existing?.root, config.root], task.exists)
    stopped = task.exists
    ctx.say(`Копирую программу в «${dest}»…`)
    const copied = await copyProgram(ctx, { source: ctx.source, dest })
    if (!copied) ctx.say('Запуск идёт из папки установки: копирование не нужно.')

    await ctx.fsp.mkdir(paths.dataDir, { recursive: true })
    await atomicWriteFile(paths.configFile, `${JSON.stringify(config, null, 2)}\n`, { fsp: ctx.fsp })
    await atomicWriteFile(path.join(paths.dataDir, INSTALL_MARKER), `${JSON.stringify({ installDir: dest, version: VERSION, installedAt: ctx.now().toISOString() }, null, 2)}\n`, { fsp: ctx.fsp })
    await registerTask(ctx, { dest, paths, source: ctx.source })
  } catch (err) {
    // Прежняя задача была запущена, а обновление сорвалось — пробуем вернуть её в работу.
    if (stopped) await ctx.scheduler.run().catch(() => {})
    throw err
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
  if (started.code !== 0) {
    ctx.say(`Задача «${ctx.scheduler.name}» создана, но сразу не запустилась (${resultText(started)}). Она стартует при следующем входе в систему; проверить состояние можно через Проверка.cmd.`)
    return 1
  }
  ctx.say(`  Задача:     «${ctx.scheduler.name}» запущена${update ? '' : '; начинается первая полная выгрузка (может идти несколько часов)'}.`)
  ctx.say('Ход выгрузки — Состояние.cmd; проверка связи — Проверка.cmd. Названия папок объектов: команда objects и поле objectFolders в config.json.')
  return 0
}

// ── set-key ───────────────────────────────────────────────────────────────────────────────────────────────────────
export async function runSetKey(options, ctx) {
  let loaded
  try {
    loaded = await loadConfig({ env: ctx.env })
  } catch (err) {
    if (err instanceof ConfigError) throw new UserError(`${err.message}\nСначала выполните установку (Установить.cmd).`)
    throw err
  }
  const { config, paths } = loaded
  const { key, info } = await enterAndVerifyKey(ctx, { options, apiBase: config.apiBase, prompt: 'Новый ключ API (ввод не отображается): ' })
  ctx.say(`Ключ принят порталом: ${describeKey(info)}.`)
  await ctx.secretFor(paths).save(key)
  appendLog(ctx, paths, 'info', 'key_changed', { keyName: info.name }, [key])
  ctx.say('Ключ сохранён (зашифрован для вашей учётной записи Windows).')

  const task = await ctx.scheduler.query()
  if (!task.exists) {
    ctx.warn(`задача «${ctx.scheduler.name}» не найдена — запустите Установить.cmd, чтобы создать её.`)
  } else {
    await stopTask(ctx, [config.root], true)
    const started = await ctx.scheduler.run()
    if (started.code !== 0) throw new UserError(`Ключ сохранён, но задача не запустилась: ${resultText(started)}. Она стартует при следующем входе в систему.`)
    ctx.say('Задача перезапущена с новым ключом.')
  }
  ctx.say('Не забудьте отозвать прежний ключ на портале: «Администрирование → Доступ к API».')
  return 0
}

// ── uninstall ─────────────────────────────────────────────────────────────────────────────────────────────────────
// Что установщик кладёт в папку программы: удаляется только это, остальное в папке не трогается.
const PROGRAM_ENTRY_RE = /^(node\.exe(\.new)?|app(\.new|\.old)?|.+\.cmd)$/i
const DATA_ENTRIES = ['config.json', 'key.dpapi', 'status.json', INSTALL_MARKER, 'logs']
const YES_RE = /^(д|да|y|yes)$/i

async function removeProgram(ctx, dest) {
  const { fsp } = ctx
  let names
  try {
    names = await fsp.readdir(dest)
  } catch (err) {
    if (err?.code === 'ENOENT') return { removed: false, left: [] }
    throw err
  }
  const left = []
  for (const name of names) {
    if (!PROGRAM_ENTRY_RE.test(name)) continue // чужие файлы в папке не трогаем
    const target = path.join(dest, name)
    try {
      await withRetry(ctx, () => fsp.rm(target, { recursive: true, force: true }), { attempts: 3 })
    } catch {
      left.push(target) // чаще всего node.exe, которым выполняется сама команда
    }
  }
  if (!left.length) await fsp.rmdir(dest).catch(() => {})
  return { removed: true, left }
}

// Остаток (занятый node.exe) удаляет отдельная короткая команда cmd.exe уже после выхода этого процесса.
function scheduleLeftovers(ctx, dest, left) {
  const quoted = left.map((p) => `"${p}"`).join(' ')
  const line = `ping -n 4 127.0.0.1 >nul & del /f /q ${quoted} & rmdir "${dest}"`
  const child = ctx.spawn(cmdPath(ctx.env), ['/d', '/c', line], { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true })
  child.unref?.()
}

export async function runUninstall(options, ctx) {
  const paths = resolvePaths({ env: ctx.env })
  const marker = await readJsonFile(path.join(paths.dataDir, INSTALL_MARKER), { fsp: ctx.fsp }).catch(() => null)
  const dest = path.resolve(options.dir ?? marker?.installDir ?? defaultInstallDir(ctx.env))
  const pathProblem = unsafePathProblem(dest)
  if (pathProblem) throw new UserError(`Папка установки «${dest}»: ${pathProblem}.`)

  let root = null
  try {
    root = (await loadConfig({ env: ctx.env })).config.root
  } catch { /* настроек нет или они неверны — замок архива проверить нечем */ }

  const task = await ctx.scheduler.query()
  await stopTask(ctx, [root], task.exists)
  if (task.exists) {
    const removed = await ctx.scheduler.remove()
    if (removed.code !== 0) throw new UserError(`Не удалось удалить задачу «${ctx.scheduler.name}»: ${resultText(removed)}`)
    ctx.say(`Задача «${ctx.scheduler.name}» удалена.`)
  } else {
    ctx.say(`Задачи «${ctx.scheduler.name}» нет.`)
  }

  const program = await removeProgram(ctx, dest)
  if (!program.removed) ctx.say(`Папки программы «${dest}» нет.`)
  else if (!program.left.length) ctx.say(`Программа удалена: ${dest}`)
  else {
    scheduleLeftovers(ctx, dest, program.left)
    ctx.say(`Программа удалена, кроме файла, который сейчас выполняется: он будет удалён сразу после выхода (${program.left.map((p) => path.basename(p)).join(', ')}).`)
  }

  let removeData = Boolean(options.yes)
  if (!removeData && isInteractive(ctx.stdin)) {
    const answer = await ctx.readLine({ stdin: ctx.stdin, stdout: ctx.stdout, prompt: `Удалить настройки, ключ и журнал («${paths.dataDir}»)? Архив и буфер останутся. [д/Н]: ` })
    removeData = YES_RE.test(answer)
  }
  if (removeData) {
    for (const name of DATA_ENTRIES) await ctx.fsp.rm(path.join(paths.dataDir, name), { recursive: true, force: true })
    await ctx.fsp.rmdir(paths.dataDir).catch(() => {})
    ctx.say('Настройки, ключ и журнал удалены.')
  } else {
    ctx.say(`Настройки, ключ и журнал оставлены: ${paths.dataDir}. Чтобы удалить и их, запустите uninstall с параметром --yes.`)
  }
  ctx.say(`Архив${root ? ` «${root}»` : ''} и буфер .sync не тронуты.`)
  return 0
}
