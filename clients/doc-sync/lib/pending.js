// `.sync/pending.json` — УКАЗАТЕЛЬ на сущности и файлы с незавершённой работой (ТЗ, п. 5.3, шаг 0). Не журнал операций и не
// список путей: источник истины — раскладка в записях буфера (layout.files[...]), а желаемое положение каждый раз вычисляется
// заново по пакету и настройкам (apply.js). Указатель только подсказывает шагу 0, где искать работу, и показывает, с какого
// времени она висит. Он пересчитывается из буфера; потерянный или повреждённый файл восстанавливается из записей.
//
//   {
//     "format": 1,
//     "updatedAt": "<время записи, UTC>",
//     "entities": [
//       { "kind": "request", "id": "<uuid>", "since": "<с какого времени есть работа>",
//         "items": [ { "fileId": "<uuid файла>" | null, "reason": "<причина>", "since": "<ISO>", "nextTryAt": "<ISO>" | null } ] }
//     ]
//   }
//
// Причины (reason):
//   move            файл занят: ждёт переноса или отложенной замены (изменённый на ПК файл под прежним именем сюда не входит)
//   recover         прерванный перенос или размещение: после обрыва проверить, что на диске
//   retry-409       409 «изменён в хранилище»: повтор каждый цикл
//   retry-410       410 «нет в хранилище»: повтор раз в сутки (nextTryAt)
//   retry-404       404 «не найден на портале»: повтор раз в сутки
//   retry-server    5xx на этом файле: повтор через 15 минут
//   retry-replace   новая загрузка вместо файла с байтами не удалась: повтор в срок
//   restore         файла нет на диске (удалён сотрудником) или готовый .part ждёт переноса: восстановить
//   original        файл изменён на ПК, оригинал с портала рядом ещё не положен
//   old-folder      прежняя папка заявки (или папка записи реестра) ещё не пуста: переносится по файлам
//   motw            метку «получено из интернета» записать не удалось: повтор раз в сутки
//   owned-files     карточка, переписка или история были заняты: дописать
// Периодическая проверка ETag у файлов «отпечаток не совпал» (etag-check) в указатель не попадает: это не незавершённая работа.
import path from 'node:path'
import fs from 'node:fs'
import { CorruptFileError, atomicWriteFile, isPlainObject, readJsonFile } from './util.js'

export const PENDING_FORMAT = 1
// Как часто у файла «отпечаток не совпал» сверяется ETag объекта на шаге 0 (HEAD, содержимое не читается).
export const ETAG_CHECK_MS = 3600 * 1000
export const pendingFilePath = (syncDir) => path.join(syncDir, 'pending.json')

const RETRY_REASONS = { 'changed-in-storage': 'retry-409', 'missing-in-storage': 'retry-410', 'not-found': 'retry-404', 'server-error': 'retry-server' }

// Что висит у записи файла: [{ reason, nextTryAt, periodic? }]. Чистая функция по записи раскладки.
export function fileReasons(rec) {
  const out = []
  if (!rec || rec.unlinked) return out
  if (rec.movingTo || rec.placingTo || rec.originalPlacingTo) out.push({ reason: 'recover', nextTryAt: null })
  // Изменённый на ПК файл, стоящий под прежним именем, — только отметка карточки «ожидает переноса»: его не переносят, и работы
  // по нему нет (пересвод — при расхождении stat или смене пакета). Пункт «move» у него только когда замена байтов отложена.
  if (rec.replacePending || (rec.pendingMove && !rec.modifiedOnPc)) out.push({ reason: 'move', nextTryAt: null })
  if (rec.motw === false) out.push({ reason: 'motw', nextTryAt: rec.motwTryAt ?? null })
  if (!rec.path && !rec.goneAt) {
    const retry = RETRY_REASONS[rec.state]
    if (retry) out.push({ reason: retry, nextTryAt: rec.nextTryAt ?? null })
    else if (rec.state === 'ok' || rec.state === 'hash-mismatch') out.push({ reason: 'restore', nextTryAt: rec.nextTryAt ?? null })
  }
  if (rec.path && rec.nextTryAt) out.push({ reason: 'retry-replace', nextTryAt: rec.nextTryAt })
  if (rec.modifiedOnPc && rec.path && !rec.originalAt) out.push({ reason: 'original', nextTryAt: rec.originalNextTryAt ?? null })
  if (rec.path && rec.state === 'hash-mismatch' && rec.etag && !rec.goneAt) {
    const next = rec.etagCheckAt ? new Date(Date.parse(rec.etagCheckAt) + ETAG_CHECK_MS).toISOString() : null
    out.push({ reason: 'etag-check', nextTryAt: next, periodic: true })
  }
  return out
}

// Что висит у заявки в целом (не у файла).
export function layoutReasons(layout) {
  const out = []
  if ((layout?.oldFolders ?? []).length || (layout?.pendingTrees ?? []).length) out.push({ reason: 'old-folder', nextTryAt: null })
  if (layout?.ownedPending) out.push({ reason: 'owned-files', nextTryAt: null })
  return out
}

// Все пункты записи: [{ fileId, reason, since, nextTryAt, periodic }]. since берётся из записи (settleRequest ставит его при
// появлении первой причины и снимает, когда причин не остаётся).
export function entityItems(layout) {
  const items = []
  for (const [fileId, rec] of Object.entries(layout?.files ?? {})) {
    for (const r of fileReasons(rec)) items.push({ fileId, reason: r.reason, since: rec.pendingSince ?? null, nextTryAt: r.nextTryAt ?? null, periodic: r.periodic === true })
  }
  for (const r of layoutReasons(layout)) items.push({ fileId: null, reason: r.reason, since: layout.pendingSince ?? null, nextTryAt: null, periodic: false })
  return items
}

// Пункт пора выполнять: срок не задан или уже наступил.
export const itemDue = (item, nowIso) => !item.nextTryAt || item.nextTryAt <= nowIso

// Указатель из пунктов по сущностям: entries — [{ kind, id, items }]. Периодические пункты в него не входят.
export function buildPointer(entries, now) {
  const entities = []
  for (const entry of [...entries].sort((a, b) => (a.kind === b.kind ? (a.id < b.id ? -1 : 1) : a.kind < b.kind ? -1 : 1))) {
    const items = entry.items.filter((i) => !i.periodic)
      .map((i) => ({ fileId: i.fileId ?? null, reason: i.reason, since: i.since ?? null, nextTryAt: i.nextTryAt ?? null }))
      .sort((a, b) => ((a.fileId ?? '') + a.reason < (b.fileId ?? '') + b.reason ? -1 : 1))
    if (!items.length) continue
    const since = items.map((i) => i.since).filter(Boolean).sort()[0] ?? null
    entities.push({ kind: entry.kind, id: entry.id, since, items })
  }
  return { format: PENDING_FORMAT, updatedAt: now.toISOString(), entities }
}

// Содержимое указателя без времени записи: по нему решают, нужно ли переписывать файл.
export const pointerText = (pointer) => JSON.stringify({ ...pointer, updatedAt: null })

// Читает указатель. { pointer, recovered } — recovered: 'missing' (файла нет) или 'corrupt' (не JSON или не тот формат):
// вызывающий пересчитывает указатель из буфера и записывает заново.
export async function readPointer(syncDir, { fsp = fs.promises } = {}) {
  let data
  try {
    data = await readJsonFile(pendingFilePath(syncDir), { fsp })
  } catch (err) {
    if (err instanceof CorruptFileError) return { pointer: null, recovered: 'corrupt' }
    throw err
  }
  if (data === null) return { pointer: null, recovered: 'missing' }
  if (!isPlainObject(data) || data.format !== PENDING_FORMAT || !Array.isArray(data.entities)) return { pointer: null, recovered: 'corrupt' }
  const entities = data.entities.filter((e) => isPlainObject(e) && (e.kind === 'request' || e.kind === 'contract') && typeof e.id === 'string')
  return { pointer: { ...data, entities }, recovered: null }
}

export async function writePointer(syncDir, pointer, { fsp = fs.promises } = {}) {
  await fsp.mkdir(syncDir, { recursive: true })
  await atomicWriteFile(pendingFilePath(syncDir), JSON.stringify(pointer, null, 2), { fsp })
}
