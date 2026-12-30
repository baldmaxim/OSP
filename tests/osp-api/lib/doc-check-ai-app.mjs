// Стенд «ИИ-анализа» на настоящем приложении (buildApp) и настоящем PostgreSQL: база doc-check-ai-db.mjs, поддельное хранилище в
// памяти и помощники запросов сотрудника и ключа выгрузки. Данные вымышленные.
//
//   const stand = await startStand()               // { ai: false } — база без миграции 20270422; { mainContract: false } — без 20270433
//   await stand.portal('GET', `/requests/${id}`, userId)
//   await stand.keyApi('PUT', `/analysis/jobs/${job}/claim`, { payload: { corpusHash } })
//   await stand.stop()
//
// Хранилище — настоящий S3Client с подменённым send: временные ссылки подписываются как на проде, а объекты живут в памяти.
import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { startDocCheckAiDb, SERVER } from './doc-check-ai-db.mjs'
import { SECRET, projectKey, userToken } from './tokens.mjs'
import { DEFAULT_LIMITS } from '../../../server/osp-api/src/lib/limits.js'

export const BASE = '/api/doc-review/v1'
export const PORTAL = '/api/doc-check-ai'
export const SUPABASE_URL = 'http://127.0.0.1:9'
export const BUCKET = 'osp-test'
export const ANALYSES = 'osp_private.doc_check_ai_analyses'
export const FILES = 'osp_private.doc_check_ai_analysis_files'
export const md5 = (buf) => `"${crypto.createHash('md5').update(buf).digest('hex')}"`
export const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

export const PDF = Buffer.from('%PDF-1.7\nсинтетический отчёт\n')
export const DOCX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('synthetic zip')])

// Прежний портал без своей базы: строка роли читается из Supabase — здесь на любой вопрос отвечает «юрист».
const supabaseLawyer = () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({
  data: { role: 'lawyer', is_approved: true, is_blocked: false, counterparty_id: null }, error: null }) }) }) }) })

// hooks.put — действие до записи объекта (задержка, отказ).
function memoryS3(S3Client) {
  const objects = new Map()
  const calls = []
  const hooks = { put: null }
  const client = new S3Client({ endpoint: 'http://s3.test', region: 'ru-central-1', forcePathStyle: true,
    credentials: { accessKeyId: 'a', secretAccessKey: 'b' } })
  client.send = async (command) => {
    const name = command.constructor.name
    const input = command.input
    calls.push({ name, input })
    if (name === 'PutObjectCommand') {
      await hooks.put?.(input)
      const buf = Buffer.from(input.Body)
      objects.set(input.Key, { buf, etag: md5(buf), type: input.ContentType })
      return { ETag: md5(buf) }
    }
    if (name === 'DeleteObjectCommand') { objects.delete(input.Key); return {} }
    const object = objects.get(input.Key)
    if (!object) throw Object.assign(new Error('NotFound'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } })
    if (name === 'HeadObjectCommand') return { ETag: object.etag, ContentLength: object.buf.length }
    throw new Error(`неожиданная команда ${name}`)
  }
  return { client, objects, calls, hooks }
}

export async function startStand({ ai = true, mainContract = ai } = {}) {
  const { buildApp, defaultDeps } = await import(path.join(SERVER, 'src', 'app.js'))
  const { S3Client } = createRequire(path.join(SERVER, 'package.json'))('@aws-sdk/client-s3')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-check-ai-'))
  const db = await startDocCheckAiDb({ ai, mainContract })
  const s3 = memoryS3(S3Client)
  const hooks = { afterPut: null, beforeCommit: null }
  const apps = []
  let ipSeq = 0
  const nextIp = () => `198.51.100.${(ipSeq++ % 250) + 1}`

  // off — выключатели: 'ai' (OSP_DOC_CHECK_AI) или 'review' (OSP_DOC_REVIEW); ownDb: false — прежний портал без своей базы.
  async function makeApp({ off = null, ownDb = true } = {}) {
    const readOnlyFile = path.join(fs.mkdtempSync(path.join(tmp, 'app-')), 'db-readonly')
    const own = ownDb ? {
      db: { url: db.url, caFile: '', poolMax: 6, secondLockRole: '' },
      dbGateway: { upstream: 'http://127.0.0.1:9', secret: 'gateway-secret-0123456789-abcdefghij', dbRole: 'api_login', readOnlyFile },
    } : {}
    const test = { afterPut: (x) => hooks.afterPut?.(x), beforeCommit: (tx) => hooks.beforeCommit?.(tx) }
    const app = buildApp({
      config: {
        host: '127.0.0.1', port: 0,
        supabaseUrl: SUPABASE_URL, supabaseAnonKey: projectKey('anon'), supabaseServiceKey: 'service-test-key', supabaseJwtSecret: SECRET,
        s3: { endpoint: 'http://s3.test', bucket: BUCKET, region: 'ru-central-1', accessKeyId: 'a', secretAccessKey: 'b' },
        anthropicApiKey: '', ratesApiKeys: [], userStatusTtlMs: 0, ...own,
        docReview: { enabled: off !== 'review' },
        ...(off === 'ai' ? {} : { docCheckAi: { enabled: true } }),
      },
      deps: { ...defaultDeps, createS3: () => s3.client, docReview: { ai: test }, ...(ownDb ? {} : { createSupabase: supabaseLawyer }) },
      limits: { ...DEFAULT_LIMITS, authFailPerIp: { max: 1e6, windowMs: 60_000 }, docReviewPerKey: { max: 1e6, windowMs: 60_000 } },
      logger: { level: 'silent' },
    })
    await app.ready()
    app.barrierFile = readOnlyFile
    apps.push(app)
    return app
  }

  const seed = db.seed
  const S = {}
  const U = {}
  const K = {}
  S.obj = seed.object({ name: 'Тест: ЖК Северный' })
  S.other = seed.object({ name: 'Тест: чужой объект' })
  U.lawyer = seed.employee({ role: 'lawyer', docCheck: 'edit', fullName: 'Юрист Тестов' })
  U.colleague = seed.employee({ role: 'lawyer', fullName: 'Коллега Тестова' })
  U.admin = seed.employee({ role: 'admin', fullName: 'Администратор Тестов' })
  U.economist = seed.employee({ role: 'economist', docCheck: 'edit', fullName: 'Экономист Тестова' })
  U.manager = seed.employee({ role: 'construction_manager', docCheck: 'edit', fullName: 'Рукстрой Тестов' })
  U.contractor = seed.employee({ role: 'contractor', counterparty: seed.counterparty({ name: 'ООО «Подрядчик»' }), fullName: 'Подрядчик Тестов' })
  // Юрист, которому доступен только чужой объект, и юрист, которому виден только объект заявки.
  U.outsider = seed.employee({ role: 'lawyer', fullName: 'Юрист чужого объекта' })
  db.sql(`UPDATE public.user_roles SET object_ids = ARRAY['${S.other}']::uuid[] WHERE user_id = '${U.outsider}'`)
  U.scoped = seed.employee({ role: 'lawyer', fullName: 'Юрист своего объекта' })
  db.sql(`UPDATE public.user_roles SET object_ids = ARRAY['${S.obj}']::uuid[] WHERE user_id = '${U.scoped}'`)

  const app = await makeApp()
  const actor = { id: '0a0a0a0a-0000-4000-8000-00000000ad01', name: 'Администратор Тест' }
  K.ok = await app.apiKeys.issue({ actor, name: 'Бот анализа', scopes: ['doc_review'] })
  K.second = await app.apiKeys.issue({ actor, name: 'Второй компьютер', scopes: ['doc_review'] })
  K.rates = await app.apiKeys.issue({ actor, name: 'Ключ расценок', scopes: ['kp'] })

  // Как клиент сайта: у POST и DELETE тело — объект (пустой — {}), этого требует проверка входа (app.js).
  const portal = (method, url, userId, { payload, headers = {}, target = app } = {}) =>
    target.inject({ method, url: `${PORTAL}${url}`, remoteAddress: nextIp(), payload: payload ?? (method === 'GET' ? undefined : {}),
      headers: { ...(userId ? { authorization: `Bearer ${userToken(SUPABASE_URL, userId)}` } : {}), ...headers } })
  const keyApi = (method, url, { key = K.ok, target = app, payload, headers = {} } = {}) =>
    target.inject({ method, url: `${BASE}${url}`, remoteAddress: nextIp(), payload,
      headers: { ...(key ? { 'x-api-key': key.secret } : {}), ...headers } })
  const putFile = (job, id, name, bytes, options = {}) => keyApi('PUT', `/analysis/jobs/${job}/files/${id}`,
    { ...options, payload: bytes, headers: { 'x-file-name': encodeURIComponent(name), 'content-type': 'application/octet-stream', ...options.headers } })

  // Заявка с одним своим PDF и договором реестра с файлом.
  const scenario = ({ object = S.obj, contractObject = object } = {}) => {
    const request = seed.request({ type: 'ds', status: 'in_progress', object })
    const source = seed.file({ owner: request, name: 'ДС № 3.pdf', mime: 'application/pdf' })
    const contract = seed.contract({ type: 'dp', number: '15-26', object: contractObject, request })
    const registry = seed.file({ owner: contract, ownerType: 'contract', name: 'Договор.pdf', mime: 'application/pdf' })
    return { request, source, contract, registry }
  }
  const pack = async (request) => { app.docReviewData.clearCache(); return (await keyApi('GET', `/requests/${request}`)).json() }
  const indexTag = async () => { app.docReviewData.clearCache(); return (await keyApi('GET', '/index')).headers.etag }
  const sql1 = (text) => db.sql(text)
  const row = (request) => {
    const out = sql1(`SELECT row_to_json(x) FROM (SELECT * FROM ${ANALYSES} WHERE request_id = '${request}') x`)
    return out ? JSON.parse(out) : null
  }
  // Юрист оставляет заявку → ID задания.
  const ask = async (request, userId = U.lawyer) => {
    const res = await portal('POST', `/requests/${request}/job`, userId)
    if (res.statusCode !== 201) throw new Error(`заявка на анализ: ${res.statusCode} ${res.body}`)
    return res.json().job.id
  }
  const claim = async (job, request, options) =>
    keyApi('PUT', `/analysis/jobs/${job}/claim`, { ...options, payload: { corpusHash: (await pack(request)).corpusHash } })
  // Заявка → задание в работе.
  const taken = async (request) => {
    const job = await ask(request)
    const res = await claim(job, request)
    if (res.statusCode !== 200) throw new Error(`захват: ${res.statusCode} ${res.body}`)
    return job
  }
  const finish = (job, { verdict = 'Вердикт', fileIds = [], documentIds = [], ...options } = {}) =>
    keyApi('PUT', `/analysis/jobs/${job}/result`, { ...options, payload: { verdict, fileIds, documentIds } })

  // Дождаться, пока служба не держит открытых транзакций. db.sql блокирует цикл событий, поэтому откат миграции, начатый посреди
  // транзакции фоновой уборки, ждал бы её до lock_timeout.
  async function quiet() {
    for (let i = 0; i < 200; i++) {
      if (sql1(`SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND xact_start IS NOT NULL AND pid <> pg_backend_pid()`) === '0') return
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new Error('doc-check-ai: транзакции службы не завершились')
  }

  async function stop() {
    for (const instance of apps) { try { await instance.close() } catch { /* закрыто */ } }
    await db.stop()
    fs.rmSync(tmp, { recursive: true, force: true })
  }

  return { db, seed, app, makeApp, s3, hooks, S, U, K, portal, keyApi, putFile, scenario, pack, indexTag, row, ask, claim, taken, finish, quiet, stop }
}
