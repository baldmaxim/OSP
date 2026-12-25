// Карточка договора и ДС: переходы между документами и порядок ответов (судейство потока К, раунд 1, 18.12.2026). Маршрут
// /contracts/:contractId один на договор и его ДС, поэтому переход по ссылкам дерева ДС, «Основной договор», «Изменяемый документ»
// и «изм. ДС» не пересоздаёт страницу сам: вид карточки пересоздаётся по смене contractId (key). Стенд —
// tests/tender/ui/contract-card-stand.html, «сервер сверки» — signal-fake.js. Проверяем:
//   • сообщение о сверке Signal, окно сверки и окно правки путей с набранным текстом не переходят на карточку другого документа
//     (договор → ДС и ДС → договор); запоздавший ответ сверки прежнего документа сообщения на новом не ставит;
//   • «История» после записи трёх путей одним окном — все три записи, даже если ответ на первое чтение пришёл последним;
//   • вкладка не переключается молча, пока в окне путей набрано несохранённое (вопрос; «Отмена» оставляет окно с текстом), и совсем
//     не переключается, пока окно пишет; без набранного — окно закрывается без вопросов.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const BASE = 'contracts=30&contractsLawyers=1&contractsPaths=1&contractsDivision=1&latency=0'
const STAND = 'contract-card-stand.html'
const SIGNAL = 'signal=1&signalPending=1'

describe('Карточка договора: переходы между документами и порядок ответов', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 300000 }, () => {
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

  async function open(contract, extra = '') {
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Europe/Moscow', viewport: { width: 1280, height: 900 } })
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    const errors = []
    const dialogs = []
    const policy = { accept: true }
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', (d) => { dialogs.push(d.message()); return policy.accept ? d.accept() : d.dismiss() })
    await page.goto(`${stand.url.replace('index.html', STAND)}?${BASE}&contract=${contract}${extra ? `&${extra}` : ''}`)
    await page.locator('.info-row', { hasText: 'Путь к папке' }).waitFor({ timeout: 120000 })
    return { page, errors, dialogs, policy, close: () => context.close().catch(() => {}) }
  }
  const row = (page, label) => page.locator('.info-row', { has: page.locator('.info-label', { hasText: new RegExp(`^${label}$`) }) })
  const doc = (page, id) => page.evaluate((cid) => ({ ...window.__fakeDb.contracts.find((x) => x.id === cid) }), id)
  const pop = (page) => page.locator('.apop.dlm-pop')
  const idChip = async (page) => (await page.locator('.cd-header .cd-chip-id').innerText()).replace(/\s+/g, ' ')
  const activeTab = (page) => page.locator('.contract-tab.active').innerText()
  const setSignalLink = async (page, link) => {
    await row(page, 'Путь к Signal').locator('.cd-path-edit').click()
    await pop(page).waitFor()
    await pop(page).locator('.dlm-pop-input').nth(1).fill(link)
    await pop(page).locator('.dlm-pop-save').click()
    await pop(page).waitFor({ state: 'detached' })
  }
  // Ссылка на ДС ctr-6 в дереве ДС договора ctr-5.
  const toDs = (page) => page.locator('.cd-ds-item[href="/contracts/ctr-6"]').click()

  it('сообщение о сверке Signal прежнего документа не переходит на ДС и обратно; вкладка и окна — как у новой карточки', async () => {
    const { page, errors, close } = await open('ctr-5', SIGNAL)
    try {
      await row(page, 'Путь к Signal').locator('.spr-badge').waitFor()
      await setSignalLink(page, 'https://signal.su10.ru/folder/conflict-5')
      const notice = page.locator('.srd-notice')
      await notice.waitFor({ timeout: 5000 })
      assert.equal(await idChip(page), 'ID 5')

      // Переход на ДС ctr-6 по дереву ДС: ни сообщения, ни окна сверки; открыта «Информация», шапка — ДС.
      await toDs(page)
      await page.waitForFunction(() => /ID\s+5\.6\.26/.test(document.querySelector('.cd-header .cd-chip-id')?.textContent || ''))
      assert.equal(await idChip(page), 'ID 5.6.26')
      assert.equal(await notice.count(), 0, 'сообщение о сверке договора не висит на ДС')
      assert.equal(await page.locator('.srd-modal, .apop').count(), 0)
      assert.equal(await activeTab(page), 'Информация')
      assert.equal((await doc(page, 'ctr-6')).signal_link ?? null, null, 'ссылку ДС никто не менял')

      // Обратно — «Основной договор»: так же чисто.
      await page.locator('.info-row', { hasText: 'Основной договор' }).locator('a').click()
      await page.waitForFunction(() => /ID\s+5$/.test(document.querySelector('.cd-header .cd-chip-id')?.textContent || ''))
      assert.equal(await notice.count(), 0)
      assert.equal(await doc(page, 'ctr-5').then((c) => c.signal_link), 'https://signal.su10.ru/folder/conflict-5', 'ссылка договора — как записали')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('окно путей с набранным текстом не переходит на другой документ: ни окна, ни текста, ни записи в ДС', async () => {
    const { page, errors, dialogs, close } = await open('ctr-5', SIGNAL)
    try {
      await row(page, 'Путь к папке').locator('.cd-path-edit').click()
      await pop(page).waitFor()
      await page.keyboard.type('\\\\su10-fs\\Договоры\\не сохранять')
      await toDs(page)
      await page.waitForFunction(() => /ID\s+5\.6\.26/.test(document.querySelector('.cd-header .cd-chip-id')?.textContent || ''))
      assert.equal(await pop(page).count(), 0, 'окно путей договора не осталось над ДС')
      assert.equal((await doc(page, 'ctr-5')).folder_path ?? null, null)
      assert.equal((await doc(page, 'ctr-6')).folder_path ?? null, null)
      // На ДС окно открывается заново и пустым — своими данными.
      await row(page, 'Путь к папке').locator('.cd-path-edit').click()
      await pop(page).waitFor()
      assert.deepEqual(await pop(page).locator('.dlm-pop-input').evaluateAll((els) => els.map((e) => e.value)), ['', '', ''])
      assert.match(await pop(page).locator('.dlm-pop-title').innerText(), /Пути договора № 6\/26|Пути ДС № 6\/26/)
      await page.keyboard.press('Escape')
      // Окно не «грязное» — вкладку меняют без вопросов.
      await page.locator('.contract-tab', { hasText: 'Работа юриста' }).click()
      assert.equal(await activeTab(page), 'Работа юриста')
      assert.deepEqual(dialogs, [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('запоздавший ответ сверки прежнего документа сообщения на ДС не ставит', async () => {
    const { page, errors, close } = await open('ctr-5', SIGNAL)
    try {
      await row(page, 'Путь к Signal').locator('.spr-badge').waitFor()
      await page.evaluate(() => window.__signal.hold('POST /api/signal/match'))
      await setSignalLink(page, 'https://signal.su10.ru/folder/conflict-5')
      await page.waitForFunction(() => window.__signal.held.length === 1, null, { timeout: 5000 })
      assert.equal(await page.locator('.srd-notice').count(), 0, 'ответа сверки ещё нет')
      await toDs(page)
      await page.waitForFunction(() => /ID\s+5\.6\.26/.test(document.querySelector('.cd-header .cd-chip-id')?.textContent || ''))
      await page.evaluate(() => window.__signal.release())
      await page.waitForTimeout(500)
      assert.equal(await page.locator('.srd-notice').count(), 0, 'ответ договора на карточку ДС не лёг')
      assert.equal(await idChip(page), 'ID 5.6.26')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«История» после записи трёх путей: все три записи, хотя ответ на первое чтение журнала пришёл последним', async () => {
    const { page, errors, close } = await open('ctr-8')
    try {
      // Первое из трёх чтений журнала получает снимок «на момент запроса» (одна запись) и опаздывает; остальные — быстрые.
      await page.evaluate(() => {
        let n = 0
        window.__fakeHold = (q) => (q.table === 'contract_audit_log' && q.op === 'select' ? (++n === 1 ? { delay: 900, stale: true } : {}) : {})
      })
      await row(page, 'Путь к папке').locator('.cd-path-edit').click()
      await pop(page).waitFor()
      const inputs = pop(page).locator('.dlm-pop-input')
      await inputs.nth(0).fill('\\\\su10-fs\\Договоры\\8-26')
      await inputs.nth(1).fill('https://signal.su10.ru/folder/8-26')
      await inputs.nth(2).fill('https://cpm.su10.larix.ru/contract/8888')
      await pop(page).locator('.dlm-pop-save').click()
      await pop(page).waitFor({ state: 'detached' })
      await page.waitForTimeout(1300) // запоздавший снимок уже пришёл
      await page.locator('.contract-tab', { hasText: 'История' }).click()
      assert.equal(await page.locator('.audit-item').count(), 3, 'запоздавший снимок свежую «Историю» не затёр')
      assert.equal(await page.locator('.contract-tab', { hasText: 'История' }).locator('.contract-tab-badge').innerText(), '3')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('вкладка и несохранённое в окне путей: набрано — вопрос («Отмена» оставляет окно с текстом); не набрано — без вопросов; пишет — вкладка не меняется', async () => {
    const { page, errors, dialogs, policy, close } = await open('ctr-8')
    try {
      // Ничего не набрано: вкладка меняется без вопроса, окно закрывается.
      await row(page, 'Путь к Larix.CPM').locator('.cd-path-edit').click()
      await pop(page).waitFor()
      await page.locator('.contract-tab', { hasText: 'Работа юриста' }).click()
      assert.equal(await activeTab(page), 'Работа юриста')
      assert.equal(await pop(page).count(), 0)
      assert.deepEqual(dialogs, [])
      await page.locator('.contract-tab', { hasText: 'Информация' }).click()

      // Набрано: вопрос; «Отмена» — вкладка та же, окно и текст на месте, в договор ничего не записано.
      await row(page, 'Путь к Larix.CPM').locator('.cd-path-edit').click()
      await pop(page).waitFor()
      await page.keyboard.type('https://cpm.su10.larix.ru/contract/77')
      policy.accept = false
      await page.locator('.contract-tab', { hasText: 'История' }).click()
      assert.equal(dialogs.length, 1)
      assert.match(dialogs[0], /несохранённые изменения/)
      assert.equal(await activeTab(page), 'Информация', 'вкладка не переключилась')
      assert.equal(await pop(page).count(), 1)
      assert.deepEqual(await pop(page).locator('.dlm-pop-input').evaluateAll((els) => els.map((e) => e.value)), ['', '', 'https://cpm.su10.larix.ru/contract/77'])
      assert.equal((await doc(page, 'ctr-8')).document_link ?? null, null)
      // «Да» — вкладка меняется, окно закрыто без записи.
      policy.accept = true
      await page.locator('.contract-tab', { hasText: 'История' }).click()
      assert.equal(dialogs.length, 2)
      assert.equal(await activeTab(page), 'История')
      assert.equal(await pop(page).count(), 0)
      assert.equal((await doc(page, 'ctr-8')).document_link ?? null, null, 'без записи')

      // Идёт запись: вкладка не переключается и вопроса нет; после записи — переключается.
      await page.locator('.contract-tab', { hasText: 'Информация' }).click()
      await page.evaluate(() => { window.__fakeHold = (q) => (q.table === 'contracts' && q.op === 'update' ? { delay: 900 } : {}) })
      await row(page, 'Путь к Larix.CPM').locator('.cd-path-edit').click()
      await pop(page).waitFor()
      await page.keyboard.type('https://cpm.su10.larix.ru/contract/78')
      await pop(page).locator('.dlm-pop-save').click()
      await page.locator('.dlm-pop-save', { hasText: 'Сохраняем…' }).waitFor()
      const before = dialogs.length
      await page.locator('.contract-tab', { hasText: 'Работа юриста' }).click()
      assert.equal(await activeTab(page), 'Информация', 'пока окно пишет, вкладка не меняется')
      assert.equal(dialogs.length, before, 'и вопроса нет')
      await pop(page).waitFor({ state: 'detached' })
      assert.equal((await doc(page, 'ctr-8')).document_link, 'https://cpm.su10.larix.ru/contract/78')
      await page.locator('.contract-tab', { hasText: 'Работа юриста' }).click()
      assert.equal(await activeTab(page), 'Работа юриста')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
