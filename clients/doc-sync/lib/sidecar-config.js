// sidecar.json — описание сайдкара «ОСП — ИИ-анализ» для Antigravity и права диалогов, которые он создаёт. Права — только
// разрешения: читать архив, папку правил и папку заданий, писать только в output — папку ответов. Рабочая папка диалогов —
// тоже только output: файлы рабочей папки приложения по умолчанию открыты и на запись. Команды, сеть и MCP не разрешаются.
import os from 'node:os'
import path from 'node:path'

export const SIDECAR_ID = 'osp-ai-analysis'
export const SIDECAR_NAME = 'ОСП — ИИ-анализ'

export function sidecarFile({ env = process.env, homedir = os.homedir() } = {}) {
  return path.join(env.USERPROFILE || homedir, '.gemini', 'config', 'sidecars', SIDECAR_ID, 'sidecar.json')
}

const hasControl = (text) => [...text].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)

// Путь в виде правила прав. На Windows приложение перед сравнением отбрасывает букву диска и меняет «\» на «/». Скобка «)»
// оборвала бы правило, поэтому такой путь не принимается.
export function rulePath(file) {
  const text = String(file)
  if (text.includes(')') || hasControl(text)) throw new Error(`Путь «${text}» нельзя записать в права Antigravity: в нём есть «)» или управляющий знак. Выберите папку без них.`)
  return text.replace(/^[A-Za-z]:/, '').replaceAll('\\', '/')
}

export function folderUri(dir) {
  const parts = String(dir).replaceAll('\\', '/').split('/')
  const encoded = parts.map((part, i) => (i === 0 && /^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part))).join('/')
  if (encoded.startsWith('//')) return `file:${encoded}`
  return `file://${encoded.startsWith('/') ? '' : '/'}${encoded}`
}

// paths — разбор путей (тесты подставляют path.win32).
export function sidecarConfig({ installDir, dir, root, paths: p = path }) {
  const output = p.join(dir, 'output')
  const read = [root, p.join(dir, 'rules'), p.join(dir, 'jobs')]
  return {
    display_name: SIDECAR_NAME,
    description: 'Передаёт ИИ запросы «ИИ-анализ» по заявкам ДП/ДС. Ключа и доступа к порталу не имеет.',
    command: p.join(installDir, 'node.exe'),
    args: [p.join(installDir, 'app', 'sidecar', 'main.js'), '--dir', dir],
    restart_policy: 'always',
    agent_permissions: {
      workspace_uris: [folderUri(output)],
      access_grants: [...read.map((folder) => `read_file(${rulePath(folder)})`), `write_file(${rulePath(output)})`],
    },
  }
}
