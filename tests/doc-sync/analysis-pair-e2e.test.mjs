// Сквозной прогон «ИИ-анализа»: настоящий osp-api и база с миграцией 20270422, настоящая программа на ПК (`run`, runLoop) и
// настоящий процесс сайдкара с подделкой agentapi. Роль ИИ играет сам тест: берёт файл задания из запроса сайдкара и кладёт ответ
// в output. Хранилище в памяти, данные вымышленные. Нужны зависимости сервера и PostgreSQL (PG_BIN или Docker: PG_TEST_MODE=docker).
// Без них файл пропускается — это не прохождение.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { docCheckAiDbSkip } from '../osp-api/lib/doc-check-ai-db.mjs'
import { ANALYSES, BASE, FILES, md5, sha, startStand } from '../osp-api/lib/doc-check-ai-app.mjs'
import { acceptedCorpus } from '../../clients/doc-sync/lib/analysis-job.js'
import { resolvePaths } from '../../clients/doc-sync/lib/config.js'
import { runLoop } from '../../clients/doc-sync/lib/runner.js'
import { createMemorySecretStore } from '../../clients/doc-sync/lib/secret.js'
import { sleep } from '../../clients/doc-sync/lib/util.js'
import { workPaths } from '../../clients/doc-sync/lib/workdir.js'
import { fakeAgentapi } from './lib/fake-agentapi.mjs'
import { docxBytes } from './lib/analysis-env.mjs'
import { fakeS3 } from './lib/fake-s3.mjs'
import { baseConfig, makeDirs, treeOf } from './lib/helpers.mjs'

const SIDECAR = fileURLToPath(new URL('../../clients/doc-sync/sidecar/main.js', import.meta.url))
const pdf = (text) => Buffer.from(`%PDF-1.7\nвымышленный документ: ${text}\n`)

describe('«ИИ-анализ»: настоящий сервер, программа на ПК и сайдкар', { skip: docCheckAiDbSkip, timeout: 600000 }, () => {
  let stand
  let dirs
  let paths
  let work
  let agent
  let sidecar
  let runtime
  let program
  let onPort
  const stop = new AbortController()
  const apps = []
  // Сеть программы: port — к какому серверу идти; beforeSend и afterReply — подмены отдельного сценария; log — все обмены.
  const net = { port: null, beforeSend: null, afterReply: null, log: [] }

  const fresh = () => { for (const app of apps) app.docReviewData.clearCache() }
  const logLines = (event) => (fs.existsSync(paths.logDir) ? fs.readdirSync(paths.logDir) : [])
    .flatMap((name) => fs.readFileSync(path.join(paths.logDir, name), 'utf8').split('\n').filter(Boolean))
    .map((line) => JSON.parse(line)).filter((record) => !event || record.event === event)

  async function until(check, what, timeoutMs = 20_000) {
    const end = Date.now() + timeoutMs
    for (;;) {
      fresh()
      const value = await check()
      if (value) return value
      if (Date.now() > end) assert.fail(`не дождались: ${what}\n${logLines().slice(-15).map((r) => JSON.stringify(r)).join('\n')}`)
      await sleep(25)
    }
  }

  // ── Портал ──────────────────────────────────────────────────────────────────────────────────────────
  let fileSeq = 0
  function addFile(owner, name, bytes, { mime = 'application/pdf', ...rest } = {}) {
    const key = `pair/${++fileSeq}`
    stand.s3.objects.set(key, { buf: bytes, etag: md5(bytes), type: mime })
    return stand.seed.file({ owner, name, mime, size: bytes.length, sha256: sha(bytes), etag: md5(bytes), key, ...rest })
  }
  function makeRequest(number) {
    const request = stand.seed.request({ number, type: 'ds', status: 'in_progress', object: stand.S.obj })
    const source = addFile(request, `Соглашение ${number}.pdf`, pdf(`соглашение ${number}`))
    return { request, source }
  }
  const view = async (request) => {
    const res = await stand.portal('GET', `/requests/${request}`, stand.U.lawyer)
    assert.equal(res.statusCode, 200, res.body)
    return res.json()
  }
  const ask = async (request, payload) => {
    const res = await stand.portal('POST', `/requests/${request}/job`, stand.U.lawyer, { payload })
    assert.equal(res.statusCode, 201, res.body)
  }
  const count = (from) => Number(stand.db.sql(`SELECT count(*) FROM ${from}`))
  // То, чего анализ не должен менять.
  async function traces(request) {
    const { hash, corpusHash } = await stand.pack(request)
    return {
      hash, corpusHash, etag: await stand.indexTag(),
      messages: count('public.doc_check_request_comments'),
      documents: count('public.s3_documents'),
      history: count(`public.doc_check_request_audit_log WHERE request_id = '${request}'`),
    }
  }

  // ── Компьютер ───────────────────────────────────────────────────────────────────────────────────────
  const analysisState = () => JSON.parse(fs.readFileSync(path.join(dirs.root, '.sync', 'analysis.json'), 'utf8'))
  const jobFileOf = (call) => call.args.at(-1).split('\n')[1]
  let seenCalls = 0
  // Следующий запрос сайдкара к ИИ по этой заявке: { command, job, code }. Код передачи ИИ берёт из самого запроса.
  async function dispatched(number) {
    return until(() => {
      const calls = agent.calls()
      const at = calls.findIndex((call, i) => i >= seenCalls && path.basename(path.dirname(jobFileOf(call))) === String(number))
      if (at < 0) return null
      seenCalls = at + 1
      const code = /"code": "([^"]+)"/.exec(calls[at].args.at(-1))?.[1]
      return { command: calls[at].command, job: JSON.parse(fs.readFileSync(jobFileOf(calls[at]), 'utf8')), code }
    }, `задание заявки ${number} у ИИ`)
  }
  function answer({ job, code }, { verdict, files = {}, documentIds = [] }) {
    for (const [name, bytes] of Object.entries(files)) fs.writeFileSync(path.join(job.outputDir, name), bytes)
    const data = { format: 1, jobId: job.jobId, code, verdict, files: Object.keys(files), documentIds }
    fs.writeFileSync(`${job.resultFile}.tmp`, JSON.stringify(data))
    fs.renameSync(`${job.resultFile}.tmp`, job.resultFile)
  }
  const done = (number) => until(() => {
    const state = analysisState()
    return state.job === null && state.lastDone?.number === number
  }, `заявка ${number} выполнена`)
  const folders = (number) => [work.job(number).folder, work.job(number).output, work.job(number).send].filter((dir) => fs.existsSync(dir))

  async function programFetch(url, options) {
    const target = new URL(url)
    target.port = String(net.port)
    const pathname = target.pathname.replace(BASE, '')
    await net.beforeSend?.(pathname)
    const res = await fetch(target, options)
    const code = res.status >= 400 ? (await res.clone().json().catch(() => ({}))).code ?? null : null
    net.log.push({ method: options?.method ?? 'GET', path: pathname, status: res.status, code })
    return net.afterReply ? net.afterReply(pathname, res) : res
  }

  before(async () => {
    stand = await startStand()
    apps.push(stand.app)
    // Хранилище стенда умеет только писать и подписывать ссылки: выдачу файла программе берём у фальшивого S3 выгрузки.
    const download = fakeS3()
    const send = stand.s3.client.send
    stand.s3.client.send = async (command) => {
      const object = command.constructor.name === 'GetObjectCommand' ? stand.s3.objects.get(command.input.Key) : null
      if (!object) return send(command)
      download.put(command.input.Key, object.buf)
      return download.send(command)
    }
    await stand.app.listen({ host: '127.0.0.1', port: 0 })
    onPort = stand.app.server.address().port
    net.port = onPort

    dirs = makeDirs()
    paths = resolvePaths({ dataDir: dirs.dataDir })
    const dir = path.join(dirs.base, 'work')
    work = workPaths(dir)
    agent = fakeAgentapi(dirs.base)
    sidecar = spawn(process.execPath, [SIDECAR, '--dir', dir, '--beat-ms', '100', '--scan-ms', '50'], {
      env: agent.env({ ANTIGRAVITY_EXECUTABLE_DATA_DIR: path.join(dirs.base, 'sidecar-data') }), stdio: 'ignore',
    })
    program = runLoop({
      config: baseConfig({ apiBase: `http://127.0.0.1:${onPort}${BASE}`, root: dirs.root, analysis: { enabled: true, dir, timeoutMin: 60 } }),
      paths, secret: createMemorySecretStore(stand.K.ok.secret), signal: stop.signal, fetchImpl: programFetch,
      // Паузы повторов и интервал выгрузки — не длиннее 200 мс.
      sleep: (ms, signal) => sleep(Math.min(ms, 200), signal), pollMs: 200,
      apiOptions: { maxPerMinute: null, maxAttempts: 2 },
      analysisDeps: { timings: { queueMs: 100, pollMs: 50, settleMs: 200 } },
      onReady: (rt) => { runtime = rt },
    })
    program.catch(() => {})
    await until(() => runtime && fs.existsSync(work.aliveFile), 'запуск программы и сайдкара')
  })

  after(async () => {
    stop.abort()
    await program?.catch(() => {})
    if (sidecar && sidecar.exitCode === null && sidecar.signalCode === null) {
      const gone = new Promise((resolve) => sidecar.once('exit', resolve))
      sidecar.kill()
      await gone
    }
    await stand?.stop()
    dirs?.cleanup()
  })

  it('запрос с комментарием: вывод, файл ИИ и ссылка на файл договора в окне; обсуждение, файлы, история и пакет те же', async () => {
    const { request } = makeRequest(1101)
    const contract = stand.seed.contract({ type: 'dp', number: '15-26', object: stand.S.obj, request })
    const registry = addFile(contract, 'Договор 15-26.pdf', pdf('договор'), { ownerType: 'contract' })
    const before = await traces(request)

    const comment = 'Проверь сроки в договоре'
    await ask(request, { comment, commentVersion: 0 })
    const task = await dispatched(1101)
    const { job } = task
    assert.equal(job.lawyerComment, comment)
    assert.equal(job.files.find((f) => f.id === registry)?.section, 'registry')
    const report = await docxBytes('сверка сроков')
    const verdict = 'Сроки в договоре и соглашении расходятся.'
    answer(task, { verdict, files: { 'Заключение по сверке.docx': report }, documentIds: [registry] })
    await done(1101)

    const state = await view(request)
    assert.equal(state.job, null)
    assert.equal(state.result.verdict, verdict)
    assert.deepEqual(state.result.files.map((f) => [f.name, f.source]), [['Заключение по сверке.docx', null], ['Договор 15-26.pdf', 'contract']])
    assert.equal(state.result.files[1].id, registry)
    assert.equal(state.outdated, false)
    assert.equal(state.comment.text, comment)
    assert.equal(state.commentVersion, 1)
    const stored = stand.db.sql(`SELECT s3_key FROM ${FILES} WHERE request_id = '${request}'`)
    assert.ok(stand.s3.objects.get(stored).buf.equals(report), 'в хранилище — байты, положенные ИИ')
    const link = await stand.portal('GET', `/files/${state.result.files[0].id}/link`, stand.U.lawyer)
    assert.equal(link.statusCode, 200, link.body)
    assert.deepEqual(await traces(request), before)
    assert.deepEqual(folders(1101), [])
  })

  it('цепочка договоров, вложение обсуждения и «.md»: corpusHash на ПК равен серверному, в задании все файлы', async () => {
    const { request, source } = makeRequest(1102)
    const contract = stand.seed.contract({ type: 'dp', number: '16-26', object: stand.S.obj })
    const addition = stand.seed.contract({ type: 'ds_extra', number: '1', object: stand.S.obj, parent: contract, request })
    const main = addFile(contract, 'Договор 16-26.pdf', pdf('основной договор'), { ownerType: 'contract' })
    const child = addFile(addition, 'ДС 1.pdf', pdf('дополнительное соглашение'), { ownerType: 'contract' })
    const chat = addFile(request, 'Замечания.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]),
      { mime: 'image/png', category: 'doc_check_chat' })
    stand.seed.message({ request, files: [chat] })
    const md = await stand.keyApi('PUT', `/files/${source}/md`, { payload: '# Распознанный текст\n', headers: { 'content-type': 'text/markdown' } })
    assert.equal(md.statusCode, 201, md.body)

    await ask(request)
    const task = await dispatched(1102)
    const { job } = task
    const server = (await stand.pack(request)).corpusHash
    assert.equal((await acceptedCorpus(runtime.buffer.facade(), request)).hash, server)
    assert.equal(analysisState().job.corpusHash, server)
    assert.deepEqual(job.files.map((f) => `${f.section} ${f.id}`).sort(),
      [`chat ${chat}`, `registry ${main}`, `registry ${child}`, `uploads ${source}`].sort())
    assert.equal(fs.readFileSync(job.files.find((f) => f.id === source).mdPath, 'utf8'), '# Распознанный текст\n')
    for (const file of job.files) assert.ok(fs.existsSync(file.path), file.name)
    answer(task, { verdict: 'Расхождений не найдено.' })
    await done(1102)
  })

  it('ДС без записи реестра: в задании файлы договора, выбранного юристом; сменили договор — в папке и задании другой', async () => {
    const counterparty = stand.seed.counterparty({ name: 'ООО Выбор' })
    const request = stand.seed.request({ number: 1110, type: 'ds', status: 'in_progress', object: stand.S.obj, counterparty, docNumber: 'ДС 1' })
    const source = addFile(request, 'Соглашение 1110.pdf', pdf('соглашение 1110'))
    const [first, second] = ['21/26', '22/26'].map((number) => {
      const id = stand.seed.contract({ type: 'dp', number, object: stand.S.obj, counterparties: [counterparty] })
      return { id, file: addFile(id, `Договор ${number.replace('/', '-')}.pdf`, pdf(`договор ${number}`), { ownerType: 'contract' }) }
    })
    const { contract } = await view(request)
    assert.deepEqual([contract.state, contract.selected, contract.options.map((c) => c.id)], ['several', null, [first.id, second.id]])

    for (const [mine, other, verdict] of [[first, second, 'Сверено с договором 21/26.'], [second, first, 'Сверено с договором 22/26.']]) {
      await ask(request, { contractId: mine.id })
      const task = await dispatched(1110)
      assert.deepEqual(task.job.files.map((f) => `${f.section} ${f.id}`).sort(), [`registry ${mine.file}`, `uploads ${source}`].sort())
      for (const file of task.job.files) assert.ok(fs.existsSync(file.path), file.name)
      answer(task, { verdict, documentIds: [mine.file] })
      await until(async () => (await view(request)).result?.verdict === verdict, verdict)
      await until(() => analysisState().job === null, 'задание закрыто')
      const state = await view(request)
      assert.deepEqual(state.result.files.map((f) => [f.id, f.source]), [[mine.file, 'contract']])
      assert.deepEqual([state.contract.selected.id, state.contract.source, state.outdated], [mine.id, 'lawyer', false])
      assert.equal((await stand.keyApi('GET', `/contracts/${other.id}`)).statusCode, 404, 'другой договор ключу не виден')
    }
  })

  it('новый файл во время анализа: результат принят и помечен «outdated»; повторный запрос заменяет вывод, прежний объект — в уборку', async () => {
    const { request, source } = makeRequest(1103)
    await ask(request)
    const first = await dispatched(1103)
    const added = addFile(request, 'Дополнительная смета.pdf', pdf('смета'))
    await until(() => treeOf(dirs.root).some((p) => p.endsWith('/Дополнительная смета.pdf')), 'выгрузка нового файла')
    answer(first, { verdict: 'Первый вывод.', files: { 'Первый отчёт.md': Buffer.from('# Первый\n') }, documentIds: [source] })
    await done(1103)
    let state = await view(request)
    assert.equal(state.result.verdict, 'Первый вывод.')
    assert.equal(state.outdated, true)

    const oldKey = stand.db.sql(`SELECT s3_key FROM ${FILES} WHERE request_id = '${request}'`)
    assert.equal(count(`osp_private.s3_upload_intents WHERE s3_key = '${oldKey}'`), 0)
    await ask(request)
    const second = await dispatched(1103)
    assert.ok(second.job.files.some((f) => f.id === added))
    answer(second, { verdict: 'Второй вывод.', files: { 'Второй отчёт.md': Buffer.from('# Второй\n') } })
    await until(async () => (await view(request)).result.verdict === 'Второй вывод.', 'второй вывод на портале')
    await until(() => analysisState().job === null, 'второе задание закрыто')
    state = await view(request)
    assert.equal(state.outdated, false)
    assert.deepEqual(state.result.files.map((f) => f.name), ['Второй отчёт.md'])
    assert.equal(count(`osp_private.s3_upload_intents WHERE s3_key = '${oldKey}'`), 1, 'прежний объект ждёт уборки')
  })

  it('юрист отозвал заявку до захвата: на компьютере ничего не остаётся', async () => {
    const { request } = makeRequest(1104)
    const calls = agent.calls().length
    net.beforeSend = async (pathname) => {
      if (!pathname.endsWith('/claim')) return
      net.beforeSend = null
      const res = await stand.portal('DELETE', `/requests/${request}/job`, stand.U.lawyer)
      assert.equal(res.statusCode, 200, res.body)
    }
    await ask(request)
    await until(() => logLines('analysis_dropped').some((r) => r.number === 1104 && r.reason === 'withdrawn'), 'отзыв замечен')
    assert.equal(net.beforeSend, null)
    assert.equal(analysisState().job, null)
    assert.deepEqual(folders(1104), [])
    assert.equal(agent.calls().length, calls, 'ИИ задание не получал')
    const state = await view(request)
    assert.equal(state.job, null)
    assert.equal(state.result, null)
  })

  it('связь оборвалась после записи результата: повтор получает created: false, задание завершается', async () => {
    const { request } = makeRequest(1105)
    const replies = []
    net.afterReply = async (pathname, res) => {
      if (!pathname.endsWith('/result')) return res
      replies.push([res.status, (await res.clone().json()).created])
      // Оборваны оба ответа клиента API: повторяет уже шаг службы.
      if (replies.length <= 2) throw new TypeError('fetch failed')
      return res
    }
    try {
      await ask(request)
      answer(await dispatched(1105), { verdict: 'Вывод, ответ о котором потерялся.' })
      await done(1105)
    } finally {
      net.afterReply = null
    }
    assert.deepEqual(replies, [[201, true], [200, false], [200, false]])
    assert.notEqual(analysisState().lastFailure?.number, 1105)
    const state = await view(request)
    assert.equal(state.job, null)
    assert.equal(state.result.verdict, 'Вывод, ответ о котором потерялся.')
    assert.deepEqual(folders(1105), [])
  })

  it('аренда истекла, пока ИИ работал: программа берёт задание снова и результат доходит', async () => {
    const { request } = makeRequest(1106)
    await ask(request)
    const task = await dispatched(1106)
    const from = net.log.length
    stand.db.sql(`UPDATE ${ANALYSES} SET lease_until = clock_timestamp() - interval '1 second' WHERE request_id = '${request}'`)
    answer(task, { verdict: 'Вывод после истёкшей аренды.', files: { 'Отчёт.txt': Buffer.from('отчёт\n') } })
    await done(1106)

    const exchanges = net.log.slice(from).filter((x) => x.path.startsWith('/analysis/jobs/'))
    const at = exchanges.findIndex((x) => x.code === 'OSP_ANALYSIS_LEASE')
    assert.ok(at >= 0, 'отправка наткнулась на истёкшую аренду')
    assert.ok(exchanges.slice(at + 1).some((x) => x.path.endsWith('/claim') && x.status === 200), 'задание взято снова')
    assert.equal(stand.row(request).attempts, 2)
    const state = await view(request)
    assert.equal(state.result.verdict, 'Вывод после истёкшей аренды.')
    assert.deepEqual(state.result.files.map((f) => f.name), ['Отчёт.txt'])
  })

  it('функция на портале выключена: выгрузка идёт, в журнале одна строка; после включения заявка выполняется', async () => {
    const off = await stand.makeApp({ off: 'ai' })
    apps.push(off)
    await off.listen({ host: '127.0.0.1', port: 0 })
    const rows = logLines('analysis_queue_unavailable').length
    const refusals = () => net.log.filter((x) => x.path === '/analysis/queue' && x.status === 503).length
    let request
    const calls = agent.calls().length
    try {
      net.port = off.server.address().port
      await until(() => refusals() > 0, 'отказ очереди')
      request = makeRequest(1107).request
      await ask(request)
      await until(() => treeOf(dirs.root).some((p) => p.endsWith('/Соглашение 1107.pdf')), 'выгрузка при выключенной функции')
      await until(() => refusals() >= 4, 'несколько опросов очереди')
      assert.equal(logLines('analysis_queue_unavailable').length, rows + 1)
      assert.equal(agent.calls().length, calls)
      assert.equal((await view(request)).job.state, 'waiting')
    } finally {
      net.port = onPort
    }
    answer(await dispatched(1107), { verdict: 'Выполнено после включения.' })
    await done(1107)
    assert.equal((await view(request)).result.verdict, 'Выполнено после включения.')
  })

  it('документ удалён во время анализа: вывод принят без ссылки на него и помечен «outdated»', async () => {
    const { request, source } = makeRequest(1109)
    const extra = addFile(request, 'Лишняя смета.pdf', pdf('лишняя смета'))
    await ask(request)
    const task = await dispatched(1109)
    stand.db.sql(`DELETE FROM public.s3_documents WHERE id = '${extra}'`)
    answer(task, { verdict: 'Вывод о документах, один из которых удалён.', documentIds: [extra, source] })
    await until(() => analysisState().job === null, 'задание закрыто')
    const state = await view(request)
    assert.equal(state.job, null, JSON.stringify(state.job))
    assert.equal(state.result.verdict, 'Вывод о документах, один из которых удалён.')
    assert.deepEqual(state.result.files.map((f) => f.id), [source])
    assert.equal(state.outdated, true)
    assert.deepEqual(folders(1109), [])
  })

  it('ответ дважды не прошёл проверку: юрист видит текст сбоя invalid_result', async () => {
    const { request } = makeRequest(1108)
    await ask(request)
    const first = await dispatched(1108)
    const wrong = { verdict: 'Вывод.', documentIds: [crypto.randomUUID()] }
    answer(first, wrong)
    const second = await dispatched(1108)
    assert.equal(second.command, 'send-message', 'повтор идёт в тот же диалог')
    assert.equal(second.job.attempt, 2)
    assert.ok(second.job.errors.length > 0)
    answer(second, wrong)
    await until(async () => (await view(request)).job?.state === 'failed', 'сбой на портале')
    await until(() => analysisState().job === null, 'задание закрыто')
    const state = await view(request)
    assert.deepEqual(state.job.failure, { code: 'invalid_result', text: 'ответ ИИ не прошёл проверку' })
    assert.equal(state.result, null)
    assert.deepEqual(folders(1108), [])
  })
})
