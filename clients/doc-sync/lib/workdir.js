// Рабочая папка «ИИ-анализа» — общий словарь программы и сайдкара (docs/DOC_CHECK_AI.md, разд. 4): имена файлов, формат и
// признак «сайдкар готов». Модуль грузится и сайдкаром, поэтому ничего из программы выгрузки не импортирует.
//
//   <dir>/alive.json                    пишет сайдкар
//   <dir>/rules/Правила анализа.md      ставит установка, меняет владелец
//   <dir>/jobs/<номер>/job.json         пишет программа, читает агент
//   <dir>/output/<номер>/               создаёт программа, пишет агент
//   <dir>/send/<номер>/send.json        пишет программа, читает сайдкар
//   <dir>/send/<номер>/dispatch.json    пишет сайдкар, читает программа
//
// Агенту открыта на запись только output: задание и правила изменить он не может. Папка send закрыта ему совсем: в ней код
// передачи, без которого ответ не принимается.
import os from 'node:os'
import path from 'node:path'

export const WORK_FORMAT = 1
export const WORK_DIR_NAME = 'osp-ai-analysis'
export const ALIVE_MAX_AGE_MS = 120_000
export const JOB_FILE = 'job.json'
export const SEND_FILE = 'send.json'
export const DISPATCH_FILE = 'dispatch.json'
export const RESULT_FILE = 'result.json'
export const RULES_FILE = 'Правила анализа.md'
// Номер «заявки» самопроверки: у настоящих заявок номера начинаются с единицы.
export const SELFCHECK_NUMBER = 0

export function defaultAnalysisDir({ env = process.env, platform = process.platform, homedir = os.homedir() } = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix
  const base = platform === 'win32'
    ? env.LOCALAPPDATA || p.join(homedir, 'AppData', 'Local')
    : env.XDG_DATA_HOME || p.join(homedir, '.local', 'share')
  return p.join(base, WORK_DIR_NAME)
}

export function workPaths(dir) {
  const jobs = path.join(dir, 'jobs')
  const outputs = path.join(dir, 'output')
  const sends = path.join(dir, 'send')
  const rules = path.join(dir, 'rules')
  return {
    dir,
    jobs,
    outputs,
    sends,
    rules,
    rulesFile: path.join(rules, RULES_FILE),
    aliveFile: path.join(dir, 'alive.json'),
    job(number) {
      const folder = path.join(jobs, String(number))
      const output = path.join(outputs, String(number))
      const send = path.join(sends, String(number))
      return {
        folder, jobFile: path.join(folder, JOB_FILE),
        output, resultFile: path.join(output, RESULT_FILE),
        send, sendFile: path.join(send, SEND_FILE), dispatchFile: path.join(send, DISPATCH_FILE),
      }
    },
  }
}

// Сайдкар готов принимать задания: отметка свежая и agentapi ему доступен.
export function sidecarState(alive, nowMs) {
  const at = typeof alive?.at === 'string' ? Date.parse(alive.at) : NaN
  const fresh = alive?.format === WORK_FORMAT && Number.isFinite(at) && nowMs - at <= ALIVE_MAX_AGE_MS
  return { alive: fresh, agentapi: fresh && alive.agentapi === true, ready: fresh && alive.agentapi === true, at: Number.isFinite(at) ? alive.at : null }
}
