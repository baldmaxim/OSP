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
    applied.push({ kind: args.kind, id: args.id, reason: args.ctx.reason, prevHash: args.prev?.hash ?? null, nextHash: args.next.hash, initial: args.ctx.initial, newerThanIndex: args.ctx.newerThanIndex, missingSince: args.ctx.missingSince })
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
    assert.ok(applied.every((a) => a.reason === 'new' && a.prevHash === null && a.initial === true), 'исходная выгрузка: все сущности исходные')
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
    assert.deepEqual({ ...applied[0], missingSince: null }, { kind: 'request', id: ids.r1, reason: 'changed', prevHash: before.hash, nextHash: newHash, initial: false, newerThanIndex: false, missingSince: null })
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

    it('ctx.initial — признак сущности: исходная выгрузка целиком, а не «пока цикл не завершён»', async () => {
      const ids = seed()
      api.fault({ match: `/requests/${ids.r3}`, corrupt: true, times: 3 })
      const first = await cycle()
      assert.equal(first.firstSync, true)
      assert.ok(applied.every((a) => a.initial === true))
      applied.length = 0
      const second = await cycle()
      assert.equal(second.firstSync, true, 'индекс ещё не сохранялся — это только информация цикла')
      assert.deepEqual(applied.map((a) => [a.id, a.initial]), [[ids.r3, true]], 'r3 принята поздно, но она из исходного списка')
      const third = await cycle()
      assert.equal(third.firstSync, false)
    })

    it('«ядовитый» ID (404 навсегда) не делает исходными остальные: сущность, появившаяся позже, ИИ не блокирует', async () => {
      const ids = seed()
      api.fault({ match: `/requests/${ids.r3}`, status: 404, code: 'OSP_NOT_FOUND', error: 'Не найдено', times: 999 })
      const first = await cycle()
      assert.equal(first.outcome, 'partial')
      assert.ok(applied.length > 0 && applied.every((a) => a.initial === true))
      const fresh = api.addRequest({ n: 1099 })
      const freshContract = api.addContract({ n: 3000 })
      applied.length = 0
      const second = await cycle()
      assert.equal(second.firstSync, true, 'выгрузка так и не завершена')
      assert.equal(second.outcome, 'partial')
      assert.deepEqual(applied.map((a) => [a.id, a.reason, a.initial]).sort(), [[freshContract, 'new', false], [fresh, 'new', false]].sort())
      const state = await env.buffer.loadState()
      assert.equal(state.baselineDone, false)
      assert.ok(!state.baseline.requests.includes(fresh), 'базовый список не растёт, пока выгрузка не завершена')
    })

    it('потерян файл одной сущности при живом index.json: восстановленная запись исходная, а настоящая новая — нет', async () => {
      const ids = seed()
      await cycle()
      fs.rmSync(path.join(env.buffer.entitiesDir, `request-${ids.r2}.json`))
      env.buffer = createBuffer({ root: env.root, log: env.log })
      await env.buffer.init()
      await env.buffer.load()
      const genuinelyNew = api.addRequest({ n: 1200 })
      applied.length = 0
      await cycle()
      assert.deepEqual(applied.map((a) => [a.id, a.reason, a.initial]).sort(), [[ids.r2, 'new', true], [genuinelyNew, 'new', false]].sort())
    })

    it('восстановление буфера (index.json потерян после завершённой выгрузки): все нынешние ID исходные', async () => {
      const ids = seed()
      await cycle()
      fs.rmSync(env.buffer.indexFile)
      fs.rmSync(path.join(env.buffer.entitiesDir, `request-${ids.r1}.json`))
      env.buffer = createBuffer({ root: env.root, log: env.log })
      await env.buffer.init()
      await env.buffer.load()
      const added = api.addRequest({ n: 1300 })
      applied.length = 0
      const result = await cycle()
      assert.equal(result.firstSync, true)
      assert.deepEqual(applied.map((a) => [a.id, a.initial]).sort(), [[added, true], [ids.r1, true]].sort())
      // Дальше — обычная работа: новая сущность уже не исходная.
      const later = api.addRequest({ n: 1301 })
      applied.length = 0
      await cycle()
      assert.deepEqual(applied.map((a) => [a.id, a.initial]), [[later, false]])
    })

    it('изменение сущности исходной выгрузки — обычное изменение, initial только у reason new', async () => {
      const ids = seed()
      await cycle()
      api.patchRequest(ids.r1, (pkg) => { pkg.request.notes = 'позже' })
      applied.length = 0
      await cycle()
      assert.deepEqual(applied.map((a) => [a.reason, a.initial]), [['changed', false]])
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

  describe('ctx для этапа 6: API, фасад буфера, контрольные точки раскладки', () => {
    it('apply получает клиент API и узкий фасад буфера: можно ходить на портал, читать принятое и менять раскладку, но не принимать пакеты и не писать индекс', async () => {
      const ids = seed()
      await cycle()
      let seen = null
      api.patchRequest(ids.r1, (pkg) => { pkg.request.notes = 'изменена' })
      await cycle({
        apply: async ({ ctx }) => {
          seen = {
            me: await ctx.api.getMe(),
            facadeKeys: Object.keys(ctx.buffer).sort(),
            listed: ctx.buffer.listEntities('contract').map((e) => e.id),
            stream: typeof ctx.api.stream,
            hasWrite: 'writeEntity' in ctx.buffer || 'saveIndex' in ctx.buffer,
            frozen: Object.isFrozen(ctx.buffer),
          }
        },
      })
      assert.equal(seen.me.resources[0], 'doc_review')
      assert.deepEqual(seen.facadeKeys, ['listCheckpoints', 'listEntities', 'readEntity', 'readLayout', 'updateLayout'])
      assert.deepEqual(seen.listed, [ids.c1, ids.c2].sort())
      assert.equal(seen.stream, 'function')
      assert.equal(seen.hasWrite, false)
      assert.equal(seen.frozen, true)
    })

    it('шаг 0 тоже получает API и фасад; updateLayout меняет раскладку и отметки принятой сущности, не трогая hash, package и acceptedAt', async () => {
      const ids = seed()
      await cycle()
      const before = await env.buffer.readEntity('request', ids.r1)
      const layout = { folder: 'ID 1051 — ДС', files: { f1: { path: 'a.docx', sha256: 'x'.repeat(64), size: 3, mtimeMs: 1, state: 'on-portal' } } }
      await cycle({
        reconcile: async (ctx) => {
          assert.equal(ctx.reason, 'reconcile')
          assert.equal(typeof ctx.api.getMe, 'function')
          await ctx.buffer.updateLayout('request', ids.r1, layout, { pendingMove: true, missingSince: 'не должно записаться' })
          assert.equal((await ctx.buffer.readEntity('request', ids.r1)).layout.folder, 'ID 1051 — ДС')
        },
      })
      const after = await env.buffer.readEntity('request', ids.r1)
      assert.deepEqual(after.layout, layout)
      assert.equal(after.hash, before.hash)
      assert.deepEqual(after.package, before.package)
      assert.equal(after.acceptedAt, before.acceptedAt)
      assert.deepEqual(after.marks, { missingSince: null, pendingMove: true })
      assert.equal(env.buffer.header('request', ids.r1).missingSince, null)
      await assert.rejects(env.buffer.facade().updateLayout('request', uuid(4040), layout, {}), /нет в буфере/)
    })

    it('промежуточная раскладка переживает обрыв: после сбоя apply следующий приходит с ней в ctx.layout, итог очищает контрольную точку', async () => {
      const ids = seed()
      const partial = { folder: 'ID 1051', files: { a: { path: 'ID 1051/a.docx', sha256: 'a'.repeat(64), size: 1, mtimeMs: 1, state: 'on-portal' } } }
      let first = true
      const layoutsSeen = []
      const result = await cycle({
        apply: async ({ id, kind, ctx }) => {
          layoutsSeen.push([id, ctx.layout])
          if (kind === 'request' && id === ids.r1 && first) {
            first = false
            await ctx.checkpointLayout(partial)
            throw new Error('обрыв после первого файла')
          }
          return undefined
        },
      })
      assert.equal(result.outcome, 'partial')
      assert.equal(await env.buffer.readEntity('request', ids.r1), null, 'пакет не принят')
      assert.ok(fs.existsSync(path.join(env.buffer.checkpointsDir, `request-${ids.r1}.json`)), 'контрольная точка на диске')

      // «Перезапуск»: новый буфер, новый цикл.
      env.buffer = createBuffer({ root: env.root, log: env.log })
      await env.buffer.init()
      await env.buffer.load()
      layoutsSeen.length = 0
      const second = await cycle({
        apply: async ({ id, ctx }) => {
          layoutsSeen.push([id, ctx.layout])
          if (id === ids.r1) await ctx.checkpointLayout({ ...ctx.layout, folder: 'ID 1051', files: { ...ctx.layout.files, b: { path: 'ID 1051/b.docx', sha256: 'b'.repeat(64), size: 2, mtimeMs: 2, state: 'on-portal' } } })
          return undefined
        },
      })
      assert.equal(second.outcome, 'complete')
      assert.deepEqual(layoutsSeen.find(([id]) => id === ids.r1)[1], partial, 'уже разложенное известно после обрыва')
      const record = await env.buffer.readEntity('request', ids.r1)
      assert.deepEqual(Object.keys(record.layout.files).sort(), ['a', 'b'], 'принятая запись хранит накопленную раскладку, даже если apply ничего не вернул')
      assert.deepEqual(fs.readdirSync(env.buffer.checkpointsDir), [], 'контрольные точки убраны после принятия')
    })

    it('контрольная точка изменяемой сущности важнее раскладки принятой записи; prev.layout остаётся принятой раскладкой', async () => {
      const ids = seed()
      const accepted = { folder: 'A', files: {} }
      await cycle({ apply: async ({ id }) => (id === ids.r1 ? { layout: accepted } : undefined) })
      api.patchRequest(ids.r1, (pkg) => { pkg.request.notes = 'v2' })
      const partial = { folder: 'A', files: { z: { path: 'A/z', sha256: 'c'.repeat(64), size: 1, mtimeMs: 1, state: 'on-portal' } } }
      let attempt = 0
      const seen = []
      const run = () => cycle({
        apply: async ({ id, prev, ctx }) => {
          if (id !== ids.r1) return undefined
          seen.push({ prevLayout: prev.layout, ctxLayout: ctx.layout })
          if (++attempt === 1) { await ctx.checkpointLayout(partial); throw new Error('обрыв') }
          return undefined
        },
      })
      await run()
      await run()
      assert.deepEqual(seen[0], { prevLayout: accepted, ctxLayout: accepted })
      assert.deepEqual(seen[1], { prevLayout: accepted, ctxLayout: partial })
    })

    it('Б1: перенос шага 0 не откатывается по давней контрольной точке прерванного apply (воспроизведение судьи)', async () => {
      const id = api.addRequest({ n: 1 })
      await cycle({ apply: async () => ({ layout: { folder: 'A', files: { f1: { path: 'A/f1' } } } }) })
      assert.equal((await env.buffer.readEntity('request', id)).layoutRev, 1)
      api.patchRequest(id, (p) => { p.request.notes = 'v2' })
      await cycle({ apply: async ({ ctx }) => { await ctx.checkpointLayout({ folder: 'A', files: { f1: { path: 'A/f1' }, f2: { path: 'A/f2' } } }); throw new Error('сбой посреди apply') } })
      assert.ok(fs.existsSync(path.join(env.buffer.checkpointsDir, `request-${id}.json`)), 'точка осталась после сбоя')

      // Шаг 0 следующего цикла переносит папку A → B (смена объекта) и пишет раскладку через фасад.
      let seen = null
      await cycle({
        reconcile: async ({ buffer }) => { await buffer.updateLayout('request', id, { folder: 'B', files: { f1: { path: 'B/f1' } } }, { moved: true }) },
        apply: async ({ ctx }) => { seen = ctx.layout; return { marks: { x: 1 } } },
      })
      assert.deepEqual(seen, { folder: 'B', files: { f1: { path: 'B/f1' } } }, 'apply видит перенос, а не раскладку давней точки')
      const record = await env.buffer.readEntity('request', id)
      assert.deepEqual(record.layout, { folder: 'B', files: { f1: { path: 'B/f1' } } })
      assert.equal(record.marks.moved, true)
      assert.ok(env.log.records.some((r) => r.event === 'checkpoint_stale' && r.id === id))
      assert.deepEqual(fs.readdirSync(env.buffer.checkpointsDir), [])
    })

    it('Б1: reconcile, который отталкивается от readLayout, переносит и файлы, разложенные прерванным apply', async () => {
      const id = api.addRequest({ n: 1 })
      await cycle({ apply: async () => ({ layout: { folder: 'A', files: { f1: { path: 'A/f1' } } } }) })
      api.patchRequest(id, (p) => { p.request.notes = 'v2' })
      await cycle({ apply: async ({ ctx }) => { await ctx.checkpointLayout({ folder: 'A', files: { f1: { path: 'A/f1' }, f2: { path: 'A/f2' } } }); throw new Error('сбой') } })
      let seen = null
      await cycle({
        reconcile: async ({ buffer }) => {
          const layout = await buffer.readLayout('request', id)
          const moved = { folder: 'B', files: Object.fromEntries(Object.entries(layout.files).map(([fid, rec]) => [fid, { path: rec.path.replace('A/', 'B/') }])) }
          await buffer.updateLayout('request', id, moved, {})
        },
        apply: async ({ ctx }) => { seen = ctx.layout },
      })
      assert.deepEqual(Object.keys(seen.files).sort(), ['f1', 'f2'], 'файл прерванного apply не потерян')
      assert.deepEqual(seen.files.f2, { path: 'B/f2' })
      assert.deepEqual((await env.buffer.readEntity('request', id)).layout, seen)
    })

    it('Б1: точка #missing после обрыва между записью сущности и очисткой не откатывает раскладку (воспроизведение судьи)', async () => {
      const id = api.addRequest({ n: 1 })
      const body = structuredClone(api.state.requests.get(id))
      await cycle({ apply: async () => ({ layout: { folder: 'A', files: { f1: { path: 'A/f1' } } } }) })
      api.removeRequest(id)
      const realClear = env.buffer.clearCheckpoint
      env.buffer.clearCheckpoint = async () => { throw new Error('процесс убит') }
      await cycle({
        apply: async ({ ctx }) => {
          await ctx.checkpointLayout({ folder: 'A', files: { f1: { path: 'A/f1', state: 'moving' } } })
          return { layout: { folder: 'A', files: { f1: { path: 'A/9. Редакции/f1' } } } }
        },
      }).catch(() => {})
      env.buffer.clearCheckpoint = realClear
      assert.equal((await env.buffer.readEntity('request', id)).layout.files.f1.path, 'A/9. Редакции/f1', 'запись принята')
      assert.equal(fs.readdirSync(env.buffer.checkpointsDir).length, 1, 'точка осталась: очистку «убили»')

      api.state.requests.set(id, body)
      api.addRequest({ n: 2 })
      let seen = null
      await cycle({ apply: async ({ id: applied, ctx }) => { if (applied === id) seen = ctx.layout } })
      assert.equal(seen.files.f1.path, 'A/9. Редакции/f1', 'при возвращении видна принятая раскладка, а не точка')
      assert.deepEqual((await env.buffer.readEntity('request', id)).layout.files.f1.path, 'A/9. Редакции/f1')
    })

    it('Б1: файлы, разложенные прерванным apply новой сущности, которая затем исчезла, видны через listCheckpoints()', async () => {
      const id = api.addRequest({ n: 1 })
      const other = api.addRequest({ n: 2 })
      await cycle({
        apply: async ({ id: applied, ctx }) => {
          if (applied !== id) return
          await ctx.checkpointLayout({ folder: 'ID 1', files: { f: { path: 'ID 1/2. Загружаемые документы/f.docx', state: 'ok' } } })
          throw new Error('обрыв после первого файла')
        },
      })
      assert.equal(await env.buffer.readEntity('request', id), null, 'пакет не принят')
      api.removeRequest(id)
      let listed = null
      let layout = null
      await cycle({
        reconcile: async ({ buffer }) => {
          listed = await buffer.listCheckpoints()
          layout = await buffer.readLayout('request', id)
        },
      })
      assert.deepEqual(listed.map((p) => [p.kind, p.id, p.baseRev]), [['request', id, 0]])
      assert.equal(listed[0].layout.files.f.path, 'ID 1/2. Загружаемые документы/f.docx')
      assert.deepEqual(layout, listed[0].layout, 'readLayout видит ту же раскладку')
      assert.ok(await env.buffer.readEntity('request', other))
      assert.equal(env.buffer.facade().listEntities('request').some((e) => e.id === id), false, 'в listEntities её нет — только в точках')
    })
  })

  describe('м4: apply не затирает раскладку своей сущности через фасад', () => {
    it('buffer.updateLayout для своей сущности внутри apply — исключение, пакет не принимается, правки не теряются; чужую сущность менять можно', async () => {
      const ids = seed()
      await cycle({ apply: async ({ id }) => ({ layout: { folder: id === ids.r1 ? 'R1' : 'прочая', files: {} } }) })
      api.patchRequest(ids.r1, (pkg) => { pkg.request.notes = 'v2' })
      const result = await cycle({
        apply: async ({ id, kind, ctx }) => {
          if (kind === 'request' && id === ids.r1) {
            await assert.rejects(ctx.buffer.updateLayout('request', ids.r1, { folder: 'самоправка', files: {} }, {}), /нельзя менять раскладку принимаемой сущности/)
            // Чужую можно.
            await ctx.buffer.updateLayout('request', ids.r2, { folder: 'правка соседа', files: {} }, { touched: true })
            return { layout: { folder: 'итог apply', files: {} } }
          }
          return undefined
        },
      })
      assert.equal(result.outcome, 'complete')
      assert.equal((await env.buffer.readEntity('request', ids.r1)).layout.folder, 'итог apply')
      const neighbour = await env.buffer.readEntity('request', ids.r2)
      assert.equal(neighbour.layout.folder, 'правка соседа')
      assert.equal(neighbour.marks.touched, true)
    })

    it('обход фасада (правка прямо через буфер посреди apply) не затирается принятием: пакет не принят, правка осталась, следующий цикл довершает', async () => {
      const ids = seed()
      await cycle()
      api.patchRequest(ids.r1, (pkg) => { pkg.request.notes = 'v2' })
      const hashBefore = (await env.buffer.readEntity('request', ids.r1)).hash
      const etagBefore = await storedEtag()
      const result = await cycle({
        apply: async ({ id }) => {
          if (id !== ids.r1) return undefined
          await env.buffer.updateLayout('request', ids.r1, { folder: 'в обход', files: {} }, { sneaky: true })
          return { layout: { folder: 'итог apply', files: {} } }
        },
      })
      assert.equal(result.outcome, 'failed', 'ни один пакет не принят')
      assert.equal(result.errors[0].event, 'apply_failed')
      assert.match(result.errors[0].message, /изменена во время apply/)
      const record = await env.buffer.readEntity('request', ids.r1)
      assert.equal(record.layout.folder, 'в обход', 'правка не затёрта')
      assert.equal(record.hash, hashBefore, 'пакет не принят')
      assert.equal(await storedEtag(), etagBefore, 'ETag не сохранён: цикл неполный')
      const second = await cycle({ apply: spyApply() })
      assert.equal(second.outcome, 'complete')
      assert.notEqual((await env.buffer.readEntity('request', ids.r1)).hash, hashBefore, 'следующий цикл принял пакет')
    })
  })

  describe('м5: ложная отметка «нет на портале» не залипает за ответом 304', () => {
    it('портал вернулся к тому же индексу, что сохранён (ID исчез на время и вернулся), а цикл тем временем не завершился: индекс запрашивается без If-None-Match', async () => {
      const ids = seed()
      await cycle()
      const bodyR1 = structuredClone(api.state.requests.get(ids.r1))
      const bodyR2 = structuredClone(api.state.requests.get(ids.r2))
      const savedEtag = await storedEtag()
      // r2 «исчезла», а r1 изменилась и приходит повреждённой: цикл неполный (индекс не сохраняется), r2 отмечена.
      api.removeRequest(ids.r2)
      api.patchRequest(ids.r1, (pkg) => { pkg.request.notes = 'временно' })
      api.fault({ match: `/requests/${ids.r1}`, corrupt: true, times: 3 })
      const interrupted = await cycle()
      assert.equal(interrupted.outcome, 'failed', 'ни один пакет не принят')
      assert.ok((await env.buffer.readEntity('request', ids.r2)).marks.missingSince, 'r2 отмечена')
      assert.equal(await storedEtag(), savedEtag, 'сохранён прежний индекс')

      // Портал снова точно такой, как в сохранённом индексе.
      api.state.requests.set(ids.r1, bodyR1)
      api.state.requests.set(ids.r2, bodyR2)
      applied.length = 0
      api.resetCalls()
      const result = await cycle()
      assert.equal(api.calls[0].ifNoneMatch, null, 'If-None-Match не отправлен: отметка у ID сохранённого индекса')
      assert.equal(result.outcome, 'complete')
      assert.deepEqual(applied.filter((a) => a.id === ids.r2).map((a) => a.reason), ['restored'])
      assert.equal((await env.buffer.readEntity('request', ids.r2)).marks.missingSince, null, 'отметка снята')
      // Дальше обычная работа: ETag снова используется.
      api.resetCalls()
      assert.equal((await cycle()).outcome, 'not_modified')
    })
  })

  describe('отметки (marks): одно правило — прежние, затем новые, missingSince ведёт ядро', () => {
    it('отметка одного цикла переживает изменение пакета, пропажу и возвращение', async () => {
      const ids = seed()
      await cycle({ apply: async ({ id }) => (id === ids.r1 ? { marks: { noted: 'a' } } : undefined) })
      assert.deepEqual((await env.buffer.readEntity('request', ids.r1)).marks, { missingSince: null, noted: 'a' })

      api.patchRequest(ids.r1, (pkg) => { pkg.request.notes = 'v2' })
      await cycle({ apply: async ({ id }) => (id === ids.r1 ? { marks: { other: 'b' } } : undefined) })
      assert.deepEqual((await env.buffer.readEntity('request', ids.r1)).marks, { missingSince: null, noted: 'a', other: 'b' }, 'новый цикл дополняет, а не затирает')

      api.patchRequest(ids.r1, (pkg) => { pkg.request.notes = 'v3' })
      await cycle({ apply: async () => undefined })
      assert.deepEqual((await env.buffer.readEntity('request', ids.r1)).marks, { missingSince: null, noted: 'a', other: 'b' }, 'apply без marks ничего не стирает')

      const body = structuredClone(api.state.requests.get(ids.r1))
      api.removeRequest(ids.r1)
      await cycle({ apply: async ({ id }) => (id === ids.r1 ? { marks: { gone: true } } : undefined) })
      const missing = await env.buffer.readEntity('request', ids.r1)
      assert.deepEqual(missing.marks, { missingSince: '2026-12-14T10:00:00.000Z', noted: 'a', other: 'b', gone: true })

      api.state.requests.set(ids.r1, body)
      await cycle({ apply: async () => undefined })
      assert.deepEqual((await env.buffer.readEntity('request', ids.r1)).marks, { missingSince: null, noted: 'a', other: 'b', gone: true }, 'возвращение снимает только missingSince')
    })
  })

  describe('прочие правки по судейству', () => {
    it('ApiAuthError из apply на шаге «исчезнувший ID» не проглатывается: цикл прерывается ошибкой доступа', async () => {
      const ids = seed()
      await cycle()
      api.removeRequest(ids.r2)
      await assert.rejects(cycle({
        apply: async ({ ctx }) => {
          if (ctx.reason === 'missing') throw new ApiAuthError('Ключ API отозван', { status: 401, code: 'OSP_API_KEY_REVOKED' })
        },
      }), (err) => err instanceof ApiAuthError)
    })

    it('Retry-After больше пяти минут: цикл завершается, а result.retryAfterMs сообщает, насколько отложить следующий', async () => {
      const ids = seed()
      api.fault({ match: `/requests/${ids.r1}`, status: 429, code: 'OSP_RATE_LIMIT', error: 'Много запросов', retryAfter: 3600 })
      const result = await cycle()
      assert.equal(result.outcome, 'partial')
      assert.equal(result.retryAfterMs, 3_600_000)
      assert.equal(result.errors[0].retryAfterMs, 3_600_000)
      assert.equal(env.sleep.waits.length, 0, 'внутри клиента не ждали')
      assert.equal(await storedEtag(), null)

      api.clearFaults()
      api.fault({ match: '/index', status: 503, code: 'OSP_UNAVAILABLE', retryAfter: 900 })
      const indexFailed = await cycle()
      assert.equal(indexFailed.outcome, 'failed')
      assert.equal(indexFailed.retryAfterMs, 900_000)
    })

    it('401 и 403 без кода ключа (прокси, nginx): цикл неполный, а не остановка опроса; по остальным ID не спрашиваем', async () => {
      const ids = seed()
      api.fault({ match: '/requests/', status: 403, html: true, times: 99 })
      const result = await cycle()
      assert.equal(result.outcome, 'partial', 'записи реестра приняты до первой заявки')
      assert.equal(result.errors[0].http, 403)
      assert.equal(result.errors[0].kind, 'unexpected')
      assert.equal(api.calls.filter((c) => c.path.includes('/requests/')).length, 1, 'после первого отказа по заявкам не ходим')
      assert.equal(await storedEtag(), null)
      api.clearFaults()
      api.fault({ match: '/index', status: 401, html: true })
      const indexDenied = await cycle()
      assert.equal(indexDenied.outcome, 'failed')
      api.clearFaults()
      assert.equal((await cycle()).outcome, 'complete', 'когда прокси починили, следующий цикл довершает')
      assert.ok(await env.buffer.readEntity('request', ids.r1))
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
