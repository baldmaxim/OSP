// Перенос файла заявки на проверку ДП/ДС между частями «Понятийное соглашение» и «Загружаемые документы» в Chromium (стенд
// tests/tender/ui, route=/doc-check-requests&docCheck=1&docCheckMd=1, карточка dcr-2): строку перетаскивают туда и обратно,
// «.md» остаётся у файла; без права правки и у файлов обсуждения перетаскивания нет; на телефоне — кнопка «Перенести».
// Сервер и база — tests/osp-api/doc-check-file-move.test.mjs. Люди и файлы вымышлены.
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
    await modal.locator('.dc-file').first().waitFor()
    return { page, modal, errors, alerts, close: () => context.close().catch(() => {}) }
  }
  const part = (modal, key) => modal.locator(`.dc-files-part[data-part="${key}"]`)
  const names = (modal, key) => part(modal, key).locator('.dc-file-name').allTextContents()
  const row = (modal, name) => modal.locator('.dc-file').filter({ has: modal.page().locator(`.dc-file-name[title="Открыть: ${name}"]`) })
  const category = (page, name) => page.evaluate((n) => window.__fakeDb.s3_documents.find((d) => d.file_name === n).doc_category, name)

  it('перетаскивание туда и обратно: меняется только часть, «.md» остаётся', async () => {
    const { page, modal, errors, alerts, close } = await openCard()
    try {
      assert.deepEqual(await names(modal, 'concept'), [CONCEPT])
      assert.deepEqual(await names(modal, 'files'), [DP])
      await row(modal, DP).dragTo(part(modal, 'concept'))
      await part(modal, 'concept').locator(`.dc-file-name[title="Открыть: ${DP}"]`).waitFor()
      assert.equal(await category(page, DP), 'doc_check_concept_agreement')
      assert.deepEqual(await names(modal, 'files'), [])
      assert.equal(await part(modal, 'files').locator('.dc-files-count').count(), 0)
      assert.equal(await modal.locator('.dc-files-part.is-over, .dc-file.is-dragging').count(), 0)

      // Обратно — и файл с «.md»: кнопка «есть» переезжает вместе со строкой.
      await row(modal, CONCEPT).dragTo(part(modal, 'files'))
      await part(modal, 'files').getByRole('button', { name: `Файл .md есть: ${CONCEPT}`, exact: true }).waitFor()
      assert.equal(await category(page, CONCEPT), 'general')
      await row(modal, DP).dragTo(part(modal, 'files'))
      await part(modal, 'files').locator(`.dc-file-name[title="Открыть: ${DP}"]`).waitFor()
      assert.equal(await category(page, DP), 'general')
      assert.deepEqual(await names(modal, 'concept'), [])
      assert.equal(await modal.locator('.dc-file').count(), 2, 'файлы не задвоились и не пропали')
      // С мышью кнопка «Перенести» не занимает места, с клавиатуры — появляется при фокусе.
      const button = modal.getByRole('button', { name: `Перенести в «Понятийное соглашение»: ${DP}` })
      assert.ok((await button.boundingBox()).width <= 1)
      await button.focus()
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Tab')
      assert.ok((await button.boundingBox()).width > 20)
      await page.keyboard.press('Enter')
      await part(modal, 'concept').locator(`.dc-file-name[title="Открыть: ${DP}"]`).waitFor()
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'move-desktop.png') })
      assert.deepEqual(alerts, [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('без права правки и у файлов обсуждения переносить нечем', async () => {
    const readonly = await openCard({ extra: '&canEdit=0' })
    try {
      assert.equal(await readonly.modal.locator('.dc-file[draggable="true"], .dc-file-move').count(), 0)
      await row(readonly.modal, DP).dragTo(part(readonly.modal, 'concept'))
      assert.deepEqual(await names(readonly.modal, 'files'), [DP])
      assert.deepEqual(readonly.errors, [])
    } finally { await readonly.close() }
    const chat = await openCard({ extra: '&dcChatFiles=1', id: 'dcr-3' })
    try {
      await part(chat.modal, 'chat').locator('.dc-file').first().waitFor()
      assert.equal(await part(chat.modal, 'chat').locator('.dc-file[draggable="true"], .dc-file-move').count(), 0)
      assert.deepEqual(chat.errors, [])
    } finally { await chat.close() }
  })

  it('телефон: кнопка «Перенести» видна и переносит туда и обратно', async () => {
    const { page, modal, errors, alerts, close } = await openCard({ viewport: { width: 390, height: 844 }, touch: true })
    try {
      const there = modal.getByRole('button', { name: `Перенести в «Понятийное соглашение»: ${DP}` })
      assert.ok((await there.boundingBox()).width >= 36)
      await there.tap()
      await part(modal, 'concept').locator(`.dc-file-name[title="Открыть: ${DP}"]`).waitFor()
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'move-phone.png') })
      await modal.getByRole('button', { name: `Перенести в «Загружаемые документы»: ${DP}` }).tap()
      await part(modal, 'files').locator(`.dc-file-name[title="Открыть: ${DP}"]`).waitFor()
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
      assert.deepEqual(alerts, [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
