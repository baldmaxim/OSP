// Общая обстановка тестов «ИИ-анализа»: настоящая раскладка файлов заявки против фальшивого API, рабочая папка и подделка
// агента, пишущего в output.
import fs from 'node:fs'
import path from 'node:path'
import { createAnalysisService } from '../../../clients/doc-sync/lib/analysis.js'
import { workPaths } from '../../../clients/doc-sync/lib/workdir.js'
import { writeZip } from '../../../clients/doc-sync/build/zip.js'
import { makeApplyEnv, storedFile } from './helpers.mjs'
import { TEST_KEY } from './fake-api.mjs'

export const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
export const writeJson = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(data)}\n`)
}

export const docxBytes = async (text) => writeZip([
  { name: '[Content_Types].xml', data: Buffer.from('<Types/>') },
  { name: 'word/document.xml', data: Buffer.from(`<document>${text}</document>`) },
])

// Заявка с двумя своими файлами и записью реестра с одним файлом.
export function seedRequest(api, { n = 1, files } = {}) {
  const own = files ?? [
    storedFile(api, { n: n * 10, name: 'Проект соглашения.docx' }),
    storedFile(api, { n: n * 10 + 1, name: 'Смета.xlsx' }),
  ]
  const contractId = api.addContract({ n, files: [storedFile(api, { n: n * 10 + 2, name: 'Договор.pdf' })] })
  const requestId = api.addRequest({ n, files: own, contractId })
  return { requestId, contractId, files: own }
}

export async function makeAnalysisEnv(api, { timeoutMin = 60, apiOptions = {}, engine } = {}) {
  const env = await makeApplyEnv(api, { apiOptions, engine })
  const dir = path.join(env.base, 'work')
  env.config.analysis = { enabled: true, dir, timeoutMin }
  env.work = workPaths(dir)
  env.stateFile = path.join(env.buffer.dir, 'analysis.json')
  env.state = () => readJson(env.stateFile)
  env.advance = (ms) => { env.clock.value = new Date(env.clock.value.getTime() + ms) }
  env.alive = (patch = {}) => writeJson(env.work.aliveFile, { format: 1, at: env.clock.value.toISOString(), pid: 1, version: 'тест', agentapi: true, ...patch })
  env.statuses = []
  env.service = (extra = {}) => createAnalysisService({
    api: env.api, buffer: env.buffer.facade(), config: env.config, log: env.log, syncDir: env.buffer.dir, now: () => new Date(env.clock.value),
    getKey: () => TEST_KEY, onStatus: (s) => env.statuses.push(s), ...extra,
  })
  // Шаги подряд, пока служба просит продолжать сразу.
  env.drive = async (service) => {
    for (let i = 0; i < 20; i += 1) {
      const next = await service.tick()
      if (next !== 'now') return next
    }
    throw new Error('служба не останавливается')
  }
  // Время идёт, а программа работает: часы двигаются шагами меньше порога простоя.
  env.pass = async (service, ms, step = 5 * 60_000) => {
    for (let left = ms; left > 0; left -= step) {
      env.advance(Math.min(left, step))
      env.alive()
      await env.drive(service)
    }
  }
  // Отметка сайдкара о передаче действующего поручения.
  env.mark = (state, { number = 1 } = {}) => writeJson(env.folder(number).dispatchFile, { format: 1, code: env.send(number).code, state, at: env.clock.value.toISOString(), error: null })
  env.folder = (number = 1) => env.work.job(number)
  env.job = (number = 1) => readJson(env.folder(number).jobFile)
  env.send = (number = 1) => readJson(env.folder(number).sendFile)
  env.logged = (event) => env.log.records.filter((r) => r.event === event)
  return env
}

// Ответ агента: files — { «имя»: байты } кладутся в output; result — поля result.json поверх верных.
export function answer(env, { number = 1, files = {}, result = {} } = {}) {
  const job = env.job(number)
  for (const [name, bytes] of Object.entries(files)) fs.writeFileSync(path.join(job.outputDir, name), bytes)
  const data = { format: 1, jobId: job.jobId, code: env.send(number).code, verdict: 'Расхождений в датах не найдено.', files: Object.keys(files), documentIds: [], ...result }
  fs.writeFileSync(job.resultFile, JSON.stringify(data))
  return data
}
