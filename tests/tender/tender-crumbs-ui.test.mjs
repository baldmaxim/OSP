// Путь «Тендеры / № 451» на экране тендера подрядчика (стенд tests/tender/ui/contractor-tender-stand.html): тот же
// крупный размер, что у сотрудника (16/22, номер 18/24), номер — в хвосте пути, без прокрутки вбок, обе темы.
// Путь сотрудника — tender-screen.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import { markTourSeen } from './lib/tour-seen.mjs'

const launch = browserLaunchOptions()

describe('Путь тендера у подрядчика', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  it('1280, 390 и 320: путь 16/22, номер 18/24, «раздел» один — в хвосте только номер; обе темы', async () => {
    for (const width of [1280, 390, 320]) {
      const context = await browser.newContext({ locale: 'ru-RU', viewport: { width, height: 800 } })
      await markTourSeen(context)
      const page = await context.newPage()
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()) })
      try {
        await page.goto(`${stand.url.replace('index.html', 'contractor-tender-stand.html')}?latency=0&s=participant`)
        await page.locator('.tsc-head').waitFor({ timeout: 120000 })
        for (const theme of ['light', 'dark']) {
          await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
          const m = await page.evaluate(() => {
            const font = (el) => { const cs = getComputedStyle(el); return `${cs.fontSize}/${cs.lineHeight}` }
            const rect = (el) => el.getBoundingClientRect()
            const nav = document.querySelector('.tsc-crumbs')
            const root = nav.querySelector('a')
            const cur = nav.querySelector('.tsc-crumb-cur')
            return {
              link: font(root),
              cur: font(cur),
              tail: nav.querySelector('.tsc-crumb-tail').textContent,
              sameLine: rect(cur).top < rect(root).bottom && rect(cur).bottom > rect(root).top,
              overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            }
          })
          assert.deepEqual(m, { link: '16px/22px', cur: '18px/24px', tail: '№ 451', sameLine: true, overflow: 0 }, `${width}, ${theme}`)
        }
        assert.deepEqual(errors, [])
      } finally {
        await context.close().catch(() => {})
      }
    }
  })
})
