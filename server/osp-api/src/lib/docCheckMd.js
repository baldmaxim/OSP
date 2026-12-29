// «.md» к файлу заявки ДП/ДС или заявки на ДС — распознанный текст, не больше одного на файл (миграции 20270411_doc_check_file_md и
// 20270425_request_file_md: ко всем файлам, кроме текстовых; только своя база нового портала). Один код для сотрудника (routes/docCheckMd.js) и ключа выгрузки (PUT …/files/:id/md, routes/docReview.js).
//
//   const md = createDocCheckMd({ db, isReadOnly, getS3, bucket, options })
//   await md.list(who, requestId)                         // .md файлов заявки, видимых сотруднику
//   await md.read(who, sourceId)                          // { bytes, name, sha256, id }
//   await md.save({ who | keyId, sourceId, bytes })       // { status: 'created' | 'replaced' | 'unchanged', md }
//   await md.remove(who, sourceId)                        // { deleted }
//   // всё бросает DocCheckMdError с kind; текст ответа выбирает маршрут
//
// Видимость. Сотрудник: файл сначала читается из s3_documents под правилами по строкам в той же транзакции (права раздела и
// охват объектов), затем функция базы проверяет право правки. Ключ: источник отбирается тем же fileScopeSql, что и выгрузка,
// — файл вне выгрузки (в том числе черновик обсуждения и любой файл заявки на ДС) не отличить от отсутствующего; действующий ключ
// проверяет функция.
//
// Загрузка: байты проверяются (1 Б … 5 МиБ, UTF-8, без U+0000, не из одних пробелов) и сохраняются без изменений. Порядок:
// транзакция doc_check_md_begin → PutObject вне транзакции → транзакция doc_check_md_save (право и источник снова). Тот же
// sha256 — «unchanged» без записи, но сначала HeadObject: пропал или подменён объект прежней строки — повторная загрузка
// заменяет его, как новый текст (иначе совет «загрузите заново» не работал бы, а бот по API восстановить .md не смог бы). Сбой после PutObject оставляет объект с записью в очереди уборки: его уберёт такт службы
// (lib/uploadIntents.js), отдельной уборки при ошибке нет.
import { Buffer, isUtf8 } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { fileScopeSql, isUuid } from './docReviewData.js'

export const MD_MAX_BYTES = 5 * 1024 * 1024
export const MD_CONTENT_TYPE = 'text/markdown; charset=utf-8'
// Имя .md не хранится: всегда «<текущее имя файла>.md» — переименовали файл, пара осталась парой.
export const mdName = (fileName) => `${fileName}.md`
// Заявки, к файлам которых прикладывают .md: вид владельца → каталог в хранилище (тот же проверяет doc_check_md_begin).
const REQUEST_DIRS = Object.freeze({ doc_check_request: 'doc-check-requests', dc_request: 'dc-requests' })
const isRequestFile = (source) => Object.hasOwn(REQUEST_DIRS, source.owner_type)

// Нет таблицы, схемы, колонки или функции — миграция 20270411 не применена.
const SCHEMA_CODES = new Set(['42P01', '3F000', '42703', '42883'])
// Временные отказы: срок запроса, ожидание блокировки, гонка, сеанс закрыт по простою — повторить безопасно.
const TRANSIENT_CODES = new Set(['57014', '55P03', '40001', '40P01', '25P03'])
// Отказы функций doc_check_md_* (SQLSTATE MDxxx, MESSAGE — машинный код).
const SQL_KINDS = Object.freeze({
  MD401: 'key_invalid',
  MD403: 'forbidden',
  MD404: 'not_found',
  MD410: 'upload_expired',
  // База не приняла вызов этой сборки (каталог заявок на ДС без 20270425) — «недоступно», а не внутренняя ошибка.
  MD422: 'schema_missing',
})
const SQL_CONFLICTS = new Set(['not_pdf', 'not_request_file', 'request_deleted'])

export class DocCheckMdError extends Error {
  constructor(kind, details = {}) {
    super(`doc-check md: ${kind}`)
    this.name = 'DocCheckMdError'
    this.kind = kind
    Object.assign(this, details)
  }
}

// Ошибка базы → отказ библиотеки; прочее (в том числе недоступность базы) — как есть, наверх.
function mapped(err) {
  if (err instanceof DocCheckMdError) return err
  const code = String(err?.code || '')
  if (SQL_KINDS[code]) return new DocCheckMdError(SQL_KINDS[code])
  if (code === 'MD409' && SQL_CONFLICTS.has(err.message)) return new DocCheckMdError(err.message)
  if (SCHEMA_CODES.has(code)) return new DocCheckMdError('schema_missing', { cause: err })
  if (TRANSIENT_CODES.has(code)) return new DocCheckMdError('busy', { cause: err })
  return err
}

// Что не так с байтами: null — годится.
export function mdBytesProblem(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 1) return 'empty'
  if (bytes.length > MD_MAX_BYTES) return 'too_large'
  if (!isUtf8(bytes)) return 'not_utf8'
  if (bytes.includes(0)) return 'nul'
  if (bytes.toString('utf8').trim() === '') return 'empty'
  return null
}

const statusOf = (err) => err?.$metadata?.httpStatusCode
const objectMissing = (err) => err?.name === 'NotFound' || err?.name === 'NoSuchKey' || statusOf(err) === 404

export function createDocCheckMd({ db, isReadOnly = () => false, getS3 = null, bucket = '', options = {} }) {
  if (!db) throw new Error('docCheckMd: нужна db')
  const dbOptions = options.dbOptions || {}
  const barrier = () => { if (isReadOnly({ fresh: true })) throw new DocCheckMdError('readonly') }
  const read = async (who, fn) => { try { return await db.read(who, fn, dbOptions) } catch (err) { throw mapped(err) } }
  const write = async (who, fn) => { try { return await db.write(who, fn, dbOptions) } catch (err) { throw mapped(err) } }
  const storage = () => {
    if (typeof getS3 !== 'function' || !bucket) throw new DocCheckMdError('storage_unavailable')
    try { return getS3() } catch (err) { throw new DocCheckMdError('storage_unavailable', { cause: err }) }
  }
  const rows = async (tx, ids) => (ids.length === 0 ? []
    : (await tx.query('select osp_private.doc_check_md_rows($1::uuid[]) as md', [ids])).rows.map((r) => r.md))

  // Файл заявки, видимый сотруднику под правилами по строкам; нет — not_found.
  async function visibleSource(tx, sourceId) {
    const row = (await tx.query(
      `select s.owner_type, s.owner_id, s.file_name from public.s3_documents s
        where s.id = $1 and s.owner_type in ('doc_check_request', 'dc_request', 'contract')`, [sourceId])).rows[0]
    if (!row) throw new DocCheckMdError('not_found')
    return row
  }
  // Источник загрузки ключом — только файл пакета заявки: тот же отбор, что у выгрузки. Файл записи реестра входит в выгрузку,
  // но .md к нему не прикладывают (решение владельца: только заявки ДП/ДС).
  async function exportedSource(tx, sourceId) {
    const row = (await tx.query(
      `select s.owner_type, s.owner_id, s.file_name from public.s3_documents s where s.id = $1 and ${fileScopeSql('s')}`, [sourceId])).rows[0]
    if (!row) throw new DocCheckMdError('not_found')
    if (row.owner_type !== 'doc_check_request') throw new DocCheckMdError('not_request_file')
    return row
  }

  // Объект строки на месте и тот же, что загружали: повтор тех же байтов можно принять без записи.
  async function objectIntact(md) {
    const s3 = storage()
    try {
      const head = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: md.key }))
      return !md.contentEtag || head.ETag === md.contentEtag
    } catch (err) {
      if (objectMissing(err)) return false
      throw new DocCheckMdError('storage_unavailable', { cause: err })
    }
  }

  async function list(who, requestId) {
    if (!isUuid(requestId)) throw new TypeError('docCheckMd.list: requestId — UUID')
    return read(who, async (tx) => {
      const ids = (await tx.query(
        `select s.id from public.s3_documents s where s.owner_type in ('doc_check_request', 'dc_request') and s.owner_id = $1`, [requestId])).rows.map((r) => r.id)
      return rows(tx, ids)
    })
  }

  async function get(who, sourceId) {
    if (!isUuid(sourceId)) throw new TypeError('docCheckMd.read: sourceId — UUID')
    const found = await read(who, async (tx) => {
      const source = await visibleSource(tx, sourceId)
      const [md] = await rows(tx, [sourceId])
      if (!md || !isRequestFile(source)) throw new DocCheckMdError('not_found')
      return { md, name: mdName(source.file_name) }
    })
    const s3 = storage()
    let bytes
    try {
      const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: found.md.key }))
      if (found.md.contentEtag && object.ETag !== found.md.contentEtag) {
        object.Body?.destroy?.()
        throw new DocCheckMdError('object_changed')
      }
      const chunks = []
      let size = 0
      for await (const chunk of object.Body) {
        size += chunk.length
        if (size > MD_MAX_BYTES) throw new DocCheckMdError('object_changed')
        chunks.push(chunk)
      }
      bytes = Buffer.concat(chunks)
    } catch (err) {
      if (err instanceof DocCheckMdError) throw err
      if (objectMissing(err)) throw new DocCheckMdError('object_missing')
      throw new DocCheckMdError('storage_unavailable', { cause: err })
    }
    if (createHash('sha256').update(bytes).digest('hex') !== found.md.sha256) throw new DocCheckMdError('object_changed')
    return { bytes, name: found.name, sha256: found.md.sha256, id: found.md.id }
  }

  // who — сотрудник ({ userId, email }), keyId — ключ выгрузки; ровно одно из двух.
  async function save({ who = null, keyId = null, sourceId, bytes }) {
    if (!isUuid(sourceId) || Boolean(who) === Boolean(keyId)) throw new TypeError('docCheckMd.save: sourceId и ровно один из who, keyId')
    const problem = mdBytesProblem(bytes)
    if (problem) throw new DocCheckMdError(problem)
    const source = sourceId.toLowerCase()
    const size = bytes.length
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const id = randomUUID()
    const find = (tx) => (who ? visibleSource(tx, source) : exportedSource(tx, source))
    barrier()
    const begin = (repair) => write(who, async (tx) => {
      const found = await find(tx)
      barrier()
      // Файл записи реестра договоров — отказ базы (not_request_file), каталог для него значения не имеет.
      const s3Key = `${REQUEST_DIRS[found.owner_type] || REQUEST_DIRS.doc_check_request}/${found.owner_id}/md/${source}/${id}.md`
      const out = (await tx.query('select osp_private.doc_check_md_begin($1, $2, $3, $4, $5, $6) as r',
        [source, s3Key, size, sha256, keyId, repair])).rows[0].r
      return { ...out, s3Key, pdfName: found.file_name }
    })
    let first = await begin(false)
    let repair = false
    if (first.status === 'unchanged') {
      if (await objectIntact(first.md)) return { status: 'unchanged', md: { ...first.md, name: mdName(first.pdfName) } }
      repair = true
      first = await begin(true)
    }

    const s3 = storage()
    let etag
    try {
      const out = await s3.send(new PutObjectCommand({ Bucket: bucket, Key: first.s3Key, Body: bytes, ContentType: MD_CONTENT_TYPE, ContentLength: size }))
      etag = typeof out?.ETag === 'string' && out.ETag ? out.ETag.slice(0, 200) : null
    } catch (err) {
      throw new DocCheckMdError('storage_unavailable', { cause: err })
    }
    await options.afterPut?.({ s3Key: first.s3Key })

    return write(who, async (tx) => {
      const found = await find(tx)
      barrier()
      const out = (await tx.query('select osp_private.doc_check_md_save($1, $2, $3, $4, $5, $6, $7, $8) as r',
        [source, id, first.s3Key, size, sha256, etag, keyId, repair])).rows[0].r
      await options.beforeCommit?.(tx)
      barrier()
      return { status: out.status, md: { ...out.md, name: mdName(found.file_name) } }
    })
  }

  async function remove(who, sourceId) {
    if (!isUuid(sourceId) || !who) throw new TypeError('docCheckMd.remove: who и sourceId')
    barrier()
    return write(who, async (tx) => {
      const found = await visibleSource(tx, sourceId)
      if (!isRequestFile(found)) throw new DocCheckMdError('not_found')
      const out = (await tx.query('select osp_private.doc_check_md_delete($1) as r', [sourceId])).rows[0].r
      barrier()
      return out
    })
  }

  return { list, read: get, save, remove }
}
