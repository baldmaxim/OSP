// Работа сайдкара: отметка «жив» (alive.json) и передача заданий из send\ в диалоги Antigravity.
//
// Что гарантируется:
//   • один диалог на заявку; повторная передача идёт в тот же диалог, а если диалога больше нет или в него не пишется и с
//     третьего раза — в новый;
//   • один код передачи отправляется один раз, и после перезапуска тоже: намерение записывается до вызова. Если после
//     обрыва неизвестно, дошло ли задание, оно отправляется ещё раз — это лучше, чем не отправить;
//   • после трёх отказов agentapi в dispatch.json пишется «error», и программа не ждёт срока.
//
// Состояние — sidecar-state.json в папке данных сайдкара: { format, requests: { requestId: { conversationId } },
// sent: { "<SHA-256 кода передачи>": { intentAt, state, failures, nextAt, at, error } } }. Самого кода нет ни здесь, ни в журнале.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { UUID_RE, atomicWriteFile, isPlainObject, readJsonFile, sleep } from '../lib/util.js'
import { VERSION } from '../lib/version.js'
import { SELFCHECK_NUMBER, WORK_FORMAT, workPaths } from '../lib/workdir.js'
import { createAgentapi, envValue, findAgentapi } from './agentapi.js'
import { analysisPrompt, selfCheckPrompt, titleOf } from './prompt.js'

export const SIDECAR_STATE_FILE = 'sidecar-state.json'
export const SIDECAR_TIMINGS = { beatMs: 30_000, scanMs: 5000, retryMs: [15_000, 60_000] }
const MAX_FAILURES = 3
const MAX_RECORDS = 200

export function createSidecar({ dir, stateDir, log, env = process.env, platform = process.platform, fsp = fs.promises, now = () => new Date(), timings = {}, spawn }) {
  const times = { ...SIDECAR_TIMINGS, ...timings }
  const work = workPaths(dir)
  const stateFile = path.join(stateDir, SIDECAR_STATE_FILE)
  let state = null
  let controller = null
  let loops = []

  const save = async () => {
    await fsp.mkdir(stateDir, { recursive: true })
    await atomicWriteFile(stateFile, `${JSON.stringify(state, null, 2)}\n`, { fsp })
  }
  async function load() {
    if (state) return
    const raw = await readJsonFile(stateFile, { fsp }).catch(() => null)
    state = { format: WORK_FORMAT, requests: isPlainObject(raw?.requests) ? raw.requests : {}, sent: isPlainObject(raw?.sent) ? raw.sent : {} }
  }

  // agentapi ищется каждый раз: Antigravity мог обновиться.
  async function ready() {
    const tool = await findAgentapi({ env, platform, fsp })
    return tool && envValue(env, 'ANTIGRAVITY_LS_ADDRESS') ? tool : null
  }

  async function beat() {
    const alive = { format: WORK_FORMAT, at: now().toISOString(), pid: process.pid, version: VERSION, agentapi: Boolean(await ready()) }
    await fsp.mkdir(work.dir, { recursive: true })
    await atomicWriteFile(work.aliveFile, `${JSON.stringify(alive)}\n`, { fsp })
  }

  // Поручение из папки, годное к отправке, или null. Папка называется номером заявки; номер 0 — самопроверка установки. Путь к
  // job.json сайдкар строит сам по номеру.
  async function readTask(name) {
    if (!/^(0|[1-9][0-9]{0,14})$/.test(name)) return null
    const number = Number(name)
    const folders = work.job(number)
    const task = await readJsonFile(folders.sendFile, { fsp }).catch(() => null)
    if (task?.format !== WORK_FORMAT || ![task.code, task.jobId, task.requestId].every((id) => UUID_RE.test(String(id)))) return null
    if (task.number !== number || !Number.isInteger(task.attempt) || task.attempt < 1 || task.attempt > 2) return null
    if (!(Date.parse(task.deadlineAt) > now().getTime())) return null
    return { task, folders }
  }

  async function report(folders, task, record) {
    const current = await readJsonFile(folders.dispatchFile, { fsp }).catch(() => null)
    if (current?.code === task.code && current.state === record.state) return
    const body = { format: WORK_FORMAT, code: task.code, state: record.state, at: record.at, error: record.error ?? null }
    // Папку поручения программа уже могла убрать: заново она не создаётся.
    await atomicWriteFile(folders.dispatchFile, `${JSON.stringify(body)}\n`, { fsp }).catch((err) => { if (err?.code !== 'ENOENT') throw err })
  }

  // lastTry — последняя попытка: известный диалог, в который не пишется, заменяется новым.
  async function deliver(api, task, folders, lastTry) {
    const prompt = (task.number === SELFCHECK_NUMBER ? selfCheckPrompt : analysisPrompt)(folders.jobFile, task.code)
    const known = lastTry ? null : state.requests[task.requestId]?.conversationId
    if (known) {
      try {
        await api.sendMessage(known, prompt)
        return known
      } catch (err) {
        if (!err.notFound) throw err
        log.info('sidecar_conversation_gone', { number: task.number })
      }
    }
    return api.newConversation(titleOf(task.number), prompt)
  }

  async function dispatch({ task, folders }, tool) {
    const key = crypto.createHash('sha256').update(task.code).digest('hex')
    const record = state.sent[key] ?? { failures: 0 }
    if (record.state) return report(folders, task, record)
    if (record.nextAt && Date.parse(record.nextAt) > now().getTime()) return
    record.intentAt = now().toISOString()
    state.sent[key] = record
    for (const old of Object.keys(state.sent).slice(0, -MAX_RECORDS)) delete state.sent[old]
    await save()
    try {
      const conversationId = await deliver(createAgentapi(tool, { env, ...(spawn ? { spawn } : {}) }), task, folders, record.failures >= MAX_FAILURES - 1)
      state.requests[task.requestId] = { conversationId }
      Object.assign(record, { state: 'sent', at: now().toISOString(), error: null })
      log.info('sidecar_sent', { number: task.number, attempt: task.attempt })
    } catch (err) {
      record.failures += 1
      log.warn('sidecar_send_failed', { number: task.number, attempt: task.attempt, failures: record.failures, message: err?.name === 'AgentapiError' ? err.message : 'сбой сайдкара' })
      if (record.failures >= MAX_FAILURES) Object.assign(record, { state: 'error', at: now().toISOString(), error: err?.name === 'AgentapiError' ? err.message : 'сбой сайдкара' })
      else record.nextAt = new Date(now().getTime() + times.retryMs[record.failures - 1]).toISOString()
    }
    await save()
    if (record.state) await report(folders, task, record)
  }

  // Один проход по send\. Без готового agentapi поручения не трогаются.
  async function scan() {
    await load()
    const tool = await ready()
    if (!tool) return
    const names = await fsp.readdir(work.sends).catch((err) => { if (err?.code === 'ENOENT') return []; throw err })
    for (const name of names) {
      const task = await readTask(name)
      if (task) await dispatch(task, tool)
    }
  }

  async function loop(step, ms, signal, event) {
    while (!signal.aborted) {
      try {
        await sleep(ms, signal)
      } catch {
        return
      }
      await step().catch((err) => log.warn(event, { code: err?.code ?? null }))
    }
  }

  return {
    beat,
    scan,
    // Отметка и проход по заданиям — отдельными циклами: долгий вызов agentapi отметку не задерживает.
    async start() {
      controller = new AbortController()
      await beat().catch((err) => log.warn('sidecar_beat_failed', { code: err?.code ?? null }))
      loops = [loop(beat, times.beatMs, controller.signal, 'sidecar_beat_failed'), loop(scan, times.scanMs, controller.signal, 'sidecar_scan_failed')]
    },
    async stop() {
      controller?.abort()
      await Promise.allSettled(loops)
      loops = []
    },
  }
}
