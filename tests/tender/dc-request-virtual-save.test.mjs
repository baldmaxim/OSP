// «Заявки на ДС», длинный реестр (больше 120 заявок — в таблице только видимые строки): сумма и комментарий к статусу ОКС пишутся при
// уходе из поля, а строка, ушедшая за экран с фокусом в поле, снимается без blur — набранное не должно пропадать.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
describe('Заявки на ДС: набранное в строке, ушедшей за экран', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 180000 }, () => {
  let stand
  let browser
  before(async () => { stand = await startStand(REPO); browser = await chromium.launch({ ...launch, headless: true }) })
  after(async () => { await browser?.close(); await stand?.server.close() })

  for (const [name, query, field, text, column, want] of [
    ['сумма', '', '.dca-input', '777', 'amount_before', 777],
    ['комментарий к статусу ОКС', '&dcSubmission=1&asRole=udorojanie', '.dcr-sub-comment', 'Письмо 5', 'submission_comment', 'Письмо 5'],
  ]) {
    it(`${name}: строка ушла за экран — записано один раз`, async () => {
      const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
      await page.goto(`${stand.url}?route=/dc-requests&dcStats=1&dcMany=150&latency=10&shell=1${query}`)
      const row = page.locator('.dcr-table tbody tr').filter({ hasText: /ДС-m1(?![0-9])/ })
      await row.waitFor({ timeout: 120000 })
      await row.locator(field).first().click()
      await page.keyboard.type(text)
      await page.mouse.move(800, 700)
      for (let i = 0; i < 40 && await row.count(); i++) { await page.mouse.wheel(0, 900); await page.waitForTimeout(40) }
      assert.equal(await row.count(), 0, 'строка снята')
      await page.waitForFunction(([c, v]) => window.__fakeDb.dc_requests.find((r) => r.id === 'm1')[c] === v, [column, want], { timeout: 5000 })
      const writes = await page.evaluate(() => window.__supabaseStats.requests.filter((r) => r.table === 'dc_requests' && r.op === 'update').length)
      assert.equal(writes, 1)
      await page.close()
    })
  }
})
