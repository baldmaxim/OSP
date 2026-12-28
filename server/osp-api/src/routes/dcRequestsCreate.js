// /api/dc-requests-create/v1/* — клиентский ключ «Заявки на ДС: только создание» (границы доступа — src/lib/dcRequestsCreateApi.js, данные —
// src/lib/dcRequestsCreate.js). Описание для потребителя — docs/DC_REQUESTS_CREATE_API.md.
//
//   GET  /me              — проверка ключа: название, начало ключа, срок;
//   GET  /objects         — { items: [{ id, name }], nextCursor }; ?q= часть названия, ?limit= 1–100 (по умолчанию 50), ?cursor=;
//   GET  /counterparties  — { items: [{ id, name, inn }], nextCursor }; ?inn= точный ИНН, ?q=, ?limit=, ?cursor=;
//   POST /requests        — создать заявку: 201 { id, request_number, files_until, created: true }; повтор с тем же id и полями — 200, created: false;
//   POST /files           — { action: upload | confirm, … } к заявке этого же ключа (регистрирует s3Presign.js: обработчик загрузки общий).
// Правки, удаления, чтения заявок и скачивания файлов нет: таких маршрутов нет. Незнакомое поле или параметр — 400, а не молчаливый пропуск: клиент
// не должен думать, что записал стадию или договор. Ошибки — { error, code }, Cache-Control: no-store.
import { z } from 'zod'
import { access } from '../lib/access.js'
import { createKeyRoutes } from '../lib/serviceApi.js'
import { DC_REQUESTS_CREATE_PROFILE as PROFILE, DC_REQUESTS_CREATE_ROUTE as ROUTE } from '../lib/dcRequestsCreateApi.js'
import { CreateError } from '../lib/dcRequestsCreate.js'
import { BadCursorError, LIST_DEFAULT, LIST_MAX, MAX_CURSOR_CHARS, stripSpaces } from '../lib/counterpartiesData.js'
import { DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT } from '../lib/db.js'
import { READONLY_CODE, READONLY_TEXT } from '../lib/writeBarrier.js'
import { fileNameOk } from '../lib/docReviewMessages.js'
import { codeOf, schemaMissing, unavailable, SCHEMA_MISSING } from './counterparties.js'

const RETRY_AFTER = 60
const TEXT = {
  schema: 'Приём заявок ещё не подготовлен на сервере: не применены миграции базы. Повторите позже',
  conflict: 'Заявка с этим id уже есть, и её поля отличаются: изменить заявку этим ключом нельзя. Для новой заявки нужен новый id',
  object: 'Объект не найден (object_id)',
  counterparty: 'Контрагент не найден (counterparty_id)',
  action: 'Этому ключу доступны только действия upload и confirm',
  noRequest: 'Заявка не найдена среди созданных этим ключом',
  closed: 'Срок приёма файлов к этой заявке истёк: сутки после создания',
}

const send = (reply, status, body) => reply.code(status).header('cache-control', 'no-store').send(body)
const fail = (request, reply, status, code, error, { reason = null, retryAfter = null, ...extra } = {}) => {
  if (reason && request.serviceCall) request.serviceCall.reason = reason
  if (retryAfter) reply.header('retry-after', String(retryAfter))
  return send(reply, status, { error, code, ...extra })
}
// Имена неверных полей (без значений): клиент чинит запрос, не угадывая. Незнакомые имена — как прислал клиент, поэтому с пределом.
const badFields = (error) => [...new Set(error.issues.flatMap((i) => (i.code === 'unrecognized_keys' ? i.keys : [String(i.path[0] ?? '')])))]
  .filter(Boolean).slice(0, 20).map((name) => name.slice(0, 64))
const badRequest = (request, reply, error) => {
  const fields = badFields(error)
  return fail(request, reply, 400, 'OSP_BAD_REQUEST', fields.length ? `Неверные или незнакомые поля: ${fields.join(', ')}` : 'Неверный запрос',
    { reason: 'bad_param', fields })
}

// Общие отказы базы: нет миграции — 503 OSP_SCHEMA_MISSING, база не ответила — 503 OSP_UNAVAILABLE (повторить с тем же id безопасно).
const guarded = (fn) => async (request, reply) => {
  try {
    return await fn(request, reply)
  } catch (err) {
    if (err instanceof BadCursorError) {
      return fail(request, reply, 400, err.code, 'Курсор не подходит к этому запросу: начните список заново или передайте те же параметры', { reason: 'bad_param' })
    }
    if (schemaMissing(err)) {
      request.log.error({ code: codeOf(err) || codeOf(err?.cause) }, 'dc requests create: schema')
      return fail(request, reply, 503, SCHEMA_MISSING, TEXT.schema, { reason: 'schema_missing', retryAfter: RETRY_AFTER })
    }
    if (unavailable(err)) {
      request.log.error({ code: codeOf(err) || codeOf(err?.cause) || 'CONNECT' }, 'dc requests create')
      return fail(request, reply, 503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, { retryAfter: RETRY_AFTER })
    }
    throw err
  }
}

// ── Схемы ────────────────────────────────────────────────────────────────────────────────────────────────
const UUID = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i).transform((v) => v.toLowerCase())
// Пустая строка — «нет значения», как в форме портала. NUL база не хранит, непарный суррогат исказился бы.
const text = (max) => z.string().refine((v) => !v.includes('\u0000') && v.isWellFormed()).transform((v) => v.trim())
  .refine((v) => v.length <= max).transform((v) => v || null).nullish()
const oneOf = (...values) => z.enum(values).nullish()
// numeric(14, 2): не больше 12 знаков до запятой и двух после — лишние знаки база молча округлила бы.
const money = z.number().refine((v) => Math.abs(v) < 1e12 && Math.round(v * 100) / 100 === v).nullish()
const day = z.string().regex(/^20\d{2}-\d{2}-\d{2}$/)
  .refine((v) => { const t = Date.parse(`${v}T00:00:00Z`); return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v }).nullish()

export const REQUEST_FIELDS = {
  id: UUID,
  object_id: UUID,
  counterparty_id: UUID.nullish(),
  ds_number: text(100),
  works_description: text(20_000),
  ds_type: oneOf('psdc_change', 'extra_in_contract', 'extra_out_contract', 'tender_ds'),
  material_type: oneOf('tolling', 'realization'),
  division: oneOf('monolith', 'nvf_spk', 'general', 'hvac_water', 'electrical', 'finishing'),
  expected_approval_date: day,
  amount_before: money,
  amount_contractor: money,
  vor_amount_before: money,
  notes: text(5000),
}
const REQUEST = z.strictObject(REQUEST_FIELDS)

export const FILE_FIELDS = {
  action: z.enum(['upload', 'confirm']),
  request_id: UUID,
  operation_id: UUID,
  file_name: z.string().refine(fileNameOk),
  mime_type: z.string().min(1).max(255).regex(/^[\x20-\x7e]+$/),
  size_bytes: z.number().int().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/i).nullish(),
  notes: text(500),
}
const FILE = z.strictObject(FILE_FIELDS)
// Поля тела для снимка прав (tests/osp-api/baseline/routes.json); значения и незнакомые поля проверяет обработчик — с ответом по полям.
const bodyOf = (fields) => z.looseObject(Object.fromEntries(Object.keys(fields).map((name) => [name, z.unknown().optional()])))

const Q = z.string().max(400).refine((v) => !v.includes('\u0000')).transform((v) => v.trim()).pipe(z.string().min(1).max(100))
const LIMIT = z.string().regex(/^\d{1,3}$/).transform(Number).pipe(z.number().int().min(1).max(LIST_MAX))
const CURSOR = z.string().min(1).max(MAX_CURSOR_CHARS).regex(/^[A-Za-z0-9_-]+$/)
const INN = z.string().max(64).transform(stripSpaces).pipe(z.string().regex(/^(?:\d{10}|\d{12})$/))
const OBJECTS_QUERY = z.strictObject({ q: Q.optional(), limit: LIMIT.optional(), cursor: CURSOR.optional() })
const COUNTERPARTIES_QUERY = OBJECTS_QUERY.extend({ inn: INN.optional() })

// ── Маршруты ─────────────────────────────────────────────────────────────────────────────────────────────
export function registerDcRequestsCreate(app, { serviceApi = null, gatewayOn = false, dcRequestsCreate: store = null }) {
  const { check, done } = createKeyRoutes(app, { serviceApi, ready: gatewayOn && Boolean(store) })
  const route = (what, { body, handler }) => {
    const { method, url, reason } = ROUTE[what]
    app.route({
      method, url, ...(method === 'GET' ? { exposeHeadRoute: false } : {}),
      config: { access: access.apiKey({ reason, check: check(PROFILE, what) }), ...(body ? { body } : {}) },
      onResponse: done,
      handler: guarded(handler),
    })
  }

  route('me', { handler: async (request, reply) => {
    const { key } = request.serviceCall
    return send(reply, 200, {
      key: { name: key.name || '', prefix: key.prefix || null, expiresOn: key.expiresOn || null },
      scope: PROFILE.scope,
      requests: ROUTE.requests.url,
      files: ROUTE.files.url,
    })
  } })

  const list = (what, schema, load) => route(what, { handler: async (request, reply) => {
    const query = schema.safeParse(request.query ?? {})
    if (!query.success) return badRequest(request, reply, query.error)
    return send(reply, 200, await load({ q: null, cursor: null, limit: LIST_DEFAULT, ...query.data }))
  } })
  list('objects', OBJECTS_QUERY, (query) => store.objects(query))
  list('counterparties', COUNTERPARTIES_QUERY, (query) => store.counterparties(query))

  route('requests', { body: bodyOf(REQUEST_FIELDS), handler: async (request, reply) => {
    const input = REQUEST.safeParse(request.body)
    if (!input.success) return badRequest(request, reply, input.error)
    const { key } = request.serviceCall
    try {
      const saved = await store.create({ key, author: PROFILE.actor(key), input: input.data })
      return send(reply, saved.created ? 201 : 200, {
        id: saved.id, request_number: saved.requestNumber, files_until: saved.uploadUntil, created: saved.created,
      })
    } catch (err) {
      if (!(err instanceof CreateError)) throw err
      if (err.kind === 'readonly') return fail(request, reply, 503, READONLY_CODE, READONLY_TEXT, { reason: 'read_only', retryAfter: RETRY_AFTER })
      if (err.kind === 'conflict') return fail(request, reply, 409, 'OSP_ID_CONFLICT', TEXT.conflict, { reason: 'conflict' })
      return fail(request, reply, 422, 'OSP_REFERENCE_NOT_FOUND', TEXT[err.kind], { reason: 'not_found', fields: [`${err.kind}_id`] })
    }
  } })
}

// Файл к своей заявке — общим обработчиком загрузки (src/routes/s3Presign.js, presign): ему передаются только разобранные здесь поля, поэтому раздел
// файла (category), папка и версия клиенту недоступны — файл ложится в «Документы» заявки. Ответ — без ключа объекта и служебных колонок.
export function registerDcRequestsCreateFiles(app, { keyCheck, keyDone, presign, getServiceClient, origins }) {
  const { method, url, reason } = ROUTE.files
  app.route({ method, url, config: {
    access: access.apiKey({ reason, check: keyCheck(PROFILE, 'files') }),
    body: bodyOf(FILE_FIELDS),
  }, onResponse: keyDone, handler: guarded(async (request, reply) => {
    const { action } = request.body
    if (typeof action === 'string' && !FILE_FIELDS.action.safeParse(action).success) {
      return fail(request, reply, 403, 'OSP_ACTION_DENIED', TEXT.action, { reason: 'forbidden_resource' })
    }
    const parsed = FILE.safeParse(request.body)
    if (!parsed.success) return badRequest(request, reply, parsed.error)
    const { key } = request.serviceCall
    request.serviceCall.resource = `files:${action}`
    if (!origins) return fail(request, reply, 503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, { retryAfter: RETRY_AFTER })
    const { request_id: requestId, ...file } = parsed.data
    const state = await origins.uploadState({ keyId: key.id, requestId })
    if (state === 'not_found') return fail(request, reply, 404, 'OSP_NOT_FOUND', TEXT.noRequest, { reason: 'not_found' })
    if (state !== 'open') return fail(request, reply, 403, 'OSP_UPLOAD_CLOSED', TEXT.closed, { reason: 'forbidden_resource' })
    // Дальше — как у служебных ключей: без учётки, служебным клиентом; границу держат проверка выше и профиль.
    request.auth = {
      supabase: getServiceClient(),
      user: { id: null, email: '' },
      roleRow: { role: PROFILE.role, counterparty_id: null, is_approved: true, is_blocked: false, full_name: PROFILE.actor(key) },
      apiKey: key,
      apiProfile: PROFILE,
    }
    request.body = { ...file, owner_type: 'dc_request', owner_id: requestId }
    reply.header('cache-control', 'no-store')
    const result = await presign(request, reply)
    if (reply.sent || !result || result === reply) return result
    if (result.document) {
      const { id, file_name, mime_type, size_bytes, created_at } = result.document
      return { document: { id, file_name, mime_type, size_bytes, created_at }, already: result.already === true }
    }
    return { presigned_url: result.presigned_url, expires_in: result.expires_in }
  }) })
}
