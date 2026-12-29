// Служба «ИИ-анализа» в программе на ПК: очередь, готовность папки, задание, проверка ответа, запись результата.
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { writeZip } from '../../clients/doc-sync/build/zip.js'
import { createMutex } from '../../clients/doc-sync/lib/util.js'
import { startFakeApi, TEST_KEY } from './lib/fake-api.mjs'
import { storedFile, readAllFiles, treeOf } from './lib/helpers.mjs'
import { answer, docxBytes, makeAnalysisEnv, readJson, seedRequest, writeJson } from './lib/analysis-env.mjs'

const HOUR = 3600_000
let api
let env
let cleanups

beforeEach(async () => {
  api = await startFakeApi()
  env = await makeAnalysisEnv(api)
  cleanups = []
})
afterEach(async () => {
  for (const fn of cleanups) await fn()
  await api.close()
  env.cleanup()
})

// Выгруженная заявка с запросом анализа и живым сайдкаром.
async function prepared({ comment = 'Проверь сроки', seed } = {}) {
  const ids = seedRequest(api, seed)
  await env.cycle()
  const jobId = api.addJob(ids.requestId, { comment })
  env.alive()
  return { ...ids, jobId, service: env.service() }
}

describe('Путь запроса', () => {
  it('задание взято, job.json записан, ответ с файлом принят порталом, папка убрана', async () => {
    const { jobId, requestId, files, service } = await prepared()
    assert.equal(await env.drive(service), 'poll')
    assert.equal(api.job(jobId).state, 'processing')

    const job = env.job()
    assert.equal(job.jobId, jobId)
    assert.equal(job.requestId, requestId)
    assert.equal(job.attempt, 1)
    assert.equal(job.lawyerComment, 'Проверь сроки')
    assert.equal(Date.parse(job.deadlineAt) - Date.parse(job.createdAt), HOUR)
    assert.equal(job.rulesFile, env.work.rulesFile)
    assert.equal(job.outputDir, path.join(env.work.dir, 'output', '1'), 'ответ агента — вне папки задания')
    assert.equal(job.resultFile, path.join(job.outputDir, 'result.json'))
    assert.ok(fs.statSync(job.outputDir).isDirectory())
    assert.equal(job.files.length, 3)
    for (const file of job.files) {
      assert.ok(path.isAbsolute(file.path) && fs.existsSync(file.path), file.name)
      assert.equal(fs.statSync(file.path).size, file.size)
    }
    assert.ok(fs.existsSync(job.cardFile))

    const report = await docxBytes('Заключение')
    answer(env, { files: { 'Заключение.docx': report, 'Таблица.md': '| a |\n' }, result: { documentIds: [files[0].id] } })
    assert.equal(await env.drive(service), 'idle')
    const done = api.job(jobId)
    assert.equal(done.state, 'done')
    assert.equal(done.result.verdict, 'Расхождений в датах не найдено.')
    assert.deepEqual(done.result.documentIds, [files[0].id])
    assert.deepEqual([...done.files.values()].map((f) => f.name), ['Заключение.docx', 'Таблица.md'])
    assert.ok([...done.files.values()][0].bytes.equals(report), 'проверенные байты и есть отправленные')
    assert.equal(fs.existsSync(env.folder().folder), false)
    assert.equal(fs.existsSync(path.join(env.work.dir, 'output', '1')), false)
    assert.equal(env.state().job, null)
    assert.equal(service.snapshot().lastDone.number, 1)
  })

  it('остатки прежней заявки с тем же номером убираются до нового задания', async () => {
    const stale = [path.join(env.work.dir, 'jobs', '1', 'dispatch.json'), path.join(env.work.dir, 'output', '1', 'result.json'), path.join(env.work.dir, 'output', '1', 'старый.txt')]
    for (const file of stale) writeJson(file, { jobId: 'прежнее' })
    const { service } = await prepared()
    assert.equal(await env.drive(service), 'poll')
    for (const file of stale) assert.equal(fs.existsSync(file), false, file)
  })

  it('в файлах задания нет ключа, имени заказавшего и адреса портала', async () => {
    const { service } = await prepared({ comment: null })
    await env.drive(service)
    for (const { file, text } of readAllFiles(env.work.dir)) {
      for (const secret of [TEST_KEY, 'Сотрудник ОСП', api.baseUrl, new URL(api.baseUrl).host]) assert.ok(!text.includes(secret), `${file}: ${secret}`)
    }
  })

  it('без запроса с портала ничего не запускается: новые файлы и сообщения анализ не начинают', async () => {
    const ids = seedRequest(api)
    await env.cycle()
    env.alive()
    const service = env.service()
    assert.equal(await env.drive(service), 'idle')
    api.patchRequest(ids.requestId, (pkg) => { pkg.files.push(storedFile(api, { n: 99, name: 'Новый.docx' })) })
    await env.cycle()
    assert.equal(await env.drive(service), 'idle')
    assert.deepEqual(api.analysisCalls().map((c) => [c.method, c.path.split('/').pop()]), [['GET', 'queue'], ['GET', 'queue']])
    assert.equal(fs.existsSync(env.work.jobs), false)
  })

  it('пока сайдкар не готов, заявка не берётся и остаётся в очереди', async () => {
    const ids = seedRequest(api)
    await env.cycle()
    const jobId = api.addJob(ids.requestId)
    const service = env.service()
    const stale = new Date(env.clock.value.getTime() - 3 * 60_000).toISOString()
    for (const alive of [null, { at: stale }, { agentapi: false }]) {
      if (alive) env.alive(alive)
      assert.equal(await env.drive(service), 'idle')
    }
    assert.equal(api.analysisCalls().length, 0)
    assert.equal(api.job(jobId).state, 'waiting')
    assert.equal(service.snapshot().sidecar.ready, false)
  })
})

describe('Готовность папки заявки', () => {
  const written = () => fs.existsSync(env.folder().jobFile)
  const fileOf = (name) => path.join(env.root, ...treeOf(env.root).find((p) => p.endsWith(`/${name}`)).split('/'))

  it('файла нет на диске — задание ждёт выгрузку, через 2 часа закрывается как files_incomplete', async () => {
    const { jobId, service } = await prepared()
    fs.rmSync(fileOf('Смета.xlsx'))
    assert.equal(await env.drive(service), 'idle')
    await env.pass(service, 2 * HOUR - 60_000, 60_000)
    assert.equal(api.job(jobId).state, 'waiting')
    assert.equal(written(), false)

    await env.pass(service, 2 * 60_000, 60_000)
    assert.equal(api.job(jobId).state, 'failed')
    assert.equal(api.job(jobId).failure, 'files_incomplete')
    assert.equal(written(), false)
    assert.equal(service.snapshot().lastFailure.code, 'files_incomplete')
  })

  it('файл другого размера и другое содержимое того же размера — не готово', async () => {
    const { jobId, service } = await prepared()
    const file = fileOf('Смета.xlsx')
    const original = fs.readFileSync(file)
    // Без записи о правке: программа ещё не прошла шаг 0, но отправлять такой файл агенту нельзя.
    for (const bytes of [Buffer.concat([original, Buffer.from('!')]), Buffer.from(original).reverse()]) {
      fs.writeFileSync(file, bytes)
      const later = new Date(Date.now() + 60_000)
      fs.utimesSync(file, later, later)
      await env.drive(service)
      assert.equal(api.job(jobId).state, 'waiting')
      assert.equal(written(), false)
    }
  })

  it('на портале документы новее выгруженных — ждёт выгрузку и берёт после неё', async () => {
    const { jobId, requestId, service } = await prepared()
    api.patchRequest(requestId, (pkg) => { pkg.files.push(storedFile(api, { n: 98, name: 'Досланный.docx' })) })
    await env.drive(service)
    assert.equal(api.job(jobId).state, 'waiting')
    assert.deepEqual(api.analysisCalls().filter((c) => c.path.endsWith('/claim')), [], 'чужую версию документов программа и не пытается брать')

    await env.cycle()
    await env.drive(service)
    assert.equal(api.job(jobId).state, 'processing')
    assert.equal(env.job().files.length, 4)
  })

  it('файл изменён на ПК — в задание идёт оригинал с портала', async () => {
    const { service } = await prepared()
    const edited = fileOf('Смета.xlsx')
    fs.writeFileSync(edited, 'правка сотрудника')
    await env.cycle()
    await env.drive(service)
    const used = env.job().files.find((f) => f.name === 'Смета.xlsx')
    assert.notEqual(used.path, edited)
    assert.equal(fs.readFileSync(used.path, 'utf8'), 'содержимое 11')
  })

  it('файла нет в хранилище портала — сразу files_missing', async () => {
    const ids = seedRequest(api)
    api.setFileStatus(ids.files[1].id, 410)
    await env.cycle()
    const jobId = api.addJob(ids.requestId)
    env.alive()
    await env.drive(env.service())
    assert.equal(api.job(jobId).failure, 'files_missing')
  })

  it('пока цикл раскладывает файлы, пути не собираются', async () => {
    const { jobId } = await prepared()
    const exclusive = createMutex()
    let release
    const held = exclusive(() => new Promise((resolve) => { release = resolve }))
    const service = env.service({ exclusive })
    const step = env.drive(service)
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(api.job(jobId).claims, 0)
    assert.equal(written(), false)
    release()
    await held
    await step
    assert.equal(api.job(jobId).state, 'processing')
  })

  it('цикл выгрузки меняет файлы только внутри общего замка', async () => {
    seedRequest(api)
    let inside = false
    const applied = []
    const real = env.apply
    const apply = async (item) => { applied.push(inside); return real(item) }
    const exclusive = async (fn) => {
      inside = true
      try { return await fn() } finally { inside = false }
    }
    await env.cycle({ apply, exclusive })
    assert.deepEqual(applied, [true, true])
  })

  it('файлы перемещены, пока шёл анализ, — одна передача с новыми путями, файлы ИИ на месте; во второй раз ответ принимается', async () => {
    const { jobId, requestId, service } = await prepared()
    await env.drive(service)
    const before = env.job().files[0].path
    const { code } = env.send()
    const rename = async (name) => {
      api.patchRequest(requestId, (pkg) => { pkg.request.counterparty.name = name })
      await env.cycle()
    }
    answer(env, { files: { 'Отчёт.md': '# ok\n' } })
    await rename('ООО «Новое имя»')
    assert.equal(fs.existsSync(before), false, 'выгрузка переименовала папку заявки')
    await env.drive(service)
    assert.equal(api.job(jobId).state, 'processing')
    const job = env.job()
    assert.equal(job.attempt, 1, 'это не негодный ответ')
    assert.match(job.errors.join(' '), /перемещены/)
    assert.ok(job.files.every((file) => fs.existsSync(file.path)))
    assert.notEqual(env.send().code, code)
    assert.equal(fs.existsSync(job.resultFile), false)
    assert.ok(fs.existsSync(path.join(job.outputDir, 'Отчёт.md')))

    answer(env, { result: { files: ['Отчёт.md'] } })
    await rename('ООО «Ещё одно имя»')
    await env.drive(service)
    assert.equal(api.job(jobId).state, 'done')
    assert.equal(api.job(jobId).files.size, 1)
  })
})

describe('Проверка ответа', () => {
  // Негодный ответ: первый раз — повтор с причиной, второй — invalid_result. Возвращает причины первого отказа.
  async function rejected(make) {
    const { jobId, service, ...ids } = await prepared()
    await env.drive(service)
    await make({ jobId, ...ids })
    await env.drive(service)
    assert.equal(api.job(jobId).state, 'processing')
    assert.equal(api.job(jobId).files.size, 0)
    const job = env.job()
    assert.equal(job.attempt, 2)
    assert.equal(fs.existsSync(job.resultFile), false, 'прежнего ответа в папке повтора нет')
    await make({ jobId, ...ids })
    await env.drive(service)
    assert.equal(api.job(jobId).failure, 'invalid_result')
    assert.equal(api.job(jobId).result, null)
    return job.errors.join(' ')
  }

  it('нечитаемый result.json — один повтор и invalid_result', async () => {
    const reason = await rejected(() => {
      fs.writeFileSync(env.job().resultFile, '{"format":1,')
      const old = new Date(env.clock.value.getTime() - 60_000)
      fs.utimesSync(env.job().resultFile, old, old)
    })
    assert.match(reason, /не читается/)
  })

  it('чужой documentIds — ID файла другой заявки', async () => {
    const other = seedRequest(api, { n: 2 })
    assert.match(await rejected(() => answer(env, { result: { documentIds: [other.files[0].id] } })), /documentIds/)
  })

  it('веб-адрес вместо ID документа', async () => {
    assert.match(await rejected(() => answer(env, { result: { documentIds: ['https://example.test/x'] } })), /documentIds/)
  })

  it('путь вместо имени файла — чужой файл не читается', async () => {
    const reason = await rejected(() => {
      const outside = path.join(path.dirname(env.job().outputDir), 'чужой.txt')
      fs.writeFileSync(outside, 'чужое')
      answer(env, { result: { files: ['../чужой.txt'] } })
    })
    assert.match(reason, /имена файлов прямо из output/)
  })

  it('ссылка и жёсткая ссылка в output', async () => {
    let n = 0
    const reason = await rejected(() => {
      const target = path.join(env.base, `вне-${n += 1}.txt`)
      fs.writeFileSync(target, 'файл вне output')
      const link = path.join(env.job().outputDir, 'отчёт.txt')
      fs.rmSync(link, { force: true })
      if (n === 1) fs.symlinkSync(target, link)
      else fs.linkSync(target, link)
      answer(env, { result: { files: ['отчёт.txt'] } })
    })
    assert.match(reason, /ссылка/)
  })

  it('папка output подменена ссылкой на другую папку', async () => {
    const reason = await rejected(() => {
      const job = env.job()
      const elsewhere = fs.mkdtempSync(path.join(env.base, 'чужая-'))
      fs.writeFileSync(path.join(elsewhere, 'отчёт.txt'), 'чужое')
      fs.writeFileSync(path.join(elsewhere, 'result.json'), JSON.stringify({ format: 1, jobId: job.jobId, verdict: 'ок', files: ['отчёт.txt'] }))
      fs.rmSync(job.outputDir, { recursive: true })
      fs.symlinkSync(elsewhere, job.outputDir)
    })
    assert.match(reason, /output/)
  })

  it('вся папка output подменена ссылкой', async () => {
    const reason = await rejected(() => {
      const outputs = path.join(env.work.dir, 'output')
      if (!fs.lstatSync(outputs).isSymbolicLink()) {
        fs.rmSync(outputs, { recursive: true })
        fs.symlinkSync(fs.mkdtempSync(path.join(env.base, 'чужая-')), outputs)
        fs.mkdirSync(env.job().outputDir)
      }
      answer(env, { files: { 'отчёт.txt': 'чужое' } })
    })
    assert.match(reason, /output/)
  })

  it('ключ внутри docx (в сжатой части)', async () => {
    const bytes = await docxBytes(`${'текст '.repeat(50)}${TEST_KEY}`)
    assert.ok(!bytes.includes(TEST_KEY), 'в самих байтах архива ключа не видно')
    assert.match(await rejected(() => answer(env, { files: { 'отчёт.docx': bytes } })), /ключ доступа/)
  })

  it('ключ в вердикте', async () => {
    assert.match(await rejected(() => answer(env, { result: { verdict: `Ключ: ${TEST_KEY}` } })), /ключ доступа/)
  })

  it('ключ внутри docx в UTF-16', async () => {
    const bytes = await writeZip([
      { name: '[Content_Types].xml', data: Buffer.from('<Types/>') },
      { name: 'word/document.xml', data: Buffer.from(`<document>${TEST_KEY}</document>`, 'utf16le') },
    ])
    assert.match(await rejected(() => answer(env, { files: { 'отчёт.docx': bytes } })), /ключ доступа/)
  })

  it('ключ в имени файла', async () => {
    assert.match(await rejected(() => answer(env, { files: { [`${TEST_KEY}.txt`]: 'ок' } })), /ключ доступа/)
  })

  it('запрещённый тип, содержимое не по расширению, лишние файлы', async () => {
    assert.match(await rejected(() => answer(env, { files: { 'скрипт.cmd': 'echo' } })), /тип файла не разрешён/)
  })

  it('pdf без подписи pdf', async () => {
    assert.match(await rejected(() => answer(env, { files: { 'отчёт.pdf': 'просто текст' } })), /не соответствует/)
  })

  it('лишние поля не мешают; повторный ответ после исправления принимается', async () => {
    const { jobId, service } = await prepared()
    await env.drive(service)
    answer(env, { result: { verdict: '   ' } })
    await env.drive(service)
    assert.equal(env.job().attempt, 2)
    answer(env, { result: { extra: { any: 1 } } })
    await env.drive(service)
    assert.equal(api.job(jobId).state, 'done')
  })

  it('поздний ответ прежнего задания новое не трогает', async () => {
    const { jobId, requestId, service } = await prepared()
    await env.drive(service)
    const { code } = env.send()
    answer(env)
    await env.drive(service)
    const second = api.addJob(requestId)
    await env.drive(service)
    answer(env, { result: { jobId, code } })
    assert.equal(await env.drive(service), 'poll')
    assert.equal(env.job().attempt, 1)
    assert.equal(api.job(second).state, 'processing')
    answer(env)
    await env.drive(service)
    assert.equal(api.job(second).state, 'done')
  })
})

describe('Срок, сбои и отзыв', () => {
  it('нет ответа к сроку — timeout; сбой передачи агенту — agent_unavailable', async () => {
    const first = await prepared()
    await env.drive(first.service)
    env.mark('sent')
    await env.pass(first.service, HOUR - 1000)
    assert.equal(env.state().job.stage, 'wait')
    await env.pass(first.service, 2000)
    assert.equal(api.job(first.jobId).failure, 'timeout')

    const second = api.addJob(first.requestId)
    env.alive()
    await env.drive(first.service)
    env.mark('error')
    await env.drive(first.service)
    assert.equal(api.job(second).failure, 'agent_unavailable')
  })

  for (const [title, take] of [['отозвано', (id) => api.withdrawJob(id)], ['удалено (404)', (id) => api.forgetJob(id)]]) {
    it(`задание ${title} — папка и состояние убраны молча`, async () => {
      const { jobId, service } = await prepared()
      await env.drive(service)
      answer(env)
      take(jobId)
      await env.drive(service)
      assert.equal(env.state().job, null)
      assert.equal(fs.existsSync(env.folder().folder), false)
      assert.equal(service.snapshot().lastFailure, null)
      assert.deepEqual(env.logged('analysis_dropped').map((r) => r.reason), ['withdrawn'])
      assert.deepEqual(env.log.records.filter((r) => r.level === 'error'), [])
    })
  }

  it('отзыв замечает продление аренды, не дожидаясь ответа агента', async () => {
    const { jobId, service } = await prepared()
    await env.drive(service)
    const until = api.job(jobId).leaseUntil
    await new Promise((resolve) => setTimeout(resolve, 5))
    await service.renew()
    assert.ok(api.job(jobId).leaseUntil > until, 'аренда продлена')
    api.withdrawJob(jobId)
    await service.renew()
    await env.drive(service)
    assert.equal(env.state().job, null)
    assert.equal(fs.existsSync(env.folder().folder), false)
  })

  it('аренду продлевает свой таймер, даже когда шаги задания стоят', async () => {
    const { jobId, service } = await prepared()
    await env.drive(service)
    const exclusive = createMutex()
    let release
    const held = exclusive(() => new Promise((resolve) => { release = resolve }))
    const running = env.service({ exclusive, timings: { renewMs: 25, pollMs: 10, queueMs: 10 } })
    // Шаг задания упирается в замок (сверка файлов перед отправкой), а продление идёт своим таймером.
    answer(env)
    const claims = api.job(jobId).claims
    running.start()
    try {
      await new Promise((resolve) => setTimeout(resolve, 300))
      assert.ok(api.job(jobId).claims >= claims + 3, `продлений: ${api.job(jobId).claims - claims}`)
      assert.equal(api.job(jobId).state, 'processing')
    } finally {
      release()
      await held
      await running.stop()
    }
  })

  it('аренда истекла — задание берётся снова и результат записывается', async () => {
    const { jobId, service } = await prepared()
    await env.drive(service)
    answer(env, { files: { 'a.txt': 'текст' } })
    api.expireLease(jobId)
    await env.drive(service)
    await env.drive(service)
    assert.equal(api.job(jobId).state, 'done')
    assert.equal(api.job(jobId).attempt, 2)
  })

  it('задание взял другой компьютер — пропускается', async () => {
    const { jobId, service } = await prepared()
    api.fault({ match: `/analysis/jobs/${jobId}/claim`, status: 409, code: 'OSP_ANALYSIS_TAKEN' })
    await env.drive(service)
    assert.equal(env.state().job, null)
    await env.drive(service)
    assert.equal(api.job(jobId).claims, 0, 'пять минут задание не трогается')
  })

  it('документы изменились, пока взятое задание ждало файлы, — наблюдённое ожидание того же задания не обнуляется', async () => {
    const { jobId, requestId, files, service } = await prepared()
    await service.tick()
    await service.tick()
    const record = await env.buffer.facade().readLayout('request', requestId)
    fs.rmSync(path.join(env.root, ...record.files[files[0].id].path.split('/')))
    await env.drive(service)
    await env.pass(service, HOUR, 2 * 60_000)
    const { ms } = env.state().waited[jobId]
    assert.equal(ms, HOUR)
    api.fault({ match: `/analysis/jobs/${jobId}/claim`, status: 409, code: 'OSP_ANALYSIS_CORPUS_CHANGED' })
    await service.renew()
    await env.drive(service)
    assert.equal(env.state().job, null)
    assert.equal(env.state().waited[jobId].ms, ms)
  })

  for (const status of [404, 503]) {
    it(`очередь отвечает ${status} (прежний портал) — одна строка в журнале, выгрузка идёт`, async () => {
      seedRequest(api)
      env.alive()
      api.fault({ match: '/analysis/queue', status, times: 100 })
      const service = env.service()
      for (let i = 0; i < 3; i += 1) assert.equal(await env.drive(service), 'idle')
      assert.equal(env.logged('analysis_queue_unavailable').length, 1)
      assert.equal(env.log.records.filter((r) => r.event.startsWith('analysis') && r.level !== 'info').length, 1)
      const cycle = await env.cycle()
      assert.ok(treeOf(env.root).some((p) => p.endsWith('/Смета.xlsx')), JSON.stringify(cycle))
    })
  }

  it('перезапуск на каждом шаге продолжает работу, ничего не теряя', async () => {
    const { jobId } = await prepared()
    const step = () => env.service().tick()
    await step()
    assert.equal(env.state().job.stage, 'claim')
    await step()
    assert.equal(env.state().job.stage, 'prepare')
    await step()
    assert.equal(env.state().job.stage, 'wait')
    // Обрыв между записью состояния и job.json.
    fs.rmSync(env.folder().jobFile)
    await step()
    answer(env, { files: { 'a.txt': 'первый', 'b.txt': 'второй' } })
    await step()
    assert.equal(env.state().job.stage, 'send')
    const ids = env.state().job.upload.files.map((f) => f.id)
    assert.equal(api.job(jobId).files.size, 0, 'ID записаны до первой отправки')
    // Оба файла приняты порталом, запись результата не прошла.
    api.fault({ match: `/analysis/jobs/${jobId}/result`, status: 500, times: 1 })
    await step()
    assert.deepEqual([...api.job(jobId).files.keys()], ids)
    fs.rmSync(env.folder().output, { recursive: true, force: true })
    await step()
    assert.equal(api.job(jobId).state, 'done')
    assert.deepEqual(api.job(jobId).result.fileIds, ids)
    assert.equal(api.analysisCalls().filter((c) => c.path.includes('/files/')).length, 2, 'файлы не отправлялись повторно')
    assert.equal(env.state().job, null)
  })

  it('ответ портала на файл потерян — повтор с тем же ID не создаёт второй файл', async () => {
    const { jobId, service } = await prepared()
    await env.drive(service)
    answer(env, { files: { 'a.txt': 'текст' } })
    api.fault({ match: (r) => r.path.includes('/files/'), loseReply: true, times: 1 })
    await env.drive(service)
    await env.drive(service)
    assert.equal(api.job(jobId).state, 'done')
    assert.equal(api.job(jobId).files.size, 1)
  })

  it('сбой при сообщении о сбое повторяется после перезапуска', async () => {
    const { jobId, service } = await prepared()
    await env.drive(service)
    env.mark('sent')
    api.fault({ match: `/analysis/jobs/${jobId}/failure`, status: 500 })
    await env.pass(service, HOUR - 1000)
    await env.pass(service, 2000)
    assert.equal(env.state().job.stage, 'fail')
    await env.drive(env.service())
    assert.equal(api.job(jobId).failure, 'timeout')
    assert.equal(env.state().job, null)
  })

  it('папку задания не удаётся убрать (файл занят) — задание всё равно закрывается', async () => {
    const { jobId } = await prepared()
    const fsp = { ...fs.promises, rm: async (target, options) => {
      if (String(target) === env.folder().output && fs.existsSync(env.folder().resultFile)) throw Object.assign(new Error('занят'), { code: 'EBUSY' })
      return fs.promises.rm(target, options)
    } }
    const service = env.service({ fsp })
    await env.drive(service)
    answer(env)
    await env.drive(service)
    assert.equal(api.job(jobId).state, 'done')
    assert.equal(env.state().job, null)
    assert.equal(env.logged('analysis_cleanup_failed').length, 1)
  })

  it('запись о задании повреждена — служба начинает заново', async () => {
    const { jobId } = await prepared()
    fs.mkdirSync(path.dirname(env.stateFile), { recursive: true })
    fs.writeFileSync(env.stateFile, '{')
    await env.drive(env.service())
    assert.equal(api.job(jobId).state, 'processing')
    assert.equal(readJson(env.stateFile).job.jobId, jobId)
  })
})
