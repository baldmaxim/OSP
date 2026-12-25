// «Реестр по договорам» (/contracts/registry): «Добавить договор» → тип ДС — изменяемый документ выбирают в форме (24.12.2026; раньше
// поле стояло «не выбран» без выбора, и сохранить ДС было нельзя). ID ДС — ID договора и № ДС (2.1): в списке, поиске, адресе ?id=.
// Стенд: contracts=30, у каждого третьего договора — ДС на изменение ВОР (ctr-3 к ctr-2, «в работе»).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const ROWS = '.contracts-table tbody tr.contract-row'

describe('Договоры и ДС: выбор изменяемого документа и ID ДС', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 300000 }, () => {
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

  const open = async ({ viewport = { width: 1600, height: 1000 }, route = '/contracts/registry', wait = ROWS } = {}) => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport })
    const page = await context.newPage()
    const errors = []
    const dialogs = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('dialog', (d) => { dialogs.push(d.message()); d.accept() })
    await page.goto(`${stand.url}?route=${encodeURIComponent(route)}&contracts=30&latency=0`)
    await page.locator(wait).first().waitFor({ timeout: 120000 })
    return { page, errors, dialogs, close: () => context.close().catch(() => {}) }
  }
  const openDsForm = async (page, type) => {
    await page.getByRole('button', { name: /Добавить/ }).first().click()
    await page.locator('.modal select[name="record_type"]').selectOption(type)
  }
  const trigger = (page) => page.locator('.modal .contract-parent-picker .fdrop-trigger')
  const options = (page) => page.locator('.fdrop-panel .fdrop-option')

  it('ДС на изменение ВОР: документ находят по ID, объект и стороны подставляются, ДС сохраняется к нему', async () => {
    const { page, errors, dialogs, close } = await open()
    try {
      await openDsForm(page, 'ds_vor')
      assert.match(await trigger(page).innerText(), /Выберите договор или ДС/)
      await page.locator('.modal input[name="contract_number"]').fill('7')
      await trigger(page).click()
      // Договор 2 занят незавершённым ДС 2.3.26 — виден с причиной, не выбирается.
      await page.locator('.fdrop-panel .fdrop-search').fill('2')
      assert.match(await options(page).first().innerText(), /ID 2 · № 2\/26 · Договор/)
      assert.equal(await options(page).first().isDisabled(), true)
      assert.match(await options(page).first().innerText(), /ДС ID 2\.3\.26 ещё не завершено/)
      await page.locator('.fdrop-panel .fdrop-search').fill('4')
      await options(page).first().click()
      assert.match(await trigger(page).innerText(), /ID 4 · № 4\/26 · Договор/)
      assert.equal(await page.locator('.modal input[name="contract_number"]').inputValue(), '7', 'набранный № ДС не стёрт')
      await page.locator('.modal button[type="submit"]').click()
      await page.locator('.modal').waitFor({ state: 'detached' })
      const saved = await page.evaluate(() => window.__fakeDb.contracts.find((c) => c.contract_number === '7'))
      assert.equal(saved?.parent_contract_id, 'ctr-4')
      assert.equal(saved?.record_type, 'ds_vor')
      assert.equal(saved?.object_id, await page.evaluate(() => window.__fakeDb.contracts.find((c) => c.id === 'ctr-4').object_id))
      assert.deepEqual(dialogs, [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('доп. работы: в списке только договоры, занятых веток нет; телефон — список в пределах экрана', async () => {
    const { page, errors, close } = await open()
    try {
      // Телефон — тем же окном: форма одна, меняется только ширина.
      await openDsForm(page, 'ds_extra')
      await page.setViewportSize({ width: 390, height: 844 })
      await trigger(page).click()
      const texts = await options(page).allInnerTexts()
      assert.equal(texts.length, 20)
      assert.equal(texts.every((t) => /· Договор/.test(t)), true)
      const box = await page.locator('.fdrop-panel').boundingBox()
      assert.ok(box.x >= 0 && box.x + box.width <= 390, `список за краем: ${JSON.stringify(box)}`)
      await options(page).first().click()
      assert.match(await trigger(page).innerText(), /Договор/)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('поиск реестра и адрес ?id= понимают ID ДС нового вида и прежний', async () => {
    const { page, errors, close } = await open()
    try {
      await page.getByPlaceholder('№, контрагент, работы, ID').fill('2.3.26')
      await page.locator('[data-ds-row="ctr-3"].is-hit').waitFor()
      assert.equal(await page.locator(ROWS).count(), 1)
      assert.deepEqual(errors, [])
    } finally { await close() }
    for (const id of ['3', '2.3.26']) {
      const o = await open({ route: `/contracts/registry?id=${id}` })
      try {
        await o.page.locator('[data-ds-row="ctr-3"].is-hit').waitFor()
        assert.equal(await o.page.getByText('ДС ID 2.3.26').count(), 1, `?id=${id}`)
      } finally { await o.close() }
    }
  })
})
