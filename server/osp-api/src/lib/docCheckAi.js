// «ИИ-анализ» заявки ДП/ДС (docs/DOC_CHECK_AI.md; миграции 20270422_doc_check_ai_analysis и 20270433_doc_check_main_contract, только
// своя база нового портала).
// Один код для сотрудника (routes/docCheckAi.js) и ключа выгрузки (routes/docReviewAnalysis.js).
//
//   const ai = createDocCheckAi({ db, isReadOnly, getS3, bucket, options })
//   // сотрудник (who = { userId, email }):
//   await ai.state(who, requestId)                            // состояние для окна карточки
//   await ai.createJob(who, requestId, { comment, version, contractId })  // оставить заявку или запросить повторно
//   await ai.withdraw(who, requestId)
//   await ai.saveComment(who, requestId, { text, version })
//   await ai.link(who, fileId, { download })                  // → { url, name, mimeType, size }
//   // ключ выгрузки:
//   await ai.queue(keyId) / ai.claim({ jobId, keyId, corpusHash }) / ai.upload({ jobId, fileId, keyId, name, bytes })
//   await ai.result({ jobId, keyId, verdict, fileIds, documentIds }) / ai.failure({ jobId, keyId, code })
//   // всё бросает DocCheckAiError с kind; текст ответа выбирает маршрут
//
// Переходы состояний, аренда и права на запись — в функциях базы doc_check_ai_*. Здесь то, чего база не делает:
//   • видимость: заявку и файлы портала сотрудник читает под правилами по строкам в своей транзакции; вне охвата — not_found;
//   • версия документов (corpusHash) и отпечаток состава (docsHash) — по свежему корпусу служебной операцией: правило то же, что у
//     пакета заявки (lib/docReviewData.js, requestCorpus);
//   • основной договор заявки на ДС: правило и запись — функции doc_check_main_contract_*, реквизиты для окна сотрудник читает под
//     правилами по строкам; без миграции 20270433 поля contract в состоянии нет (null), остальное работает;
//   • файлы: проверка содержимого по расширению, загрузка в хранилище вне транзакции базы (begin → PutObject → save), временная
//     ссылка сотруднику с той же сверкой ETag, что у файлов заявки.
import { createHash } from 'node:crypto'
import { isUtf8 } from 'node:buffer'
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { isUuid, requestCorpus } from './docReviewData.js'
import { docsHashOf } from './docReviewCorpus.js'
import { MAX_FILE_BYTES, fileNameOk } from './docReviewMessages.js'
import { DOWNLOAD_TTL_SEC, attachmentDisposition } from '../routes/s3Presign.js'

export const COMMENT_MAX_LENGTH = 4000
export const VERDICT_MAX_LENGTH = 20_000
// Файлов и ссылок в одном результате — вместе не больше.
export const MAX_RESULT_ITEMS = 20
// Загружено в одно задание — не больше: по MAX_RESULT_ITEMS на каждый из трёх захватов (предел проверяет doc_check_ai_file_check).
export const MAX_JOB_FILES = 60

// Тексты сбоев для юриста; lease_expired пишет только сервер.
export const FAILURE_TEXT = Object.freeze({
  files_incomplete: 'файлы заявки не выгрузились на рабочий компьютер полностью',
  files_missing: 'части файлов заявки нет в хранилище портала',
  timeout: 'истекло время ожидания ответа',
  invalid_result: 'ответ ИИ не прошёл проверку',
  agent_unavailable: 'ИИ недоступен на рабочем компьютере',
  internal: 'ошибка программы анализа',
  lease_expired: 'рабочий компьютер не отвечает',
})
export const KEY_FAILURE_CODES = Object.freeze(Object.keys(FAILURE_TEXT).filter((code) => code !== 'lease_expired'))

// ── Файлы анализа ───────────────────────────────────────────────────────────────────────────────────────
const startsWith = (...signature) => (bytes) => bytes.length >= signature.length && signature.every((byte, i) => bytes[i] === byte)
const zip = startsWith(0x50, 0x4b, 0x03, 0x04)
const text = (bytes) => isUtf8(bytes) && !bytes.includes(0)
const jpeg = startsWith(0xff, 0xd8, 0xff)
// Расширение имени → тип, который сервер хранит и отдаёт, и проверка начала содержимого. Ничего из этого браузер не исполняет.
const FILE_TYPES = new Map(Object.entries({
  pdf: ['application/pdf', startsWith(0x25, 0x50, 0x44, 0x46, 0x2d)],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', zip],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', zip],
  md: ['text/markdown; charset=utf-8', text],
  txt: ['text/plain; charset=utf-8', text],
  png: ['image/png', startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)],
  jpg: ['image/jpeg', jpeg],
  jpeg: ['image/jpeg', jpeg],
}))
// { mime, matches(bytes) } по имени файла; тип не разрешён — null.
export function analysisFileType(name) {
  const dot = String(name).lastIndexOf('.')
  const found = dot > 0 ? FILE_TYPES.get(String(name).slice(dot + 1).toLowerCase()) : undefined
  return found ? { mime: found[0], matches: found[1] } : null
}

// Нет таблицы, схемы, колонки или функции — миграция 20270422 не применена.
const SCHEMA_CODES = new Set(['42P01', '3F000', '42703', '42883'])
// Временные отказы: срок запроса, ожидание блокировки, гонка, сеанс закрыт по простою — повторить безопасно.
const TRANSIENT_CODES = new Set(['57014', '55P03', '40001', '40P01', '25P03'])
// Отказы функций doc_check_ai_* (SQLSTATE AIxxx, MESSAGE — машинный код).
const SQL_KINDS = Object.freeze({ AI401: 'key_invalid', AI403: 'forbidden', AI404: 'not_found', AI410: 'upload_expired', AI422: 'invalid' })
const SQL_CONFLICTS = new Set(['job_active', 'job_processing', 'request_deleted', 'gone', 'taken', 'corpus_changed', 'lease', 'conflict',
  'file_conflict', 'file_unavailable', 'file_limit', 'contract_changed'])

export class DocCheckAiError extends Error {
  constructor(kind, details = {}) {
    super(`doc-check ai: ${kind}`)
    this.name = 'DocCheckAiError'
    this.kind = kind
    Object.assign(this, details)
  }
}

// Ошибка базы → отказ библиотеки; прочее (в том числе недоступность базы) — как есть, наверх.
function mapped(err) {
  if (err instanceof DocCheckAiError) return err
  const code = String(err?.code || '')
  if (SQL_KINDS[code]) return new DocCheckAiError(SQL_KINDS[code])
  if (code === 'AI409' && SQL_CONFLICTS.has(err.message)) return new DocCheckAiError(err.message)
  if (SCHEMA_CODES.has(code)) return new DocCheckAiError('schema_missing', { cause: err })
  if (TRANSIENT_CODES.has(code)) return new DocCheckAiError('busy', { cause: err })
  return err
}

const statusOf = (err) => err?.$metadata?.httpStatusCode
const objectMissing = (err) => err?.name === 'NotFound' || err?.name === 'NoSuchKey' || statusOf(err) === 404

export function createDocCheckAi({ db, isReadOnly = () => false, getS3 = null, bucket = '', options = {} }) {
  if (!db) throw new Error('docCheckAi: нужна db')
  const dbOptions = options.dbOptions || {}
  const barrier = () => { if (isReadOnly({ fresh: true })) throw new DocCheckAiError('readonly') }
  const read = async (who, fn, opts = {}) => { try { return await db.read(who, fn, { ...dbOptions, ...opts }) } catch (err) { throw mapped(err) } }
  const write = async (who, fn) => { try { return await db.write(who, fn, dbOptions) } catch (err) { throw mapped(err) } }
  const storage = () => {
    if (typeof getS3 !== 'function' || !bucket) throw new DocCheckAiError('storage_unavailable')
    try { return getS3() } catch (err) { throw new DocCheckAiError('storage_unavailable', { cause: err }) }
  }
  const one = async (tx, fn, args) => {
    const marks = args.map((_, i) => `$${i + 1}`).join(', ')
    return (await tx.query(`select osp_private.${fn}(${marks}) as r`, args)).rows[0].r
  }

  // ── Сотрудник ─────────────────────────────────────────────────────────────────────────────────────────
  // Заявка под правилами по строкам: вне охвата и несуществующая не различаются.
  async function visibleRequest(tx, requestId) {
    const row = (await tx.query('select deleted_at from public.doc_check_requests where id = $1', [requestId])).rows[0]
    if (!row) throw new DocCheckAiError('not_found')
    return row
  }

  // Файлы портала по ссылкам вердикта — только видимые этому сотруднику, в порядке ссылок.
  async function portalFiles(tx, ids) {
    if (ids.length === 0) return []
    const rows = (await tx.query(`
      select s.id, s.owner_type, s.file_name, s.mime_type, s.size_bytes, s.s3_key,
             to_char(s.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at
        from public.s3_documents s where s.id = any($1::uuid[]) and s.owner_type in ('doc_check_request', 'contract')`, [ids])).rows
    const byId = new Map(rows.map((r) => [r.id, r]))
    return ids.map((id) => byId.get(id)).filter(Boolean).map((r) => ({
      id: r.id, source: r.owner_type === 'contract' ? 'contract' : 'request', name: r.file_name, mimeType: r.mime_type ?? null,
      size: r.size_bytes == null ? null : Number(r.size_bytes), createdAt: r.created_at, s3Key: r.s3_key,
    }))
  }

  const hasMainContract = async (tx) => (await tx.query(
    `select to_regclass('osp_private.doc_check_main_contracts') is not null as ok`)).rows[0].ok === true

  // Договоры, видимые этому сотруднику, в порядке ID → с числом файлов: договор без файлов ИИ не поможет.
  async function contractViews(tx, ids) {
    if (ids.length === 0) return []
    return (await tx.query(`
      select c.id, c.display_id, c.contract_number, to_char(c.contract_date, 'YYYY-MM-DD') as contract_date, c.work_name,
             (select count(*) from public.s3_documents s where s.owner_type = 'contract' and s.owner_id = c.id) as files
        from public.contracts c where c.id = any($1::uuid[]) order by c.display_id, c.id`, [ids])).rows
      .map((c) => ({ id: c.id, displayId: Number(c.display_id), number: c.contract_number ?? null, date: c.contract_date ?? null,
        subject: c.work_name ?? null, files: Number(c.files) }))
  }

  // Основной договор для окна: { state, selected, source, options }; null — заявка не на ДС или нет миграции 20270433.
  // Анализ ждёт или идёт (active) — договор, с которым его запросили; иначе — с которым он пойдёт.
  async function mainContract(tx, request, active) {
    if (!await hasMainContract(tx)) return null
    const found = await one(tx, 'doc_check_main_contract_state', [request])
    if (found.state === 'skip') return null
    const views = await contractViews(tx, [...new Set([...found.ids, ...(found.autoId ? [found.autoId] : [])])])
    const auto = active && found.state !== 'registry' ? null : found.autoId
    const selected = views.find((c) => c.id === (found.chosenId ?? auto)) ?? null
    const source = !selected ? null : found.state === 'registry' ? 'registry' : found.chosenId ? found.source : 'auto'
    return { state: found.state, selected, source, options: views.filter((c) => found.ids.includes(c.id)) }
  }

  async function state(who, requestId) {
    if (!isUuid(requestId)) throw new TypeError('docCheckAi.state: requestId — UUID')
    const request = requestId.toLowerCase()
    const load = async (tx) => {
      const found = await visibleRequest(tx, request)
      const stored = await one(tx, 'doc_check_ai_state', [request])
      const active = stored.job?.state === 'waiting' || stored.job?.state === 'processing'
      return { found, stored, portal: await portalFiles(tx, stored.result?.documentIds ?? []), contract: await mainContract(tx, request, active) }
    }
    // Обычно транзакция записи: функция применяет истёкшую аренду. При барьере записи — только чтение.
    const { found, stored, portal, contract } = await (isReadOnly({ fresh: true }) ? read(who, load) : write(who, load))
    const { job, result, comment, commentVersion } = stored
    const outdated = result
      ? await read(null, async (tx) => docsHashOf((await requestCorpus(tx, request)).corpus), { repeatableRead: true }) !== result.docsHash
      : false
    return {
      requestId: request,
      readOnly: found.deleted_at != null,
      job: job ? { id: job.id, state: job.state, requestedBy: job.requestedBy, requestedAt: job.requestedAt, startedAt: job.startedAt,
        failedAt: job.failedAt, failure: job.failureCode ? { code: job.failureCode, text: FAILURE_TEXT[job.failureCode] } : null } : null,
      result: result ? { verdict: result.verdict, at: result.at, files: [
        ...result.files.map((f) => ({ id: f.id, source: null, name: f.name, mimeType: f.mimeType, size: Number(f.size),
          createdAt: f.createdAt, s3Key: null })),
        ...portal,
      ] } : null,
      outdated,
      contract,
      comment,
      commentVersion,
    }
  }

  // Действие сотрудника: видимость заявки и функция базы в одной транзакции, затем свежее состояние. after — что ещё сделать в той же
  // транзакции, когда функция выполнена.
  async function act(who, requestId, fn, args, after = null) {
    if (!isUuid(requestId) || !who) throw new TypeError('docCheckAi: who и requestId')
    const request = requestId.toLowerCase()
    barrier()
    const out = await write(who, async (tx) => {
      await visibleRequest(tx, request)
      const done = await one(tx, fn, [request, ...args])
      if (after && done?.status !== 'comment_conflict' && await hasMainContract(tx)) await after(tx, request)
      barrier()
      return done
    })
    if (out?.status === 'comment_conflict') {
      throw new DocCheckAiError('comment_conflict', { comment: out.comment, commentVersion: out.commentVersion })
    }
    return state(who, request)
  }
  // contractId: UUID — договор выбрал юрист, null — анализ без договора, undefined — решает портал.
  const createJob = (who, requestId, { comment = null, version = null, contractId } = {}) =>
    act(who, requestId, 'doc_check_ai_request', [comment, version], async (tx, request) => {
      if (contractId && (await contractViews(tx, [contractId])).length === 0) throw new DocCheckAiError('contract_changed')
      await one(tx, 'doc_check_main_contract_set', [request, contractId ? 'pick' : contractId === null ? 'none' : 'auto', contractId ?? null])
    })
  const withdraw = (who, requestId) => act(who, requestId, 'doc_check_ai_withdraw', [],
    (tx, request) => one(tx, 'doc_check_main_contract_release', [request]))
  const saveComment = (who, requestId, { text: body, version }) => act(who, requestId, 'doc_check_ai_comment', [body, version])

  // Временная ссылка на файл действующего вердикта.
  async function link(who, fileId, { download = false } = {}) {
    if (!isUuid(fileId) || !who) throw new TypeError('docCheckAi.link: who и fileId')
    const file = await read(who, async (tx) => {
      const found = await one(tx, 'doc_check_ai_file', [fileId])
      await visibleRequest(tx, found.requestId)
      return found
    })
    const s3 = storage()
    let url
    try {
      const head = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: file.key }))
      if (file.contentEtag && head.ETag !== file.contentEtag) throw new DocCheckAiError('object_changed')
      const params = { Bucket: bucket, Key: file.key }
      if (download) params.ResponseContentDisposition = attachmentDisposition(file.name)
      url = await getSignedUrl(s3, new GetObjectCommand(params), { expiresIn: DOWNLOAD_TTL_SEC })
    } catch (err) {
      if (err instanceof DocCheckAiError) throw err
      if (objectMissing(err)) throw new DocCheckAiError('object_missing')
      throw new DocCheckAiError('storage_unavailable', { cause: err })
    }
    return { url, name: file.name, mimeType: file.mimeType, size: Number(file.size) }
  }

  // ── Ключ выгрузки ─────────────────────────────────────────────────────────────────────────────────────
  async function queue(keyId) {
    barrier()
    const items = await write(null, async (tx) => (await tx.query('select osp_private.doc_check_ai_queue($1) as r', [keyId])).rows.map((x) => x.r))
    if (items.length === 0) return []
    return read(null, async (tx) => {
      const out = []
      for (const item of items) out.push({ ...item, corpusHash: (await requestCorpus(tx, item.requestId)).corpusHash })
      return out
    }, { repeatableRead: true })
  }

  // Свежий корпус заявки задания — в той же транзакции, что и переход.
  const jobCorpus = async (tx, jobId) => requestCorpus(tx, await one(tx, 'doc_check_ai_job_request', [jobId]))

  async function claim({ jobId, keyId, corpusHash }) {
    barrier()
    let current = null
    try {
      return await write(null, async (tx) => {
        const fresh = await jobCorpus(tx, jobId)
        current = fresh.corpusHash
        const out = await one(tx, 'doc_check_ai_claim', [jobId, keyId, corpusHash, current, docsHashOf(fresh.corpus)])
        await options.beforeCommit?.(tx)
        barrier()
        return out
      })
    } catch (err) {
      if (err instanceof DocCheckAiError && err.kind === 'corpus_changed') err.corpusHash = current
      throw err
    }
  }

  // Загрузки одного ID файла — по очереди (в пределах процесса): ключ объекта у них общий.
  const uploading = new Map()
  async function inTurn(id, fn) {
    const run = (uploading.get(id) ?? Promise.resolve()).then(fn)
    const tail = run.then(() => {}, () => {})
    uploading.set(id, tail)
    try { return await run } finally { if (uploading.get(id) === tail) uploading.delete(id) }
  }

  async function put({ jobId, fileId, keyId, name, bytes }) {
    const type = analysisFileType(name)
    if (!fileNameOk(name) || !Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > MAX_FILE_BYTES) {
      throw new TypeError('docCheckAi.upload: имя и файл от 1 байта до 25 МиБ')
    }
    if (!type || !type.matches(bytes)) throw new DocCheckAiError('media_type')
    const size = bytes.length
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const view = (f) => ({ id: f.id, name: f.name, size: Number(f.size), sha256: f.sha256 })
    barrier()
    const first = await write(null, async (tx) => {
      const out = await one(tx, 'doc_check_ai_file_begin', [jobId, fileId, keyId, name, size, sha256])
      barrier()
      return out
    })
    if (first.status === 'exists') return { created: false, file: view(first.file) }

    const s3 = storage()
    let etag
    try {
      const out = await s3.send(new PutObjectCommand({ Bucket: bucket, Key: first.key, Body: bytes, ContentType: type.mime, ContentLength: size }))
      etag = typeof out?.ETag === 'string' && out.ETag ? out.ETag.slice(0, 200) : null
    } catch (err) {
      throw new DocCheckAiError('storage_unavailable', { cause: err })
    }
    await options.afterPut?.({ s3Key: first.key })

    return write(null, async (tx) => {
      const out = await one(tx, 'doc_check_ai_file_save', [jobId, fileId, keyId, name, type.mime, size, sha256, etag])
      barrier()
      return { created: out.status === 'created', file: view(out.file) }
    })
  }
  const upload = (args) => inTurn(String(args?.fileId).toLowerCase(), () => put(args))

  async function result({ jobId, keyId, verdict, fileIds, documentIds }) {
    barrier()
    // ID документов заявки, с которыми сверялся результат: по ним отказ называет недоступные.
    let corpusIds = []
    const idsOf = (fresh) => fresh.corpus.files.map((f) => f.id)
    try {
      return await write(null, async (tx) => {
        const fresh = await jobCorpus(tx, jobId)
        corpusIds = idsOf(fresh)
        const out = await one(tx, 'doc_check_ai_result',
          [jobId, keyId, verdict, fileIds, documentIds, corpusIds])
        await options.beforeCommit?.(tx)
        barrier()
        return out
      })
    } catch (err) {
      // Файл портала удалён между чтением корпуса и записью ссылки: корпус читается заново.
      if (String(err?.code || '') === '23503') corpusIds = idsOf(await read(null, (tx) => jobCorpus(tx, jobId)))
      else if (!(err instanceof DocCheckAiError && err.kind === 'file_unavailable')) throw err
      const known = new Set(corpusIds)
      throw new DocCheckAiError('file_unavailable', { documentIds: documentIds.filter((id) => !known.has(id)) })
    }
  }

  async function failure({ jobId, keyId, code }) {
    barrier()
    return write(null, async (tx) => {
      const out = await one(tx, 'doc_check_ai_failure', [jobId, keyId, code])
      barrier()
      return out
    })
  }

  return { state, createJob, withdraw, saveComment, link, queue, claim, upload, result, failure }
}
