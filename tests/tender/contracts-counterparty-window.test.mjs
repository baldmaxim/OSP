// «Реестр по договорам» (/contracts/registry), этап Р-в волны «ДС под договором» (18.12.2026, решение владельца): имя контрагента в строке
// таблицы — кнопка, открывает окно контрагента (src/components/counterparty/CounterpartyInfoModal.jsx, его правила и права —
// tests/tender/counterparty-info-modal.test.mjs):
//   • щелчок по имени открывает окно именно этого контрагента (название, ИНН, статус — сразу, из записи реестра) и строку не
//     раскрывает; Enter на кнопке тоже открывает; Esc закрывает и возвращает фокус на имя;
//   • у договора несколько сторон — у каждой своя кнопка и своё окно; ДС без договора (своя строка) — так же;
//   • кнопка «Открыть в «Контрагентах»» и значки СБ и ДО — только при праве просмотра «Контрагентов»; роль только с «Договорами»
//     получает окно без них и без ошибок консоли, а к закрытым таблицам (контакты, аффилированные, привязки договоров, файлы
//     контрагента) окно не обращается: права не расширены;
//   • телефон (Р5): имя — текст, окно не открывается: карточка целиком — ссылка в договор;
//   • ширин столбцов кнопка не меняет (tests/tender/contracts-compact.test.mjs).
// Стенд — общий main.jsx: cpCard=1 (карточка «Подрядчика 01»), cpContacts=1 (контакты); роль — fake-role.jsx (asRole, noView).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import { SECTIONS } from '../../src/contexts/roleConstants.js'

const launch = browserLaunchOptions()
const DATA = 'contracts=30&cpCard=1&cpContacts=1&latency=0'
const ROWS = '.contracts-table tbody tr.contract-row'
const CONTRACTS_ONLY = `asRole=lawyer&noView=${Object.keys(SECTIONS).filter((k) => k !== 'contracts').join(',')}`
const CLOSED_TABLES = ['counterparty_contacts', 'counterparty_relations', 'counterparty_contract_links', 'counterparty_audit_log']
const norm = (t) => t.replace(/\s+/g, ' ').trim()

describe('Договоры и ДС: имя контрагента открывает окно контрагента', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  // Журнал запросов к базе: таблица, действие, условия (window.__q); window.__cpHold — тест задерживает запрос окна.
  const open = async (extra = '', { viewport = { width: 1600, height: 1000 }, route = '/contracts/registry', wait = ROWS } = {}) => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource|счётчики номеров/.test(msg.text())) errors.push(msg.text()) })
    await page.addInitScript(() => {
      window.__q = []
      window.__fakeHold = (q) => {
        window.__q.push({ table: q.table, op: q.op, filters: (q.filters || []).map((f) => `${f.col} ${f.op} ${JSON.stringify(f.val)}`) })
        return window.__cpHold?.(q) || {}
      }
    })
    await page.goto(`${stand.url}?route=${encodeURIComponent(route)}&${DATA}${extra ? `&${extra}` : ''}`)
    // Сервер разработки перезагружает страницу, когда рядом правят исходники или находит новую зависимость: одна повторная загрузка —
    // не ошибка теста (так же — в contracts-signal.test.mjs).
    try { await page.locator(wait).first().waitFor({ timeout: 40000 }) } catch {
      await page.reload()
      await page.locator(wait).first().waitFor({ timeout: 80000 })
    }
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  // Реестр с правленой базой: хаб → правка данных в памяти → переход в реестр.
  const openMutated = async (extra, mutate, path = '/contracts/registry', opts = {}) => {
    const o = await open(extra, { route: '/contracts', wait: '.contracts-hub', ...opts })
    await o.page.evaluate(mutate)
    await o.page.evaluate(() => { window.__q.length = 0 })
    await o.page.evaluate((p) => window.__navigate(p), path)
    await o.page.locator(opts.wait || ROWS).first().waitFor({ timeout: 120000 })
    return o
  }
  const row = (page, id) => page.locator(ROWS, { has: page.locator(`a.contract-ds-link[href="/contracts/${id}"]`) })
  const nameBtn = (page, rowId, cpId) => page.locator(`button.cp-name-btn[data-cp-open="${rowId}:${cpId}"]`)
  const modal = (page) => page.locator('.cpim-modal')
  const title = (page) => modal(page).locator('.cpim-title')
  const queries = (page) => page.evaluate(() => window.__q)
  const expandedCount = (page) => page.locator('.contracts-table tbody tr.contract-expanded-row').count()
  const closedByEsc = async (page, key) => {
    await page.keyboard.press('Escape')
    await modal(page).waitFor({ state: 'detached' })
    await page.waitForFunction((k) => document.activeElement?.dataset?.cpOpen === k, key)
  }

  it('щелчок по имени открывает окно этого контрагента и строку не раскрывает; Enter тоже; Esc закрывает и возвращает фокус на имя', async () => {
    const { page, errors, close } = await open('contractsDivision=1')
    try {
      // ctr-2 — у договора три ДС (раскроется щелчком по строке), контрагент «Подрядчик 02» с ИНН.
      const r = row(page, 'ctr-2')
      const btn = nameBtn(page, 'ctr-2', 'cp-2')
      assert.equal(await btn.count(), 1)
      assert.equal(await btn.evaluate((b) => b.tagName), 'BUTTON')
      assert.equal(await btn.getAttribute('type'), 'button')
      assert.equal(norm(await btn.innerText()), 'Подрядчик 02')
      // Вид текста-ссылки по токенам портала, не рамка кнопки; подсказка с ИНН — на элементе списка.
      const look = await btn.evaluate((b) => { const s = getComputedStyle(b); return { bg: s.backgroundColor, border: s.borderTopWidth, deco: s.textDecorationLine, cursor: s.cursor, color: s.color } })
      assert.deepEqual({ ...look, color: undefined }, { bg: 'rgba(0, 0, 0, 0)', border: '0px', deco: 'underline', cursor: 'pointer', color: undefined })
      assert.notEqual(look.color, await r.locator('td.cell-work .work-text').evaluate((e) => getComputedStyle(e).color), 'цвет ссылки, не обычного текста')
      assert.match(await btn.locator('xpath=..').getAttribute('title'), /ИНН \d+/)

      await btn.click()
      await modal(page).waitFor()
      assert.equal(norm(await title(page).innerText()), 'Подрядчик 02')
      assert.match(await modal(page).locator('.cpim-inn').innerText(), /ИНН 123456789012/)
      assert.equal(await modal(page).getAttribute('role'), 'dialog')
      // Строку щелчок не раскрыл и ничего не открыл: окно — в <body>, адрес прежний.
      assert.equal(await expandedCount(page), 0)
      assert.doesNotMatch(await r.getAttribute('class'), /is-expanded/)
      assert.equal(await page.evaluate(() => window.__location.pathname), '/contracts/registry')
      assert.equal(await page.locator('body > .cpim-overlay').count(), 1)
      // Фокус — внутрь окна; Esc закрывает и возвращает его на имя.
      assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('cpim-title')), true)
      await closedByEsc(page, 'ctr-2:cp-2')

      // Щелчок по строке рядом с именем по-прежнему раскрывает договор с ДС (кнопка не съела щелчки строки).
      await r.locator('td.cell-work .work-text').click()
      await page.locator('.contracts-table tbody tr.contract-expanded-row').waitFor()
      await r.locator('td.cell-work .work-text').click()
      await page.waitForFunction(() => document.querySelectorAll('.contracts-table tbody tr.contract-expanded-row').length === 0)

      // С клавиатуры: Tab до имени, Enter открывает, Esc закрывает; щелчок по подложке закрывает, строка не раскрыта.
      await btn.focus()
      await page.keyboard.press('Enter')
      await modal(page).waitFor()
      assert.equal(norm(await title(page).innerText()), 'Подрядчик 02')
      assert.equal(await expandedCount(page), 0)
      await closedByEsc(page, 'ctr-2:cp-2')
      await btn.click()
      await modal(page).waitFor()
      await page.locator('.cpim-overlay').click({ position: { x: 4, y: 4 } })
      await modal(page).waitFor({ state: 'detached' })
      assert.equal(await expandedCount(page), 0, 'щелчок по подложке строку под ней не раскрывает')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('шапка окна — сразу из записи реестра (название, ИНН, статус «Чёрный список»), пока карточка грузится', async () => {
    const { page, errors, close } = await openMutated('', () => {
      // Контрагент в чёрном списке — и в базе, и в записи, которую реестр читает вместе с договором.
      const db = window.__fakeDb
      db.counterparties.find((c) => c.id === 'cp-2').status = 'blacklist'
      for (const c of db.contracts) {
        if (c.counterparties?.id === 'cp-2') c.counterparties.status = 'blacklist'
        for (const link of c.contract_counterparties || []) if (link.counterparties?.id === 'cp-2') link.counterparties.status = 'blacklist'
      }
    })
    try {
      // Карточку держим: ответ окна ждёт, шапка уже показана из записи реестра.
      await page.evaluate(() => {
        window.__cpHold = (q) => (q.table === 'counterparties' && q.op === 'select' && q.filters.some((f) => f.col === 'id' && f.op === 'eq')
          ? { wait: new Promise((resolve) => { window.__cpRelease = resolve }) } : {})
      })
      await nameBtn(page, 'ctr-2', 'cp-2').click()
      await modal(page).waitFor()
      assert.equal(norm(await title(page).innerText()), 'Подрядчик 02')
      assert.match(await modal(page).locator('.cpim-inn').innerText(), /ИНН 123456789012/)
      assert.equal(norm(await modal(page).locator('.cpim-status').innerText()), 'Чёрный список', 'не «Активный» до загрузки карточки')
      assert.match(await modal(page).locator('.cpim-note').innerText(), /Загрузка/)
      await page.evaluate(() => window.__cpRelease())
      await modal(page).locator('.cpim-note', { hasText: /Загрузка/ }).waitFor({ state: 'detached' })
      assert.equal(norm(await modal(page).locator('.cpim-status').innerText()), 'Чёрный список')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('у договора несколько сторон — у каждой своя кнопка и своё окно; ДС без договора (своя строка) — так же', async () => {
    const { page, errors, close } = await openMutated('contractsDivision=1', () => {
      const db = window.__fakeDb
      const party = (id, name) => ({ id, name, inn: '123456789012', status: 'active' })
      // ctr-1 — трёхсторонний: основная «Подрядчик 01», затем 02 и 03. ДС ctr-3 — без договора (изменяемого документа в реестре нет).
      const c1 = db.contracts.find((c) => c.id === 'ctr-1')
      c1.contract_counterparties = [
        { counterparty_id: 'cp-1', sort_order: 0, counterparties: party('cp-1', 'Подрядчик 01') },
        { counterparty_id: 'cp-3', sort_order: 2, counterparties: party('cp-3', 'Подрядчик 03') },
        { counterparty_id: 'cp-2', sort_order: 1, counterparties: party('cp-2', 'Подрядчик 02') },
      ]
      Object.assign(db.contracts.find((c) => c.id === 'ctr-3'), { parent_contract_id: 'нет-договора', root_contract_id: 'нет-договора' })
    })
    try {
      const r = row(page, 'ctr-1')
      const names = r.locator('td.cell-counterparty button.cp-name-btn')
      assert.deepEqual((await names.allInnerTexts()).map(norm), ['Подрядчик 01', 'Подрядчик 02', 'Подрядчик 03'], 'стороны — по порядку')
      assert.match(await names.first().locator('xpath=..').getAttribute('title'), /Основная сторона/)
      for (const [id, name] of [['cp-3', 'Подрядчик 03'], ['cp-1', 'Подрядчик 01'], ['cp-2', 'Подрядчик 02']]) {
        await nameBtn(page, 'ctr-1', id).click()
        await modal(page).waitFor()
        assert.equal(norm(await title(page).innerText()), name)
        assert.equal(await expandedCount(page), 0)
        await closedByEsc(page, `ctr-1:${id}`)
      }

      // ДС без договора — своя строка со своим именем-кнопкой (ctr-3 — «Подрядчик 03»).
      const orphan = row(page, 'ctr-3')
      assert.equal(await orphan.locator('.cnum-side .ds-type-badge').count(), 1, 'это строка ДС')
      await nameBtn(page, 'ctr-3', 'cp-3').click()
      await modal(page).waitFor()
      assert.equal(norm(await title(page).innerText()), 'Подрядчик 03')
      await closedByEsc(page, 'ctr-3:cp-3')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('права: «Открыть в «Контрагентах»», вкладки «Документы» и «Контур.Фокус», значки СБ и ДО — только при «Контрагентах»; без них — ни ошибок, ни запросов к закрытым таблицам', async () => {
    // Полные права: окно читает аффилированных, контакты и сводку файлов контрагента.
    const all = await openMutated('', () => {
      window.__fakeDb.s3_documents.push({ id: 'cpw-sb', owner_type: 'counterparty', owner_id: 'cp-2', doc_category: 'sb_approval', file_name: 'СБ.pdf', s3_key: 'counterparty/cp-2/sb.pdf', created_at: '2026-11-05T10:00:00Z' })
    })
    try {
      const { page } = all
      await nameBtn(page, 'ctr-2', 'cp-2').click()
      await modal(page).waitFor()
      assert.equal(await modal(page).locator('a.cpim-open-link').getAttribute('href'), '/general/counterparties?cp=cp-2')
      assert.equal(norm(await modal(page).locator('a.cpim-open-link').innerText()), 'Открыть в «Контрагентах»')
      assert.deepEqual((await modal(page).locator('[role="tab"]').allInnerTexts()).map(norm), ['Общая информация', 'Документы', 'Контур.Фокус'])
      await modal(page).locator('.cp-doc-badge').first().waitFor()
      const q = await queries(page)
      assert.ok(q.some((x) => x.table === 'counterparty_relations'), 'аффилированные читаются')
      assert.ok(q.some((x) => x.table === 's3_documents' && x.filters.some((f) => /owner_type eq "counterparty"|owner_id in/.test(f) || /counterparty/.test(f))), 'сводка файлов контрагента читается')
      assert.deepEqual(all.errors, [])
    } finally { await all.close() }

    // Только «Договоры»: окно открывается, но без кнопки, вкладки «Документы» и значков; закрытых таблиц не просит; консоль чиста.
    // (Хаб «Договоры и ДС» у такой роли — один раздел, он сразу ведёт в реестр, поэтому реестр открыт сразу, файл добавлен на месте.)
    const only = await open(CONTRACTS_ONLY)
    try {
      const { page } = only
      await page.evaluate(() => {
        window.__fakeDb.s3_documents.push({ id: 'cpw-sb', owner_type: 'counterparty', owner_id: 'cp-2', doc_category: 'sb_approval', file_name: 'СБ.pdf', s3_key: 'counterparty/cp-2/sb.pdf', created_at: '2026-11-05T10:00:00Z' })
        window.__q.length = 0
      })
      await nameBtn(page, 'ctr-2', 'cp-2').click()
      await modal(page).waitFor()
      assert.equal(norm(await title(page).innerText()), 'Подрядчик 02')
      await modal(page).locator('.cpim-note', { hasText: /Загрузка/ }).waitFor({ state: 'detached' })
      await page.waitForTimeout(500)
      assert.equal(await modal(page).locator('a.cpim-open-link').count(), 0, 'кнопки «Открыть в «Контрагентах»» нет')
      assert.deepEqual((await modal(page).locator('[role="tab"]').allInnerTexts()).map(norm), ['Общая информация'], 'вкладок «Документы» и «Контур.Фокус» нет')
      assert.equal(await modal(page).locator('.cp-doc-badges, .cp-doc-badge').count(), 0, 'значков СБ и ДО нет')
      const q = await queries(page)
      assert.deepEqual(q.filter((x) => CLOSED_TABLES.includes(x.table)), [], 'закрытые таблицы не запрашиваются')
      assert.deepEqual(q.filter((x) => x.table === 's3_documents'), [], 'файлы контрагента не запрашиваются')
      assert.ok(q.some((x) => x.table === 'counterparties' && x.filters.some((f) => /^id eq/.test(f))), 'запись контрагента читается (её отдаёт «Договорам» шлюз)')
      await closedByEsc(page, 'ctr-2:cp-2')
      assert.deepEqual(only.errors, [])
    } finally { await only.close() }
  })

  it('«Контур.Фокус» → «Юрлица» → «Найти»: окно закрывается, открыты «Контрагенты» с названием в поиске', async () => {
    const { page, errors, close } = await open('focusReady=cp-2&focusCompany=cp-2')
    try {
      await page.evaluate(() => {
        const details = window.__focusFake.details({ foundedCompanies: [{ name: 'Подрядчик 05' }, { name: 'Нет такой компании' }], sources: { foundedCompanies: 'registry' } })
        window.__focusFake.setReport('cp-2', window.__focusFake.companyReport('cp-2', { details }))
      })
      await nameBtn(page, 'ctr-2', 'cp-2').click()
      await modal(page).locator('[role="tab"]', { hasText: 'Контур.Фокус' }).click()
      await modal(page).locator('.cpf[data-focus-state="ready"]').waitFor({ timeout: 60000 })
      await modal(page).locator('.cpf-tabs [role="tab"]', { hasText: 'Юрлица' }).click()
      await modal(page).locator('.cpf-grid td[data-label="В портале"]', { hasText: 'Нет' }).waitFor()
      await modal(page).locator('a[aria-label="Найти в «Контрагентах»: Подрядчик 05"]').click()
      await modal(page).waitFor({ state: 'detached' })
      await page.waitForFunction(() => window.__location?.pathname === '/general/counterparties' && window.__location.search === '', null, { timeout: 60000 })
      const names = page.locator('table.compact-table tbody tr.table-row .company-name')
      await names.filter({ hasText: 'Подрядчик 05' }).waitFor({ timeout: 60000 })
      await page.waitForFunction(() => document.querySelectorAll('table.compact-table tbody tr.table-row').length === 1)
      assert.equal(await page.locator('.search-container input').inputValue(), 'Подрядчик 05')
      assert.equal(await page.evaluate(() => document.body.classList.contains('modal-open')), false)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('телефон 390: имя контрагента — текст, окно не открывается; карточка целиком ведёт в договор', async () => {
    const { page, errors, close } = await open('', { viewport: { width: 390, height: 800 }, wait: '.mcard' })
    try {
      assert.equal(await page.locator('.cp-name-btn, .contracts-table').count(), 0)
      const card = page.locator('.mcard[data-doc-row="ctr-2"]')
      const value = card.locator('.mcard-row', { hasText: 'Контрагент' }).locator('.mcard-value')
      assert.equal(norm(await value.innerText()), 'Подрядчик 02')
      assert.equal(await value.locator('button, a').count(), 0)
      await value.click()
      await page.getByTestId('stand-location').waitFor()
      assert.equal(await page.getByTestId('stand-location').innerText(), '/contracts/ctr-2')
      assert.equal(await page.locator('.cpim-overlay').count(), 0, 'окна нет')
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
