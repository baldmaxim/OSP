// Карточка контрагента, вкладка «Общая информация» на узком телефоне: выпадающий список НДС не распирает тело карточки —
// на 320 и 390 px прокрутки вбок нет, на 1280 px список прежней ширины (не уже 9rem).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const BASE = 'route=/general/counterparties&cps=6&cpContacts=1&cpCard=1&items=20&latency=0'

describe('Карточка контрагента на узком экране', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  // Ширина тела карточки против ширины содержимого и положение списка НДС внутри своей ячейки.
  const measure = (page) => page.evaluate(() => {
    const body = document.querySelector('.cp-detail-body')
    const select = document.querySelector('select.cpg-vat-select')
    const box = select.getBoundingClientRect()
    const cell = select.closest('.cpg-field-value').getBoundingClientRect()
    return {
      overflow: body.scrollWidth - body.clientWidth,
      page: document.documentElement.scrollWidth - window.innerWidth,
      selectWidth: box.width,
      beyondCell: box.right - cell.right,
      rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
    }
  })

  for (const width of [320, 390]) {
    it(`телефон ${width}: вкладка «Общая информация» без прокрутки вбок, список НДС помещается в строку`, async () => {
      const context = await browser.newContext({ locale: 'ru-RU', viewport: { width, height: 800 }, isMobile: true, hasTouch: true })
      const page = await context.newPage()
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      try {
        await page.goto(`${stand.url}?${BASE}&shell=1`, { timeout: 120000 })
        const row = page.locator('.cp-mrow', { hasText: 'Подрядчик 01' })
        await row.waitFor({ timeout: 120000 })
        await row.locator('.cp-mrow-open').click()
        await page.locator('select.cpg-vat-select').waitFor()
        await page.locator('.cpg-contract-card').first().waitFor()
        const m = await measure(page)
        assert.ok(m.overflow <= 0, `тело карточки шире на ${m.overflow}px`)
        assert.ok(m.page <= 0, `страница шире экрана на ${m.page}px`)
        assert.ok(m.beyondCell <= 0.5, `список НДС выходит за ячейку на ${m.beyondCell}px`)
        assert.equal(await page.locator('select.cpg-vat-select').inputValue(), '22')
        assert.deepEqual(errors, [])
      } finally {
        await context.close()
      }
    })
  }

  it('компьютер 1280: список НДС прежней ширины (не уже 9rem), прокрутки вбок нет', async () => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width: 1280, height: 900 } })
    const page = await context.newPage()
    try {
      await page.goto(`${stand.url}?${BASE}`, { timeout: 120000 })
      const row = page.locator('table.compact-table tbody tr.table-row', { hasText: 'Подрядчик 01' })
      await row.waitFor({ timeout: 120000 })
      await row.locator('.company-name').click()
      await page.locator('select.cpg-vat-select').waitFor()
      const m = await measure(page)
      assert.ok(Math.abs(m.selectWidth - 9 * m.rem) < 1, `ширина списка НДС ${m.selectWidth}px`)
      assert.ok(m.overflow <= 0, `тело карточки шире на ${m.overflow}px`)
    } finally {
      await context.close()
    }
  })
})
