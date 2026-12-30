// «Документы» окна заявки на ДС (доска): «.md» у файлов, кроме текстовых, и перенос файла между всеми разделами, включая «Из
// обсуждения», — в Chromium (стенд tests/tender/ui, route=/dc-requests&dcStats=1&dcBoard=1&docCheckMd=1; обсуждение — &dcTalk=1). Сервер и база — tests/osp-api/doc-check-md.test.mjs и
// doc-check-file-move.test.mjs. Люди и файлы вымышлены.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const SHOTS = process.env.DC_DOCS_SHOTS || ''

describe('Документы окна заявки на ДС: .md и перенос между разделами', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  const FILES = [['md-xlsx', 'Расчёт.xlsx', 'general'], ['md-docx', 'Пояснение.docx', 'general'], ['md-pdf', 'Акт.pdf', 'final']]
  async function openWindow({ extra = '', viewport = { width: 1440, height: 900 }, touch = false } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport, hasTouch: touch, isMobile: touch })
    const page = await context.newPage()
    const errors = []
    const alerts = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', (d) => { if (d.type() === 'alert') alerts.push(d.message()); d.accept() })
    await page.goto(`${stand.url}?route=/dc-requests&dcStats=1&dcBoard=1&latency=0&docCheckMd=1${extra}`)
    await page.locator('.dcb-board .dc-card').first().waitFor({ timeout: 120000 })
    // Файлы кладутся в «базу» стенда, страница перечитывает их при возврате в раздел.
    const id = await page.evaluate((files) => {
      const card = document.querySelector('.dcb-board .dc-card').dataset.id
      window.__fakeDb.s3_documents = window.__fakeDb.s3_documents.filter(d => d.owner_id !== card)
      files.forEach(([fid, name, cat], i) => window.__fakeDb.s3_documents.push({ id: fid, owner_type: 'dc_request', owner_id: card, doc_category: cat,
        file_name: name, mime_type: 'application/octet-stream', s3_key: `dc-requests/${card}/${fid}`, size_bytes: 10, created_at: `2026-12-2${i}T10:00:00Z` }))
      window.__fakeTouch?.('s3_documents')
      return card
    }, FILES)
    await page.evaluate(() => window.__navigate('/tasks'))
    await page.locator('.dcb-board').waitFor({ state: 'detached' })
    await page.evaluate(() => window.__navigate('/dc-requests'))
    await page.locator(`.dcb-board .dc-card[data-id="${id}"] .dc-card-title`).click()
    const win = page.locator('.dcb-window')
    await win.locator('.dcr-doc-chip').nth(2).waitFor()
    return { page, win, id, errors, alerts, close: () => context.close().catch(() => {}) }
  }
  const section = (win, key) => win.locator(`.rq-part[data-section="${key}"]`)
  const names = (win, key) => section(win, key).locator('.dcr-doc-chip-desc').allTextContents()
  const chip = (win, name) => win.locator('.dcr-doc-chip').filter({ hasText: name })
  const category = (page, id) => page.evaluate(rid => window.__fakeDb.s3_documents.find(d => d.id === rid).doc_category, id)
  const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }) }

  it('.md: приложить к Excel, посмотреть, удалить; у Word кнопки нет; Escape закрывает только верхнее', async () => {
    const { page, win, errors, alerts, close } = await openWindow()
    try {
      const md = chip(win, 'Расчёт.xlsx').locator('.dc-file-md')
      await md.waitFor()
      assert.equal(await chip(win, 'Пояснение.docx').locator('.dc-file-md').count(), 0)
      await chip(win, 'Расчёт.xlsx').locator('input[type=file]').setInputFiles({ name: 'любое.md', mimeType: 'text/markdown', buffer: Buffer.from('# Расчёт\nИтого 10') })
      await chip(win, 'Расчёт.xlsx').locator('.dc-file-md.is-on').waitFor()
      await md.click()
      await page.locator('.dc-md-menu').waitFor()
      await shot(page, 'menu')
      await page.keyboard.press('Escape')
      await page.locator('.dc-md-menu').waitFor({ state: 'detached' })
      assert.equal(await win.count(), 1, 'Escape закрыл меню, окно заявки осталось')
      await md.click()
      await page.getByRole('menuitem', { name: 'Посмотреть' }).click()
      await page.locator('.dc-md-text', { hasText: 'Итого 10' }).waitFor()
      assert.equal(await page.locator('.dcb-window-host > [inert]').count(), 1)
      await shot(page, 'preview')
      await page.keyboard.press('Escape')
      await page.locator('.dc-md-text').waitFor({ state: 'detached' })
      assert.equal(await win.count(), 1, 'Escape закрыл просмотр, окно заявки осталось')
      await md.click()
      await page.getByRole('menuitem', { name: 'Удалить' }).click()
      await chip(win, 'Расчёт.xlsx').locator('.dc-file-md:not(.is-on)').waitFor()
      assert.deepEqual([errors, alerts], [[], []])
    } finally { await close() }
  })

  const moveTo = async (page, win, name, target) => {
    await chip(win, name).locator('.rq-doc-move').press('Enter')
    await page.getByRole('menuitem', { name: target, exact: true }).click()
  }

  it('перенос: мышью (за строку и за захват) и из меню; «История» пишет перенос; отказ возвращает строку', async () => {
    const { page, win, id, errors, alerts, close } = await openWindow()
    try {
      await chip(win, 'Расчёт.xlsx').dragTo(section(win, 'final'))
      await section(win, 'final').locator('.dcr-doc-chip', { hasText: 'Расчёт.xlsx' }).waitFor()
      assert.deepEqual(await names(win, 'general'), ['Пояснение.docx'])
      assert.equal(await win.locator('.rq-part.is-over, [data-dragging]').count(), 0)
      await page.waitForFunction(() => window.__fakeDb.s3_documents.find(d => d.id === 'md-xlsx').doc_category === 'final')
      await moveTo(page, win, 'Расчёт.xlsx', 'Рабочие документы')
      await section(win, 'general').locator('.dcr-doc-chip', { hasText: 'Расчёт.xlsx' }).waitFor()
      await page.waitForFunction(rid => window.__fakeDb.dc_request_audit_log.filter(e => e.dc_request_id === rid && e.event_type === 'file_moved').length === 2, id)
      assert.deepEqual(await page.evaluate(rid => window.__fakeDb.dc_request_audit_log.filter(e => e.dc_request_id === rid && e.event_type === 'file_moved').map(e => e.description), id),
        ['Расчёт.xlsx: «Документы» → «Итоговые документы»', 'Расчёт.xlsx: «Итоговые документы» → «Документы»'])
      await chip(win, 'Пояснение.docx').locator('.rq-doc-grip').dragTo(section(win, 'final'))
      await section(win, 'final').locator('.dcr-doc-chip', { hasText: 'Пояснение.docx' }).waitFor()
      // Escape закрывает меню переноса, а не окно; фокус возвращается на кнопку.
      await chip(win, 'Расчёт.xlsx').locator('.rq-doc-move').press('Enter')
      const menu = page.getByRole('menu', { name: 'Перенести: Расчёт.xlsx' })
      await menu.waitFor()
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Escape')
      await menu.waitFor({ state: 'detached' })
      assert.equal(await win.count(), 1)
      assert.ok(await chip(win, 'Расчёт.xlsx').locator('.rq-doc-move').evaluate(el => el === document.activeElement))
      // Перенос с клавиатуры: фокус — на том же файле уже в новом разделе, рамка — внутрь кнопки (край строки её не обрезает).
      for (const [key, title] of [['final', 'Итоговые документы'], ['general', 'Рабочие документы']]) {
        await page.keyboard.press('Enter')
        await page.getByRole('menuitem', { name: title, exact: true }).press('Enter')
        await section(win, key).locator('.dcr-doc-chip', { hasText: 'Расчёт.xlsx' }).waitFor()
        await page.waitForFunction(k => document.activeElement?.matches('.rq-doc-move:focus-visible') && document.activeElement.closest('[data-section]').dataset.section === k, key)
        assert.equal(await page.evaluate(() => getComputedStyle(document.activeElement).outlineOffset), '-2px')
      }
      assert.deepEqual([errors, alerts], [[], []])
      // Файл уже удалили другие: перенос не прошёл — строка на прежнем месте, причина видна.
      await page.evaluate(() => { window.__fakeDb.s3_documents = window.__fakeDb.s3_documents.filter(d => d.id !== 'md-pdf') })
      await moveTo(page, win, 'Акт.pdf', 'Рабочие документы')
      await page.waitForTimeout(300)
      assert.equal(alerts.length, 1, alerts.join())
      assert.deepEqual((await names(win, 'final')).sort(), ['Акт.pdf', 'Пояснение.docx'])
    } finally { await close() }
  })

  it('«Из обсуждения»: отправленный файл — в раздел и обратно, удалить нельзя; файл раздела туда — без сообщения, удалить можно', async () => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width: 1440, height: 1000 } })
    const page = await context.newPage()
    const errors = []
    const dialogs = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('dialog', (d) => { dialogs.push(d.message()); d.accept() })
    try {
      await page.goto(`${stand.url}?route=/dc-requests&dcStats=1&dcBoard=1&latency=0&dcTalk=1`)
      const card = page.locator('.dcb-board .dc-card[data-id="d2"]')
      await card.locator('.dc-card-title').click({ timeout: 120000 })
      const win = page.locator('.dcb-window')
      const SENT = 'Замечания к расчёту.pdf'
      await section(win, 'chat').locator('.dcr-doc-chip', { hasText: SENT }).waitFor()
      const clip = () => card.locator('.dc-count[title="Файлы заявки"]').textContent()
      const talk = () => page.evaluate(() => window.__fakeDb.dc_request_comments.length)
      const [total, said] = [await clip(), await talk()]
      assert.equal(await chip(win, SENT).locator('.dcr-doc-chip-del').count(), 0)
      assert.equal(await chip(win, SENT).locator('.rq-doc-sent').count(), 1, 'отметка «отправлен»')

      await chip(win, SENT).dragTo(section(win, 'final'))
      await section(win, 'final').locator('.dcr-doc-chip', { hasText: SENT }).waitFor()
      await page.waitForFunction(() => window.__fakeDb.s3_documents.find(d => d.id === 'dct-1').doc_category === 'final')
      assert.equal(await section(win, 'chat').locator('.dcr-doc-chip', { hasText: SENT }).count(), 0, 'в «Из обсуждения» его больше нет')
      assert.equal(await win.locator('.dc-talk-msg .dc-talk-file', { hasText: SENT }).count(), 1, 'в сообщении — остался')
      assert.equal(await chip(win, SENT).locator('.dcr-doc-chip-del').count(), 0, 'и в разделе не удалить')
      assert.equal(await clip(), total, 'число файлов карточки прежнее')
      await moveTo(page, win, SENT, 'Из обсуждения')
      await section(win, 'chat').locator('.dcr-doc-chip', { hasText: SENT }).waitFor()
      await page.waitForFunction(() => window.__fakeDb.s3_documents.find(d => d.id === 'dct-1').doc_category === 'dc_request_chat')
      assert.equal(await clip(), total)

      // Файл раздела: сообщения не появляется, строка обычная — её удаляют и переименовывают.
      const own = await page.evaluate(() => window.__fakeDb.s3_documents.find(d => d.owner_id === 'd2' && (d.doc_category || 'general') === 'general'))
      const label = own.notes || own.file_name
      await chip(win, label).first().dragTo(section(win, 'chat'))
      await section(win, 'chat').locator('.dcr-doc-chip', { hasText: label }).waitFor()
      await page.waitForFunction(id => window.__fakeDb.s3_documents.find(d => d.id === id).doc_category === 'dc_request_chat_moved', own.id)
      assert.equal(await talk(), said, 'сообщений не прибавилось')
      assert.equal(await clip(), total)
      assert.equal(await section(win, 'chat').locator('.dcr-doc-chip', { hasText: label }).locator('.rq-doc-sent').count(), 0)
      await shot(page, 'talk-moved')
      await section(win, 'chat').locator('.dcr-doc-chip', { hasText: label }).locator('.dcr-doc-chip-del').click()
      await page.waitForFunction(id => !window.__fakeDb.s3_documents.some(d => d.id === id), own.id)
      assert.equal(dialogs.length, 1, dialogs.join())
      assert.deepEqual(errors, [])
    } finally { await context.close().catch(() => {}) }
  })

  it('телефон: «Перенести в…» видна и нажимается пальцем, строка не вылезает из окна', async () => {
    const { page, win, close } = await openWindow({ viewport: { width: 390, height: 844 }, touch: true })
    try {
      const box = await chip(win, 'Расчёт.xlsx').locator('.rq-doc-move').boundingBox()
      assert.ok(box.width >= 40 && box.height >= 40, JSON.stringify(box))
      assert.ok(await win.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
      await chip(win, 'Расчёт.xlsx').scrollIntoViewIfNeeded()
      await shot(page, 'phone')
      await chip(win, 'Расчёт.xlsx').locator('.rq-doc-move').tap()
      await shot(page, 'phone-move')
      await page.getByRole('menuitem', { name: 'Итоговые документы' }).tap()
      await page.waitForFunction(() => window.__fakeDb.s3_documents.find(d => d.id === 'md-xlsx').doc_category === 'final')
      assert.equal(await category(page, 'md-xlsx'), 'final')
    } finally { await close() }
  })
})
