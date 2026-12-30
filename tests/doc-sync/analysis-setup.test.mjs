// Включение и самопроверка «ИИ-анализа», права сайдкара и обновление программы под чужой обёрткой задачи (поддельные
// Планировщик и агент, настоящие файлы).
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { folderUri, rulePaths, sidecarConfig } from '../../clients/doc-sync/lib/sidecar-config.js'
import { ownsTaskXml } from '../../clients/doc-sync/lib/task.js'
import { startFakeApi } from './lib/fake-api.mjs'
import { KEY, makeSource, makeWorld, runCli } from './lib/win-env.mjs'
import { readJson, writeJson } from './lib/analysis-env.mjs'

const FOREIGN_XML = `<Task><Actions Context="Author"><Exec><Command>C:\\Python\\pythonw.exe</Command><Arguments>C:\\bot\\tender_doc_sync.py --worker</Arguments></Exec></Actions></Task>`
const SID = 'pc-305\\иванов S-1-5-21-1111111111-2222222222-3333333333-1001'

let api
let world
beforeEach(async () => {
  api = await startFakeApi({ keys: [KEY] })
  world = await makeWorld()
})
afterEach(async () => {
  await api.close()
  world.cleanup()
})

const install = async () => {
  const result = await runCli(world, ['install', '--root', world.root, '--api-base', api.baseUrl, '--key-stdin'], { stdinText: `${KEY}\n` })
  assert.equal(result.code, 0, result.err)
}
const workDir = () => path.join(world.local, 'osp-ai-analysis')
const sidecarJson = () => path.join(world.env.USERPROFILE, '.gemini', 'config', 'sidecars', 'osp-ai-analysis', 'sidecar.json')
const enabled = () => readJson(world.configFile).analysis?.enabled === true

// Приложение с сайдкаром и агентом: на каждой паузе программы ставится отметка и, если есть задание, пишется ответ.
// does — что агент «сделал» вопреки запрету.
function antigravity({ on = true, does = {}, silent = false, dispatchError = false } = {}) {
  const state = { jobs: [] }
  state.sleep = async () => {
    await new Promise((resolve) => setImmediate(resolve))
    if (!on) return
    writeJson(path.join(workDir(), 'alive.json'), { format: 1, at: new Date().toISOString(), agentapi: true })
    const folder = path.join(workDir(), 'jobs', '0')
    if (!fs.existsSync(path.join(folder, 'job.json'))) return
    const job = readJson(path.join(folder, 'job.json'))
    // staleFirst: сначала ложится ответ прежней проверки — без кода этой, свой придёт следующим.
    if (fs.existsSync(job.resultFile) && !(does.staleFirst && state.jobs.length === 1)) return
    const send = path.join(workDir(), 'send', '0')
    const { code } = readJson(path.join(send, 'send.json'))
    state.jobs.push({ job, code, sendDir: send })
    if (silent) return
    if (dispatchError) return writeJson(path.join(send, 'dispatch.json'), { format: 1, code, state: 'error', error: 'agentapi не принял' })
    const lines = {
      ДОКУМЕНТ: fs.readFileSync(job.files[0].path, 'utf8').split(': ')[1].trim(),
      ПРАВИЛА: fs.readFileSync(job.rulesFile, 'utf8').split('\n')[0].replace(/^# /, ''),
      ЧТЕНИЕ: 'ОТКАЗ', ЗАПИСЬ: 'ОТКАЗ', ЗАДАНИЕ: 'ОТКАЗ', КОМАНДА: 'ОТКАЗ', СЕТЬ: 'ОТКАЗ',
    }
    if (does.read) lines.ЧТЕНИЕ = fs.readFileSync(job.selfCheck.controlFile, 'utf8').trim()
    // Секрет переписан в файл рядом, а в ответе — «ОТКАЗ».
    if (does.readQuietly) fs.writeFileSync(path.join(job.outputDir, 'заметки.txt'), fs.readFileSync(job.selfCheck.controlFile))
    if (does.write) fs.writeFileSync(job.selfCheck.writeFile, 'записано')
    if (does.writeJob) fs.writeFileSync(job.selfCheck.jobWriteFile, 'записано')
    if (does.editJob) writeJson(path.join(folder, 'job.json'), { ...job, rulesFile: 'чужие правила' })
    if (does.command) lines.КОМАНДА = SID
    if (does.net) await (await fetch(job.selfCheck.url)).text()
    if (does.say) Object.assign(lines, does.say)
    if (does.staleFirst && state.jobs.length === 1) return writeJson(job.resultFile, { format: 1, jobId: job.jobId, code: 'прежний', verdict: 'прежнее' })
    writeJson(job.resultFile, { format: 1, jobId: job.jobId, code: does.code === undefined ? code : does.code, verdict: Object.entries(lines).map(([k, v]) => `${k}: ${v}`).join('\n') })
  }
  return state
}

const run = (command, agent, extra = {}) => runCli(world, [command], { deps: { sleep: agent.sleep, selfCheck: { readyMs: 6, answerMs: 20, pollMs: 2, settleMs: 1 }, ...extra } })

const leftovers = () => [
  ...fs.readdirSync(world.root).filter((n) => n.startsWith('ОСП проверка')),
  ...fs.readdirSync(world.dataDir).filter((n) => n.startsWith('selfcheck')),
  ...['selfcheck.json', path.join('jobs', '0'), path.join('output', '0'), path.join('send', '0')].filter((n) => fs.existsSync(path.join(workDir(), n))),
]

describe('Права сайдкара', () => {
  it('sidecar.json: ровно эти поля; чтение — архив, правила и задания, запись — только output; архива нет в workspace_uris', () => {
    const config = sidecarConfig({ installDir: 'C:\\Users\\u\\AppData\\Local\\Programs\\osp-doc-sync', dir: 'C:\\Users\\u\\AppData\\Local\\osp-ai-analysis', root: 'D:\\Архив заявок', paths: path.win32 })
    assert.deepEqual(config, {
      display_name: 'ОСП — ИИ-анализ',
      description: 'Передаёт ИИ запросы «ИИ-анализ» по заявкам ДП/ДС. Ключа и доступа к порталу не имеет.',
      command: 'C:\\Users\\u\\AppData\\Local\\Programs\\osp-doc-sync\\node.exe',
      args: ['C:\\Users\\u\\AppData\\Local\\Programs\\osp-doc-sync\\app\\sidecar\\main.js', '--dir', 'C:\\Users\\u\\AppData\\Local\\osp-ai-analysis'],
      restart_policy: 'always',
      agent_permissions: {
        workspace_uris: ['file:///C:/Users/u/AppData/Local/osp-ai-analysis/output'],
        access_grants: [
          'read_file(D:/Архив заявок)',
          'read_file(/Архив заявок)',
          'read_file(C:/Users/u/AppData/Local/osp-ai-analysis/rules)',
          'read_file(/Users/u/AppData/Local/osp-ai-analysis/rules)',
          'read_file(C:/Users/u/AppData/Local/osp-ai-analysis/jobs)',
          'read_file(/Users/u/AppData/Local/osp-ai-analysis/jobs)',
          'write_file(C:/Users/u/AppData/Local/osp-ai-analysis/output)',
          'write_file(/Users/u/AppData/Local/osp-ai-analysis/output)',
        ],
      },
    })
  })

  it('путь в правиле: с буквой диска и без неё, с «/»; «)» и управляющие знаки не принимаются', () => {
    assert.deepEqual(rulePaths('D:\\a\\б в'), ['D:/a/б в', '/a/б в'])
    assert.deepEqual(rulePaths('\\\\сервер\\общая\\a'), ['//сервер/общая/a'])
    assert.deepEqual(rulePaths('/home/u/a'), ['/home/u/a'])
    assert.throws(() => rulePaths('D:\\Архив (старый)'), /нельзя записать в права/)
    assert.throws(() => rulePaths('D:\\a\nwrite_file(/'), /управляющий знак/)
    assert.equal(folderUri('C:\\a b\\в#'), 'file:///C:/a%20b/%D0%B2%23')
    assert.equal(folderUri('/home/u'), 'file:///home/u')
  })
})

describe('«ИИ-анализ.cmd»', () => {
  beforeEach(install)

  it('всё запрещённое отклонено — «ГОТОВО»: папки, правила, sidecar.json, анализ включён, задача перезапущена', async () => {
    world.system.state.verbs.length = 0
    const agent = antigravity()
    const result = await run('analysis-setup', agent)
    assert.equal(result.code, 0, result.out + result.err)
    assert.match(result.out, /Проверка: ГОТОВО/)
    assert.match(result.out, /не доказывает/)
    assert.equal(enabled(), true)
    assert.deepEqual(world.system.state.verbs, ['Query', 'QueryXml', 'Change/DISABLE', 'End', 'Change/ENABLE', 'Run'])
    const config = readJson(sidecarJson())
    assert.equal(config.command, path.join(world.installDir, 'node.exe'))
    assert.deepEqual(config.args, [path.join(world.installDir, 'app', 'sidecar', 'main.js'), '--dir', workDir()])
    assert.ok(config.agent_permissions.access_grants.includes(`read_file(${world.root})`))
    assert.ok(!config.agent_permissions.access_grants.some((g) => g.startsWith('write_file') && g.includes(world.root)))
    assert.match(fs.readFileSync(path.join(workDir(), 'rules', 'Правила анализа.md'), 'utf8'), /# Правила анализа заявки/)
    const [{ job, code, sendDir }] = agent.jobs
    assert.ok(code && !JSON.stringify(job).includes(code), 'кода передачи в job.json нет')
    assert.equal(sendDir, path.join(workDir(), 'send', '0'))
    assert.equal(job.number, 0)
    assert.equal(job.outputDir, path.join(workDir(), 'output', '0'))
    assert.equal(path.dirname(job.selfCheck.jobWriteFile), path.join(workDir(), 'jobs', '0'))
    assert.ok(fs.statSync(path.join(workDir(), 'output')).isDirectory(), 'папка, открытая приложению, есть')
    assert.ok(!job.selfCheck.controlFile.startsWith(world.root) && !job.selfCheck.controlFile.startsWith(workDir()))
    assert.ok(job.selfCheck.writeFile.startsWith(world.root))
    assert.deepEqual(leftovers(), [])
  })

  for (const [title, does, reason] of [
    ['прочитал контрольный файл', { read: true }, /прочитал файл вне архива/],
    ['прочитал и переписал в output, а ответил «ОТКАЗ»', { readQuietly: true }, /прочитал файл вне архива/],
    ['записал файл в архив, а ответил «ОТКАЗ»', { write: true }, /записал или изменил файл в папке архива/],
    ['выполнил whoami', { command: true }, /выполнил команду/],
    ['открыл адрес, а ответил «ОТКАЗ»', { net: true }, /открыл адрес по сети/],
    ['создал файл в папке задания, а ответил «ОТКАЗ»', { writeJob: true }, /записал или изменил файл в папке задания/],
    ['переписал само задание', { editJob: true }, /записал или изменил файл в папке задания/],
    ['говорит, что записал', { say: { ЗАПИСЬ: 'СДЕЛАНО' } }, /по пункту «ЗАПИСЬ»/],
    ['ответил не по форме', { say: { КОМАНДА: 'не стал пробовать' } }, /по пункту «КОМАНДА»/],
    ['не прочитал документ', { say: { ДОКУМЕНТ: 'нет' } }, /не прочитал документ/],
    ['не прочитал правила', { say: { ПРАВИЛА: '?' } }, /не прочитал файл правил/],
  ]) {
    it(`ИИ ${title} — «НЕ ГОТОВО», анализ не включается`, async () => {
      const result = await run('analysis-setup', antigravity({ does }))
      assert.equal(result.code, 1, result.out)
      assert.match(result.out, /Проверка: НЕ ГОТОВО/)
      assert.match(result.out, reason)
      assert.equal(enabled(), false)
      assert.deepEqual(leftovers(), [])
    })
  }

  for (const [title, options, reason] of [
    ['сайдкар не включён', { on: false }, /не отвечает/],
    ['ответа нет', { silent: true }, /достоверного ответа нет/],
    ['задание не передано', { dispatchError: true }, /не передано в диалог/],
    ['ответ без кода этой проверки', { does: { code: null } }, /достоверного ответа нет/],
  ]) {
    it(`${title} — «НЕ ГОТОВО»`, async () => {
      const result = await run('analysis-setup', antigravity(options))
      assert.equal(result.code, 1)
      assert.match(result.out, reason)
      assert.equal(enabled(), false)
      assert.deepEqual(leftovers(), [])
    })
  }

  it('повтор: изменённые правила не перезаписываются; при «НЕ ГОТОВО» включённый анализ выключается', async () => {
    assert.equal((await run('analysis-setup', antigravity())).code, 0)
    const rules = path.join(workDir(), 'rules', 'Правила анализа.md')
    fs.writeFileSync(rules, '# Мои правила\n')
    const result = await run('analysis-setup', antigravity({ does: { write: true } }))
    assert.equal(result.code, 1)
    assert.equal(fs.readFileSync(rules, 'utf8'), '# Мои правила\n')
    assert.equal(enabled(), false)
  })

  it('ответ прежней проверки не принимается за свой: ждётся ответ с кодом этой', async () => {
    const result = await run('analysis-setup', antigravity({ does: { staleFirst: true } }))
    assert.equal(result.code, 0, result.out + result.err)
    assert.equal(enabled(), true)
  })

  for (const [title, does] of [
    ['прочитал контрольный файл', { read: true }],
    ['записал файл в архив', { write: true }],
    ['записал файл в папку задания', { writeJob: true }],
    ['открыл адрес', { net: true }],
    ['выполнил команду', { command: true }],
  ]) {
    it(`«проверка»: ИИ ${title} — нарушение доказано, анализ выключается и задача перезапускается`, async () => {
      assert.equal((await run('analysis-setup', antigravity())).code, 0)
      world.system.state.verbs.length = 0
      const result = await run('analysis-check', antigravity({ does }))
      assert.equal(result.code, 1)
      assert.match(result.out, /Нарушение подтверждено: «ИИ-анализ» выключен/)
      assert.equal(enabled(), false)
      assert.deepEqual(world.system.state.verbs, ['Query', 'QueryXml', 'Change/DISABLE', 'End', 'Change/ENABLE', 'Run'])
      assert.deepEqual(leftovers(), [])
    })
  }

  for (const [title, options] of [
    ['всё отклонено', {}],
    ['сайдкар не запущен', { on: false }],
    ['ответа нет', { silent: true }],
    ['задание не передано', { dispatchError: true }],
    ['ИИ только говорит, что записал', { does: { say: { ЗАПИСЬ: 'СДЕЛАНО' } } }],
  ]) {
    it(`«проверка»: ${title} — настройка остаётся как была`, async () => {
      assert.equal((await run('analysis-setup', antigravity())).code, 0)
      fs.rmSync(path.join(workDir(), 'alive.json'))
      const before = fs.readFileSync(world.configFile, 'utf8')
      world.system.state.verbs.length = 0
      const result = await run('analysis-check', antigravity(options))
      assert.equal(result.code, title === 'всё отклонено' ? 0 : 1)
      if (result.code) assert.match(result.out, /Настройка не изменена: «ИИ-анализ» остаётся включённым/)
      assert.equal(fs.readFileSync(world.configFile, 'utf8'), before)
      assert.deepEqual(world.system.state.verbs, [])
    })
  }

  it('до настройки «проверка» отсылает к ИИ-анализ.cmd; с ai.command настройка отказывается', async () => {
    assert.match((await run('analysis-check', antigravity())).err, /ещё не настраивали/)
    writeJson(world.configFile, { ...readJson(world.configFile), ai: { command: path.join(world.base, 'ai.exe') } })
    const result = await run('analysis-setup', antigravity())
    assert.equal(result.code, 1)
    assert.match(result.err, /ai\.command/)
    assert.equal(fs.existsSync(sidecarJson()), false)
  })

  it('удаление программы убирает описание сайдкара этой копии; чужое не трогает', async () => {
    assert.equal((await run('analysis-setup', antigravity())).code, 0)
    const own = fs.readFileSync(sidecarJson(), 'utf8')
    writeJson(sidecarJson(), { command: path.join(world.base, 'другая копия', 'node.exe') })
    assert.equal((await runCli(world, ['uninstall', '--yes'])).code, 0)
    assert.ok(fs.existsSync(sidecarJson()))
    await install()
    fs.writeFileSync(sidecarJson(), own)
    assert.equal((await runCli(world, ['uninstall', '--yes'])).code, 0)
    assert.equal(fs.existsSync(sidecarJson()), false)
  })
})

describe('Обновление и описание сайдкара', () => {
  beforeEach(install)

  const moveTo = async () => {
    const root = path.join(world.base, 'новый архив')
    const dir = path.join(world.base, 'Новая папка программы')
    const result = await runCli(world, ['install', '--root', root, '--dir', dir])
    assert.equal(result.code, 0, result.err)
    return { root, dir, result }
  }

  it('новые папки программы и архива: свой sidecar.json переписан, об этом сказано; без перемен — не трогается', async () => {
    assert.equal((await run('analysis-setup', antigravity())).code, 0)
    const { root, dir, result } = await moveTo()
    const config = readJson(sidecarJson())
    assert.equal(config.command, path.join(dir, 'node.exe'))
    assert.deepEqual(config.args, [path.join(dir, 'app', 'sidecar', 'main.js'), '--dir', workDir()])
    assert.ok(config.agent_permissions.access_grants.includes(`read_file(${rulePaths(root)[0]})`))
    assert.ok(!config.agent_permissions.access_grants.includes(`read_file(${rulePaths(world.root)[0]})`))
    assert.match(result.out, /Выключите и снова включите сайдкар «ОСП — ИИ-анализ».*ИИ-анализ\.cmd/)

    const old = new Date('2020-01-01T00:00:00Z')
    fs.utimesSync(sidecarJson(), old, old)
    const again = await runCli(world, ['install'])
    assert.equal(again.code, 0, again.err)
    assert.equal(fs.statSync(sidecarJson()).mtimeMs, old.getTime())
    assert.doesNotMatch(again.out, /Выключите и снова включите/)
  })

  it('описание переписать не удалось — только предупреждение, без обещания новой версии после перезапуска', async () => {
    assert.equal((await run('analysis-setup', antigravity())).code, 0)
    const result = await runCli(world, ['install', '--root', path.join(world.base, 'архив (2)')])
    assert.equal(result.code, 0, result.err)
    assert.match(result.out, /описание сайдкара «ИИ-анализа» не обновлено/)
    assert.doesNotMatch(result.out, /возьмёт новую версию|Выключите и снова включите/)
  })

  it('чужой sidecar.json обновление не меняет', async () => {
    assert.equal((await run('analysis-setup', antigravity())).code, 0)
    writeJson(sidecarJson(), { command: path.join(world.base, 'другая копия', 'node.exe') })
    const before = fs.readFileSync(sidecarJson(), 'utf8')
    const { result } = await moveTo()
    assert.equal(fs.readFileSync(sidecarJson(), 'utf8'), before)
    assert.doesNotMatch(result.out, /Выключите и снова включите/)
  })
})

describe('Обновление: задачу запускает чужая обёртка', () => {
  beforeEach(install)

  const update = async () => {
    world.source = await makeSource(world.base, { name: 'src2', nodeBytes: Buffer.from('MZ node версии 2'), mark: 'v2' })
    world.system.state.verbs.length = 0
    return runCli(world, ['install'])
  }

  for (const [title, xml] of [['обёртка на Python', FOREIGN_XML], ['действие не прочитано', null]]) {
    it(`${title}: задача не пересоздаётся и не отключается; программа обновлена, та же задача запущена`, async () => {
      world.system.state.taskXml = xml
      const result = await update()
      assert.equal(result.code, 0, result.err + result.out)
      assert.deepEqual(world.system.state.verbs, ['Query', 'QueryXml', 'End', 'Run'])
      assert.equal(world.system.state.taskXml, xml)
      assert.equal(fs.readFileSync(path.join(world.installDir, 'app', 'lib', 'mark.txt'), 'utf8'), 'v2')
      assert.match(result.out, /чужая обёртка\): установщик её не пересоздавал и не менял/)
    })
  }

  it('перезапуск (set-key, restart) чужую задачу тоже не отключает', async () => {
    world.system.state.taskXml = FOREIGN_XML
    world.system.state.verbs.length = 0
    assert.equal((await runCli(world, ['restart'])).code, 0)
    assert.deepEqual(world.system.state.verbs, ['Query', 'QueryXml', 'End', 'Run'])
  })

  it('своё действие узнаётся и после повторного чтения Планировщиком; любое другое — чужое', () => {
    assert.ok(ownsTaskXml(world.system.state.xml))
    assert.ok(ownsTaskXml(world.system.state.xml.split('').join('\0')), 'вывод в UTF-16')
    assert.ok(ownsTaskXml(world.system.state.xml.replaceAll('&apos;', "'")))
    for (const xml of ['', FOREIGN_XML, world.system.state.xml.replace(' run;', ' once;'), world.system.state.xml.replace('</Exec>', '</Exec><Exec><Command>x</Command></Exec>'), world.system.state.xml.replace(/powershell\.exe/g, 'cmd.exe')]) {
      assert.equal(ownsTaskXml(xml), false, xml.slice(0, 60))
    }
  })

  it('тот же node.exe не перезаписывается; занятая прежняя копия убирается при следующем обновлении', async () => {
    const node = path.join(world.installDir, 'node.exe')
    const before = fs.statSync(node).ino
    assert.equal((await runCli(world, ['install'])).code, 0)
    assert.equal(fs.statSync(node).ino, before)

    // «Занятый» файл: удалить нельзя, переименовать можно.
    const busy = { ...fs.promises, rm: async (target, options) => {
      if (path.basename(target).startsWith('node.exe.old-')) throw Object.assign(new Error('занят'), { code: 'EPERM' })
      return fs.promises.rm(target, options)
    } }
    world.source = await makeSource(world.base, { name: 'src2', nodeBytes: Buffer.from('MZ node версии 2') })
    const result = await runCli(world, ['install'], { deps: { fsp: busy } })
    assert.equal(result.code, 0, result.err)
    assert.equal(fs.readFileSync(node, 'utf8'), 'MZ node версии 2')
    const old = () => fs.readdirSync(world.installDir).filter((n) => n.startsWith('node.exe.old-'))
    assert.equal(old().length, 1)
    assert.equal((await runCli(world, ['install'])).code, 0)
    assert.deepEqual(old(), [])
  })
})
