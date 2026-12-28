// Класс .doc-tree — только у общего дерева документов (src/components/DocTree.css). Раньше им же называлась строка названия в карточке
// объекта (ObjectDetailPage.css): стили лежат в документе до его перезагрузки, поэтому тендер портил документы объекта, а объект —
// дерево «Объединённый ВОР».
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
describe('Дерево документов и карточка объекта не делят стили', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 120000 }, () => {
  let stand
  let browser
  before(async () => { stand = await startStand(REPO); browser = await chromium.launch({ ...launch, headless: true }) })
  after(async () => { await browser?.close(); await stand?.server.close() })

  it('после карточки объекта строки «Объединённого ВОР» — во всю ширину, как до неё', async () => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
    const rows = async () => {
      await page.locator('.tsc-tab:has-text("Тендерный пакет")').first().click()
      await page.locator('.doc-tree-row').first().waitFor()
      return page.evaluate(() => {
        const tree = document.querySelector('.doc-tree-row').closest('.doc-tree').getBoundingClientRect()
        return [...document.querySelectorAll('.doc-tree-row')].map((r) => { const b = r.getBoundingClientRect(); return [Math.round(b.left - tree.left), Math.round(b.width)] })
      })
    }
    await page.goto(`${stand.url}?route=/tenders/tender-1&latency=0`)
    const before = await rows()
    await page.evaluate(() => {
      window.__fakeDb.objects = [...window.__fakeDb.objects, { id: 'o-1', name: 'ЖК Южный', status: 'main_construction' }]
      window.__fakeTouch('objects')
      window.__navigate('/general/objects/o-1?tab=documents')
    })
    await page.locator('.object-detail-page').first().waitFor({ timeout: 30000 })
    await page.evaluate(() => window.__navigate('/tenders/tender-1'))
    assert.deepEqual(await rows(), before)
  })
})
