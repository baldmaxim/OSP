import { db } from '../api'
import { fetchAllRows } from '../utils/fetchAllRows'
import { cardCountsById } from '../utils/discussion'
import { deleteDocument } from './s3'

// Запросы обсуждения заявки — одни для досок ДП/ДС и «Заявок на ДС»; таблица, функции «прочитано» и загрузка файла — у раздела свои
// (services/docCheckCard.js, services/dcRequestTalk.js). Автора и время сообщения ставит база (триггер), клиент их не шлёт.
//   table — таблица сообщений; stateRpc, markRpc — функции «прочитано»; upload(id, file) — черновик вложения: строка s3_documents заявки
//   категории «обсуждение». Пока сообщение не ушло, автор может его убрать (removeDraft); отправленный не меняется и не удаляется.
//   noteColumn — в таблице бывает отметка «Примечание» (is_note): её читаем и для чисел на карточках;
//   afterSend(id) — сообщение записано: у раздела мог остаться прочитанный заранее список без него.
export function createDiscussionService({ table, stateRpc, markRpc, upload, noteColumn = false, afterSend = null }) {
  // Колонки отметки в базе ещё нет (портал новее неё, миграция 20270427) — узнаём по первому отказу и больше не спрашиваем.
  let askNote = noteColumn
  const readCounted = (columns) => fetchAllRows((from, to) => db.from(table).select(columns)
    .order('request_id', { ascending: true }).order('id', { ascending: true }).range(from, to))
  return Object.freeze({
    upload,

    // Число сообщений на карточках доски: всё разом, а не запросом на заявку. Потолок 1000 строк на ответ — поэтому постранично.
    // Автор и время — для непрочитанных (myId — вошедший: свои сообщения не новые). Текст не читаем.
    async fetchCounts(myId = null) {
      const columns = 'request_id, author_user_id, created_at'
      if (askNote) {
        try {
          return cardCountsById(await readCounted(`${columns}, is_note`), myId)
        } catch (err) {
          // Только «нет этой колонки» (PostgreSQL 42703 — так отвечают и PostgREST, и шлюз); прочие отказы — наружу.
          if (err?.code !== '42703' || !/is_note/.test(String(err.message))) throw err
          askNote = false
        }
      }
      return cardCountsById(await readCounted(columns), myId)
    },

    fetchComments(requestId) {
      return fetchAllRows((from, to) => db.from(table).select('*').eq('request_id', requestId)
        .order('created_at', { ascending: true }).order('id', { ascending: true }).range(from, to))
    },

    // fileIds — файлы сообщения: база запишет их снимок (имя, размер, отпечаток, ключ) сама, по id. Без файлов поле не шлётся.
    async send(requestId, body, fileIds = []) {
      const row = { request_id: requestId, body }
      if (fileIds.length) row.attachments = fileIds
      const { data, error } = await db.from(table).insert(row).select('*').single()
      if (error) throw error
      afterSend?.(requestId)
      return data
    },

    async removeDraft(doc) {
      await deleteDocument(doc)
    },

    // «Прочитано» — в базе, своё у каждого сотрудника. local — прежние отметки браузера: первый вызов переносит их в базу, дальше они
    // не меняют ничего. Ответ — { since, seen } в мс.
    async fetchReads(local = null) {
      const { data, error } = await db.rpc(stateRpc, {
        p_since: Number.isFinite(local?.since) ? Math.floor(local.since) : null,
        p_seen: local?.seen && Object.keys(local.seen).length ? local.seen : null,
      })
      if (error) throw error
      return data
    },

    async saveRead(requestId, at) {
      const { error } = await db.rpc(markRpc, { p_request: requestId, p_at: Math.floor(at) })
      if (error) throw error
    },
  })
}
