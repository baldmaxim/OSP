// «Заявки на проверку ДП/ДС», волна 1 (29.12.2026): карточка доски, статус в окне, примечание. Страница в Chromium (стенд
// tests/tender/ui, route=/doc-check-requests&docCheck=1):
//   • карточка — двумя строками, контрагент («Без контрагента») и документ; длинное название документ не вытесняет;
//   • примечания нет на карточке доски и карточке реестра в телефоне, в таблице реестра и окне оно есть, поиск по нему работает;
//   • статус в окне — выпадающим списком: мышью и с клавиатуры, Escape закрывает список, а не окно; без права правки и у
//     удалённой заявки не открывается; на телефоне список в пределах экрана, длинное название читается целиком.
// Поля формы — doc-check-create и doc-check-board. Названия и люди стенда вымышленные.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const LONG_NAME = 'Общество с ограниченной ответственностью «Специализированное строительно-монтажное управление отделочных работ номер семнадцать»'
const SCAN = 'Ожидаем скан ДП/ДС, подписанного в бумажном виде'

describe('Заявки на проверку ДП/ДС: карточка, статус в окне, примечание', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 300000 }, () => {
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

  const open = async (extra = '', { viewport = { width: 1440, height: 900 } } = {}) => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    await page.goto(`${stand.url}?route=/doc-check-requests&docCheck=1&latency=0${extra}`)
    await page.locator('.dc-board, .dc-error').first().waitFor({ timeout: 120000 })
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  const card = (page, id) => page.locator(`.dc-column .dc-card[data-id="${id}"]`)
  const modal = (page) => page.locator('.dc-detail-modal')
  const field = (page) => modal(page).locator('.dc-status-picker .fdrop-trigger')
  const list = (page) => page.locator('.fdrop-panel')
  const statusOf = (page, id) => page.evaluate((x) => window.__fakeDb.doc_check_requests.find((r) => r.id === x).status, id)
  const text = async (locator) => (await locator.innerText()).replace('▾', '').trim()
  // Обрезан ли текст внутри своего блока (многоточие или скрытый остаток).
  const clipped = (locator) => locator.evaluate((el) => [el, ...el.querySelectorAll('*')]
    .some((e) => getComputedStyle(e).overflow !== 'visible' && (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1)))

  it('карточка: контрагент и под ним документ; «Без контрагента»; длинное название документ не вытесняет', async () => {
    const { page, errors, close } = await open()
    try {
      const two = card(page, 'dcr-2')
      assert.equal(await two.locator('.dc-card-name').textContent(), 'Подрядчик 02')
      assert.equal(await two.locator('.dc-card-doc').textContent(), 'ДП № СУ2-001')
      const [name, doc] = [await two.locator('.dc-card-name').boundingBox(), await two.locator('.dc-card-doc').boundingBox()]
      assert.ok(doc.y >= name.y + name.height - 1, 'документ — строкой ниже')
      assert.equal(await two.getByRole('button', { name: 'Подрядчик 02 ДП № СУ2-001' }).count(), 1, 'кнопка называет заявку')
      await two.click()
      assert.equal(await modal(page).locator('.dc-detail-head h3').textContent(), 'Подрядчик 02 / ДП № СУ2-001', 'шапка окна прежняя')
      await modal(page).locator('.modal-close').click()

      // Заявки перечитываются при возврате на вкладку (не чаще раза в 30 с) — подменяем названия в «базе» до этого.
      await page.evaluate((long) => {
        const rows = window.__fakeDb.doc_check_requests
        const by = (id) => rows.find((r) => r.id === id)
        by('dcr-2').counterparties = { id: 'cp-2', name: long }
        by('dcr-2').doc_date = '2026-12-01'
        Object.assign(by('dcr-1'), { counterparty_id: null, counterparties: null, doc_type: 'dp_conclusion', doc_number: null })
        const real = Date.now.bind(Date)
        Date.now = () => real() + 120000
        window.dispatchEvent(new Event('focus'))
      }, LONG_NAME)
      await two.locator('.dc-card-name', { hasText: 'Общество' }).waitFor()

      assert.equal(await two.locator('.dc-card-name').getAttribute('title'), LONG_NAME, 'полное название — в подсказке')
      const lines = await two.locator('.dc-card-name').evaluate((el) => el.clientHeight / parseFloat(getComputedStyle(el).lineHeight))
      assert.ok(lines <= 2.1, `название — не больше двух строк: ${lines}`)
      assert.equal(await two.locator('.dc-card-doc').textContent(), 'ДП № СУ2-001 от 01.12.2026')
      const [box, line] = [await two.boundingBox(), await two.locator('.dc-card-doc').boundingBox()]
      assert.ok(line.height > 10 && line.y + line.height <= box.y + box.height, 'строка документа видна')

      const bare = card(page, 'dcr-1')
      assert.equal(await bare.locator('.dc-card-name').textContent(), 'Без контрагента')
      assert.equal(await bare.locator('.dc-card-doc').textContent(), 'Заключение ДП')
      assert.equal(await bare.locator('.dc-card-name').getAttribute('title'), null)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('примечания нет на карточке доски; в таблице реестра и окне оно есть, поиск по нему находит заявку', async () => {
    const { page, errors, close } = await open()
    try {
      assert.doesNotMatch(await card(page, 'dcr-2').textContent(), /ред\. формата/)
      await page.locator('.dc-search').fill('ред. формата')
      await card(page, 'dcr-2').waitFor()
      assert.equal(await page.locator('.dc-column .dc-card').count(), 1)
      await card(page, 'dcr-2').click()
      assert.match(await modal(page).locator('.dc-box-text').first().textContent(), /нет ред\. формата договора/)
      await modal(page).locator('.modal-close').click()
      await page.getByRole('group', { name: 'Вид' }).getByRole('button', { name: 'Реестр', exact: true }).click()
      assert.match(await page.locator('.dc-table .dc-row-notes').first().textContent(), /нет ред\. формата договора/)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('телефон: в карточке реестра примечания нет, поиск по нему находит; список статусов — в пределах экрана, текст целиком', async () => {
    const { page, errors, close } = await open('&shell=1', { viewport: { width: 390, height: 844 } })
    try {
      await page.getByRole('group', { name: 'Вид' }).getByRole('button', { name: 'Реестр', exact: true }).click()
      await page.locator('.dc-search').fill('ред. формата')
      await page.locator('.dc-mcards .mcard[data-dc-open="dcr-2"]').waitFor()
      assert.equal(await page.locator('.dc-mcards .mcard').count(), 1)
      assert.equal(await page.locator('.dc-mcards .mcard-desc').count(), 0)
      assert.doesNotMatch(await page.locator('.dc-mcards').textContent(), /ред\. формата/)
      await page.locator('.dc-mcards .mcard').click()
      await field(page).click()
      const scan = list(page).getByRole('option', { name: SCAN })
      await scan.scrollIntoViewIfNeeded()
      const box = await list(page).boundingBox()
      assert.ok(box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 844, `список на экране: ${JSON.stringify(box)}`)
      assert.equal(await clipped(scan), false, 'длинное название в списке — целиком')
      await scan.click()
      await list(page).waitFor({ state: 'detached' })
      assert.equal(await statusOf(page, 'dcr-2'), 'awaiting_scan')
      assert.equal(await text(field(page)), SCAN)
      assert.equal(await clipped(field(page)), false, 'и в поле — целиком')
      const trigger = await field(page).boundingBox()
      assert.ok(trigger.x + trigger.width <= 390 && trigger.height >= 40, `поле под палец: ${JSON.stringify(trigger)}`)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('статус мышью: одно поле с цветом колонки, список над окном, выбор сохраняется сразу', async () => {
    const { page, errors, close } = await open()
    try {
      await card(page, 'dcr-2').click()
      assert.equal(await text(field(page)), 'В работе')
      assert.equal(await field(page).getAttribute('aria-label'), 'Статус: В работе')
      const dot = () => field(page).locator('.dc-status-mark').evaluate((el) => getComputedStyle(el).backgroundColor)
      assert.equal(await dot(), 'rgb(245, 158, 11)')
      await field(page).click()
      assert.equal(await page.getByRole('listbox', { name: 'Статус' }).count(), 1, 'список назван')
      assert.equal(await list(page).getByRole('option').count(), 9)
      assert.equal(await list(page).getByRole('option', { selected: true }).textContent(), 'В работе✓')
      // Список не обрезан окном и лежит поверх него: в центре каждого пункта — он сам.
      const covered = await list(page).getByRole('option').evaluateAll((els) => els.filter((el) => {
        const r = el.getBoundingClientRect()
        return !el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
      }).map((el) => el.textContent))
      assert.deepEqual(covered, [], 'все девять пунктов видны без прокрутки')
      await list(page).getByRole('option', { name: 'Завершено' }).click()
      await list(page).waitFor({ state: 'detached' })
      await page.waitForFunction(() => window.__fakeDb.doc_check_requests.find((r) => r.id === 'dcr-2').status === 'done')
      assert.equal(await text(field(page)), 'Завершено')
      assert.equal(await dot(), 'rgb(22, 163, 74)')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('статус с клавиатуры: открыть, стрелками, Enter; Escape закрывает список, а окно остаётся', async () => {
    const { page, errors, close } = await open()
    try {
      await card(page, 'dcr-2').click()
      const focused = () => page.evaluate(() => document.activeElement.textContent.replace(/[✓▾]/g, '').trim())
      await field(page).focus()
      await page.keyboard.press('Enter')
      await list(page).waitFor()
      assert.equal(await focused(), 'В работе', 'фокус — на текущем статусе')
      await page.keyboard.press('ArrowDown')
      assert.equal(await focused(), 'Выгрузка по ЭДО')
      await page.keyboard.press('ArrowUp')
      await page.keyboard.press('ArrowUp')
      assert.equal(await focused(), 'Новые заявки')
      await page.keyboard.press('End')
      assert.equal(await focused(), SCAN)
      await page.keyboard.press('Home')
      assert.equal(await focused(), 'Отмена заявки')
      await page.keyboard.press('Escape')
      await list(page).waitFor({ state: 'detached' })
      assert.equal(await modal(page).count(), 1, 'окно на месте')
      assert.equal(await statusOf(page, 'dcr-2'), 'in_progress')
      assert.equal(await field(page).evaluate((el) => el === document.activeElement), true, 'фокус — снова на поле')

      await page.keyboard.press('ArrowDown')
      await list(page).waitFor()
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Enter')
      await list(page).waitFor({ state: 'detached' })
      await page.waitForFunction(() => window.__fakeDb.doc_check_requests.find((r) => r.id === 'dcr-2').status === 'edo')
      assert.equal(await field(page).evaluate((el) => el === document.activeElement), true)

      await page.keyboard.press('Space')
      await list(page).waitFor()
      await page.keyboard.press('Tab')
      await list(page).waitFor({ state: 'detached' })
      assert.equal(await page.evaluate(() => !!document.activeElement.closest('.dc-detail-modal')), true, 'Tab остаётся в окне')
      assert.equal(await statusOf(page, 'dcr-2'), 'edo')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('без права правки и в удалённой заявке статус виден, но не открывается', async () => {
    const viewer = await open('&canEdit=0')
    try {
      await card(viewer.page, 'dcr-2').click()
      assert.equal(await text(field(viewer.page)), 'В работе')
      assert.equal(await field(viewer.page).isDisabled(), true)
      assert.equal(await field(viewer.page).locator('.fdrop-arrow').isVisible(), false)
      assert.equal(await field(viewer.page).evaluate((el) => getComputedStyle(el).opacity), '1', 'не бледнее обычного')
      assert.deepEqual(viewer.errors, [])
    } finally { await viewer.close() }

    const { page, errors, close } = await open()
    try {
      await page.locator('.dc-mode-toggle--deleted').click()
      await page.locator('.dc-table tbody tr', { hasText: 'ДС № 9' }).click()
      await modal(page).waitFor()
      assert.equal(await text(field(page)), 'Новые заявки')
      assert.equal(await field(page).isDisabled(), true)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
