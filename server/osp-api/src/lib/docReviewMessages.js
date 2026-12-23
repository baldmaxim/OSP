// Сообщение в обсуждение карточки заявки ДП/ДС от имени ключа API выгрузки (docs/DOC_REVIEW_API.md, разд. 8): только текст, без файлов.
//
//   const store = createDocReviewMessages({ db, isReadOnly, options })
//   await store.post({ requestId, messageId, keyId, text })   // → { created, message }; бросает MessageError
//
// Запись — public.doc_check_request_comments, та же таблица, что у обсуждения на портале: сообщение видно в карточке и попадает в пакет
// заявки (messages[]) — меняет hash пакета, но не corpusHash (сообщение без вложений). ID сообщения задаёт клиент (UUID): повтор того же
// PUT безопасен — тот же текст в той же заявке от того же ключа даёт прежнее сообщение (created: false); другой текст, другая заявка или
// сообщение другого автора (другой ключ, сотрудник) — конфликт.
//
// Автор. Триггер doc_check_request_comments_stamp (BEFORE INSERT, 20270216) ставит автором вошедшего сотрудника; у служебной операции
// вошедшего нет, и имя автора осталось бы пустым. Поэтому после вставки той же транзакцией ставится имя автора — название ключа
// (author_user_id остаётся пустым): правка сообщений сотрудникам не открыта (политики — только чтение и вставка), служебной операции —
// доступна. Название со знаком «@» в пакетах выгрузки отдаётся как null (plainName) — так же, как имена сотрудников.
//
// Транзакция db.write(null): pg_advisory_xact_lock по ID сообщения → барьер записи → ключ (действующий doc_review под FOR SHARE, срок —
// отдельной командой, как lib/docReviewProcessing.js) → заявка (FOR KEY SHARE; нет — not_found, удалена — request_deleted: на портале
// обсуждение удалённой заявки только для чтения) → сообщение с этим ID (есть — повтор или конфликт) → вставка и имя автора →
// options.beforeCommit (тесты) → барьер ещё раз до COMMIT.
import { isUuid } from './docReviewData.js'

export const MESSAGE_MAX_LENGTH = 4000
const SCHEMA_CODES = new Set(['42P01', '3F000', '42703', '42883'])
// Имя автора по умолчанию — если у ключа нет названия.
export const DEFAULT_AUTHOR = 'Ключ API выгрузки заявок'
const AUTHOR_MAX = 200

export class MessageError extends Error {
  constructor(kind, details = {}) {
    super(`doc-review message: ${kind}`)
    this.name = 'MessageError'
    this.kind = kind
    Object.assign(this, details)
  }
}

const ts = (column) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
const KEY_LOCK = `select id, name from osp_private.api_keys
  where id = $1 and source = 'portal' and revoked_at is null and deleted_at is null and scopes = array['doc_review']::text[]
  for share`
const KEY_TERM = `select (expires_on is null or expires_on >= (clock_timestamp() at time zone 'Europe/Moscow')::date) as ok
  from osp_private.api_keys where id = $1`
const MESSAGE_COLUMNS = `c.id, c.request_id, c.body, c.author_user_id, c.author_name, ${ts('c.created_at')} AS at`

export const authorOf = (keyName) => {
  const name = typeof keyName === 'string' ? keyName.trim().slice(0, AUTHOR_MAX) : ''
  return name || DEFAULT_AUTHOR
}

// Вид сообщения — как messages[] пакета заявки (docReviewData.js): автор без id, имя со знаком «@» — null, вложений нет.
const view = (row) => ({
  id: row.id,
  at: row.at,
  author: { id: null, name: typeof row.author_name === 'string' && row.author_name.includes('@') ? null : row.author_name ?? null },
  text: row.body,
  fileIds: [],
})

export function createDocReviewMessages({ db, isReadOnly = () => false, options = {} }) {
  if (!db) throw new Error('docReviewMessages: нужна db')
  const dbOptions = options.dbOptions || {}
  const barrier = () => { if (isReadOnly({ fresh: true })) throw new MessageError('readonly') }

  async function post({ requestId, messageId, keyId, text }) {
    if (!isUuid(requestId) || !isUuid(messageId) || !isUuid(keyId)) throw new TypeError('docReviewMessages.post: requestId, messageId и keyId — UUID')
    const body = typeof text === 'string' ? text.trim() : ''
    const length = [...body].length
    if (length < 1 || length > MESSAGE_MAX_LENGTH) throw new TypeError('docReviewMessages.post: текст — от 1 до 4000 знаков')
    const request = requestId.toLowerCase()
    const message = messageId.toLowerCase()
    const key = keyId.toLowerCase()
    barrier()
    try {
      return await db.write(null, async (tx) => {
        await tx.query("select pg_advisory_xact_lock(hashtextextended('osp:doc-review-message:' || $1::text, 0))", [message])
        barrier()
        await options.afterKeyCheck?.(tx)
        const keyRow = (await tx.query(KEY_LOCK, [key])).rows[0]
        if (!keyRow || (await tx.query(KEY_TERM, [key])).rows[0]?.ok !== true) throw new MessageError('key_changed')
        const found = (await tx.query('select deleted_at from public.doc_check_requests where id = $1 for key share', [request])).rows[0]
        if (!found) throw new MessageError('not_found')

        const existing = (await tx.query(`select ${MESSAGE_COLUMNS} from public.doc_check_request_comments c where c.id = $1`, [message])).rows[0]
        if (existing) {
          // Повтор — только своего сообщения: та же заявка, тот же текст, автор — этот ключ (сотрудника нет, имя — название ключа).
          if (existing.request_id !== request || existing.body !== body || existing.author_user_id !== null
            || existing.author_name !== authorOf(keyRow.name)) throw new MessageError('conflict')
          return { created: false, message: view(existing) }
        }
        if (found.deleted_at) throw new MessageError('request_deleted')

        await tx.query('insert into public.doc_check_request_comments (id, request_id, body) values ($1, $2, $3)', [message, request, body])
        const row = (await tx.query(`update public.doc_check_request_comments c set author_name = $2 where c.id = $1 returning ${MESSAGE_COLUMNS}`,
          [message, authorOf(keyRow.name)])).rows[0]
        await options.beforeCommit?.(tx)
        barrier()
        return { created: true, message: view(row) }
      }, dbOptions)
    } catch (err) {
      if (err instanceof MessageError) throw err
      if (SCHEMA_CODES.has(String(err?.code || ''))) throw new MessageError('schema_missing', { cause: err })
      // Тот же ID уже занят строкой, которую транзакция не видела (гонка с чужой вставкой): для клиента — конфликт ID.
      if (String(err?.code || '') === '23505') throw new MessageError('conflict')
      throw err
    }
  }

  return { post }
}
