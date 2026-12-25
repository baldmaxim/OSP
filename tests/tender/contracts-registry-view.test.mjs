// «Реестр по договорам» (/contracts/registry): вид реестра на время вкладки (решения владельца 21.12.2026).
// Работа по ДС идёт в карточке, поэтому реестр часто монтируется заново («←» карточки, «Назад» браузера); без сохранения поиск, фильтры,
// статус, отдел, страница, сортировка и раскрытые договоры сбрасывались.
//   • вид лежит в sessionStorage вкладки, под записью истории (разбор и правила — src/utils/contractRegistryView.js, tests/contracts/
//     registry-view.test.mjs): «←» карточки (ссылки реестра несут state.fromRegistry, ссылки внутри карточек передают его дальше с глубиной → navigate(-глубина)), «Назад» браузера и обновление
//     страницы (F5) возвращают реестр как был, в том числе отбор одного документа («Открыть в реестре»);
//   • вход из меню, хаба и ссылок (в том числе «←» карточки без fromRegistry), новая вкладка и «Открыть в реестре» (?id=) — чистый реестр
//     (решения 24.11 и 11.11: «ОС и ГО», все статусы); вход новой записью вид прежней не затирает: «Назад» к ней его возвращает;
//   • другой пользователь и просмотр «как роль» в той же вкладке чужого вида не получают;
//   • битое или устаревшее содержимое не ломает страницу: поля заменяются по одному, исчезнувшие объект, контрагент, юрист и документ из
//     вида уходят; сотруднику объекта объекты отсеиваются по его охвату;
//   • сортировка по скрытому столбцу («Статус», «Принят в работу» — в компактном виде и в узком месте) невидима — возвращается
//     сортировка по умолчанию.
// Стенд: contracts=30 (20 договоров, у каждого третьего — ДС), realCard=1 — /contracts/<id> открывает настоящую карточку. Стенд открывается
// по /index.html, а решение об F5 зависит от адреса документа при загрузке, поэтому адрес подменяется (lib/doc-load-stub.mjs): настоящим
// остаётся тип загрузки (page.reload() — reload, page.goto — navigate).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import { stubDocumentPath } from './lib/doc-load-stub.mjs'

const launch = browserLaunchOptions()
const BASE = 'route=/contracts/registry&contracts=30&contractsDivision=1&contractsLawyers=1&latency=0&realCard=1'
const ROWS = '.contracts-table tbody tr.contract-row'
const KEY = 'contracts-registry-view:user-1:own'
const SITE = 'asRole=construction_manager&asUser=boss-1&asName=Строев%20Борис%20Иванович&noEdit=contracts,doc_check_requests,admin&scope=obj-2'

describe('Договоры и ДС: вид реестра переживает возврат из карточки и обновление страницы', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 1200000 }, () => {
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

  // route — начальный адрес стенда; query — дополнительные параметры; docPath — адрес «документа» при загрузке (подмена, см. шапку);
  // store — что положить в sessionStorage до обновления страницы (объект целиком — хранилище ключа; строка — как есть): страница
  // открывается, значение кладётся, страница обновляется (reload) — так вид восстанавливается по правилу F5.
  const open = async ({ route = null, query = '', stored = null, userId = 'user-1', viewport = { width: 1600, height: 1000 }, compact = true, wait = ROWS, docPath = '/contracts/registry' } = {}) => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource|счётчики номеров/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', (d) => d.accept())
    await page.addInitScript(stubDocumentPath, docPath)
    await page.addInitScript((c) => { try { localStorage.setItem('contracts-compact', c ? '1' : '0') } catch { /* нет */ } }, compact)
    const url = `${route ? BASE.replace('route=/contracts/registry', `route=${encodeURIComponent(route)}`) : BASE}${query ? `&${query}` : ''}`
    await page.goto(`${stand.url}?${url}`)
    await page.locator(wait).first().waitFor({ timeout: 120000 })
    if (stored != null) {
      await page.evaluate(({ key, value }) => sessionStorage.setItem(key, value), { key: `contracts-registry-view:${userId}:own`, value: typeof stored === 'string' ? stored : JSON.stringify(stored) })
      await page.reload()
      await page.locator(wait).first().waitFor({ timeout: 120000 })
    }
    return { page, errors, context, close: () => context.close().catch(() => {}) }
  }
  // Хранилище вида, где вид — запись начальной записи истории (ключ default), как у страницы, открытой с нуля.
  const storeOf = (view) => ({ v: 2, order: ['default'], entries: { default: { v: 1, ...view } } })
  // Всё, что входит в вид, как его видит человек.
  const snapshot = (page) => page.evaluate(() => ({
    search: document.querySelector('.cr-search').value,
    status: [...document.querySelectorAll('.cr-status-chip[aria-pressed="true"]')].map((b) => b.dataset.tab),
    dept: document.querySelector('.registry-dept .fdrop-trigger').innerText.replace(/[▾▴]/g, '').trim(),
    filters: [...document.querySelectorAll('.cr-toolbar .fdrop-trigger')].map((b) => b.innerText.replace(/\s+/g, ' ').trim()),
    focus: document.querySelector('.cr-focus-chip')?.innerText.replace('×', '').trim() ?? null,
    sorted: [...document.querySelectorAll('.contracts-table thead th.th-sorted')].map((th) => `${th.innerText.replace(/\s+/g, ' ').replace(/[▲▼⇅]/g, '').trim()}${th.innerText.includes('▼') ? ' ▼' : ' ▲'}`),
    pageOf: document.querySelector('.rp-page')?.innerText.trim() ?? null,
    pageSize: document.querySelector('.rp-size select')?.value ?? null,
    rows: [...document.querySelectorAll('.contracts-table tbody tr.contract-row')].map((r) => r.dataset.docRow),
    expanded: [...document.querySelectorAll('.contracts-table tbody tr.contract-row.is-expanded')].map((r) => r.dataset.docRow),
  }))
  // Вид текущей записи истории в хранилище (последняя записанная — это открытый реестр).
  const saved = (page) => page.evaluate((k) => {
    const store = JSON.parse(sessionStorage.getItem(k) || 'null')
    return store ? store.entries[store.order.at(-1)] : null
  }, KEY)
  const historyIdx = (page) => page.evaluate(() => window.__historyIdx)
  const waitCard = (page) => page.locator('.contract-detail .contract-tabs').waitFor({ timeout: 60000 })
  const waitRegistry = (page) => page.locator(ROWS).first().waitFor({ timeout: 60000 })
  const go = (page, path) => page.evaluate((p) => window.__navigate(p), path)
  const back = (page) => page.evaluate(() => window.__navigate(-1))
  const clean = async (page, label) => {
    const view = await snapshot(page)
    assert.deepEqual([view.search, view.status, view.dept, view.sorted, view.pageSize, view.expanded, view.focus, view.rows.length], ['', [], 'ОС и ГО', ['Объект ▲'], '100', [], null, 20], label)
  }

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
  // Число «в работе» на карточке реестра в хабе.
  const hubInWork = async (page) => {
    const badge = page.locator('.contracts-hub .thub-card', { hasText: 'Реестр по договорам' }).locator('.thub-count', { hasText: 'в работе' }).locator('strong')
    await badge.waitFor({ timeout: 60000 })
    return Number(await badge.innerText())
  }

  it('«←» карточки, «Назад» браузера и F5 возвращают реестр как был: поиск, фильтры, статус, отдел, сортировка, страница, размер страницы, раскрытый договор', async () => {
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

      // То же — «Назад» браузера (в стенде — window.__navigate(-1)) после перехода по номеру договора.
      await page.locator(ROWS).first().locator('a.contract-ds-link').click()
      await waitCard(page)
      await back(page)
      await waitRegistry(page)
      assert.deepEqual(await snapshot(page), before, '«Назад» браузера: вид реестра на месте')

      // Обновление страницы (F5) в той же вкладке вид сохраняет.
      await page.reload()
      await waitRegistry(page)
      assert.deepEqual(await snapshot(page), before, 'F5: вид реестра на месте')

      // Прямой переход в карточку (без state «из реестра») и «←»: открывается реестр новой записью — чистый.
      await go(page, '/contracts/ctr-5')
      await waitCard(page)
      const idxCard = await historyIdx(page)
      await page.locator('.cd-back').click()
      await waitRegistry(page)
      assert.equal(await historyIdx(page), idxCard + 1, 'без state «←» — переход вперёд к реестру')
      await clean(page, '«←» без fromRegistry — чистый реестр')

      // Чистый вход вид прежней записи не затёр: «Назад» (реестр → карточка → реестр) возвращает прежний вид.
      await back(page)
      await waitCard(page)
      await back(page)
      await waitRegistry(page)
      assert.deepEqual(await snapshot(page), before, '«Назад» к прежней записи — её вид, а не чистый')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«←» после переходов внутри карточек (ДС → «Основной договор» → дерево ДС) возвращает в реестр на нужное число записей назад; без реестра в начале — чистый реестр', async () => {
    const { page, errors, close } = await open()
    try {
      await arrange(page)
      const before = await snapshot(page)
      const idxBefore = await historyIdx(page)
      const dsLink = () => page.locator('.contracts-table tbody tr.contract-expanded-row a.ce2-ds-open').first()
      const dsPath = await dsLink().getAttribute('href')
      // Карточка загружена: ID в шапке — документа из адреса (на стенде ctr-N → ID N; каждый третий — ДС к ctr-(N-1), № N/26 → N-1.N.26).
      const idOf = (path) => { const n = Number(path.split('-').pop()); return n % 3 === 0 ? `${n - 1}.${n}.26` : String(n) }
      const onCard = (path) => page.waitForFunction(
        (id) => (document.querySelector('.cd-header .cd-chip-id')?.textContent || '').replace(/\s+/g, ' ').trim() === `ID ${id}`,
        idOf(path), { timeout: 60000 })
      const rootLink = page.locator('.info-row', { hasText: 'Основной договор' }).locator('a')
      // Из дерева ДС — ссылка на этот ДС в «Информации» договора.
      const treeDs = () => page.locator(`.cd-ds-item[href="${dsPath}"]`)

      // Реестр → ДС → «Основной договор» → «←»: два шага назад, вид реестра на месте (без передачи state ссылкой «Основной договор»
      // «←» открыла бы чистый реестр новой записью).
      await dsLink().click()
      await onCard(dsPath)
      const rootPath = await rootLink.getAttribute('href')
      await rootLink.click()
      await onCard(rootPath)
      assert.equal(await historyIdx(page), idxBefore + 2)
      await page.locator('.cd-back').click()
      await waitRegistry(page)
      assert.equal(await historyIdx(page), idxBefore + 2, '«←» — шаги назад по истории, а не новая запись')
      assert.deepEqual(await snapshot(page), before, '«←» после «Основного договора»: вид реестра на месте')

      // Реестр → ДС → «Основной договор» → дерево ДС (то же ДС) → «←»: три шага назад.
      await dsLink().click()
      await onCard(dsPath)
      await rootLink.click()
      await onCard(rootPath)
      await treeDs().click()
      await onCard(dsPath)
      assert.equal(await historyIdx(page), idxBefore + 5)
      await page.locator('.cd-back').click()
      await waitRegistry(page)
      assert.equal(await historyIdx(page), idxBefore + 5)
      assert.deepEqual(await snapshot(page), before, '«←» после дерева ДС: вид реестра на месте')

      // «Назад» браузера из такой цепочки по-прежнему на запись назад: карточка ДС, не реестр.
      await dsLink().click()
      await onCard(dsPath)
      await rootLink.click()
      await onCard(rootPath)
      await back(page)
      await onCard(dsPath)

      // Карточка открыта не из реестра (прямой адрес): ссылки внутри карточек признака не получают, «←» — чистый реестр новой записью.
      await go(page, dsPath)
      await onCard(dsPath)
      await rootLink.click()
      await onCard(rootPath)
      await treeDs().click()
      await onCard(dsPath)
      const idxCard = await historyIdx(page)
      await page.locator('.cd-back').click()
      await waitRegistry(page)
      assert.equal(await historyIdx(page), idxCard + 1, 'без реестра в начале цепочки — переход вперёд к реестру')
      await clean(page, '«←» без fromRegistry после перехода внутри карточек — чистый реестр')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('вход из меню и хаба — чистый реестр (отдел «ОС и ГО», все статусы), числа совпадают с хабом; «Назад» к прежнему реестру возвращает его вид', async () => {
    const { page, errors, close } = await open()
    try {
      await arrange(page)
      const before = await snapshot(page)
      // Карточка и «←»: вид на месте.
      await page.locator('.contracts-table tbody tr.contract-expanded-row a.ce2-ds-open').first().click()
      await waitCard(page)
      await page.locator('.cd-back').click()
      await waitRegistry(page)
      assert.deepEqual(await snapshot(page), before)

      // Меню «Контрагенты» → меню «Реестр» (переходы вперёд): чистый реестр.
      await go(page, '/general/counterparties')
      await page.waitForFunction(() => window.__location.pathname === '/general/counterparties')
      await go(page, '/contracts/registry')
      await waitRegistry(page)
      await clean(page, 'меню «Реестр»')
      const menuInWork = Number(await page.locator('.cr-status-chip[data-tab="in_work"] .cr-status-count').innerText())

      // Хаб «Договоры и ДС» → карточка «Реестр по договорам»: тоже чистый; число «в работе» то же, что на карточке хаба.
      await page.locator('.cr-search').fill('Подрядчик')
      await page.locator('.cr-status-chip[data-tab="in_work"]').click()
      await go(page, '/contracts')
      const hub = await hubInWork(page)
      await page.locator('.contracts-hub .thub-card', { hasText: 'Реестр по договорам' }).locator('.thub-btn').click()
      await waitRegistry(page)
      await clean(page, 'хаб → «Реестр по договорам»')
      assert.equal(Number(await page.locator('.cr-status-chip[data-tab="in_work"] .cr-status-count').innerText()), hub, 'число на кнопке «В работе» — как на карточке хаба')
      assert.equal(menuInWork, hub)

      // Браузерные «Назад» ×2 (реестр ← хаб ← реестр с фильтром): у каждой записи свой вид.
      await back(page)
      await page.locator('.contracts-hub').waitFor()
      await back(page)
      await waitRegistry(page)
      const second = await snapshot(page)
      assert.equal(second.search, 'Подрядчик', 'вид записи «реестр с поиском и статусом» на месте')
      assert.deepEqual(second.status, ['in_work'])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('F5: на реестре — вид на месте; F5 на другой странице и затем меню → реестр — чистый; F5 на карточке и «←» без fromRegistry — чистый', async () => {
    // F5 на реестре: вид по адресу реестра при загрузке с типом reload.
    const onRegistry = await open()
    try {
      await onRegistry.page.locator('.cr-search').fill('Подрядчик')
      await onRegistry.page.locator('.cr-status-chip[data-tab="in_work"]').click()
      const view = await snapshot(onRegistry.page)
      await onRegistry.page.reload()
      await waitRegistry(onRegistry.page)
      assert.deepEqual(await snapshot(onRegistry.page), view, 'F5 на реестре')
      // Ввод адреса в той же вкладке (загрузка с типом navigate) — чистый реестр, хотя вид этой вкладки в хранилище есть.
      await onRegistry.page.goto(`${stand.url}?${BASE}`)
      await waitRegistry(onRegistry.page)
      await clean(onRegistry.page, 'ввод адреса')
      assert.deepEqual(onRegistry.errors, [])
    } finally { await onRegistry.close() }

    // F5 на другой странице (адрес документа — хаб), затем переход в реестр: чистый, хотя вид в хранилище есть.
    const onHub = await open({ route: '/contracts', docPath: '/contracts', wait: '.contracts-hub' })
    try {
      await go(onHub.page, '/contracts/registry')
      await waitRegistry(onHub.page)
      await onHub.page.locator('.cr-search').fill('Подрядчик')
      await onHub.page.locator('.cr-status-chip[data-tab="in_work"]').click()
      assert.equal((await saved(onHub.page)).searchText, 'Подрядчик')
      await go(onHub.page, '/contracts')
      await onHub.page.locator('.contracts-hub').waitFor()
      await onHub.page.reload()
      await onHub.page.locator('.contracts-hub').waitFor()
      await onHub.page.locator('.contracts-hub .thub-card', { hasText: 'Реестр по договорам' }).locator('.thub-btn').click()
      await waitRegistry(onHub.page)
      await clean(onHub.page, 'F5 на хабе → реестр')
      assert.deepEqual(onHub.errors, [])
    } finally { await onHub.close() }

    // F5 на карточке (открыта прямой ссылкой) и «←» без state: реестр новой записью — чистый.
    const onCard = await open()
    try {
      await onCard.page.locator('.cr-search').fill('Подрядчик')
      await onCard.page.locator('.cr-status-chip[data-tab="in_work"]').click()
      await onCard.page.goto(`${stand.url}?${BASE.replace('route=/contracts/registry', `route=${encodeURIComponent('/contracts/ctr-5')}`)}`)
      await waitCard(onCard.page)
      await onCard.page.reload()
      await waitCard(onCard.page)
      await onCard.page.locator('.cd-back').click()
      await waitRegistry(onCard.page)
      await clean(onCard.page, 'F5 на карточке → «←»')
      assert.deepEqual(onCard.errors, [])
    } finally { await onCard.close() }
  })

  it('«Открыть в реестре» (?id=) важнее сохранённого вида; возврат из карточки сохраняет отбор одного документа', async () => {
    const { page, errors, close } = await open()
    try {
      await arrange(page)
      assert.equal((await saved(page)).searchText, 'Подрядчик')
      // Из карточки — по ссылке «Открыть в реестре» из заявки: реестр монтируется с ?id=; ДС ctr-6 (ID 5.6.26) — под договором ctr-5.
      await go(page, '/contracts/ctr-5')
      await waitCard(page)
      await go(page, '/contracts/registry?id=6')
      await page.locator('.cr-focus-chip').waitFor({ timeout: 60000 })
      assert.equal((await page.locator('.cr-focus-chip').innerText()).replace('×', '').trim(), 'ДС ID 5.6.26')
      const view = await snapshot(page)
      assert.equal(view.search, '', 'поиск сохранённого вида не применён')
      assert.deepEqual(view.status, [])
      assert.equal(view.dept, 'ОС и ГО')
      assert.deepEqual(view.sorted, ['Объект ▲'], 'сортировка по умолчанию, а не «Сумма ▼»')
      assert.equal(view.pageSize, '100', 'размер страницы по умолчанию')
      assert.deepEqual(view.rows, ['ctr-5'], 'строка — договор этого ДС')
      assert.deepEqual(view.expanded, ['ctr-5'])
      assert.equal(await page.locator('.ce2-ds.is-hit .ce2-ds-num').innerText(), '№ 6/26')

      // «Открыть» у ДС → карточка → «←»: тот же один документ и плашка «ДС ID 5.6.26 ×».
      await page.locator('.ce2-ds.is-hit a.ce2-ds-open').click()
      await waitCard(page)
      await page.locator('.cd-back').click()
      await waitRegistry(page)
      const again = await snapshot(page)
      assert.equal(again.focus, 'ДС ID 5.6.26', 'плашка отбора на месте')
      assert.deepEqual(again.rows, ['ctr-5'])
      assert.deepEqual(again.expanded, ['ctr-5'])
      assert.equal(await page.locator('.ce2-ds.is-hit .ce2-ds-num').innerText(), '№ 6/26')
      // Плашка снимает отбор; «Назад»/«←» после этого — уже весь реестр.
      await page.locator('.cr-focus-chip').click()
      assert.equal((await snapshot(page)).rows.length, 20)
      assert.deepEqual(errors, [])
    } finally { await close() }

    // Прямой заход с ?id=, когда в хранилище вид и обновление страницы: ?id= важнее (вид не применяется).
    const direct = await open({
      route: '/contracts/registry?id=6',
      stored: storeOf({ searchText: 'нет такого', activeTab: 'deleted', dept: 'warranty_service', page: 4, pageSize: 10, sortKey: 'amount', sortDir: 'desc', rowToggled: ['ctr-1'] }),
    })
    try {
      const { page } = direct
      await page.locator('.cr-focus-chip').waitFor({ timeout: 60000 })
      const view = await snapshot(page)
      assert.deepEqual([view.search, view.status, view.dept, view.sorted, view.pageSize, view.rows], ['', [], 'ОС и ГО', ['Объект ▲'], '100', ['ctr-5']])
      assert.deepEqual(direct.errors, [])
    } finally { await direct.close() }

    // Отбор документа, которого в реестре уже нет, из вида снимается.
    const gone = await open({ stored: storeOf({ focusDoc: { id: 'ctr-нет', dsId: null, label: 'Договор ID 777' }, searchText: 'Подрядчик' }) })
    try {
      const view = await snapshot(gone.page)
      assert.equal(view.focus, null, 'плашки нет')
      assert.equal(view.search, 'Подрядчик')
      assert.equal(view.rows.length, 20)
      assert.deepEqual((await saved(gone.page)).focusDoc, null)
      assert.deepEqual(gone.errors, [])
    } finally { await gone.close() }
  })

  it('новая вкладка — чистый реестр; другой пользователь и просмотр «как роль» в той же вкладке чужого вида не получают', async () => {
    const first = await open()
    try {
      await arrange(first.page)
      const mine = await snapshot(first.page)
      // Новая вкладка — свой sessionStorage: чистый реестр (те же адрес и стенд).
      const second = await open()
      try {
        await clean(second.page, 'новая вкладка')
        assert.match((await snapshot(second.page)).pageOf, /Стр\. 1 из 1/)
        assert.deepEqual(second.errors, [])
      } finally { await second.close() }
      // Первая вкладка не затронута.
      assert.deepEqual(await snapshot(first.page), mine)

      // Другой пользователь в той же вкладке (F5 с его id): чистый; вернулся прежний — его вид на месте.
      const withQuery = async (query) => {
        await first.page.evaluate((q) => { const u = new URL(location.href); for (const [k, v] of new URLSearchParams(q)) u.searchParams.set(k, v); history.replaceState(null, '', u) }, query)
        await first.page.reload()
        await waitRegistry(first.page)
      }
      await withQuery('asUser=user-2')
      await clean(first.page, 'другой пользователь')
      assert.equal(await first.page.evaluate(() => Object.keys(sessionStorage).filter((k) => /^contracts-registry-view:/.test(k)).length), 2, 'у каждого пользователя свой ключ')
      await withQuery('asUser=user-1')
      assert.deepEqual(await snapshot(first.page), mine, 'прежний пользователь — свой вид')
      // Просмотр «как роль»: свой режим, чужого вида нет.
      await withQuery('rolePreview=1')
      await clean(first.page, 'просмотр «как роль»')
      assert.deepEqual(first.errors, [])
    } finally { await first.close() }
  })

  it('битое или устаревшее содержимое не ломает страницу: JSON не разобрался — чистый реестр; неизвестные ключи и неверные типы — по полям; исчезнувшие объект, контрагент и юрист — из фильтров', async () => {
    for (const bad of ['{битый', 'null', '[]', '{"v":99}', '"строка"', JSON.stringify({ v: 2, order: ['default'], entries: { default: 'не вид' } }), JSON.stringify({ v: 2, order: 5, entries: [] })]) {
      const { page, errors, close } = await open({ stored: bad })
      try {
        const view = await snapshot(page)
        assert.deepEqual([view.search, view.status, view.dept, view.pageSize, view.rows.length], ['', [], 'ОС и ГО', '100', 20], bad)
        // Работает и сохраняет: следующий вид записан правильным JSON.
        await page.locator('.cr-search').fill('1/26')
        await page.waitForFunction((k) => { try { const s = JSON.parse(sessionStorage.getItem(k)); return s.entries[s.order.at(-1)].searchText === '1/26' } catch { return false } }, KEY)
        assert.deepEqual(errors, [], bad)
      } finally { await close() }
    }

    const stale = storeOf({
      searchText: 'Подрядчик', filterObjectIds: ['obj-удалён', 'obj-2'], filterCounterpartyIds: ['cp-нет', 7, null], filterLawyerId: 'user-нет',
      filterDivisions: ['нет-такого'], activeTab: 'в-космос', dept: 'main_construction', page: 'три', pageSize: 17, sortKey: 'lawyer', sortDir: 'вбок',
      rowToggled: ['ctr-нет', 7], focusDoc: 'ctr-5', unknown: { a: 1 },
    })
    const { page, errors, close } = await open({ stored: stale })
    try {
      // Поле по полю: поиск и отдел — на месте; объект «Нурлы» (obj-2) остался, удалённый и чужой контрагент, юрист — ушли;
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
      assert.equal(view.focus, null)
      assert.equal(view.filters.some((t) => /Все объекты/.test(t)), false, 'фильтр по объекту «Нурлы» действует')
      assert.equal(view.filters.some((t) => /Все контрагенты/.test(t)), true, 'исчезнувший контрагент из фильтра ушёл')
      assert.equal(view.filters.some((t) => /Все юристы/.test(t)), true, 'исчезнувший юрист из фильтра ушёл')
      await page.waitForFunction((k) => { const s = JSON.parse(sessionStorage.getItem(k)); const v = s.entries[s.order.at(-1)]; return v.filterObjectIds.length === 1 && v.filterCounterpartyIds.length === 0 && v.filterLawyerId === '' }, KEY)
      const view2 = await saved(page)
      assert.deepEqual([view2.filterObjectIds, view2.filterDivisions, view2.sortKey, view2.pageSize, 'unknown' in view2], [['obj-2'], [], 'object', 100, false])
      assert.deepEqual(errors, [])
    } finally { await close() }

    // Сотруднику объекта объекты вида отсеиваются по его охвату (scope=obj-2), а не по всему справочнику.
    const site = await open({ query: SITE, userId: 'boss-1', stored: storeOf({ filterObjectIds: ['obj-1', 'obj-2'] }) })
    try {
      const siteKey = 'contracts-registry-view:boss-1:own'
      await site.page.waitForFunction((k) => { const s = JSON.parse(sessionStorage.getItem(k)); return s.entries[s.order.at(-1)].filterObjectIds.join() === 'obj-2' }, siteKey)
      assert.deepEqual(JSON.parse(await site.page.evaluate((k) => sessionStorage.getItem(k), siteKey)).entries.default.filterObjectIds, ['obj-2'], 'чужой объект (obj-1) отсеян по охвату')
      assert.deepEqual(site.errors, [])
    } finally { await site.close() }
  })

  it('сортировка по скрытому столбцу невидима и сбрасывается: «Компактный вид», узкое место, восстановленный вид', async () => {
    // Восстановленный вид указывает на «Статус», а компактный вид его убирает — сортировка по умолчанию.
    const restored = await open({ stored: storeOf({ sortKey: 'status', sortDir: 'desc' }) })
    try {
      assert.deepEqual((await snapshot(restored.page)).sorted, ['Объект ▲'])
      await restored.page.waitForFunction((k) => { const s = JSON.parse(sessionStorage.getItem(k)); return s.entries[s.order.at(-1)].sortKey === 'object' }, KEY)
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

  it('телефон 390: карточки реестра ведут в договор со state «из реестра»; «Назад» возвращает вид (поиск, статус)', async () => {
    const { page, errors, close } = await open({ viewport: { width: 390, height: 800 }, wait: '.mcard' })
    try {
      await page.locator('.mcard').first().waitFor()
      await page.locator('.cr-search').fill('1')
      await page.locator('.cr-status-chip[data-tab="in_work"]').click()
      const view = () => page.evaluate(() => ({ search: document.querySelector('.cr-search').value, cards: [...document.querySelectorAll('.mcard')].map((c) => c.dataset.docRow), pressed: document.querySelector('.cr-status-chip[aria-pressed="true"]')?.dataset.tab }))
      const before = await view()
      assert.ok(before.cards.length > 0)
      const idx = await historyIdx(page)
      await page.locator('.mcard').first().click()
      await waitCard(page)
      await page.locator('.cd-back').click()
      await page.locator('.mcard').first().waitFor()
      assert.equal(await historyIdx(page), idx + 1, 'шаг назад, а не новая запись')
      assert.deepEqual(await view(), before)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
