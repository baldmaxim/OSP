// Поддельный внешний API EstiMat v1 на 127.0.0.1 для тестов клиента, адаптера и CLI (живой EstiMat тесты не трогают).
//
//   const fake = await startFakeEstimat()
//   const seed = fake.seedProject({ items: 230, vors: 3 })   // объект, смета, строки с материалами, справочники, шифры, ВОР
//   fake.fail('/items', { status: 429, headers: { 'retry-after': '2' }, error: 'rate_limited', times: 2 })
//   …
//   await fake.close()
//
// Только синтетика: названия вымышленные, ФИО нет, uuid вида …-4000-8000-…, ключ — тестовый (TOKEN).
// Что умеет:
//   • операции выжимки tests/osp-api/fixtures/estimat-openapi-1.18.0.json (права операции — оттуда же) и /openapi.json
//     (без ключа, ETag, 304 по If-None-Match, X-Contract-Sha256); extraOperations — пути волны EstiMat в документе;
//   • ключ: Authorization: Bearer TOKEN; нет — 401 api_token_required, чужой — 401 api_token_invalid, revoked — 401
//     api_token_revoked; права роли — state.scopes, недостающее — 403 insufficient_scope с details.missing;
//   • курсор привязан к пути и фильтрам (как в EstiMat): чужой, испорченный или устаревший (invalidateCursors) — 400
//     invalid_cursor; ignoreCursor = n — n раз курсор не учитывается: первая страница и предупреждение cursor_ignored;
//     limit > maxLimit — урезается с предупреждением limit_clamped;
//   • ошибки — в виде ApiError EstiMat ({ error, message, failureClass, recovery, requestId, details? }), recovery — как
//     у EstiMat для чтения (retry → retry_new_key с retryAfterSec и maxAttempts; human → escalate_to_human; …);
//   • сбои: fail(совпадение, { status, error, headers, body, times, hangMs, bigBody, bigDeclared, location, echoToken, details }):
//     error — ответ ApiError с этим кодом; body — сырое тело (страница прокси); location — перенаправление; echoToken —
//     полученный ключ в тексте ответа (проверка, что клиент его вычищает);
//   • requests — журнал запросов (метод, путь, query, был ли верный ключ; сам ключ не пишется); violations — запросы не GET
//     или вне известных путей: тест ждёт, что список пуст; elsewhereHits — заходы на адрес перенаправления.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

export const PREFIX = '/api/external/v1'
export const TOKEN = 'estm_0a1b2c3d.Test-Only_Secret-For-OSP-Fake-EstiMat-00001'
export const REQUIRED_SCOPES = ['estimates:read', 'vor:read', 'catalog:read']
export const CONTRACT_SHA = 'c0ffee00'.repeat(8)
export const DIGEST_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'estimat-openapi-1.18.0.json')
export const DIGEST = JSON.parse(fs.readFileSync(DIGEST_FILE, 'utf8'))

const hex = (n, w) => Number(n).toString(16).padStart(w, '0')
const KIND = { project: 1, estimate: 2, item: 3, material: 4, zone: 5, ltype: 6, ltag: 7, category: 8, type: 9, cipher: 10, cversion: 11, vor: 12, contractor: 13, contract: 14, misc: 15 }
export const fakeId = (kind, n) => `${hex(KIND[kind] || KIND.misc, 8)}-0000-4000-8000-${hex(n, 12)}`
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Правила recovery EstiMat для чтения (server/src/lib/external/recovery.ts): класс отказа и вид восстановления.
const RULES = {
  api_token_required: ['authorization', 'human'],
  api_token_invalid: ['authorization', 'human'],
  api_token_revoked: ['authorization', 'human'],
  api_token_expired: ['authorization', 'human'],
  insufficient_scope: ['authorization', 'human'],
  forbidden: ['authorization', 'human'],
  validation_failed: ['input_validation', 'fix_input'],
  invalid_cursor: ['input_validation', 'fix_input'],
  not_found: ['not_found', 'reread'],
  rate_limited: ['rate_limit', 'retry', 1, 5],
  estimate_busy: ['concurrency', 'retry', 2, 5],
  operation_timeout: ['timeout', 'retry', 2, 3],
  database_busy: ['capacity', 'retry', 2, 3],
  internal_error: ['application', 'retry', 2, 3],
}
const STATUS = {
  api_token_required: 401, api_token_invalid: 401, api_token_revoked: 401, api_token_expired: 401,
  insufficient_scope: 403, forbidden: 403, validation_failed: 400, invalid_cursor: 400, not_found: 404, rate_limited: 429,
  estimate_busy: 409, operation_timeout: 503, database_busy: 503, internal_error: 500,
}

export function apiError(code, { message = `Отказ ${code}`, details, retryAfterSec, routed = true } = {}) {
  const [failureClass, kind, defRetry, maxAttempts] = RULES[code] || ['unknown', 'human']
  let recovery
  if (kind === 'human') recovery = { strategy: 'escalate_to_human', sameIdempotencyKey: false }
  else if (kind === 'fix_input' || (code === 'not_found' && !routed)) recovery = { strategy: 'fix_input', sameIdempotencyKey: false }
  else if (kind === 'reread') recovery = { strategy: 'reread_then_retry', sameIdempotencyKey: false }
  else recovery = { strategy: 'retry_new_key', sameIdempotencyKey: false, retryAfterSec: retryAfterSec ?? defRetry, maxAttempts }
  const body = { error: code, message, failureClass, recovery, requestId: `req-${hex(Math.floor(Math.random() * 0xffffff), 6)}` }
  if (details !== undefined) body.details = details
  return body
}

// ── Синтетические записи по схемам выжимки ────────────────────────────────────────────────────────────────────────────

export function makeMaterial(n, itemId, estimateId, over = {}) {
  return {
    id: fakeId('material', n), itemId, materialId: null, description: `Материал ${n}`, unit: 'шт', unitId: null,
    quantity: 2 * n, unitPrice: 10, total: 20 * n, qtyRatio: 2, qtyBase: null, isBase: false, acquirer: null,
    status: 'active', needsReview: false, sortOrder: n, externalRef: null, version: 1, ...over,
  }
}

export function makeItem(n, { estimateId, categoryId = null, costTypeId = null, zoneId = null, materials = 1, ...over } = {}) {
  const id = fakeId('item', n)
  return {
    id, costTypeId, costCategoryId: categoryId, rateId: null, description: `Работа ${n}\nвторая строка описания`, unit: 'м2',
    unitId: null, quantity: n + 0.5, unitPrice: 100, total: 100 * (n + 0.5), sortOrder: n,
    locations: zoneId ? [{ zoneId, floors: [1, 2] }] : [], locationTypeName: 'Квартира', locationTagName: null,
    volumeType: 'main', source: 'manual', needsReview: false, externalRef: null, version: 1,
    materials: Array.from({ length: materials }, (_, i) => makeMaterial(n * 10 + i, id, estimateId)),
    rdCiphers: [],
    ...over,
  }
}

export async function startFakeEstimat({ digest = DIGEST } = {}) {
  const state = {
    role: 'rp',
    scopes: [...REQUIRED_SCOPES, 'references:read'],
    projectId: null,
    expiresAt: null,
    apiVersion: digest.apiVersion,
    projects: [],
    estimates: new Map(), // projectId → { estimateId, status, created, multiple }
    items: new Map(), // estimateId → строки (с materials)
    zones: new Map(),
    locationTypes: new Map(),
    locationTags: new Map(),
    categories: [],
    types: [],
    ciphers: new Map(), // projectId → шифры
    costTypeCiphers: new Map(), // estimateId → наборы
    vors: new Map(), // estimateId → ВОР
    changes: new Map(), // estimateId → ({ since, limit }) → { data, meta }
  }
  const fake = {
    state,
    requests: [],
    violations: [],
    elsewhereHits: 0,
    faults: [],
    revoked: false,
    maxLimit: 100,
    defaultLimit: 50,
    ignoreCursor: 0,
    cursorGeneration: 1,
    extraOperations: [],
    url: '',
  }

  // Маршруты: шаблон выжимки → обработчик. Права операции — из выжимки.
  const routes = []
  const route = (key, handler) => {
    const op = digest.operations[key]
    if (!op) throw new Error(`fake-estimat: в выжимке нет ${key}`)
    const re = new RegExp(`^${op.path.replace(/\{[^}]+\}/g, '([^/]+)')}$`)
    routes.push({ key, re, scopes: op.requiredScopes || [], handler, params: [...op.path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]) })
  }

  class Reply { constructor(status, body, headers = {}) { this.status = status; this.body = body; this.headers = headers } }
  const fail = (code, opts) => new Reply(STATUS[code] || 400, apiError(code, opts))
  const needUuid = (v) => { if (!UUID.test(v)) throw fail('validation_failed', { message: 'id — не uuid' }) }
  const known = (map, id) => { needUuid(id); if (!map.has(id)) throw fail('not_found'); return map.get(id) }
  const project = (id) => { needUuid(id); const p = state.projects.find((x) => x.id === id); if (!p) throw fail('not_found'); return p }
  const estimateExists = (id) => { needUuid(id); if (![...state.estimates.values()].some((e) => e.estimateId === id)) throw fail('not_found'); return id }

  function limitOf(q) {
    if (q.limit === undefined) return { limit: fake.defaultLimit, warnings: [] }
    const n = Number(q.limit)
    if (!Number.isInteger(n) || n < 1) throw fail('validation_failed', { message: 'limit — целое от 1' })
    if (n > fake.maxLimit) return { limit: fake.maxLimit, warnings: [`limit_clamped: запрошено ${n}, страница не бывает больше ${fake.maxLimit} — остальное по meta.nextCursor`] }
    return { limit: n, warnings: [] }
  }
  // Курсор: смещение + ключ набора фильтров + поколение. Чужой набор, порча, устаревание — 400 invalid_cursor.
  function page(rows, q, filterKey) {
    const { limit, warnings } = limitOf(q)
    let offset = 0
    if (q.cursor !== undefined) {
      if (fake.ignoreCursor > 0) {
        fake.ignoreCursor -= 1
        warnings.push('cursor_ignored: курсор прежнего формата не учтён, отдана ПЕРВАЯ страница — начните обход заново с её meta.nextCursor')
      } else {
        let c
        try { c = JSON.parse(Buffer.from(String(q.cursor), 'base64url').toString('utf8')) } catch { c = null }
        if (!c || c.k !== filterKey || c.g !== fake.cursorGeneration || !Number.isInteger(c.o) || c.o < 0) throw fail('invalid_cursor', { message: 'Курсор не к этому запросу' })
        offset = c.o
      }
    }
    const slice = rows.slice(offset, offset + limit)
    const next = offset + limit < rows.length ? Buffer.from(JSON.stringify({ o: offset + limit, k: filterKey, g: fake.cursorGeneration })).toString('base64url') : null
    const meta = { limit, nextCursor: next }
    if (warnings.length) meta.warnings = warnings
    return { data: slice, meta }
  }

  route('GET /capabilities', () => ({ data: { role: state.role, scopes: [...state.scopes], projectId: state.projectId, expiresAt: state.expiresAt, apiVersion: state.apiVersion, contractSha256: CONTRACT_SHA } }))
  route('GET /projects', () => ({ data: state.projects }))
  route('GET /projects/{}', (_, [id]) => ({ data: project(id) }))
  route('GET /projects/{}/estimate', (_, [id]) => {
    project(id)
    const e = state.estimates.get(id)
    if (!e) throw fail('not_found', { message: 'Сметы нет' })
    return { data: { ...e } }
  })
  route('GET /estimates/{}/items', (q, [id]) => {
    estimateExists(id)
    if (q.include !== undefined && q.include !== 'materials') throw fail('validation_failed', { message: 'include' })
    let rows = state.items.get(id) || []
    if (q.costTypeId !== undefined) rows = rows.filter((r) => (q.costTypeId === 'none' ? r.costTypeId === null : r.costTypeId === q.costTypeId))
    const filterKey = JSON.stringify(['items', id, q.costTypeId ?? null, q.include ?? null])
    const out = page(rows, q, filterKey)
    out.data = out.data.map((r) => {
      const copy = { ...r }
      if (q.include !== 'materials') delete copy.materials
      return copy
    })
    return out
  })
  route('GET /estimates/{}/changes', (q, [id]) => {
    estimateExists(id)
    if (q.since !== undefined && !Number.isFinite(Date.parse(q.since))) throw fail('validation_failed', { message: 'since' })
    const { limit, warnings } = limitOf(q)
    const fn = state.changes.get(id)
    const out = fn ? fn({ since: q.since ?? null, limit }) : { data: { items: [], materials: [], deleted: [] }, meta: { limit, nextSince: new Date().toISOString(), truncated: false } }
    if (warnings.length) out.meta = { ...out.meta, warnings }
    return out
  })
  route('GET /projects/{}/zones', (_, [id]) => { project(id); return { data: state.zones.get(id) || [] } })
  route('GET /projects/{}/location-types', (_, [id]) => { project(id); return { data: state.locationTypes.get(id) || [] } })
  route('GET /projects/{}/location-tags', (_, [id]) => { project(id); return { data: state.locationTags.get(id) || [] } })
  route('GET /catalog/categories', () => ({ data: state.categories, meta: { catalogSource: 'portal' } }))
  route('GET /catalog/types', (q) => ({ data: q.categoryId ? state.types.filter((t) => t.categoryId === q.categoryId) : state.types, meta: { catalogSource: 'portal' } }))
  route('GET /projects/{}/ciphers', (_, [id]) => { project(id); return { data: state.ciphers.get(id) || [] } })
  route('GET /estimates/{}/ciphers', (_, [id]) => ({ data: known(state.costTypeCiphers, estimateExists(id)) }))
  route('GET /estimates/{}/vors', (q, [id]) => page(state.vors.get(estimateExists(id)) || [], q, JSON.stringify(['vors', id])))

  // Документ спецификации: операции выжимки и, по желанию теста, пути волны EstiMat.
  function openapiDoc() {
    const paths = {}
    for (const [key, op] of Object.entries(digest.operations)) {
      const method = key.split(' ')[0].toLowerCase()
      paths[op.path] = { ...(paths[op.path] || {}), [method]: { operationId: op.operationId } }
    }
    for (const key of fake.extraOperations) {
      const [method, p] = key.split(' ')
      paths[p] = { ...(paths[p] || {}), [method.toLowerCase()]: { operationId: `extra${Object.keys(paths).length}` } }
    }
    const body = JSON.stringify({ openapi: '3.0.3', info: { title: 'EstiMat (поддельный)', version: state.apiVersion }, paths })
    return { body, etag: `"${createHash('sha256').update(body).digest('base64url').slice(0, 27)}"` }
  }

  function takeFault(p) {
    for (const f of fake.faults) {
      if (f.times <= 0) continue
      const hit = typeof f.match === 'function' ? f.match(p) : f.match instanceof RegExp ? f.match.test(p) : p.includes(f.match)
      if (hit) { f.times -= 1; return f }
    }
    return null
  }

  const send = (res, status, body, headers = {}) => {
    const text = typeof body === 'string' ? body : JSON.stringify(body)
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers })
    res.end(text)
  }

  async function serveFault(f, req, res, presented) {
    if (f.hangMs) await new Promise((r) => setTimeout(r, f.hangMs))
    if (res.destroyed) return
    if (f.location) { res.writeHead(f.status || 302, { location: f.location }); res.end(); return }
    if (f.bigDeclared) { res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(f.bigDeclared) }); res.end('{}'); return }
    if (f.bigBody) {
      res.writeHead(200, { 'content-type': 'application/json' })
      const piece = Buffer.alloc(64 * 1024, 0x20)
      res.write('{"data":[')
      for (let sent = 0; sent < f.bigBody && !res.destroyed; sent += piece.length) {
        if (!res.write(piece)) await new Promise((r) => res.once('drain', r))
      }
      res.end(']}')
      return
    }
    if (f.body !== undefined) { send(res, f.status || 502, f.body, f.headers); return }
    const body = apiError(f.error || 'internal_error', { details: f.details, retryAfterSec: f.retryAfterSec, message: f.echoToken ? `ключ ${presented} не годится` : undefined })
    send(res, f.status || STATUS[f.error] || 500, body, f.headers)
  }

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x')
    const query = Object.fromEntries(u.searchParams)
    const auth = String(req.headers.authorization || '')
    const presented = auth.startsWith('Bearer ') ? auth.slice(7) : ''
    fake.requests.push({ method: req.method, path: u.pathname, query, tokenOk: presented === TOKEN, ifNoneMatch: req.headers['if-none-match'] || null })
    if (u.pathname === '/elsewhere') { fake.elsewhereHits += 1; send(res, 200, { data: [] }); return }
    if (req.method !== 'GET') { fake.violations.push(`${req.method} ${u.pathname}`); send(res, 405, apiError('validation_failed', { routed: false })); return }
    if (!u.pathname.startsWith(PREFIX)) { fake.violations.push(`GET ${u.pathname}`); send(res, 404, apiError('not_found', { routed: false })); return }
    const p = u.pathname.slice(PREFIX.length)
    const f = takeFault(p)
    if (f) { await serveFault(f, req, res, presented); return }
    if (p === '/openapi.json') {
      const { body, etag } = openapiDoc()
      const headers = { etag, 'x-contract-sha256': CONTRACT_SHA }
      if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return }
      send(res, 200, body, headers)
      return
    }
    const r = routes.find((x) => x.re.test(p))
    if (!r) { fake.violations.push(`GET ${p}`); send(res, 404, apiError('not_found', { routed: false })); return }
    if (!presented) { send(res, 401, apiError('api_token_required'), { 'www-authenticate': 'Bearer realm="EstiMat external API"' }); return }
    if (fake.revoked) { send(res, 401, apiError('api_token_revoked')); return }
    if (presented !== TOKEN) { send(res, 401, apiError('api_token_invalid')); return }
    const missing = r.scopes.filter((s) => !state.scopes.includes(s))
    if (missing.length) { send(res, 403, apiError('insufficient_scope', { details: { missing } })); return }
    try {
      const params = r.re.exec(p).slice(1).map((s) => decodeURIComponent(s))
      const out = r.handler(query, params)
      send(res, 200, out)
    } catch (err) {
      if (err instanceof Reply) send(res, err.status, err.body, err.headers)
      else send(res, 500, apiError('internal_error'))
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  fake.url = `http://127.0.0.1:${server.address().port}`

  Object.assign(fake, {
    fail(match, spec = {}) { fake.faults.push({ match, times: 1, ...spec }); return spec },
    clearFaults() { fake.faults.length = 0 },
    resetRequests() { fake.requests.length = 0; fake.violations.length = 0; fake.elsewhereHits = 0 },
    invalidateCursors() { fake.cursorGeneration += 1 },
    openapiDoc,
    reset() {
      fake.clearFaults()
      fake.resetRequests()
      Object.assign(fake, { revoked: false, maxLimit: 100, defaultLimit: 50, ignoreCursor: 0, extraOperations: [] })
      Object.assign(state, { role: 'rp', scopes: [...REQUIRED_SCOPES, 'references:read'], projectId: null, expiresAt: null, apiVersion: digest.apiVersion })
      state.projects.length = 0
      state.categories.length = 0
      state.types.length = 0
      for (const m of [state.estimates, state.items, state.zones, state.locationTypes, state.locationTags, state.ciphers, state.costTypeCiphers, state.vors, state.changes]) m.clear()
    },
    // Объект со сметой и всем, что ОСП читает. n — номер объекта (разные объекты не пересекаются по id).
    seedProject({ n = 1, items = 5, materials = 1, vors = 2, estimate = true, multiple = false } = {}) {
      const projectId = fakeId('project', n)
      const estimateId = fakeId('estimate', n)
      state.projects.push({ id: projectId, code: String(100000 + n), name: `Объект ${n}`, address: null, status: 'active' })
      const categoryId = fakeId('category', n)
      const typeId = fakeId('type', n)
      if (!state.categories.some((c) => c.id === categoryId)) {
        state.categories.push({ id: categoryId, name: `Раздел ${n}`, code: null, sortOrder: n })
        state.types.push({ id: typeId, name: `Вид работ ${n}`, code: null, sortOrder: n, categoryId })
      }
      const zoneId = fakeId('zone', n)
      state.zones.set(projectId, [{ id: zoneId, parentId: null, name: `Корпус ${n}`, kind: 'building', code: null, floorMin: 1, floorMax: 9 }])
      state.locationTypes.set(projectId, [{ id: fakeId('ltype', n), name: 'Квартира' }])
      state.locationTags.set(projectId, [{ id: fakeId('ltag', n), name: 'Санузел' }])
      const cipher = { id: fakeId('cipher', n), code: `РД-${n}-АР`, versions: [{ id: fakeId('cversion', n), date: '2026-11-01', source: 'manual' }], latestDate: '2026-11-01' }
      state.ciphers.set(projectId, [cipher])
      if (estimate) {
        state.estimates.set(projectId, { estimateId, status: 'active', created: false, multiple })
        state.items.set(estimateId, Array.from({ length: items }, (_, i) => makeItem(n * 100_000 + i + 1, { estimateId, categoryId, costTypeId: typeId, zoneId, materials })))
        state.costTypeCiphers.set(estimateId, [{ costTypeId: typeId, costTypeName: `Вид работ ${n}`, hasItems: items > 0, ciphers: [cipher] }])
        state.vors.set(estimateId, Array.from({ length: vors }, (_, i) => ({
          id: fakeId('vor', n * 1000 + i + 1), vorNo: n * 1000 + i + 1, name: `ВОР ${i + 1}`, estimateNumber1c: null, estimateId, projectId,
          createdAt: '2026-11-20T10:00:00.000Z', createdByName: 'Сметчик Тестовый', archived: false, deletionMarked: false,
          contractors: [{ contractorId: fakeId('contractor', n), contractorName: 'ООО «Пример»', contractNumber: null, contractDate: null }],
          contracts: [{ contractId: fakeId('contract', n), contractorId: fakeId('contractor', n), contractorName: 'ООО «Пример»', contractNumber: `Д-${n}`, contractDate: '2026-10-01', isPending: false }],
        })))
      }
      return { projectId, estimateId, categoryId, typeId, zoneId, cipherId: cipher.id }
    },
    async close() {
      server.closeAllConnections?.()
      await new Promise((resolve) => server.close(resolve))
    },
  })
  return fake
}
