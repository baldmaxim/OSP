// Установка на Windows: install, обновление, set-key, check, uninstall, задача Планировщика, скрытый ввод ключа.
// Настоящего Windows здесь нет: schtasks, powershell и cmd подменены (spawn), платформа выдана за win32, «%LOCALAPPDATA%» —
// временная папка, замок архива — файловый. Проверяется: файлы на местах, XML задачи, порядок вызовов, отсутствие ключа в
// аргументах, обновление без потери настроек, ключа и буфера. Что запускается на настоящем ПК — план, п. 6.7.
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { PassThrough, Readable, Writable } from 'node:stream'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { CLIENT_DIR } from '../../clients/doc-sync/build/build.js'
import { proxyEnv } from '../../clients/doc-sync/lib/config.js'
import { TASK_TEMPLATE_URL, encodeTaskFile, escapeXml, psQuote, renderTaskXml, taskArguments, taskScript, unsafePathProblem } from '../../clients/doc-sync/lib/task.js'
import { PromptCancelled, TASK_NAME, createTaskScheduler, decodeConsole, readFirstLine, readHidden, readLine, runProgram, schtasksPath } from '../../clients/doc-sync/lib/windows.js'
import { defaultRelaunch, parseOptions, relaunchPlan } from '../../clients/doc-sync/lib/winkit.js'
import { TEST_KEY, startFakeApi } from './lib/fake-api.mjs'
import { parseXml, select, textAt } from './lib/xml.mjs'
import { LABEL_FILE, leftoversCommand } from '../../clients/doc-sync/lib/install.js'
import { writeJson } from './lib/analysis-env.mjs'
import { KEY, NEW_KEY, TASK, allFiles, holdArchiveLock, holdStopChannel, instantSleep, makeSource, makeWorld, runCli, secretForms } from './lib/win-env.mjs'

const BIN = fileURLToPath(new URL('../../clients/doc-sync/bin/doc-sync.js', import.meta.url))

describe('Установка на Windows', () => {
  let api
  let world
  beforeEach(async () => {
    api = await startFakeApi({ keys: [KEY, NEW_KEY, TEST_KEY] })
    world = await makeWorld()
  })
  afterEach(async () => {
    await api.close()
    world.cleanup()
  })
  const installArgs = (more = []) => ['install', '--root', world.root, '--api-base', api.baseUrl, '--key-stdin', ...more]
  const callsText = () => JSON.stringify(world.system.state.calls.map((c) => [c.command, c.args, c.options?.env ?? null]))

  it('первая установка: программа, настройки, ключ, задача и запуск; порядок вызовов schtasks', async () => {
    const result = await runCli(world, installArgs(), { stdinText: `${KEY}\n` })
    assert.equal(result.code, 0, result.err + result.out)
    assert.match(result.out, /Ключ принят порталом: «Тестовый ключ»/)
    // Программа: node.exe побайтно, app\ в составе сборки, *.cmd.
    assert.deepEqual(fs.readFileSync(path.join(world.installDir, 'node.exe')), fs.readFileSync(path.join(world.source.rootDir, 'node.exe')))
    for (const rel of ['bin/doc-sync.js', 'lib/cli.js', 'lib/install.js', 'package.json', 'windows/task.xml']) {
      assert.ok(fs.existsSync(path.join(world.installDir, 'app', ...rel.split('/'))), rel)
    }
    for (const name of ['Установить.cmd', 'Состояние.cmd', 'Сменить ключ.cmd', 'Проверка.cmd']) assert.ok(fs.existsSync(path.join(world.installDir, name)), name)
    // Настройки и ключ.
    const config = JSON.parse(fs.readFileSync(world.configFile, 'utf8'))
    assert.equal(config.root, world.root)
    assert.equal(config.apiBase, api.baseUrl)
    assert.equal(config.pollMinutes, 5)
    assert.ok(fs.existsSync(world.keyFile))
    assert.notEqual(fs.readFileSync(world.keyFile, 'utf8').trim(), KEY)
    assert.ok(fs.existsSync(world.root), 'корень архива создан')
    assert.equal(JSON.parse(fs.readFileSync(path.join(world.dataDir, 'install.json'), 'utf8')).installDir, world.installDir)
    // Планировщик: проверка наличия, создание из XML, запуск; временный XML удалён.
    assert.deepEqual(world.system.state.verbs, ['Query', 'Create', 'Run'])
    const create = world.system.state.calls.find((c) => c.args[0] === '/Create')
    assert.deepEqual(create.args.slice(0, 2), ['/Create', '/XML'])
    assert.deepEqual(create.args.slice(3), ['/TN', TASK, '/F'])
    assert.ok(!fs.existsSync(create.args[2]), 'временный XML удалён')
    assert.equal(create.command, schtasksPath(world.env))
    assert.deepEqual(world.system.state.calls.find((c) => c.args[0] === '/Run').args, ['/Run', '/TN', TASK])
    assert.ok(world.system.state.running)
    // Портал видел ключ только в заголовке.
    assert.ok(api.calls.some((c) => c.path.endsWith('/me') && c.keyOk))
  })

  it('ключа нет ни в одном вызове (аргументы, окружение), ни в файлах, ни в XML задачи, ни в журнале; в PowerShell он идёт только через stdin', async () => {
    const result = await runCli(world, installArgs(), { stdinText: `${KEY}\n` })
    assert.equal(result.code, 0, result.err)
    await runCli(world, ['set-key', '--key-stdin'], { stdinText: `${NEW_KEY}\n` })
    for (const key of [KEY, NEW_KEY]) {
      for (const form of secretForms(key)) {
        assert.ok(!callsText().includes(form), `в аргументах вызовов есть ${form === key ? 'ключ' : 'его base64'}`)
        assert.ok(!world.system.state.xml.includes(form), 'ключ в XML задачи')
        for (const file of allFiles(world.dataDir, world.installDir, world.root)) {
          assert.ok(!fs.readFileSync(file).toString('latin1').includes(form), `ключ в файле ${file}`)
        }
        assert.ok(!result.out.includes(form) && !result.err.includes(form))
      }
    }
    // Сценарий PowerShell — один и тот же фиксированный текст, данные — в stdin.
    const scripts = new Set(world.system.state.powershell.map((c) => c.args.at(-1)))
    assert.equal(scripts.size, 1)
    for (const call of world.system.state.powershell) assert.equal(call.args.length, 4)
    assert.ok(world.system.state.powershell.length >= 2)
    assert.equal(world.system.state.powershell[0].input.trim(), Buffer.from(KEY).toString('base64'), 'в stdin — только base64 ключа (данные, не сценарий)')
  })

  it('XML задачи: вход пользователя, повтор 15 минут, один экземпляр, перезапуск, без лимита времени, без повышенных прав, действие', async () => {
    const result = await runCli(world, installArgs(), { stdinText: `${KEY}\n` })
    assert.equal(result.code, 0, result.err)
    // Файл — UTF-16 LE с меткой порядка байтов, как принимает schtasks.
    const raw = world.system.state.xmlRaw
    assert.deepEqual([raw[0], raw[1]], [0xff, 0xfe])
    const { declaration, root } = parseXml(world.system.state.xml)
    assert.match(declaration, /encoding="UTF-16"/)
    assert.equal(root.name, 'Task')
    assert.equal(root.attrs.xmlns, 'http://schemas.microsoft.com/windows/2004/02/mit/task')
    const user = 'PC-305\\Иванов'
    // Триггер: вход этого пользователя, повтор каждые 15 минут бессрочно.
    assert.equal(select(root, 'Triggers/LogonTrigger').length, 1)
    assert.equal(select(root, 'Triggers/*').length, 0)
    assert.equal(textAt(root, 'Triggers/LogonTrigger/UserId'), user)
    assert.equal(textAt(root, 'Triggers/LogonTrigger/Enabled'), 'true')
    assert.equal(textAt(root, 'Triggers/LogonTrigger/Repetition/Interval'), 'PT15M')
    assert.equal(textAt(root, 'Triggers/LogonTrigger/Repetition/StopAtDurationEnd'), 'false')
    assert.equal(select(root, 'Triggers/LogonTrigger/Repetition/Duration').length, 0, 'без Duration — бессрочно')
    // Учётная запись: интерактивный токен (нужен DPAPI), без повышенных прав.
    assert.equal(textAt(root, 'Principals/Principal/UserId'), user)
    assert.equal(textAt(root, 'Principals/Principal/LogonType'), 'InteractiveToken')
    assert.equal(textAt(root, 'Principals/Principal/RunLevel'), 'LeastPrivilege')
    assert.ok(!/HighestAvailable/.test(world.system.state.xml))
    // Настройки.
    assert.equal(textAt(root, 'Settings/MultipleInstancesPolicy'), 'IgnoreNew')
    assert.equal(textAt(root, 'Settings/ExecutionTimeLimit'), 'PT0S')
    assert.equal(textAt(root, 'Settings/RestartOnFailure/Interval'), 'PT1M')
    assert.ok(Number(textAt(root, 'Settings/RestartOnFailure/Count')) >= 1)
    assert.equal(textAt(root, 'Settings/DisallowStartIfOnBatteries'), 'false')
    assert.equal(textAt(root, 'Settings/Enabled'), 'true')
    // Действие.
    assert.equal(select(root, 'Actions/Exec').length, 1)
    assert.equal(textAt(root, 'Actions/Exec/Command'), 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
    const args = textAt(root, 'Actions/Exec/Arguments')
    const node = path.join(world.installDir, 'node.exe')
    const script = path.join(world.installDir, 'app', 'bin', 'doc-sync.js')
    assert.ok(args.startsWith('-NoProfile -NonInteractive -WindowStyle Hidden -Command "'), args)
    assert.ok(args.endsWith(`& '${node}' --use-system-ca --use-env-proxy '${script}' run; exit $LASTEXITCODE"`), args)
    assert.ok(args.includes(`-Encoding UTF8 -LiteralPath '${world.configFile}'`), 'прокси читается из config.json в момент запуска, в UTF-8')
    assert.equal(args.split('"').length - 1, 2, 'внутри сценария нет двойных кавычек')
    assert.ok(!args.includes('OSP_DOC_SYNC_HOME'), 'папка данных стандартная — переопределения нет')
  })

  it('задача при нестандартной папке данных (OSP_DOC_SYNC_HOME) получает её в сценарии; в путях с апострофом и & разметка не ломается', async () => {
    const dataDir = path.join(world.base, `данные O'Brien & Co`)
    const installDir = path.join(world.base, `Программа 'x' & <y>`)
    const result = await runCli(world, installArgs(['--dir', installDir]), { stdinText: `${KEY}\n`, env: { OSP_DOC_SYNC_HOME: dataDir } })
    assert.equal(result.code, 0, result.err)
    assert.ok(fs.existsSync(path.join(dataDir, 'config.json')))
    const { root } = parseXml(world.system.state.xml) // строгий разбор: неэкранированное & или < сломало бы его
    const args = textAt(root, 'Actions/Exec/Arguments')
    assert.ok(args.includes(`$env:OSP_DOC_SYNC_HOME='${dataDir.replaceAll("'", "''")}'`), args)
    assert.ok(args.includes(`& '${path.join(installDir, 'node.exe').replaceAll("'", "''")}'`), args)
  })

  it('обновление поверх: задача останавливается, ждём выхода процесса (замок), программа заменяется; настройки, ключ и буфер целы', async () => {
    let sleeps = 0
    // Первая установка.
    let result = await runCli(world, installArgs(), { stdinText: `${KEY}\n` })
    assert.equal(result.code, 0, result.err)
    // Сотрудник правит настройки, накопился буфер, на старой версии есть лишний файл; процесс выгрузки жив и держит замок.
    const config = JSON.parse(fs.readFileSync(world.configFile, 'utf8'))
    config.pollMinutes = 10
    config.objectFolders = { '00000000-0000-4000-8000-000000000020': '1. Кинг' }
    fs.writeFileSync(world.configFile, JSON.stringify(config, null, 2))
    fs.mkdirSync(path.join(world.root, '.sync'), { recursive: true })
    fs.writeFileSync(path.join(world.root, '.sync', 'index.json'), '{"etag":"abc"}')
    fs.writeFileSync(path.join(world.installDir, 'app', 'lib', 'old-only.js'), '// устарел')
    const keyBefore = fs.readFileSync(world.keyFile)
    const held = await holdArchiveLock(world.root)
    world.system.state.verbs.length = 0
    // Новая версия архива.
    world.source = await makeSource(world.base, { name: 'src2', nodeBytes: Buffer.from('MZ node версии 2'), mark: 'v2' })
    const sleep = async () => { sleeps++; if (sleeps >= 2) await held.release() }
    result = await runCli(world, ['install'], { deps: { sleep } })
    assert.equal(result.code, 0, result.err + result.out)
    assert.match(result.out, /Обновление программы/)
    assert.ok(sleeps >= 2, 'установщик ждал освобождения замка')
    assert.deepEqual(world.system.state.verbs, ['Query', 'QueryXml', 'Change/DISABLE', 'End', 'Create', 'Run'], 'отключить → остановить → заменить (Create включает) → запустить')
    assert.equal(fs.readFileSync(path.join(world.installDir, 'app', 'lib', 'mark.txt'), 'utf8'), 'v2')
    assert.ok(!fs.existsSync(path.join(world.installDir, 'app', 'lib', 'old-only.js')))
    assert.equal(fs.readFileSync(path.join(world.installDir, 'node.exe'), 'utf8'), 'MZ node версии 2')
    assert.ok(!fs.existsSync(path.join(world.installDir, 'app.new')) && !fs.existsSync(path.join(world.installDir, 'app.old')) && !fs.existsSync(path.join(world.installDir, 'node.exe.new')))
    // Сохранено: настройки (с правками владельца), ключ (те же байты) и буфер.
    assert.deepEqual(JSON.parse(fs.readFileSync(world.configFile, 'utf8')), config)
    assert.deepEqual(fs.readFileSync(world.keyFile), keyBefore)
    assert.equal(fs.readFileSync(path.join(world.root, '.sync', 'index.json'), 'utf8'), '{"etag":"abc"}')
    assert.ok(world.system.state.running)
    // Прежний ключ проверен на портале, новый не запрашивался.
    assert.ok(api.calls.filter((c) => c.path.endsWith('/me')).length >= 2)
  })

  it('обновление: прежний ключ отозван — установщик просит новый (до трёх попыток) и сохраняет принятый', async () => {
    let result = await runCli(world, installArgs(), { stdinText: `${KEY}\n` })
    assert.equal(result.code, 0, result.err)
    api.revokeKey(KEY)
    const answers = ['osp_WrongKeyForTest_00000000', NEW_KEY]
    const prompts = []
    const readHidden = async ({ prompt }) => { prompts.push(prompt); return answers.shift() }
    const before = fs.readFileSync(world.keyFile)
    result = await runCli(world, ['install'], { deps: { readHidden } })
    assert.equal(result.code, 0, result.err + result.out)
    assert.match(result.out, /сохранённый ключ не принят/)
    assert.equal(prompts.length, 2)
    assert.match(result.out, /Попытка 1 из 3/)
    assert.notDeepEqual(fs.readFileSync(world.keyFile), before)
  })

  it('неверный ключ при первой установке: отказ без изменений на диске и в Планировщике', async () => {
    const result = await runCli(world, installArgs(), { stdinText: 'osp_NobodyIssuedThisKey_000000\n' })
    assert.equal(result.code, 1)
    assert.match(result.err, /Ключ не принят порталом: Ключ API неверен/)
    assert.ok(!fs.existsSync(world.installDir) && !fs.existsSync(world.configFile) && !fs.existsSync(world.keyFile))
    assert.deepEqual(world.system.state.verbs, [])
  })

  it('ключ, выпущенный без раздела выгрузки, отвергается с понятным текстом', async () => {
    const noSection = await startFakeApi({ keys: [KEY] })
    // Подмена ответа /me: ключ без раздела doc_review.
    const fetchImpl = async (url, init) => {
      const res = await fetch(url, init)
      const body = await res.json()
      return new Response(JSON.stringify({ ...body, resources: ['rates'] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const result = await runCli(world, ['install', '--root', world.root, '--api-base', noSection.baseUrl, '--key-stdin'], { stdinText: `${KEY}\n`, deps: { fetchImpl } })
    await noSection.close()
    assert.equal(result.code, 1)
    assert.match(result.err, /нет раздела «Заявки на проверку ДП\/ДС: выгрузка» \(doc_review\)/)
    assert.ok(!fs.existsSync(world.installDir))
  })

  it('ключ в командной строке не принимается: код 2, ни одного вызова системы', async () => {
    for (const args of [['install', KEY], ['install', '--key', KEY], ['install', `--key=${KEY}`], ['set-key', KEY], ['check', 'osp_x'], ['uninstall', '--api-key', KEY]]) {
      const result = await runCli(world, args)
      assert.equal(result.code, 2, args.join(' '))
      assert.match(result.err, /Ключ API в командной строке не принимается/)
      assert.ok(!result.err.includes(KEY) && !result.out.includes(KEY))
    }
    const unknown = await runCli(world, ['install', '--bogus'])
    assert.equal(unknown.code, 2)
    assert.match(unknown.err, /не знает параметра --bogus/)
    assert.equal(world.system.state.calls.length, 0)
  })

  it('не Windows: отказ без вызовов системы', async () => {
    const result = await runCli(world, installArgs(), { stdinText: `${KEY}\n`, deps: { platform: 'linux' } })
    assert.equal(result.code, 1)
    assert.match(result.err, /работает только в Windows/)
    assert.equal(world.system.state.calls.length, 0)
  })

  it('без node.exe рядом с app (запуск из исходников) — понятный отказ', async () => {
    fs.rmSync(path.join(world.source.rootDir, 'node.exe'))
    const result = await runCli(world, installArgs(), { stdinText: `${KEY}\n` })
    assert.equal(result.code, 1)
    assert.match(result.err, /Установка запускается из распакованного архива/)
    assert.equal(world.system.state.calls.length, 0)
  })

  it('корень архива недоступен для записи: отказ до остановки задачи и копирования', async () => {
    const file = path.join(world.base, 'это-файл')
    fs.writeFileSync(file, 'x')
    const result = await runCli(world, ['install', '--root', path.join(file, 'архив'), '--api-base', api.baseUrl, '--key-stdin'], { stdinText: `${KEY}\n` })
    assert.equal(result.code, 1)
    assert.match(result.err, /архив/)
    assert.ok(!fs.existsSync(world.installDir))
    assert.deepEqual(world.system.state.verbs, [])
  })

  it('программа не остановилась (замок держится, канала и номера процесса нет): ошибка, задача включена и запущена снова, файлы не тронуты', async () => {
    let result = await runCli(world, installArgs(), { stdinText: `${KEY}\n` })
    assert.equal(result.code, 0)
    const held = await holdArchiveLock(world.root)
    try {
      world.source = await makeSource(world.base, { name: 'src2', nodeBytes: Buffer.from('MZ v2'), mark: 'v2' })
      world.system.state.verbs.length = 0
      result = await runCli(world, ['install'])
      assert.equal(result.code, 1)
      assert.match(result.err, /Программа не остановилась: архив/)
      assert.deepEqual(world.system.state.verbs, ['Query', 'QueryXml', 'Change/DISABLE', 'End', 'Change/ENABLE', 'Run'])
      assert.ok(world.system.state.enabled && world.system.state.running)
      assert.equal(fs.readFileSync(path.join(world.installDir, 'app', 'lib', 'mark.txt'), 'utf8'), 'v1')
    } finally {
      await held.release()
    }
  })

  it('Планировщик не принял задачу при обновлении: прежняя задача запущена снова', async () => {
    let result = await runCli(world, installArgs(), { stdinText: `${KEY}\n` })
    assert.equal(result.code, 0)
    const failing = (await makeWorld({ system: { taskExists: true, failCreate: true } })).system
    failing.state.running = true
    world.system = failing
    world.source = await makeSource(world.base, { name: 'src2', mark: 'v2' })
    result = await runCli(world, ['install'])
    assert.equal(result.code, 1)
    assert.match(result.err, /Планировщик задач не принял задачу: ОШИБКА: Отказано в доступе/)
    assert.deepEqual(failing.state.verbs, ['Query', 'QueryXml', 'Change/DISABLE', 'End', 'Create', 'Change/ENABLE', 'Run'], 'прежняя задача включена и запущена снова')
    assert.ok(failing.state.enabled && failing.state.running)
  })

  it('пользовательская папка установки (групповая политика): всё ставится туда, в пути с % отказ', async () => {
    const dir = path.join(world.base, 'Программы', 'osp')
    const result = await runCli(world, installArgs(['--dir', dir]), { stdinText: `${KEY}\n` })
    assert.equal(result.code, 0, result.err)
    assert.ok(fs.existsSync(path.join(dir, 'node.exe')) && !fs.existsSync(world.installDir))
    assert.ok(parseXml(world.system.state.xml).root && textAt(parseXml(world.system.state.xml).root, 'Actions/Exec/Arguments').includes(path.join(dir, 'node.exe')))
    const bad = await runCli(world, installArgs(['--dir', path.join(world.base, '%TEMP%', 'x')]), { stdinText: `${KEY}\n` })
    assert.equal(bad.code, 1)
    assert.match(bad.err, /не должно быть знаков %/)
  })

  it('запуск Установить.cmd из папки установки: копирование пропускается, задача пересоздаётся', async () => {
    let result = await runCli(world, installArgs(), { stdinText: `${KEY}\n` })
    assert.equal(result.code, 0)
    world.source = { rootDir: world.installDir, appDir: path.join(world.installDir, 'app') }
    result = await runCli(world, ['install'])
    assert.equal(result.code, 0, result.err)
    assert.match(result.out, /копирование не нужно/)
    assert.ok(fs.existsSync(path.join(world.installDir, 'node.exe')))
  })

  it('повреждённые прежние настройки: обновление не затирает их', async () => {
    fs.mkdirSync(world.dataDir, { recursive: true })
    fs.writeFileSync(world.configFile, '{ не json')
    let result = await runCli(world, installArgs(), { stdinText: `${KEY}\n` })
    assert.equal(result.code, 1)
    assert.match(result.err, /Файл настроек повреждён/)
    fs.writeFileSync(world.configFile, JSON.stringify({ root: world.root, pollMinutes: 0 }))
    result = await runCli(world, installArgs(), { stdinText: `${KEY}\n` })
    assert.equal(result.code, 1)
    assert.match(result.err, /Прежние настройки не приняты/)
    assert.equal(JSON.parse(fs.readFileSync(world.configFile, 'utf8')).pollMinutes, 0)
  })

  it('обновление без --dir идёт в прежнюю нестандартную папку (по метке в папке данных), а не в стандартную', async () => {
    const custom = path.join(world.base, 'Программы', 'osp')
    assert.equal((await runCli(world, installArgs(['--dir', custom]), { stdinText: `${KEY}\n` })).code, 0)
    world.source = await makeSource(world.base, { name: 'src2', nodeBytes: Buffer.from('MZ v2'), mark: 'v2' })
    const result = await runCli(world, ['install'])
    assert.equal(result.code, 0, result.err)
    assert.equal(fs.readFileSync(path.join(custom, 'app', 'lib', 'mark.txt'), 'utf8'), 'v2')
    assert.ok(!fs.existsSync(world.installDir), 'стандартная папка не создана')
    assert.ok(textAt(parseXml(world.system.state.xml).root, 'Actions/Exec/Arguments').includes(path.join(custom, 'node.exe')))
    assert.ok(fs.existsSync(path.join(custom, LABEL_FILE)), 'метка установщика на месте')
  })

  it('смена папки установки при обновлении: прежняя копия удалена по правилам метки, чужое в ней осталось, задача указывает на новую', async () => {
    const first = path.join(world.base, 'Первая')
    const second = path.join(world.base, 'Вторая')
    assert.equal((await runCli(world, installArgs(['--dir', first]), { stdinText: `${KEY}\n` })).code, 0)
    fs.writeFileSync(path.join(first, 'мои заметки.txt'), 'не трогать')
    world.source = await makeSource(world.base, { name: 'src2', mark: 'v2' })
    const result = await runCli(world, ['install', '--dir', second])
    assert.equal(result.code, 0, result.err)
    assert.match(result.out, /Прежняя копия программы удалена/)
    assert.ok(fs.existsSync(path.join(second, 'node.exe')) && fs.existsSync(path.join(second, LABEL_FILE)))
    assert.ok(!fs.existsSync(path.join(first, 'node.exe')) && !fs.existsSync(path.join(first, 'app')) && !fs.existsSync(path.join(first, LABEL_FILE)))
    assert.equal(fs.readFileSync(path.join(first, 'мои заметки.txt'), 'utf8'), 'не трогать')
    assert.ok(textAt(parseXml(world.system.state.xml).root, 'Actions/Exec/Arguments').includes(path.join(second, 'node.exe')))
    assert.equal(JSON.parse(fs.readFileSync(path.join(world.dataDir, 'install.json'), 'utf8')).installDir, second)
  })

  it('непустая папка без метки установщика — отказ без единого изменения; пустая существующая и помеченная принимаются', async () => {
    const foreign = path.join(world.base, 'Мои программы')
    fs.mkdirSync(path.join(foreign, 'app'), { recursive: true })
    fs.writeFileSync(path.join(foreign, 'app', 'чужое.js'), 'не моё')
    fs.writeFileSync(path.join(foreign, 'node.exe'), 'чужой node')
    const result = await runCli(world, installArgs(['--dir', foreign]), { stdinText: `${KEY}\n` })
    assert.equal(result.code, 1)
    assert.match(result.err, new RegExp(`не пуста и создана не установщиком \\(нет файла ${LABEL_FILE.replace('.', '\\.')}\\)`))
    assert.equal(fs.readFileSync(path.join(foreign, 'node.exe'), 'utf8'), 'чужой node')
    assert.equal(fs.readFileSync(path.join(foreign, 'app', 'чужое.js'), 'utf8'), 'не моё')
    assert.ok(!fs.existsSync(world.configFile) && !fs.existsSync(world.keyFile))
    assert.equal(world.system.state.calls.length, 0)
    const empty = path.join(world.base, 'Пустая')
    fs.mkdirSync(empty)
    assert.equal((await runCli(world, installArgs(['--dir', empty]), { stdinText: `${KEY}\n` })).code, 0)
    assert.equal((await runCli(world, installArgs(['--dir', empty]), { stdinText: `${KEY}\n` })).code, 0, 'повторная установка в помеченную папку — обновление')
  })

  it('в окружении есть HTTPS_PROXY, а --proxy не задан: консоль — вопрос и сохранение в настройки; «нет» — не сохраняется', async () => {
    const env = { HTTPS_PROXY: 'http://proxy.example.test:3128' }
    const asked = []
    const stdin = Object.assign(new PassThrough(), { isTTY: true })
    const yes = await runCli(world, ['install', '--root', world.root, '--api-base', api.baseUrl], { env, deps: { stdin, readLine: async ({ prompt }) => { asked.push(prompt); return '' }, readHidden: async () => KEY } })
    assert.equal(yes.code, 0, yes.err)
    assert.ok(asked.some((q) => /В окружении задан прокси http:\/\/proxy\.example\.test:3128\. Сохранить его в настройки/.test(q)), asked.join('|'))
    assert.equal(JSON.parse(fs.readFileSync(world.configFile, 'utf8')).proxy, 'http://proxy.example.test:3128')
    // «нет»: другая установка.
    const other = await makeWorld()
    try {
      const no = await runCli(other, ['install', '--root', other.root, '--api-base', api.baseUrl], { env, deps: { stdin: Object.assign(new PassThrough(), { isTTY: true }), readLine: async ({ prompt }) => (/Сохранить его в настройки/.test(prompt) ? 'н' : other.root), readHidden: async () => KEY } })
      assert.equal(no.code, 0, no.err)
      assert.equal(JSON.parse(fs.readFileSync(other.configFile, 'utf8')).proxy, null)
    } finally {
      other.cleanup()
    }
  })

  it('без консоли: прокси из окружения не сохраняется молча — предупреждение; с --proxy-from-env сохраняется; без переменной — ошибка', async () => {
    const env = { HTTPS_PROXY: 'http://proxy.example.test:3128' }
    const warned = await runCli(world, installArgs(), { env, stdinText: `${KEY}\n` })
    assert.equal(warned.code, 0, warned.err)
    assert.match(warned.out, /в окружении задан HTTPS_PROXY \(http:\/\/proxy\.example\.test:3128\), но в настройки он не сохранён: задача Планировщика его не увидит/)
    assert.equal(JSON.parse(fs.readFileSync(world.configFile, 'utf8')).proxy, null)
    const saved = await runCli(world, installArgs(['--proxy-from-env']), { env, stdinText: `${KEY}\n` })
    assert.equal(saved.code, 0, saved.err)
    assert.equal(JSON.parse(fs.readFileSync(world.configFile, 'utf8')).proxy, 'http://proxy.example.test:3128')
    const none = await runCli(world, installArgs(['--proxy-from-env']), { stdinText: `${KEY}\n` })
    assert.equal(none.code, 1)
    assert.match(none.err, /в окружении нет переменной HTTPS_PROXY/)
    const both = await runCli(world, installArgs(['--proxy-from-env', '--proxy', 'http://other.example.test:1']), { env, stdinText: `${KEY}\n` })
    assert.equal(both.code, 1)
    assert.match(both.err, /Укажите одно из двух/)
  })

  it('прокси из окружения с именем и паролем не сохраняется и не печатается; прокси уже в настройках — вопроса нет', async () => {
    const credentialed = await runCli(world, installArgs(), { env: { HTTPS_PROXY: 'http://user:pa55word@proxy.example.test:3128' }, stdinText: `${KEY}\n` })
    assert.equal(credentialed.code, 0, credentialed.err)
    assert.match(credentialed.out, /с именем и паролем: прокси с учётными данными не поддерживается/)
    assert.ok(!credentialed.out.includes('pa55word') && !credentialed.out.includes('user:'))
    const refused = await runCli(world, installArgs(['--proxy-from-env']), { env: { HTTPS_PROXY: 'http://user:pa55word@proxy.example.test:3128' }, stdinText: `${KEY}\n` })
    assert.equal(refused.code, 1)
    assert.ok(!refused.err.includes('pa55word'))
    const config = JSON.parse(fs.readFileSync(world.configFile, 'utf8'))
    config.proxy = 'http://configured.example.test:8080'
    fs.writeFileSync(world.configFile, JSON.stringify(config))
    const asked = []
    const quiet = await runCli(world, ['install'], { env: { HTTPS_PROXY: 'http://proxy.example.test:3128' }, deps: { stdin: Object.assign(new PassThrough(), { isTTY: true }), readLine: async ({ prompt }) => { asked.push(prompt); return '' } } })
    assert.equal(quiet.code, 0, quiet.err)
    assert.ok(!asked.some((q) => /Сохранить его в настройки/.test(q)))
    assert.equal(JSON.parse(fs.readFileSync(world.configFile, 'utf8')).proxy, 'http://configured.example.test:8080')
  })

  it('интерактивная установка: сначала корень архива (по умолчанию D:\\…), затем ключ без отображения', async () => {
    const asked = []
    const stdin = Object.assign(new PassThrough(), { isTTY: true })
    const readLine = async ({ prompt }) => { asked.push(prompt); return world.root }
    const readHidden = async ({ prompt }) => { asked.push(prompt); return KEY }
    const result = await runCli(world, ['install', '--api-base', api.baseUrl], { deps: { stdin, readLine, readHidden } })
    assert.equal(result.code, 0, result.err)
    assert.match(asked[0], /Корневая папка архива \[D:\\!Все объекты\\8\. Проверка документов\]/)
    assert.match(asked[1], /Ключ API \(ввод не отображается\)/)
    assert.equal(JSON.parse(fs.readFileSync(world.configFile, 'utf8')).root, world.root)
  })

  it('обновление с другим корнем архива: предупреждение, настройки получают новый корень, прежний буфер не трогается', async () => {
    assert.equal((await runCli(world, installArgs(), { stdinText: `${KEY}\n` })).code, 0)
    fs.mkdirSync(path.join(world.root, '.sync'), { recursive: true })
    fs.writeFileSync(path.join(world.root, '.sync', 'index.json'), '{}')
    const other = path.join(world.base, 'другой архив')
    const result = await runCli(world, ['install', '--root', other])
    assert.equal(result.code, 0, result.err)
    assert.match(result.out, /корневая папка архива меняется/)
    assert.equal(JSON.parse(fs.readFileSync(world.configFile, 'utf8')).root, other)
    assert.ok(fs.existsSync(other))
    assert.equal(fs.readFileSync(path.join(world.root, '.sync', 'index.json'), 'utf8'), '{}')
  })

  it('неверный вид ключа при вводе с клавиатуры (кириллица, пробел): повторный запрос, а не отказ', async () => {
    const answers = ['ключ с пробелом', KEY]
    const result = await runCli(world, ['install', '--root', world.root, '--api-base', api.baseUrl], { deps: { readHidden: async () => answers.shift() } })
    assert.equal(result.code, 0, result.err)
    assert.match(result.out, /Ключ API должен состоять из 8–512 печатных знаков/)
    assert.match(result.out, /Попытка 1 из 3/)
    assert.ok(!result.out.includes('ключ с пробелом'), 'введённое не печатается')
  })

  it('шифрование ключа недоступно: отказ до остановки задачи и копирования', async () => {
    const secret = { async load() { return null }, async save() { throw Object.assign(new Error('Ключ не удалось зашифровать (ограниченный режим PowerShell).'), { name: 'SecretError' }) } }
    const result = await runCli(world, installArgs(), { stdinText: `${KEY}\n`, deps: { secret } })
    assert.equal(result.code, 1)
    assert.match(result.err, /Ключ не удалось зашифровать/)
    assert.ok(!fs.existsSync(world.installDir))
    assert.deepEqual(world.system.state.verbs, [])
  })

  it('прокси из параметра попадает в настройки; адрес с именем и паролем не принимается', async () => {
    const ok = await runCli(world, installArgs(['--proxy', 'http://proxy.example.test:3128']), { stdinText: `${KEY}\n` })
    assert.equal(ok.code, 0, ok.err)
    assert.equal(JSON.parse(fs.readFileSync(world.configFile, 'utf8')).proxy, 'http://proxy.example.test:3128')
    const bad = await runCli(world, installArgs(['--proxy', 'http://user:secret@proxy.example.test:3128']), { stdinText: `${KEY}\n` })
    assert.equal(bad.code, 1)
    assert.match(bad.err, /имя и пароль в адресе прокси не хранятся/)
    assert.ok(!bad.err.includes('secret'), 'пароль из адреса в сообщение не попадает')
  })

  it('при обновлении по умолчанию предлагается прежний корень; пустой ответ его сохраняет', async () => {
    assert.equal((await runCli(world, installArgs(), { stdinText: `${KEY}\n` })).code, 0)
    const asked = []
    const stdin = Object.assign(new PassThrough(), { isTTY: true })
    const result = await runCli(world, ['install'], { deps: { stdin, readLine: async ({ prompt }) => { asked.push(prompt); return '' } } })
    assert.equal(result.code, 0, result.err)
    assert.ok(asked[0].includes(`[${world.root}]`), asked[0])
    assert.equal(asked.length, 1, 'ключ не спрашивался: прежний принят порталом')
    assert.equal(JSON.parse(fs.readFileSync(world.configFile, 'utf8')).root, world.root)
  })
})

describe('Смена ключа', () => {
  let api
  let world
  beforeEach(async () => {
    api = await startFakeApi({ keys: [KEY, NEW_KEY] })
    world = await makeWorld()
    const result = await runCli(world, ['install', '--root', world.root, '--api-base', api.baseUrl, '--key-stdin'], { stdinText: `${KEY}\n` })
    assert.equal(result.code, 0, result.err)
    world.system.state.verbs.length = 0
  })
  afterEach(async () => {
    await api.close()
    world.cleanup()
  })

  it('новый ключ проверяется, сохраняется, задача перезапускается; подсказка отозвать прежний', async () => {
    const before = fs.readFileSync(world.keyFile)
    const config = fs.readFileSync(world.configFile, 'utf8')
    const result = await runCli(world, ['set-key', '--key-stdin'], { stdinText: `${NEW_KEY}\n` })
    assert.equal(result.code, 0, result.err)
    assert.match(result.out, /Ключ принят порталом: «Тестовый ключ»/)
    assert.match(result.out, /отозвать прежний ключ на портале/)
    assert.notDeepEqual(fs.readFileSync(world.keyFile), before)
    assert.equal(fs.readFileSync(world.configFile, 'utf8'), config)
    assert.deepEqual(world.system.state.verbs, ['Query', 'QueryXml', 'Change/DISABLE', 'End', 'Change/ENABLE', 'Run'])
    assert.ok(world.system.state.running && world.system.state.enabled)
    // Сохранённый ключ читается обратно (проверка через настоящее хранилище с подменой PowerShell).
    const check = await runCli(world, ['check'])
    assert.match(check.out, /Ключ расшифрован/)
    assert.ok(api.calls.at(-1).keyOk)
  })

  it('отказ портала: ключ и задача не тронуты, код 1', async () => {
    const before = fs.readFileSync(world.keyFile)
    const result = await runCli(world, ['set-key', '--key-stdin'], { stdinText: 'osp_NobodyIssuedThisKey_000000\n' })
    assert.equal(result.code, 1)
    assert.match(result.err, /Ключ не принят порталом/)
    assert.deepEqual(fs.readFileSync(world.keyFile), before)
    assert.deepEqual(world.system.state.verbs, [])
  })

  it('отмена ввода (Ctrl+C): код 1, ничего не меняется', async () => {
    const before = fs.readFileSync(world.keyFile)
    const result = await runCli(world, ['set-key'], { deps: { readHidden: async () => { throw new PromptCancelled() } } })
    assert.equal(result.code, 1)
    assert.match(result.err, /Отменено/)
    assert.deepEqual(fs.readFileSync(world.keyFile), before)
    assert.deepEqual(world.system.state.verbs, [])
  })

  it('без консоли и без --key-stdin: понятный отказ', async () => {
    const result = await runCli(world, ['set-key'])
    assert.equal(result.code, 1)
    assert.match(result.err, /Нет окна консоли для ввода ключа/)
  })

  it('без установки: подсказка выполнить установку', async () => {
    const empty = await makeWorld()
    try {
      const result = await runCli(empty, ['set-key', '--key-stdin'], { stdinText: `${KEY}\n` })
      assert.equal(result.code, 1)
      assert.match(result.err, /Сначала выполните установку/)
    } finally {
      empty.cleanup()
    }
  })

  it('задачи в Планировщике нет: ключ сохранён, предупреждение', async () => {
    world.system.state.exists = false
    world.system.state.running = false
    const result = await runCli(world, ['set-key', '--key-stdin'], { stdinText: `${NEW_KEY}\n` })
    assert.equal(result.code, 0, result.err)
    assert.match(result.out, /задача «ОСП — выгрузка заявок» не найдена/)
    assert.deepEqual(world.system.state.verbs, ['Query'])
  })
})

describe('Проверка (check)', () => {
  let api
  let world
  beforeEach(async () => {
    api = await startFakeApi({ keys: [KEY] })
    world = await makeWorld()
    const result = await runCli(world, ['install', '--root', world.root, '--api-base', api.baseUrl, '--key-stdin'], { stdinText: `${KEY}\n` })
    assert.equal(result.code, 0, result.err)
  })
  afterEach(async () => {
    await api.close()
    world.cleanup()
  })

  it('всё в порядке: ключ, TLS, запись в корень, задача; программа работает (замок занят)', async () => {
    const held = await holdArchiveLock(world.root)
    try {
      const result = await runCli(world, ['check'])
      assert.equal(result.code, 0, result.out + result.err)
      for (const part of [/\[ОК\]\s+Настройки/, /\[ОК\]\s+Ключ расшифрован/, /Портал принял ключ «Тестовый ключ»/, /\[ОК\]\s+TLS и соединение/, /\[ОК\]\s+Запись в корень архива/, /\[ОК\]\s+Задача Планировщика/, /\[ОК\]\s+Программа работает/, /Итог: ошибок нет/]) assert.match(result.out, part)
      assert.match(result.out, /по хранилищу Windows \(--use-system-ca\)/)
      assert.deepEqual(fs.readdirSync(world.root).filter((n) => n.endsWith('.tmp')), [], 'временный файл проверки удалён')
    } finally {
      await held.release()
    }
  })

  it('программа не работает при существующей задаче — предупреждение, код 0', async () => {
    const result = await runCli(world, ['check'])
    assert.equal(result.code, 0)
    assert.match(result.out, /\[ВНИМАНИЕ\] Задача есть, но программа сейчас не работает/)
  })

  it('ключ отозван: ошибка с подсказкой, код 1', async () => {
    api.revokeKey(KEY)
    const result = await runCli(world, ['check'])
    assert.equal(result.code, 1)
    assert.match(result.out, /\[ОШИБКА\]\s+Ключ не принят порталом: Ключ API отозван/)
    assert.match(result.out, /Сменить ключ\.cmd/)
  })

  it('ошибка сертификата: понятное сообщение про --use-system-ca и хранилище Windows', async () => {
    const fetchImpl = async () => { throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('self signed'), { code: 'SELF_SIGNED_CERT_IN_CHAIN' }) }) }
    const withFlag = await runCli(world, ['check'], { deps: { fetchImpl, sleep: instantSleep() } })
    assert.equal(withFlag.code, 1)
    assert.match(withFlag.out, /\[ОШИБКА\]\s+TLS: Ошибка сертификата при соединении с порталом \(SELF_SIGNED_CERT_IN_CHAIN\)/)
    assert.match(withFlag.out, /не установлен в «Доверенные корневые центры сертификации»/)
    const noFlag = await runCli(world, ['check'], { deps: { fetchImpl, execArgv: [], relaunch: null, sleep: instantSleep() } })
    assert.match(noFlag.out, /должна запускаться с --use-system-ca/)
    assert.match(noFlag.out, /встроенный список Node\.js/)
  })

  it('нет соединения: подсказка про прокси; прокси из настроек показан', async () => {
    const config = JSON.parse(fs.readFileSync(world.configFile, 'utf8'))
    config.proxy = 'http://proxy.example.test:3128'
    fs.writeFileSync(world.configFile, JSON.stringify(config))
    const fetchImpl = async () => { throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }) }) }
    const result = await runCli(world, ['check'], { deps: { fetchImpl } })
    assert.equal(result.code, 1)
    assert.match(result.out, /Нет соединения с порталом: Сетевая ошибка: ECONNREFUSED/)
    assert.match(result.out, /Прокси: http:\/\/proxy\.example\.test:3128/)
  })

  it('корень архива недоступен и задачи нет: две ошибки', async () => {
    const config = JSON.parse(fs.readFileSync(world.configFile, 'utf8'))
    config.root = path.join(world.base, 'нет-такого-диска', 'архив')
    fs.writeFileSync(world.configFile, JSON.stringify(config))
    world.system.state.exists = false
    const result = await runCli(world, ['check'])
    assert.equal(result.code, 1)
    assert.match(result.out, /\[ОШИБКА\]\s+Папки «.*нет-такого-диска.*» нет/)
    assert.match(result.out, /\[ОШИБКА\]\s+Задачи Планировщика «ОСП — выгрузка заявок» нет/)
    assert.match(result.out, /Итог: ошибок 2/)
  })

  it('ключ не расшифровывается (другая учётная запись): сообщение и подсказка, портал не запрашивался', async () => {
    const calls = api.calls.length
    const secret = { async load() { throw Object.assign(new Error('Ключ не расшифровывается (другая учётная запись или ограниченный режим PowerShell).'), { name: 'SecretError' }) } }
    const result = await runCli(world, ['check'], { deps: { secret } })
    assert.equal(result.code, 1)
    assert.match(result.out, /\[ОШИБКА\]\s+Ключ не расшифровывается/)
    assert.match(result.out, /задайте его заново: Сменить ключ\.cmd/)
    assert.equal(api.calls.length, calls)
  })

  it('без настроек: ошибка с путём к файлу, код 1', async () => {
    const empty = await makeWorld()
    try {
      const result = await runCli(empty, ['check'])
      assert.equal(result.code, 1)
      assert.match(result.out, /файла настроек нет/)
    } finally {
      empty.cleanup()
    }
  })
})

describe('Удаление (uninstall)', () => {
  let api
  let world
  beforeEach(async () => {
    api = await startFakeApi({ keys: [KEY] })
    world = await makeWorld()
    const result = await runCli(world, ['install', '--root', world.root, '--api-base', api.baseUrl, '--key-stdin'], { stdinText: `${KEY}\n` })
    assert.equal(result.code, 0, result.err)
    fs.mkdirSync(path.join(world.root, '1. Заявки'), { recursive: true })
    fs.writeFileSync(path.join(world.root, '1. Заявки', 'файл.txt'), 'архив')
    fs.mkdirSync(path.join(world.root, '.sync'), { recursive: true })
    fs.writeFileSync(path.join(world.root, '.sync', 'index.json'), '{}')
    world.system.state.verbs.length = 0
  })
  afterEach(async () => {
    await api.close()
    world.cleanup()
  })

  it('без подтверждения: задача и программа удалены, настройки и ключ остались; архив и буфер целы', async () => {
    const result = await runCli(world, ['uninstall'])
    assert.equal(result.code, 0, result.err)
    assert.deepEqual(world.system.state.verbs, ['Query', 'QueryXml', 'Change/DISABLE', 'End', 'Delete'])
    assert.ok(!world.system.state.exists)
    assert.ok(!fs.existsSync(world.installDir), 'папка программы удалена целиком')
    assert.ok(fs.existsSync(world.configFile) && fs.existsSync(world.keyFile))
    assert.match(result.out, /Настройки, ключ и журнал оставлены/)
    assert.equal(fs.readFileSync(path.join(world.root, '1. Заявки', 'файл.txt'), 'utf8'), 'архив')
    assert.equal(fs.readFileSync(path.join(world.root, '.sync', 'index.json'), 'utf8'), '{}')
  })

  it('--yes: удаляются и настройки, ключ, журнал, метка установки; архив и буфер остаются', async () => {
    const result = await runCli(world, ['uninstall', '--yes'])
    assert.equal(result.code, 0, result.err)
    assert.ok(!fs.existsSync(world.dataDir), 'папка данных удалена')
    assert.ok(!fs.existsSync(world.installDir))
    assert.ok(fs.existsSync(path.join(world.root, '1. Заявки', 'файл.txt')) && fs.existsSync(path.join(world.root, '.sync', 'index.json')))
  })

  it('подтверждение вопросом в консоли: «д» удаляет настройки, пустой ответ — нет', async () => {
    const stdin = Object.assign(new PassThrough(), { isTTY: true })
    const no = await runCli(world, ['uninstall'], { deps: { stdin, readLine: async () => '' } })
    assert.equal(no.code, 0)
    assert.ok(fs.existsSync(world.configFile))
    const again = await runCli(world, ['install', '--root', world.root, '--api-base', api.baseUrl, '--key-stdin'], { stdinText: `${KEY}\n` })
    assert.equal(again.code, 0)
    const yes = await runCli(world, ['uninstall'], { deps: { stdin: Object.assign(new PassThrough(), { isTTY: true }), readLine: async () => 'Да' } })
    assert.equal(yes.code, 0, yes.err)
    assert.ok(!fs.existsSync(world.configFile))
  })

  it('чужие файлы в папке установки не трогаются, папка остаётся', async () => {
    fs.writeFileSync(path.join(world.installDir, 'мои заметки.txt'), 'не трогать')
    const result = await runCli(world, ['uninstall'])
    assert.equal(result.code, 0)
    assert.equal(fs.readFileSync(path.join(world.installDir, 'мои заметки.txt'), 'utf8'), 'не трогать')
    assert.ok(!fs.existsSync(path.join(world.installDir, 'node.exe')) && !fs.existsSync(path.join(world.installDir, 'app')))
  })

  const busyNodeFsp = () => new Proxy(fs.promises, { get: (target, name) => (name === 'rm' ? async (file, opts) => { if (String(file).endsWith('node.exe')) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return target.rm(file, opts) } : target[name]) })

  it('node.exe занят (им выполняется сама команда): помощник cmd.exe запускается последним и ждёт выхода процесса по номеру, а не фиксированную паузу', async () => {
    const result = await runCli(world, ['uninstall', '--yes'], { deps: { fsp: busyNodeFsp(), pid: 31337 } })
    assert.equal(result.code, 0, result.err)
    assert.match(result.out, /отдельная команда попробует удалить его, когда этот процесс завершится/)
    assert.ok(result.out.includes(`удалите папку вручную: ${world.installDir}`), 'удаление не обещано')
    const calls = world.system.state.calls
    const helper = calls.at(-1)
    assert.equal(helper.command, 'C:\\Windows\\System32\\cmd.exe', 'помощник — последнее действие')
    assert.equal(calls.filter((c) => /cmd\.exe$/i.test(c.command)).length, 1)
    assert.deepEqual(helper.args.slice(0, 2), ['/d', '/c'])
    const node = path.join(world.installDir, 'node.exe')
    assert.equal(helper.args[2], leftoversCommand({ pid: 31337, left: [node], dest: world.installDir }))
    assert.match(helper.args[2], /^for \/l %n in \(1,1,30\) do \(tasklist \/FI "PID eq 31337" \/NH 2>nul \| find "31337" >nul && ping -n 2 127\.0\.0\.1 >nul\) & del \/f \/q /)
    // Метка и папка — только если node.exe действительно не стало: его может держать и сайдкар.
    assert.ok(helper.args[2].endsWith(`& del /f /q "${node}" & if not exist "${node}" (del /f /q "${path.join(world.installDir, LABEL_FILE)}" & rmdir "${world.installDir}")`), helper.args[2])
    assert.ok(!/ping -n [3-9]/.test(helper.args[2]), 'нет фиксированной длинной паузы')
    assert.equal(helper.options.detached, true)
    assert.equal(helper.options.windowsVerbatimArguments, true)
    assert.ok(!JSON.stringify(helper).includes(KEY))
    // Метка и node.exe остаются для помощника: папка не ломается до его работы.
    assert.ok(fs.existsSync(node) && fs.existsSync(path.join(world.installDir, LABEL_FILE)))
    assert.ok(!fs.existsSync(path.join(world.installDir, 'app')))
  })

  it('порядок удаления: сначала вопрос про настройки (ничего ещё не тронуто), затем задача и данные, программа и помощник — в конце', async () => {
    const seenAtPrompt = []
    const callsBefore = world.system.state.calls.length
    const stdin = Object.assign(new PassThrough(), { isTTY: true })
    const readLine = async () => {
      seenAtPrompt.push({ calls: world.system.state.calls.length - callsBefore, program: fs.existsSync(path.join(world.installDir, 'node.exe')), config: fs.existsSync(world.configFile) })
      return 'д'
    }
    const result = await runCli(world, ['uninstall'], { deps: { stdin, readLine, fsp: busyNodeFsp(), pid: 7 } })
    assert.equal(result.code, 0, result.err)
    assert.deepEqual(seenAtPrompt, [{ calls: 0, program: true, config: true }], 'в момент вопроса ни одного вызова системы, всё на месте')
    assert.deepEqual(world.system.state.verbs, ['Query', 'QueryXml', 'Change/DISABLE', 'End', 'Delete'])
    assert.ok(!fs.existsSync(world.dataDir))
    assert.match(world.system.state.calls.at(-1).command, /cmd\.exe$/)
    // Отмена на вопросе (Ctrl+C) — ничего не удалено.
    const world2 = await makeWorld()
    try {
      assert.equal((await runCli(world2, ['install', '--root', world2.root, '--api-base', api.baseUrl, '--key-stdin'], { stdinText: `${KEY}\n` })).code, 0)
      world2.system.state.calls.length = 0
      const cancelled = await runCli(world2, ['uninstall'], { deps: { stdin: Object.assign(new PassThrough(), { isTTY: true }), readLine: async () => { throw new PromptCancelled() } } })
      assert.equal(cancelled.code, 1)
      assert.equal(world2.system.state.calls.length, 0)
      assert.ok(fs.existsSync(path.join(world2.installDir, 'node.exe')) && world2.system.state.exists)
    } finally {
      world2.cleanup()
    }
  })

  it('задачи нет: удаляется только программа', async () => {
    world.system.state.exists = false
    world.system.state.running = false
    const result = await runCli(world, ['uninstall'])
    assert.equal(result.code, 0, result.err)
    assert.match(result.out, /Задачи «ОСП — выгрузка заявок» нет/)
    assert.deepEqual(world.system.state.verbs, ['Query'])
    assert.ok(!fs.existsSync(world.installDir))
  })

  it('помощник убирает метку, только когда не осталось ни одного из занятых файлов', () => {
    const line = leftoversCommand({ pid: 1, left: ['a', 'b'], dest: 'd', label: 'метка' })
    assert.ok(line.endsWith('& del /f /q "a" "b" & if not exist "a" if not exist "b" (del /f /q "метка" & rmdir "d")'), line)
  })

  for (const [title, xml] of [['чужая обёртка', '<Task><Actions Context="Author"><Exec><Command>C:\\Python\\pythonw.exe</Command><Arguments>C:\\bot\\sync.py</Arguments></Exec></Actions></Task>'], ['действие не читается', null]]) {
    it(`задачу с тем же именем, но не этой программы (${title}), удаление не трогает и говорит об этом`, async () => {
      world.system.state.taskXml = xml
      const result = await runCli(world, ['uninstall'])
      assert.equal(result.code, 0, result.err)
      assert.deepEqual(world.system.state.verbs, ['Query', 'QueryXml'])
      assert.ok(world.system.state.exists)
      assert.match(result.out, /Задачу «ОСП — выгрузка заявок» не трогали/)
      assert.ok(!fs.existsSync(world.installDir))
    })
  }

  // Сайдкар этой копии включён в Antigravity: его описание и отметка «жив» заданной давности.
  function sidecarOf({ command = path.join(world.installDir, 'node.exe'), ageMs = 0 } = {}) {
    const dir = path.join(world.local, 'osp-ai-analysis')
    writeJson(path.join(world.env.USERPROFILE, '.gemini', 'config', 'sidecars', 'osp-ai-analysis', 'sidecar.json'), { command, args: [path.join(world.installDir, 'app', 'sidecar', 'main.js'), '--dir', dir] })
    writeJson(path.join(dir, 'alive.json'), { format: 1, at: new Date(Date.now() - ageMs).toISOString(), agentapi: true })
  }
  const console_ = (asked) => ({
    stdin: Object.assign(new PassThrough(), { isTTY: true }),
    readLine: async ({ prompt }) => { asked.push({ prompt, program: fs.existsSync(path.join(world.installDir, 'app')), verbs: world.system.state.verbs.length }); return '' },
  })

  it('сайдкар работает: до всякого удаления просит выключить его или закрыть Antigravity; без консоли — предупреждает', async () => {
    sidecarOf()
    const asked = []
    assert.equal((await runCli(world, ['uninstall'], { deps: console_(asked) })).code, 0)
    assert.equal(asked.length, 2)
    assert.match(asked[1].prompt, /выключите его в Antigravity или закройте приложение и нажмите Enter/)
    assert.deepEqual([asked[1].program, asked[1].verbs], [true, 0])

    assert.equal((await runCli(world, ['install', '--root', world.root, '--api-base', api.baseUrl, '--key-stdin'], { stdinText: `${KEY}\n` })).code, 0)
    sidecarOf()
    const quiet = await runCli(world, ['uninstall', '--yes'])
    assert.match(quiet.out, /Внимание: Сайдкар «ОСП — ИИ-анализ» работает.*выключите его в Antigravity/)
  })

  for (const [title, options] of [['отметка устарела', { ageMs: 10 * 60_000 }], ['сайдкар другой копии', { command: path.join('где-то', 'node.exe') }]]) {
    it(`сайдкар не мешает (${title}) — о нём не спрашивают`, async () => {
      sidecarOf(options)
      const asked = []
      const result = await runCli(world, ['uninstall'], { deps: console_(asked) })
      assert.equal(result.code, 0, result.err)
      assert.equal(asked.length, 1)
      assert.doesNotMatch(result.out, /выключите его в Antigravity/)
    })
  }

  it('программа выгрузки ещё держит архив: ждём остановки и только потом удаляем', async () => {
    const held = await holdArchiveLock(world.root)
    let calls = 0
    const sleep = async () => { calls++; if (calls >= 3) await held.release() }
    world.system.state.running = true
    const result = await runCli(world, ['uninstall'], { deps: { sleep } })
    assert.equal(result.code, 0, result.err)
    assert.ok(calls >= 3)
    assert.ok(!fs.existsSync(path.join(world.installDir, 'node.exe')))
  })
})

describe('Командная строка Windows: перезапуск с флагами сети', () => {
  let world
  beforeEach(async () => { world = await makeWorld() })
  afterEach(() => world.cleanup())

  const planCtx = (extra = {}) => ({ deps: {}, env: { PATH: 'x' }, execArgv: [], scriptPath: '/app/bin/doc-sync.js', ...extra })

  it('без --use-system-ca и --use-env-proxy программа запускает себя заново с ними и с переменными прокси', () => {
    const plan = relaunchPlan(planCtx(), { command: 'check', args: [], proxy: 'http://proxy.example.test:3128' })
    assert.deepEqual(plan.args, ['--use-system-ca', '--use-env-proxy', '/app/bin/doc-sync.js', 'check'])
    assert.equal(plan.env.OSP_DOC_SYNC_RELAUNCHED, '1')
    for (const [name, value] of Object.entries(proxyEnv({ proxy: 'http://proxy.example.test:3128' }))) assert.equal(plan.env[name], value)
    assert.deepEqual(relaunchPlan(planCtx({ execArgv: ['--use-system-ca'] }), { command: 'install', args: ['--key-stdin'], proxy: null }).args, ['--use-env-proxy', '--use-system-ca', '/app/bin/doc-sync.js', 'install', '--key-stdin'])
  })

  it('флаги уже есть, повторный запуск или отключение — перезапуска нет', () => {
    assert.equal(relaunchPlan(planCtx({ execArgv: ['--use-system-ca', '--use-env-proxy'] }), { command: 'check', args: [], proxy: null }), null)
    assert.equal(relaunchPlan(planCtx({ env: { OSP_DOC_SYNC_RELAUNCHED: '1' } }), { command: 'check', args: [], proxy: null }), null)
    assert.equal(relaunchPlan(planCtx({ deps: { relaunch: null } }), { command: 'check', args: [], proxy: null }), null)
  })

  it('команды проходят через перезапуск: код дочернего процесса возвращается; uninstall и ввод ключа в аргументах — без перезапуска', async () => {
    const seen = []
    const relaunch = async (plan) => { seen.push(plan); return 7 }
    fs.mkdirSync(world.dataDir, { recursive: true })
    fs.writeFileSync(world.configFile, JSON.stringify({ root: world.root, proxy: 'http://proxy.example.test:3128' }))
    const result = await runCli(world, ['check'], { deps: { execArgv: [], relaunch } })
    assert.equal(result.code, 7)
    assert.equal(seen.length, 1)
    assert.equal(seen[0].env.HTTPS_PROXY, 'http://proxy.example.test:3128', 'прокси берётся из config.json')
    const withOption = await runCli(world, ['install', '--proxy', 'http://other.example.test:8080'], { deps: { execArgv: [], relaunch } })
    assert.equal(withOption.code, 7)
    assert.equal(seen[1].env.HTTPS_PROXY, 'http://other.example.test:8080')
    assert.deepEqual(seen[1].args.slice(-3), ['install', '--proxy', 'http://other.example.test:8080'])
    const uninstall = await runCli(world, ['uninstall', '--yes'], { deps: { execArgv: [], relaunch } })
    assert.equal(uninstall.code, 0)
    assert.equal(seen.length, 2)
  })

  it('настоящий перезапуск: дочерний процесс получает аргументы и окружение, код выхода возвращается', async () => {
    const code = await defaultRelaunch({ execPath: process.execPath, args: ['-e', 'process.exit(process.env.OSP_DOC_SYNC_RELAUNCHED === "1" ? 5 : 9)'], env: { ...process.env, OSP_DOC_SYNC_RELAUNCHED: '1' } })
    assert.equal(code, 5)
  })

  it('настоящий main в отдельном процессе вне Windows: команды Windows отказывают с кодом 1', () => {
    for (const command of ['install', 'set-key', 'check', 'uninstall']) {
      const out = spawnSync(process.execPath, [BIN, command], { encoding: 'utf8' })
      assert.equal(out.status, 1, command)
      assert.match(out.stderr, /работает только в Windows/, command)
    }
    assert.equal(spawnSync(process.execPath, [BIN, 'install', KEY], { encoding: 'utf8' }).status, 2)
  })
})

describe('Параметры команд', () => {
  it('значения через пробел и знак равенства; флаги; лишнее отвергается', () => {
    assert.deepEqual(parseOptions('install', ['--root', 'D:\\архив', '--dir=C:\\prog', '--key-stdin']).options, { root: 'D:\\архив', dir: 'C:\\prog', 'key-stdin': true })
    assert.deepEqual(parseOptions('uninstall', ['--yes']).options, { yes: true })
    assert.deepEqual(parseOptions('check', []).options, {})
    assert.match(parseOptions('install', ['--root']).error, /нужно значение/)
    assert.match(parseOptions('install', ['--root', '--yes']).error, /нужно значение/)
    assert.match(parseOptions('check', ['--yes']).error, /не знает параметра --yes/)
    assert.match(parseOptions('install', ['lишний']).error, /Лишний аргумент/)
    assert.match(parseOptions('install', ['--key-stdin=1']).error, /не принимает значения/)
    assert.match(parseOptions('set-key', ['osp_abc']).error, /Ключ API в командной строке не принимается/)
  })
})

describe('Задача Планировщика: сценарий и шаблон', () => {
  it('апостроф в пути удваивается, $ и обратные кавычки не раскрываются (одинарные кавычки PowerShell)', () => {
    assert.equal(psQuote("C:\\O'Brien\\$x`y"), "'C:\\O''Brien\\$x`y'")
    // PowerShell считает кавычками и типографские апострофы U+2018…U+201B: без удвоения «’» оборвал бы строку.
    assert.equal(psQuote('C:\\Д\u2019Артаньян\\a\u2018b\u201ac\u201bd'), "'C:\\Д\u2019\u2019Артаньян\\a\u2018\u2018b\u201a\u201ac\u201b\u201bd'")
    assert.equal(taskScript({ nodeExe: 'C:\\Д\u2019А\\node.exe', appScript: 'a', configFile: 'b' }).includes("& 'C:\\Д\u2019\u2019А\\node.exe'"), true)
    const script = taskScript({ nodeExe: "C:\\a'b\\node.exe", appScript: 'C:\\a\\app\\bin\\doc-sync.js', configFile: 'C:\\d\\config.json' })
    assert.ok(script.includes("& 'C:\\a''b\\node.exe' --use-system-ca --use-env-proxy 'C:\\a\\app\\bin\\doc-sync.js' run; exit $LASTEXITCODE"))
    assert.ok(script.includes("$env:HTTPS_PROXY=$p;$env:HTTP_PROXY=$p;$env:NODE_USE_ENV_PROXY='1'"))
    assert.ok(!script.includes('"'))
    assert.equal(taskArguments(script), `-NoProfile -NonInteractive -WindowStyle Hidden -Command "${script}"`)
  })

  it('подстановки экранируются для XML; нет значения или лишняя метка — ошибка', () => {
    assert.equal(escapeXml(`<a href="x">&'</a>`), '&lt;a href=&quot;x&quot;&gt;&amp;&apos;&lt;/a&gt;')
    assert.equal(renderTaskXml('<A>{{USER}}</A>', { USER: 'D\\u & <v>' }), '<A>D\\u &amp; &lt;v&gt;</A>')
    assert.throws(() => renderTaskXml('<A>{{USER}}{{OTHER}}</A>', { USER: 'x' }), /нет значения для \{\{OTHER\}\}/)
    const template = fs.readFileSync(fileURLToPath(TASK_TEMPLATE_URL), 'utf8')
    const labels = new Set([...template.matchAll(/\{\{([A-Z_]+)\}\}/g)].map((m) => m[1]))
    assert.deepEqual([...labels].sort(), ['ARGUMENTS', 'COMMAND', 'USER'])
    const tree = parseXml(renderTaskXml(template, { USER: 'PC\\u', COMMAND: 'C:\\x\\powershell.exe', ARGUMENTS: '-Command "a & b"' }))
    assert.equal(textAt(tree.root, 'Actions/Exec/Arguments'), '-Command "a & b"')
  })

  it('файл для schtasks — UTF-16 LE с меткой порядка байтов и переводами строк CRLF', () => {
    const bytes = encodeTaskFile('<?xml version="1.0" encoding="UTF-16"?>\n<Task>Кириллица</Task>\n')
    assert.deepEqual([bytes[0], bytes[1]], [0xff, 0xfe])
    const text = bytes.subarray(2).toString('utf16le')
    assert.ok(text.includes('<Task>Кириллица</Task>'))
    assert.ok(!/[^\r]\n/.test(text))
  })

  it('путь с % и " отвергается: Планировщик раскрывает переменные в аргументах', () => {
    assert.match(unsafePathProblem('C:\\%TEMP%\\x'), /%/)
    assert.match(unsafePathProblem('C:\\a"b'), /"/)
    assert.equal(unsafePathProblem('C:\\Users\\Иванов\\AppData\\Local\\Programs\\osp-doc-sync'), null)
  })

  it('шаблон задачи — корректный XML со всеми узлами плана, п. 6.4', () => {
    const { root } = parseXml(fs.readFileSync(fileURLToPath(TASK_TEMPLATE_URL), 'utf8'))
    assert.equal(textAt(root, 'Settings/MultipleInstancesPolicy'), 'IgnoreNew')
    assert.equal(textAt(root, 'Settings/ExecutionTimeLimit'), 'PT0S')
    assert.equal(textAt(root, 'Principals/Principal/LogonType'), 'InteractiveToken')
    assert.equal(textAt(root, 'Triggers/LogonTrigger/Repetition/Interval'), 'PT15M')
  })
})

describe('Обёртки Windows: schtasks, консольный вывод, скрытый ввод', () => {
  const fakeChild = ({ stdout = '', stderr = '', code = 0, hang = false } = {}) => {
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.killed = false
    child.kill = () => { child.killed = true }
    if (!hang) {
      setImmediate(() => {
        if (stdout) child.stdout.write(stdout)
        if (stderr) child.stderr.write(stderr)
        child.emit('close', code)
      })
    }
    return child
  }

  it('планировщик: фиксированные аргументы, абсолютный путь schtasks.exe, без оболочки', async () => {
    const calls = []
    const scheduler = createTaskScheduler({ spawn: (command, args, options) => { calls.push({ command, args, options }); return fakeChild() }, env: { SystemRoot: 'D:\\Win' } })
    await scheduler.create('C:\\tmp\\task.xml')
    await scheduler.run()
    await scheduler.end()
    await scheduler.remove()
    const query = await scheduler.query()
    assert.equal(query.exists, true)
    assert.deepEqual(calls.map((c) => c.args), [
      ['/Create', '/XML', 'C:\\tmp\\task.xml', '/TN', TASK_NAME, '/F'], ['/Run', '/TN', TASK_NAME], ['/End', '/TN', TASK_NAME], ['/Delete', '/TN', TASK_NAME, '/F'], ['/Query', '/TN', TASK_NAME],
    ])
    assert.ok(calls.every((c) => c.command === 'D:\\Win\\System32\\schtasks.exe' && !c.options.shell && c.options.windowsHide === true))
  })

  it('«задачи нет» — ненулевой код без исключения; зависший процесс прерывается по таймауту; нет программы — понятная ошибка', async () => {
    const missing = createTaskScheduler({ spawn: () => fakeChild({ code: 1, stderr: 'ERROR' }) })
    assert.equal((await missing.query()).exists, false)
    const slow = []
    await assert.rejects(() => runProgram(() => { const c = fakeChild({ hang: true }); slow.push(c); return c }, 'C:\\x\\schtasks.exe', [], { timeoutMs: 20 }), /schtasks\.exe не ответил/)
    assert.equal(slow[0].killed, true)
    await assert.rejects(() => runProgram(() => { throw Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }) }, 'C:\\x\\schtasks.exe', []), /Не удалось запустить schtasks\.exe/)
  })

  it('вывод консоли: UTF-8 и OEM cp866 (русская Windows)', () => {
    assert.equal(decodeConsole(Buffer.from('ERROR: нет задачи', 'utf8')), 'ERROR: нет задачи')
    const cp866 = Buffer.from([0x8e, 0xe8, 0xa8, 0xa1, 0xaa, 0xa0]) // «Ошибка» в cp866
    assert.equal(decodeConsole(cp866), 'Ошибка')
  })

  // Поддельная консоль: поток событий data; setRawMode запоминает вызовы.
  const fakeTty = () => {
    const stdin = new EventEmitter()
    Object.assign(stdin, { isTTY: true, rawModes: [], setEncoding() {}, resume() {}, pause() {}, setRawMode(value) { this.rawModes.push(value) } })
    const stdout = { text: '', write(chunk) { this.text += chunk; return true } }
    return { stdin, stdout }
  }

  it('скрытый ввод: на экране только звёздочки, Backspace стирает, Enter завершает, сырой режим снимается', async () => {
    const { stdin, stdout } = fakeTty()
    const promise = readHidden({ stdin, stdout, prompt: 'Ключ: ' })
    stdin.emit('data', 'osp_Sec')
    stdin.emit('data', 'ret_Key\x7fZ\x1b[A9')
    stdin.emit('data', '\r')
    assert.equal(await promise, 'osp_Secret_KeZ9')
    assert.match(stdout.text, /^Ключ: \*+\x08 \x08\*+\n$/)
    assert.ok(!stdout.text.includes('osp_') && !stdout.text.includes('Secret'))
    assert.deepEqual(stdin.rawModes, [true, false])
    assert.equal(stdin.listenerCount('data'), 0)
  })

  it('вставка ключа с переводом строки одним куском; лишнее после Enter отбрасывается', async () => {
    const { stdin, stdout } = fakeTty()
    const promise = readHidden({ stdin, stdout })
    stdin.emit('data', 'osp_Pasted_Key_123\r\nлишнее')
    assert.equal(await promise, 'osp_Pasted_Key_123')
  })

  it('Ctrl+C и конец ввода — отмена, сырой режим снимается', async () => {
    for (const trigger of [(stdin) => stdin.emit('data', 'abc\x03'), (stdin) => stdin.emit('end')]) {
      const { stdin, stdout } = fakeTty()
      const promise = readHidden({ stdin, stdout })
      trigger(stdin)
      await assert.rejects(promise, PromptCancelled)
      assert.deepEqual(stdin.rawModes, [true, false])
    }
  })

  it('без консоли (канал) скрытый ввод невозможен: подсказка про --key-stdin', async () => {
    await assert.rejects(() => readHidden({ stdin: Readable.from(['x']), stdout: { write() {} } }), /--key-stdin/)
  })

  it('обычная строка: пробелы срезаются; ключ из stdin — первая непустая строка', async () => {
    const { stdin, stdout } = fakeTty()
    const promise = readLine({ stdin, stdout, prompt: 'Папка: ' })
    stdin.emit('data', '  D:\\архив  \r\n')
    assert.equal(await promise, 'D:\\архив')
    assert.equal(await readFirstLine(Readable.from(['\n', `  ${KEY}  \r\n`, 'второе\n'])), KEY)
    assert.equal(await readFirstLine(Readable.from([KEY])), KEY)
    assert.equal(await readFirstLine(Readable.from([])), null)
  })
})

describe('Файлы запуска .cmd', () => {
  const dir = path.join(CLIENT_DIR, 'windows')
  const expected = {
    'Установить.cmd': 'install', 'Состояние.cmd': 'status', 'Сменить ключ.cmd': 'set-key', 'Проверка.cmd': 'check',
    'ИИ-анализ.cmd': 'analysis-setup', 'ИИ-анализ — проверка.cmd': 'analysis-check',
  }

  it('состав, ASCII-содержимое, CRLF, кодовая страница 65001, запуск node.exe рядом с app, pause', () => {
    assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.cmd')).sort(), Object.keys(expected).sort())
    for (const [name, command] of Object.entries(expected)) {
      const bytes = fs.readFileSync(path.join(dir, name))
      assert.ok(bytes.every((b) => b < 0x80), `${name}: только ASCII`)
      const text = bytes.toString('ascii')
      assert.ok(!/[^\r]\n/.test(text), `${name}: переводы строк CRLF`)
      const lines = text.split('\r\n').filter(Boolean)
      assert.equal(lines[0], '@echo off')
      assert.equal(lines[1], 'chcp 65001 >nul')
      assert.equal(lines[2], `"%~dp0node.exe" "%~dp0app\\bin\\doc-sync.js" ${command} %*`)
      assert.equal(lines.at(-1), 'pause')
    }
  })
})

describe('Удаление: только своё в помеченной папке', () => {
  let api
  let world
  beforeEach(async () => {
    api = await startFakeApi({ keys: [KEY] })
    world = await makeWorld()
    assert.equal((await runCli(world, ['install', '--root', world.root, '--api-base', api.baseUrl, '--key-stdin'], { stdinText: `${KEY}\n` })).code, 0)
  })
  afterEach(async () => {
    await api.close()
    world.cleanup()
  })

  it('чужая app (другое имя в package.json), чужой .cmd и чужие файлы в помеченной папке целы, известные установщику имена удалены', async () => {
    // Своя app заменена чужой: в package.json другое имя.
    fs.rmSync(path.join(world.installDir, 'app'), { recursive: true })
    fs.mkdirSync(path.join(world.installDir, 'app'))
    fs.writeFileSync(path.join(world.installDir, 'app', 'package.json'), JSON.stringify({ name: 'чужая-программа' }))
    fs.writeFileSync(path.join(world.installDir, 'Мой скрипт.cmd'), '@echo off\r\n')
    fs.writeFileSync(path.join(world.installDir, 'readme.txt'), 'заметка')
    const result = await runCli(world, ['uninstall', '--yes'])
    assert.equal(result.code, 0, result.err)
    assert.ok(fs.existsSync(path.join(world.installDir, 'app', 'package.json')), 'чужая app цела')
    assert.ok(fs.existsSync(path.join(world.installDir, 'Мой скрипт.cmd')) && fs.existsSync(path.join(world.installDir, 'readme.txt')))
    for (const name of ['node.exe', 'Установить.cmd', 'Состояние.cmd', 'Сменить ключ.cmd', 'Проверка.cmd']) assert.ok(!fs.existsSync(path.join(world.installDir, name)), name)
  })

  it('своя app удаляется только при name = osp-doc-sync в app/package.json', async () => {
    assert.equal(JSON.parse(fs.readFileSync(path.join(world.installDir, 'app', 'package.json'), 'utf8')).name, 'osp-doc-sync')
    const result = await runCli(world, ['uninstall', '--yes'])
    assert.equal(result.code, 0, result.err)
    assert.ok(!fs.existsSync(world.installDir), 'пустая помеченная папка удалена целиком')
  })

  it('папка без метки установщика (--dir) не трогается совсем: ни node.exe, ни app, ни .cmd', async () => {
    const foreign = path.join(world.base, 'Чужая папка')
    fs.mkdirSync(path.join(foreign, 'app'), { recursive: true })
    fs.writeFileSync(path.join(foreign, 'app', 'package.json'), JSON.stringify({ name: 'osp-doc-sync' }))
    fs.writeFileSync(path.join(foreign, 'node.exe'), 'чужой')
    fs.writeFileSync(path.join(foreign, 'Установить.cmd'), 'чужой')
    const result = await runCli(world, ['uninstall', '--yes', '--dir', foreign])
    assert.equal(result.code, 0, result.err)
    assert.match(result.out, /нет метки установщика \(osp-doc-sync\.install\): программа не удаляется/)
    assert.deepEqual(fs.readdirSync(foreign).sort(), ['app', 'node.exe', 'Установить.cmd'])
    assert.equal(fs.readFileSync(path.join(foreign, 'node.exe'), 'utf8'), 'чужой')
  })
})

describe('Остановка программы: канал замка и запасной путь', () => {
  let api
  let world
  let holders
  const realSleep = () => new Promise((resolve) => setImmediate(resolve))
  const pidOf = () => 4242

  // Установленная программа; «процесс выгрузки» с номером 4242 (его путь известен подделке; onKill снимает замок).
  const setup = async ({ respond = true, onStop = null, killFails = false, imagePath = null } = {}) => {
    world = await makeWorld({ system: { killFails, onKill: () => holders.at(-1)?.release() } })
    assert.equal((await runCli(world, ['install', '--root', world.root, '--api-base', api.baseUrl, '--key-stdin'], { stdinText: `${KEY}\n` })).code, 0)
    world.system.state.processes[pidOf()] = imagePath ?? path.join(world.installDir, 'node.exe')
    holders.push(await holdStopChannel(world, { respond, onStop }))
    world.system.state.verbs.length = 0
    world.source = await makeSource(world.base, { name: 'src2', nodeBytes: Buffer.from('MZ v2'), mark: 'v2' })
    return world
  }
  const update = (extra = {}) => runCli(world, ['install'], { deps: { sleep: realSleep, ...extra } })

  beforeEach(async () => {
    api = await startFakeApi({ keys: [KEY, NEW_KEY] })
    holders = []
  })
  afterEach(async () => {
    for (const holder of holders) if (!holder.released) await holder.release()
    await api.close()
    world?.cleanup()
  })

  it('/End не отпустил замок: программе посылается stop по каналу, замок освобождается, обновление идёт дальше; taskkill не нужен', async () => {
    await setup()
    const result = await update()
    assert.equal(result.code, 0, result.err + result.out)
    assert.equal(holders[0].stops, 1, 'команда stop получена ровно один раз')
    assert.match(result.out, /посылаю ей команду остановки/)
    assert.deepEqual(world.system.state.killed, [])
    assert.deepEqual(world.system.state.verbs, ['Query', 'QueryXml', 'Change/DISABLE', 'End', 'Create', 'Run'])
    assert.equal(fs.readFileSync(path.join(world.installDir, 'app', 'lib', 'mark.txt'), 'utf8'), 'v2')
  })

  it('программа не ответила на stop (старая версия): запасной путь — номер из status.json, проверка пути файла, taskkill /PID /T /F', async () => {
    await setup({ respond: false })
    fs.writeFileSync(path.join(world.dataDir, 'status.json'), JSON.stringify({ pid: pidOf(), state: 'idle' }))
    const result = await update()
    assert.equal(result.code, 0, result.err + result.out)
    assert.deepEqual(world.system.state.imageQueries, [pidOf()], 'путь файла процесса проверен')
    const powershell = world.system.state.powershell.find((c) => c.input.trim() === String(pidOf()))
    assert.equal(powershell.args.length, 4, 'неизменный сценарий, номер — через stdin')
    const kill = world.system.state.calls.find((c) => /taskkill\.exe$/i.test(c.command))
    assert.equal(kill.command, 'C:\\Windows\\System32\\taskkill.exe')
    assert.deepEqual(kill.args, ['/PID', '4242', '/T', '/F'])
    assert.match(result.out, /Завершаю процесс программы \(4242\) принудительно/)
    assert.equal(fs.readFileSync(path.join(world.installDir, 'app', 'lib', 'mark.txt'), 'utf8'), 'v2')
  })

  it('программа ответила номером, но не вышла: запасной путь берёт номер из ответа канала, status.json не нужен', async () => {
    await setup({ onStop: () => {} })
    const result = await update()
    assert.equal(result.code, 0, result.err + result.out)
    assert.equal(holders[0].stops, 1)
    assert.deepEqual(world.system.state.killed, [4242])
  })

  it('номер принадлежит чужому процессу (другой путь файла): не убивается, обновление отменено, задача включена и запущена снова', async () => {
    await setup({ respond: false, imagePath: 'C:\\Program Files\\Другая\\node.exe' })
    fs.writeFileSync(path.join(world.dataDir, 'status.json'), JSON.stringify({ pid: pidOf() }))
    const result = await update()
    assert.equal(result.code, 1)
    assert.match(result.out, /Процесс 4242 не похож на программу выгрузки/)
    assert.match(result.err, /Программа не остановилась/)
    assert.deepEqual(world.system.state.killed, [])
    assert.deepEqual(world.system.state.verbs, ['Query', 'QueryXml', 'Change/DISABLE', 'End', 'Change/ENABLE', 'Run'])
    assert.equal(fs.readFileSync(path.join(world.installDir, 'app', 'lib', 'mark.txt'), 'utf8'), 'v1')
  })

  it('taskkill не сработал: ошибка, ничего не заменено', async () => {
    await setup({ respond: false, killFails: true })
    fs.writeFileSync(path.join(world.dataDir, 'status.json'), JSON.stringify({ pid: pidOf() }))
    const result = await update()
    assert.equal(result.code, 1)
    assert.deepEqual(world.system.state.killed, [4242])
    assert.equal(fs.readFileSync(path.join(world.installDir, 'app', 'lib', 'mark.txt'), 'utf8'), 'v1')
  })

  it('сама команда установки не убивает свой процесс, даже если номер из status.json — её собственный', async () => {
    await setup({ respond: false })
    fs.writeFileSync(path.join(world.dataDir, 'status.json'), JSON.stringify({ pid: 777 }))
    world.system.state.processes[777] = path.join(world.installDir, 'node.exe')
    const result = await update({ pid: 777 })
    assert.equal(result.code, 1)
    assert.deepEqual(world.system.state.killed, [])
    assert.deepEqual(world.system.state.imageQueries, [])
  })

  it('set-key: остановить программу не удалось — ошибка говорит, что новый ключ уже сохранён; задача возвращена в работу', async () => {
    await setup({ respond: false })
    const before = fs.readFileSync(world.keyFile)
    const result = await runCli(world, ['set-key', '--key-stdin'], { stdinText: `${NEW_KEY}\n`, deps: { sleep: realSleep } })
    assert.equal(result.code, 1)
    assert.match(result.err, /Новый ключ уже сохранён, но программу перезапустить не удалось/)
    assert.match(result.err, /Прежний ключ на портале пока не отзывайте/)
    assert.notDeepEqual(fs.readFileSync(world.keyFile), before, 'ключ действительно сохранён')
    assert.deepEqual(world.system.state.verbs, ['Query', 'QueryXml', 'Change/DISABLE', 'End', 'Change/ENABLE', 'Run'])
  })

  it('set-key через канал: задача отключена, остановлена по stop, включена и запущена', async () => {
    await setup()
    const result = await runCli(world, ['set-key', '--key-stdin'], { stdinText: `${NEW_KEY}\n`, deps: { sleep: realSleep } })
    assert.equal(result.code, 0, result.err)
    assert.equal(holders[0].stops, 1)
    assert.deepEqual(world.system.state.verbs, ['Query', 'QueryXml', 'Change/DISABLE', 'End', 'Change/ENABLE', 'Run'])
  })

  it('uninstall через канал: программа остановлена командой stop до удаления задачи и файлов', async () => {
    await setup()
    const result = await runCli(world, ['uninstall', '--yes'], { deps: { sleep: realSleep } })
    assert.equal(result.code, 0, result.err)
    assert.equal(holders[0].stops, 1)
    assert.deepEqual(world.system.state.verbs, ['Query', 'QueryXml', 'Change/DISABLE', 'End', 'Delete'])
    assert.ok(!fs.existsSync(world.installDir))
  })

  it('restart: отключить, остановить, включить и запустить; без задачи — понятная ошибка', async () => {
    await setup()
    const result = await runCli(world, ['restart'], { deps: { sleep: realSleep } })
    assert.equal(result.code, 0, result.err)
    assert.match(result.out, /Задача перезапущена: настройки \(в том числе proxy\) прочитаны заново/)
    assert.equal(holders[0].stops, 1)
    assert.deepEqual(world.system.state.verbs, ['Query', 'QueryXml', 'Change/DISABLE', 'End', 'Change/ENABLE', 'Run'])
    world.system.state.exists = false
    const none = await runCli(world, ['restart'], { deps: { sleep: realSleep } })
    assert.equal(none.code, 1)
    assert.match(none.err, /Задачи «ОСП — выгрузка заявок» нет/)
  })
})
