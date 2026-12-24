// Сообщение в обсуждение карточки заявки ДП/ДС от имени ключа API выгрузки (docs/DOC_REVIEW_API.md, разд. 8): текст и вложения.
//
//   const store = createDocReviewMessages({ db, isReadOnly, getS3, bucket, options })
//   await store.upload({ requestId, fileId, keyId, name, mime, bytes })   // черновик файла обсуждения → { created, file }
//   await store.post({ requestId, messageId, keyId, text, fileIds })      // → { created, message }; бросают MessageError
//
// Вложение — как на портале: сначала файл загружается черновиком (категория doc_check_chat, в пакеты и выдачу не входит, пока его нет
// во вложениях сообщения — fileScopeSql), затем сообщение перечисляет его в fileIds. Приложить можно только свой черновик: файл этой
// заявки, категории doc_check_chat, загруженный этим ключом (uploaded_by пуст, объект — в каталоге ключа keyFolder) и ещё не отправленный
// (это проверяет триггер doc_check_request_comments_stamp: файл — в одном сообщении). Отправленный файл входит в corpusHash заявки.
//
// Загрузка: тело — байты файла (маршрут держит его в памяти, предел MAX_FILE_BYTES). Объект кладётся в хранилище вне транзакции базы:
// загрузка десятков мегабайт не держит подключение, блокировку ключа и заявки. Порядок: (1) транзакция — ключ, заявка, файл с этим ID
// (есть — повтор или конфликт без загрузки); (2) PutObject по ключу doc-check-requests/<заявка>/<ID файла>-<имя>; (3) транзакция — снова
// ключ, заявка и ID, вставка строки с sha256 (сервер считает сам) и content_etag (ETag объекта: по нему выдача ловит подмену); при отказе
// (3) объект удаляется. ID файла задаёт клиент: повтор того же PUT — прежний файл (created: false). Одновременные загрузки одного ID
// выполняются по очереди (в пределах процесса службы), чтобы не писать разные байты в один ключ объекта.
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
import { createHash } from 'node:crypto'
import { DeleteObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { isUuid } from './docReviewData.js'
import { sanitizeFileName } from './files.js'

export const MESSAGE_MAX_LENGTH = 4000
// Вложений в сообщении — не больше 20 (ограничение таблицы, как на портале); файл — до 25 МиБ (тело держится в памяти службы).
export const MAX_MESSAGE_FILES = 20
export const MAX_FILE_BYTES = 25 * 1024 * 1024
export const CHAT_CATEGORY = 'doc_check_chat'
const FILE_NAME_MAX = 255
// Имя файла: непустое, без управляющих знаков и знаков \ / : * ? " < > | (как правила имени файла на портале).
const BAD_NAME = /[\\/:*?"<>|]/
const hasControl = (text) => [...text].some((ch) => ch.codePointAt(0) < 0x20 || ch.codePointAt(0) === 0x7f)
export const fileNameOk = (name) => typeof name === 'string' && name.trim().length > 0 && name.length <= FILE_NAME_MAX && !BAD_NAME.test(name)
  && !hasControl(name) && name.isWellFormed() && !/^\.+$/.test(name.trim())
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
const MESSAGE_COLUMNS = `c.id, c.request_id, c.body, c.author_user_id, c.author_name, c.attachments, ${ts('c.created_at')} AS at`
const FILE_COLUMNS = `s.id, s.owner_type, s.owner_id, s.doc_category, s.s3_key, s.file_name, s.size_bytes, s.mime_type, s.sha256, s.notes, s.uploaded_by,
  s.uploaded_by_name, ${ts('s.created_at')} AS uploaded_at`
const attachedIds = (attachments) => (Array.isArray(attachments) ? attachments.map((a) => String(a?.id ?? '').toLowerCase()).filter(isUuid) : [])
const plain = (name) => (typeof name === 'string' && name.includes('@') ? null : name ?? null)

export const authorOf = (keyName) => {
  const name = typeof keyName === 'string' ? keyName.trim().slice(0, AUTHOR_MAX) : ''
  return name || DEFAULT_AUTHOR
}

// Вид сообщения — как messages[] пакета заявки (docReviewData.js): автор без id, имя со знаком «@» — null, вложений нет.
const view = (row) => ({
  id: row.id,
  at: row.at,
  author: { id: null, name: plain(row.author_name) },
  text: row.body,
  fileIds: attachedIds(row.attachments),
})

// Вид файла — как files[] пакета заявки.
const fileView = (row) => ({
  id: row.id,
  category: row.doc_category,
  name: row.file_name,
  size: row.size_bytes == null ? null : Number(row.size_bytes),
  mime: row.mime_type ?? null,
  sha256: row.sha256 ?? null,
  uploadedAt: row.uploaded_at,
  uploadedBy: { id: null, name: plain(row.uploaded_by_name) },
  note: row.notes ?? null,
  md: null,
})
// Файл загружен этим ключом: сотрудника нет, имя загрузившего — автор-ключ.
// Каталог файлов ключа в хранилище: по нему файл узнаётся как загруженный этим ключом — по ID ключа, а не по названию (название можно сменить
// или повторить у другого ключа). Портал кладёт файлы заявки в doc-check-requests/<заявка>/<ID операции>-<имя>, поэтому подделать каталог
// ключа сотрудник не может.
export const keyFolder = (request, key) => `doc-check-requests/${request}/api-key-${key}/`
const ownDraft = (row, request, key) => row.owner_type === 'doc_check_request' && row.owner_id === request && row.doc_category === CHAT_CATEGORY
  && row.uploaded_by === null && typeof row.s3_key === 'string' && row.s3_key.startsWith(keyFolder(request, key))

export function createDocReviewMessages({ db, isReadOnly = () => false, getS3 = null, bucket = '', options = {} }) {
  if (!db) throw new Error('docReviewMessages: нужна db')
  const dbOptions = options.dbOptions || {}
  const barrier = () => { if (isReadOnly({ fresh: true })) throw new MessageError('readonly') }
  const failed = (err) => {
    if (err instanceof MessageError) return err
    const code = String(err?.code || '')
    if (SCHEMA_CODES.has(code)) return new MessageError('schema_missing', { cause: err })
    return null
  }
  // Ключ (FOR SHARE) и срок; имя автора — название ключа.
  async function keyAuthor(tx, key) {
    const keyRow = (await tx.query(KEY_LOCK, [key])).rows[0]
    if (!keyRow || (await tx.query(KEY_TERM, [key])).rows[0]?.ok !== true) throw new MessageError('key_changed')
    return authorOf(keyRow.name)
  }
  async function requestRow(tx, request) {
    const found = (await tx.query('select deleted_at from public.doc_check_requests where id = $1 for key share', [request])).rows[0]
    if (!found) throw new MessageError('not_found')
    return found
  }
  // Повтор загрузки — только того же файла: та же заявка, своё имя, размер, sha256, загрузил этот ключ.
  const sameFile = (row, want) => ownDraft(row, want.request, want.key) && row.file_name === want.name
    && Number(row.size_bytes) === want.size && row.sha256 === want.sha256

  // Загрузки одного ID файла — по очереди (в пределах процесса): объект кладётся вне транзакции, и две одновременные с тем же именем
  // писали бы в один ключ — в строке остались бы отпечаток первой, в хранилище байты второй. Очередная видит строку и не загружает.
  const uploading = new Map()
  async function inTurn(id, fn) {
    const run = (uploading.get(id) ?? Promise.resolve()).then(fn)
    const tail = run.then(() => {}, () => {})
    uploading.set(id, tail)
    try { return await run } finally { if (uploading.get(id) === tail) uploading.delete(id) }
  }

  async function upload({ requestId, fileId, keyId, name, mime, bytes }) {
    if (!isUuid(requestId) || !isUuid(fileId) || !isUuid(keyId)) throw new TypeError('docReviewMessages.upload: requestId, fileId и keyId — UUID')
    if (!fileNameOk(name)) throw new TypeError('docReviewMessages.upload: неверное имя файла')
    if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > MAX_FILE_BYTES) throw new TypeError('docReviewMessages.upload: файл — от 1 байта до 25 МиБ')
    if (typeof getS3 !== 'function' || !bucket) throw new MessageError('storage_unavailable')
    const request = requestId.toLowerCase()
    const file = fileId.toLowerCase()
    const key = keyId.toLowerCase()
    const want = { request, key, name, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
    const type = typeof mime === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(mime) && mime.length <= 200 ? mime.toLowerCase() : 'application/octet-stream'
    // В имени объекта — начало sha256 содержимого: загрузки одного ID с разным содержимым (гонка, несколько экземпляров службы) пишут в разные
    // объекты, и строка базы никогда не указывает на чужие байты.
    const s3Key = `${keyFolder(request, key)}${file}-${want.sha256.slice(0, 16)}-${sanitizeFileName(name)}`
    const lock = (tx) => tx.query("select pg_advisory_xact_lock(hashtextextended('osp:doc-review-file:' || $1::text, 0))", [file])
    // Общее для обеих транзакций: ключ, заявка, файл с этим ID. null — файла нет, можно загружать.
    const check = async (tx) => {
      await lock(tx)
      barrier()
      await options.afterKeyCheck?.(tx)
      want.author = await keyAuthor(tx, key)
      const found = await requestRow(tx, request)
      const existing = (await tx.query(`select ${FILE_COLUMNS} from public.s3_documents s where s.id = $1`, [file])).rows[0]
      if (existing) {
        if (!sameFile(existing, want)) throw new MessageError('file_conflict')
        return { created: false, file: fileView(existing) }
      }
      if (found.deleted_at) throw new MessageError('request_deleted')
      return null
    }
    barrier()
    try {
      const done = await db.write(null, check, dbOptions)
      if (done) return done
    } catch (err) { throw failed(err) ?? err }

    let etag
    try {
      const out = await getS3().send(new PutObjectCommand({ Bucket: bucket, Key: s3Key, Body: bytes, ContentType: type, ContentLength: bytes.length }))
      etag = typeof out?.ETag === 'string' && out.ETag ? out.ETag.slice(0, 200) : null
    } catch (err) {
      throw new MessageError('storage_unavailable', { cause: err })
    }
    try {
      return await db.write(null, async (tx) => {
        const done = await check(tx)
        if (done) return done
        const row = (await tx.query(`insert into public.s3_documents (id, owner_type, owner_id, s3_key, file_name, mime_type, size_bytes, uploaded_by,
            uploaded_by_name, doc_category, sha256, content_etag)
          values ($1, 'doc_check_request', $2, $3, $4, $5, $6, null, $7, $8, $9, $10)
          returning ${FILE_COLUMNS.replaceAll('s.', '')}`, [file, request, s3Key, name, type, bytes.length, want.author, CHAT_CATEGORY, want.sha256, etag])).rows[0]
        await options.beforeCommit?.(tx)
        barrier()
        return { created: true, file: fileView(row) }
      }, dbOptions)
    } catch (err) {
      // Строка не записана — объект никому не нужен. Если ключ объекта занят строкой другой загрузки того же ID и имени, удалять нельзя.
      const taken = await db.read(null, async (tx) => (await tx.query('select 1 from public.s3_documents where s3_key = $1', [s3Key])).rowCount > 0)
        .catch(() => true)
      if (!taken) await getS3().send(new DeleteObjectCommand({ Bucket: bucket, Key: s3Key })).catch(() => {})
      if (String(err?.code || '') === '23505') throw new MessageError('file_conflict')
      throw failed(err) ?? err
    }
  }

  async function post({ requestId, messageId, keyId, text = '', fileIds = [] }) {
    if (!isUuid(requestId) || !isUuid(messageId) || !isUuid(keyId)) throw new TypeError('docReviewMessages.post: requestId, messageId и keyId — UUID')
    const body = typeof text === 'string' ? text.trim() : ''
    const length = [...body].length
    // Вложения — без повторов, в порядке клиента.
    const files = [...new Set((Array.isArray(fileIds) ? fileIds : []).map((id) => String(id).toLowerCase()))]
    if (!files.every(isUuid) || files.length > MAX_MESSAGE_FILES) throw new TypeError('docReviewMessages.post: fileIds — до 20 UUID')
    if (length > MESSAGE_MAX_LENGTH || (length < 1 && files.length === 0)) throw new TypeError('docReviewMessages.post: текст до 4000 знаков; пустой — только с вложениями')
    const request = requestId.toLowerCase()
    const message = messageId.toLowerCase()
    const key = keyId.toLowerCase()
    barrier()
    try {
      return await db.write(null, async (tx) => {
        await tx.query("select pg_advisory_xact_lock(hashtextextended('osp:doc-review-message:' || $1::text, 0))", [message])
        barrier()
        await options.afterKeyCheck?.(tx)
        const author = await keyAuthor(tx, key)
        const found = await requestRow(tx, request)

        const existing = (await tx.query(`select ${MESSAGE_COLUMNS} from public.doc_check_request_comments c where c.id = $1`, [message])).rows[0]
        if (existing) {
          // Повтор — только своего сообщения: та же заявка, тот же текст и вложения, автор — этот ключ (сотрудника нет, имя — название ключа).
          if (existing.request_id !== request || existing.body !== body || existing.author_user_id !== null || existing.author_name !== author
            || attachedIds(existing.attachments).join(',') !== files.join(',')) throw new MessageError('conflict')
          return { created: false, message: view(existing) }
        }
        if (found.deleted_at) throw new MessageError('request_deleted')
        // Вложения — свои черновики этой заявки (отправлен ли файл раньше, проверит триггер: 23505).
        if (files.length > 0) {
          const rows = (await tx.query(`select ${FILE_COLUMNS} from public.s3_documents s where s.id = any($1::uuid[])`, [files])).rows
          if (rows.length !== files.length || !rows.every((row) => ownDraft(row, request, key))) throw new MessageError('file_unavailable')
        }

        await tx.query('insert into public.doc_check_request_comments (id, request_id, body, attachments) values ($1, $2, $3, $4::jsonb)',
          [message, request, body, JSON.stringify(files)])
        const row = (await tx.query(`update public.doc_check_request_comments c set author_name = $2 where c.id = $1 returning ${MESSAGE_COLUMNS}`,
          [message, author])).rows[0]
        await options.beforeCommit?.(tx)
        barrier()
        return { created: true, message: view(row) }
      }, dbOptions)
    } catch (err) {
      if (err instanceof MessageError) throw err
      if (SCHEMA_CODES.has(String(err?.code || ''))) throw new MessageError('schema_missing', { cause: err })
      // Файл уже отправлен другим сообщением (триггер, 23505 с подсказкой) или не найден (P0002) — вложение недоступно.
      if (err?.hint === 'doc_check_chat_file_posted' || String(err?.code || '') === 'P0002') throw new MessageError('file_unavailable')
      // Тот же ID уже занят строкой, которую транзакция не видела (гонка с чужой вставкой): для клиента — конфликт ID.
      if (String(err?.code || '') === '23505') throw new MessageError('conflict')
      throw err
    }
  }

  return { post, upload: (args) => inTurn(String(args?.fileId).toLowerCase(), () => upload(args)) }
}
