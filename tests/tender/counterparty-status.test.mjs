// Реестр контрагентов (/general/counterparties): чёрный статус «Неактивна» (inactive, миграции 20270317–20270318; «Малые суммы»
// убраны 10.12.2026 — их контрагенты переведены в «Активный») и фильтр «Виды работ» в панели.
//   • «Неактивна» — с компанией не работают: чёрный список статуса в строке, своя вкладка «Неактивные», запись в базу и в
//     журнал «Изменения»; в карточке — чёрная подпись, у аффилированной компании — плашка; на телефоне — плашка и чёрная черта
//     слева; импорт Excel понимает «Неактивна», а прежние «Малые суммы» читает как действующий;
//   • база без значения inactive (миграция не применена) — понятное сообщение, статус в строке прежний;
//   • список фильтра «Виды работ» шире поля (длинные названия не ломаются), на телефоне — в пределах экрана.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import { cpStatusFromText, cpStatusLabel, cpStatusValue, isStatusValueMissing } from '../../src/utils/counterpartyStatus.js'

const launch = browserLaunchOptions()
const BASE = 'route=/general/counterparties&cps=6&cpContacts=1&cpCard=1&cpInactive=1&items=20&latency=0'

describe('Статус контрагента «Неактивна»: подписи и разбор', () => {
  it('подписи, импорт из Excel и ошибка базы без значения', () => {
    assert.equal(cpStatusLabel('inactive'), 'Неактивна')
    assert.equal(cpStatusLabel('limited'), 'Активный', 'прежние «Малые суммы» — активный')
    assert.equal(cpStatusValue('limited'), 'active')
    assert.equal(cpStatusLabel('blacklist'), 'Чёрный список')
    assert.equal(cpStatusLabel(null), 'Активный')
    assert.equal(cpStatusFromText('Неактивна'), 'inactive')
    assert.equal(cpStatusFromText(' неактивен '), 'inactive')
    for (const text of ['НЕАКТИВЕН', 'неактивный', 'Неактивные', 'Неактив.', ' неактив. ']) assert.equal(cpStatusFromText(text), 'inactive', text)
    // Похожее, но не «Неактивна» — действующий.
    for (const text of ['активный', 'Активная', 'действующий', 'неактивированный']) assert.equal(cpStatusFromText(text), 'active', text)
    assert.equal(cpStatusFromText('Малые суммы'), 'active')
    assert.equal(cpStatusFromText('Черный список'), 'blacklist')
    assert.equal(cpStatusFromText('Чёрный список'), 'blacklist')
    assert.equal(cpStatusFromText('Действующий'), 'active')
    assert.equal(cpStatusFromText(undefined), 'active')
    assert.ok(isStatusValueMissing({ code: '22P02', message: 'invalid input value for enum counterparty_status: "inactive"' }))
    assert.ok(!isStatusValueMissing({ code: '22P02', message: 'invalid input syntax for type uuid' }))
    assert.ok(!isStatusValueMissing(null))
  })
})

describe('Реестр контрагентов: «Неактивна» и фильтр видов работ', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
  let stand
  let browser

  before(async () => {
    stand = await startStand(REPO)
    browser = await chromium.launch({ ...launch, headless: true })
    const page = await browser.newPage()
    await page.goto(`${stand.url}?${BASE}`)
    await page.locator('table.compact-table tbody tr.table-row').first().waitFor({ timeout: 120000 })
    await page.close()
  })
  after(async () => {
    await browser?.close()
    await stand?.server.close()
  })

  async function openPage(query, viewport = { width: 1440, height: 900 }, extra = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport, ...extra })
    const page = await context.newPage()
    const errors = []
    const dialogs = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', (d) => { dialogs.push(d.message()); d.accept() })
    await page.goto(`${stand.url}?${query}`)
    await page.locator('table.compact-table tbody tr.table-row, .cp-mrow').first().waitFor({ timeout: 60000 })
    return { page, errors, dialogs, close: () => context.close().catch(() => {}) }
  }
  const row = (page, name) => page.locator('table.compact-table tbody tr.table-row', { hasText: name })
  const statusOf = (page, id) => page.evaluate((cpId) => window.__fakeDb.counterparties.find(c => c.id === cpId).status, id)

  const inactiveTab = (page) => page.locator('.cp-tab-inactive')

  it('чёрный статус в строке, своя вкладка «Неактивные»; смена пишется в базу и журнал', async () => {
    const { page, errors, close } = await openPage(BASE)
    try {
      // 6 контрагентов: один в чёрном списке, один неактивный — в «Активных» четыре, неактивного там нет.
      assert.match(await page.locator('.cp-tab', { hasText: /^Активные/ }).innerText(), /4/)
      assert.equal(await row(page, 'Подрядчик 02').count(), 0)
      assert.match(await inactiveTab(page).innerText(), /1/)
      await inactiveTab(page).click()
      await row(page, 'Подрядчик 02').waitFor()
      const sel = row(page, 'Подрядчик 02').locator('select.status-select-mini')
      assert.equal(await sel.inputValue(), 'inactive')
      assert.match(await sel.getAttribute('class'), /\binactive\b/)
      assert.match(await sel.getAttribute('title'), /не ведётся/)
      const look = await sel.evaluate((el) => ({ bg: getComputedStyle(el).backgroundColor, cut: el.scrollWidth - el.clientWidth }))
      assert.equal(look.bg, 'rgb(31, 41, 55)', 'чёрная заливка')
      assert.ok(look.cut <= 1, `подпись «Неактивна» не помещается: ${look.cut}px`)
      assert.deepEqual(await sel.locator('option').allInnerTexts(), ['Активный', 'Неактивна', 'ЧС'])
      const optionBg = await sel.locator('option').evaluateAll((els) => els.map(el => getComputedStyle(el).backgroundColor))
      assert.deepEqual(optionBg, ['rgb(209, 250, 229)', 'rgb(31, 41, 55)', 'rgb(254, 226, 226)'])

      await page.locator('.cp-tab', { hasText: /^Активные/ }).click()
      await row(page, 'Подрядчик 01').locator('select.status-select-mini').selectOption('inactive')
      await page.waitForFunction(() => window.__fakeDb.counterparties.find(c => c.id === 'cp-1').status === 'inactive')
      await page.waitForFunction(() => window.__fakeDb.counterparty_audit_log.some(r => r.counterparty_id === 'cp-1'))
      const log = await page.evaluate(() => window.__fakeDb.counterparty_audit_log.filter(r => r.counterparty_id === 'cp-1').map(r => r.description))
      assert.ok(log.some(d => /Статус: Действующий → Неактивна/.test(d)), log.join(' | '))
      await inactiveTab(page).click()
      await row(page, 'Подрядчик 01').waitFor()
      assert.match(await row(page, 'Подрядчик 01').locator('select.status-select-mini').getAttribute('class'), /\binactive\b/)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('база без значения inactive — сообщение про миграцию, статус прежний', async () => {
    const { page, dialogs, close } = await openPage(BASE)
    try {
      await page.evaluate(() => {
        window.__fakeHold = ({ table, op }) => (table === 'counterparties' && op === 'update'
          ? { error: { code: '22P02', message: 'invalid input value for enum counterparty_status: "inactive"' } }
          : {})
      })
      const sel = row(page, 'Подрядчик 04').locator('select.status-select-mini')
      await sel.selectOption('inactive')
      for (let i = 0; i < 60 && !dialogs.length; i++) await page.waitForTimeout(50)
      assert.ok(dialogs.some(m => /Неактивна.*20270317/.test(m)), dialogs.join(' | '))
      assert.equal(await statusOf(page, 'cp-4'), 'active')
      assert.equal(await sel.inputValue(), 'active')
    } finally { await close() }
  })

  it('карточка: чёрная подпись статуса, у аффилированной компании — плашка', async () => {
    const { page, errors, close } = await openPage(BASE)
    try {
      await inactiveTab(page).click()
      await row(page, 'Подрядчик 02').locator('.company-name').click()
      await page.locator('.cp-detail-modal').waitFor()
      assert.equal(await page.locator('.cpg-inactive').innerText(), 'Неактивна')
      await page.locator('.cp-detail-modal .modal-close').click()

      await page.locator('.cp-tab', { hasText: /^Активные/ }).click()
      await row(page, 'Подрядчик 01').locator('.company-name').click()
      await page.locator('.cp-detail-modal').waitFor()
      const affiliate = page.locator('.cpg-affiliate', { hasText: 'Подрядчик 02' })
      await affiliate.waitFor()
      assert.equal(await affiliate.locator('.cpg-inactive-badge').innerText(), 'Неактивна')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('форма контрагента: «Неактивна» в выборе статуса и подсказка под ним', async () => {
    const { page, close } = await openPage(BASE)
    try {
      await page.locator('button.btn-add', { hasText: /^\+ Добавить$/ }).first().click()
      const form = page.locator('.modal-overlay .modal form')
      const select = form.locator('.form-group', { has: page.locator('label', { hasText: /^Статус$/ }) }).locator('select')
      assert.deepEqual(await select.locator('option').allInnerTexts(), ['Действующий', 'Неактивна', 'Черный список'])
      assert.equal(await form.locator('.cp-status-hint').count(), 0)
      await select.selectOption('inactive')
      assert.match(await form.locator('.cp-status-hint').innerText(), /не ведётся/)
    } finally { await close() }
  })

  it('фильтр «Виды работ»: список шире поля, длинные названия в одну строку', async () => {
    const { page, errors, close } = await openPage(BASE)
    try {
      const input = page.locator('.wt-filter-input')
      await input.click()
      const dropdown = page.locator('.wt-filter-dropdown')
      await dropdown.waitFor()
      const box = await page.evaluate(() => {
        const r = (sel) => document.querySelector(sel).getBoundingClientRect()
        const item = [...document.querySelectorAll('.wt-filter-item')].find(el => /Устройство вентилируемых фасадов/.test(el.textContent))
        return {
          input: r('.wt-filter-input').width,
          list: r('.wt-filter-dropdown').width,
          right: r('.wt-filter-dropdown').right,
          vw: window.innerWidth,
          itemHeight: item.getBoundingClientRect().height,
          rowHeight: document.querySelector('.wt-filter-item').getBoundingClientRect().height,
        }
      })
      assert.ok(box.input >= 250, `поле фильтра узкое: ${box.input}px`)
      assert.ok(box.list >= 416, `список уже 26rem: ${box.list}px`)
      assert.ok(box.right <= box.vw, `список уходит за край окна: ${box.right} > ${box.vw}`)
      assert.ok(box.itemHeight <= box.rowHeight + 1, `длинное название переносится: ${box.itemHeight}px против ${box.rowHeight}px`)
      await page.locator('.wt-filter-item', { hasText: 'Устройство вентилируемых фасадов' }).click()
      assert.equal(await input.inputValue(), 'Устройство вентилируемых фасадов')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('телефон: плашка «Неактивна» и чёрная черта; список видов работ в пределах экрана', async () => {
    const { page, errors, close } = await openPage(`${BASE}&shell=1`, { width: 390, height: 844 }, { isMobile: true, hasTouch: true })
    try {
      await inactiveTab(page).click()
      const mrow = page.locator('.cp-mrow', { hasText: 'Подрядчик 02' })
      await mrow.waitFor()
      assert.match(await mrow.getAttribute('class'), /\bis-inactive\b/)
      assert.equal(await mrow.locator('.cp-mrow-inactive').innerText(), 'Неактивна')
      await page.locator('.cp-tab', { hasText: /^Активные/ }).click()

      await page.locator('.wt-filter-input').click()
      await page.locator('.wt-filter-dropdown').waitFor()
      const box = await page.evaluate(() => {
        const r = document.querySelector('.wt-filter-dropdown').getBoundingClientRect()
        return { left: r.left, right: r.right, vw: window.innerWidth, scroll: document.documentElement.scrollWidth - window.innerWidth }
      })
      assert.ok(box.left >= 0 && box.right <= box.vw, `список вне экрана: ${box.left}–${box.right} из ${box.vw}`)
      assert.ok(box.scroll <= 0, `страница прокручивается вбок на ${box.scroll}px`)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
