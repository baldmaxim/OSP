// «.md» (распознанный текст) у PDF в файлах заявки на проверку ДП/ДС: кнопка, меню и окно просмотра в Chromium (стенд
// tests/tender/ui, route=/doc-check-requests&docCheck=1&docCheckMd=1, у dcr-2 — два PDF; сервер — doc-check-md-fake.js):
//   • весь путь сотрудника: загрузка, просмотр, скачивание, замена, удаление; только .md, не пустой и не больше 5 МиБ;
//   • текст .md показывается как есть: HTML внутри файла не выполняется и не становится разметкой;
//   • кнопка — только у PDF, и у файлов из обсуждения; без права правки — только просмотр и скачивание, серой нет;
//   • сервер без функции (503, прежний портал) — кнопок нет, карточка как раньше; отказ сервера — сообщением;
//   • 1440, 390 и 320 px, обе темы: меню и окно поверх карточки, на узком телефоне кнопки — под именем файла.
// Сервер и база — tests/osp-api/doc-check-md*.test.mjs. Люди и файлы вымышлены.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const DP = 'ДП СУ2-001.pdf'
const CONCEPT = 'Понятийное соглашение СУ2.pdf'
const HOSTILE = '# Договор\n\n<script>window.__xss = 1</script>\n<img src=x onerror="window.__xss = 2">\n<b>жирный</b> [ссылка](javascript:alert(1))\n'
const mdFile = (text, name = 'распознано.md') => ({ name, mimeType: 'text/markdown', buffer: Buffer.from(text) })

describe('«.md» у файла заявки в браузере', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  const openPage = async (extra = '&docCheckMd=1', { viewport = { width: 1440, height: 900 }, theme = null, touch = false } = {}) => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport, hasTouch: touch, isMobile: touch, acceptDownloads: true })
    const page = await context.newPage()
    const errors = []
    const alerts = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', (d) => { if (d.type() === 'alert') alerts.push(d.message()); d.accept() })
    await page.goto(`${stand.url}?route=/doc-check-requests&docCheck=1&latency=0${extra}`)
    await page.locator('.dc-board, .dc-error').first().waitFor({ timeout: 120000 })
    if (theme) await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    return { page, errors, alerts, close: () => context.close().catch(() => {}) }
  }
  const openCard = async (page, id = 'dcr-2') => {
    // Карточка доски на телефоне может быть за краем экрана колонки — нажимаем через DOM.
    await page.locator(`.dc-column .dc-card[data-id="${id}"]`).first().dispatchEvent('click')
    const modal = page.locator('.dc-detail-modal')
    await modal.waitFor()
    await modal.locator('.dc-file').first().waitFor()
    return modal
  }
  const row = (modal, name) => modal.locator('.dc-file').filter({ has: modal.page().locator(`.dc-file-name[title="Открыть: ${name}"]`) })
  const uploadBtn = (modal, name) => modal.getByRole('button', { name: `Загрузить файл .md: ${name}`, exact: true })
  const hasBtn = (modal, name) => modal.getByRole('button', { name: `Файл .md есть: ${name}`, exact: true })
  const input = (modal, name) => modal.locator(`input[aria-label="Файл .md: ${name}"]`)
  const menu = (page) => page.locator('.doc-md-menu')
  const items = (page) => menu(page).getByRole('menuitem').allTextContents().then((all) => all.map((t) => t.trim()))
  const preview = (page) => page.locator('.dc-md-dialog')
  const calls = (page, method) => page.evaluate((m) => window.__docMd.calls.filter((c) => c.method === m), method)

  it('весь путь: выбрать файл, посмотреть текстом, скачать, заменить, удалить', async () => {
    const { page, errors, alerts, close } = await openPage()
    try {
      const modal = await openCard(page)
      await uploadBtn(modal, DP).waitFor()
      // У понятийного соглашения .md уже есть (загрузил бот), у договора — нет.
      assert.equal(await uploadBtn(modal, CONCEPT).count(), 0)
      assert.match(await hasBtn(modal, CONCEPT).getAttribute('title'), /Понятийное соглашение СУ2\.pdf\.md — ключ API: Бот распознавания · \d{2}\.\d{2}\.\d{4}/)
      // Порядок кнопок строки: перенести (с мышью скрыта), .md, скачать, удалить.
      assert.deepEqual(await row(modal, DP).locator('.dc-file-actions > button').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label').split(' ')[0])),
        ['Перенести', 'Загрузить', 'Скачать', 'Удалить'])

      const chooser = page.waitForEvent('filechooser')
      await uploadBtn(modal, DP).click()
      await (await chooser).setFiles(mdFile(HOSTILE))
      await hasBtn(modal, DP).waitFor()
      const [put] = await calls(page, 'PUT')
      assert.equal(put.path, '/api/doc-check-md/files/dcr-file-1')
      assert.equal(put.type, 'text/markdown')
      assert.equal(put.body, HOSTILE)
      assert.match(await hasBtn(modal, DP).getAttribute('title'), /ДП СУ2-001\.pdf\.md — Стендов Стенд Стендович/)

      await hasBtn(modal, DP).click()
      assert.deepEqual(await items(page), ['Посмотреть', 'Скачать', 'Заменить', 'Удалить'])
      assert.equal(await menu(page).locator('.doc-md-menu-name').textContent(), `${DP}.md`)
      assert.match(await menu(page).locator('.doc-md-menu-note').textContent(), /Стендов Стенд Стендович · /)
      await menu(page).getByRole('menuitem', { name: 'Посмотреть' }).click()
      await preview(page).locator('.dc-md-text').waitFor()
      assert.equal(await preview(page).getByRole('heading').textContent(), `${DP}.md`)
      assert.equal(await preview(page).locator('.dc-md-text').textContent(), HOSTILE, 'текст как есть')
      assert.equal(await preview(page).locator('.dc-md-text *').count(), 0, 'разметки из файла нет')
      assert.equal(await page.evaluate(() => window.__xss), undefined)
      // Escape закрывает только окно просмотра; фокус — на кнопке «.md».
      await page.keyboard.press('Escape')
      await preview(page).waitFor({ state: 'detached' })
      assert.equal(await modal.count(), 1)
      await page.waitForFunction((label) => document.activeElement?.getAttribute('aria-label') === label, `Файл .md есть: ${DP}`)

      await hasBtn(modal, DP).click()
      const download = page.waitForEvent('download')
      await menu(page).getByRole('menuitem', { name: 'Скачать' }).click()
      const file = await download
      assert.equal(file.suggestedFilename(), `${DP}.md`)
      assert.equal(await readFile(await file.path(), 'utf8'), HOSTILE)

      await hasBtn(modal, DP).click()
      const again = page.waitForEvent('filechooser')
      await menu(page).getByRole('menuitem', { name: 'Заменить' }).click()
      await (await again).setFiles(mdFile('вторая редакция'))
      await page.waitForFunction(() => window.__docMd.items.get('dcr-file-1')?.text === 'вторая редакция')
      await hasBtn(modal, DP).waitFor()

      await hasBtn(modal, DP).click()
      await menu(page).getByRole('menuitem', { name: 'Удалить' }).click()
      await uploadBtn(modal, DP).waitFor()
      assert.equal(await page.evaluate(() => window.__docMd.items.has('dcr-file-1')), false)
      assert.equal((await calls(page, 'DELETE'))[0].body, '{}', 'DELETE с телом-объектом')
      // Сами файлы заявки не менялись, .md в их список не попал.
      assert.equal(await modal.locator('.dc-file').count(), 2)
      assert.deepEqual(alerts, [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('не .md, пустой и больше 5 МиБ не отправляются; отказ сервера — сообщением, список перечитывается', async () => {
    const { page, errors, alerts, close } = await openPage()
    try {
      const modal = await openCard(page)
      await uploadBtn(modal, DP).waitFor()
      await input(modal, DP).setInputFiles(mdFile('t', 'заметка.txt'))
      await input(modal, DP).setInputFiles(mdFile(''))
      await input(modal, DP).setInputFiles(mdFile(Buffer.alloc(5 * 1024 * 1024 + 1, 'a')))
      await page.waitForFunction(() => true)
      assert.deepEqual(alerts, ['Нужен файл с расширением .md', 'Файл .md пустой', 'Файл .md не загружен: Файл .md больше 5 МиБ'])
      assert.equal((await calls(page, 'PUT')).length, 0)

      alerts.length = 0
      const lists = (await calls(page, 'GET')).filter((c) => c.path.includes('/requests/')).length
      await page.evaluate(() => window.__docMd.next.push({ status: 503, body: { error: 'Портал в режиме «только чтение»', code: 'OSP_READONLY' } }))
      await input(modal, DP).setInputFiles(mdFile('t'))
      await uploadBtn(modal, DP).waitFor()
      await page.waitForFunction((n) => window.__docMd.calls.filter((c) => c.path.includes('/requests/')).length > n, lists)
      assert.deepEqual(alerts, ['Файл .md не загружен: Портал в режиме «только чтение»'])

      // .md удалил другой: «Посмотреть» сообщает, кнопка становится серой.
      await page.evaluate(() => window.__docMd.items.delete('dcr-file-2'))
      await hasBtn(modal, CONCEPT).click()
      await menu(page).getByRole('menuitem', { name: 'Посмотреть' }).click()
      assert.equal(await preview(page).getByRole('alert').textContent(), 'Не удалось открыть файл: Файл не найден')
      assert.equal(await preview(page).getByRole('button', { name: 'Скачать' }).isDisabled(), true)
      await preview(page).getByRole('button', { name: 'Закрыть' }).last().click()
      await uploadBtn(modal, CONCEPT).waitFor()
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('кнопка только у PDF, и у файла из обсуждения', async () => {
    const { page, errors, close } = await openPage('&docCheckMd=1&dcChatFiles=1')
    try {
      await page.evaluate(() => window.__fakeDb.s3_documents.push({ id: 'dcr-file-docx', owner_type: 'doc_check_request', owner_id: 'dcr-3',
        file_name: 'Протокол.docx', mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        s3_key: 'doc-check-requests/dcr-3/p.docx', size_bytes: 10, created_at: '2026-10-21T10:00:00Z' }))
      const modal = await openCard(page, 'dcr-3')
      const chat = modal.locator('.dc-files-part[data-part="chat"]')
      await chat.getByText('Замечания юриста.pdf').waitFor()
      await uploadBtn(modal, 'Замечания юриста.pdf').waitFor()
      assert.equal(await row(modal, 'Протокол.docx').locator('.dc-file-md').count(), 0)
      assert.equal(await row(modal, 'Протокол.docx').evaluate((el) => el.classList.contains('has-md')), false)
      assert.equal(await chat.locator('.dc-file-del').count(), 0, 'сам файл переписки не удалить')
      await input(modal, 'Замечания юриста.pdf').setInputFiles(mdFile('# Замечания'))
      await hasBtn(modal, 'Замечания юриста.pdf').waitFor()
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('без права правки: зелёная — «Посмотреть» и «Скачать», серой и выбора файла нет', async () => {
    const { page, errors, close } = await openPage('&docCheckMd=1&canEdit=0')
    try {
      const modal = await openCard(page)
      await hasBtn(modal, CONCEPT).waitFor()
      assert.equal(await modal.locator('.dc-file-md').count(), 1)
      assert.equal(await modal.locator('input[aria-label^="Файл .md"]').count(), 0)
      await hasBtn(modal, CONCEPT).click()
      assert.deepEqual(await items(page), ['Посмотреть', 'Скачать'])
      await menu(page).getByRole('menuitem', { name: 'Посмотреть' }).click()
      await preview(page).locator('.dc-md-text').waitFor()
      assert.match(await preview(page).locator('.dc-md-text').textContent(), /Понятийное соглашение/)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('сервер без функции (503) и прежний портал (маршрута нет) — кнопок нет, карточка как раньше', async () => {
    for (const extra of ['&docCheckMd=missing', '']) {
      const { page, errors, alerts, close } = await openPage(extra)
      try {
        const modal = await openCard(page)
        await page.waitForTimeout(500)
        assert.equal(await modal.locator('.dc-file-md, .dc-file.has-md, input[aria-label^="Файл .md"]').count(), 0, extra)
        assert.equal(await modal.getByRole('button', { name: `Скачать ${DP}`, exact: true }).count(), 1, extra)
        assert.equal(await modal.getByRole('button', { name: `Удалить ${DP}`, exact: true }).count(), 1, extra)
        assert.deepEqual(alerts, [], extra)
        assert.deepEqual(errors, [], extra)
      } finally { await close() }
    }
  })

  for (const [width, theme] of [[1440, 'dark'], [390, null], [320, 'dark']]) {
    it(`${width}px${theme ? ', тёмная тема' : ''}: кнопки нажимаются, меню и окно поверх карточки, ничего не уезжает вбок`, async () => {
      const phone = width < 500
      const { page, errors, close } = await openPage('&docCheckMd=1', { viewport: { width, height: phone ? 740 : 900 }, theme, touch: phone })
      try {
        const modal = await openCard(page)
        await uploadBtn(modal, DP).waitFor()
        const line = row(modal, DP)
        if (process.env.DOC_MD_SHOTS) await line.screenshot({ path: `${process.env.DOC_MD_SHOTS}/row-empty-${width}.png` })
        const name = await line.locator('.dc-file-main').boundingBox()
        const button = await uploadBtn(modal, DP).boundingBox()
        if (phone) {
          assert.ok(button.height >= 40 && button.width >= 40, `кнопка под палец: ${button.width}×${button.height}`)
          assert.ok(button.y >= name.y + name.height - 1, 'кнопки — второй строкой под именем')
        } else {
          assert.ok(button.x >= name.x + name.width - 1, 'кнопки — справа от имени')
        }
        const wide = () => page.evaluate(() => {
          const el = document.querySelector('.dc-detail-modal')
          return el.scrollWidth - el.clientWidth
        })
        assert.ok(await wide() <= 0, 'карточка не шире экрана')

        const long = `${'очень_длинная_строка_без_пробелов_'.repeat(20)}\n`
        await input(modal, DP).setInputFiles(mdFile(long + 'текст '.repeat(3000)))
        await hasBtn(modal, DP).waitFor()
        await hasBtn(modal, DP).scrollIntoViewIfNeeded()
        await hasBtn(modal, DP).click()
        const onTop = await menu(page).getByRole('menuitem').evaluateAll((els) => els.map((el) => {
          const r = el.getBoundingClientRect()
          return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
        }))
        assert.deepEqual(onTop, [true, true, true, true], 'все пункты меню на экране и поверх карточки')
        await menu(page).getByRole('menuitem', { name: 'Посмотреть' }).click()
        await preview(page).locator('.dc-md-text').waitFor()
        const box = await preview(page).boundingBox()
        assert.ok(box.x >= 0 && box.x + box.width <= width + 0.5, 'окно в пределах экрана')
        assert.ok(await preview(page).locator('.dc-md-text').evaluate((el) => el.scrollWidth - el.clientWidth) <= 0, 'строки переносятся')
        const close1 = await preview(page).locator('.sh-dialog__close').boundingBox()
        assert.equal(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.sh-dialog__close'),
          { x: close1.x + close1.width / 2, y: close1.y + close1.height / 2 }), true, '«×» ничем не закрыт')
        if (process.env.DOC_MD_SHOTS) await page.screenshot({ path: `${process.env.DOC_MD_SHOTS}/preview-${width}.png` })
        await preview(page).locator('.sh-dialog__close').click()
        if (process.env.DOC_MD_SHOTS) {
          await line.scrollIntoViewIfNeeded()
          await page.screenshot({ path: `${process.env.DOC_MD_SHOTS}/card-${width}.png` })
          await hasBtn(modal, DP).click()
          await page.screenshot({ path: `${process.env.DOC_MD_SHOTS}/menu-${width}.png` })
        }
        assert.deepEqual(errors, [])
      } finally { await close() }
    })
  }
})
