// Сторож выбора версии ВОР (Э2): каждое буквальное упоминание таблицы — в
// estimate-version-consumers.tsv. Не доверяем одному номеру строки: новое
// чтение в том же файле, в т. ч. точная копия старой строки, тоже требует разбора.
// Исторические миграции/схемы учтены, но не редактируются. Новая SQL-функция
// вне migration/yandex (например, Supabase) не может обойти проверку.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ROOTS = ['src', 'server', 'supabase', 'migration']
const SKIP = new Set(['node_modules', '.git', 'dist', 'coverage'])
const CODE = /\.(?:js|jsx|mjs|cjs|ts|tsx|json|sql|sh|py)$/
const TABLE = /\btender_estimate_items\b/gi
const MODES = new Set(['current', 'by-version', 'all'])

export function scanEstimateMentions(root = ROOT) {
  const mentions = []
  function walk(dir) {
    if (!fs.existsSync(dir)) return
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      // Не сканируем локальные выгрузки данных; каталоги data в src/ и server/
      // (включая списки шлюза) — исходный код и входят в список.
      const rel = path.relative(root, p).split(path.sep).join('/')
      const dataDir = ['migration/data', 'migration/dumps', 'supabase/exports'].includes(rel) ||
        (rel.startsWith('migration/') && ['exports', 'reports'].includes(e.name))
      if (e.isDirectory() && !SKIP.has(e.name) && !dataDir) walk(p)
      else if (e.isFile() && CODE.test(e.name)) {
        const file = path.relative(root, p).split(path.sep).join('/')
        fs.readFileSync(p, 'utf8').split(/\r?\n/).forEach((line, i) => {
          for (const _ of line.matchAll(TABLE)) { // eslint-disable-line no-unused-vars
            mentions.push({ file, line: i + 1, text: line.trim() })
          }
        })
      }
    }
  }
  for (const dir of ROOTS) walk(path.join(root, dir))
  return mentions
}

export function readEstimateManifest(text) {
  return text.split(/\r?\n/).filter(line => line.trim() && !line.startsWith('#')).map(line => {
    const [mode, file, ...rest] = line.split('\t')
    const source = rest.join('\t')
    if (!MODES.has(mode) || !file || !source) throw new Error('Некорректная запись списка потребителей: ' + line)
    return { mode, file, text: source }
  })
}

const key = ({ file, text }) => file + '\0' + text

// Мультимножество, а не Set: копирование уже учтённого запроса не проходит молча.
export function checkEstimateMentions(mentions, declared) {
  const remaining = new Map()
  for (const row of declared) remaining.set(key(row), [...(remaining.get(key(row)) || []), row])
  const problems = []
  for (const row of mentions) {
    const list = remaining.get(key(row))
    if (list?.length) list.pop()
    else problems.push(`${row.file}:${row.line} — не выбран охват версий: ${row.text}`)
  }
  for (const list of remaining.values()) for (const row of list) {
    problems.push(`${row.file} — устарела запись ${row.mode}: ${row.text}`)
  }
  return problems
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const declared = readEstimateManifest(fs.readFileSync(path.join(ROOT, 'scripts/estimate-version-consumers.tsv'), 'utf8'))
  const problems = checkEstimateMentions(scanEstimateMentions(), declared)
  if (problems.length) {
    console.error('Нужно проверить охват версий ВОР:\n' + problems.join('\n'))
    process.exitCode = 1
  } else {
    console.log(`Потребители версий ВОР: ${declared.length} упоминаний учтено (current / by-version / all).`)
  }
}
