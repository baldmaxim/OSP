// «ИИ-анализ»: передача задания сайдкару и его повторы — код передачи, простой компьютера, переехавшие и пропавшие документы.
// Настоящие служба и сайдкар, фальшивые портал и agentapi.
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createSidecar } from '../../clients/doc-sync/sidecar/service.js'
import { startFakeApi } from './lib/fake-api.mjs'
import { fakeAgentapi } from './lib/fake-agentapi.mjs'
import { readAllFiles, storedFile } from './lib/helpers.mjs'
import { answer, makeAnalysisEnv, seedRequest } from './lib/analysis-env.mjs'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const posix = process.platform !== 'win32'
let api
let env

beforeEach(async () => {
  api = await startFakeApi()
  env = await makeAnalysisEnv(api)
})
afterEach(async () => {
  await api.close()
  env.cleanup()
})

async function prepared({ seed, comment = 'Проверь сроки' } = {}) {
  const ids = seedRequest(api, seed)
  await env.cycle()
  const jobId = api.addJob(ids.requestId, { comment })
  env.alive()
  return { ...ids, jobId, service: env.service() }
}
function sidecar() {
  const agent = fakeAgentapi(env.base)
  const side = createSidecar({ dir: env.work.dir, stateDir: path.join(env.base, 'sidecar-data'), log: env.log, env: agent.env(), platform: 'linux', now: () => new Date(env.clock.value) })
  return { agent, side }
}
const addFile = (requestId, n, name = `Добавленный ${n}.docx`) => api.patchRequest(requestId, (pkg) => { pkg.files.push(storedFile(api, { n, name })) })
const removeFile = (requestId, id) => api.patchRequest(requestId, (pkg) => { pkg.files = pkg.files.filter((file) => file.id !== id) })

describe('Код передачи', { skip: !posix && 'подделка agentapi — сценарий с shebang' }, () => {
  // Задание передано, потеряно и взято заново: ИИ получает его ещё раз, а ответ на прежнюю передачу не годится.
  async function redispatched(lose) {
    const all = await prepared()
    const { agent, side } = sidecar()
    await env.drive(all.service)
    await side.scan()
    const old = env.send().code
    await lose(all)
    await side.scan()
    assert.equal(agent.calls().length, 2, 'ИИ получил задание снова')
    assert.notEqual(env.send().code, old)
    answer(env, { result: { code: old, verdict: 'Ответ на прежнюю передачу.' } })
    await env.drive(all.service)
    assert.equal(api.job(all.jobId).state, 'processing')
    assert.equal(api.job(all.jobId).result, null)
    return all
  }

  it('аренда истекла, а документы изменились: задание передаётся снова, прежний ответ — опоздавший', async () => {
    const { jobId, service } = await redispatched(async ({ requestId, jobId, service }) => {
      addFile(requestId, 77)
      api.expireLease(jobId)
      await service.renew()
      await env.drive(service)
      assert.equal(env.state().job, null)
      await env.cycle()
      await env.drive(service)
    })
    assert.equal(env.job().attempt, 1, 'опоздавший ответ повтора не тратит')
    answer(env)
    await env.drive(service)
    assert.equal(api.job(jobId).state, 'done')
  })

  it('задание забрал другой ключ и вернул: то же самое', async () => {
    await redispatched(async ({ jobId, service }) => {
      api.job(jobId).taken = true
      await service.renew()
      await env.drive(service)
      assert.equal(env.state().job, null)
      Object.assign(api.job(jobId), { taken: false, state: 'waiting' })
      env.advance(6 * MINUTE)
      env.alive()
      await env.drive(service)
    })
  })

  it('запись о задании повреждена: задание передаётся снова, прежний ответ не принимается', async () => {
    await redispatched(async (all) => {
      fs.writeFileSync(env.stateFile, '{')
      all.service = env.service()
      await env.drive(all.service)
    })
  })

  it('чужой диалог пишет в папку ответа с верным jobId: с кодом своей прежней передачи — опоздавший, без кода — негодный', async () => {
    const other = await prepared({ seed: { n: 2 } })
    await env.drive(other.service)
    const foreign = env.send(2).code
    answer(env, { number: 2 })
    await env.drive(other.service)

    const { jobId, service } = await prepared()
    await env.drive(service)
    answer(env, { result: { code: foreign, verdict: 'Чужой вывод.' } })
    assert.equal(await env.drive(service), 'poll')
    assert.equal(env.job().attempt, 1)
    answer(env, { result: { code: undefined, verdict: 'Чужой вывод.' } })
    await env.drive(service)
    assert.equal(api.job(jobId).result, null)
    assert.equal(env.job().attempt, 2)
    assert.match(env.job().errors.join(' '), /code/)
    answer(env, { result: { code: '00000000-0000-4000-8000-000000000000' } })
    await env.drive(service)
    await env.drive(service)
    assert.equal(api.job(jobId).failure, 'invalid_result', 'незнакомый код — тоже негодный ответ')
  })

  it('кода нет ни в job.json, ни в записи о задании, ни в журнале и статусе — только в send', async () => {
    const { service } = await prepared()
    const { side } = sidecar()
    await env.drive(service)
    await side.scan()
    const codes = [env.send().code]
    answer(env, { result: { verdict: '' } })
    await env.drive(service)
    await side.scan()
    codes.push(env.send().code)
    assert.notEqual(codes[0], codes[1], 'повтор — новый код')
    const elsewhere = [...readAllFiles(env.work.jobs), ...readAllFiles(env.work.outputs), ...readAllFiles(env.buffer.dir)]
      .filter(({ file }) => !file.startsWith(env.work.sends))
    assert.ok(elsewhere.some(({ file }) => file === env.stateFile))
    for (const code of codes) {
      for (const { file, text } of elsewhere) assert.ok(!text.includes(code) && !file.includes(code), file)
      assert.ok(!JSON.stringify([env.log.records, env.statuses]).includes(code))
    }
    assert.ok(!env.work.job(1).send.startsWith(env.work.jobs))
  })

  it('убранная заявка не оставляет папок ни в jobs, ни в output, ни в send', async () => {
    const { service } = await prepared()
    await env.drive(service)
    answer(env)
    await env.drive(service)
    const { folder, output, send } = env.folder()
    assert.deepEqual([folder, output, send].filter((dir) => fs.existsSync(dir)), [])
  })
})

describe('В сроки входит только время работы', () => {
  const services = [
    ['программу запустили утром', () => env.service()],
    ['компьютер проснулся, программа та же', (evening) => evening],
  ]
  for (const [title, morningOf] of services) {
    it(`ожидание файлов начинается заново после ночи: ${title}`, async () => {
      const { jobId, requestId, service } = await prepared()
      addFile(requestId, 78)
      await env.drive(service)
      assert.equal(api.job(jobId).state, 'waiting')
      env.advance(14 * HOUR)
      env.alive()
      const morning = morningOf(service)
      await env.drive(morning)
      assert.equal(api.job(jobId).state, 'waiting', 'ночь в срок не входит')
      await env.pass(morning, 2 * HOUR + MINUTE)
      assert.equal(api.job(jobId).failure, 'files_incomplete')
    })

    it(`задание взято, файлы не готовы, ночь: не сбой: ${title}`, async () => {
      const { jobId, service } = await prepared()
      await service.tick()
      await service.tick()
      assert.equal(env.state().job.stage, 'prepare')
      const taken = env.state().job.items[0]
      const record = await env.buffer.facade().readLayout('request', env.state().job.requestId)
      fs.rmSync(path.join(env.root, ...record.files[taken.id].path.split('/')))
      await env.drive(service)
      env.advance(14 * HOUR)
      env.alive()
      const morning = morningOf(service)
      await env.drive(morning)
      assert.equal(env.state().job.stage, 'prepare')
      assert.equal(api.job(jobId).failure, null)
    })

    it(`ответа ещё нет — задание передаётся снова: новый код и срок, та же попытка, пустая папка ответа: ${title}`, async () => {
      const { jobId, service } = await prepared()
      await env.drive(service)
      const before = { code: env.send().code, deadline: env.job().deadlineAt }
      fs.writeFileSync(path.join(env.job().outputDir, 'черновик.md'), 'недописано')
      env.advance(14 * HOUR)
      api.expireLease(jobId)
      env.alive()
      const morning = morningOf(service)
      await env.drive(morning)
      assert.equal(env.state().job.stage, 'wait')
      assert.notEqual(env.send().code, before.code)
      assert.equal(Date.parse(env.job().deadlineAt), env.clock.value.getTime() + HOUR)
      assert.ok(env.job().deadlineAt > before.deadline)
      assert.equal(env.job().attempt, 1)
      assert.deepEqual(fs.readdirSync(env.job().outputDir), [])
      answer(env)
      await env.drive(morning)
      await env.drive(morning)
      assert.equal(api.job(jobId).state, 'done')
    })

    it(`ответ уже лежит — проверяется как обычно: ${title}`, async () => {
      const { jobId, service } = await prepared()
      await env.drive(service)
      answer(env, { files: { 'a.txt': 'вечерний' } })
      env.advance(14 * HOUR)
      env.alive()
      const morning = morningOf(service)
      await env.drive(morning)
      assert.equal(api.job(jobId).state, 'done')
      assert.equal(api.job(jobId).files.size, 1)
    })
  }

  it('долгий шаг — не простой: сроки идут своим чередом', async () => {
    await prepared()
    const started = env.clock.value.toISOString()
    // Раскладка файлов держала замок четверть часа.
    const service = env.service({ exclusive: async (fn) => { env.advance(15 * MINUTE); env.alive(); return fn() } })
    await env.drive(service)
    const { code } = env.send()
    await env.drive(service)
    assert.equal(env.send().code, code)
    assert.equal(env.state().job.firstSeenAt, started)
  })

  it('перезапуск при обновлении программы — не простой: запись освежается каждым продлением, и неудачным', async () => {
    const { jobId, service } = await prepared()
    await env.drive(service)
    const { code } = env.send()
    api.fault({ match: `/analysis/jobs/${jobId}/claim`, status: 500, times: 3 })
    for (let i = 0; i < 3; i += 1) {
      env.advance(5 * MINUTE)
      await service.renew()
    }
    env.advance(4 * MINUTE)
    env.alive()
    await env.drive(env.service())
    assert.equal(env.send().code, code)
  })

  it('пока заявка ждёт файлы, перезапуск срок не сдвигает', async () => {
    const { jobId, requestId, service } = await prepared()
    addFile(requestId, 79)
    await env.drive(service)
    const seen = env.state().seen[jobId]
    await env.pass(service, 30 * MINUTE)
    env.advance(MINUTE)
    env.alive()
    await env.drive(env.service())
    assert.equal(env.state().seen[jobId], seen)
  })

  it('срок вышел, а сайдкар задание так и не передал — agent_unavailable, а не timeout', async () => {
    const { jobId, service } = await prepared()
    await env.drive(service)
    await env.pass(service, HOUR + MINUTE)
    assert.equal(api.job(jobId).failure, 'agent_unavailable')
  })
})

describe('Повтор и пропавшие документы', () => {
  it('повтор оставляет файлы ИИ и убирает только ответ: достаточно переписать result.json', async () => {
    const { jobId, service } = await prepared()
    await env.drive(service)
    fs.writeFileSync(`${env.job().resultFile}.tmp`, '{')
    answer(env, { files: { 'Отчёт.md': '# ok\n' }, result: { verdict: '' } })
    await env.drive(service)
    assert.deepEqual(fs.readdirSync(env.job().outputDir), ['Отчёт.md'])
    answer(env, { result: { verdict: 'Исправленный вывод', files: ['Отчёт.md'] } })
    await env.drive(service)
    assert.equal(api.job(jobId).state, 'done')
    assert.equal(api.job(jobId).files.size, 1)
  })

  for (const [title, cycle] of [['выгрузка это уже видела', true], ['выгрузка ещё не проходила', false]]) {
    it(`документ, на который ссылается ответ, удалён во время анализа (${title}): вывод записан без ссылки на него`, async () => {
      const { jobId, requestId, files, service } = await prepared()
      await env.drive(service)
      const [gone, kept] = files.map((file) => file.id)
      removeFile(requestId, gone)
      if (cycle) await env.cycle()
      answer(env, { result: { documentIds: [gone, kept] } })
      await env.drive(service)
      await env.drive(service)
      assert.equal(api.job(jobId).state, 'done')
      assert.deepEqual(api.job(jobId).result.documentIds, [kept])
      assert.equal(api.analysisCalls().filter((call) => call.path.endsWith('/result')).length, 2)
      assert.equal(env.logged('analysis_documents_gone')[0].count, 1)
      assert.equal(env.logged('analysis_job_written').length, 1, 'заново задание не передавалось')
    })
  }

  it('повторная передача документа не ждёт: пропавшего в job.json нет, а ссылаться на захваченные можно', async () => {
    const { jobId, requestId, files, service } = await prepared()
    await env.drive(service)
    const gone = files[0].id
    removeFile(requestId, gone)
    await env.cycle()
    answer(env, { result: { verdict: '' } })
    await env.drive(service)
    assert.equal(env.state().job.stage, 'wait', 'часов не ждёт')
    assert.equal(env.job().attempt, 2)
    assert.ok(!env.job().files.some((file) => file.id === gone))
    assert.equal(env.job().files.length, 2)
    answer(env, { result: { documentIds: [gone] } })
    await env.drive(service)
    await env.drive(service)
    assert.equal(api.job(jobId).state, 'done')
    assert.deepEqual(api.job(jobId).result.documentIds, [])
  })

  for (const [title, body] of [['без списка документов', {}], ['с пустым списком', { documentIds: [] }]]) {
    it(`отказ OSP_FILE_UNAVAILABLE ${title} — убирать нечего: сбой internal`, async () => {
      const { jobId, files, service } = await prepared()
      await env.drive(service)
      api.fault({ match: `/analysis/jobs/${jobId}/result`, status: 409, code: 'OSP_FILE_UNAVAILABLE', body })
      answer(env, { result: { documentIds: [files[0].id] } })
      await env.drive(service)
      await env.drive(service)
      assert.equal(api.job(jobId).failure, 'internal')
    })
  }

  it('отдельные сбои диска, разнесённые по времени, не складываются: счёт идёт с последнего удачного шага', async () => {
    const { jobId } = await prepared()
    let boom = false
    const fsp = { ...fs.promises, lstat: async (target, ...args) => {
      if (boom && String(target).endsWith('result.json')) {
        boom = false
        throw Object.assign(new Error('занят'), { code: 'EPERM' })
      }
      return fs.promises.lstat(target, ...args)
    } }
    const service = env.service({ fsp })
    await env.drive(service)
    for (let i = 0; i < 7; i += 1) {
      boom = true
      await env.drive(service)
      assert.equal(boom, false)
      await env.drive(service)
    }
    answer(env)
    await env.drive(service)
    assert.equal(api.job(jobId).state, 'done')
    assert.equal(env.logged('analysis_step_failed').length, 7)
  })
})
