// «Реестр по договорам» (/contracts/registry): числа на кнопках статуса и итог над таблицей.
//   • вкладок вида «Договоры и ДС / Договоры / ДС» нет (18.12.2026, решение владельца): реестр — всегда договоры, а их ДС раскрываются
//     списком под договором; ключ прежней памяти вида (contracts-doc-kind) при открытии убирается;
//   • число на кнопке статуса — договоры и ДС вместе (раньше число «Договоров и ДС» было отдельной вкладкой), над таблицей остаётся
//     «Показано … договоров · ДС к ним: M»;
//   • на кнопке статуса видны и ДС этого статуса: договор в другом статусе — строкой «показан ради ДС», раскрыт сразу (ДС — в
//     области под строкой). Правила — utils/contractRegistryTabs (tests/contracts/registry-tabs.test.mjs); раскрытый договор —
//     tests/tender/contracts-expanded.test.mjs.
// Стенд: 30 документов — 20 договоров и 10 ДС, пять договоров «Завершено» с ДС «В работе».
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import { stubDocumentPath } from './lib/doc-load-stub.mjs'

const launch = browserLaunchOptions()
const BASE = 'route=/contracts/registry&contracts=30&contractsMixed=1&latency=0'

describe('Договоры и ДС: числа статусов и итог над таблицей', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 300000 }, () => {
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

  const open = async () => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width: 1600, height: 1000 } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    // Адрес «документа» при загрузке — реестр: от него зависит, восстанавливается ли вид при F5 (lib/doc-load-stub.mjs).
    await page.addInitScript(stubDocumentPath, '/contracts/registry')
    // Прежняя память вида документа: реестр её не читает и убирает.
    await page.addInitScript(() => { try { localStorage.setItem('contracts-doc-kind', 'amendments') } catch { /* нет */ } })
    await page.goto(`${stand.url}?${BASE}`)
    await page.locator('.contracts-table tbody tr.contract-row').first().waitFor({ timeout: 120000 })
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  const counts = (page) => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.cr-status-chip')].map((b) => [
    b.getAttribute('data-tab'), Number(b.querySelector('.cr-status-count')?.textContent),
  ])))
  const info = (page) => page.locator('.registry-pagination.is-top .rp-info').innerText()
  const waitInfo = (page, re) => page.waitForFunction(({ source }) => new RegExp(source).test(document.querySelector('.registry-pagination.is-top .rp-info')?.textContent || ''), { source: re.source })

  it('вкладок вида нет, прежний ключ памяти убран; на кнопках статуса — договоры и ДС вместе', async () => {
    const { page, errors, close } = await open()
    try {
      assert.equal(await page.locator('.cr-kind-tabs, .cr-kind-tab, [data-kind]').count(), 0, 'вкладок «Договоры и ДС / Договоры / ДС» нет')
      assert.equal(await page.evaluate(() => localStorage.getItem('contracts-doc-kind')), null, 'ключ contracts-doc-kind убран')
      // Прежний выбор «ДС» не действует: строки — договоры (20), ДС — под ними (10).
      assert.equal(await page.locator('.contracts-table tbody tr.contract-row').count(), 20)
      assert.match(await info(page), /Показано 1–20 из 20 договоров · ДС к ним: 10$/)

      // Договоры 15 «В работе» + 10 ДС «В работе» = 25 (раньше число «Договоров и ДС» было отдельной вкладкой вида); завершены — 5.
      const tabs = await counts(page)
      assert.deepEqual([tabs.in_work, tabs.completed, tabs.paused, tabs.deleted], [25, 5, 0, 0])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«В работе»: 15 договоров «В работе» + 5 завершённых ради их ДС (раскрыты сразу), «показан ради ДС» виден и в компактном виде', async () => {
    const { page, errors, close } = await open()
    try {
      await page.locator('.cr-status-chip[data-tab="in_work"]').click()
      // Компактный вид включён по умолчанию — столбца «Статус» нет, пометка «показан ради ДС» — под номером договора.
      assert.equal(await page.locator('.contracts-table.is-compact').count(), 1)
      assert.equal(await page.locator('.contracts-table thead th', { hasText: /^Статус/ }).count(), 0)
      await page.locator('.ctx-ds-note').first().waitFor()
      assert.equal(await page.locator('.contracts-table tbody tr.contract-row').count(), 20)
      assert.equal(await page.locator('.ctx-ds-note').count(), 5)
      assert.equal(await page.locator('.contracts-table tbody tr.contract-row td.cell-contract-num .ctx-ds-note').count(), 5, 'в компактном — под номером')
      assert.equal(await page.locator('.contracts-table tbody tr.contract-row td.cell-status').count(), 0)
      assert.equal(await page.locator('.contracts-table tbody tr.contract-expanded-row').count(), 5)
      assert.equal(await page.locator('.contracts-table .ce2-area-ds .ce2-ds').count(), 5)
      assert.match(await info(page), /из 20 договоров · ДС к ним: 10/)

      // Без компактного вида та же пометка — в столбце «Статус».
      await page.locator('.cr-header-actions [role="switch"]').click()
      await page.locator('.contracts-table:not(.is-compact)').waitFor()
      assert.equal(await page.locator('.contracts-table tbody tr.contract-row td.cell-status .ctx-ds-note').count(), 5)
      assert.equal(await page.locator('.ctx-ds-note').count(), 5, 'пометка — в одном месте, не в двух')

      // «Завершено»: пять договоров и ДС «В работе» под ними не считаются — число 5 только у договоров этого статуса.
      await page.locator('.cr-status-chip[data-tab="in_work"]').click()
      await page.locator('.cr-status-chip[data-tab="completed"]').click()
      await waitInfo(page, /из 5 договоров$/)
      assert.equal(await page.locator('.contracts-table tbody tr.contract-row').count(), 5)
      assert.equal(await page.locator('.ctx-ds-note').count(), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('поиск по номеру ДС находит его договор и раскрывает ДС; «Удаленные» и повторное нажатие на статус работают', async () => {
    const { page, errors, close } = await open()
    try {
      const rows = page.locator('.contracts-table tbody tr.contract-row')
      const search = page.locator('.cr-search')
      const tab = (key) => page.locator(`.cr-status-chip[data-tab="${key}"]`)

      // Номер договора (14/26) — его строка, ДС (15/26) к нему под ней, но свёрнут; номер самого ДС находит тот же договор и
      // раскрывает ДС (раньше для этого нужен был вид «ДС»).
      await search.fill('14/26')
      await waitInfo(page, /из 1 договор · ДС к ним: 1$/)
      assert.equal(await rows.count(), 1)
      assert.equal(await page.locator('.contracts-table tbody tr.contract-expanded-row').count(), 0, 'найден по своему номеру — не раскрыт')
      await search.fill('15/26')
      await waitInfo(page, /из 1 договор · ДС к ним: 1$/)
      assert.equal(await rows.count(), 1)
      assert.equal(await page.locator('.contracts-table tbody tr.contract-expanded-row .ce2-ds').count(), 1, 'ДС найден поиском — раскрыт под договором')
      await search.fill('нет такого')
      await page.getByText('Нет договоров под выбранные фильтры.').waitFor()
      assert.equal(await rows.count(), 0)
      await search.fill('')

      // Статус — переключатель: повторное нажатие возвращает все статусы; «Удаленные» — пусто.
      await tab('completed').click()
      assert.equal(await tab('completed').getAttribute('aria-pressed'), 'true')
      await waitInfo(page, /из 5 договоров$/)
      await tab('completed').click()
      assert.equal(await tab('completed').getAttribute('aria-pressed'), 'false')
      await waitInfo(page, /из 20 договоров · ДС к ним: 10$/)
      await tab('deleted').click()
      await page.getByText('Нет удалённых договоров.', { exact: true }).waitFor()
      assert.equal(await rows.count(), 0)

      // Выбор статуса входит в вид реестра на время вкладки (sessionStorage, с 21.12.2026): обновление страницы (F5) его сохраняет, а
      // каждый новый вход — из меню, хаба, ссылки, в новой вкладке — все статусы (решение 11.11.2026; подробнее —
      // tests/tender/contracts-registry-view.test.mjs).
      await page.reload()
      await page.getByText('Нет удалённых договоров.', { exact: true }).waitFor({ timeout: 60000 })
      assert.equal(await tab('deleted').getAttribute('aria-pressed'), 'true', 'F5 в той же вкладке — выбранный статус')
      // Вход из меню: хаб «Договоры и ДС» → «Реестр по договорам» — все статусы; числа на кнопках те же, что у чистого реестра.
      await page.evaluate(() => window.__navigate('/contracts'))
      await page.locator('.contracts-hub .thub-card', { hasText: 'Реестр по договорам' }).locator('.thub-btn').click()
      await rows.first().waitFor({ timeout: 60000 })
      assert.equal(await tab('deleted').getAttribute('aria-pressed'), 'false', 'вход из хаба — все статусы')
      assert.equal(await page.locator('.cr-status-chip[aria-pressed="true"]').count(), 0)
      assert.deepEqual(await counts(page), { in_work: 25, paused: 0, completed: 5, deleted: 0 })
      // «Назад» к прежней записи реестра возвращает её статус.
      await page.evaluate(() => window.__navigate(-1))
      await page.locator('.contracts-hub').waitFor()
      await page.evaluate(() => window.__navigate(-1))
      await page.getByText('Нет удалённых договоров.', { exact: true }).waitFor({ timeout: 60000 })
      assert.equal(await tab('deleted').getAttribute('aria-pressed'), 'true', '«Назад» — статус той записи')
      const fresh = await open()
      try {
        assert.equal(await fresh.page.locator('.cr-status-chip[aria-pressed="true"]').count(), 0, 'новая вкладка — все статусы')
      } finally { await fresh.close() }
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
