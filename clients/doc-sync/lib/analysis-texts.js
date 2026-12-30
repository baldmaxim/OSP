// Тексты файлов Word и Excel рядом с заданием «ИИ-анализа»: jobs/<номер>/texts/<ID файла>.md (docs/DOC_CHECK_AI.md, разд. 4). Агент
// открыть такие файлы сам не может. «.md», приложенный к файлу на портале, важнее: его текст и передаётся.
//
// Файл, который разобрать не удалось, задания не останавливает: mdPath остаётся null, и агент называет документ непрочитанным.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MAX_TEXT, hasOfficeText } from './office-text.js'
import { atomicWriteFile } from './util.js'

export const TEXTS_DIR = 'texts'
const MAX_FILE = 100 * 1024 * 1024
const MAX_OUTPUT = MAX_TEXT * 4
const RUN_FILE = fileURLToPath(new URL('./office-text-run.js', import.meta.url))
export const TEXT_LIMITS = { ms: 120_000, memoryMb: 1024 }

// Разбор — в отдельном процессе с пределом времени и памяти. Файлы приходят от подрядчиков: испорченный или нарочно собранный документ
// не должен остановить программу, а долгий разбор — задержать продление задания. Поток (worker_threads) не подходит: при нехватке
// памяти Node может оборвать и весь процесс.
export function textInProcess(name, file, { ms, memoryMb } = TEXT_LIMITS) {
  return new Promise((resolve, reject) => {
    const args = [`--max-old-space-size=${memoryMb}`, RUN_FILE, file, name]
    execFile(process.execPath, args, { timeout: ms, killSignal: 'SIGKILL', maxBuffer: MAX_OUTPUT, windowsHide: true, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (!err) resolve(stdout)
      else if (err.killed) reject(new Error('разбор файла занял слишком много времени'))
      else if (err.code === 1 && stderr) reject(new Error(stderr.slice(0, 300)))
      else reject(new Error(`разбор файла прервался (${err.signal ?? err.code})`))
    })
  })
}

// files — документы задания; folder — папка задания. -> те же документы с заполненным mdPath. Повтор пишет те же файлы заново.
export async function writeTexts({ folder, files, fsp = fs.promises, limits = TEXT_LIMITS, onError = () => {} }) {
  const dir = path.join(folder, TEXTS_DIR)
  const out = []
  for (const file of files) {
    const own = path.join(dir, `${file.id}.md`)
    if ((file.mdPath && file.mdPath !== own) || !hasOfficeText(file.name)) { out.push(file); continue }
    let mdPath = null
    try {
      if (file.size > MAX_FILE) throw new Error('файл слишком большой')
      const text = await textInProcess(file.name, file.path, limits)
      await fsp.mkdir(dir, { recursive: true })
      await atomicWriteFile(own, text, { fsp })
      mdPath = own
    } catch (err) {
      onError(file, err)
    }
    out.push({ ...file, mdPath })
  }
  return out
}
