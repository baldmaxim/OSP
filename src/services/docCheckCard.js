import { db } from '../api'
import { fetchAllRows } from '../utils/fetchAllRows'
import { chunkList } from '../utils/inChunks'
import { DOC_CHECK_CHAT_CATEGORY, isMissingBoardColumn } from '../utils/docCheckHelpers'
import { createDiscussionService } from './discussion'
import { fetchDocuments, uploadFile } from './s3'

// Запросы карточки заявки на проверку ДП/ДС: обсуждение (миграция 20261124), файлы в нём и «прочитано» (20270216). Шагов в
// заявке нет с 11.11.2026 — их таблицу не читаем. Автора и время сообщения ставит база (триггер), клиент их не шлёт.

// Обсуждение — общими запросами (services/discussion.js), таблица и функции — свои.
export const docCheckTalk = createDiscussionService({
  table: 'doc_check_request_comments',
  stateRpc: 'doc_check_talk_state',
  markRpc: 'doc_check_talk_mark',
  upload: (requestId, file) => uploadFile({ file, ownerType: 'doc_check_request', ownerId: requestId, category: DOC_CHECK_CHAT_CATEGORY }),
  // Переписка, прочитанная заранее (prefetchCard), своего нового сообщения не знает — окно прочтёт заново.
  afterSend: (requestId) => { const hit = prefetched.get(requestId); if (hit) hit.comments = null },
})
const { fetchComments } = docCheckTalk

// Кто и когда удалил заявку: id → { name, at }. Берём из истории (событие soft_deleted) — так видно и уже удалённые, колонка
// в таблице не нужна. Заявку могли удалить, восстановить и удалить снова: важна последняя запись.
export async function fetchDeletions(ids) {
  const out = new Map()
  for (const part of chunkList(ids)) {
    const rows = await fetchAllRows((from, to) => db.from('doc_check_request_audit_log')
      .select('id, request_id, changed_by_name, changed_at')
      .eq('event_type', 'soft_deleted')
      .in('request_id', part)
      .order('changed_at', { ascending: false }).order('id', { ascending: true }).range(from, to))
    for (const r of rows) {
      if (!out.has(r.request_id)) out.set(r.request_id, { name: r.changed_by_name, at: r.changed_at })
    }
  }
  return out
}

// Кто создал заявку — id учётки (created_by, миграция 20270102; ставит база). Нужен окну заявки: автор с правом создания меняет
// файлы своей заявки, пока она в «Новых». В выборке доски этой колонки нет — читаем по одной заявке. Нет колонки — null.
export async function fetchRequestAuthor(requestId) {
  const { data, error } = await db.from('doc_check_requests').select('created_by').eq('id', requestId).maybeSingle()
  if (error) {
    if (isMissingBoardColumn(error)) return null
    throw error
  }
  return data?.created_by || null
}

// Чтение окна заявки — заранее (13.11.2026: «окно медленно открывается»): кнопку мыши на карточке нажали — переписка и файлы
// уже читаются, пока её не отпустили; окно берёт готовый ответ (takePrefetched) вместо своего запроса. Ответ годен PREFETCH_MS
// и берётся один раз: дальше (возврат на вкладку, после загрузки файла) окно читает само. comments — есть ли таблица обсуждения.
const PREFETCH_MS = 15000
const prefetched = new Map() // id заявки → { at, comments, files } (обещания)
export function prefetchCard(requestId, { comments = true } = {}) {
  if (!requestId) return
  const now = Date.now()
  for (const [id, hit] of prefetched) if (now - hit.at >= PREFETCH_MS) prefetched.delete(id)
  if (prefetched.has(requestId)) return
  const entry = { at: now, comments: comments ? fetchComments(requestId) : null, files: fetchDocuments('doc_check_request', requestId) }
  // Ошибка — забота окна: оно возьмёт отказ и покажет «Повторить», как при своём запросе.
  entry.comments?.catch(() => {})
  entry.files.catch(() => {})
  prefetched.set(requestId, entry)
}
export function takePrefetched(requestId, part) {
  const hit = prefetched.get(requestId)
  if (!hit || Date.now() - hit.at >= PREFETCH_MS || !hit[part]) return null
  const promise = hit[part]
  hit[part] = null
  if (!hit.comments && !hit.files) prefetched.delete(requestId)
  return promise
}
