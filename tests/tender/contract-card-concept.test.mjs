// Карточка договора: «Понятийное соглашение» (ПС) на вкладке «Информация» и права на правку (18.12.2026, волна «Реестр договоров: ДС под
// договором»; раньше ПС жило отметкой в строке реестра). Стенд — tests/tender/ui/contract-card-stand.html. Проверяем:
//   • файлы договора из s3_documents (doc_category='concept_agreement', owner_type='contract'): отметка «ПС» (число файлов), список —
//     во всплывающем окне: просмотр, «Добавить ещё», удаление (с правом правки);
//   • загрузка записывает файл к ЭТОМУ договору, перечитываются только файлы договора (карточка не перезагружается целиком);
//   • без права правки «Договоров» и у удалённого документа — список для чтения, без «+ ПС», удаления, путей-кнопок; значения видны;
//   • вкладка «Работа юриста» у удалённого документа — бейдж «Удалён», поля недоступны;
//   • телефон 390: обе вкладки без прокрутки страницы вбок, светлая и тёмная тема.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const BASE = 'contracts=30&contractsLawyers=1&contractsPaths=1&contractsDivision=1&latency=0'
const STAND = 'contract-card-stand.html'
const PHONE = { width: 390, height: 844 }

describe('Карточка договора: «Понятийное соглашение» и права', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 300000 }, () => {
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

  async function open(contract, extra = '', { viewport = { width: 1280, height: 900 } } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Europe/Moscow', viewport })
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    const errors = []
    const dialogs = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', (d) => { dialogs.push(d.message()); d.accept() })
    await page.goto(`${stand.url.replace('index.html', STAND)}?${BASE}&contract=${contract}${extra ? `&${extra}` : ''}`)
    await page.locator('.info-row', { hasText: 'Путь к папке' }).waitFor({ timeout: 120000 })
    return { page, errors, dialogs, close: () => context.close().catch(() => {}) }
  }
  const psRow = (page) => page.locator('.info-row', { has: page.locator('.info-label', { hasText: /^Понятийное соглашение$/ }) })
  const files = (page, owner) => page.evaluate((o) => window.__fakeDb.s3_documents.filter((d) => d.owner_id === o && d.doc_category === 'concept_agreement').map((d) => ({ ...d })), owner)

  it('есть файл — зелёное «ПС», список в окне; загрузка и удаление идут к этому договору и перечитывают только файлы', async () => {
    const { page, errors, close } = await open('ctr-1')
    try {
      const mark = psRow(page).locator('.ca-mark.is-on')
      await mark.waitFor()
      assert.match(await mark.innerText(), /ПС/)
      assert.match(await mark.getAttribute('title'), /ПС 1\/26\.pdf/, 'имя файла — в подсказке отметки')
      await mark.click()
      const list = page.locator('.apop.ca-pop')
      await list.waitFor()
      assert.equal(await list.locator('.ca-chip-label').innerText(), 'ПС 1/26.pdf')
      assert.equal(await list.locator('.ca-danger').count(), 1, 'с правом правки — удаление')
      assert.equal(await list.locator('.ca-add').count(), 1)

      // Загрузка ещё одного файла — к ctr-1, число на отметке растёт; из запросов — только файлы договора.
      const since = await page.evaluate(() => window.__supabaseStats.requests.length)
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), list.locator('.ca-add').click()])
      await chooser.setFiles({ name: 'ПС дополнительное.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') })
      await page.waitForFunction(() => /2/.test(document.querySelector('.info-row .ca-mark.is-on .ca-mark-count')?.textContent || ''))
      const saved = (await files(page, 'ctr-1')).find((d) => d.file_name === 'ПС дополнительное.pdf')
      assert.deepEqual([saved.owner_type, saved.owner_id, saved.doc_category], ['contract', 'ctr-1', 'concept_agreement'])
      const requests = await page.evaluate((n) => window.__supabaseStats.requests.slice(n).map((r) => `${r.table}:${r.op}`), since)
      assert.ok(!requests.includes('contracts:select'), `карточка не перечитывается: ${requests.join(', ')}`)
      assert.equal(requests.filter((r) => r === 's3_documents:select').length, 1, 'перечитаны только файлы договора')

      // Удаление — подтверждение, файл уходит из списка; последний файл — снова «+ ПС».
      await mark.click()
      await list.waitFor()
      await list.locator('.ca-has', { hasText: 'ПС дополнительное.pdf' }).locator('.ca-danger').click()
      await page.waitForFunction(() => !window.__fakeDb.s3_documents.some((d) => d.file_name === 'ПС дополнительное.pdf'))
      await list.locator('.ca-has', { hasText: 'ПС 1/26.pdf' }).locator('.ca-danger').click()
      await psRow(page).locator('.ca-mark.is-add').waitFor()
      assert.equal(await list.count(), 0, 'окно списка закрылось вместе с последним файлом')
      assert.deepEqual((await files(page, 'ctr-1')), [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('нет файла: «+ ПС» (выбор файла); загруженный файл записан к своему договору', async () => {
    const { page, errors, close } = await open('ctr-10')
    try {
      assert.equal(await psRow(page).locator('.ca-mark.is-add').count(), 1)
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), psRow(page).locator('.ca-mark.is-add').click()])
      await chooser.setFiles({ name: 'Понятийное 10.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') })
      const mark = psRow(page).locator('.ca-mark.is-on')
      await mark.waitFor({ timeout: 30000 })
      assert.match(await mark.getAttribute('title'), /Понятийное 10\.pdf/)
      const saved = (await files(page, 'ctr-10'))[0]
      assert.deepEqual([saved.owner_type, saved.owner_id, saved.doc_category, saved.file_name], ['contract', 'ctr-10', 'concept_agreement', 'Понятийное 10.pdf'])
      assert.equal((await files(page, 'ctr-1')).length, 1, 'файл ctr-1 не тронут')
      assert.equal((await files(page, 'ctr-8')).length, 1, 'файл ctr-8 не тронут')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('без права правки: пути, «ПС» и сумма видны, кнопок «Указать/Изменить», «+ ПС», удаления файла нет', async () => {
    for (const extra of ['canEdit=0', 'noEdit=contracts']) {
      const { page, errors, close } = await open('ctr-1', extra)
      try {
        assert.equal(await page.locator('.cd-path-edit').count(), 0, extra)
        assert.match(await page.locator('.info-row', { hasText: 'Путь к папке' }).innerText(), /ЖК Северный/, extra)
        assert.match(await page.locator('.info-row', { hasText: 'Путь к Larix.CPM' }).innerText(), /4521/, extra)
        const mark = psRow(page).locator('.ca-mark.is-on')
        assert.match(await mark.innerText(), /ПС/, extra)
        await mark.click()
        const list = page.locator('.apop.ca-pop')
        await list.waitFor()
        assert.equal(await list.locator('.ca-danger, .ca-add').count(), 0, `${extra}: список — для чтения`)
        await page.keyboard.press('Escape')
        await list.waitFor({ state: 'detached' })
        assert.deepEqual(errors, [], extra)
      } finally { await close() }
      const none = await open('ctr-10', extra)
      try {
        assert.equal(await none.page.locator('.cd-path-edit').count(), 0, extra)
        assert.equal(await psRow(none.page).locator('.ca-mark').count(), 0, `${extra}: «+ ПС» без права нет`)
        assert.equal((await psRow(none.page).locator('.info-value').innerText()).trim(), '—', extra)
        assert.deepEqual(none.errors, [], extra)
      } finally { await none.close() }
    }
  })

  it('удалённый документ: ни кнопок правки путей и «+ ПС», ни списка статуса — только показ', async () => {
    const { page, errors, close } = await open('ctr-12')
    try {
      assert.equal(await page.locator('.cd-header .cd-status-deleted').innerText(), 'Удалён')
      assert.equal(await page.locator('.cd-path-edit').count(), 0)
      assert.equal(await psRow(page).locator('.ca-mark').count(), 0)
      await page.locator('.contract-tab', { hasText: 'Работа юриста' }).click()
      assert.equal(await page.locator('.ce2-field-status .status-badge.status-deleted').innerText(), 'Удалён')
      assert.equal(await page.locator('.ce2-field-status .fdrop').count(), 0, 'списка статуса нет')
      assert.equal(await page.locator('.ce2-field-lawyer .fdrop-trigger').isDisabled(), true)
      assert.equal(await page.locator('.ce2-field-planned .inline-date-btn').isDisabled(), true)
      assert.equal(await page.locator('.ce2-field-planned .overdue-note').count(), 0, 'у удалённого «Просрочено» не показывается')
      assert.equal(await page.locator('textarea.ce-note').count(), 0)
      assert.equal(await page.locator('.ce-add-appendix').count(), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('телефон 390: «Информация» и «Работа юриста» — страница не шире экрана, кнопки правки крупные, окно путей в экране; светлая и тёмная тема', async () => {
    for (const theme of ['light', 'dark']) {
      const { page, errors, close } = await open('ctr-1', '', { viewport: PHONE })
      try {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
        assert.equal(await fits(), true, `${theme}: «Информация»`)
        const button = page.locator('.cd-path-edit').first()
        assert.ok((await button.boundingBox()).height >= 34, `${theme}: кнопка под палец`)
        await button.click()
        const pop = page.locator('.apop.dlm-pop')
        await pop.waitFor()
        const box = await pop.boundingBox()
        assert.ok(box.x >= 0 && box.x + box.width <= PHONE.width + 0.5, `${theme}: окно путей шириной в экран`)
        await page.keyboard.press('Escape')
        await pop.waitFor({ state: 'detached' })
        await page.locator('.contract-tab', { hasText: 'Работа юриста' }).click()
        assert.equal(await fits(), true, `${theme}: «Работа юриста»`)
        assert.deepEqual(errors, [], theme)
      } finally { await close() }
    }
  })
})
