// Защищённые маршруты Э5: реальные access, runtime, проекции и фикстуры ред.4.
// Подмена только внешнего fetch и закрытого SQL store; PostgreSQL-границы отдельно в estimat-live-store.test.mjs.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import Fastify from '../../server/osp-api/node_modules/fastify/fastify.js'
import { createRateLimit } from '../../server/osp-api/src/lib/limits.js'
import { installAccess } from '../../server/osp-api/src/lib/access.js'
import { createEstimatRuntime } from '../../server/osp-api/src/lib/estimatRuntime.js'
import { ESTIMAT_LIVE_SCOPES, ESTIMAT_SCHEMA_QUERY } from '../../server/osp-api/src/lib/estimatCapability.js'
import { createEstimatLiveStore } from '../../server/osp-api/src/lib/estimatLiveStore.js'
import { buildEstimatBasis } from '../../server/osp-api/src/shared/estimatLiveDiff.js'
import { registerEstimatLive } from '../../server/osp-api/src/routes/estimatLive.js'
import { buildApp, defaultDeps } from '../../server/osp-api/src/app.js'
import { loadConfig } from '../../server/osp-api/src/config.js'

const dto = JSON.parse(readFileSync(new URL('../../integration/osp-tender/samples/content-200-regular.json', import.meta.url))).response.body.data
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const U = { editor: id(1), viewer: id(2), other: id(3), denied: id(4), contractor: id(5), blocked: id(6), admin: id(7), unapproved: id(8) }
const T = id(10), O = id(11), S = id(12), L = id(13), R = id(14), B = id(15)
const sha = 'a'.repeat(64), time = Date.parse('2026-12-11T10:00:00Z'), iso = new Date(time).toISOString()
const key = 'estm_example.synthetic-live-route'
const summaryUrl = `/api/estimat/tenders/${T}/live`
const detailUrl = `/api/estimat/links/${L}/live`
const refreshUrl = summaryUrl + '/refresh'
const employee = { role: 'engineer', counterparty_id: null, is_approved: true, is_blocked: false }
const roles = new Map(Object.values(U).map(user => [user, { ...employee }]))
roles.set(U.contractor, { ...employee, role: 'contractor', counterparty_id: id(30) })
roles.set(U.blocked, { ...employee, is_blocked: true })
roles.set(U.unapproved, { ...employee, is_approved: false })
roles.set(U.admin, { ...employee, role: 'admin' })
const deferred = () => {
  let resolve
  const promise = new Promise(r => { resolve = r })
  return { promise, resolve }
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const fault = code => Object.assign(new Error('Внутренние данные: ' + key), { code })

const basisOf = () => ({ ...buildEstimatBasis(dto), basisId: B, kind: 'start', reviewedBy: U.editor, createdAt: iso,
  // Проверка границы ответа даже при лишних полях в JSON базы.
  hidden: { priceToken: dto.priceToken, unitPrice: 90001 } })
const sourceOf = (extra = {}) => ({
  status: 'ok', errorCode: null, forceFull: false, checkedAt: iso, okAt: iso, nextDueAt: new Date(time + 300000).toISOString(),
  contentToken: dto.contentToken, hashSchemaVersion: dto.hashSchemaVersion, currentRevisionId: dto.currentRevision?.id ?? null,
  name: dto.name, archived: dto.archived, deletionMarked: dto.deletionMarked, hasPayload: true, intervalMultiplier: 1,
  priceToken: dto.priceToken, payload: 'не отдавать', etag: '"private"', ...extra,
})
const linkOf = (extra = {}) => ({
  linkId: L, slotId: S, tenderId: T, objectId: O, projectId: dto.projectId, estimateId: dto.estimateId,
  sourceVorId: dto.vorId, sourceVorNo: dto.vorNo, sourceName: dto.name, state: 'active', current: true,
  linkedAt: iso, endedAt: null, endReason: null, linkedByName: 'Вымышленный сотрудник',
  source: sourceOf(), acknowledgedToken: dto.contentToken, releasedToken: dto.contentToken, priceChanged: true,
  releases: [{ releaseId: R, seq: 1, contentToken: dto.contentToken, generatorVersion: '1', fileSize: 12345,
    createdAt: iso, publishedAt: null, publishedBy: null, s3DocumentId: null, s3Key: 'private-key', priceToken: dto.priceToken }],
  priceToken: dto.priceToken, apiKeyId: id(90), ...extra,
})
const slotOf = () => ({ slotId: S, targetVersion: '1', name: 'ВОР тест', versionGroupId: S, estimateName: 'Смета', archivedAt: null, unitPrice: 42 })
const tenderOf = user => ({ tenderId: T, objectId: O, status: 'Подготовка ВОР', deletedAt: null,
  canEdit: [U.editor, U.admin].includes(user), canLoad: user===U.admin, binding: { projectId: dto.projectId, liveEnabled: true, priceToken: dto.priceToken } })
const noPrices = obj => {
  if (obj === null || typeof obj !== 'object') return
  for (const [key, value] of Object.entries(obj)) {
    assert.ok(!['priceToken','unitPrice','total','prices','payload','etag','s3Key','apiKeyId','hidden'].includes(key), `Лишнее поле ${key}`)
    noPrices(value)
  }
}

function response(data, headers = {}) { return new Response(JSON.stringify(data), { headers }) }
async function harness(t, { live = true, schema = true, activate = true, refreshLimit = 10, detailDeadlineMs, book = false } = {}) {
  let currentTime = time
  const state = { schema, readOnly: false, requests: [], dbCalls: [], storeCalls: [], wake: 0, link: linkOf(), basis: basisOf(),
    data: structuredClone(dto), refreshedCount: 1, canViewPrices: false }
  const runtime = createEstimatRuntime({
    db: { read: async (_who, run) => run({ query: async (sql, args) => {
      assert.equal(sql, ESTIMAT_SCHEMA_QUERY)
      assert.ok(args[3].includes('osp_private.estimat_price_view_allowed(uuid)'))
      state.dbCalls.push('schema')
      return { rows: [{ ready: state.schema, liveReady: state.schema && state.liveSchema !== false,
        releaseReady: state.releaseReady, publicationReady: state.publicationReady }] }
    } }) },
    config: { live, token: key, baseUrl: 'https://estimat.example.invalid' },
    canDiscover: () => !state.readOnly,
    deps: { now: () => currentTime, estimatClient: {
      sleep: async ms => { await state.beforeSleep?.(); currentTime += ms },
      fetch: async url => {
        const path = new URL(url).pathname
        state.requests.push(path)
        if (path.endsWith('/capabilities')) return response({ data: { role: 'engineer', scopes: ESTIMAT_LIVE_SCOPES,
          projectId: null, expiresAt: null, apiVersion: '1.32.0', contractSha256: sha } })
        if (path.endsWith('/openapi.json')) return response({ info: { version: '1.32.0' }, paths: { '/vors/{vorId}/content': { get: {} },
          ...(book ? { '/vors/{vorId}/book': { get: {} } } : {}) } }, { 'x-contract-sha256': sha, etag: '"spec"' })
        assert.fail('Маршрут просмотра не вызывает EstiMat')
      },
    } },
  })
  const requireRead = (who, requested, expected) => {
    assert.equal(who.email, 'employee@example.invalid')
    if (who.userId === U.denied) throw fault('EM403')
    if (who.userId === U.other || requested !== expected) throw fault('EM404')
    return who.userId
  }
  runtime.store = {
    async readTender(who, requested) {
      state.storeCalls.push({ kind: 'summary', who, requested })
      const user = requireRead(who, requested, T)
      return { ...tenderOf(user), slots: [{ ...slotOf(), ...state.slotExtra, links: [state.link] }] }
    },
    async readLink(who, requested, { baseline, signal, canRecover }) {
      state.storeCalls.push({ kind: 'detail', who, requested, baseline })
      assert.ok(signal instanceof AbortSignal)
      assert.equal(canRecover(), !state.readOnly && runtime.capability.active())
      const user = requireRead(who, requested, L)
      if (state.linkError) throw fault(state.linkError)
      await state.beforeLink?.()
      return { tender: tenderOf(user), slot: {...slotOf(),...state.slotExtra}, link: state.link, baseline, basis: state.basis, data: state.data,
        canViewPrices: state.canViewPrices }
    },
    async refreshTender(who, requested, opts) {
      state.storeCalls.push({ kind: 'refresh', who, requested })
      requireRead(who, requested, T)
      await state.beforeRefresh?.()
      if (!opts.canStart() || opts.signal.aborted) throw fault('blocked')
      return state.refreshedCount
    },
  }
  runtime.publicationStorageReady = () => state.publicationStorage === true
  runtime.jobs = { wake: () => { state.wake++ } }
  const app = Fastify({ logger: false })
  installAccess(app, { authenticate: async (request, reply) => {
    const userId = request.headers.authorization?.replace(/^Bearer /, '')
    if (!roles.has(userId)) { reply.code(401).send({ error: 'Войдите' }); return null }
    return { user: { id: userId }, who: { userId, email: 'employee@example.invalid' } }
  }, limiters: { estimatRefresh: createRateLimit({ max: refreshLimit, windowMs: 60_000 }) }, openRoutes: [],
  userStatus: { get: async user => roles.get(user) } })
  registerEstimatLive(app, { estimat: runtime, isReadOnly: () => state.readOnly, now: () => currentTime, detailDeadlineMs })
  await app.ready()
  if (activate) await runtime.capability.refresh()
  t.after(async () => { await runtime.stop(); await app.close() })
  const request = (method, url, { user = U.viewer, payload } = {}) => app.inject({ method, url,
    ...(user ? { headers: { authorization: 'Bearer ' + user } } : {}), ...(payload !== undefined ? { payload } : {}) })
  return { app, runtime, state, request, advance: ms => { currentTime += ms } }
}

describe('Э5: просмотр и refresh под реальным who', () => {
  it('без входа, подрядчик, не одобренный, блокировка — до store; чужой объект и отсутствие view — через SQL', async t => {
    const f = await harness(t)
    for (const [method, url, payload] of [['GET',summaryUrl],['GET',detailUrl],['POST',refreshUrl,{}]]) {
      for (const [user, status] of [[null,401],[U.contractor,403],[U.blocked,403],[U.unapproved,403]]) {
        assert.equal((await f.request(method,url,{user,payload})).statusCode,status)
      }
      for (const [user, status, code] of [[U.other,404,'not_found'],[U.denied,403,'forbidden']]) {
        const r = await f.request(method,url,{user,payload})
        assert.equal(r.statusCode,status,r.body)
        assert.equal(r.json().code,code)
        assert.doesNotMatch(r.body,/synthetic-live-route|Внутренние данные/)
      }
    }
    assert.equal(f.state.storeCalls.length,6)
    assert.equal(f.state.requests.length,2,'только исходное обнаружение')
  })
  it('UUID/query/body строгие, без SQL до них; POST принимает только {}', async t => {
    const f = await harness(t)
    for (const [method,url,payload] of [
      ['GET','/api/estimat/tenders/not-id/live'], ['GET',summaryUrl+'?extra=1'], ['GET',detailUrl+'?baseline=other'],
      ['GET',detailUrl+'?baseline=ack&baseline=release'], ['GET',detailUrl+'?baseline=ack&price=1'],
      ['POST',refreshUrl,{tenderId:T}], ['POST',refreshUrl,[]], ['POST',refreshUrl+'?x=1',{}], ['POST',refreshUrl],
    ]) {
      const r=await f.request(method,url,{payload})
      assert.equal(r.statusCode,400,r.body)
    }
    assert.equal(f.state.storeCalls.length,0)
    assert.equal(f.state.requests.length,2)
  })
  it('summary: только метаданные, scoped canEdit, актуальность по выпуску, без цен и приватного S3', async t => {
    const f = await harness(t)
    const res=await f.request('GET',summaryUrl)
    assert.equal(res.statusCode,200,res.body)
    assert.equal(res.headers['cache-control'],'private, no-store')
    const body=res.json(),link=body.slots[0].links[0]
    assert.equal(body.enabled,true);assert.equal(body.canEdit,false)
    assert.equal(link.actuality,'actual');assert.equal(link.fresh,true);assert.equal(link.priceChanged,true)
    assert.equal(link.source.contentToken,dto.contentToken)
    assert.equal(link.releases[0].releaseId,R)
    noPrices(body)
    assert.equal((await f.request('GET',summaryUrl,{user:U.editor})).json().canEdit,true)
    assert.equal(f.state.requests.length,2)
  })
  it('releaseBook: книга ВОР в спецификации EstiMat — отдельно от готовности живых ВОР, без новых HTTP', async t => {
    const f = await harness(t)
    const s = (await f.request('GET', summaryUrl)).json(), d = (await f.request('GET', detailUrl)).json()
    assert.equal(s.enabled, true, 'живые ВОР работают и без книги')
    assert.equal(s.releaseBook, 'not_in_api')
    assert.equal(d.releaseBook, 'not_in_api')
    const g = await harness(t, { book: true })
    assert.equal((await g.request('GET', summaryUrl)).json().releaseBook, 'available')
    assert.equal((await g.request('GET', detailUrl)).json().releaseBook, 'available')
    g.runtime.capability.keyFailed()
    const failed = (await g.request('GET', summaryUrl)).json()
    assert.equal(failed.enabled, false)
    assert.equal(failed.releaseBook, 'unknown')
    const fresh = await harness(t, { book: true, activate: false })
    assert.equal((await fresh.request('GET', summaryUrl)).json().releaseBook, 'unknown')
    assert.equal(f.state.requests.length, 2)
    assert.equal(g.state.requests.length, 2)
    assert.deepEqual(fresh.state.requests, [])
  })
  it('Э8: публикации проецируются только при готовой SQL25; прежний факт и scoped currentPublication не смешиваются',async t=>{
    const f=await harness(t),event={publicationId:id(71),releaseId:R,s3DocumentId:id(72),publishedAt:iso,publishedBy:U.editor,priceToken:dto.priceToken,s3Key:'private'}
    const first={...f.state.link.releases[0],publishedAt:iso,publishedBy:U.editor,s3DocumentId:id(73),publications:[event]}
    f.state.link=linkOf({releases:[first]});f.state.slotExtra={currentPublication:{...event,unitPrice:42}}
    let s=(await f.request('GET',summaryUrl)).json();assert.equal(s.publicationReady,false)
    assert.equal(Object.hasOwn(s.slots[0],'currentPublication'),false);assert.equal(Object.hasOwn(s.slots[0].links[0].releases[0],'publications'),false)
    f.state.releaseReady=true;f.state.publicationReady=true
    s=(await f.request('GET',summaryUrl)).json();assert.equal(s.publicationReady,true)
    const {publicationId,releaseId,s3DocumentId,publishedAt,publishedBy}=event
    assert.deepEqual(s.slots[0].currentPublication,{publicationId,releaseId,s3DocumentId,publishedAt})
    assert.deepEqual(s.slots[0].links[0].releases[0].publications,[{publicationId,releaseId,s3DocumentId,publishedAt,publishedBy}])
    assert.equal(s.slots[0].links[0].releases[0].s3DocumentId,id(73),'первый прежний факт неизменяем')
    const d=(await f.request('GET',detailUrl)).json();assert.deepEqual(d.slot.currentPublication,s.slots[0].currentPublication);noPrices(d);noPrices(s)
    f.state.slotExtra={currentPublication:null};assert.equal((await f.request('GET',summaryUrl)).json().slots[0].currentPublication,null)
  })
  it('Э8: готовый локальный выпуск не зависит от внешнего ключа или свежести; права W и S3 раздельны',async t=>{
    const f=await harness(t);f.state.releaseReady=true;f.state.publicationReady=true;f.state.publicationStorage=true
    f.runtime.capability.keyFailed();f.advance(600_001)
    const a=(await f.request('GET',summaryUrl,{user:U.editor})).json()
    assert.equal(a.enabled,false);assert.equal(a.canEdit,false);assert.equal(a.publicationReady,true);assert.equal(a.publicationEnabled,true)
    assert.equal(a.canPublish,true);assert.equal(a.canLoad,false);assert.equal(a.slots[0].links[0].fresh,false)
    const b=(await f.request('GET',summaryUrl,{user:U.admin})).json();assert.equal(b.canPublish,true);assert.equal(b.canLoad,true)
    const view=(await f.request('GET',summaryUrl,{user:U.viewer})).json();assert.equal(view.canPublish,false);assert.equal(view.canLoad,false)
    const detail=(await f.request('GET',detailUrl,{user:U.admin})).json();assert.equal(detail.publicationEnabled,true);assert.equal(detail.tender.canPublish,true);assert.equal(detail.tender.canLoad,true)
    f.state.publicationStorage=false;const noS3=(await f.request('GET',summaryUrl,{user:U.admin})).json()
    assert.equal(noS3.publicationStorageReady,false);assert.equal(noS3.canPublish,false);assert.equal(noS3.canLoad,true)
    f.state.readOnly=true;const ro=(await f.request('GET',summaryUrl,{user:U.admin})).json()
    assert.equal(ro.publicationReady,true);assert.equal(ro.publicationEnabled,false);assert.equal(ro.canLoad,false)
    f.state.readOnly=false;f.runtime.config.live=false
    const off=(await f.request('GET',summaryUrl,{user:U.admin})).json();assert.equal(off.publicationEnabled,false);assert.equal(off.canLoad,false)
    f.runtime.config.live=true;f.state.publicationReady=false
    const old=(await f.request('GET',summaryUrl,{user:U.admin})).json();assert.equal(old.publicationReady,false);assert.equal(old.canLoad,false)
  })
  it('detail: текущий безопасный состав, разреженный diff, безопасный basis; выбор ack/release', async t => {
    const f=await harness(t)
    f.state.data.rows[0].quantity += 1
    f.state.basis.rows[0].unitPrice=999999
    f.state.basis.rows[0].materials[0].total=999999
    for (const [suffix, baseline] of [['','ack'],['?baseline=release','release']]) {
      const r=await f.request('GET',detailUrl+suffix)
      assert.equal(r.statusCode,200,r.body)
      const d=r.json()
      assert.equal(d.baseline,baseline);assert.equal(f.state.storeCalls.at(-1).baseline,baseline)
      assert.equal(d.content.vorId,dto.vorId);assert.equal(d.basis.contentToken,dto.contentToken)
      assert.equal(d.diff.counts.changed,1)
      assert.equal(d.link.fresh,true)
      noPrices(d)
      assert.doesNotMatch(r.body,/999999/)
    }
  })
  it('только текущий detail с точным scoped canViewPrices=true содержит отдельную проекцию цен', async t => {
    const f=await harness(t)
    for (const allowed of [false, undefined, 'true']) {
      f.state.canViewPrices=allowed
      const r=await f.request('GET',detailUrl,{user:U.admin})
      assert.equal(r.statusCode,200,r.body)
      noPrices(r.json())
    }
    f.state.canViewPrices=true
    const r=await f.request('GET',detailUrl)
    assert.equal(r.statusCode,200,r.body)
    const {prices,...safe}=r.json()
    assert.deepEqual(prices,{
      works:dto.rows.map(row=>({itemId:row.id,unitPrice:row.unitPrice,total:row.total})),
      materials:dto.rows.flatMap(row=>row.materials.map(m=>({itemId:row.id,materialId:m.id,unitPrice:m.unitPrice,total:m.total}))),
    })
    noPrices(safe)
    assert.doesNotMatch(r.body,/priceToken/)
    noPrices((await f.request('GET',summaryUrl,{user:U.admin})).json())
    // Даже ошибочный true в store не открывает замороженный снимок или базис.
    f.state.link=linkOf({state:'frozen',current:false})
    noPrices((await f.request('GET',detailUrl,{user:U.admin})).json())
    f.state.link=linkOf();f.state.data=null
    noPrices((await f.request('GET',detailUrl,{user:U.admin})).json())
  })
  it('даже с правом цен нет на устаревшем/ошибочном/архивном/отключённом снимке или чужом токене',async t=>{
    const f=await harness(t);f.state.canViewPrices=true
    for(const source of [sourceOf({status:'not_found',errorCode:'source_not_found'}),sourceOf({status:'error',errorCode:'timeout'}),
      sourceOf({archived:true}),sourceOf({deletionMarked:true}),sourceOf({forceFull:true}),sourceOf({errorCode:'timeout'}),sourceOf({contentToken:'sha256:'+'0'.repeat(64)})]){
      f.state.link=linkOf({source})
      const d=await f.request('GET',detailUrl);assert.equal(d.statusCode,200,d.body);assert.ok(d.json().content);noPrices(d.json())
    }
    f.state.link=linkOf();f.advance(600_001)
    const stale=await f.request('GET',detailUrl);assert.equal(stale.json().link.fresh,false);noPrices(stale.json())
    const off=await harness(t,{live:false});off.state.canViewPrices=true
    const last=await off.request('GET',detailUrl);assert.ok(last.json().content);noPrices(last.json())
  })
  it('off/недоступный ключ/устаревший кэш: история видна, но нет свежести и действий; без новых HTTP', async t => {
    const f=await harness(t)
    f.runtime.capability.keyFailed()
    const r=await f.request('GET',detailUrl,{user:U.editor})
    assert.equal(r.statusCode,200,r.body)
    assert.equal(r.json().enabled,false)
    assert.equal(r.json().tender.canEdit,false)
    assert.equal(r.json().link.actuality,'unknown');assert.equal(r.json().link.fresh,false)
    assert.ok(r.json().content)
    assert.equal((await f.request('POST',refreshUrl,{payload:{}})).statusCode,503)
    assert.equal(f.state.requests.length,2)
    const off=await harness(t,{live:false})
    const old=(await off.request('GET',summaryUrl)).json()
    assert.equal(old.enabled,false);assert.equal(old.disabledReason,'off');assert.equal(old.slots[0].links[0].fresh,false)
    assert.deepEqual(off.state.requests,[])
  })
  it('устаревшая проверка и недоступный источник сохраняют снимок без признака свежести', async t => {
    const f=await harness(t)
    f.advance(600_001)
    assert.equal((await f.request('GET',summaryUrl)).json().slots[0].links[0].fresh,false)
    f.state.link=linkOf({source:sourceOf({status:'selection_unknown',errorCode:'vor_selection_unknown'})})
    const r=await f.request('GET',detailUrl)
    assert.equal(r.json().link.actuality,'source_unavailable')
    assert.equal(r.json().link.fresh,false)
    assert.ok(r.json().content)
  })
  it('замороженная и завершённая связь не показывают общий текущий кэш; только безопасный basis/выпуски', async t => {
    const f=await harness(t)
    for(const state of ['frozen','ended']) {
      f.state.link=linkOf({state,current:false,source:sourceOf(),endedAt:state==='ended'?iso:null,endReason:state==='ended'?'unlinked':null})
      const r=await f.request('GET',detailUrl)
      assert.equal(r.statusCode,200,r.body)
      const d=r.json()
      assert.equal(d.link.source,null);assert.equal(d.link.actuality,'unknown');assert.equal(d.link.fresh,false)
      assert.equal(d.content,null);assert.equal(d.diff,null);assert.ok(d.basis)
      assert.equal(d.link.priceChanged,false)
      noPrices(d)
    }
  })
  it('первый отказ без payload, архив/пометка удаления, повреждённый кэш и отсутствие схемы', async t => {
    const f=await harness(t)
    f.state.data=null
    f.state.link=linkOf({source:sourceOf({status:'not_found',errorCode:'not_found',hasPayload:false,
      contentToken:null,hashSchemaVersion:null,currentRevisionId:null,name:null,archived:null,deletionMarked:null,okAt:null})})
    const d=(await f.request('GET',detailUrl)).json()
    assert.equal(d.link.actuality,'source_unavailable');assert.equal(d.content,null);assert.ok(d.basis)
    f.state.data={...dto,archived:true,deletionMarked:true}
    f.state.link=linkOf({source:sourceOf({archived:true,deletionMarked:true})})
    const archived=(await f.request('GET',detailUrl)).json()
    assert.equal(archived.content.archived,true);assert.equal(archived.content.deletionMarked,true)
    f.state.linkError='cache_corrupt'
    const bad=await f.request('GET',detailUrl)
    assert.equal(bad.statusCode,503);assert.equal(bad.json().code,'cache_corrupt')
    assert.doesNotMatch(bad.body,/synthetic-live-route/)
    f.state.schema=false
    const before=f.state.storeCalls.length
    for(const [method,url,payload] of [['GET',summaryUrl],['GET',detailUrl],['POST',refreshUrl,{}]]) {
      const r=await f.request(method,url,{payload})
      assert.equal(r.statusCode,503);assert.equal(r.json().code,'no_schema')
    }
    assert.equal(f.state.storeCalls.length,before)
    assert.equal(f.state.requests.length,2)
  })
  it('refresh доступен view без edit, имеет отдельный per-user limit, не вызывает внешнее чтение', async t => {
    const f=await harness(t,{refreshLimit:2})
    for(let i=0;i<2;i++) {
      const r=await f.request('POST',refreshUrl,{payload:{}})
      assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.json(),{refreshedCount:1})
    }
    assert.equal((await f.request('POST',refreshUrl,{payload:{}})).statusCode,429)
    f.state.refreshedCount=0
    assert.equal((await f.request('POST',refreshUrl,{user:U.editor,payload:{}})).json().refreshedCount,0)
    assert.equal(f.state.wake,2);assert.equal(f.state.requests.length,2)
  })
  it('read-only запрещает refresh, позволяет stale чтение; барьер при ожидании SQL не даёт записи', async t => {
    const f=await harness(t)
    f.state.readOnly=true
    const denied=await f.request('POST',refreshUrl,{payload:{}})
    assert.equal(denied.statusCode,503);assert.equal(denied.json().code,'OSP_READONLY')
    assert.equal(f.state.storeCalls.length,0)
    const r=await f.request('GET',detailUrl,{user:U.editor})
    assert.equal(r.statusCode,200);assert.equal(r.json().readOnly,true);assert.equal(r.json().tender.canEdit,false)
    assert.equal(r.json().link.fresh,false)
    f.state.readOnly=false
    f.state.beforeRefresh=()=>{f.state.readOnly=true}
    assert.equal((await f.request('POST',refreshUrl,{payload:{}})).json().code,'OSP_READONLY')
    assert.equal(f.state.wake,0)
  })
  it('деталь ждёт общий семафор до decode, shutdown отменяет ожидающего без обращения к store', async t => {
    const f=await harness(t)
    const entered=deferred(),hold=deferred()
    const owner=f.runtime.withContent(async()=>{entered.resolve();await hold.promise})
    await entered.promise
    const pending=f.request('GET',detailUrl)
    for(let i=0;i<1000 && f.state.dbCalls.length<2;i++) await new Promise(resolve=>setImmediate(resolve))
    assert.equal(f.state.dbCalls.length,2)
    assert.equal(f.state.storeCalls.length,0)
    const stopping=f.runtime.stop()
    hold.resolve()
    await owner
    const r=await pending
    await stopping
    assert.equal(r.statusCode,503,r.body);assert.equal(r.json().code,'estimat_stopping')
    assert.equal(f.state.storeCalls.length,0)
  })
  it('занятый семафор: даже не отключившийся клиент получает 503 busy, просроченный waiter не читает store', async t => {
    const f=await harness(t,{detailDeadlineMs:25})
    const entered=deferred(),hold=deferred()
    const owner=f.runtime.withContent(async()=>{entered.resolve();await hold.promise})
    await entered.promise
    try {
      const r=await f.request('GET',detailUrl)
      assert.equal(r.statusCode,503,r.body);assert.equal(r.json().code,'busy')
      assert.equal(r.headers['retry-after'],'2')
      assert.equal(f.state.storeCalls.length,0)
    } finally { hold.resolve();await owner }
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(f.state.storeCalls.length,0)
  })
  it('запоздавший decode не возвращает снимок/цены и не объявляет успех', async t => {
    const f=await harness(t,{detailDeadlineMs:20})
    f.state.canViewPrices=true
    f.state.beforeLink=()=>wait(50)
    const r=await f.request('GET',detailUrl,{user:U.admin})
    assert.equal(r.statusCode,503,r.body);assert.equal(r.json().code,'busy')
    noPrices(r.json())
    assert.equal(f.state.storeCalls.length,1)
  })
})

describe('Э5: барьер и жизненный цикл', () => {
  it('refresh store повторяет барьер и отмену после получения соединения', async () => {
    for (const stop of ['barrier','lifecycle','capability']) {
      let readonly=false,canStart=true,queries=0
      const ctl=new AbortController(),entered=deferred(),release=deferred()
      const store=createEstimatLiveStore({isReadOnly:()=>readonly,db:{write:async(who,run)=>{
        assert.equal(who.userId,U.viewer);entered.resolve();await release.promise
        return run({query:async()=>{queries++;return{rows:[{count:1}]}}})
      }}})
      const call=assert.rejects(store.refreshTender({userId:U.viewer},T,{signal:ctl.signal,canStart:()=>canStart}),{code:'blocked'})
      await entered.promise
      if(stop==='barrier')readonly=true
      if(stop==='lifecycle')ctl.abort()
      if(stop==='capability')canStart=false
      release.resolve();await call
      assert.equal(queries,0)
    }
  })
  it('чтение при недоступном ключе не запускает repair повреждённого кэша; отмена до SQL тоже закрыта', async () => {
    let writes=0,queries=0
    const store=createEstimatLiveStore({isReadOnly:()=>false,db:{read:async(_who,run)=>run({query:async()=>{
      queries++
      return {rows:[{meta:{link:linkOf()},payload_length:3,payload:Buffer.from('bad'),payload_sha256:'a'.repeat(64)}]}
    }}),write:async()=>{writes++}}})
    await assert.rejects(store.readLink({userId:U.viewer},L,{canRecover:()=>false}),{code:'cache_corrupt'})
    assert.equal(writes,0)
    const controller=new AbortController();controller.abort()
    await assert.rejects(store.readLink({userId:U.viewer},L,{signal:controller.signal}),{code:'aborted'})
    assert.equal(queries,1)
  })
  it('automatic discovery под барьером не читает сеть; явная админ-команда разрешена, затем фон возобновляется',async t=>{
    const f=await harness(t,{activate:false})
    f.state.readOnly=true
    await f.runtime.capability.refresh()
    assert.equal(f.state.requests.length,0)
    await f.runtime.capability.refresh({external:true,admin:true})
    assert.equal(f.state.requests.length,2)
    assert.equal((await f.request('GET',summaryUrl)).json().enabled,false)
    await f.runtime.capability.refresh()
    assert.equal(f.state.requests.length,2)
    assert.equal(f.runtime.capability.active(),false)
    f.state.readOnly=false
    await f.runtime.capability.refresh()
    assert.equal(f.state.requests.length,4)
    assert.equal(f.runtime.capability.active(),true)
    f.state.beforeSleep=()=>{f.state.readOnly=true}
    await f.runtime.capability.refresh()
    assert.equal(f.state.requests.length,4,'барьер возник после очереди ограничения частоты')
    assert.equal(f.runtime.capability.active(),false)
  })
  it('откат схемы в ожидании limiter отменяет и capabilities, и openapi до реального HTTP',async t=>{
    for(const endpoint of ['capabilities','openapi']){
      const f=await harness(t,{activate:endpoint==='capabilities'})
      f.state.beforeSleep=()=>{
        f.state.liveSchema=false
        f.runtime.capability.liveSchemaFailed()
      }
      const before=f.state.requests.length
      await f.runtime.capability.refresh()
      assert.equal(f.state.requests.length,before+(endpoint==='openapi'?1:0))
      if(endpoint==='openapi')assert.ok(f.state.requests.at(-1).endsWith('/capabilities'))
      assert.equal(f.runtime.capability.active(),false)
      assert.equal(f.runtime.capability.liveSchemaReady(),false)
      // Новый явный admin-запрос допустим при базовой схеме Э4а, live нет.
      f.state.beforeSleep=null
      await f.runtime.capability.refresh({external:true,admin:true})
      assert.equal(f.runtime.capability.keyReady(),true)
      assert.equal(f.runtime.capability.active(),false)
    }
  })
  it('buildApp запускает реальный опрос только после обнаружения и закрывает начатый HTTP до БД',async()=>{
    let now=time,dueCalls=0,closed=false,aborted=false
    const enter=deferred(),out=[]
    const target={sourceVorId:dto.vorId,projectId:dto.projectId,estimateId:dto.estimateId,etag:null,hasPayload:false,intervalMultiplier:1}
    const db={
      read:async(_who,run)=>run({query:async sql=>{
        if(sql===ESTIMAT_SCHEMA_QUERY)return{rows:[{ready:true,liveReady:true}]}
        if(sql.includes('estimat_live_current_links')&&sql.includes('next_due_at')){dueCalls++;return{rows:[target]}}
        throw fault('42P01')
      }}),
      write:async()=>{throw fault('42P01')},
      close:async()=>{assert.equal(aborted,true);closed=true},recovery:()=>null,stats:()=>({}),
    }
    const config=loadConfig({ESTIMAT_LIVE:'1',ESTIMAT_TOKEN:key,ESTIMAT_BASE_URL:'https://estimat.example.invalid',
      OSP_DB_URL:'postgres://fake:fake@localhost/fake',OSP_PGRST_URL:'http://127.0.0.1:9',
      OSP_PGRST_JWT_SECRET:'gateway-secret-0123456789-abcdefghij',OSP_PGRST_DB_ROLE:'api_login'})
    const app=buildApp({config,logger:false,deps:{...defaultDeps,createDb:()=>db,now:()=>now,
      estimatLiveJobs:{tickMs:5},estimatCapability:{options:{intervalMs:300000,retryMs:5}},
      estimatClient:{sleep:async ms=>{now+=ms},fetch:async(url,{signal})=>{
        const path=new URL(url).pathname;out.push(path)
        if(path.endsWith('/capabilities'))return response({data:{role:'engineer',scopes:ESTIMAT_LIVE_SCOPES,
          projectId:null,expiresAt:null,apiVersion:'1.32.0',contractSha256:sha}})
        if(path.endsWith('/openapi.json'))return response({info:{version:'1.32.0'},paths:{'/vors/{id}/content':{get:{}}}},{'x-contract-sha256':sha})
        assert.ok(path.endsWith('/content'));enter.resolve()
        return new Promise((_,reject)=>signal.addEventListener('abort',()=>{aborted=true;reject(new Error('Отменён'))},{once:true}))
      }},
    }})
    try{
      await app.ready()
      await Promise.race([enter.promise,wait(500).then(()=>{assert.ok(out.some(p=>p.endsWith('/content')),'опрос не стартовал')})])
      assert.equal(dueCalls,1)
      assert.ok(app.estimat.store);assert.ok(app.estimat.jobs)
    }finally{await app.close()}
    await wait(12)
    assert.equal(closed,true);assert.equal(out.filter(p=>p.endsWith('/content')).length,1)
  })
  it('buildApp/runtime/jobs/store: реальный отказ 403 записан после снятия capability, rediscovery не делает старый кэш свежим',async()=>{
    const refusal=JSON.parse(readFileSync(new URL('../../integration/osp-tender/samples/content-403-insufficient-scope.json',import.meta.url))).response
    let now=time,source=sourceOf(),dueCalls=0,failures=0
    const requests=[],target={sourceVorId:dto.vorId,projectId:dto.projectId,estimateId:dto.estimateId,etag:'"old"',hasPayload:true,intervalMultiplier:1}
    const db={
      read:async(who,run)=>run({query:async sql=>{
        if(sql===ESTIMAT_SCHEMA_QUERY)return{rows:[{ready:true,liveReady:true}]}
        if(sql.includes('public.user_roles'))return{rows:[employee]}
        if(sql.includes('estimat_live_current_links')&&sql.includes('next_due_at')){dueCalls++;return{rows:[target]}}
        if(sql.includes('estimat_live_read_tender')){
          assert.equal(who.userId,U.viewer)
          return {rows:[{meta:{...tenderOf(U.viewer),slots:[{...slotOf(),links:[linkOf({source})]}]}}]}
        }
        throw fault('42P01')
      }}),
      write:async(_who,run)=>run({query:async(sql,params)=>{
        if(sql.includes('estimat_live_sources')&&sql.includes('for update'))return{rows:[{etag:'"old"',hasPayload:true,failCount:0,retryAfterUntil:null}]}
        if(sql.includes('estimat_live_current_links')&&sql.includes('having count(*)>0'))return{rows:[{multiplier:1}]}
        if(sql.includes('update osp_private.estimat_live_sources set checked_at=$4,status=$5')){
          failures++
          assert.equal(params[4],'forbidden');assert.equal(params[5],'insufficient_scope')
          source={...source,status:params[4],errorCode:params[5],checkedAt:params[3].toISOString(),nextDueAt:params[7].toISOString()}
          return{rowCount:1}
        }
        throw fault('42P01')
      }}),close:async()=>{},recovery:()=>null,stats:()=>({}),
    }
    const config=loadConfig({ESTIMAT_LIVE:'1',ESTIMAT_TOKEN:key,ESTIMAT_BASE_URL:'https://estimat.example.invalid',
      OSP_DB_URL:'postgres://fake:fake@localhost/fake',OSP_PGRST_URL:'http://127.0.0.1:9',OSP_PGRST_JWT_SECRET:'gateway-secret-0123456789-abcdefghij',
      OSP_PGRST_DB_ROLE:'api_login',SUPABASE_URL:'https://supabase.example.invalid',SUPABASE_ANON_KEY:'fake-anon'})
    config.estimat.timers=false
    const app=buildApp({config,logger:false,deps:{...defaultDeps,createDb:()=>db,now:()=>now,
      createSupabase:()=>({auth:{getUser:async()=>({data:{user:{id:U.viewer,email:'employee@example.invalid'}}})}}),
      estimatClient:{sleep:async ms=>{now+=ms},fetch:async url=>{
        const path=new URL(url).pathname;requests.push(path)
        if(path.endsWith('/capabilities'))return response({data:{role:'engineer',scopes:ESTIMAT_LIVE_SCOPES,projectId:null,expiresAt:null,apiVersion:'1.32.0',contractSha256:sha}})
        if(path.endsWith('/openapi.json'))return response({info:{version:'1.32.0'},paths:{'/vors/{id}/content':{get:{}}}},{'x-contract-sha256':sha})
        assert.ok(path.endsWith('/content'))
        return new Response(JSON.stringify(refusal.body),{status:403,headers:refusal.headers})
      }},
    }})
    try{
      await app.ready();await app.estimat.capability.refresh()
      assert.equal(app.estimat.capability.active(),true)
      assert.deepEqual(await app.estimat.jobs.tick(),{attempted:1,applied:0,failed:1})
      assert.equal(app.estimat.capability.active(),false);assert.equal(failures,1)
      await app.estimat.jobs.tick()
      assert.equal(dueCalls,1,'при недоступном ключе новый опрос не стартует')
      assert.equal(source.contentToken,dto.contentToken,'предыдущий payload не стирается')
      await app.estimat.capability.refresh()
      assert.equal(app.estimat.capability.active(),true)
      const r=await app.inject({method:'GET',url:summaryUrl,headers:{authorization:'Bearer fake'}})
      assert.equal(r.statusCode,200,r.body)
      const link=r.json().slots[0].links[0]
      assert.equal(link.source.status,'forbidden');assert.equal(link.source.errorCode,'insufficient_scope')
      assert.equal(link.fresh,false);assert.equal(link.actuality,'unknown')
      assert.equal(requests.filter(p=>p.endsWith('/content')).length,1)
    }finally{await app.close()}
  })
})
