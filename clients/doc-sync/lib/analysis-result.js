// Проверка ответа агента (analysis.js). Агент не доверенный: он читал документы подрядчиков и мог быть сбит указаниями из них.
// Что гарантируется для того, что уходит на портал:
//   • имена берутся только прямо из output; это обычные файлы — не ссылки, не junction и не жёсткие ссылки, их настоящий
//     путь остаётся в output;
//   • тип — из короткого списка и соответствует содержимому, размер ограничен;
//   • каждый файл читается один раз: проверенные байты и есть отправляемые;
//   • documentIds — только из собственной копии задания;
//   • ключа портала нет ни в вердикте, ни в именах, ни в байтах файлов, в том числе внутри docx и xlsx.
// Сжатые потоки внутри pdf и png не разбираются.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { listZip, readEntry } from './unzip.js'
import { isPlainObject } from './util.js'

export const FILE_MAX_BYTES = 25 * 1024 * 1024
export const ANSWER_MAX_BYTES = 1024 * 1024
export const MAX_ITEMS = 20
export const VERDICT_MAX = 20_000
const UNPACKED_MAX_BYTES = 200 * 1024 * 1024
const ZIP_MAX_ENTRIES = 5000

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const startsWith = (bytes, signature) => bytes.subarray(0, signature.length).equals(Buffer.from(signature))
const isText = (bytes) => {
  if (bytes.includes(0)) return false
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return true
  } catch {
    return false
  }
}
const officeFile = (folder) => (bytes) => {
  try {
    const names = listZip(bytes).map((e) => e.name)
    return names.includes('[Content_Types].xml') && names.some((n) => n.startsWith(`${folder}/`))
  } catch {
    return false
  }
}
const TYPES = {
  pdf: { mime: 'application/pdf', matches: (b) => startsWith(b, '%PDF-') },
  docx: { mime: DOCX, matches: officeFile('word') },
  xlsx: { mime: XLSX, matches: officeFile('xl') },
  md: { mime: 'text/markdown', matches: isText },
  txt: { mime: 'text/plain', matches: isText },
  png: { mime: 'image/png', matches: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  jpg: { mime: 'image/jpeg', matches: (b) => startsWith(b, [0xff, 0xd8, 0xff]) },
  jpeg: { mime: 'image/jpeg', matches: (b) => startsWith(b, [0xff, 0xd8, 0xff]) },
}

// Вид ключа портала и сам действующий ключ.
const KEY_LIKE = /osp_[A-Za-z0-9_-]{8,}/
export const textHasKey = (text, key) => KEY_LIKE.test(text) || Boolean(key && text.includes(key))
export const bytesHaveKey = (bytes, key) => [bytes.toString('latin1'), bytes.toString('utf16le'), bytes.subarray(1).toString('utf16le')].some((text) => textHasKey(text, key))

// 'key' | 'broken' | null. Вложенные архивы (встроенные в документ книги) разбираются тоже.
async function scanZip(bytes, key, budget, depth) {
  try {
    const entries = listZip(bytes)
    if (entries.length > ZIP_MAX_ENTRIES) return 'broken'
    for (const entry of entries) {
      if (textHasKey(entry.name, key)) return 'key'
      if (entry.name.endsWith('/')) continue
      budget.left -= entry.size
      if (budget.left < 0) return 'broken'
      const data = await readEntry(bytes, entry)
      if (bytesHaveKey(data, key)) return 'key'
      if (depth > 0 && startsWith(data, [0x50, 0x4b, 0x03, 0x04])) {
        const inner = await scanZip(data, key, budget, depth - 1)
        if (inner) return inner
      }
    }
    return null
  } catch {
    return 'broken'
  }
}

const BAD_NAME = /[<>:"/\\|?*]/
const hasControl = (text) => [...text].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)

// Только имя файла, лежащего прямо в output: без путей, потоков NTFS и хвостов, которые Windows отбрасывает.
function nameProblem(name) {
  if (typeof name !== 'string' || !name || name.length > 200 || !name.isWellFormed()) return 'имя файла пустое, слишком длинное или повреждённое'
  if (BAD_NAME.test(name) || hasControl(name) || /[. ]$/.test(name) || name.startsWith(' ')) return 'в files нужны имена файлов прямо из output, без путей и особых знаков'
  if (/^result\.json(\.tmp)?$/i.test(name)) return 'result.json не может быть приложенным файлом'
  return null
}

const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)

// Путь сверяется от рабочей папки: ссылкой не должна оказаться ни папка номера, ни вся output.
async function outputProblem(output, fsp) {
  const st = await fsp.lstat(output).catch(() => null)
  if (!st || !st.isDirectory()) return 'папки output нет или это ссылка'
  const real = await fsp.realpath(output)
  const outputs = path.dirname(output)
  const work = await fsp.realpath(path.dirname(outputs))
  return samePath(real, path.join(work, path.basename(outputs), path.basename(output))) ? null : 'папка output ведёт в другое место'
}

// Читает файл из output один раз: { bytes } или { problem }.
async function readOutputFile(output, name, fsp) {
  const file = path.join(output, name)
  const link = await fsp.lstat(file).catch(() => null)
  if (!link) return { problem: 'файла из files нет в output' }
  if (link.isSymbolicLink() || !link.isFile()) return { problem: 'в output должен быть обычный файл, а не ссылка или папка' }
  if (link.nlink > 1) return { problem: 'жёсткая ссылка на другой файл не принимается' }
  if (!samePath(await fsp.realpath(file), path.join(await fsp.realpath(output), name))) return { problem: 'файл ведёт за пределы output' }
  if (link.size < 1 || link.size > FILE_MAX_BYTES) return { problem: 'файл пуст или больше 25 МиБ' }
  const bytes = await fsp.readFile(file)
  if (bytes.length < 1 || bytes.length > FILE_MAX_BYTES) return { problem: 'файл пуст или больше 25 МиБ' }
  return { bytes }
}

// result.json: { state: 'none' } | { state: 'unreadable', mtimeMs } | { state: 'ok', data, mtimeMs }.
export async function readAnswer(resultFile, { fsp = fs.promises } = {}) {
  let st
  try {
    st = await fsp.lstat(resultFile)
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return { state: 'none' }
    throw err
  }
  const unreadable = { state: 'unreadable', mtimeMs: st.mtimeMs }
  if (!st.isFile() || st.nlink > 1 || st.size > ANSWER_MAX_BYTES) return unreadable
  try {
    const text = await fsp.readFile(resultFile, 'utf8')
    const data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
    return isPlainObject(data) ? { state: 'ok', data, mtimeMs: st.mtimeMs } : unreadable
  } catch {
    return unreadable
  }
}

const stringList = (value) => (value === undefined || value === null ? [] : Array.isArray(value) && value.every((v) => typeof v === 'string') ? value : null)
const repeated = (list) => new Set(list).size !== list.length

// -> { errors: [] , verdict, documentIds, files: [{ name, mime, size, sha256, bytes }] }. Тексты ошибок уходят агенту в
// задание, поэтому значений из ответа они не повторяют.
export async function checkAnswer({ data, jobId, documentIds: allowed, output, key, fsp = fs.promises }) {
  const errors = []
  const fail = (text) => { if (!errors.includes(text)) errors.push(text) }
  if (data.format !== 1) fail('format должен быть числом 1')
  if (data.jobId !== jobId) fail('jobId не тот, что в задании')
  const verdict = typeof data.verdict === 'string' ? data.verdict.trim() : ''
  if (!verdict) fail('verdict пуст')
  else if ([...verdict].length > VERDICT_MAX) fail(`verdict длиннее ${VERDICT_MAX} знаков`)
  else if (!verdict.isWellFormed() || verdict.includes('\0')) fail('в verdict недопустимые знаки')
  else if (textHasKey(verdict, key)) fail('в verdict есть ключ доступа: такие значения в ответ не включаются')

  const names = stringList(data.files)
  const ids = stringList(data.documentIds)
  if (!names) fail('files — список имён файлов')
  if (!ids) fail('documentIds — список ID из задания')
  if ((names?.length ?? 0) + (ids?.length ?? 0) > MAX_ITEMS) return { errors: [...errors, `в files и documentIds вместе не больше ${MAX_ITEMS} записей`] }
  if (ids && repeated(ids)) fail('в documentIds есть повторы')
  if (ids?.some((id) => !allowed.includes(id))) fail('в documentIds есть ID, которого нет в files задания; веб-адреса и чужие файлы не принимаются')
  if (names && repeated(names.map((n) => n.toLowerCase()))) fail('в files есть повторы')

  const files = []
  const outputBad = names?.length ? await outputProblem(output, fsp) : null
  if (outputBad) fail(outputBad)
  for (const name of outputBad ? [] : names ?? []) {
    const bad = nameProblem(name)
    if (bad) { fail(bad); continue }
    if (textHasKey(name, key)) { fail('в имени файла есть ключ доступа'); continue }
    const type = TYPES[path.extname(name).slice(1).toLowerCase()]
    if (!type) { fail('тип файла не разрешён: годятся pdf, docx, xlsx, md, txt, png, jpg'); continue }
    const read = await readOutputFile(output, name, fsp)
    if (read.problem) { fail(read.problem); continue }
    const { bytes } = read
    if (!type.matches(bytes)) { fail('содержимое файла не соответствует его расширению'); continue }
    let found = bytesHaveKey(bytes, key) ? 'key' : null
    if (!found && startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) found = await scanZip(bytes, key, { left: UNPACKED_MAX_BYTES }, 2)
    if (found === 'key') { fail('в файле есть ключ доступа: такие значения в ответ не включаются'); continue }
    if (found === 'broken') { fail('файл-архив не читается целиком, проверить его нельзя'); continue }
    files.push({ name, mime: type.mime, size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), bytes })
  }
  return { errors, verdict, documentIds: ids ?? [], files }
}
