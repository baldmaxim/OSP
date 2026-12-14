// Сбой сопоставления файлов снабжения EstiMat (/supply-mapping) не закрывает
// расценку: таблица и ручной ввод цен работают, остановлена только автозагрузка.
// Данные синтетические; сопоставление — tests/tender/ui/fake-supply-mapping.js.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const CONFLICT_TEXT = 'Сопоставление файлов неоднозначно — проверьте списки снабжения'

function seedFileSource() {
  const db = window.__fakeDb
  db.tender_supply_sources.push({
    id: 'f4-source', tender_id: 'tender-1', estimate_name: 'F4', source: 'vor_file', s3_document_id: 'f4-file',
    file_name: 'F4.xlsx', source_version: 'file:f4-file:2026-12-01T00:00:00Z', row_version: 1, positions_count: 1,
    positions: [{ name: 'Кран F4', k: 'кран f4', volume: 5, unit: 'шт' }],
  })
  db.s3_documents.push({ id: 'f4-file', owner_type: 'tender', owner_id: 'tender-1', doc_category: 'vor_statement',
    file_name: 'F4.xlsx', s3_key: 'test/f4.xlsx', created_at: '2026-12-01T00:00:00Z' })
  window.__fakeTouch('tender_supply_sources')
  window.__fakeTouch('s3_documents')
}

describe('Расценка снабжения при сбое сопоставления EstiMat', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
  let stand, browser
  before(async () => { stand = await startStand(REPO); browser = await chromium.launch({ ...launch, headless: true }) })
  after(async () => { await browser?.close(); await stand?.server.close() })
  const settle = async (page) => {
    await page.waitForFunction(() => window.__supabaseStats.active === 0)
    await page.waitForTimeout(160)
    await page.waitForFunction(() => window.__supabaseStats.active === 0)
  }
  // respond — режим ответа сервера сопоставления: ok, conflict, down.
  const sourcesCount = page => page.evaluate(() => window.__fakeDb.tender_supply_sources.filter(s => s.tender_id === 'tender-1').length)
  const open = async (respond) => {
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Europe/Moscow', viewport: { width: 1280, height: 850 } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.goto(`${stand.url}?route=/tenders/tender-1&screen=1&items=12&cps=3&latency=0`)
    await page.locator('.estimate-table').first().waitFor({ timeout: 120000 })
    await page.evaluate(seedFileSource)
    const seeded = await sourcesCount(page)
    await page.evaluate(async (respond) => {
      window.__supplyMapping.mode = respond
      window.__supplyMapping.respond = () => {
        const json = (body, status) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
        const mode = window.__supplyMapping.mode
        if (mode === 'conflict') return json({ code: 'mapping_conflict', error: 'Сопоставление файлов неоднозначно — проверьте списки снабжения' }, 409)
        if (mode === 'down') return json({ code: 'publication_unavailable', error: 'Синтетический сбой' }, 503)
        return json({ mappings: [] }, 200)
      }
      window.__navigate('/tenders/tender-2')
      await new Promise(r => setTimeout(r, 120))
      window.__navigate('/tenders/tender-1?tab=anl&sub=mats')
    }, respond)
    await page.locator('.sp-panel, .sp-error-text').first().waitFor({ timeout: 120000 })
    await settle(page)
    return { page, errors, seeded, close: () => context.close() }
  }

  it('409 mapping_conflict: таблица и ручной ввод цен доступны, текст сервера в предупреждении, автозагрузки нет', async () => {
    const { page, errors, seeded, close } = await open('conflict')
    try {
      const row = page.locator('.sp-table tbody tr', { hasText: 'Кран F4' })
      await row.waitFor({ timeout: 30000 })
      assert.ok(await row.locator('input.sp-money-input:not([disabled])').count() > 0, 'цену можно ввести вручную')
      const warning = page.locator('.sp-mapping-warning[role=alert]', { hasText: CONFLICT_TEXT })
      await warning.waitFor({ timeout: 30000 })
      assert.match(await warning.innerText(), /Автозагрузка позиций из файлов ВОР приостановлена/)
      assert.equal(await sourcesCount(page), seeded, 'автозагрузка по эвристическим именам не запускалась')
      // Повторная проверка после устранения конфликта снимает предупреждение.
      await page.evaluate(() => { window.__supplyMapping.mode = 'ok' })
      await warning.getByRole('button', { name: 'Повторить проверку' }).click()
      await warning.waitFor({ state: 'detached', timeout: 30000 })
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('временный сбой при возврате на вкладку не переключает панель в ошибку', async () => {
    const { page, errors, close } = await open('ok')
    try {
      const row = page.locator('.sp-table tbody tr', { hasText: 'Кран F4' })
      await row.waitFor({ timeout: 30000 })
      assert.equal(await page.locator('.sp-mapping-warning').count(), 0)
      const calls = await page.evaluate(() => { window.__supplyMapping.mode = 'down'; return window.__supplyMapping.calls })
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await page.waitForFunction(n => window.__supplyMapping.calls > n, calls)
      await settle(page)
      assert.equal(await row.count(), 1, 'таблица на месте')
      assert.equal(await page.locator('.sp-mapping-warning, .sp-error-text').count(), 0, 'фоновый сбой не показывает ошибку')
      assert.ok(await row.locator('input.sp-money-input:not([disabled])').count() > 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
