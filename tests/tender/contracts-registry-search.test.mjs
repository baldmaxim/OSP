// «Реестр по договорам» (/contracts/registry): поле «Поиск по ID, номеру договора или ДС, контрагенту и работам» находит документ по ID.
// Точный ID договора оставляет одну его строку; точный ID ДС — строку его договора с раскрытым списком и подсвеченным ДС; ID, которого
// нет ни у одного документа, — пустой реестр.
// Стенд: contracts=30 (20 договоров, у каждого третьего — ДС), contractsDivision=1 — ещё два ДС у договора ctr-2 (ctr-x1, ctr-x2).
// Поиск — по вхождению строки, а у стенда ID совпадает с номером («5/26») и названием работ («Работы 5»), поэтому всем документам
// выдаются свои ID из четырёх цифр (7000 + прежний): такого числа нет ни в одном другом поле, и строку находит только поиск по ID.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const BASE = 'route=/contracts/registry&contracts=30&contractsDivision=1&latency=0'
const ROWS = '.contracts-table tbody tr.contract-row'
const SEARCH = 'Поиск по ID, номеру договора или ДС, контрагенту и работам'

describe('Договоры и ДС: поиск реестра по ID', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 300000 }, () => {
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

  it('точный ID договора и ID ДС находят свою строку, чужой ID — пусто', async () => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width: 1600, height: 1000 } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource|счётчики номеров/.test(msg.text())) errors.push(msg.text()) })
    try {
      await page.goto(`${stand.url}?${BASE}`)
      await page.locator(ROWS).first().waitFor({ timeout: 120000 })
      // Свои ID и повторный вход в реестр: страница перечитывает договоры.
      await page.evaluate(() => { for (const c of window.__fakeDb.contracts) c.display_id += 7000 })
      await page.evaluate(() => window.__navigate('/contracts'))
      await page.locator('.contracts-hub').waitFor({ timeout: 60000 })
      await page.evaluate(() => window.__navigate('/contracts/registry'))
      await page.locator(ROWS).first().waitFor({ timeout: 60000 })
      assert.equal(await page.locator(ROWS).count(), 20, 'без поиска — все договоры')

      const search = page.getByRole('searchbox', { name: SEARCH })
      const find = async (text) => {
        await search.fill(text)
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
        return page.evaluate(() => ({
          rows: [...document.querySelectorAll('.contracts-table tbody tr.contract-row')].map((r) => r.dataset.docRow),
          expanded: [...document.querySelectorAll('.contracts-table tbody tr.contract-row.is-expanded')].map((r) => r.dataset.docRow),
          hits: [...document.querySelectorAll('.contracts-table .ce2-ds.is-hit')].map((li) => li.dataset.dsRow),
        }))
      }

      assert.deepEqual(await find('7005'), { rows: ['ctr-5'], expanded: [], hits: [] }, 'ID договора — его строка')
      assert.deepEqual(await find('7006'), { rows: ['ctr-5'], expanded: ['ctr-5'], hits: ['ctr-6'] }, 'ID ДС — строка договора, ДС подсвечен')
      assert.deepEqual(await find('7005.6.26'), { rows: ['ctr-5'], expanded: ['ctr-5'], hits: ['ctr-6'] }, 'ID ДС вида «договор.№ ДС»')
      assert.deepEqual(await find('7901'), { rows: ['ctr-2'], expanded: ['ctr-2'], hits: ['ctr-x1'] }, 'ID ДС на доп. работы')
      assert.deepEqual(await find('7999'), { rows: [], expanded: [], hits: [] }, 'чужой ID — пусто')
      await page.getByText('Нет договоров под выбранные фильтры.').waitFor({ timeout: 5000 })

      await search.fill('')
      await page.locator(ROWS).nth(19).waitFor({ timeout: 5000 })
      assert.deepEqual(errors, [])
    } finally { await context.close() }
  })
})
