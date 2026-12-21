// «Реестр по договорам» (/contracts/registry): плашки «Estimat» в реестре нет (10.12.2026, владелец: «Estimate галочку
// убрать»), и столбца «План. подписания» тоже (плановая дата с 18.12.2026 — в карточке договора, вкладка «Работа юриста»). Отметка в
// базе (миграция 20261211) не тронута. Стенд: contractsEstimat=1 — колонки Estimat есть, ctr-3 — ДС договора ctr-2.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const BASE = 'route=/contracts/registry&contracts=24&latency=0'
const ESTIMAT = `${BASE}&contractsEstimat=1`
const CHIP = '.estimat-chip'

describe('Договоры и ДС: без плашки Estimat и столбца «План. подписания»', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 300000 }, () => {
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

  const open = async (query, { viewport = { width: 1600, height: 1000 }, wait = '.contracts-table tbody tr.contract-row' } = {}) => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    await page.addInitScript(() => { try { localStorage.clear() } catch { /* нет */ } })
    await page.goto(`${stand.url}?${query}`)
    await page.locator(wait).first().waitFor({ timeout: 120000 })
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  // Строка договора по номеру: «2/26» не должно находить «12/26».
  const rowOf = (page, number) => page.locator('.contracts-table tbody tr.contract-row', { hasText: new RegExp(`(?<![0-9])${number}/26`) }).first()

  it('строка договора и ДС — без плашки; столбцов Estimat и «План. подписания» нет', async () => {
    const { page, errors, close } = await open(ESTIMAT)
    try {
      assert.equal(await page.locator(CHIP).count(), 0)
      assert.equal(await page.locator('.contracts-table thead th', { hasText: 'Estimat' }).count(), 0)
      assert.equal(await page.locator('.contracts-table thead th', { hasText: 'подписания' }).count(), 0)
      assert.equal(await page.locator('.contracts-table col.cg-planned').count(), 0)
      await rowOf(page, 2).click()
      await page.locator('.contract-expanded-row').first().waitFor({ timeout: 20000 })
      assert.equal(await page.locator('.contract-expanded-row .ce2-ds').count(), 1, 'под договором — его ДС')
      assert.equal(await page.locator(`.contract-expanded-row ${CHIP}`).count(), 0, 'у ДС плашки тоже нет')
      assert.equal(await page.locator('.contract-expanded-row', { hasText: /План\. подписания/ }).count(), 0,
        'плановой даты в раскрытой строке нет — она в карточке документа')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('телефон: в карточке плашки нет', async () => {
    const { page, errors, close } = await open(ESTIMAT, { viewport: { width: 390, height: 800 }, wait: '.mcard' })
    try {
      assert.equal(await page.locator(`.mcard ${CHIP}`).count(), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
