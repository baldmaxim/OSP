// «ИИ-анализ» в карточке заявки на проверку ДП/ДС: кнопка и окно в Chromium (стенд tests/tender/ui,
// route=/doc-check-requests&docCheck=1&docCheckAi=1; сервер по договору docs/DOC_CHECK_AI.md, разд. 2, — doc-check-ai-fake.js):
//   • кнопка — юристу и администратору; сервер без функции (503, 404, 403, прежний портал) — кнопки нет;
//   • результат виден сразу, без подтверждения, в обсуждение ничего не пишется; вердикт — простым текстом;
//   • заявка, отзыв, повтор; опрос раз в 20 с, пока окно открыто и анализ ждёт или идёт, и только на видимой вкладке;
//   • поздний ответ не заменяет более новое состояние; второе нажатие, пока идёт запрос, ничего не шлёт;
//   • комментарий: набранный текст опрос не трогает, чужая правка не затирается;
//   • файлы анализа и портала открываются и скачиваются; Escape закрывает только верхнее окно;
//   • основной договор заявки на ДС: строкой, когда выбирать не из чего, списком — когда подходят несколько;
//   • шесть состояний на 1687, 1366, 390 и 320 px в обеих темах (снимки — в DOC_AI_SHOTS).
// Сервер и база — tests/osp-api/doc-check-ai*.test.mjs, клиент — doc-check-ai-client.test.mjs. Люди и файлы вымышлены.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import PizZip from 'pizzip'
import * as XLSX from 'xlsx'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const REPORT = 'Отчёт о проверке договора.pdf'
const CONCEPT = 'Понятийное соглашение СУ2.pdf'
const SHOTS = process.env.DOC_AI_SHOTS
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

function docxBytes(text) {
  const zip = new PizZip()
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`)
  return zip.generate({ type: 'nodebuffer' })
}
function xlsxBytes(text) {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[text]]), 'Протокол')
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })
}

describe('«ИИ-анализ» в карточке заявки: браузер', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 900000 }, () => {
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

  const openPage = async (extra = '&docCheckAi=1', { viewport = { width: 1440, height: 900 }, theme = null, touch = false, clock = false } = {}) => {
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Europe/Moscow', viewport, hasTouch: touch, isMobile: touch, acceptDownloads: true })
    const page = await context.newPage()
    const errors = []
    const dialogs = []
    const answers = { accept: true }
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', (d) => { dialogs.push(d.message()); if (answers.accept) d.accept(); else d.dismiss() })
    if (clock) await page.clock.install()
    await page.goto(`${stand.url}?route=/doc-check-requests&docCheck=1&latency=0${extra}`)
    await page.locator('.dc-board, .dc-error').first().waitFor({ timeout: 120000 })
    if (theme) await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    return { page, errors, dialogs, answers, close: () => context.close().catch(() => {}) }
  }
  const openCard = async (page, id) => {
    // Карточка доски на телефоне может быть за краем экрана колонки — нажимаем через DOM.
    await page.locator(`.dc-column .dc-card[data-id="${id}"]`).first().dispatchEvent('click')
    const modal = page.locator('.dc-detail-modal')
    await modal.waitFor()
    return modal
  }
  const openButton = (page) => page.locator('.dc-detail-modal .dc-ai-open')
  const dialog = (page) => page.locator('.dc-ai')
  const openAi = async (page, id) => {
    await openCard(page, id)
    await openButton(page).click()
    await dialog(page).waitFor()
    return dialog(page)
  }
  const button = (win, name) => win.getByRole('button', { name, exact: true })
  const comment = (win) => win.getByLabel('Комментарий юриста')
  const calls = (page, method) => page.evaluate((m) => window.__docAi.calls.filter((c) => !m || c.method === m), method)
  const gets = (page) => calls(page, 'GET').then((all) => all.filter((c) => c.path.startsWith('requests/')).length)
  const set = (page, id, patch) => page.evaluate(([i, p]) => window.__docAi.set(i, p), [id, patch])
  const setJob = (page, id, state, extra = {}) => page.evaluate(([i, s, e]) => window.__docAi.set(i, { job: window.__docAi.job(s, e) }), [id, state, extra])
  const release = (page) => page.evaluate(() => window.__docAi.release())
  const held = (page) => page.waitForFunction(() => window.__docAi.waiting() > 0)
  // Пауза, за которую опоздавший ответ успел бы попасть на экран.
  const settle = (page) => page.evaluate(() => new Promise((r) => setTimeout(r, 150)))
  const visibility = (page, state) => page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value })
    document.dispatchEvent(new Event('visibilitychange'))
  }, state)
  // Двадцать с лишним секунд часов стенда; после них ответ успевает дойти, и назначается следующий опрос.
  const tick = async (page, times = 1) => { for (let i = 0; i < times; i++) { await page.clock.runFor(20500); await settle(page) } }
  const focused = (page, selector) => page.waitForFunction((s) => document.activeElement?.matches(s), selector)

  it('кнопка — юристу, администратору и суперадминистратору; остальные её не видят и сервер не спрашивают', async () => {
    for (const extra of ['', '&asRole=lawyer', '&asRole=owner&superAdmin=1']) {
      const { page, errors, close } = await openPage(`&docCheckAi=1${extra}`)
      try {
        await openCard(page, 'dcr-2')
        await openButton(page).waitFor()
        assert.match(await openButton(page).textContent(), /^ИИ-анализ\s*готов$/, extra)
        assert.deepEqual(errors, [], extra)
      } finally { await close() }
    }
    for (const role of ['economist', 'engineer', 'construction_head']) {
      const { page, errors, close } = await openPage(`&docCheckAi=1&asRole=${role}`)
      try {
        const modal = await openCard(page, 'dcr-2')
        await modal.locator('.dcr-doc-chip').first().waitFor()
        await settle(page)
        assert.equal(await openButton(page).count(), 0, role)
        assert.equal((await calls(page)).length, 0, role)
        assert.equal(await modal.locator('.sh-tabs').count(), 1, role)
        assert.equal(await modal.locator('.sh-tabs.has-aside').count(), 0, role)
        assert.deepEqual(errors, [], role)
      } finally { await close() }
    }
  })

  it('сервер без функции (503, 404, 403) и прежний портал — кнопки нет, карточка как раньше', async () => {
    for (const extra of ['&docCheckAi=missing', '&docCheckAi=notfound', '&docCheckAi=forbidden', '']) {
      const { page, errors, dialogs, close } = await openPage(extra)
      try {
        const asked = extra ? null : page.waitForResponse((r) => r.url().includes('/api/doc-check-ai/'))
        const modal = await openCard(page, 'dcr-2')
        await (asked || page.waitForFunction(() => window.__docAi.calls.length > 0))
        await settle(page)
        assert.equal(await openButton(page).count(), 0, extra)
        assert.deepEqual(await modal.getByRole('tab').allTextContents(), ['Общая', 'История'], extra)
        const tabs = await modal.locator('.sh-tabs').boundingBox()
        const tab = await modal.getByRole('tab').first().boundingBox()
        assert.ok(Math.abs(tabs.y + tabs.height - (tab.y + tab.height)) <= 1.5, `вкладки на линии: ${extra}`)
        await modal.getByRole('tab', { name: 'История' }).click()
        assert.deepEqual(dialogs, [], extra)
        assert.deepEqual(errors, [], extra)
      } finally { await close() }
    }
  })

  it('нет сети: кнопка есть, в окне — ошибка и «Повторить», пока запрос идёт — «Загрузка…»', async () => {
    const { page, errors, close } = await openPage('&docCheckAi=offline')
    try {
      const win = await openAi(page, 'dcr-2')
      await win.getByRole('alert').filter({ hasText: 'Не удалось загрузить анализ: Сервер недоступен' }).waitFor()
      assert.equal(await win.locator('.dc-box').count(), 0)
      await page.evaluate(() => { window.__docAi.offline = false; window.__docAi.hold('GET') })
      await button(win, 'Повторить').click()
      await held(page)
      assert.equal(await win.getByRole('status').textContent(), 'Загрузка…')
      await release(page)
      await win.locator('.dc-ai-verdict').waitFor()
      assert.equal(await win.getByRole('alert').count(), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('готовый результат виден сразу: без подтверждения, в обсуждении ничего нового, разметка — текстом', async () => {
    const { page, errors, close } = await openPage()
    try {
      const before = await page.evaluate(() => window.__fakeDb.doc_check_request_comments.length)
      await page.evaluate(() => {
        const state = window.__docAi.states.get('dcr-2')
        state.result.verdict = 'Первая строка\n<img src=x onerror="window.__xss = 1"> **жирный** [ссылка](javascript:alert(1))'
      })
      const win = await openAi(page, 'dcr-2')
      const verdict = win.locator('.dc-ai-verdict')
      await verdict.waitFor()
      assert.equal(await verdict.textContent(), 'Первая строка\n<img src=x onerror="window.__xss = 1"> **жирный** [ссылка](javascript:alert(1))')
      assert.equal(await verdict.locator('*').count(), 0)
      assert.equal(await verdict.evaluate((el) => getComputedStyle(el).whiteSpace), 'pre-wrap')
      assert.equal(await page.evaluate(() => window.__xss), undefined)
      assert.equal(await win.getByRole('button', { name: /одтверд|опубликов|отправить/i }).count(), 0)
      assert.deepEqual(await win.locator('.dc-file-name').allTextContents(), [REPORT, 'Протокол разногласий, черновик с очень длинным названием без сокращений.pdf', CONCEPT, 'Приложение 2. График работ.pdf'])
      assert.match(await win.locator('.dc-file-meta').nth(2).textContent(), /^файл заявки · 25\.12\.2026.* · 500,0 КБ$/)
      assert.match(await win.locator('.dc-file-meta').nth(3).textContent(), /^файл договора · /)
      assert.equal(await win.locator('.dc-ai-sub').textContent().then((t) => /СУ2-001/.test(t)), true)
      assert.equal(await page.evaluate(() => window.__fakeDb.doc_check_request_comments.length), before)
      assert.equal((await calls(page)).filter((c) => c.method !== 'GET').length, 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('заявка с комментарием, отзыв, повтор; в работе отозвать нельзя', async () => {
    const { page, errors, close } = await openPage('&docCheckAi=1', { clock: true })
    try {
      const win = await openAi(page, 'dcr-1')
      await win.getByText('Анализа пока нет').waitFor()
      assert.equal(await win.getByText('Файлов нет').count(), 1)
      await comment(win).fill('  Проверить аванс ')
      await button(win, 'Оставить заявку').click()
      await win.getByText(/Заявка на анализ в очереди: Стендов С\. С\., 28\.12\.2026/).waitFor()
      assert.deepEqual(JSON.parse((await calls(page, 'POST'))[0].body), { comment: 'Проверить аванс', commentVersion: 0 })
      assert.equal(await comment(win).inputValue(), 'Проверить аванс')
      assert.equal(await button(win, 'Сохранить').isDisabled(), true)
      assert.match(await openButton(page).textContent(), /в очереди/)

      await button(win, 'Отозвать заявку').click()
      await button(win, 'Оставить заявку').waitFor()
      await button(win, 'Оставить заявку').click()
      await win.getByText(/Заявка на анализ в очереди/).waitFor()
      assert.equal((await calls(page, 'POST'))[1].body, '{}', 'сохранённый комментарий не пересылается')
      assert.equal((await calls(page, 'DELETE'))[0].body, '{}')

      // Заявку взяли в работу — отказ отзыва сообщением, состояние перечитано.
      await setJob(page, 'dcr-1', 'processing', { startedAt: '2026-12-28T12:41:00.000Z' })
      await button(win, 'Отозвать заявку').click()
      await win.getByRole('alert').filter({ hasText: 'Анализ уже выполняется — отозвать нельзя' }).waitFor()
      await win.getByText(/Анализ выполняется с 28\.12\.2026/).waitFor()
      assert.equal(await button(win, 'Отозвать заявку').count(), 0)
      assert.equal(await win.getByRole('button', { name: /Запросить|Оставить/ }).count(), 0)

      // Программа записала результат — опрос его приносит, кнопка «Запросить повторно» возвращается.
      await set(page, 'dcr-1', { job: null, result: { verdict: 'Расхождений нет.', at: '2026-12-28T13:00:00.000Z', files: [] } })
      await page.clock.runFor(21000)
      await win.getByText('Расхождений нет.').waitFor()
      assert.match(await openButton(page).textContent(), /готов/)
      await button(win, 'Запросить повторно').click()
      await win.getByText(/Ниже прежний вердикт, новый его заменит\./).waitFor()
      assert.equal(await win.locator('.dc-ai-verdict').textContent(), 'Расхождений нет.')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('опрос раз в 20 секунд: только пока окно открыто, анализ не окончен и вкладка на экране', async () => {
    const { page, errors, close } = await openPage('&docCheckAi=1', { clock: true })
    try {
      // Окно закрыто: состояние читается при открытии карточки и не опрашивается.
      await openCard(page, 'dcr-4')
      await openButton(page).waitFor()
      const card = await gets(page)
      await page.clock.runFor(65000)
      assert.equal(await gets(page), card, 'без окна')

      await openButton(page).click()
      await dialog(page).waitFor()
      const opened = await gets(page)
      assert.equal(opened, card + 1, 'при открытии окна — свежее состояние')
      await page.clock.runFor(18000)
      assert.equal(await gets(page), opened, 'раньше 20 с не спрашивает')
      await page.clock.runFor(2500)
      await settle(page)
      assert.equal(await gets(page), opened + 1)
      await tick(page, 2)
      assert.equal(await gets(page), opened + 3)

      await visibility(page, 'hidden')
      await page.clock.runFor(65000)
      assert.equal(await gets(page), opened + 3, 'скрытая вкладка не спрашивает')
      await visibility(page, 'visible')
      await settle(page)
      // Ещё раз ушли и сразу вернулись: саму карточку страница так часто не перечитывает, а окно спрашивает тут же.
      await visibility(page, 'hidden')
      const away = await gets(page)
      await visibility(page, 'visible')
      await settle(page)
      assert.equal(await gets(page), away + 1, 'вернулись — запрос сразу, не через 20 с')
      await tick(page)
      assert.equal(await gets(page), away + 2, 'и дальше — по одному раз в 20 с')

      // Вкладку скрыли, пока ответ был в пути: после него новый запрос не назначается.
      await page.evaluate(() => window.__docAi.hold('GET'))
      await page.clock.runFor(20500)
      await held(page)
      await visibility(page, 'hidden')
      await release(page)
      await settle(page)
      const hidden = await gets(page)
      await page.clock.runFor(65000)
      assert.equal(await gets(page), hidden, 'ответ пришёл на скрытой вкладке')
      await visibility(page, 'visible')
      await settle(page)

      // Анализ окончен — опрос прекращается.
      await set(page, 'dcr-4', { job: null })
      await tick(page)
      await button(dialog(page), 'Оставить заявку').waitFor()
      const done = await gets(page)
      await page.clock.runFor(65000)
      assert.equal(await gets(page), done)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('пока идёт запрос, кнопки выключены, второе нажатие ничего не шлёт', async () => {
    const { page, errors, close } = await openPage()
    try {
      const win = await openAi(page, 'dcr-1')
      await comment(win).fill('Аванс')
      await page.evaluate(() => window.__docAi.hold('POST'))
      // Два нажатия в одном кадре: React ещё не успел выключить кнопку.
      await button(win, 'Оставить заявку').evaluate((el) => { el.click(); el.click() })
      await held(page)
      assert.equal(await button(win, 'Оставить заявку').isDisabled(), true)
      assert.equal(await button(win, 'Сохранить').isDisabled(), true)
      await release(page)
      await button(win, 'Отозвать заявку').waitFor()
      assert.equal((await calls(page, 'POST')).length, 1)
      assert.equal((await calls(page, 'PUT')).length, 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('поздний ответ не заменяет более новое состояние — ни той же заявки, ни другой', async () => {
    const { page, errors, close } = await openPage('&docCheckAi=1', { clock: true })
    try {
      const win = await openAi(page, 'dcr-1')
      await win.getByText('Анализа пока нет').waitFor()
      // Чтение состояния ушло до действия, а ответ пришёл после него: действие новее.
      await button(win, 'Закрыть').first().click()
      await page.evaluate(() => window.__docAi.hold('GET'))
      await openButton(page).click()
      await held(page)
      await button(dialog(page), 'Оставить заявку').click()
      await dialog(page).getByText(/Заявка на анализ в очереди/).waitFor()
      await release(page)
      await settle(page)
      assert.equal(await dialog(page).getByText(/Заявка на анализ в очереди/).count(), 1)
      assert.equal(await dialog(page).getByText('Анализа пока нет').count(), 0)

      // Два чтения: ответ на первое пришёл после ответа на второе.
      await button(dialog(page), 'Закрыть').first().click()
      await page.evaluate(() => window.__docAi.hold('GET'))
      await openButton(page).click()
      await held(page)
      await page.evaluate(() => window.__docAi.hold(null))
      await set(page, 'dcr-1', { job: null, result: { verdict: 'Свежий вердикт', at: '2026-12-28T13:00:00.000Z', files: [] } })
      await button(dialog(page), 'Закрыть').first().click()
      await openButton(page).click()
      await dialog(page).getByText('Свежий вердикт').waitFor()
      await release(page)
      await settle(page)
      assert.equal(await dialog(page).getByText('Свежий вердикт').count(), 1)
      assert.equal(await dialog(page).getByText(/в очереди/).count(), 0)

      // Ответ прежней карточки приходит, когда открыта уже другая.
      await button(dialog(page), 'Закрыть').first().click()
      await page.locator('.dc-detail-modal .modal-close').click()
      await page.evaluate(() => window.__docAi.hold('GET'))
      await openCard(page, 'dcr-6')
      await held(page)
      await page.locator('.dc-detail-modal .modal-close').click()
      await page.evaluate(() => { window.__docAi.hold(null) })
      await openCard(page, 'dcr-3')
      await openButton(page).waitFor()
      await release(page)
      await settle(page)
      assert.match(await openButton(page).textContent(), /устарел/)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('набранный комментарий опрос не трогает; чужую правку сохранение не затирает', async () => {
    const { page, errors, close } = await openPage('&docCheckAi=1', { clock: true })
    try {
      const win = await openAi(page, 'dcr-4')
      assert.equal(await comment(win).inputValue(), 'Обратите внимание на порядок сдачи работ.')
      const theirs = (text, version) => ({ comment: { text, by: 'Коллегин К. К.', at: '2026-12-28T12:50:00.000Z' }, commentVersion: version })

      // Ничего не набирали — поле меняется вместе с сервером.
      await set(page, 'dcr-4', theirs('Правка коллеги', 2))
      await page.clock.runFor(21000)
      await page.waitForFunction(() => document.querySelector('#dc-ai-comment').value === 'Правка коллеги')

      await comment(win).fill('Мой текст')
      await set(page, 'dcr-4', theirs('Вторая правка коллеги', 3))
      const polls = await gets(page)
      await page.clock.runFor(21000)
      assert.ok(await gets(page) > polls)
      await win.locator('.dc-box-aside', { hasText: 'Коллегин' }).waitFor()
      assert.equal(await comment(win).inputValue(), 'Мой текст')

      await button(win, 'Сохранить').click()
      const notice = win.getByRole('alert').filter({ hasText: 'Комментарий изменён: Коллегин К. К., 28.12.2026' })
      await notice.waitFor()
      assert.match(await notice.textContent(), /Вторая правка коллеги/)
      assert.equal(await comment(win).inputValue(), 'Мой текст')
      assert.deepEqual(JSON.parse((await calls(page, 'PUT'))[0].body), { text: 'Мой текст', version: 2 })

      // Повторное сохранение — от новой версии.
      await button(win, 'Сохранить').click()
      await notice.waitFor({ state: 'detached' })
      assert.deepEqual(JSON.parse((await calls(page, 'PUT'))[1].body), { text: 'Мой текст', version: 3 })
      assert.equal(await comment(win).inputValue(), 'Мой текст')
      assert.equal(await button(win, 'Сохранить').isDisabled(), true)

      // Пустой текст удаляет комментарий.
      await comment(win).fill('')
      await button(win, 'Сохранить').click()
      await win.locator('.dc-box-aside', { hasText: 'Стендов' }).waitFor({ state: 'detached' })
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Оставить заявку» с несохранённым комментарием: чужая правка — 409, задание не создаётся', async () => {
    const { page, errors, close } = await openPage()
    try {
      const win = await openAi(page, 'dcr-1')
      await comment(win).fill('Мой текст')
      await set(page, 'dcr-1', { comment: { text: 'Правка коллеги', by: 'Коллегин К. К.', at: '2026-12-28T12:50:00.000Z' }, commentVersion: 1 })
      await button(win, 'Оставить заявку').click()
      const notice = win.getByRole('alert').filter({ hasText: 'Комментарий изменён' })
      await notice.waitFor()
      assert.match(await notice.textContent(), /Правка коллеги/)
      assert.equal(await win.getByText(/в очереди/).count(), 0)
      assert.equal(await comment(win).inputValue(), 'Мой текст')
      assert.equal(await page.evaluate(() => window.__docAi.states.get('dcr-1').job), null)
      await button(win, 'Оставить заявку').click()
      await win.getByText(/Заявка на анализ в очереди/).waitFor()
      assert.deepEqual(JSON.parse((await calls(page, 'POST'))[1].body), { comment: 'Мой текст', commentVersion: 1 })
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('несохранённый комментарий: закрытие спрашивает; Escape и «Закрыть» возвращают фокус на кнопку карточки', async () => {
    const { page, errors, dialogs, answers, close } = await openPage()
    try {
      const win = await openAi(page, 'dcr-1')
      await page.keyboard.press('Escape')
      await win.waitFor({ state: 'detached' })
      assert.equal(await page.locator('.dc-detail-modal').count(), 1, 'карточка осталась')
      await focused(page, '.dc-ai-open')
      assert.deepEqual(dialogs, [])

      await openButton(page).click()
      await comment(win).fill('Черновик')
      answers.accept = false
      await page.keyboard.press('Escape')
      await button(win, 'Закрыть').first().click()
      assert.deepEqual(dialogs, ['Комментарий не сохранён. Закрыть окно?', 'Комментарий не сохранён. Закрыть окно?'])
      assert.equal(await comment(win).inputValue(), 'Черновик')
      answers.accept = true
      await button(win, 'Закрыть').last().click()
      await win.waitFor({ state: 'detached' })
      await focused(page, '.dc-ai-open')
      await openButton(page).click()
      assert.equal(await comment(win).inputValue(), '', 'брошенный черновик не возвращается')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('удалённая заявка (readOnly) — без кнопок действий, комментарий только читается', async () => {
    const { page, errors, close } = await openPage()
    try {
      // Удалённая на портале: карточка открыта из «Удалённых».
      await set(page, 'dcr-9', { result: { verdict: 'Вердикт удалённой', at: '2026-12-28T11:00:00.000Z', files: [] }, comment: { text: 'Было', by: 'Стендов С. С.', at: '2026-12-28T11:00:00.000Z' }, commentVersion: 1 })
      // И заявка, которую сервер считает удалённой, а страница ещё нет.
      await set(page, 'dcr-3', { readOnly: true })
      const check = async (win) => {
        await win.locator('.dc-ai-verdict').waitFor()
        assert.equal(await win.locator('.dc-ai-actions button').count(), 0)
        assert.equal(await comment(win).getAttribute('readonly'), '')
      }
      await check(await openAi(page, 'dcr-3'))
      await button(dialog(page), 'Закрыть').first().click()
      await page.locator('.dc-detail-modal .modal-close').click()
      await page.locator('.dc-mode-toggle--deleted').click()
      await page.locator('.dc-table tbody tr', { hasText: '№ 9' }).click()
      await openButton(page).click()
      await check(dialog(page))
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('скачивание: у файла анализа — новая ссылка на каждое нажатие, файл портала — по ключу', async () => {
    const { page, errors, close } = await openPage()
    try {
      const pages = page.context().pages().length
      const win = await openAi(page, 'dcr-2')
      const save = async (name) => {
        const download = page.waitForEvent('download')
        await button(win, `Скачать ${name}`).click()
        return (await download).suggestedFilename()
      }
      const links = () => calls(page, 'GET').then((all) => all.filter((c) => c.path.startsWith('files/')).map((c) => c.path))
      assert.equal(await save(REPORT), REPORT)
      assert.equal(await save(REPORT), REPORT)
      assert.deepEqual(await links(), ['files/ai-report/link?download=1', 'files/ai-report/link?download=1'])
      assert.equal(await save(CONCEPT), CONCEPT)
      assert.equal((await links()).length, 2, 'за файлом портала ссылку анализа не просят')
      assert.equal(await page.evaluate(() => window.__fakeLastPresign.s3_key), 'doc-check-requests/dcr-2/concept.pdf')
      assert.equal(page.context().pages().length, pages, 'без новых вкладок')

      // Ход долгого скачивания — поверх окна: «Отменить» нажимается.
      await page.evaluate(() => { window.__docAi.remote = true; window.__fakeFileDelay = 3000 })
      await button(win, `Скачать ${REPORT}`).click()
      const cancel = page.locator('.fdl-cancel')
      await cancel.waitFor()
      await cancel.click({ timeout: 2000 })
      await cancel.waitFor({ state: 'detached' })

      // Файла анализа уже нет (пришёл новый) — сообщение и свежее состояние.
      await page.evaluate(() => { window.__docAi.files.delete('ai-report'); window.__fakeFileDelay = 0 })
      const before = await gets(page)
      await button(win, `Скачать ${REPORT}`).click()
      await win.getByRole('alert').filter({ hasText: `Не удалось скачать «${REPORT}»: Файл не найден` }).waitFor()
      await page.waitForFunction((n) => window.__docAi.calls.filter((c) => c.method === 'GET' && c.path.startsWith('requests/')).length > n, before)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('просмотр: PDF анализа и портала, Word, Excel и .md; Escape закрывает только просмотр', async () => {
    const { page, errors, close } = await openPage()
    try {
      const extra = [
        ['ai-docx', 'Заключение.docx', DOCX_MIME, docxBytes('Текст заключения из Word')],
        ['ai-xlsx', 'Протокол.xlsx', XLSX_MIME, xlsxBytes('Ячейка протокола')],
        ['ai-md', 'Заметки.md', 'text/markdown', Buffer.from('# Заметки')],
      ].map(([id, name, mimeType, bytes]) => ({ id, name, mimeType, size: bytes.length, url: `data:${mimeType};base64,${bytes.toString('base64')}` }))
      await page.evaluate((files) => {
        const list = window.__docAi.states.get('dcr-2').result.files
        for (const { url, ...f } of files) {
          window.__docAi.files.set(f.id, { name: f.name, mimeType: f.mimeType, size: f.size, url })
          list.push({ ...f, source: null, createdAt: '2026-12-28T11:20:00.000Z', s3Key: null })
        }
      }, extra)
      const win = await openAi(page, 'dcr-2')
      const preview = page.locator('.dc-ai-preview .s3-doc-modal')
      const links = () => calls(page, 'GET').then((all) => all.filter((c) => c.path.startsWith('files/')).map((c) => c.path))
      const show = async (name) => {
        await win.getByRole('button', { name, exact: true }).click()
        await preview.waitFor()
        assert.equal(await preview.locator('.s3-doc-modal-title').textContent(), name)
      }
      const escape = async () => {
        await page.keyboard.press('Escape')
        await preview.waitFor({ state: 'detached' })
        assert.equal(await win.count(), 1, 'окно анализа осталось')
      }
      const onTop = () => page.evaluate(() => !!document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('.dc-ai-preview'))

      await show(REPORT)
      await preview.locator('iframe.s3-doc-modal-frame').waitFor()
      assert.equal(await preview.locator('iframe').getAttribute('src'), 'data:application/pdf;base64,JVBERi0xLjQKJSVFT0YK')
      assert.ok(await onTop(), 'просмотр поверх окна анализа')
      assert.deepEqual(await links(), ['files/ai-report/link'])
      await escape()

      await show(CONCEPT)
      await preview.locator('iframe').waitFor()
      assert.equal((await links()).length, 1, 'файл портала — по ключу хранилища')
      assert.equal(await page.evaluate(() => window.__fakeLastPresign.s3_key), 'doc-check-requests/dcr-2/concept.pdf')
      await escape()

      await show('Заключение.docx')
      await preview.locator('.docx-preview-body', { hasText: 'Текст заключения из Word' }).waitFor({ timeout: 30000 })
      const saved = page.waitForEvent('download')
      await preview.getByRole('button', { name: 'Скачать' }).click()
      assert.equal((await saved).suggestedFilename(), 'Заключение.docx')
      assert.equal((await links()).at(-1), 'files/ai-docx/link?download=1')
      await escape()

      await show('Протокол.xlsx')
      await preview.locator('.sheet-preview-table td', { hasText: 'Ячейка протокола' }).waitFor({ timeout: 30000 })
      await escape()

      await show('Заметки.md')
      await preview.getByText('Предпросмотр для этого типа файла не поддерживается.').waitFor()
      const md = page.waitForEvent('download')
      await preview.getByRole('button', { name: 'Скачать «Заметки.md»' }).click()
      assert.equal((await md).suggestedFilename(), 'Заметки.md')
      // Фокус внутри просмотра — Escape всё равно снимает только его.
      await preview.locator('.s3-doc-modal-close').focus()
      await escape()

      await page.keyboard.press('Escape')
      await win.waitFor({ state: 'detached' })
      assert.equal(await page.locator('.dc-detail-modal').count(), 1)
      await focused(page, '.dc-ai-open')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('прежний вердикт при сбое и повторе: сказано, что он прежний, и пометка «Документы изменились» остаётся', async () => {
    const { page, errors, close } = await openPage('&docCheckAi=1', { viewport: { width: 390, height: 844 }, touch: true })
    try {
      const failed = ['failed', { failedAt: '2026-12-28T10:02:00.000Z', failure: { code: 'timeout', text: 'истекло время ожидания ответа' } }]
      const changed = 'Документы изменились после анализа'
      const cases = [
        [failed, 'сбой', /^Анализ не выполнен .*: истекло время ожидания ответа\. Ниже прежний вердикт\.$/],
        [['waiting', {}], 'в очереди', /^Заявка на анализ в очереди: .* Ниже прежний вердикт, новый его заменит\.$/],
        [['processing', { startedAt: '2026-12-28T12:41:00.000Z' }], 'в работе', /^Анализ выполняется с .* Ниже прежний вердикт, новый его заменит\.$/],
      ]
      const notices = (win) => win.locator('.dc-box').first().getByRole('status')
      const check = async ([state, extra], badge, first, outdated) => {
        await set(page, 'dcr-3', { outdated })
        await setJob(page, 'dcr-3', state, extra)
        const win = await openAi(page, 'dcr-3')
        await win.getByText(first).waitFor()
        const texts = await notices(win).allTextContents()
        assert.match(texts[0], first, state)
        assert.deepEqual(texts.slice(1), outdated ? [changed] : [], state)
        assert.match(await openButton(page).textContent(), new RegExp(badge), `${state}: метка карточки`)
        if (outdated) {
          const [one, two] = [await notices(win).first().boundingBox(), await notices(win).last().boundingBox()]
          const verdict = await win.locator('.dc-ai-verdict').boundingBox()
          assert.ok(two.y >= one.y + one.height && verdict.y >= two.y + two.height, `${state}: пометка под состоянием, вердикт под ней`)
          assert.ok(Math.abs(two.x - one.x) <= 0.5 && Math.abs(two.width - one.width) <= 0.5, `${state}: уведомления одной ширины`)
          assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.dc-ai, .dc-ai *')]
            .filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== 'visible' && e.tagName !== 'TEXTAREA')
            .map((e) => e.className)), [], `${state}: без сдвига вбок`)
          if (SHOTS) await page.screenshot({ path: `${SHOTS}/390-outdated-${state}.png` })
        }
        await button(win, 'Закрыть').first().click()
        await page.locator('.dc-detail-modal .modal-close').click()
      }
      for (const [job, badge, first] of cases) {
        await check(job, badge, first, true)
        await check(job, badge, first, false)
      }
      // Прежнего вердикта нет — и говорить о нём нечего.
      const win = await openAi(page, 'dcr-6')
      assert.match(await notices(win).first().textContent(), /истекло время ожидания ответа$/)
      assert.equal(await notices(win).count(), 1)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  // Основной договор заявки на ДС. Договоры вымышлены.
  const K = [
    { id: 'k-50', displayId: 50, number: '14/26', date: '2026-03-02', subject: 'Устройство монолитных конструкций', files: 2 },
    { id: 'k-219', displayId: 219, number: null, date: null, subject: 'Отделка мест общего пользования, секции 1–4, включая входные группы и лифтовые холлы', files: 0 },
  ]
  const setContract = (page, id, state, extra = {}) =>
    page.evaluate(([i, s, e]) => window.__docAi.set(i, { contract: window.__docAi.contract(s, e) }), [id, state, extra])
  const contractBox = (win) => win.locator('.dc-ai-contract')
  const picker = (win) => win.getByLabel('Основной договор')

  it('основной договор: выбирать не из чего — строка и подсказка; ДП и портал без миграции — ничего', async () => {
    const { page, errors, close } = await openPage()
    try {
      const attach = 'Чтобы ИИ учёл договор, приложите его файл к заявке.'
      const cases = [
        ['auto', { selected: K[0], source: 'auto', options: [K[0]] }, ['Основной договор: ID 50 · № 14/26 от 02.03.2026 · Устройство монолитных конструкций']],
        ['registry', { selected: K[0], source: 'registry' }, ['Основной договор: ID 50 · № 14/26 от 02.03.2026 · Устройство монолитных конструкций']],
        ['auto', { selected: K[1], source: 'auto', options: [K[1]] }, [`Основной договор: ID 219 · ${K[1].subject}`, `У договора в реестре нет файлов. ${attach}`]],
        ['none', {}, ['Основной договор: в реестре нет договора с этим контрагентом на объекте', attach]],
        ['no_object', {}, ['Основной договор: в заявке не указан объект или контрагент', attach]],
      ]
      for (const [state, extra, lines] of cases) {
        await setContract(page, 'dcr-1', state, extra)
        const win = await openAi(page, 'dcr-1')
        await contractBox(win).waitFor()
        assert.deepEqual(await contractBox(win).locator('p').allTextContents(), lines, state)
        assert.equal(await picker(win).count(), 0, state)
        await button(win, 'Закрыть').first().click()
        await page.locator('.dc-detail-modal .modal-close').click()
      }
      // Заявка уходит без contractId: договор решает портал.
      let win = await openAi(page, 'dcr-1')
      await button(win, 'Оставить заявку').click()
      await win.getByText(/Заявка на анализ в очереди/).waitFor()
      assert.equal((await calls(page, 'POST'))[0].body, '{}')
      await button(win, 'Закрыть').first().click()
      await page.locator('.dc-detail-modal .modal-close').click()

      win = await openAi(page, 'dcr-6')
      await button(win, 'Запросить повторно').waitFor()
      assert.equal(await contractBox(win).count(), 0, 'contract: null')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('подходят несколько договоров: без выбора анализ не запрашивается; выбор и «Без договора» уходят на сервер', async () => {
    const { page, errors, close } = await openPage()
    try {
      await setContract(page, 'dcr-1', 'several', { options: K })
      const win = await openAi(page, 'dcr-1')
      await picker(win).waitFor()
      assert.deepEqual(await picker(win).locator('option').allTextContents(),
        ['Выберите договор', 'ID 50 · № 14/26 от 02.03.2026 · Устройство монолитных конструкций', `ID 219 · ${K[1].subject}`, 'Без договора'])
      assert.equal(await picker(win).inputValue(), '')

      await button(win, 'Оставить заявку').click()
      await win.getByRole('alert').filter({ hasText: 'Выберите основной договор или «Без договора»' }).waitFor()
      await focused(page, '#dc-ai-contract')
      assert.equal(await picker(win).getAttribute('aria-invalid'), 'true')
      assert.equal(await page.evaluate(() => document.getElementById(document.activeElement.getAttribute('aria-describedby')).textContent),
        'Выберите основной договор или «Без договора»')
      assert.equal((await calls(page, 'POST')).length, 0)

      // У договора нет файлов — сказано сразу при выборе, ошибка снята.
      await picker(win).selectOption('k-219')
      await contractBox(win).getByText('У договора в реестре нет файлов.').waitFor()
      assert.equal(await win.getByRole('alert').count(), 0)
      await picker(win).selectOption('k-50')
      assert.equal(await contractBox(win).getByText('У договора в реестре нет файлов.').count(), 0)
      await comment(win).fill('Аванс')
      await button(win, 'Оставить заявку').click()
      await win.getByText(/Заявка на анализ в очереди/).waitFor()
      assert.deepEqual(JSON.parse((await calls(page, 'POST'))[0].body), { comment: 'Аванс', commentVersion: 0, contractId: 'k-50' })
      // Пока анализ ждёт, договор — строкой: менять его поздно.
      assert.equal(await picker(win).count(), 0)
      assert.match(await contractBox(win).textContent(), /^Основной договор: ID 50 · № 14\/26/)

      await button(win, 'Отозвать заявку').click()
      await picker(win).waitFor()
      assert.equal(await picker(win).inputValue(), 'k-50', 'прежний выбор на месте')
      await picker(win).selectOption('none')
      await button(win, 'Оставить заявку').click()
      await win.getByText(/Заявка на анализ в очереди/).waitFor()
      assert.deepEqual(JSON.parse((await calls(page, 'POST'))[1].body), { contractId: null })
      assert.equal(await contractBox(win).textContent(), 'Основной договор: не выбран')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('договор найден по номеру среди нескольких: выбран сразу, без правки уходит без contractId; список изменился — выбирают заново', async () => {
    const { page, errors, close } = await openPage()
    try {
      await setContract(page, 'dcr-1', 'auto', { selected: K[0], source: 'auto', options: K })
      const win = await openAi(page, 'dcr-1')
      await picker(win).waitFor()
      assert.equal(await picker(win).inputValue(), 'k-50')
      await button(win, 'Оставить заявку').click()
      await win.getByText(/Заявка на анализ в очереди/).waitFor()
      assert.equal((await calls(page, 'POST'))[0].body, '{}')
      await button(win, 'Отозвать заявку').click()

      // Выбранный договор тем временем удалили: сервер отказал, окно перечитало список.
      await picker(win).selectOption('k-219')
      const third = { ...K[0], id: 'k-7', displayId: 7 }
      await setContract(page, 'dcr-1', 'several', { options: [third, K[0]] })
      await button(win, 'Оставить заявку').click()
      await win.getByRole('alert').filter({ hasText: 'Список договоров изменился — выберите договор ещё раз' }).waitFor()
      await page.waitForFunction(() => [...document.querySelectorAll('#dc-ai-contract option')].some((o) => o.value === 'k-7'))
      assert.equal(await picker(win).inputValue(), '')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  for (const [width, theme] of [[1366, null], [390, 'dark'], [320, null]]) {
    it(`основной договор, ${width}px${theme ? ', тёмная тема' : ''}: длинное название не раздвигает окно`, async () => {
      const phone = width < 500
      const { page, errors, close } = await openPage('&docCheckAi=1', { viewport: { width, height: 844 }, theme, touch: phone })
      try {
        await setContract(page, 'dcr-1', 'several', { options: K })
        await setContract(page, 'dcr-2', 'auto', { selected: K[1], source: 'auto', options: [K[1]] })
        for (const id of ['dcr-1', 'dcr-2']) {
          const win = await openAi(page, id)
          await contractBox(win).waitFor()
          if (id === 'dcr-1') {
            await picker(win).selectOption('k-219')
            const [box, field] = [await contractBox(win).boundingBox(), await picker(win).boundingBox()]
            assert.ok(field.x >= box.x - 0.5 && field.x + field.width <= box.x + box.width + 0.5, 'список по ширине блока')
            if (phone) assert.ok(field.height >= 40, `список под палец: ${field.height}`)
          }
          if (SHOTS) await page.screenshot({ path: `${SHOTS}/${width}-${theme || 'light'}-contract-${id}.png` })
          assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.dc-ai, .dc-ai *')]
            .filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== 'visible' && !['TEXTAREA', 'SELECT'].includes(e.tagName))
            .map((e) => e.className)), [], id)
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${id}: страница не уехала`)
          await button(win, 'Закрыть').first().click()
          await page.locator('.dc-detail-modal .modal-close').click()
        }
        assert.deepEqual(errors, [])
      } finally { await close() }
    })
  }

  const STATES = [
    ['dcr-1', null, /Анализа пока нет/, 'Оставить заявку'],
    ['dcr-2', 'готов', /Подписывать в текущей редакции не рекомендуется/, 'Запросить повторно'],
    ['dcr-3', 'устарел', /Документы изменились после анализа/, 'Запросить повторно'],
    ['dcr-4', 'в очереди', /Заявка на анализ в очереди/, 'Отозвать заявку'],
    ['dcr-5', 'в работе', /Анализ выполняется с/, null],
    ['dcr-6', 'сбой', /Анализ не выполнен .*: истекло время ожидания ответа/, 'Запросить повторно'],
  ]
  for (const [width, height, theme] of [[1687, 925, null], [1366, 768, 'dark'], [390, 844, null], [320, 640, 'dark'], [1687, 925, 'dark'], [1366, 768, null], [390, 844, 'dark'], [320, 640, null]]) {
    it(`шесть состояний, ${width}px${theme ? ', тёмная тема' : ''}: тексты и действия, без сдвига вбок, вкладки не перекрыты`, async () => {
      const phone = width < 500
      const { page, errors, close } = await openPage('&docCheckAi=1', { viewport: { width, height }, theme, touch: phone })
      try {
        for (const [id, badge, text, action] of STATES) {
          const modal = await openCard(page, id)
          await openButton(page).waitFor()
          const label = (await openButton(page).textContent()).replace('ИИ-анализ', '').trim()
          assert.equal(label, badge || '', id)
          const tab = await modal.getByRole('tab').last().boundingBox()
          const place = await openButton(page).boundingBox()
          const bar = await modal.locator('.sh-tabs').boundingBox()
          assert.ok(place.x >= tab.x + tab.width, `${id}: кнопка не перекрывает вкладки`)
          assert.ok(place.x + place.width <= bar.x + bar.width + 0.5 && place.y >= bar.y - 0.5, `${id}: кнопка в строке вкладок`)
          if (phone) assert.ok(place.height >= 40, `кнопка под палец: ${place.height}`)
          if (SHOTS && id === 'dcr-2') await page.screenshot({ path: `${SHOTS}/${width}-${theme || 'light'}-card.png` })

          await openButton(page).click()
          const win = dialog(page)
          await win.waitFor()
          await win.getByText(text).first().waitFor()
          assert.deepEqual(await win.locator('.dc-box-head').evaluateAll((els) => els.map((el) => el.firstChild.textContent)), ['ИИ-вердикт', 'Прикреплённые файлы', 'Комментарий юриста'], id)
          const actions = await win.locator('.dc-box').first().getByRole('button').allTextContents()
          assert.deepEqual(actions, action ? [action] : [], id)
          if (action) {
            const primary = ['dcr-1', 'dcr-3', 'dcr-6'].includes(id)
            assert.equal(await button(win, action).getAttribute('class'), primary ? 'btn-primary' : 'btn-secondary', id)
          }
          const wide = await page.evaluate(() => ({
            page: document.documentElement.scrollWidth <= innerWidth,
            inside: [...document.querySelectorAll('.dc-ai, .dc-ai *')]
              .filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== 'visible' && e.tagName !== 'TEXTAREA')
              .map((e) => e.className),
          }))
          assert.ok(wide.page, `${id}: страница не уехала`)
          assert.deepEqual(wide.inside, [], id)
          if (SHOTS) await page.screenshot({ path: `${SHOTS}/${width}-${theme || 'light'}-${id}.png` })
          await page.keyboard.press('Escape')
          await win.waitFor({ state: 'detached' })
          assert.equal(await modal.count(), 1, `${id}: Escape закрыл только анализ`)
          await modal.locator('.modal-close').click()
          await modal.waitFor({ state: 'detached' })
        }
        assert.deepEqual(errors, [])
      } finally { await close() }
    })
  }
})
