// Управление Antigravity через agentapi. На ПК это agentapi.bat, который вызывает language_server.exe с первым аргументом
// agentapi; .bat Node без оболочки не запускает, а оболочка с путями и текстом запроса не используется, поэтому из .bat
// берётся путь к exe. Значения переменных окружения и вывод agentapi в ошибки и журнал не попадают: там адрес и токен.
import { spawn as nodeSpawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { isPlainObject } from '../lib/util.js'

export const CALL_TIMEOUT_MS = 120_000
const OUTPUT_MAX = 1024 * 1024
const UUID_ANY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Переменная окружения без учёта регистра: на Windows PATH бывает «Path».
export function envValue(env, name) {
  const found = Object.keys(env).find((key) => key.toUpperCase() === name.toUpperCase())
  return found === undefined ? undefined : env[found]
}

const isFile = (file, fsp) => fsp.stat(file).then((st) => st.isFile(), () => false)

async function firstFile(dirs, name, fsp) {
  for (const dir of dirs) {
    const file = path.join(dir, name)
    if (await isFile(file, fsp)) return file
  }
  return null
}

// Путь к exe из строки «"…\language_server.exe" agentapi %*»; %ИМЯ% раскрывается из окружения.
export function exeFromBat(text, env) {
  const quoted = /"([^"\r\n]+)"\s+agentapi\b/i.exec(text)?.[1]
  if (!quoted) return null
  let unknown = false
  const expanded = quoted.replace(/%([^%]+)%/g, (all, name) => {
    const value = envValue(env, name)
    if (value === undefined) unknown = true
    return value ?? all
  })
  return unknown ? null : expanded
}

// Сначала exe во всех папках списка, затем .bat.
async function findIn(dirs, env, fsp) {
  const exe = await firstFile(dirs, 'agentapi.exe', fsp)
  if (exe) return { command: exe, args: [] }
  const bat = await firstFile(dirs, 'agentapi.bat', fsp)
  if (!bat) return null
  const target = exeFromBat(await fsp.readFile(bat, 'utf8').catch(() => ''), env)
  return target && await isFile(target, fsp) ? { command: target, args: ['agentapi'] } : null
}

// -> { command, args } или null: agentapi не найден. Ищется в PATH, затем в папке приложения в профиле: в PATH сайдкара её
// может не быть.
export async function findAgentapi({ env = process.env, platform = process.platform, fsp = fs.promises } = {}) {
  const inPath = String(envValue(env, 'PATH') ?? '').split(platform === 'win32' ? ';' : ':').map((dir) => dir.replace(/^"|"$/g, '')).filter(Boolean)
  const profile = envValue(env, 'USERPROFILE')
  return await findIn(inPath, env, fsp) ?? (profile ? findIn([path.join(profile, '.gemini', 'antigravity', 'bin')], env, fsp) : null)
}

export class AgentapiError extends Error {
  constructor(message, { notFound = false } = {}) {
    super(message)
    this.name = 'AgentapiError'
    this.notFound = notFound
  }
}

// Номер диалога в ответе: где бы он ни лежал; поле с именем вроде conversationId предпочтительнее прочих.
export function conversationIdOf(data) {
  let any = null
  const walk = (value, name, depth) => {
    if (typeof value === 'string') {
      if (!UUID_ANY.test(value)) return null
      if (/conversation_?id$/i.test(name)) return value
      any ??= value
      return null
    }
    if (depth > 8 || (!Array.isArray(value) && !isPlainObject(value))) return null
    for (const [key, inner] of Object.entries(value)) {
      const found = walk(inner, key, depth + 1)
      if (found) return found
    }
    return null
  }
  return walk(data, '', 0) ?? any
}

function call(tool, args, { env, spawn, timeoutMs }) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(tool.command, [...tool.args, ...args], { env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch {
      reject(new AgentapiError('agentapi не запускается'))
      return
    }
    let out = ''
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill() }, timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { if (out.length < OUTPUT_MAX) out += chunk })
    child.stderr.resume()
    child.on('error', () => { clearTimeout(timer); reject(new AgentapiError('agentapi не запускается')) })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (timedOut) return reject(new AgentapiError('agentapi не ответил вовремя'))
      let data = null
      try {
        data = JSON.parse(out)
      } catch { /* не JSON */ }
      if (code !== 0 || data?.error) return reject(new AgentapiError(`Antigravity отклонил запрос (код ${code})`, { notFound: /code = NotFound/.test(String(data?.error ?? '')) }))
      resolve(data)
    })
  })
}

export function createAgentapi(tool, { env = process.env, spawn = nodeSpawn, timeoutMs = CALL_TIMEOUT_MS } = {}) {
  const options = { env, spawn, timeoutMs }
  return {
    async newConversation(title, prompt) {
      const id = conversationIdOf(await call(tool, ['new-conversation', `--title=${title}`, prompt], options))
      if (!id) throw new AgentapiError('в ответе agentapi нет номера диалога')
      return id
    },
    async sendMessage(conversationId, text) {
      await call(tool, ['send-message', conversationId, text], options)
    },
  }
}
