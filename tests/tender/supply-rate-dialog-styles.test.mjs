// Окно «Расценка» (SupplyRateDetails.css) и окна Signal (SignalReviewDialog.css) раньше делили классы srd-*: стили лежат в документе до
// его перезагрузки, поэтому после реестра договоров окно расценки менялось, а после расценок — окна Signal.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
describe('Окно «Расценка» не зависит от стилей окон Signal', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 120000 }, () => {
  let stand
  let browser
  before(async () => { stand = await startStand(REPO); browser = await chromium.launch({ ...launch, headless: true }) })
  after(async () => { await browser?.close(); await stand?.server.close() })

  it('после реестра договоров окно такое же, как сразу', async () => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
    const measure = async () => {
      await page.getByText('Клей плиточный').first().click()
      const dialog = page.getByRole('dialog', { name: 'Расценка' })
      await dialog.waitFor()
      const out = await dialog.evaluate((el) => {
        const name = [...el.querySelectorAll('p')].find((p) => p.textContent === 'Клей плиточный')
        const box = el.getBoundingClientRect()
        return { width: Math.round(box.width), padding: getComputedStyle(el).padding, name: Math.round(name.getBoundingClientRect().left - box.left), align: getComputedStyle(name.parentElement).alignItems }
      })
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })
      return out
    }
    const supply = '/rates-registry?tab=supply'
    await page.goto(`${stand.url}?route=${encodeURIComponent(supply)}&contracts=5&latency=0`)
    await page.locator('.rr-table tbody tr').first().waitFor({ timeout: 120000 })
    const direct = await measure()
    await page.evaluate(() => window.__navigate('/contracts/registry'))
    await page.locator('tr.contract-row').first().waitFor({ timeout: 60000 })
    await page.evaluate((to) => window.__navigate(to), supply)
    await page.locator('.rr-table tbody tr').first().waitFor()
    assert.deepEqual(await measure(), direct)
  })
})
