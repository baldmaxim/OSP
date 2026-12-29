// Обязательное окно по заявкам доски (решение владельца 29.12.2026, миграция 20270426): исполнитель (ДП, ДС, «Заключение ДП»),
// ответственный за согласование ПСДЦ, ответственный инженер тендера. Правила без браузера и окно в Chromium (стенд tests/tender/ui,
// dp-stand.jsx; уведомления «базы» — seed.js, dpWhy=повод:заявка). Кого оповещает база — doc-check-alert-reasons-db.test.mjs;
// окно получателей новых заявок и прежние случаи исполнителя — dp-requests.test.mjs. Люди и объекты вымышленные.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import { assignAlertKey, assignTitle, groupAssignAlerts, normalizeAssignAlert } from '../../src/utils/dpRequests.js'

const launch = browserLaunchOptions()
const MIN = 60_000

const row = (id, reason, extra) => ({ request_id: id, reason, alerted_at: '2026-11-23T09:00:00Z', ...extra })

describe('Окно назначений: правила без браузера', () => {
  it('строка прежней базы (без повода и вида) — исполнитель «Заключения ДП»; ключ закрытого — заявка, повод и время', () => {
    const old = normalizeAssignAlert({ request_id: 'a', alerted_at: 't1' })
    assert.deepEqual([old.reason, old.doc_type], ['assignee', 'dp_conclusion'])
    assert.equal(normalizeAssignAlert({ request_id: 'a', reason: 'psdc', doc_type: 'ds' }).doc_type, 'ds')
    assert.equal(assignAlertKey(old), 'a|assignee|t1')
    assert.notEqual(assignAlertKey({ ...old, alerted_at: 't2' }), assignAlertKey(old))
    assert.notEqual(assignAlertKey({ ...old, reason: 'psdc' }), assignAlertKey(old))
  })

  it('одна заявка — одна карточка: поводы по порядку, «Назначил(а)» — только у назначений, без повторов', () => {
    const cards = groupAssignAlerts([
      row('a', 'tender_engineer', { assigned_by_name: 'Привязавший' }),
      row('b', 'psdc', { assigned_by_name: 'Нина' }),
      row('a', 'psdc', { assigned_by_name: 'Нина' }),
      row('a', 'assignee', { assigned_by_name: 'Нина' }),
    ])
    assert.deepEqual(cards.map((c) => [c.request_id, c.reasons, c.assigners]), [
      ['a', ['assignee', 'psdc', 'tender_engineer'], ['Нина']],
      ['b', ['psdc'], ['Нина']],
    ])
  })

  it('заголовок: один повод называет его, разные — нейтрально', () => {
    const title = (...rows) => assignTitle(groupAssignAlerts(rows))
    assert.equal(title(row('a', 'assignee')), 'Вас назначили исполнителем')
    assert.equal(title(row('a', 'assignee'), row('b', 'assignee')), 'Вас назначили исполнителем: 2 заявки')
    assert.equal(title(row('a', 'psdc')), 'Вас назначили ответственным за согласование ПСДЦ')
    assert.equal(title(row('a', 'tender_engineer')), 'Заявка на заключение договора подряда по вашему тендеру')
    assert.equal(title(row('a', 'tender_engineer'), row('b', 'tender_engineer')), 'Заявки на заключение договора подряда по вашим тендерам: 2 заявки')
    assert.equal(title(row('a', 'assignee'), row('a', 'psdc')), 'Заявка для вас')
    assert.equal(title(row('a', 'assignee'), row('b', 'psdc'), row('c', 'psdc')), 'Для вас 3 заявки')
  })
})

describe('Окно назначений: страницы', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 300000 }, () => {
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

  const as = (role) => `&asRole=${role}&asUser=${role}-1&asName=Тестов%20Тест`
  // Без &dpRecipient=1 вошедший в получателях новых заявок не числится. clock — часы страницы под управлением теста.
  const open = async (extra, { ready = '.dpa-dialog', clock = false, viewport = { width: 1440, height: 900 } } = {}) => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    if (clock) await page.clock.install()
    const recipient = extra.includes('dpRecipient=') ? '' : '&dpRecipient=0'
    await page.goto(`${stand.url}?route=/stand/dp-alert&docCheck=1&dcDpc=1&latency=0${recipient}${extra}`)
    await page.locator(ready).first().waitFor({ timeout: 120000 })
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  const dialog = (page) => page.locator('.dpa-dialog')
  const card = (page, id) => page.locator(`.dpa-card[data-request="${id}"]`)
  const capacity = (page, id) => card(page, id).locator('.dpa-capacity li').allInnerTexts()
  const wake = (page) => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  const calls = (page) => page.evaluate(() => window.__assignCalls)
  const callsReach = (page, n) => page.waitForFunction((x) => window.__assignCalls >= x, n)

  it('исполнитель «Проверки ДС»: заголовок называет повод, вид — на карточке, про договор при подаче не обещаем', async () => {
    const { page, errors, close } = await open(`&dpWhy=assignee:dcr-1${as('lawyer')}`)
    try {
      assert.equal(await page.locator('#dpa-title').innerText(), 'Вас назначили исполнителем')
      assert.equal(await card(page, 'dcr-1').locator('.dpa-kind').innerText(), 'ДС')
      const text = await dialog(page).innerText()
      assert.match(text, /Заявка в «Заявках на проверку ДП\/ДС»\./)
      assert.match(text, /ДС\s*в реестре не создано/)
      assert.doesNotMatch(text, /заключение ДП|заключение договор|создаётся сам|появится/)
      assert.match(text, /Назначил\(а\)\s*Начальникова Нина/)
      assert.equal(await dialog(page).locator('.dpa-capacity').count(), 0, 'повод уже в заголовке')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('ответственный за согласование ПСДЦ по «Проверке ДП»: вид «ДП», договор реестра с кнопкой', async () => {
    const { page, errors, close } = await open(`&dpWhy=psdc:dcr-2:555${as('economist')}`)
    try {
      assert.equal(await page.locator('#dpa-title').innerText(), 'Вас назначили ответственным за согласование ПСДЦ')
      assert.equal(await card(page, 'dcr-2').locator('.dpa-kind').innerText(), 'ДП')
      assert.match(await dialog(page).innerText(), /Договор\s*в «Реестре по договорам», ID 555/)
      assert.equal(await dialog(page).getByRole('button', { name: 'Открыть договор' }).count(), 1)
      await dialog(page).getByRole('button', { name: 'Открыть заявку' }).click()
      await page.waitForFunction(() => window.__assignAcks.length === 1)
      await page.locator('.dc-detail-modal').waitFor()
      assert.match(await page.locator('.dc-detail-modal').innerText(), /СУ2-001/, 'открыта та же заявка')
      assert.equal(await dialog(page).count(), 0)
      assert.deepEqual(await page.evaluate(() => window.__assignAcks), [['dcr-2']])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('инженер тендера: «Заявка на заключение договора подряда по вашему тендеру», без «Назначил(а)»; про договор при подаче — когда он есть', async () => {
    const { page, errors, close } = await open(`&dpWhy=tender_engineer:dcr-dpc-2:4321${as('engineer')}`)
    try {
      assert.equal(await page.locator('#dpa-title').innerText(), 'Заявка на заключение договора подряда по вашему тендеру')
      assert.equal(await card(page, 'dcr-dpc-2').locator('.dpa-kind').innerText(), 'Заключение ДП')
      const text = await dialog(page).innerText()
      assert.match(text, /Заявка на заключение договора в «Заявках на проверку ДП\/ДС»\. Договор в «Реестре по договорам» создаётся сам при подаче заявки\./)
      assert.doesNotMatch(text, /Назначил\(а\)|назначили/)
      await page.keyboard.press('Escape')
      await page.mouse.click(5, 5)
      assert.equal(await dialog(page).isVisible(), true, 'закрывается только кнопкой')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('разные поводы в одном окне: заголовок нейтральный, повод на каждой карточке; два повода одной заявки — одна карточка', async () => {
    const { page, errors, close } = await open(`&dpWhy=psdc:dcr-2,assignee:dcr-2,tender_engineer:dcr-dpc-2${as('economist')}`)
    try {
      assert.equal(await page.locator('#dpa-title').innerText(), 'Для вас 2 заявки')
      assert.equal(await dialog(page).locator('.dpa-card').count(), 2)
      assert.deepEqual(await capacity(page, 'dcr-2'), ['Вас назначили исполнителем', 'Вас назначили ответственным за согласование ПСДЦ'])
      assert.deepEqual(await capacity(page, 'dcr-dpc-2'), ['Заявка на заключение договора подряда по вашему тендеру'])
      // Tab ходит только по кнопкам окна.
      for (let i = 0; i < 4; i++) {
        await page.keyboard.press('Tab')
        assert.equal(await page.evaluate(() => !!document.activeElement.closest('.dpa-dialog')), true)
      }
      await dialog(page).getByRole('button', { name: 'Понятно' }).click()
      await dialog(page).waitFor({ state: 'detached' })
      await page.waitForFunction(() => window.__assignAcks.length === 1)
      assert.deepEqual(await page.evaluate(() => window.__assignAcks), [['dcr-2', 'dcr-dpc-2']], 'заявка — один раз')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('прежние функции без повода и вида — окно исполнителя «Заключения ДП», как раньше', async () => {
    const { page, errors, close } = await open(`&dpAssigned=1&dpOldRows=1${as('lawyer')}`)
    try {
      assert.equal(await page.locator('#dpa-title').innerText(), 'Вас назначили исполнителем')
      assert.equal(await card(page, 'dcr-dpc-2').locator('.dpa-kind').innerText(), 'Заключение ДП')
      assert.match(await dialog(page).innerText(), /в «Реестре по договорам», ID 4321/)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('вместе с новыми заявками: одно окно двумя частями, «Понятно» гасит обе', async () => {
    const { page, errors, close } = await open(`&dpWhy=psdc:dcr-2&dpAlerts=1&dpRecipient=1${as('economist')}`)
    try {
      await page.locator('.dpa-card[data-kind="new"]').waitFor()
      await page.locator('.dpa-card[data-kind="assigned"]').waitFor()
      assert.equal(await page.locator('#dpa-title').innerText(), 'Заявки для вас', 'среди назначений не только «Заключение ДП»')
      assert.deepEqual(await dialog(page).locator('h3.dpa-section').allTextContents(), ['Ваши заявки', 'Новые заявки'])
      assert.match(await dialog(page).innerText(), /Есть заявки для вас и новые заявки — всё в «Заявках на проверку ДП\/ДС»\./)
      assert.deepEqual(await capacity(page, 'dcr-2'), ['Вас назначили ответственным за согласование ПСДЦ'])
      await dialog(page).getByRole('button', { name: 'Понятно' }).click()
      await page.waitForFunction(() => window.__assignAcks.length === 1 && window.__dpAcks.length === 1)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('закрытое на этой вкладке: тот же ответ окна не возвращает; назначили снова или появился другой повод — окно снова', async () => {
    const { page, errors, close } = await open(`&dpWhy=assignee:dcr-1${as('lawyer')}`)
    try {
      await dialog(page).getByRole('button', { name: 'Понятно' }).click()
      await dialog(page).waitFor({ state: 'detached' })
      // Ответ на запрос, ушедший до «Понятно»: то же уведомление.
      await page.evaluate(() => window.__addAssigned('dcr-1', 'assignee'))
      let n = await calls(page)
      await wake(page)
      await callsReach(page, n + 1)
      await page.waitForTimeout(300)
      assert.equal(await dialog(page).count(), 0)
      await page.evaluate(() => window.__addAssigned('dcr-1', 'assignee', { alerted_at: '2026-11-24T09:00:00Z' }))
      await wake(page)
      await dialog(page).waitFor()
      await dialog(page).getByRole('button', { name: 'Понятно' }).click()
      await dialog(page).waitFor({ state: 'detached' })
      n = await calls(page)
      await page.evaluate(() => window.__addAssigned('dcr-1', 'psdc'))
      await wake(page)
      await callsReach(page, n + 1)
      await dialog(page).waitFor()
      assert.equal(await page.locator('#dpa-title').innerText(), 'Вас назначили ответственным за согласование ПСДЦ')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  const ready = { ready: '[data-testid="other-page"]', clock: true }

  for (const role of ['lawyer', 'economist', 'engineer']) {
    it(`${role} спрашивает раз в 30 секунд`, async () => {
      const { page, errors, close } = await open(as(role), ready)
      try {
        await callsReach(page, 1)
        await page.clock.runFor(31_000)
        await callsReach(page, 2)
        await page.clock.runFor(30_000)
        await callsReach(page, 3)
        assert.deepEqual(errors, [])
      } finally { await close() }
    })
  }

  for (const role of ['construction_manager', 'udorojanie', 'admin']) {
    it(`${role} спрашивает при входе и не чаще раза в 10 минут`, async () => {
      const { page, errors, close } = await open(`${as(role)}&dpWhy=tender_engineer:dcr-dpc-2`)
      try {
        assert.equal(await page.locator('#dpa-title').innerText(), 'Заявка на заключение договора подряда по вашему тендеру', 'окно — при входе')
      } finally { await close() }
      const quiet = await open(as(role), ready)
      try {
        await callsReach(quiet.page, 1)
        await quiet.page.clock.runFor(9 * MIN)
        await wake(quiet.page)
        assert.equal(await calls(quiet.page), 1)
        await quiet.page.clock.runFor(2 * MIN)
        await callsReach(quiet.page, 2)
        assert.equal(await calls(quiet.page), 2)
        assert.deepEqual(errors.concat(quiet.errors), [])
      } finally { await quiet.close() }
    })
  }

  it('редко спрашивающая роль: сбой сети при входе — повтор на следующем такте, потом снова раз в 10 минут', async () => {
    const { page, errors, close } = await open(`${as('construction_manager')}&dpWhy=tender_engineer:dcr-dpc-2&dpAssignFail=1`, ready)
    try {
      await callsReach(page, 1)
      await page.waitForTimeout(300)
      assert.equal(await dialog(page).count(), 0)
      await page.clock.runFor(31_000)
      await callsReach(page, 2)
      await dialog(page).waitFor({ timeout: 10000 })
      await page.clock.runFor(2 * MIN)
      await wake(page)
      await page.waitForTimeout(300)
      assert.equal(await calls(page), 2, 'после удачного ответа — прежняя пауза')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('редко спрашивающая роль: «прочитано» не записалось — окно вернулось на следующем такте', async () => {
    const { page, errors, close } = await open(`${as('construction_manager')}&dpWhy=tender_engineer:dcr-dpc-2&dpAckFail=1`, { clock: true })
    try {
      await dialog(page).getByRole('button', { name: 'Понятно' }).click()
      await dialog(page).waitFor({ state: 'detached' })
      await page.waitForFunction(() => window.__assignAcks.length === 1)
      await page.waitForTimeout(300)
      await page.clock.runFor(31_000)
      await dialog(page).waitFor({ timeout: 10000 })
      await dialog(page).getByRole('button', { name: 'Понятно' }).click()
      await page.waitForFunction(() => window.__assignAcks.length === 2)
      await page.clock.runFor(11 * MIN)
      await page.waitForTimeout(300)
      assert.equal(await dialog(page).count(), 0, 'записалось — окна больше нет')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('подрядчик не спрашивает вовсе; при «просмотре от имени роли» окна нет', async () => {
    for (const extra of [as('contractor'), `${as('lawyer')}&rolePreview=1`]) {
      const { page, errors, close } = await open(`${extra}&dpWhy=assignee:dcr-1`, ready)
      try {
        await page.clock.runFor(11 * MIN)
        await wake(page)
        await page.waitForTimeout(300)
        assert.equal(await calls(page), 0, extra)
        assert.equal(await dialog(page).count(), 0)
        assert.deepEqual(errors, [])
      } finally { await close() }
    }
  })

  it('функций окна нет: экономист не спрашивает повторно, окно молчит', async () => {
    const { page, errors, close } = await open(`${as('economist')}&dpAssignMissing=1`, ready)
    try {
      await callsReach(page, 1)
      await page.clock.runFor(2 * MIN)
      await wake(page)
      await page.waitForTimeout(300)
      assert.equal(await calls(page), 1)
      assert.equal(await dialog(page).count(), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('телефон: смешанное окно без прокрутки вбок, кнопки видны', async () => {
    const { page, errors, close } = await open(`&dpWhy=psdc:dcr-2:555,assignee:dcr-2,tender_engineer:dcr-dpc-2${as('economist')}`,
      { viewport: { width: 390, height: 844 } })
    try {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0)
      assert.equal(await dialog(page).locator('.dpa-list').evaluate((el) => el.scrollWidth - el.clientWidth), 0)
      assert.equal(await page.getByRole('button', { name: 'Понятно' }).isVisible(), true)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
