// Хаб «Тендеры» (/tenders): счётчик «Тендеры на материалы → в работе» считает по статусам реестра материалов
// (решение владельца 17.12.2026). Раньше хаб брал статус основного тендера «Идет тендерная процедура», хотя у тендеров
// на материалы свой набор: «Не начат», «В работе», «Завершён», «Не требуется» (materialsStatusOptions в TendersPage.jsx).
// Проверяем в браузере на стенде tests/tender/ui: что ушло на «сервер» и совпало ли число плитки с вкладкой реестра.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
// matTenders=1 — у каждого основного тендера реестра свой тендер на материалы, статусы по кругу
// «Не начат», «В работе», «Завершён», «Не требуется». tendersDept=construction (по умолчанию): все строки — основное
// строительство, поэтому «В работе» у тендеров на материалы — каждый четвёртый (3 из 12).
const CONSTRUCTION = 'tenders=12&items=20&cps=2&latency=0&matTenders=1'
// mixed: направления по кругу ОС, ГО, совместные, прочее — на стенде они совпадают со статусами по кругу, поэтому у ОС
// все тендеры на материалы «Не начат», а «В работе» целиком у ГО. Хаб и реестр обязаны не показывать чужое направление.
const MIXED = `tendersDept=mixed&${CONSTRUCTION}`

describe('Хаб «Тендеры»: счётчик материалов «в работе»', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 900000 }, () => {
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

  // Запросы стенда пишутся до загрузки страницы: таблица, действие и условия каждого запроса.
  async function open(query) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width: 1600, height: 1000 } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    await page.addInitScript(() => {
      window.__queries = []
      window.__fakeHold = ({ table, op, cols, filters }) => { window.__queries.push({ table, op, cols, filters: JSON.parse(JSON.stringify(filters || [])) }); return {} }
    })
    await page.goto(`${stand.url}?${query}`)
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  const queries = (page) => page.evaluate(() => window.__queries)

  // Число «в работе» на плитке «Тендеры на материалы» хаба. Единственное место, знающее разметку плитки.
  const hubMaterialsInProgress = async (page) => {
    const tile = page.locator('.thm-tile', { has: page.locator('.thm-tile-title', { hasText: 'Тендеры на материалы' }) })
    const counter = tile.locator('.thm-count', { hasText: 'в работе' })
    await counter.waitFor({ timeout: 60000 })
    return Number(await counter.locator('strong').innerText())
  }

  // Реестр материалов: вкладка «В работе» — число на ней и число строк в таблице после выбора вкладки.
  const registryInProgress = async (page) => {
    await page.locator('table.tenders-registry > tbody > tr').first().waitFor({ timeout: 120000 })
    const tab = page.locator('.tender-tab-status', { hasText: 'В работе' })
    const badge = tab.locator('.tender-tab-count')
    const onTab = (await badge.count()) ? Number(await badge.innerText()) : 0
    await tab.click()
    await page.locator('.tender-tab-status.active', { hasText: 'В работе' }).waitFor()
    const rows = await page.locator('table.tenders-registry > tbody > tr:not(.vt-spacer) td.tp-num').count()
    return { onTab, rows }
  }

  // Запросы счётчиков к тендерам на материалы и статус, по которому они отобраны.
  const materialsQueries = async (page) => (await queries(page))
    .filter((q) => q.table === 'tenders' && q.op === 'select' && q.filters.some((f) => f.col === 'tender_type' && f.val === 'materials'))
  const statusOf = (q) => q.filters.find((f) => f.col === 'status' && f.op === 'eq')?.val

  it('запрос «в работе» — по статусу реестра материалов, а не основного тендера; прочие условия прежние', async () => {
    const { page, errors, close } = await open(`route=/tenders&${CONSTRUCTION}`)
    try {
      await hubMaterialsInProgress(page)
      const found = await materialsQueries(page)
      const inProgress = found.filter((q) => statusOf(q) === 'В работе')
      assert.equal(inProgress.length, 1, `запрос материалов «В работе» ушёл один раз: ${JSON.stringify(found)}`)
      const filters = inProgress[0].filters
      assert.deepEqual(filters.filter((f) => f.op === 'eq').map((f) => [f.col, f.val]).sort(),
        [['department', 'construction'], ['status', 'В работе'], ['tender_type', 'materials']])
      assert.ok(filters.some((f) => f.op === 'is' && f.col === 'deleted_at' && f.val === null), 'удалённые не считаются')
      assert.ok(!found.some((q) => statusOf(q) === 'Идет тендерная процедура'), 'статус основного тендера для материалов не запрашивается')
      // Второй счётчик плитки («не начат») не тронут.
      assert.deepEqual(found.map(statusOf).sort(), ['В работе', 'Не начат'])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('число на плитке «Тендеры на материалы» равно числу строк вкладки «В работе» реестра и не нулевое', async () => {
    const hub = await open(`route=/tenders&${CONSTRUCTION}`)
    let onHub
    try {
      onHub = await hubMaterialsInProgress(hub.page)
      assert.deepEqual(hub.errors, [])
    } finally { await hub.close() }
    const registry = await open(`route=/tenders/materials&${CONSTRUCTION}`)
    try {
      const { onTab, rows } = await registryInProgress(registry.page)
      assert.ok(onHub > 0, 'на стенде есть тендеры на материалы «В работе» — иначе сравнение бессмысленно')
      assert.equal(rows, onHub, 'строк во вкладке «В работе» реестра столько же, сколько на плитке хаба')
      assert.equal(onTab, onHub, 'и число на самой вкладке тоже')
      assert.deepEqual(registry.errors, [])
    } finally { await registry.close() }
  })

  it('чужие направления не попадают в число: у ОС все материалы «Не начат», «В работе» только у ГО — хаб и реестр показывают 0', async () => {
    const hub = await open(`route=/tenders&${MIXED}`)
    let onHub
    let others
    try {
      onHub = await hubMaterialsInProgress(hub.page)
      // На стенде «В работе» есть — у тендеров на материалы ГО; без отбора по направлению хаб насчитал бы их.
      others = await hub.page.evaluate(() => window.__fakeDb.tenders
        .filter((t) => t.tender_type === 'materials' && !t.deleted_at && t.status === 'В работе' && t.department !== 'construction').length)
      assert.deepEqual(hub.errors, [])
    } finally { await hub.close() }
    assert.ok(others > 0, 'на стенде есть тендеры на материалы «В работе» вне основного строительства')
    const registry = await open(`route=/tenders/materials&${MIXED}`)
    try {
      const { onTab, rows } = await registryInProgress(registry.page)
      assert.equal(onHub, 0)
      assert.equal(rows, onHub)
      assert.equal(onTab, onHub)
      assert.deepEqual(registry.errors, [])
    } finally { await registry.close() }
  })
})
