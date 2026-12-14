// Цикл опроса (cycle.js, ТЗ п. 5.3, шаги 0–9) против фальшивого API с эталонными хешами сервера.
// Сценарии этапа: первая выгрузка; повтор без изменений (304 и ни одного запроса пакетов); изменение заявки;
// повреждённый пакет (три попытки, ETag не сохранён, следующий цикл доводит); отставание индекса; 401, 429, 503;
// обрыв посреди цикла и повтор без дублей и потерь; исчезновение ID из индекса (отметка, ничего не удалено); 404 на пакет.
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ApiAuthError } from '../../clients/doc-sync/lib/api.js'
import { createBuffer } from '../../clients/doc-sync/lib/buffer.js'
import { runCycle, validateIndex, verifyPackage } from '../../clients/doc-sync/lib/cycle.js'
import { AbortedError } from '../../clients/doc-sync/lib/util.js'
import { stateHash as clientHash } from '../../clients/doc-sync/lib/hash.js'
import { stateHash as serverHash } from '../../server/osp-api/src/lib/docReviewHash.js'
import { makeCycleEnv } from './lib/helpers.mjs'
import { startFakeApi, uuid } from './lib/fake-api.mjs'

describe('Цикл опроса', () => {
  let api
  let env
  let applied

  beforeEach(async () => {
    api = await startFakeApi()
    env = await makeCycleEnv(api)
    applied = []
  })
  afterEach(async () => {
    await api.close()
    env.cleanup()
  })

  const spyApply = (extra = async () => undefined) => async (args) => {
    applied.push({ kind: args.kind, id: args.id, reason: args.ctx.reason, prevHash: args.prev?.hash ?? null, nextHash: args.next.hash, firstSync: args.ctx.firstSync, newerThanIndex: args.ctx.newerThanIndex, missingSince: args.ctx.missingSince })
    return extra(args)
  }
  const cycle = (extra = {}) => runCycle({ api: env.api, buffer: env.buffer, log: env.log, apply: spyApply(), now: () => new Date('2026-12-14T10:00:00.000Z'), ...extra })
  const seed = () => {
    const c1 = api.addContract({ n: 134, type: 'dp' })
    const c2 = api.addContract({ n: 2168, requestId: uuid(0x1000 + 1051), parentId: c1, rootId: c1 })
    const r1 = api.addRequest({ n: 1051, contractId: c2 })
    const r2 = api.addRequest({ n: 1052, status: 'done' })
    const r3 = api.addRequest({ n: 1053, type: 'dp_conclusion', deletedAt: '2026-12-12T08:00:00.000Z' })
    return { c1, c2, r1, r2, r3 }
  }
  const storedEtag = async () => (await env.buffer.loadIndex())?.etag ?? null
  const packageCalls = () => api.calls.filter((c) => /\/(requests|contracts)\//.test(c.path))

  it('первая выгрузка: записи реестра раньше заявок, пакеты как получены, хеш совпадает с эталоном сервера, индекс и ETag сохранены последними', async () => {
    const ids = seed()
    const result = await cycle()
    assert.equal(result.outcome, 'complete')
    assert.equal(result.firstSync, true)
    assert.equal(result.indexSaved, true)
    assert.deepEqual(result.errors, [])
    assert.deepEqual(applied.map((a) => a.kind), ['contract', 'contract', 'request', 'request', 'request'], 'записи реестра обрабатываются раньше заявок')
    assert.ok(applied.every((a) => a.reason === 'new' && a.prevHash === null && a.firstSync === true))
    assert.equal(result.counts.new, 5)
    assert.equal(result.counts.accepted, 5)
    for (const [kind, id] of [['contract', ids.c1], ['contract', ids.c2], ['request', ids.r1], ['request', ids.r2], ['request', ids.r3]]) {
      const record = await env.buffer.readEntity(kind, id)
      const served = api.packageOf(kind, id)
      assert.deepEqual(record.package, served, 'пакет сохранён как получен')
      assert.equal(record.hash, served.hash)
      assert.equal(clientHash(record.package), serverHash(record.package), 'клиент и эталон считают одинаково')
      assert.equal(record.hash, serverHash(record.package))
    }
    const stored = await env.buffer.loadIndex()
    assert.deepEqual(stored.index, api.index())
    assert.match(stored.etag, /^"[0-9a-f]{64}"$/)
    assert.deepEqual(api.calls.map((c) => c.path.split('/')[4]), ['index', 'contracts', 'contracts', 'requests', 'requests', 'requests'], 'индекс, затем записи реестра, затем заявки')
    assert.equal(api.calls.find((c) => c.path.endsWith('/index')).ifNoneMatch, null, 'первый запрос индекса без If-None-Match')
  })

  it('запись реестра принята до apply заявки: apply заявки видит пакет её записи через ctx.getPackage', async () => {
    const ids = seed()
    let seen = null
    await cycle({
      apply: spyApply(async ({ kind, id, ctx }) => {
        if (kind === 'request' && id === ids.r1) seen = await ctx.getPackage('contract', ids.c2)
      }),
    })
    assert.equal(seen?.contract.id, ids.c2)
  })

  it('повторный опрос без изменений: 304, ни одного запроса пакетов, apply не вызывается', async () => {
    seed()
    await cycle()
    api.resetCalls()
    applied.length = 0
    const result = await cycle()
    assert.equal(result.outcome, 'not_modified')
    assert.equal(result.firstSync, false)
    assert.equal(api.calls.length, 1)
    assert.equal(api.calls[0].status, 304)
    assert.equal(api.calls[0].ifNoneMatch, await storedEtag())
    assert.equal(packageCalls().length, 0)
    assert.deepEqual(applied, [])
  })

  it('изменение заявки: запрашивается один пакет, apply получает прежнее и новое состояние, остальное не тронуто', async () => {
    const ids = seed()
    await cycle()
    const untouched = await env.buffer.readEntity('request', ids.r2)
    api.resetCalls()
    applied.length = 0
    const newHash = api.patchRequest(ids.r1, (pkg) => { pkg.request.status = 'in_progress'; pkg.request.notes = 'Обновлено' })
    const before = await env.buffer.readEntity('request', ids.r1)
    const result = await cycle()
    assert.equal(result.outcome, 'complete')
    assert.equal(result.counts.changed, 1)
    assert.deepEqual(packageCalls().map((c) => c.path.split('/').slice(-2).join('/')), [`requests/${ids.r1}`])
    assert.equal(applied.length, 1)
    assert.deepEqual({ ...applied[0], missingSince: null }, { kind: 'request', id: ids.r1, reason: 'changed', prevHash: before.hash, nextHash: newHash, firstSync: false, newerThanIndex: false, missingSince: null })
    const after = await env.buffer.readEntity('request', ids.r1)
    assert.equal(after.hash, newHash)
    assert.equal(after.package.request.status, 'in_progress')
    assert.deepEqual(await env.buffer.readEntity('request', ids.r2), untouched)
    assert.equal((await env.buffer.loadIndex()).index.requests.find((r) => r.id === ids.r1).hash, newHash)
  })

  it('новая запись реестра и новая заявка в следующем цикле подхватываются; устойчиво к слабому ETag', async () => {
    seed()
    api.setWeakEtag(true)
    await cycle()
    api.resetCalls()
    const added = api.addRequest({ n: 1060 })
    const result = await cycle()
    assert.equal(result.counts.new, 1)
    assert.equal(api.calls[0].ifNoneMatch.startsWith('W/'), true, 'сохранённый слабый ETag отправляется как есть')
    assert.ok(await env.buffer.readEntity('request', added))
  })

  describe('повреждённый пакет', () => {
    it('три попытки, затем ошибка в журнал; пакет не принят, ETag не сохранён; следующий цикл доводит', async () => {
      const ids = seed()
      api.fault({ match: `/requests/${ids.r2}`, corrupt: true, times: 3 })
      const result = await cycle()
      assert.equal(api.calls.filter((c) => c.path.endsWith(`/requests/${ids.r2}`)).length, 3)
      assert.equal(result.outcome, 'partial')
      assert.equal(result.indexSaved, false)
      assert.equal(await storedEtag(), null, 'ETag не сохраняется: иначе следующий цикл получил бы 304')
      assert.equal(await env.buffer.readEntity('request', ids.r2), null)
      assert.equal(result.counts.rejected, 1)
      assert.ok(await env.buffer.readEntity('request', ids.r1), 'остальные пакеты приняты')
      assert.equal(result.errors.length, 1)
      assert.equal(result.errors[0].event, 'package_rejected')
      assert.equal(result.errors[0].id, ids.r2)
      assert.equal(env.log.records.filter((r) => r.event === 'package_corrupt').length, 3)
      assert.ok(env.log.records.some((r) => r.level === 'error' && r.event === 'package_rejected'))

      applied.length = 0
      api.resetCalls()
      const second = await cycle()
      assert.equal(second.outcome, 'complete')
      assert.equal(second.counts.fetched, 1, 'повторно запрашивается только не принятое')
      assert.equal(second.indexSaved, true)
      assert.deepEqual(applied.map((a) => a.id), [ids.r2])
      assert.ok(await storedEtag())
    })

    it('одна порча из трёх попыток не мешает: пакет принят со второй', async () => {
      const ids = seed()
      api.fault({ match: `/requests/${ids.r1}`, corrupt: true, times: 1 })
      const result = await cycle()
      assert.equal(result.outcome, 'complete')
      assert.equal(api.calls.filter((c) => c.path.endsWith(`/requests/${ids.r1}`)).length, 2)
      assert.equal(result.errors.length, 0)
    })

    it('тело не JSON и пакет с чужим ID тоже считаются повреждением и повторяются', async () => {
      const ids = seed()
      api.fault({ match: `/contracts/${ids.c1}`, invalidJson: true, times: 2 })
      const result = await cycle()
      assert.equal(result.outcome, 'complete')
      assert.equal(api.calls.filter((c) => c.path.endsWith(`/contracts/${ids.c1}`)).length, 3)
    })

    it('пакет с неизвестными дополнительными полями принимается: хеш считается по всему телу (ТЗ, п. 4.9)', async () => {
      const ids = seed()
      api.patchRequest(ids.r1, (pkg) => { pkg.newField = { nested: [1, 2, 3] }; pkg.request.futureField = 'x' })
      const result = await cycle()
      assert.equal(result.outcome, 'complete')
      assert.equal((await env.buffer.readEntity('request', ids.r1)).package.newField.nested.length, 3)
    })
  })

  describe('отставание индекса', () => {
    it('хеш пакета отличается от хеша в индексе (запись изменилась после получения индекса): принять как более новый, не ошибка', async () => {
      const ids = seed()
      await cycle()
      api.freezeIndex()
      applied.length = 0
      // Меняем заявку на сервере уже после снимка индекса; в снимок вручную кладём «изменённый» хеш другого значения,
      // чтобы индекс и пакет разошлись, а буфер увидел изменение.
      const newHash = api.patchRequest(ids.r2, (pkg) => { pkg.request.notes = 'Новее индекса' })
      const lagHash = 'f'.repeat(64)
      api.index().requests.find((r) => r.id === ids.r2).hash = lagHash
      const result = await cycle()
      assert.equal(result.outcome, 'complete')
      assert.equal(result.counts.changed, 1)
      assert.equal(result.counts.newerThanIndex, 1)
      assert.deepEqual(applied.map((a) => [a.id, a.reason, a.nextHash, a.newerThanIndex]), [[ids.r2, 'changed', newHash, true]])
      assert.equal((await env.buffer.readEntity('request', ids.r2)).hash, newHash, 'принят хеш пакета, а не индекса')
      assert.ok(env.log.records.some((r) => r.event === 'package_newer_than_index'))

      // Индекс всё ещё отстаёт: ETag не менялся — 304, лишних запросов нет.
      api.resetCalls()
      assert.equal((await cycle()).outcome, 'not_modified')
      assert.equal(packageCalls().length, 0)

      // Индекс догнал: хеш в индексе равен принятому — менять нечего, apply не вызывается.
      api.thawIndex()
      applied.length = 0
      api.resetCalls()
      const caught = await cycle()
      assert.equal(caught.outcome, 'complete')
      assert.equal(caught.counts.unchanged, 5)
      assert.equal(packageCalls().length, 0)
      assert.deepEqual(applied, [])
    })

    it('индекс по-прежнему называет старый хеш, а в буфере уже новый: пакет перечитывается, но не применяется повторно', async () => {
      const ids = seed()
      await cycle()
      api.freezeIndex()
      const newHash = api.patchRequest(ids.r2, (pkg) => { pkg.request.notes = 'Второе изменение' })
      api.index().requests.find((r) => r.id === ids.r2).hash = 'e'.repeat(64)
      await cycle()
      assert.equal((await env.buffer.readEntity('request', ids.r2)).hash, newHash)
      // Индекс изменился по другой записи, а r2 в нём всё ещё со старым хешем.
      api.index().requests.find((r) => r.id === ids.r1).hash = 'd'.repeat(64)
      api.patchRequest(ids.r1, (pkg) => { pkg.request.notes = 'Меняется r1' })
      applied.length = 0
      const result = await cycle()
      assert.equal(result.outcome, 'complete')
      assert.deepEqual(applied.map((a) => a.id), [ids.r1], 'r2 перечитана, но состояние то же — apply не нужен')
      assert.equal(result.counts.newerThanIndex, 2)
    })
  })

  describe('ошибки доступа и пределы', () => {
    it('401 — цикл завершается ApiAuthError, ничего не принято, ETag не сохранён', async () => {
      seed()
      api.fault({ match: '/index', status: 401, code: 'OSP_API_KEY_REVOKED', error: 'Ключ API отозван', times: 9 })
      await assert.rejects(cycle(), (err) => err instanceof ApiAuthError && err.code === 'OSP_API_KEY_REVOKED' && err.serverMessage === 'Ключ API отозван')
      assert.equal(env.buffer.size, 0)
      assert.equal(await storedEtag(), null)
      assert.equal(api.calls.length, 1)
    })

    it('403 посреди цикла (на пакете) тоже останавливает опрос; принятое остаётся принятым', async () => {
      const ids = seed()
      api.fault({ match: `/requests/${ids.r2}`, status: 403, code: 'OSP_API_KEY_SCOPE', error: 'Раздел doc_review не открыт' })
      await assert.rejects(cycle(), (err) => err instanceof ApiAuthError && err.status === 403)
      assert.ok(await env.buffer.readEntity('contract', ids.c1))
      assert.equal(await storedEtag(), null)
    })

    it('429 с Retry-After и 503 на пакете: цикл ждёт и завершается успешно', async () => {
      const ids = seed()
      api.fault({ match: '/index', status: 429, code: 'OSP_RATE_LIMIT', retryAfter: 3 })
      api.fault({ match: `/requests/${ids.r1}`, status: 503, code: 'OSP_UNAVAILABLE', retryAfter: 5 })
      api.fault({ match: `/requests/${ids.r2}`, status: 429, html: true })
      const result = await cycle()
      assert.equal(result.outcome, 'complete')
      assert.deepEqual(env.sleep.waits, [3000, 5000, 10_000])
    })

    it('портал недоступен на пакете: цикл прерывается, оставшиеся пакеты не запрашиваются, ETag не сохранён; следующий цикл доводит', async () => {
      const ids = seed()
      env.api = (await makeCycleEnv(api, { apiOptions: { maxAttempts: 2 }, root: env.root })).api
      api.fault({ match: `/requests/${ids.r1}`, status: 503, code: 'OSP_UNAVAILABLE', times: 99 })
      const result = await cycle()
      assert.equal(result.outcome, 'partial', 'записи реестра уже приняты')
      assert.equal(result.counts.accepted, 2)
      assert.equal(api.calls.filter((c) => c.path.includes('/requests/')).length, 2, 'после сбоя на r1 к r2 и r3 не обращались')
      assert.equal(result.errors[0].http, 503)
      assert.equal(result.errors[0].code, 'OSP_UNAVAILABLE')
      assert.equal(await storedEtag(), null)
      api.clearFaults()
      const second = await cycle()
      assert.equal(second.outcome, 'complete')
      assert.equal(second.counts.fetched, 3)
    })

    it('индекс недоступен: итог failed с http и code, буфер не тронут', async () => {
      seed()
      env.api = (await makeCycleEnv(api, { apiOptions: { maxAttempts: 2 }, root: env.root })).api
      api.fault({ match: '/index', status: 503, code: 'OSP_UNAVAILABLE', error: 'База недоступна', times: 99 })
      const result = await cycle()
      assert.equal(result.outcome, 'failed')
      assert.equal(result.errors[0].event, 'index_failed')
      assert.equal(result.errors[0].http, 503)
      assert.equal(env.buffer.size, 0)
    })
  })

  describe('обрыв посреди цикла', () => {
    it('повтор после обрыва: ничего не потеряно и не продублировано', async () => {
      const ids = []
      for (let n = 1; n <= 6; n++) ids.push(api.addRequest({ n }))
      env.api = (await makeCycleEnv(api, { apiOptions: { maxAttempts: 2 }, root: env.root })).api
      // Две заявки принимаются, на третьей обрывается связь.
      api.fault({ match: '/requests/', skip: 2, drop: true, times: 99 })
      const first = await cycle()
      assert.equal(first.outcome, 'partial')
      assert.equal(first.counts.accepted, 2)
      assert.equal(await storedEtag(), null)
      assert.equal(env.buffer.size, 2)
      const acceptedFirst = applied.map((a) => a.id)
      assert.deepEqual(acceptedFirst, ids.slice(0, 2))

      api.clearFaults()
      const second = await cycle()
      assert.equal(second.outcome, 'complete')
      assert.equal(env.buffer.size, 6)
      // Каждая заявка применена ровно один раз за оба цикла.
      assert.deepEqual([...applied.map((a) => a.id)].sort(), [...ids].sort())
      assert.equal(new Set(applied.map((a) => a.id)).size, 6)
      for (const id of ids) assert.deepEqual((await env.buffer.readEntity('request', id)).package, api.packageOf('request', id))
      assert.deepEqual(fs.readdirSync(env.buffer.entitiesDir).filter((n) => n.endsWith('.tmp')), [])
    })

    it('перезапуск программы между циклами: новый буфер продолжает с принятого', async () => {
      for (let n = 1; n <= 4; n++) api.addRequest({ n })
      env.api = (await makeCycleEnv(api, { apiOptions: { maxAttempts: 2 }, root: env.root })).api
      api.fault({ match: '/requests/', skip: 1, drop: true, times: 99 })
      await cycle()
      api.clearFaults()
      env.buffer = createBuffer({ root: env.root, log: env.log })
      await env.buffer.init()
      await env.buffer.load()
      applied.length = 0
      const result = await cycle()
      assert.equal(result.outcome, 'complete')
      assert.equal(result.counts.new, 3)
      assert.equal(applied.length, 3)
    })

    it('сбой apply одной сущности: она не принимается, остальные принимаются, ETag не сохраняется; повтор довершает', async () => {
      const ids = seed()
      let failOnce = true
      const result = await cycle({
        apply: spyApply(async ({ id }) => {
          if (id === ids.r2 && failOnce) { failOnce = false; throw new Error('диск занят') }
        }),
      })
      assert.equal(result.outcome, 'partial')
      assert.equal(await env.buffer.readEntity('request', ids.r2), null, 'пакет в буфер не попал: шаг 7 только после успешных 4–6')
      assert.equal(result.errors[0].event, 'apply_failed')
      assert.equal(result.counts.failed, 1)
      assert.equal(await storedEtag(), null)
      const second = await cycle({ apply: spyApply() })
      assert.equal(second.outcome, 'complete')
      assert.ok(await env.buffer.readEntity('request', ids.r2))
    })
  })

  describe('исчезновение ID и 404', () => {
    it('ID исчез из индекса: ничего не удаляется, в сущности отметка «нет на портале с …»; повторно не отмечается', async () => {
      const ids = seed()
      await cycle()
      const before = await env.buffer.readEntity('request', ids.r2)
      api.removeRequest(ids.r2)
      applied.length = 0
      const result = await cycle()
      assert.equal(result.outcome, 'complete')
      assert.equal(result.counts.missing, 1)
      assert.deepEqual(applied.map((a) => [a.id, a.reason, a.missingSince]), [[ids.r2, 'missing', '2026-12-14T10:00:00.000Z']])
      const after = await env.buffer.readEntity('request', ids.r2)
      assert.deepEqual(after.package, before.package, 'пакет и файлы остались')
      assert.equal(after.hash, before.hash)
      assert.equal(after.marks.missingSince, '2026-12-14T10:00:00.000Z')
      assert.ok(fs.existsSync(path.join(env.buffer.entitiesDir, `request-${ids.r2}.json`)))
      assert.equal(env.buffer.size, 5)

      applied.length = 0
      const again = await cycle({ now: () => new Date('2026-12-20T10:00:00.000Z') })
      assert.equal(again.outcome, 'not_modified')
      assert.deepEqual(applied, [])
      assert.equal((await env.buffer.readEntity('request', ids.r2)).marks.missingSince, '2026-12-14T10:00:00.000Z', 'дата отметки не сдвигается')
    })

    it('исчезла запись реестра, потом вернулась с тем же хешем: отметка снимается как «restored»', async () => {
      const ids = seed()
      await cycle()
      const body = structuredClone(api.state.contracts.get(ids.c2))
      api.removeContract(ids.c2)
      await cycle()
      assert.ok((await env.buffer.readEntity('contract', ids.c2)).marks.missingSince)
      api.state.contracts.set(ids.c2, body)
      applied.length = 0
      const result = await cycle()
      assert.equal(result.counts.restored, 1)
      assert.deepEqual(applied.map((a) => [a.kind, a.id, a.reason]), [['contract', ids.c2, 'restored']])
      assert.equal((await env.buffer.readEntity('contract', ids.c2)).marks.missingSince, null)
    })

    it('вернулась с другим хешем: обычное изменение, отметка снята', async () => {
      const ids = seed()
      await cycle()
      const body = structuredClone(api.state.requests.get(ids.r3))
      api.removeRequest(ids.r3)
      await cycle()
      body.request.deletedAt = null
      api.state.requests.set(ids.r3, body)
      applied.length = 0
      await cycle()
      assert.deepEqual(applied.map((a) => a.reason), ['changed'])
      const record = await env.buffer.readEntity('request', ids.r3)
      assert.equal(record.marks.missingSince, null)
      assert.equal(record.package.request.deletedAt, null)
    })

    it('заявка удалена на портале (deletedAt): это обычное изменение пакета, а не исчезновение — запись остаётся в индексе', async () => {
      const ids = seed()
      await cycle()
      api.patchRequest(ids.r2, (pkg) => { pkg.request.deletedAt = '2026-12-13T12:00:00.000Z' })
      applied.length = 0
      const result = await cycle()
      assert.equal(result.counts.missing, 0)
      assert.deepEqual(applied.map((a) => a.reason), ['changed'])
    })

    it('404 на пакет: локальное не удаляется, ETag не сохраняется, в журнале запись с http 404', async () => {
      const ids = seed()
      await cycle()
      api.patchRequest(ids.r1, (pkg) => { pkg.request.notes = 'Изменена' })
      const before = await env.buffer.readEntity('request', ids.r1)
      api.fault({ match: `/requests/${ids.r1}`, status: 404, code: 'OSP_NOT_FOUND', error: 'Не найдено' })
      const result = await cycle()
      assert.equal(result.outcome, 'failed')
      assert.equal(result.counts.notFound, 1)
      assert.equal(result.errors[0].http, 404)
      assert.equal(result.errors[0].code, 'OSP_NOT_FOUND')
      assert.deepEqual(await env.buffer.readEntity('request', ids.r1), before, 'локальные данные не тронуты')
      assert.notEqual((await env.buffer.loadIndex()).index.requests.find((r) => r.id === ids.r1).hash, serverHash(api.state.requests.get(ids.r1)), 'ETag прежний, индекс не обновлён')
      assert.ok(env.log.records.some((r) => r.level === 'warn' && r.event === 'package_not_found'))
    })
  })

  describe('шаг 0 и устойчивость буфера', () => {
    it('шаг 0 выполняется до запроса индекса и независимо от 304', async () => {
      seed()
      const order = []
      const reconcile = async () => { order.push(`reconcile:${api.count('/index')}`) }
      await cycle({ reconcile })
      await cycle({ reconcile })
      assert.deepEqual(order, ['reconcile:0', 'reconcile:1'], 'во втором цикле индекс отвечает 304, но шаг 0 всё равно выполнен — до запроса индекса')
      assert.equal(api.calls.filter((c) => c.status === 304).length, 1)
    })

    it('сбой шага 0 пишется в журнал, но приём пакетов и сохранение ETag не блокирует', async () => {
      seed()
      const result = await cycle({ reconcile: async () => { throw new Error('файл занят') } })
      assert.equal(result.outcome, 'complete')
      assert.equal(result.errors.length, 1)
      assert.equal(result.errors[0].event, 'reconcile_failed')
      assert.ok(await storedEtag())
    })

    it('если сущности буфера потеряны, сохранённому ETag не верят: индекс запрашивается без If-None-Match', async () => {
      const ids = seed()
      await cycle()
      fs.rmSync(path.join(env.buffer.entitiesDir, `request-${ids.r1}.json`))
      env.buffer = createBuffer({ root: env.root, log: env.log })
      await env.buffer.init()
      await env.buffer.load()
      api.resetCalls()
      applied.length = 0
      const result = await cycle()
      assert.equal(api.calls[0].ifNoneMatch, null)
      assert.equal(result.outcome, 'complete')
      assert.deepEqual(applied.map((a) => a.id), [ids.r1])
    })

    it('firstSync: пока ни один цикл не завершился полностью, это исходная выгрузка (в том числе после потери index.json)', async () => {
      const ids = seed()
      api.fault({ match: `/requests/${ids.r3}`, corrupt: true, times: 3 })
      const first = await cycle()
      assert.equal(first.firstSync, true)
      applied.length = 0
      const second = await cycle()
      assert.equal(second.firstSync, true, 'индекс ещё не сохранялся — выгрузка не завершена')
      assert.ok(applied.every((a) => a.firstSync))
      const third = await cycle()
      assert.equal(third.firstSync, false)
      fs.rmSync(env.buffer.indexFile)
      const restored = await cycle()
      assert.equal(restored.firstSync, true, 'индекс потерян — состояние восстанавливается как исходное')
      assert.equal(restored.outcome, 'complete')
    })

    it('повреждённый ETag индекса или повтор ID в индексе — повреждение ответа: до трёх попыток, затем отказ', async () => {
      seed()
      api.fault({ match: '/index', badIndexEtag: true, times: 1 })
      const ok = await cycle()
      assert.equal(ok.outcome, 'complete')
      assert.equal(api.calls.filter((c) => c.path.endsWith('/index')).length, 2)

      api.resetCalls()
      env.cleanup()
      api.fault({ match: '/index', badIndexEtag: true, times: 9 })
      env = await makeCycleEnv(api)
      const failed = await cycle()
      assert.equal(failed.outcome, 'failed')
      assert.equal(api.calls.filter((c) => c.path.endsWith('/index')).length, 3)
      assert.equal(env.buffer.size, 0)
    })

    it('схема, которую программа не знает, не принимается и не ломает буфер', async () => {
      const ids = seed()
      api.patchRequest(ids.r1, (pkg) => { pkg.schema = 2 })
      const result = await cycle()
      assert.equal(result.outcome, 'partial')
      assert.equal(result.errors[0].kind, 'schema')
      assert.equal(await env.buffer.readEntity('request', ids.r1), null)
      assert.equal(await storedEtag(), null)
    })
  })

  describe('остановка по сигналу', () => {
    it('сигнал до начала и посреди цикла: AbortedError, принятое остаётся, ETag не сохранён', async () => {
      seed()
      const controller = new AbortController()
      controller.abort()
      await assert.rejects(cycle({ signal: controller.signal }), AbortedError)
      assert.equal(env.buffer.size, 0)

      const second = new AbortController()
      let count = 0
      await assert.rejects(cycle({
        signal: second.signal,
        apply: spyApply(async () => { if (++count === 2) second.abort() }),
      }), AbortedError)
      assert.equal(env.buffer.size, 2)
      assert.equal(await storedEtag(), null)
    })

    it('onProgress получает done и total', async () => {
      seed()
      const seen = []
      await cycle({ onProgress: (p) => seen.push(p) })
      assert.deepEqual(seen[0], { done: 0, total: 5 })
      assert.deepEqual(seen.at(-1), { done: 5, total: 5 })
    })
  })
})

describe('Проверка ответов (validateIndex, verifyPackage)', () => {
  const idx = (over = {}) => ({ schema: 1, requests: [{ id: uuid(1), number: 1, hash: 'a'.repeat(64) }], contracts: [], ...over })

  it('индекс: лишние поля пропускаются, порядок сохраняется', () => {
    const parsed = validateIndex(idx({ extra: 1, requests: [{ id: uuid(2), number: 2, hash: 'b'.repeat(64), more: true }, { id: uuid(1), number: 1, hash: 'a'.repeat(64) }] }))
    assert.deepEqual(parsed.requestOrder, [uuid(2), uuid(1)])
    assert.equal(parsed.requests.get(uuid(1)), 'a'.repeat(64))
  })

  it('индекс: не объект, нет списков, плохой id или hash, повтор ID, чужая схема — отказ', () => {
    const bad = [null, [], idx({ requests: 'x' }), idx({ contracts: undefined }), idx({ requests: [{ id: 'не-uuid', hash: 'a'.repeat(64) }] }),
      idx({ requests: [{ id: uuid(1), hash: 'XYZ' }] }), idx({ requests: [{ id: uuid(1), hash: 'a'.repeat(64) }, { id: uuid(1), hash: 'b'.repeat(64) }] }),
      idx({ schema: undefined }), idx({ schema: 2 })]
    for (const body of bad) assert.throws(() => validateIndex(body), (err) => err.kind === 'corrupt' || err.kind === 'schema', JSON.stringify(body)?.slice(0, 60))
  })

  it('пакет: хеш по приложению А, ID внутри и схема проверяются', () => {
    const body = { schema: 1, request: { id: uuid(1) }, files: [] }
    const full = { ...body, hash: serverHash(body) }
    assert.equal(verifyPackage('request', uuid(1), full), full.hash)
    assert.throws(() => verifyPackage('request', uuid(1), { ...full, files: [{}] }), /не совпал/)
    assert.throws(() => verifyPackage('request', uuid(2), full), /не соответствует/)
    assert.throws(() => verifyPackage('contract', uuid(1), full), /не соответствует/)
    assert.throws(() => verifyPackage('request', uuid(1), { ...full, hash: 'zz' }), /нет корректного поля hash/)
    assert.throws(() => verifyPackage('request', uuid(1), { ...full, schema: 3 }), (err) => err.kind === 'schema')
    assert.throws(() => verifyPackage('request', uuid(1), null), /не объект/)
  })
})
