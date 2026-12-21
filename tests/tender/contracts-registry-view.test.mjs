// «Реестр по договорам» (/contracts/registry): вид реестра на время вкладки — возврат из карточки договора (21.12.2026, решение владельца).
// Работа по ДС идёт в карточке, поэтому реестр часто монтируется заново («←» карточки, «Назад» браузера); без сохранения поиск, фильтры,
// вкладка статуса, отдел, страница, сортировка и раскрытые договоры сбрасывались.
//   • вид лежит в sessionStorage вкладки (ключ contracts-registry-view; разбор — src/utils/contractRegistryView.js, tests/contracts/
//     registry-view.test.mjs) и восстанавливается при открытии: «←» карточки (ссылки реестра несут state.fromRegistry → navigate(-1)),
//     «Назад» браузера и «←» после прямого перехода в карточку (открывается реестр, вид — из хранилища) возвращают реестр как был;
//   • «Открыть в реестре» (?id=) важнее сохранённого вида: реестр открыт чистым, виден документ; новая вкладка — чистый реестр;
//   • битое или устаревшее содержимое ключа не ломает страницу: поля заменяются по одному, исчезнувшие объект, контрагент и юрист из
//     фильтров уходят;
//   • сортировка по скрытому столбцу («Статус», «Принят в работу» — в компактном виде и в узком месте) невидима — возвращается
//     сортировка по умолчанию.
// Стенд: contracts=30 (20 договоров, у каждого третьего — ДС), realCard=1 — /contracts/<id> открывает настоящую карточку.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const BASE = 'route=/contracts/registry&contracts=30&contractsDivision=1&contractsLawyers=1&latency=0&realCard=1'
const ROWS = '.contracts-table tbody tr.contract-row'
const KEY = 'contracts-registry-view'

describe('Договоры и ДС: вид реестра переживает возврат из карточки', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 900000 }, () => {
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

  // stored — что лежит в sessionStorage вкладки до загрузки страницы (строка; без неё хранилище пусто).
  const open = async ({ route = null, stored = null, viewport = { width: 1600, height: 1000 }, compact = true, wait = ROWS } = {}) => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource|счётчики номеров/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', (d) => d.accept())
    await page.addInitScript(({ stored, key, compact }) => {
      // Заготовка вида — один раз, при первой загрузке: обновление страницы и переходы её не затирают.
      if (stored != null && !sessionStorage.getItem('__seeded')) { sessionStorage.setItem(key, stored); sessionStorage.setItem('__seeded', '1') }
      try { localStorage.setItem('contracts-compact', compact ? '1' : '0') } catch { /* нет */ }
    }, { stored, key: KEY, compact })
    const url = route ? BASE.replace('route=/contracts/registry', `route=${encodeURIComponent(route)}`) : BASE
    await page.goto(`${stand.url}?${url}`)
    await page.locator(wait).first().waitFor({ timeout: 120000 })
    return { page, errors, context, close: () => context.close().catch(() => {}) }
  }
  // Всё, что входит в вид, как его видит человек.
  const snapshot = (page) => page.evaluate(() => ({
    search: document.querySelector('.cr-search').value,
    status: [...document.querySelectorAll('.cr-status-chip[aria-pressed="true"]')].map((b) => b.dataset.tab),
    dept: document.querySelector('.registry-dept .fdrop-trigger').innerText.replace(/[▾▴]/g, '').trim(),
    filters: [...document.querySelectorAll('.cr-toolbar .fdrop-trigger')].map((b) => b.innerText.replace(/\s+/g, ' ').trim()),
    sorted: [...document.querySelectorAll('.contracts-table thead th.th-sorted')].map((th) => `${th.innerText.replace(/\s+/g, ' ').replace(/[▲▼⇅]/g, '').trim()}${th.innerText.includes('▼') ? ' ▼' : ' ▲'}`),
    pageOf: document.querySelector('.rp-page')?.innerText.trim() ?? null,
    pageSize: document.querySelector('.rp-size select')?.value ?? null,
    rows: [...document.querySelectorAll('.contracts-table tbody tr.contract-row')].map((r) => r.dataset.docRow),
    expanded: [...document.querySelectorAll('.contracts-table tbody tr.contract-row.is-expanded')].map((r) => r.dataset.docRow),
  }))
  const stored = (page) => page.evaluate((k) => sessionStorage.getItem(k), KEY)
  const historyIdx = (page) => page.evaluate(() => window.__historyIdx)
  const waitCard = (page) => page.locator('.contract-detail .contract-tabs').waitFor({ timeout: 60000 })
  const waitRegistry = (page) => page.locator(ROWS).first().waitFor({ timeout: 60000 })

  // Вид: поиск, вкладка статуса, отдел, объекты, сортировка «Сумма» по убыванию, по 10 на странице, страница 2, раскрытый договор.
  const arrange = async (page) => {
    await page.locator('.cr-search').fill('Подрядчик')
    await page.locator('.cr-status-chip[data-tab="in_work"]').click()
    await page.locator('.registry-header .registry-dept .fdrop-trigger').click()
    await page.locator('.fdrop-panel .fdrop-option', { hasText: /^ОС$/ }).click()
    await page.locator('.cr-toolbar .fdrop-trigger').first().click()
    await page.locator('.fdrop-panel .fdrop-option', { hasText: 'Нурлы' }).click()
    await page.locator('.fdrop-panel .fdrop-option', { hasText: 'Северный' }).click()
    await page.keyboard.press('Escape')
    const amount = page.locator('.contracts-table thead th.th-col-amount')
    await amount.click()
    await amount.click()
    await page.locator('.rp-size select').selectOption('10')
    await page.locator('.rp-btn[title="Вперёд"]').click()
    await page.locator('.rp-page', { hasText: 'Стр. 2 из 2' }).waitFor()
    // На второй странице — договор с ДС: раскрыть его.
    const withDs = page.locator(ROWS, { has: page.locator('.ds-toggle') }).first()
    await withDs.locator('.ds-toggle').click()
    await page.locator('.contracts-table tbody tr.contract-expanded-row .ce2-ds').first().waitFor()
  }

  it('«←» карточки и «Назад» браузера возвращают реестр как был: поиск, фильтры, статус, отдел, сортировка, страница, размер страницы, раскрытый договор', async () => {
    const { page, errors, close } = await open()
    try {
      await arrange(page)
      const before = await snapshot(page)
      assert.deepEqual(before.status, ['in_work'])
      assert.equal(before.search, 'Подрядчик')
      assert.equal(before.dept, 'ОС')
      assert.match(before.pageOf, /Стр\. 2 из 2/)
      assert.equal(before.pageSize, '10')
      assert.deepEqual(before.sorted, ['Сумма ▼'])
      assert.equal(before.rows.length, 10)
      assert.equal(before.expanded.length, 1)
      const open1 = before.expanded[0]
      assert.match(before.filters[0], /Нурлы|Северный|2/, `фильтр объектов: ${before.filters[0]}`)

      // «Открыть» у ДС — карточка ДС; «←» — на запись истории назад (POP), реестр восстановлен целиком.
      const idxBefore = await historyIdx(page)
      await page.locator('.contracts-table tbody tr.contract-expanded-row a.ce2-ds-open').first().click()
      await waitCard(page)
      assert.equal(await historyIdx(page), idxBefore + 1)
      await page.locator('.cd-back').click()
      await waitRegistry(page)
      assert.equal(await historyIdx(page), idxBefore + 1, '«←» после перехода из реестра — шаг назад по истории, а не новая запись')
      assert.deepEqual(await snapshot(page), before, '«←»: вид реестра на месте')
      assert.equal(before.expanded[0], open1)

      // То же — «Назад» браузера (в стенде — window.__navigate(-1)) после перехода по номеру договора.
      await page.locator(ROWS).first().locator('a.contract-ds-link').click()
      await waitCard(page)
      await page.evaluate(() => window.__navigate(-1))
      await waitRegistry(page)
      assert.deepEqual(await snapshot(page), before, '«Назад» браузера: вид реестра на месте')

      // Телефонной карточки здесь нет (ниже — отдельный подтест); обновление страницы во вкладке вид тоже сохраняет.
      await page.reload()
      await waitRegistry(page)
      assert.deepEqual(await snapshot(page), before, 'обновление страницы в той же вкладке')

      // Прямой переход в карточку (без state): «←» открывает реестр заново — вид берётся из хранилища вкладки.
      await page.evaluate(() => window.__navigate('/contracts/ctr-5'))
      await waitCard(page)
      const idxCard = await historyIdx(page)
      await page.locator('.cd-back').click()
      await waitRegistry(page)
      assert.equal(await historyIdx(page), idxCard + 1, 'без state «←» — переход вперёд к реестру')
      assert.deepEqual(await snapshot(page), before, 'вид из sessionStorage')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Открыть в реестре» (?id=) важнее сохранённого вида: реестр чистый, виден документ; сохранённый вид после этого — этот', async () => {
    const { page, errors, close } = await open()
    try {
      await arrange(page)
      assert.match(await stored(page), /"searchText":"Подрядчик"/)
      // Из карточки — по ссылке «Открыть в реестре» из заявки: реестр монтируется с ?id=; ДС ctr-6 (ID 6) — под договором ctr-5.
      await page.evaluate(() => window.__navigate('/contracts/ctr-5'))
      await waitCard(page)
      await page.evaluate(() => window.__navigate('/contracts/registry?id=6'))
      await page.locator('.cr-focus-chip').waitFor({ timeout: 60000 })
      assert.equal((await page.locator('.cr-focus-chip').innerText()).replace('×', '').trim(), 'ДС ID 6')
      const view = await snapshot(page)
      assert.equal(view.search, '', 'поиск сохранённого вида не применён')
      assert.deepEqual(view.status, [])
      assert.equal(view.dept, 'ОС и ГО')
      assert.deepEqual(view.sorted, ['Объект ▲'], 'сортировка по умолчанию, а не «Сумма ▼»')
      assert.equal(view.pageSize, '100', 'размер страницы по умолчанию')
      assert.deepEqual(view.rows, ['ctr-5'], 'строка — договор этого ДС')
      assert.deepEqual(view.expanded, ['ctr-5'])
      assert.equal(await page.locator('.ce2-ds.is-hit .ce2-ds-num').innerText(), '№ 6/26')
      assert.deepEqual(errors, [])
    } finally { await close() }

    // Хранилище уже с видом, а адрес — прямой заход с ?id=: тот же результат (сохранённое не мешает и не применяется).
    const direct = await open({ route: '/contracts/registry?id=6', stored: JSON.stringify({ v: 1, searchText: 'нет такого', activeTab: 'deleted', dept: 'warranty_service', page: 4, pageSize: 10, sortKey: 'amount', sortDir: 'desc', rowToggled: ['ctr-1'] }) })
    try {
      const { page } = direct
      await page.locator('.cr-focus-chip').waitFor({ timeout: 60000 })
      const view = await snapshot(page)
      assert.deepEqual([view.search, view.status, view.dept, view.sorted, view.pageSize, view.rows], ['', [], 'ОС и ГО', ['Объект ▲'], '100', ['ctr-5']])
      assert.deepEqual(direct.errors, [])
    } finally { await direct.close() }
  })

  it('новая вкладка — чистый реестр; обновление в этой же вкладке вид сохраняет', async () => {
    const first = await open()
    try {
      await arrange(first.page)
      const mine = await snapshot(first.page)
      // Новая вкладка — свой sessionStorage: чистый реестр (те же адрес и стенд).
      const second = await open()
      try {
        const clean = await snapshot(second.page)
        assert.equal(clean.search, '')
        assert.deepEqual(clean.status, [])
        assert.equal(clean.dept, 'ОС и ГО')
        assert.deepEqual(clean.sorted, ['Объект ▲'])
        assert.equal(clean.pageSize, '100')
        assert.match(clean.pageOf, /Стр\. 1 из 1/)
        assert.equal(clean.rows.length, 20)
        assert.deepEqual(clean.expanded, [])
        assert.deepEqual(second.errors, [])
      } finally { await second.close() }
      // Первая вкладка не затронута.
      assert.deepEqual(await snapshot(first.page), mine)
    } finally { await first.close() }
  })

  it('битый или устаревший вид не ломает страницу: JSON не разобрался — чистый реестр; неизвестные ключи и неверные типы — по полям; исчезнувшие объект, контрагент и юрист — из фильтров', async () => {
    for (const bad of ['{битый', 'null', '[]', '{"v":99}', '"строка"']) {
      const { page, errors, close } = await open({ stored: bad })
      try {
        const view = await snapshot(page)
        assert.deepEqual([view.search, view.status, view.dept, view.pageSize, view.rows.length], ['', [], 'ОС и ГО', '100', 20], bad)
        // Работает и сохраняет: следующий вид записан правильным JSON.
        await page.locator('.cr-search').fill('1/26')
        await page.waitForFunction((k) => { try { return JSON.parse(sessionStorage.getItem(k)).searchText === '1/26' } catch { return false } }, KEY)
        assert.deepEqual(errors, [], bad)
      } finally { await close() }
    }

    const stale = JSON.stringify({
      v: 1, searchText: 'Подрядчик', filterObjectIds: ['obj-удалён', 'obj-2'], filterCounterpartyIds: ['cp-нет', 7, null], filterLawyerId: 'user-нет',
      filterDivisions: ['нет-такого'], activeTab: 'в-космос', dept: 'main_construction', page: 'три', pageSize: 17, sortKey: 'lawyer', sortDir: 'вбок',
      rowToggled: ['ctr-нет', 7], unknown: { a: 1 },
    })
    const { page, errors, close } = await open({ stored: stale })
    try {
      // Поле по полю: поиск, отдел, подразделение — на месте; объект «Нурлы» (obj-2) остался, удалённый и чужой контрагент, юрист — ушли;
      // неверные вкладка, страница, размер, сортировка — по умолчанию.
      await page.waitForFunction(() => document.querySelectorAll('.contracts-table tbody tr.contract-row').length === 10)
      const view = await snapshot(page)
      assert.equal(view.search, 'Подрядчик')
      assert.equal(view.dept, 'ОС')
      assert.deepEqual(view.status, [])
      assert.equal(view.pageSize, '100')
      assert.deepEqual(view.sorted, ['Объект ▲'])
      assert.match(view.pageOf, /Стр\. 1 из 1/)
      assert.deepEqual(view.expanded, [])
      assert.equal(view.filters.some((t) => /Все объекты/.test(t)), false, 'фильтр по объекту «Нурлы» действует')
      assert.equal(view.filters.some((t) => /Все контрагенты/.test(t)), true, 'исчезнувший контрагент из фильтра ушёл')
      assert.equal(view.filters.some((t) => /Все юристы/.test(t)), true, 'исчезнувший юрист из фильтра ушёл')
      await page.waitForFunction((k) => { const v = JSON.parse(sessionStorage.getItem(k)); return v.filterObjectIds.length === 1 && v.filterCounterpartyIds.length === 0 && v.filterLawyerId === '' }, KEY)
      const saved = JSON.parse(await stored(page))
      assert.deepEqual([saved.filterObjectIds, saved.filterDivisions, saved.sortKey, saved.pageSize, 'unknown' in saved], [['obj-2'], [], 'object', 100, false])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('сортировка по скрытому столбцу невидима и сбрасывается: «Компактный вид», узкое место, восстановленный вид', async () => {
    // Восстановленный вид указывает на «Статус», а компактный вид его убирает — сортировка по умолчанию.
    const restored = await open({ stored: JSON.stringify({ v: 1, sortKey: 'status', sortDir: 'desc' }) })
    try {
      assert.deepEqual((await snapshot(restored.page)).sorted, ['Объект ▲'])
      await restored.page.waitForFunction((k) => JSON.parse(sessionStorage.getItem(k)).sortKey === 'object', KEY)
      assert.deepEqual(restored.errors, [])
    } finally { await restored.close() }

    // Вид без «Компактного»: сортировка по «Статусу», затем «Принят в работу»; переключатель убирает оба столбца — порядок по умолчанию.
    const { page, errors, close } = await open({ compact: false })
    try {
      const sw = page.locator('.cr-header-actions [role="switch"]')
      await page.locator('.contracts-table thead th.th-col-status').click()
      assert.deepEqual((await snapshot(page)).sorted, ['Статус ▲'])
      await sw.click()
      await page.locator('.contracts-table.is-compact').waitFor()
      assert.deepEqual((await snapshot(page)).sorted, ['Объект ▲'], 'компактный вид убрал «Статус» — сортировка по умолчанию')
      assert.equal(await page.locator('.contracts-table thead th.th-col-status').count(), 0)
      await sw.click()
      await page.locator('.contracts-table:not(.is-compact)').waitFor()
      assert.deepEqual((await snapshot(page)).sorted, ['Объект ▲'], 'обратно сортировка сама не возвращается')

      // «Принят в работу» убирает узкое место (< 1240): сортировка по нему тоже сбрасывается.
      await page.locator('.contracts-table thead th.th-col-accepted').click()
      assert.match((await snapshot(page)).sorted[0], /^Принят в работу ▲$/)
      await page.setViewportSize({ width: 1000, height: 900 })
      await page.locator('.contracts-table.is-narrow').waitFor()
      assert.deepEqual((await snapshot(page)).sorted, ['Объект ▲'], 'узкое место убрало «Принят в работу»')
      // «Статус» в узком месте остаётся — сортировка по нему сохраняется.
      await page.locator('.contracts-table thead th.th-col-status').click()
      assert.deepEqual((await snapshot(page)).sorted, ['Статус ▲'])
      await page.setViewportSize({ width: 1600, height: 1000 })
      await page.locator('.contracts-table:not(.is-narrow)').waitFor()
      assert.deepEqual((await snapshot(page)).sorted, ['Статус ▲'])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('телефон 390: карточки реестра ведут в договор со state «из реестра»; «Назад» возвращает вид (поиск, статус, страница)', async () => {
    const { page, errors, close } = await open({ viewport: { width: 390, height: 800 }, wait: '.mcard' })
    try {
      await page.locator('.mcard').first().waitFor()
      await page.locator('.cr-search').fill('1')
      await page.locator('.cr-status-chip[data-tab="in_work"]').click()
      const before = await page.evaluate(() => ({ search: document.querySelector('.cr-search').value, cards: [...document.querySelectorAll('.mcard')].map((c) => c.dataset.docRow), pressed: document.querySelector('.cr-status-chip[aria-pressed="true"]')?.dataset.tab }))
      assert.ok(before.cards.length > 0)
      const idx = await historyIdx(page)
      await page.locator('.mcard').first().click()
      await waitCard(page)
      await page.locator('.cd-back').click()
      await page.locator('.mcard').first().waitFor()
      assert.equal(await historyIdx(page), idx + 1, 'шаг назад, а не новая запись')
      assert.deepEqual(await page.evaluate(() => ({ search: document.querySelector('.cr-search').value, cards: [...document.querySelectorAll('.mcard')].map((c) => c.dataset.docRow), pressed: document.querySelector('.cr-status-chip[aria-pressed="true"]')?.dataset.tab })), before)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
