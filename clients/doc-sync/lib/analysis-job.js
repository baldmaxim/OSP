// Готовность папки заявки к анализу и пути файлов для задания (analysis.js). Ничего не меняет и не копирует: анализируется
// уже скачанная папка. Вызывается только под взаимным исключением с раскладкой (runner.js), поэтому файлы в это время не
// переезжают.
//
// Папка готова, когда пакет заявки принят, отпечаток корпуса из принятых пакетов равен значению портала и каждый файл
// корпуса лежит на диске с байтами портала: состояние «ok», размер совпал, при другом времени изменения — и SHA-256.
// У файла, изменённого на ПК, берётся оригинал с портала рядом (originalPath), а не правка сотрудника.
import fs from 'node:fs'
import path from 'node:path'
import { normalizeLayout } from './apply.js'
import { corpusFromPackages, corpusHashOf } from './corpus.js'
import { hashFile } from './download.js'
import { CARD_FILE, CORRESPONDENCE_FILE, DISCUSSION_DIR, joinRel, relToAbs } from './layout.js'

const BUSY_OR_GONE = new Set(['ENOENT', 'ENOTDIR', 'EBUSY', 'EPERM', 'EACCES'])
const sameTime = (a, b) => Math.floor(a) === Math.floor(b)

// Обычный файл по полному пути или null: нет, занят, папка, ссылка.
async function regularFile(file, fsp) {
  try {
    const st = await fsp.lstat(file)
    return st.isFile() ? st : null
  } catch (err) {
    if (BUSY_OR_GONE.has(err?.code)) return null
    throw err
  }
}

// Файл, чьи байты равны ожидаемым: { path, size, mtimeMs, sha256 } или null. mtimeMs — записанное время изменения: при
// совпадении с ним SHA-256 заново не считается.
async function verified({ file, size, sha256, mtimeMs = null }, fsp) {
  const st = await regularFile(file, fsp)
  if (!st || st.size !== size) return null
  if (mtimeMs === null || !sameTime(st.mtimeMs, mtimeMs)) {
    try {
      if ((await hashFile(file)).sha256 !== sha256) return null
    } catch (err) {
      if (BUSY_OR_GONE.has(err?.code)) return null
      throw err
    }
  }
  return { path: file, size: st.size, mtimeMs: st.mtimeMs, sha256 }
}

async function locate(root, rec, fsp) {
  // Удалённый или заменённый на портале файл лежит в «9. Редакции»: документом заявки он больше не является.
  if (!rec || rec.unlinked || rec.goneAt || rec.state !== 'ok' || !rec.sha256) return null
  const at = (rel) => relToAbs(root, rel)
  if (!rec.modifiedOnPc && rec.path) {
    const own = await verified({ file: at(rec.path), size: rec.size, sha256: rec.sha256, mtimeMs: rec.mtimeMs }, fsp)
    if (own) return own
  }
  // Изменён на ПК (в том числе правка, которую шаг 0 ещё не отметил): годится только оригинал с портала.
  return rec.originalPath ? verified({ file: at(rec.originalPath), size: rec.size, sha256: rec.sha256 }, fsp) : null
}

// Принятый пакет заявки и корпус по принятым пакетам. Запись, исчезнувшая из выгрузки, цепочку обрывает, как на портале.
export async function acceptedCorpus(buffer, requestId) {
  const record = await buffer.readEntity('request', requestId)
  if (!record?.package || record.marks?.missingSince) return null
  const corpus = await corpusFromPackages(record.package, async (id) => {
    const contract = await buffer.readEntity('contract', id)
    return contract && !contract.marks?.missingSince ? contract.package : null
  })
  return { record, corpus, hash: corpusHashOf(corpus) }
}

// Пути файлов корпуса на диске. items — элементы корпуса { id, section, recordId, name }.
// -> { ready: true, files, stats, removed } | { ready: false, gone, reason }. gone — файла нет в хранилище портала: ждать нечего.
// repeat — повторная передача того же задания: документы, которых на портале больше нет, в files не входят и перечислены в
// removed: [{ id, name }].
// Остальное (занят, изменён на ПК, не докачан) ждётся, как при первой передаче.
export async function collectFiles({ root, buffer, requestId, items, fsp = fs.promises, repeat = false }) {
  const layout = normalizeLayout(await buffer.readLayout('request', requestId))
  if (!layout.folder) return { ready: false, gone: false, reason: 'папки заявки ещё нет' }
  const files = []
  const stats = []
  const removed = []
  let waiting = null
  const pairs = new Map(Object.values(layout.files).filter((rec) => rec.pairOf && !rec.goneAt).map((rec) => [rec.pairOf, rec]))
  for (const item of items) {
    const rec = layout.files[item.id]
    if (repeat && (!rec || rec.unlinked || rec.goneAt || rec.state === 'missing-in-storage')) {
      removed.push({ id: item.id, name: item.name })
      continue
    }
    if (rec?.state === 'missing-in-storage') return { ready: false, gone: true, reason: 'файла нет в хранилище портала' }
    const found = await locate(root, rec, fsp)
    if (!found) {
      waiting ??= 'не все файлы выгружены'
      continue
    }
    const md = pairs.has(item.id) ? await locate(root, pairs.get(item.id), fsp) : null
    files.push({ id: item.id, section: item.section, recordId: item.recordId, name: item.name, path: found.path, mdPath: md?.path ?? null, size: found.size, sha256: found.sha256 })
    stats.push(found, ...(md ? [md] : []))
  }
  if (waiting) return { ready: false, gone: false, reason: waiting }
  return { ready: true, files, stats, removed }
}

// Готова ли папка под версию документов портала (corpusHash из очереди).
export async function inspectRequest({ root, buffer, requestId, corpusHash, fsp = fs.promises }) {
  const accepted = await acceptedCorpus(buffer, requestId)
  if (!accepted) return { ready: false, gone: false, reason: 'пакет заявки ещё не принят' }
  if (accepted.hash !== corpusHash) return { ready: false, gone: false, reason: 'документы на портале новее выгруженных' }
  const items = accepted.corpus.files.map(({ id, section, recordId, name }) => ({ id, section, recordId, name }))
  const collected = await collectFiles({ root, buffer, requestId, items, fsp })
  return { ...collected, items }
}

// Папка заявки, карточка и переписка для задания (чего нет на диске — null).
export async function requestPaths({ root, buffer, requestId, fsp = fs.promises }) {
  const { folder } = normalizeLayout(await buffer.readLayout('request', requestId))
  const existing = async (...parts) => {
    const file = relToAbs(root, joinRel(folder, ...parts))
    return (await regularFile(file, fsp)) ? file : null
  }
  return {
    requestDir: path.join(root, ...folder.split('/')),
    cardFile: await existing(CARD_FILE),
    discussionFile: await existing(DISCUSSION_DIR, CORRESPONDENCE_FILE),
  }
}

// Файлы задания всё ещё на тех же местах и с теми же байтами (выгрузка могла их перенести или заменить).
export async function unchangedFiles(stats, fsp = fs.promises) {
  for (const { path: file, size, mtimeMs, sha256 } of stats) {
    if (!(await verified({ file, size, mtimeMs, sha256 }, fsp))) return false
  }
  return true
}
