// «Администрирование» → «Доступ к API»: помощники и адаптер (без браузера) и вкладка в Chromium (стенд
// tests/tender/ui, route=/stand/api-keys — «сервер» ключей в памяти). Сервер и база — tests/osp-api/api-keys.test.mjs.
//   • список: права, срок, статус, использование, ключи из настроек сервера;
//   • три типа ключа — расценки, EstiMat, выгрузка заявок ДП/ДС: у каждого свой адрес проверки, пример запроса и пределы,
//     права не смешиваются и после выпуска не меняются; подписи вызовов выгрузки в журнале;
//   • выпуск: проверка формы, ключ — в окне один раз, закрывается только кнопкой, в запросе ключа нет;
//   • правка: только изменённые поля; у ключа из настроек сервера права и срок не правятся;
//   • отзыв с причиной, удаление; журнал вызовов: по ключу, «только отказы», «Показать ещё»;
//   • раздела у сервера нет (прежний портал) — подсказка вместо ошибки; телефон — без прокрутки страницы вбок.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import {
  accessEditable, callReasonText, callResourceText, checkUrl, curlExample, exampleUrl, formatDate, keyFormError, keyLimits, keyPatch, keyResource,
  resourceLabel, scopeChoiceAllowed, usageText,
} from '../../src/utils/apiKeys.js'
import { createApiKeysClient } from '../../src/api/apiKeysClient.js'
// Список ресурсов — настоящий, с сервера: адреса проверки и примера у каждой записи.
import { API_RESOURCES } from '../../server/osp-api/src/lib/apiKeys.js'
import { DEFAULT_LIMITS } from '../../server/osp-api/src/lib/limits.js'

const ORIGIN = 'https://portal.example.invalid'
const resourceOf = (code) => API_RESOURCES.find((r) => r.code === code)

describe('Доступ к API: помощники и адаптер', () => {
  it('форма: название, права, срок не раньше сегодня', () => {
    const ok = { name: 'Отдел', scopes: ['kp'], expiresOn: '' }
    assert.equal(keyFormError(ok, '2026-10-29'), '')
    assert.match(keyFormError({ ...ok, name: '   ' }, '2026-10-29'), /название/)
    assert.match(keyFormError({ ...ok, name: 'x'.repeat(201) }, '2026-10-29'), /200/)
    assert.match(keyFormError({ ...ok, scopes: [] }, '2026-10-29'), /право/)
    assert.equal(keyFormError({ ...ok, scopes: [] }, '2026-10-29', { scopesRequired: false }), '', 'у ключа из настроек права не правятся')
    assert.match(keyFormError({ ...ok, expiresOn: '2026-10-28' }, '2026-10-29'), /сегодня или позже/)
    assert.equal(keyFormError({ ...ok, expiresOn: '2026-10-29' }, '2026-10-29'), '')
  })

  it('правка: только изменённые поля; права и срок — только у выпущенного в портале и не отозванного', () => {
    const key = { name: 'Отдел', note: '', scopes: ['kp', 'larix'], expiresOn: null, source: 'portal', status: 'active' }
    assert.deepEqual(keyPatch(key, { name: ' Отдел ', note: '', scopes: ['larix', 'kp'], expiresOn: '' }, { accessEditable: true }), {})
    assert.deepEqual(keyPatch(key, { name: 'Отдел 2', note: 'Петров', scopes: ['kp'], expiresOn: '2027-01-01' }, { accessEditable: true }),
      { name: 'Отдел 2', note: 'Петров', scopes: ['kp'], expiresOn: '2027-01-01' })
    assert.deepEqual(keyPatch({ ...key, note: 'Петров' }, { name: 'Отдел', note: ' ', scopes: ['kp'], expiresOn: '' }, { accessEditable: false }), { note: null })
    assert.equal(accessEditable(key), true)
    assert.equal(accessEditable({ ...key, source: 'env' }), false)
    assert.equal(accessEditable({ ...key, status: 'revoked' }), false)
    assert.equal(accessEditable({ ...key, status: 'expired' }), true, 'истёкший можно продлить')
  })

  it('отдельное право EstiMat: исключающий выбор, неизменяемый тип и пример только с заполнителями', () => {
    const form = { name: 'Интеграция', scopes: ['estimat'], expiresOn: '', note: '' }
    assert.equal(keyFormError(form, '2026-12-11'), '')
    assert.match(keyFormError({ ...form, scopes: ['kp','estimat'] }, '2026-12-11'), /отдельные типы/)
    assert.equal(scopeChoiceAllowed([], 'estimat'), true)
    assert.equal(scopeChoiceAllowed(['kp'], 'estimat'), false)
    assert.equal(scopeChoiceAllowed(['estimat'], 'kp'), false)
    assert.equal(scopeChoiceAllowed(['estimat'], 'estimat'), true, 'при выпуске можно снять выбор')
    const est = { ...form, source: 'portal', status: 'active' }
    const rate = { ...est, scopes: ['kp'] }
    assert.equal(scopeChoiceAllowed(['estimat'], 'estimat', est), false, 'при правке право фиксировано')
    assert.equal(scopeChoiceAllowed(['kp'], 'estimat', rate), false)
    assert.match(keyFormError(form, '2026-12-11', { originalScopes: ['kp'] }), /Тип ключа/)
    assert.throws(() => keyPatch(rate, form, { accessEditable: true }), /Тип ключа/)
    assert.deepEqual(keyPatch(est, { ...form, expiresOn: '2027-01-01' }, { accessEditable: true }), { expiresOn: '2027-01-01' })
    const example = curlExample(ORIGIN, resourceOf('estimat'), 'синтетический-секрет')
    assert.match(example, /Authorization: Bearer <ключ>/)
    assert.match(example, /X-Actor-Kc-Sub: <UUID-пользователя>/)
    assert.match(example, /\/api\/integration\/v1\/tenders\?estimatProjectId=<UUID-проекта>&active=true/)
    assert.doesNotMatch(example, /синтетический-секрет|\/api\/rates/)
    assert.equal(curlExample(ORIGIN, resourceOf('kp'), 'synthetic'), 'curl -H "X-API-Key: synthetic" "https://portal.example.invalid/api/rates/kp?limit=10"')
  })

  it('выгрузка заявок: отдельный тип, адреса проверки и примера, пределы и подписи вызовов — по типу ключа', () => {
    // Ключ выгрузки — только сам по себе: ни с расценками, ни с EstiMat; тип выданного ключа не меняется.
    const form = { name: 'ПК юриста ОСП, к. 305', scopes: ['doc_review'], expiresOn: '', note: '' }
    assert.equal(keyFormError(form, '2026-12-14'), '')
    for (const scopes of [['kp', 'doc_review'], ['doc_review', 'estimat'], ['larix', 'supply', 'doc_review']]) {
      assert.match(keyFormError({ ...form, scopes }, '2026-12-14'), /отдельные типы/, scopes.join('+'))
    }
    assert.equal(scopeChoiceAllowed([], 'doc_review'), true)
    assert.equal(scopeChoiceAllowed(['kp'], 'doc_review'), false)
    assert.equal(scopeChoiceAllowed(['estimat'], 'doc_review'), false)
    assert.equal(scopeChoiceAllowed(['doc_review'], 'kp'), false)
    assert.equal(scopeChoiceAllowed(['doc_review'], 'estimat'), false)
    assert.equal(scopeChoiceAllowed(['doc_review'], 'doc_review'), true, 'при выпуске можно снять выбор')
    const own = { ...form, source: 'portal', status: 'active' }
    const rate = { ...own, scopes: ['kp'] }
    assert.equal(scopeChoiceAllowed(['doc_review'], 'doc_review', own), false, 'при правке тип фиксирован')
    assert.equal(scopeChoiceAllowed(['kp'], 'doc_review', rate), false)
    assert.equal(scopeChoiceAllowed(['doc_review'], 'larix', own), false)
    assert.match(keyFormError(form, '2026-12-14', { originalScopes: ['kp'] }), /Тип ключа/)
    assert.match(keyFormError({ ...form, scopes: ['estimat'] }, '2026-12-14', { originalScopes: ['doc_review'] }), /Тип ключа/)
    assert.throws(() => keyPatch(rate, form, { accessEditable: true }), /Тип ключа/)
    assert.deepEqual(keyPatch(own, { ...form, expiresOn: '2027-01-01' }, { accessEditable: true }), { expiresOn: '2027-01-01' })

    // Каждая запись ресурса несёт свои адреса; вкладка берёт их оттуда, а не из path.
    for (const r of API_RESOURCES) assert.ok(r.checkPath?.startsWith('/api/') && r.examplePath?.startsWith('/api/'), r.code)
    const rates = resourceOf('kp')
    const docs = resourceOf('doc_review')
    assert.equal(checkUrl(ORIGIN, rates), `${ORIGIN}/api/rates/health`)
    assert.equal(exampleUrl(ORIGIN, rates), `${ORIGIN}/api/rates/kp?limit=10`)
    assert.equal(checkUrl(ORIGIN, docs), `${ORIGIN}/api/doc-review/v1/me`)
    assert.equal(exampleUrl(ORIGIN, docs), `${ORIGIN}/api/doc-review/v1/index`)
    // В примере выгрузки настоящего ключа нет (ТЗ, п. 3): только заполнитель, как у EstiMat; у расценок — как раньше.
    assert.equal(curlExample(ORIGIN, docs, 'synthetic'), `curl -H "X-API-Key: <ключ>" "${ORIGIN}/api/doc-review/v1/index"`)
    assert.equal(curlExample(ORIGIN, docs), `curl -H "X-API-Key: <ключ>" "${ORIGIN}/api/doc-review/v1/index"`)
    assert.doesNotMatch(curlExample(ORIGIN, docs, 'synthetic'), /synthetic|\/api\/rates|\?key=/)
    assert.equal(keyResource(API_RESOURCES, ['doc_review']), docs)
    assert.equal(keyResource(API_RESOURCES, ['larix', 'kp']).code, 'larix', 'у ключа расценок — первое из его прав')
    assert.equal(keyResource(API_RESOURCES, []), null)

    // Пределы — по типу: у расценок прежние 60 и 2, у выгрузки — 300 в минуту и 4 скачивания.
    assert.equal(keyLimits(['kp', 'larix']), 'не чаще 60 запросов в минуту, до 2 запросов одновременно')
    assert.equal(DEFAULT_LIMITS.ratesPerKey.windowMs, 60_000)
    assert.equal(keyLimits(['kp']), `не чаще ${DEFAULT_LIMITS.ratesPerKey.max} запросов в минуту, до ${DEFAULT_LIMITS.ratesConcurrentPerKey} запросов одновременно`,
      'подпись пределов расценок совпадает с пределами сервера')
    assert.equal(DEFAULT_LIMITS.docReviewPerKey.windowMs, 60_000)
    assert.equal(keyLimits(['doc_review']), `до ${DEFAULT_LIMITS.docReviewPerKey.max} запросов в минуту, до ${DEFAULT_LIMITS.docReviewDownloadsPerKey} скачиваний одновременно`,
      'подпись пределов выгрузки совпадает с пределами сервера (limits.js)')
    assert.equal(keyLimits(['doc_review']), 'до 300 запросов в минуту, до 4 скачиваний одновременно', 'и с ТЗ выгрузки, п. 4.8')
    assert.equal(keyLimits(['estimat']), '')

    // Причины отказа без чисел расценок (пределы у типов разные); подписи вызовов выгрузки.
    assert.equal(callReasonText({ status: 429, reason: 'rate_limit' }), 'превышен предел частоты запросов')
    assert.equal(callReasonText({ status: 429, reason: 'busy' }), 'превышен предел одновременных запросов')
    for (const reason of ['rate_limit', 'busy']) assert.doesNotMatch(callReasonText({ status: 429, reason }), /\d/)
    assert.equal(callReasonText({ status: 404, reason: 'not_found' }), 'запись не найдена или вне охвата ключа', 'причина 404 выгрузки, как пишет сервер')
    const labels = Object.fromEntries(['me', 'index', 'request', 'contract', 'file'].map((m) => [m, callResourceText(API_RESOURCES, `doc_review:${m}`)]))
    assert.deepEqual(labels, {
      me: 'выгрузка: проверка ключа', index: 'выгрузка: индекс', request: 'выгрузка: заявка',
      contract: 'выгрузка: запись реестра', file: 'выгрузка: файл',
    })
    assert.equal(callResourceText(API_RESOURCES, 'health'), 'проверка ключа')
    assert.equal(callResourceText(API_RESOURCES, 'other'), 'другой адрес')
    assert.equal(callResourceText(API_RESOURCES, 'kp'), resourceLabel(API_RESOURCES, 'kp'))
  })

  it('журнал: у каждой причины отказа выгрузки (как её пишет сервер) есть подпись словами, без кода и чисел', () => {
    const expected = {
      file_changed: 'файл в хранилище изменён после загрузки',
      file_missing: 'файла нет в хранилище',
      range: 'диапазон вне файла',
      download_limit: 'превышен предел одновременных скачиваний',
      storage_unavailable: 'хранилище файлов недоступно',
      storage_mismatch: 'хранилище отдало не то, что просили',
      aborted: 'скачивание оборвано',
    }
    for (const [reason, text] of Object.entries(expected)) {
      // Код ответа не важен: подпись зависит от причины (у обрыва скачивания в журнале код 200, у остальных — 4xx и 5xx).
      for (const status of [200, 409, 429, 503]) assert.equal(callReasonText({ status, reason }), text, `${reason} при ${status}`)
      assert.doesNotMatch(text, /\d|_/)
    }
    // Все причины, которые пишут маршруты выгрузки и охрана ключа, названы: новая причина без подписи — отказ теста.
    const SERVER = path.join(REPO, 'server', 'osp-api', 'src')
    const written = new Set()
    for (const file of [['routes', 'docReview.js'], ['lib', 'docReviewGuard.js']]) {
      const code = fs.readFileSync(path.join(SERVER, ...file), 'utf8')
      for (const m of code.matchAll(/reason: '([a-z_]+)'/g)) written.add(m[1])
    }
    assert.ok(written.has('aborted') && written.has('file_changed'), 'условие теста: причины из исходного текста найдены')
    for (const reason of written) assert.match(callReasonText({ status: 400, reason }), /[а-яё]/i, `нет подписи причины «${reason}»`)
    // Неизвестная причина не ломает журнал: код ответа решает, есть ли подпись.
    assert.equal(callReasonText({ status: 503, reason: 'новая_причина' }), 'ошибка сервера')
    assert.equal(callReasonText({ status: 200, reason: 'новая_причина' }), '')
  })

  it('подписи: дата, использование, причина отказа', () => {
    assert.equal(formatDate('2026-12-31'), '31.12.2026')
    assert.equal(formatDate(null), '—')
    assert.equal(usageText({ callsDay: 702 }), '702 за сутки')
    assert.equal(usageText({ callsDay: 0, lastUsedAt: null }), 'не использовался')
    assert.equal(callReasonText({ status: 403, reason: 'forbidden_resource' }), 'ресурс ключу не открыт')
    assert.equal(callReasonText({ status: 500, reason: '' }), 'ошибка сервера')
    assert.equal(callReasonText({ status: 200, reason: '' }), '')
  })

  it('адаптер: токен, тело запроса, ошибки сервера и «раздела нет»', async () => {
    const seen = []
    const respond = { status: 200, body: { resources: [], keys: [], today: '2026-10-29' }, type: 'application/json' }
    const fetchImpl = async (url, init) => {
      seen.push({ url, init })
      const text = typeof respond.body === 'string' ? respond.body : JSON.stringify(respond.body)
      return new Response(text, { status: respond.status, headers: { 'content-type': respond.type } })
    }
    const client = createApiKeysClient({ fetchImpl, getToken: async () => 'tok' })
    assert.deepEqual(await client.list(), respond.body)
    assert.equal(seen[0].url, '/api/admin/api-keys')
    assert.equal(seen[0].init.headers.authorization, 'Bearer tok')

    respond.body = { key: { id: 'k1' }, secret: 'osp_x' }
    await client.issue({ name: 'Отдел', scopes: ['kp'] })
    assert.equal(seen[1].init.method, 'POST')
    assert.deepEqual(JSON.parse(seen[1].init.body), { name: 'Отдел', scopes: ['kp'] })
    await client.revoke('k 1', '')
    assert.equal(seen[2].url, '/api/admin/api-keys/k%201/revoke')
    assert.deepEqual(JSON.parse(seen[2].init.body), {})
    respond.body = { calls: [], hasMore: false }
    await client.calls({ keyId: 'k1', errorsOnly: true, before: 55, limit: 100 })
    assert.equal(seen[3].url, '/api/admin/api-keys/calls?key=k1&errors=1&before=55&limit=100')

    Object.assign(respond, { status: 503, body: { error: 'Ключи API ещё не настроены', code: 'OSP_API_KEYS_MISSING' } })
    await assert.rejects(client.list(), (err) => err.message === 'Ключи API ещё не настроены' && err.code === 'OSP_API_KEYS_MISSING' && !err.unavailable)
    Object.assign(respond, { status: 200, body: '<!doctype html><title>ОСП</title>', type: 'text/html' })
    await assert.rejects(client.list(), (err) => err.unavailable === true, 'на /api отвечает страница сайта — раздела нет')
    Object.assign(respond, { status: 404, body: { error: 'Not found' }, type: 'application/json' })
    await assert.rejects(client.list(), (err) => err.unavailable === true)
    const offline = createApiKeysClient({ fetchImpl: async () => { throw new TypeError('Failed to fetch') } })
    await assert.rejects(offline.list(), (err) => err.unavailable === true && err.status === 0)
  })
})

const launch = browserLaunchOptions()

describe('Доступ к API: вкладка', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 300000 }, () => {
  let stand
  let browser

  before(async () => {
    stand = await startStand(REPO)
    browser = await chromium.launch({ ...launch, headless: true })
  })
  after(async () => {
    await browser?.close()
    await stand?.server.close()
  })

  async function open(query = '', viewport = { width: 1400, height: 900 }) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport })
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(stand.url).origin }).catch(() => {})
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    await page.goto(`${stand.url}?route=/stand/api-keys&latency=0${query}`)
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  const rowOf = (page, name) => page.locator('.ak-keys-table tbody tr', { hasText: name })
  const requests = (page) => page.evaluate(() => window.__apiKeys.requests)
  const clipboard = (page) => page.evaluate(() => navigator.clipboard.readText())

  it('список: права, срок, статус, использование; ключ из настроек сервера помечен', async () => {
    const { page, errors, close } = await open()
    try {
      await page.locator('.ak-keys-table tbody tr').first().waitFor({ timeout: 120000 })
      assert.equal(await page.locator('.ak-keys-table tbody tr').count(), 4)
      const tender = rowOf(page, 'Тендерный отдел')
      assert.deepEqual(await tender.locator('.ak-chip').allInnerTexts(), ['Расценки от подрядчиков (КП)', 'Договорные расценки (Larix)'])
      assert.match(await tender.locator('.ak-usage').innerText(), /702 за сутки[\s\S]*отказов: 3/)
      assert.equal((await tender.locator('.ak-status').innerText()).trim(), 'Действует')
      assert.match(await tender.locator('.ak-prefix').innerText(), /^osp_Ab12Cd34…$/)
      assert.match(await rowOf(page, 'Ключ из настроек сервера').locator('.ak-tag').innerText(), /из настроек сервера/)
      const docs = rowOf(page, 'ПК юриста ОСП')
      assert.deepEqual(await docs.locator('.ak-chip').allInnerTexts(), ['Заявки на проверку ДП/ДС: выгрузка'])
      assert.match(await docs.locator('.ak-usage').innerText(), /288 за сутки[\s\S]*отказов: 2/)
      const old = rowOf(page, 'Старый расчётчик')
      assert.equal((await old.locator('.ak-status').innerText()).trim(), 'Отозван')
      assert.match(await old.locator('.ak-status').getAttribute('title'), /Сотрудник уволился/)
      assert.equal(await old.getByRole('button', { name: /Отозвать/ }).count(), 0, 'отозванный не отзывается снова')
      assert.match(await page.locator('.ak-subtitle').innerText(), /Доступ к расценкам и отдельные ключи интеграций\. Действующих: 3 из 4/)
      const help = await page.locator('.ak-help').innerText()
      assert.match(help, /X-API-Key[\s\S]*\/api\/rates\/kp[\s\S]*один раз/)
      // Расценки — свой адрес проверки и пределы, выгрузка заявок — свои.
      assert.match(help, /проверка ключа — \S*\/api\/rates\/health\. Пределы на ключ: не чаще 60 запросов в минуту, до 2 запросов одновременно/)
      assert.match(help, /\/api\/doc-review\/v1\/me[\s\S]*\/api\/doc-review\/v1\/index[\s\S]*до 300 запросов в минуту, до 4 скачиваний одновременно/)
      // Подсказку можно скрыть — и она не возвращается после перезагрузки.
      await page.getByRole('button', { name: 'Скрыть подсказку' }).click()
      await page.reload()
      await page.locator('.ak-keys-table tbody tr').first().waitFor()
      assert.equal(await page.locator('.ak-help').count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('выпуск: проверка формы; ключ — один раз, окно закрывается только кнопкой; в запросе ключа нет', async () => {
    const { page, errors, close } = await open()
    try {
      await page.getByRole('button', { name: /Выпустить ключ/ }).click()
      const drawer = page.getByRole('dialog', { name: 'Выпустить ключ доступа' })
      await drawer.getByRole('button', { name: 'Выпустить ключ' }).click()
      assert.match(await drawer.getByRole('alert').innerText(), /Укажите название/)
      await drawer.getByLabel(/Название/).fill('Сметный отдел — расчёты')
      await drawer.getByRole('button', { name: 'Выпустить ключ' }).click()
      assert.match(await drawer.getByRole('alert').innerText(), /хотя бы одно право/)
      await drawer.getByLabel(/Расценки от подрядчиков/).check()
      await drawer.getByLabel(/Договорные расценки/).check()
      assert.equal(await drawer.locator('input[type="date"]').getAttribute('min'), '2026-10-29')
      await drawer.locator('input[type="date"]').fill('2027-03-31')
      await drawer.getByLabel('Примечание').fill('Иванов, доб. 300')
      await drawer.getByRole('button', { name: 'Выпустить ключ' }).click()

      const dialog = page.getByRole('dialog', { name: 'Ключ выпущен' })
      await dialog.waitFor()
      const secret = (await dialog.getByTestId('api-key-secret').innerText()).trim()
      assert.match(secret, /^osp_StandSecret1/)
      assert.match(await dialog.innerText(), /показывается один раз/)
      // Щелчок мимо окна его не закрывает.
      await page.mouse.click(5, 5)
      assert.equal(await dialog.isVisible(), true)
      await dialog.getByRole('button', { name: 'Скопировать ключ' }).click()
      await dialog.getByRole('button', { name: 'Ключ скопирован' }).waitFor()
      // Ключ расценок: проверка — /api/rates/health, пример — первый его раздел; адресов выгрузки нет.
      assert.match(await dialog.innerText(), /X-API-Key[\s\S]*\/api\/rates\/health/)
      assert.doesNotMatch(await dialog.innerText(), /doc-review|300 запросов/)
      await dialog.getByRole('button', { name: 'Скопировать пример запроса' }).click()
      await dialog.getByRole('button', { name: 'Пример скопирован' }).waitFor()
      assert.equal(await clipboard(page), `curl -H "X-API-Key: ${secret}" "${new URL(stand.url).origin}/api/rates/kp?limit=10"`)
      await dialog.getByRole('button', { name: 'Я сохранил ключ' }).click()
      await dialog.waitFor({ state: 'detached' })
      assert.ok(!(await page.content()).includes(secret), 'после закрытия ключа на странице нет')

      const fresh = page.locator('.ak-keys-table tbody tr').first()
      assert.match(await fresh.locator('.ak-name').innerText(), /Сметный отдел — расчёты/)
      assert.equal((await fresh.locator('.ak-prefix').innerText()).trim(), `${secret.slice(0, 12)}…`)
      assert.match(await fresh.innerText(), /до 31\.03\.2027/)
      const issue = (await requests(page)).find((r) => r.method === 'POST' && r.path === '/api/admin/api-keys')
      assert.deepEqual(issue.body, { name: 'Сметный отдел — расчёты', scopes: ['kp', 'larix'], expiresOn: '2027-03-31', note: 'Иванов, доб. 300' })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('EstiMat: новый отдельный ключ без расценок, подсказка и закрытая смена типа', async () => {
    const { page, errors, close } = await open()
    try {
      await page.getByRole('button', { name: /Выпустить ключ/ }).click()
      const drawer = page.getByRole('dialog', { name: 'Выпустить ключ доступа' })
      await drawer.getByLabel(/Название/).fill('Пилот EstiMat')
      const rate = drawer.getByLabel(/Расценки от подрядчиков/)
      const est = drawer.getByLabel(/Интеграция EstiMat/)
      await rate.check()
      assert.equal(await est.isDisabled(), true)
      await rate.uncheck()
      await est.check()
      for (const label of [/Расценки от подрядчиков/, /Расценки от снабжения/, /Договорные расценки/, /Заявки на проверку ДП\/ДС: выгрузка/]) {
        assert.equal(await drawer.getByLabel(label).isDisabled(), true)
      }
      await drawer.getByRole('button', { name: 'Выпустить ключ' }).click()
      const dialog = page.getByRole('dialog', { name: 'Ключ выпущен' })
      await dialog.waitFor()
      assert.match(await dialog.getByTestId('api-key-secret').innerText(), /^osp_est_/)
      assert.match(await dialog.innerText(), /Authorization: Bearer[\s\S]*\/api\/integration\/v1\/tenders/)
      assert.doesNotMatch(await dialog.innerText(), /\/api\/rates/)
      const issue = (await requests(page)).find((r) => r.method === 'POST' && r.path === '/api/admin/api-keys')
      assert.deepEqual(issue.body.scopes, ['estimat'])
      await dialog.getByRole('button', { name: 'Я сохранил ключ' }).click()
      await rowOf(page, 'Пилот EstiMat').getByRole('button', { name: /Изменить/ }).click()
      const own = page.getByRole('dialog', { name: 'Изменить ключ' })
      assert.equal(await own.getByLabel(/Интеграция EstiMat/).isChecked(), true)
      assert.equal(await own.getByLabel(/Интеграция EstiMat/).isDisabled(), true)
      assert.equal(await own.getByLabel(/Расценки от подрядчиков/).isDisabled(), true)
      await own.getByLabel('Примечание').fill('Отдельная учётка интеграции')
      await own.getByRole('button', { name: 'Сохранить' }).click()
      await own.waitFor({ state: 'detached' })
      assert.deepEqual((await requests(page)).find((r) => r.path === '/api/admin/api-keys/k-new-1').body,
        { note: 'Отдельная учётка интеграции' })
      await rowOf(page, 'Тендерный отдел').first().getByRole('button', { name: /Изменить: Тендерный отдел$/ }).click()
      const old = page.getByRole('dialog', { name: 'Изменить ключ' })
      assert.equal(await old.getByLabel(/Интеграция EstiMat/).isDisabled(), true)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('выгрузка заявок: отдельный ключ без расценок, свой адрес проверки, пример и пределы; смена типа закрыта', async () => {
    const { page, errors, close } = await open()
    try {
      await page.getByRole('button', { name: /Выпустить ключ/ }).click()
      const drawer = page.getByRole('dialog', { name: 'Выпустить ключ доступа' })
      const docs = drawer.getByLabel(/Заявки на проверку ДП\/ДС: выгрузка/)
      const rate = drawer.getByLabel(/Расценки от подрядчиков/)
      const est = drawer.getByLabel(/Интеграция EstiMat/)
      await rate.check()
      assert.equal(await docs.isDisabled(), true, 'с расценками выгрузка не сочетается')
      await rate.uncheck()
      await docs.check()
      for (const label of [/Расценки от подрядчиков/, /Расценки от снабжения/, /Договорные расценки/, /Интеграция EstiMat/]) {
        assert.equal(await drawer.getByLabel(label).isDisabled(), true)
      }
      assert.equal(await est.isChecked(), false)
      assert.match(await drawer.getByLabel(/Название/).getAttribute('placeholder'), /ПК юриста ОСП/)
      assert.match(await drawer.locator('.ak-scopes').innerText(), /один ключ на одну установку/)
      await drawer.getByLabel(/Название/).fill('ПК юриста ОСП, к. 306')
      await drawer.getByRole('button', { name: 'Выпустить ключ' }).click()

      const dialog = page.getByRole('dialog', { name: 'Ключ выпущен' })
      await dialog.waitFor()
      const secret = (await dialog.getByTestId('api-key-secret').innerText()).trim()
      assert.match(secret, /^osp_StandSecret/)
      const origin = new URL(stand.url).origin
      const text = await dialog.innerText()
      assert.match(text, /X-API-Key/)
      assert.ok(text.includes(`${origin}/api/doc-review/v1/me`), 'проверка ключа — /me')
      assert.ok(text.includes(`${origin}/api/doc-review/v1/index`), 'пример запроса — /index')
      assert.match(text, /до 300 запросов в минуту, до 4 скачиваний одновременно/)
      assert.doesNotMatch(text, /\/api\/rates|60 запросов|Authorization: Bearer/)
      await dialog.getByRole('button', { name: 'Скопировать пример запроса' }).click()
      await dialog.getByRole('button', { name: 'Пример скопирован' }).waitFor()
      // В буфер уходит заполнитель, а не настоящий ключ.
      assert.equal(await clipboard(page), `curl -H "X-API-Key: <ключ>" "${origin}/api/doc-review/v1/index"`)
      assert.ok(!(await clipboard(page)).includes(secret))
      const issue = (await requests(page)).find((r) => r.method === 'POST' && r.path === '/api/admin/api-keys')
      assert.deepEqual(issue.body.scopes, ['doc_review'])
      await dialog.getByRole('button', { name: 'Я сохранил ключ' }).click()
      await dialog.waitFor({ state: 'detached' })

      const fresh = rowOf(page, 'ПК юриста ОСП, к. 306')
      assert.deepEqual(await fresh.locator('.ak-chip').allInnerTexts(), ['Заявки на проверку ДП/ДС: выгрузка'])
      await fresh.getByRole('button', { name: /Изменить/ }).click()
      const own = page.getByRole('dialog', { name: 'Изменить ключ' })
      assert.equal(await own.getByLabel(/Заявки на проверку ДП\/ДС: выгрузка/).isChecked(), true)
      for (const label of [/Заявки на проверку ДП\/ДС: выгрузка/, /Расценки от подрядчиков/, /Договорные расценки/, /Интеграция EstiMat/]) {
        assert.equal(await own.getByLabel(label).isDisabled(), true, String(label))
      }
      await own.getByLabel('Примечание').fill('Кабинет 306')
      await own.getByRole('button', { name: 'Сохранить' }).click()
      await own.waitFor({ state: 'detached' })
      assert.deepEqual((await requests(page)).find((r) => r.path === '/api/admin/api-keys/k-new-1').body, { note: 'Кабинет 306' })
      // У ключа расценок тип тоже закрыт: выгрузка в его правах недоступна.
      await rowOf(page, 'Тендерный отдел').first().getByRole('button', { name: /Изменить: Тендерный отдел$/ }).click()
      const old = page.getByRole('dialog', { name: 'Изменить ключ' })
      assert.equal(await old.getByLabel(/Заявки на проверку ДП\/ДС: выгрузка/).isDisabled(), true)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('правка: у ключа из настроек сервера права и срок закрыты; уходят только изменённые поля', async () => {
    const { page, errors, close } = await open()
    try {
      await rowOf(page, 'Ключ из настроек сервера').getByRole('button', { name: /Изменить/ }).click()
      const drawer = page.getByRole('dialog', { name: 'Изменить ключ' })
      for (const label of [/Расценки от подрядчиков/, /Расценки от снабжения/, /Договорные расценки/]) assert.equal(await drawer.getByLabel(label).isDisabled(), true)
      assert.equal(await drawer.locator('input[type="date"]').isDisabled(), true)
      assert.match(await drawer.locator('.ak-locked').innerText(), /RATES_API_KEYS/)
      await drawer.getByLabel(/Название/).fill('Тендерный отдел (прежний ключ)')
      await drawer.getByRole('button', { name: 'Сохранить' }).click()
      await drawer.waitFor({ state: 'detached' })
      await rowOf(page, 'Тендерный отдел (прежний ключ)').waitFor()
      const upd = (await requests(page)).find((r) => r.path === '/api/admin/api-keys/k-env')
      assert.deepEqual(upd.body, { name: 'Тендерный отдел (прежний ключ)' })
      await page.locator('.admin-toast', { hasText: 'Ключ сохранён' }).waitFor()

      // Выпущенный в портале: права меняются.
      await rowOf(page, 'Тендерный отдел').first().getByRole('button', { name: /Изменить: Тендерный отдел$/ }).click()
      const own = page.getByRole('dialog', { name: 'Изменить ключ' })
      await own.getByLabel(/Расценки от снабжения/).check()
      await own.getByRole('button', { name: 'Сохранить' }).click()
      await own.waitFor({ state: 'detached' })
      const scopes = (await requests(page)).find((r) => r.path === '/api/admin/api-keys/k-tender').body
      assert.deepEqual(scopes, { scopes: ['kp', 'larix', 'supply'] })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('отзыв с причиной, удаление; журнал вызовов по ключу, «только отказы», «Показать ещё»', async () => {
    const { page, errors, close } = await open()
    try {
      // Вызовы программы выгрузки: подписи методов и причины отказов по пределам — без чисел расценок.
      await rowOf(page, 'ПК юриста ОСП').getByRole('button', { name: /Журнал вызовов/ }).click()
      await page.locator('.ak-calls-table tbody tr').first().waitFor()
      const journal = await page.locator('.ak-calls-table tbody tr').evaluateAll((trs) => trs.map((tr) => [
        tr.querySelectorAll('td')[2].innerText.trim(), tr.querySelector('.ak-code').innerText.trim(), tr.querySelector('.ak-reason')?.innerText.trim() ?? '']))
      assert.deepEqual(journal, [
        ['выгрузка: индекс', '429', 'превышен предел частоты запросов'],
        ['выгрузка: файл', '429', 'превышен предел одновременных запросов'],
        ['выгрузка: файл', '200', ''],
        ['выгрузка: запись реестра', '200', ''],
        ['выгрузка: заявка', '200', ''],
        ['выгрузка: индекс', '200', ''],
        ['выгрузка: проверка ключа', '200', ''],
      ])
      await page.getByRole('tab', { name: /Ключи/ }).click()

      // Журнал ключа — кнопкой в строке.
      await rowOf(page, 'Тендерный отдел').getByRole('button', { name: /Журнал вызовов/ }).click()
      await page.locator('.ak-calls-table tbody tr').first().waitFor()
      assert.equal(await page.getByLabel('Ключ', { exact: true }).inputValue(), 'k-tender')
      assert.equal(await page.locator('.ak-calls-table tbody tr').count(), 100)
      await page.getByRole('button', { name: 'Показать ещё' }).click()
      await page.waitForFunction(() => document.querySelectorAll('.ak-calls-table tbody tr').length === 130)
      assert.equal(await page.getByRole('button', { name: 'Показать ещё' }).count(), 0)
      await page.getByLabel('Только отказы и ошибки').check()
      await page.waitForFunction(() => document.querySelectorAll('.ak-calls-table tbody tr').length === 13)
      assert.match(await page.locator('.ak-calls-table tbody tr').first().innerText(), /403[\s\S]*ресурс ключу не открыт/)
      await page.getByLabel('Ключ', { exact: true }).selectOption('')
      await page.locator('.ak-calls-table tbody tr', { hasText: 'Старый расчётчик' }).waitFor()
      assert.match(await page.locator('.ak-calls-table tbody tr', { hasText: 'Старый расчётчик' }).innerText(), /401[\s\S]*ключ отозван/)

      await page.getByRole('tab', { name: /Ключи/ }).click()
      await rowOf(page, 'Тендерный отдел').getByRole('button', { name: /Отозвать/ }).click()
      const confirm = page.getByRole('dialog', { name: 'Отозвать ключ' })
      await confirm.getByLabel('Причина').fill('Ключ попал в общий чат')
      await confirm.getByRole('button', { name: 'Отозвать' }).click()
      await confirm.waitFor({ state: 'detached' })
      assert.equal((await rowOf(page, 'Тендерный отдел').locator('.ak-status').innerText()).trim(), 'Отозван')
      assert.deepEqual((await requests(page)).find((r) => r.path === '/api/admin/api-keys/k-tender/revoke').body, { reason: 'Ключ попал в общий чат' })

      await rowOf(page, 'Старый расчётчик').getByRole('button', { name: /Удалить/ }).click()
      const del = page.getByRole('dialog', { name: 'Удалить ключ' })
      await del.getByRole('button', { name: 'Удалить' }).click()
      await del.waitFor({ state: 'detached' })
      await page.waitForFunction(() => ![...document.querySelectorAll('.ak-keys-table tbody tr')].some((tr) => tr.innerText.includes('Старый расчётчик')))
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('раздела у сервера нет — подсказка; телефон — без прокрутки страницы вбок', async () => {
    const missing = await open('&apiKeys=missing')
    try {
      await missing.page.locator('.ak-unavailable').waitFor({ timeout: 120000 })
      assert.match(await missing.page.locator('.ak-unavailable').innerText(), /tender\.su10\.ru/)
      assert.deepEqual(missing.errors, [])
    } finally {
      await missing.close()
    }

    const phone = await open('&apiKeysMany=5', { width: 390, height: 800 })
    try {
      await phone.page.locator('.ak-keys-table tbody tr').first().waitFor({ timeout: 120000 })
      const { scroll, inner, tableScrolls } = await phone.page.evaluate(() => {
        const wrap = document.querySelector('.ak-table-wrap')
        return { scroll: document.documentElement.scrollWidth, inner: window.innerWidth, tableScrolls: wrap.scrollWidth > wrap.clientWidth }
      })
      assert.ok(scroll <= inner, `страница шире окна: ${scroll} > ${inner}`)
      assert.ok(tableScrolls, 'таблица прокручивается в своём блоке')
      await phone.page.getByRole('button', { name: /Выпустить ключ/ }).click()
      const box = await phone.page.getByRole('dialog', { name: 'Выпустить ключ доступа' }).boundingBox()
      // Chromium иногда возвращает ширину 390.000004 во время анимации. Допуск
      // меньше сотой пикселя не скрывает даже однопиксельное переполнение.
      assert.ok(box.width <= 390.01, `окно выпуска помещается в экран: ${box.width} px`)
      assert.deepEqual(phone.errors, [])
    } finally {
      await phone.close()
    }
  })
})
