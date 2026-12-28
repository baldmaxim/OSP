// Подделка agentapi для тестов: agentapi.bat того же вида, что на ПК, и «language_server.exe» — сценарий Node. Вызовы
// пишутся в calls.jsonl; поведение задаёт control.json: { fail, notFound, answer, leak }.
import fs from 'node:fs'
import path from 'node:path'

const SCRIPT = `#!${process.execPath}
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const home = path.dirname(__filename)
const read = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback } }
const control = read(path.join(home, 'control.json'), {})
const [first, command, ...rest] = process.argv.slice(2)
const state = read(path.join(home, 'sidecar-data.txt'), null)
const sidecarState = state ? read(state.file, null) : null
fs.appendFileSync(path.join(home, 'calls.jsonl'), JSON.stringify({ first, command, args: rest, sidecarState }) + '\\n')
const fail = (error) => { process.stdout.write(JSON.stringify({ response: {}, error })); process.stderr.write(String(process.env.ANTIGRAVITY_CSRF_TOKEN)); process.exit(1) }
if (control.fail) fail(control.leak ? 'сбой ' + process.env.ANTIGRAVITY_LS_ADDRESS + ' ' + process.env.ANTIGRAVITY_CSRF_TOKEN : 'сбой')
if (command === 'send-message' && control.failSend) fail('rpc error: code = Unavailable')
if (command === 'send-message' && control.notFound) fail('rpc error: code = NotFound desc = not_found: trajectory not found')
const prompt = rest[rest.length - 1]
const jobFile = prompt.split('\\n')[1]
if (control.answer) {
  const job = read(jobFile, null)
  if (job) {
    fs.writeFileSync(path.join(job.outputDir, 'Отчёт.md'), '# Отчёт\\n')
    const data = { format: 1, jobId: job.jobId, code: /"code": "([^"]+)"/.exec(prompt)?.[1], verdict: 'Проверено документов: ' + job.files.length, files: ['Отчёт.md'], documentIds: [job.files[0].id] }
    fs.writeFileSync(job.resultFile + '.tmp', JSON.stringify(data))
    fs.renameSync(job.resultFile + '.tmp', job.resultFile)
  }
}
const id = crypto.randomUUID()
process.stdout.write(JSON.stringify(command === 'new-conversation' ? { response: { newConversation: { conversationId: id } } } : { response: {} }))
`

export function fakeAgentapi(base) {
  const home = path.join(base, 'antigravity')
  const bin = path.join(home, 'bin')
  fs.mkdirSync(bin, { recursive: true })
  const exe = path.join(home, 'language_server.exe')
  fs.writeFileSync(exe, SCRIPT, { mode: 0o755 })
  fs.writeFileSync(path.join(bin, 'agentapi.bat'), '@echo off\r\n"%FAKE_ANTIGRAVITY%/language_server.exe" agentapi %*\r\n')
  const callsFile = path.join(home, 'calls.jsonl')
  return {
    home,
    bin,
    exe,
    env: (extra = {}) => ({ PATH: bin, FAKE_ANTIGRAVITY: home, ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:54321', ANTIGRAVITY_CSRF_TOKEN: 'жетон-проверки', ...extra }),
    control: (data) => fs.writeFileSync(path.join(home, 'control.json'), JSON.stringify(data)),
    // Чтобы подделка записывала состояние сайдкара на момент вызова.
    watchState: (file) => fs.writeFileSync(path.join(home, 'sidecar-data.txt'), JSON.stringify({ file })),
    calls: () => (fs.existsSync(callsFile) ? fs.readFileSync(callsFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []),
  }
}
