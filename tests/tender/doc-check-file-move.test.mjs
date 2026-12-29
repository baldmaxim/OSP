// Перенос файла заявки на проверку ДП/ДС между «Понятийным соглашением», «Загружаемыми документами» и «Из обсуждения» в Chromium (стенд
// tests/tender/ui, route=/doc-check-requests&docCheck=1&docCheckMd=1, карточки dcr-2 и dcr-3): строку перетаскивают в любой раздел и
// обратно, «.md» остаётся у файла; отправленный в переписке файл нигде не удаляется, файл раздела в «Из обсуждения» — без сообщения;
// без права правки перетаскивания нет; на телефоне и с клавиатуры — меню «Перенести в…». Сервер и база —
// tests/osp-api/doc-check-file-move.test.mjs, request-file-move-db.test.mjs. Люди и файлы вымышлены.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const DP = 'ДП СУ2-001.pdf'
const CONCEPT = 'Понятийное соглашение СУ2.pdf'
const SHOTS = process.env.DOC_CHECK_MOVE_SHOTS || ''

describe('Перенос файла между частями «Документов» в браузере', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  const openCard = async ({ extra = '', id = 'dcr-2', viewport = { width: 1440, height: 900 }, touch = false } = {}) => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport, hasTouch: touch, isMobile: touch })
    const page = await context.newPage()
    const errors = []
    const alerts = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', (d) => { if (d.type() === 'alert') alerts.push(d.message()); d.accept() })
    await page.goto(`${stand.url}?route=/doc-check-requests&docCheck=1&latency=0&docCheckMd=1${extra}`)
    await page.locator('.dc-board, .dc-error').first().waitFor({ timeout: 120000 })
    await page.locator(`.dc-column .dc-card[data-id="${id}"]`).first().dispatchEvent('click')
    const modal = page.locator('.dc-detail-modal')
    await modal.locator('.dcr-doc-chip').first().waitFor()
    return { page, modal, errors, alerts, close: () => context.close().catch(() => {}) }
  }
  const part = (modal, key) => modal.locator(`.rq-part[data-section="${key}"]`)
  const names = (modal, key) => part(modal, key).locator('.dcr-doc-chip-desc').allTextContents()
  const row = (modal, name) => modal.locator('.dcr-doc-chip').filter({ has: modal.page().getByText(name, { exact: true }) })
  const at = (modal, key, name) => part(modal, key).locator('.dcr-doc-chip').filter({ has: modal.page().getByText(name, { exact: true }) })
  const category = (page, name) => page.evaluate((n) => window.__fakeDb.s3_documents.find((d) => d.file_name === n).doc_category, name)

  it('перетаскивание туда и обратно: меняется только часть, «.md» остаётся; с клавиатуры — меню', async () => {
    const { page, modal, errors, alerts, close } = await openCard()
    try {
      assert.deepEqual(await names(modal, 'concept'), [CONCEPT])
      assert.deepEqual(await names(modal, 'files'), [DP])
      await row(modal, DP).dragTo(part(modal, 'concept'))
      await at(modal, 'concept', DP).waitFor()
      assert.equal(await category(page, DP), 'doc_check_concept_agreement')
      assert.deepEqual(await names(modal, 'files'), [])
      assert.equal(await part(modal, 'files').locator('.rq-part-head small').count(), 0)
      assert.equal(await modal.locator('.rq-part.is-over, [data-dragging]').count(), 0)

      // Обратно — и файл с «.md»: кнопка «есть» переезжает вместе со строкой.
      await row(modal, CONCEPT).dragTo(part(modal, 'files'))
      await part(modal, 'files').getByRole('button', { name: `Файл .md есть: ${CONCEPT}`, exact: true }).waitFor()
      assert.equal(await category(page, CONCEPT), 'general')
      await row(modal, DP).locator('.rq-doc-grip').dragTo(part(modal, 'files'))
      await at(modal, 'files', DP).waitFor()
      assert.equal(await category(page, DP), 'general')
      assert.deepEqual(await names(modal, 'concept'), [])
      assert.equal(await modal.locator('.dcr-doc-chip').count(), 2, 'файлы не задвоились и не пропали')
      // С мышью кнопка «Перенести» не видна, с клавиатуры — появляется при фокусе.
      const button = modal.getByRole('button', { name: `Перенести в другой раздел: ${DP}` })
      assert.ok((await button.boundingBox()).width <= 1)
      await button.focus()
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Tab')
      assert.ok((await button.boundingBox()).width > 20)
      await page.keyboard.press('Enter')
      assert.deepEqual(await page.getByRole('menuitem').allTextContents(), ['Понятийное соглашение', 'Из обсуждения'])
      await page.keyboard.press('Enter')
      await at(modal, 'concept', DP).waitFor()
      // Фокус — на том же файле уже в новом разделе, рамка — внутрь кнопки.
      await page.waitForFunction(() => document.activeElement?.matches('[data-section="concept"] .rq-doc-move:focus-visible'))
      assert.equal(await button.evaluate((el) => el === document.activeElement && getComputedStyle(el).outlineOffset), '-2px')
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'move-desktop.png') })
      assert.deepEqual(alerts, [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('файл раздела — в «Из обсуждения» и обратно: сообщения нет, файл обычный — его удаляют', async () => {
    const { page, modal, errors, alerts, close } = await openCard()
    try {
      const talk = () => page.evaluate(() => window.__fakeDb.doc_check_request_comments.filter((c) => c.request_id === 'dcr-2').length)
      const said = await talk()
      await row(modal, DP).dragTo(part(modal, 'chat'))
      await at(modal, 'chat', DP).waitFor()
      assert.equal(await category(page, DP), 'doc_check_chat_moved')
      await row(modal, DP).dragTo(part(modal, 'concept'))
      await at(modal, 'concept', DP).waitFor()
      assert.equal(await category(page, DP), 'doc_check_concept_agreement')
      await row(modal, DP).dragTo(part(modal, 'chat'))
      await at(modal, 'chat', DP).waitFor()
      assert.equal(await talk(), said, 'в переписке ничего не появилось')
      assert.equal(await row(modal, DP).locator('.rq-doc-sent').count(), 0)
      await row(modal, DP).getByRole('button', { name: `Удалить ${DP}` }).click()
      await page.waitForFunction((n) => !window.__fakeDb.s3_documents.some((d) => d.file_name === n), DP)
      assert.deepEqual(alerts, [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('отправленный файл — в разделы и обратно: в сообщении остаётся, удалить нельзя нигде', async () => {
    const { page, modal, errors, alerts, close } = await openCard({ extra: '&dcChatFiles=1', id: 'dcr-3' })
    try {
      const SENT = 'Замечания юриста.pdf'
      await at(modal, 'chat', SENT).waitFor()
      const inTalk = () => modal.locator('.dc-talk-file', { hasText: SENT }).count()
      const before = await inTalk()
      for (const [key, value] of [['concept', 'doc_check_concept_agreement'], ['files', 'general'], ['chat', 'doc_check_chat']]) {
        await row(modal, SENT).dragTo(part(modal, key))
        await at(modal, key, SENT).waitFor()
        assert.equal(await category(page, SENT), value)
        assert.equal(await row(modal, SENT).count(), 1)
        assert.equal(await row(modal, SENT).locator('.dcr-doc-chip-del').count(), 0, key)
        assert.equal(await row(modal, SENT).locator('.rq-doc-sent').count(), 1, key)
      }
      assert.equal(await inTalk(), before)
      assert.deepEqual(alerts, [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('сервер отказал — строка возвращается на место, причина видна', async () => {
    const { page, modal, alerts, close } = await openCard()
    try {
      await page.evaluate(() => { window.__fakeHold = ({ table, op }) => (table === 's3_documents' && op === 'update' ? { error: { message: 'нет права' } } : {}) })
      await row(modal, DP).dragTo(part(modal, 'concept'))
      await page.waitForTimeout(400)
      assert.deepEqual(await names(modal, 'files'), [DP])
      assert.equal(alerts.length, 1)
      assert.match(alerts[0], /Не удалось перенести файл: нет права/)
    } finally { await close() }
  })

  it('без права правки переносить нечем', async () => {
    const readonly = await openCard({ extra: '&canEdit=0' })
    try {
      assert.equal(await readonly.modal.locator('.dcr-doc-chip[draggable="true"], .rq-doc-move, .rq-doc-grip').count(), 0)
      await row(readonly.modal, DP).dragTo(part(readonly.modal, 'concept'))
      assert.deepEqual(await names(readonly.modal, 'files'), [DP])
      assert.equal(await part(readonly.modal, 'chat').count(), 0, 'пустой раздел без права правки не показывается')
      assert.deepEqual(readonly.errors, [])
    } finally { await readonly.close() }
  })

  it('телефон: меню «Перенести в…» видно и переносит пальцем', async () => {
    const { page, modal, errors, alerts, close } = await openCard({ viewport: { width: 390, height: 844 }, touch: true })
    try {
      const button = modal.getByRole('button', { name: `Перенести в другой раздел: ${DP}` })
      const box = await button.boundingBox()
      assert.ok(box.width >= 40 && box.height >= 40, JSON.stringify(box))
      for (const [key, title] of [['concept', 'Понятийное соглашение'], ['chat', 'Из обсуждения'], ['files', 'Загружаемые документы']]) {
        await button.tap()
        await page.getByRole('menuitem', { name: title }).tap()
        await at(modal, key, DP).waitFor()
      }
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'move-phone.png') })
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
      assert.deepEqual(alerts, [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
