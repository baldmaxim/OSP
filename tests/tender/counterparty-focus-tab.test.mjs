// Вкладка «Контур.Фокус» карточки контрагента (/general/counterparties) на подменном сервере (tests/tender/ui/fake-counterparty-focus.js):
//   • до открытия вкладки запросов отчёта нет, при открытии — один; закрытие вкладки и карточки останавливает сверку;
//   • сверка по version — по штатному интервалу (page.clock), только при видимой странице; возврат из фона — сразу, без дублей;
//   • переход А → Б до ответа по А: у Б только данные Б, запрос по А отменён; смена учётки и сохранение новых ИНН/КПП сбрасывают отчёт;
//   • 403, 404, сбой и «Повторить», пауза простоя, сбой сверки при показанном отчёте;
//   • событие «импорт применён» — одна новая сверка вместо начатой;
//   • телефон 320/390 и обе темы — без переполнения; замеры запросов и байтов (план §5 п. 4) — в выводе теста.
// Чтобы не ждать реальных 20 секунд, часы страницы — page.clock (fastForward перескакивает интервал).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const POLL_MS = 20_000
const BASE = 'route=/general/counterparties&cpContacts=1&items=20&latency=0&cpCard=1&focusReady=cp-1,cp-2'
const q = (extra = '', cps = 6) => `${BASE}&cps=${cps}${extra ? `&${extra}` : ''}`
const TAB = 'Контур.Фокус'
const TEXT = {
  loading: 'Загружаем отчёт…',
  error: 'Не удалось прочитать отчёт Контур.Фокуса.',
  forbidden: 'Нет прав на просмотр отчёта Контур.Фокуса.',
  unavailable: 'Карточка недоступна: возможно, её уже удалили.',
  empty: 'В общем реестре пока нет отчёта Контур.Фокуса.',
  noInn: 'В карточке не указан ИНН. Он нужен для сопоставления с отчётом.',
}

// ИНН юридического лица (10 знаков) с верной контрольной цифрой — для вымышленных реквизитов теста.
const inn10 = (base9) => base9 + String(base9.split('').reduce((sum, d, i) => sum + Number(d) * [2, 4, 10, 3, 5, 9, 4, 6, 8][i], 0) % 11 % 10)
const NEW_INN = inn10('500100732')

describe('Карточка контрагента: вкладка «Контур.Фокус» (чтение отчёта с сервера)', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 900000 }, () => {
  let stand
  let browser

  before(async () => {
    stand = await startStand(REPO)
    browser = await chromium.launch({ ...launch, headless: true })
    // Прогрев: первая загрузка компилирует модули dev-сервером.
    const page = await browser.newPage()
    await page.goto(`${stand.url}?${q()}`)
    await page.locator('table.compact-table tbody tr.table-row').first().waitFor({ timeout: 120000 })
    await page.close()
  })
  after(async () => {
    await browser?.close()
    await stand?.server.close()
  })

  async function openPage(query, { viewport = { width: 1440, height: 900 }, clock = false, phone = false } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport, ...(phone ? { isMobile: true, hasTouch: true } : {}) })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', (d) => d.accept())
    if (clock) await page.clock.install()
    await page.goto(`${stand.url}?${query}${phone ? '&shell=1' : ''}`)
    await page.locator(phone ? '.cp-mrow' : 'table.compact-table tbody tr.table-row').first().waitFor({ timeout: 120000 })
    return { page, errors, close: () => context.close().catch(() => {}) }
  }

  const openCard = async (page, name, phone = false) => {
    if (phone) {
      await page.locator('.cp-mrow', { hasText: name }).locator('.cp-mrow-open').first().click()
    } else {
      const row = page.locator('table.compact-table tbody tr.table-row', { hasText: name })
      await row.waitFor({ timeout: 60000 })
      await row.locator('.company-name').click()
    }
    await page.locator('.cp-detail-modal').waitFor()
  }
  const closeCard = async (page) => {
    await page.locator('.cp-detail-modal .modal-close').click()
    await page.locator('.cp-detail-modal').waitFor({ state: 'detached' })
  }
  const openTab = (page) => page.locator('.cp-detail-tab', { hasText: TAB }).click()
  const state = (page) => page.locator('.cpf').getAttribute('data-focus-state')
  const waitState = (page, value, timeout = 15000) => page.locator(`.cpf[data-focus-state="${value}"]`).waitFor({ timeout })
  const cardRequests = (page, id) => page.evaluate((cardId) => window.__focusStats.card(cardId).map((r) => ({ ...r })), id)
  const setVisibility = (page, value) => page.evaluate((v) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => v === 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  }, value)
  const statusText = (page) => page.locator('.cpf-status').innerText()

  it('до открытия вкладки запросов отчёта нет, при открытии — один; закрытие вкладки и карточки останавливает сверку', async () => {
    const { page, errors, close } = await openPage(q(), { clock: true })
    try {
      assert.equal((await cardRequests(page)).length, 0, 'реестр не читает отчёты')
      await openCard(page, 'Подрядчик 01')
      await page.clock.fastForward(POLL_MS * 3)
      assert.equal((await cardRequests(page)).length, 0, 'открытая карточка без вкладки не читает отчёт и не сверяет')

      await openTab(page)
      await waitState(page, 'ready')
      const first = await cardRequests(page)
      assert.equal(first.length, 1, 'при открытии вкладки — один запрос')
      assert.equal(first[0].version, null, 'первое чтение — без версии')
      assert.equal(first[0].status, 200)
      assert.match(await statusText(page), /вымышленный отчёт cp-1/)

      // Ушли на другую вкладку карточки — вкладка размонтирована, сверка остановлена.
      await page.locator('.cp-detail-tab', { hasText: 'Документы' }).click()
      await page.clock.fastForward(POLL_MS * 3)
      assert.equal((await cardRequests(page)).length, 1, 'на другой вкладке сверок нет')

      // Вернулись в той же карточке: отчёт виден сразу (он в памяти открытой карточки), а запрос — сверка по version.
      await page.evaluate(() => window.__focusFake.hold('cp-1'))
      await openTab(page)
      assert.equal(await state(page), 'ready', 'отчёт показан без загрузки')
      assert.match(await statusText(page), /вымышленный отчёт cp-1/)
      await page.waitForFunction(() => window.__focusFake.held('cp-1') === 1)
      assert.equal((await cardRequests(page))[1].version, first[0].answerVersion, 'запрос несёт version из памяти карточки')
      await page.evaluate(() => window.__focusFake.release('cp-1'))
      await page.waitForFunction(() => window.__focusStats.card('cp-1')[1].status === 200)
      assert.equal((await cardRequests(page))[1].unchanged, true)
      assert.equal(await state(page), 'ready')

      // Закрыли карточку — память очищена и сверок нет; открыли снова — загрузка и запрос без версии.
      await closeCard(page)
      await page.clock.fastForward(POLL_MS * 3)
      assert.equal((await cardRequests(page)).length, 2, 'после закрытия карточки сверок нет')
      await page.evaluate(() => window.__focusFake.hold('cp-1'))
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      assert.equal(await state(page), 'loading', 'память прежней карточки очищена закрытием')
      await page.waitForFunction(() => window.__focusFake.held('cp-1') === 1)
      assert.equal((await cardRequests(page))[2].version, null)
      await page.evaluate(() => window.__focusFake.release('cp-1'))
      await waitState(page, 'ready')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('сверка по version раз в интервал: «не изменилось» — только метаданные, изменившийся отчёт приходит целиком', async () => {
    const { page, errors, close } = await openPage(q(), { clock: true })
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      const [firstRead] = await cardRequests(page, 'cp-1')
      const version = await page.evaluate(() => window.__focusStats.card('cp-1')[0].answerVersion)
      assert.ok(version, 'версия отчёта пришла с первым ответом')

      await page.clock.fastForward(POLL_MS)
      await page.waitForFunction(() => window.__focusStats.card('cp-1').length === 2)
      const second = (await cardRequests(page, 'cp-1'))[1]
      assert.equal(second.version, version, 'сверка несёт version')
      assert.equal(second.unchanged, true, 'ответ — только метаданные')
      assert.ok(second.bytes < firstRead.bytes / 4, `короткий ответ (${second.bytes} Б) много меньше полного (${firstRead.bytes} Б)`)
      assert.match(await statusText(page), /вымышленный отчёт cp-1/)

      // Отчёт изменился на сервере: следующая сверка отдаёт его целиком, экран обновляется на месте.
      await page.locator('.cpf-card .btn-secondary', { hasText: 'Ещё' }).first().click()
      await page.evaluate(() => window.__focusFake.setReport('cp-1', window.__focusFake.report('cp-1', { company: { status: 'Ликвидирована (вымышленный статус)' } })))
      await page.clock.fastForward(POLL_MS)
      await page.waitForFunction(() => window.__focusStats.card('cp-1').length === 3)
      await page.locator('.cpf-status', { hasText: 'Ликвидирована (вымышленный статус)' }).waitFor({ timeout: 10000 })
      const third = (await cardRequests(page, 'cp-1'))[2]
      assert.equal(third.unchanged, false)
      assert.equal(third.version, version)
      assert.equal(await page.locator('.cpf-checks li').count(), 4, 'раскрытие отметок сохранилось при обновлении отчёта')

      // И снова «не изменилось» — уже по новой версии.
      await page.clock.fastForward(POLL_MS)
      await page.waitForFunction(() => window.__focusStats.card('cp-1').length === 4)
      const fourth = (await cardRequests(page, 'cp-1'))[3]
      assert.notEqual(fourth.version, version)
      assert.equal(fourth.unchanged, true)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('отчёт появляется, пропадает и теряет ИНН без перезагрузки: «нет отчёта» → отчёт → «нет ИНН»', async () => {
    const { page, errors, close } = await openPage(q(), { clock: true })
    try {
      await openCard(page, 'Подрядчик 04')
      await openTab(page)
      await waitState(page, 'empty')
      assert.equal((await page.locator('.cpf').innerText()).trim(), TEXT.empty)

      await page.evaluate(() => window.__focusFake.setReport('cp-4', window.__focusFake.report('cp-4')))
      await page.clock.fastForward(POLL_MS)
      await waitState(page, 'ready')

      await page.evaluate(() => { window.__fakeDb.counterparties.find((c) => c.id === 'cp-4').inn = ''; window.__focusFake.bump('cp-4') })
      await page.clock.fastForward(POLL_MS)
      await waitState(page, 'no-inn')
      assert.equal((await page.locator('.cpf').innerText()).trim(), TEXT.noInn)
      assert.equal(await page.locator('.cpf-card').count(), 0, 'отчёта на экране нет')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('второе направление расхождения ИНН: в списке ИНН пуст, на сервере он есть — отчёт показан, вкладка не сбрасывается', async () => {
    const { page, errors, close } = await openPage(q(), { clock: true })
    try {
      // ИНН убран через форму реестра: список страницы знает карточку без ИНН.
      await page.locator('table.compact-table tr.table-row', { hasText: 'Подрядчик 05' }).locator('.btn-action-card').click()
      await page.locator('form input[placeholder="1234567890"]').waitFor()
      await page.locator('form input[placeholder="1234567890"]').fill('')
      await page.evaluate(() => document.querySelector('form button[type="submit"].btn-primary').click())
      await page.locator('form input[placeholder="1234567890"]').waitFor({ state: 'detached' })
      await page.waitForFunction(() => window.__fakeDb.counterparties.find((c) => c.id === 'cp-5').inn === '')

      await openCard(page, 'Подрядчик 05')
      assert.equal(await page.locator('.cp-detail-header .cp-detail-inn', { hasText: 'ИНН' }).count(), 0, 'в карточке страницы ИНН пуст')
      await openTab(page)
      await waitState(page, 'no-inn')

      // На сервере ИНН и отчёт появились (правка в другом окне, импорт): страница об этом не знает.
      await page.evaluate((inn) => {
        window.__fakeDb.counterparties.find((c) => c.id === 'cp-5').inn = inn
        window.__focusFake.setReport('cp-5', window.__focusFake.report('cp-5'))
      }, NEW_INN)
      await page.clock.fastForward(POLL_MS)
      await waitState(page, 'ready')
      const requests = await cardRequests(page, 'cp-5')
      assert.equal(requests.length, 2, 'одна сверка, без повторного чтения с нуля')
      assert.ok(requests[1].version, 'сверка шла по version')
      assert.equal(await page.locator('.cp-detail-header .cp-detail-inn', { hasText: 'ИНН' }).count(), 0, 'список страницы по-прежнему без ИНН')
      await page.locator('.cpf-details > summary').click()
      assert.equal(await page.locator('.cpf-details dt', { hasText: /^ИНН$/ }).locator('xpath=following-sibling::dd[1]').innerText(), NEW_INN)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('невидимая страница не сверяется; возврат из фона — сразу одна сверка, без дублей от visibilitychange и focus', async () => {
    const { page, errors, close } = await openPage(q(), { clock: true })
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      assert.equal((await cardRequests(page, 'cp-1')).length, 1)

      await setVisibility(page, 'hidden')
      await page.clock.fastForward(POLL_MS * 3)
      assert.equal((await cardRequests(page, 'cp-1')).length, 1, 'в фоне интервал молчит')

      await setVisibility(page, 'visible')
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await page.waitForFunction(() => window.__focusStats.card('cp-1').length === 2)
      await page.waitForTimeout(300)
      const requests = await cardRequests(page, 'cp-1')
      assert.equal(requests.length, 2, 'возврат из фона — одна сверка, а не две')
      assert.ok(requests[1].version, 'сверка несёт version')
      assert.equal(requests[1].unchanged, true)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('переход А → Б до ответа по А: у Б только данные Б, запрос по А отменён и позднее не показывается', async () => {
    const { page, errors, close } = await openPage(q())
    try {
      await page.evaluate(() => window.__focusFake.hold('cp-1'))
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'loading')
      await page.waitForFunction(() => window.__focusFake.held('cp-1') === 1)

      await closeCard(page)
      assert.equal(await page.evaluate(() => window.__focusFake.held('cp-1')), 0, 'запрос по А отменён на транспорте при закрытии')
      await openCard(page, 'Подрядчик 02')
      await openTab(page)
      await waitState(page, 'ready')
      assert.match(await statusText(page), /вымышленный отчёт cp-2/)

      await page.evaluate(() => window.__focusFake.release('cp-1'))
      await page.waitForTimeout(300)
      assert.match(await statusText(page), /вымышленный отчёт cp-2/, 'запоздалый ответ по А не показан')
      assert.equal(await page.locator('.cpf', { hasText: 'cp-1' }).count(), 0)
      assert.equal((await cardRequests(page, 'cp-2')).length, 1)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('переход А → Б: транспорт не заметил отмену — ответ по А всё равно приходит, но не показывается', async () => {
    const { page, errors, close } = await openPage(q())
    try {
      await page.evaluate(() => window.__focusFake.hold('cp-1', { ignoreAbort: true }))
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'loading')
      await page.waitForFunction(() => window.__focusFake.held('cp-1') === 1)

      await closeCard(page)
      assert.equal(await page.evaluate(() => window.__focusFake.held('cp-1')), 1, 'транспорт запрос не снял')
      await openCard(page, 'Подрядчик 02')
      await openTab(page)
      await waitState(page, 'ready')
      assert.match(await statusText(page), /вымышленный отчёт cp-2/)

      await page.evaluate(() => window.__focusFake.release('cp-1'))
      await page.waitForFunction(() => window.__focusStats.card('cp-1')[0].status === 200)
      await page.waitForTimeout(300)
      assert.equal((await cardRequests(page, 'cp-1'))[0].status, 200, 'ответ по А был доставлен')
      assert.match(await statusText(page), /вымышленный отчёт cp-2/, 'на экране только Б')
      assert.equal(await page.locator('.cpf', { hasText: 'cp-1' }).count(), 0)
      assert.equal(await state(page), 'ready')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('смена учётки сбрасывает отчёт: старого не видно ни кадра, читается заново без версии', async () => {
    const { page, errors, close } = await openPage(q())
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      assert.equal((await cardRequests(page, 'cp-1')).length, 1)

      // Контекст роли в стенде — один и тот же объект: «вошёл другой человек» и перерисовка страницы (порог телефона).
      await page.evaluate(() => { window.__focusFake.hold('cp-1'); window.__testRole.user = { id: 'user-2' } })
      await page.setViewportSize({ width: 600, height: 900 })
      await waitState(page, 'loading')
      assert.equal(await page.locator('.cpf-card').count(), 0, 'отчёт прежней учётки убран')
      await page.waitForFunction(() => window.__focusFake.held('cp-1') === 1)
      const requests = await cardRequests(page, 'cp-1')
      assert.equal(requests.length, 2)
      assert.equal(requests[1].version, null, 'новая учётка читает отчёт целиком, а не сверяется по чужой версии')

      await page.evaluate(() => window.__focusFake.release('cp-1'))
      await waitState(page, 'ready')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('сохранение новых ИНН и КПП при открытой вкладке сбрасывает отчёт и читает его заново', async () => {
    const { page, errors, close } = await openPage(q())
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      assert.equal((await cardRequests(page, 'cp-1')).length, 1)

      // Форму редактирования строки реестра можно открыть с клавиатуры, не закрывая карточку; сохранение обновляет список.
      await page.locator('table.compact-table tr.table-row', { hasText: 'Подрядчик 01' }).locator('.btn-action-card').focus()
      await page.keyboard.press('Enter')
      await page.locator('form input[placeholder="1234567890"]').waitFor()
      await page.locator('form input[placeholder="1234567890"]').fill(NEW_INN)
      await page.locator('form input[placeholder="123456789"]').fill('500101001')
      await page.evaluate(() => window.__focusFake.hold('cp-1'))
      await page.evaluate(() => document.querySelector('form button[type="submit"].btn-primary').click())

      await waitState(page, 'loading')
      assert.equal(await page.locator('.cpf-card').count(), 0, 'прежний отчёт убран до ответа')
      await page.waitForFunction(() => window.__focusFake.held('cp-1') === 1)
      const requests = await cardRequests(page, 'cp-1')
      assert.equal(requests.length, 2)
      assert.equal(requests[1].version, null)

      await page.evaluate(() => window.__focusFake.release('cp-1'))
      await waitState(page, 'ready')
      await page.locator('.cpf-details > summary').click()
      assert.equal(await page.locator('.cpf-details dt', { hasText: /^ИНН$/ }).locator('xpath=following-sibling::dd[1]').innerText(), NEW_INN)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('403 убирает отчёт и останавливает интервал, 404 — «карточка недоступна»', async () => {
    const { page, errors, close } = await openPage(q(), { clock: true })
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      assert.equal(await page.locator('.cpf-card').count() > 0, true)

      await page.evaluate(() => window.__focusFake.fail('cp-1', { status: 403, code: 'OSP_FORBIDDEN' }))
      await page.clock.fastForward(POLL_MS)
      await waitState(page, 'forbidden')
      assert.equal((await page.locator('.cpf').innerText()).trim(), TEXT.forbidden)
      assert.equal(await page.locator('.cpf-card').count(), 0, 'отчёт после потери права убран')
      assert.equal(await page.locator('.cpf-retry').count(), 0, 'повтор есть только у сбоя')
      const afterForbidden = (await cardRequests(page, 'cp-1')).length
      await page.clock.fastForward(POLL_MS * 3)
      assert.equal((await cardRequests(page, 'cp-1')).length, afterForbidden, 'по интервалу закрытый доступ больше не опрашивается')

      // Право вернули, пользователь вернулся из фона — отчёт снова на экране.
      await page.evaluate(() => window.__focusFake.fail('cp-1', null))
      await setVisibility(page, 'visible')
      await waitState(page, 'ready')

      await page.evaluate(() => window.__focusFake.fail('cp-1', { status: 404, code: 'OSP_NOT_FOUND' }))
      await page.clock.fastForward(POLL_MS)
      await waitState(page, 'unavailable')
      assert.equal((await page.locator('.cpf').innerText()).trim(), TEXT.unavailable)
      assert.equal(await page.locator('.cpf-card').count(), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('сбой первого чтения — «Не удалось прочитать» и «Повторить»; фокус остаётся на блоке состояния', async () => {
    const { page, errors, close } = await openPage(q())
    try {
      await page.evaluate(() => window.__focusFake.fail('cp-1', { status: 500, code: 'OSP_INTERNAL' }))
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'error')
      assert.match(await page.locator('.cpf').innerText(), new RegExp(TEXT.error.replace(/\./g, '\\.')))
      const retry = page.locator('.cpf button.cpf-retry')
      assert.equal(await retry.innerText(), 'Повторить')
      assert.equal(await page.locator('.cpf button').count(), 1, '«Повторить» — единственное действие')
      assert.equal(await page.locator('.cpf [role="status"]').count(), 1)

      // Повтор при ещё не ответившем сервере: показывается загрузка, фокус не пропадает.
      await page.evaluate(() => { window.__focusFake.fail('cp-1', null); window.__focusFake.hold('cp-1') })
      await retry.focus()
      await page.keyboard.press('Enter')
      await waitState(page, 'loading')
      assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('cpf-state')), true, 'фокус на блоке состояния')
      await page.evaluate(() => window.__focusFake.release('cp-1'))
      await waitState(page, 'ready')
      assert.equal(await page.evaluate(() => !!document.activeElement?.closest('.cpf')), true, 'после успешного повтора фокус внутри вкладки, а не в начале страницы')
      assert.equal(await page.evaluate(() => document.activeElement === document.body), false)
      assert.equal((await cardRequests(page, 'cp-1')).length, 2)

      // Сетевой сбой — тоже «error» с повтором.
      await closeCard(page)
      await page.evaluate(() => window.__focusFake.fail('cp-2', { network: true }))
      await openCard(page, 'Подрядчик 02')
      await openTab(page)
      await waitState(page, 'error')
      await page.evaluate(() => window.__focusFake.fail('cp-2', null))
      await page.locator('.cpf button.cpf-retry').click()
      await waitState(page, 'ready')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('сбой сверки и пауза простоя не стирают показанный отчёт', async () => {
    const { page, errors, close } = await openPage(q(), { clock: true })
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      let expected = 1
      for (const failure of [{ status: 500, code: 'OSP_INTERNAL' }, { network: true }, { idle: true }]) {
        await page.evaluate((f) => window.__focusFake.fail('cp-1', f), failure)
        await page.clock.fastForward(POLL_MS)
        expected += 1
        await page.waitForFunction((n) => window.__focusStats.card('cp-1').length === n, expected)
        await page.waitForTimeout(250)
        assert.equal(await state(page), 'ready', JSON.stringify(failure))
        assert.match(await statusText(page), /вымышленный отчёт cp-1/)
      }
      // Сервер ожил — следующая сверка снова идёт с прежней версией.
      await page.evaluate(() => window.__focusFake.fail('cp-1', null))
      await page.clock.fastForward(POLL_MS)
      await page.waitForFunction(() => window.__focusStats.card('cp-1').length === 5)
      const last = (await cardRequests(page, 'cp-1')).at(-1)
      assert.ok(last.version, 'версия сохранена')
      assert.equal(last.unchanged, true)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('оставленная без действий вкладка сверяется реже, действие пользователя возвращает обычный темп', async () => {
    const { page, errors, close } = await openPage(q(), { clock: true })
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      assert.equal((await cardRequests(page, 'cp-1')).length, 1)

      // Пять минут без нажатий — вкладка «оставлена» (признак опроса таблиц). Десять тактов — две сверки, а не десять.
      await page.clock.fastForward(5 * 60_000 + 2000)
      for (let i = 0; i < 9; i += 1) await page.clock.fastForward(POLL_MS)
      await page.waitForTimeout(200)
      assert.equal((await cardRequests(page, 'cp-1')).length, 3, 'на десять тактов простоя — две сверки')

      // Действие пользователя — следующий такт сверяет сразу.
      await page.evaluate(() => window.dispatchEvent(new Event('keydown')))
      await page.clock.fastForward(POLL_MS)
      await page.waitForFunction(() => window.__focusStats.card('cp-1').length === 4)
      assert.equal(await state(page), 'ready')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('сервер недоступен: в «error» сверка реже; возврат из фона и «Повторить» повторяют сразу', async () => {
    for (const failure of [{ status: 503, code: 'OSP_FOCUS_UNAVAILABLE' }, { status: 401 }]) {
      const { page, errors, close } = await openPage(q(), { clock: true })
      try {
        await page.evaluate((f) => window.__focusFake.fail('cp-1', f), failure)
        await openCard(page, 'Подрядчик 01')
        await openTab(page)
        await waitState(page, 'error')
        assert.equal((await cardRequests(page, 'cp-1')).length, 1)

        for (let i = 0; i < 4; i += 1) await page.clock.fastForward(POLL_MS)
        await page.waitForTimeout(200)
        assert.equal((await cardRequests(page, 'cp-1')).length, 1, `${failure.status}: четыре такта отступа без запросов`)
        await page.clock.fastForward(POLL_MS)
        await page.waitForFunction(() => window.__focusStats.card('cp-1').length === 2)

        // Вернулись из фона — сразу запрос, без ожидания тактов.
        await setVisibility(page, 'visible')
        await page.waitForFunction(() => window.__focusStats.card('cp-1').length === 3)

        // Сервер ожил, «Повторить» — сразу.
        await page.evaluate(() => window.__focusFake.fail('cp-1', null))
        await page.locator('.cpf-retry').click()
        await waitState(page, 'ready')
        assert.equal((await cardRequests(page, 'cp-1')).length, 4)
        assert.deepEqual(errors, [])
      } finally { await close() }
    }
  })

  it('старый портал (вход Supabase): отчёт не запрашивается, вкладка сообщает, где отчёты доступны', async () => {
    const { page, errors, close } = await openPage(q('focusOldPortal=1'), { clock: true })
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'unsupported')
      assert.equal((await page.locator('.cpf').innerText()).trim(), 'Отчёты Контур.Фокуса доступны в новом портале.')
      assert.equal(await page.locator('.cpf button').count(), 0, 'повторять нечего')
      await page.clock.fastForward(POLL_MS * 3)
      await setVisibility(page, 'visible')
      await page.waitForTimeout(300)
      assert.equal((await cardRequests(page)).length, 0, 'ни при открытии, ни по интервалу, ни при возврате из фона запросов нет')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«импорт применён»: начатая сверка отменяется, запускается одна новая', async () => {
    const { page, errors, close } = await openPage(q(), { clock: true })
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')

      // Сверка по интервалу ушла, ответа нет.
      await page.evaluate(() => window.__focusFake.hold('cp-1'))
      await page.clock.fastForward(POLL_MS)
      await page.waitForFunction(() => window.__focusFake.held('cp-1') === 1)
      assert.equal((await cardRequests(page, 'cp-1')).length, 2)

      // Диалог импорта (шаг C2) сообщит о применении событием среза; здесь его отправляет подмена сервера.
      await page.evaluate(() => window.__focusFake.setReport('cp-1', window.__focusFake.report('cp-1', { company: { status: 'Статус после импорта (вымышленный)' } })))
      await page.evaluate(() => window.__focusFake.importApplied())
      await page.waitForFunction(() => window.__focusStats.card('cp-1').length === 3)
      assert.equal(await page.evaluate(() => window.__focusFake.held('cp-1')), 1, 'прежняя сверка отменена, живёт одна')
      const requests = await cardRequests(page, 'cp-1')
      assert.ok(requests[2].version, 'новая сверка — по известной версии')

      await page.evaluate(() => window.__focusFake.release('cp-1'))
      await page.locator('.cpf-status', { hasText: 'Статус после импорта (вымышленный)' }).waitFor({ timeout: 10000 })
      await page.waitForTimeout(200)
      assert.equal((await cardRequests(page, 'cp-1')).length, 3, 'больше запросов нет')

      // После закрытия карточки событие ничего не запускает.
      await closeCard(page)
      await page.evaluate(() => window.__focusFake.importApplied())
      await page.waitForTimeout(200)
      assert.equal((await cardRequests(page, 'cp-1')).length, 3)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  for (const width of [320, 390]) {
    it(`телефон ${width}: отчёт и состояния без переполнения в обеих темах, «Повторить» достаётся пальцем`, async () => {
      const { page, errors, close } = await openPage(q(), { viewport: { width, height: 800 }, phone: true })
      try {
        const overflow = () => page.evaluate(() => {
          const modal = document.querySelector('.cp-detail-modal')
          const box = modal.getBoundingClientRect()
          const wide = [...document.querySelectorAll('.cp-detail-body .cpf, .cp-detail-body .cpf *')]
            .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > box.right + 1 || r.left < box.left - 1) })
            .map((el) => `${el.tagName.toLowerCase()}.${el.className}`.slice(0, 60))
          const body = document.querySelector('.cp-detail-body')
          return {
            doc: document.documentElement.scrollWidth - window.innerWidth,
            modal: modal.scrollWidth - modal.clientWidth,
            body: body.scrollWidth - body.clientWidth,
            wide,
          }
        })
        const theme = (value) => page.evaluate((v) => document.documentElement.setAttribute('data-theme', v), value)
        await openCard(page, 'Подрядчик 01', true)
        await openTab(page)
        await waitState(page, 'ready')
        await page.locator('.cpf-card .btn-secondary', { hasText: 'Ещё' }).first().click()
        await page.locator('.cpf-details > summary').click()
        for (const mode of ['light', 'dark']) {
          await theme(mode)
          assert.deepEqual(await overflow(), { doc: 0, modal: 0, body: 0, wide: [] }, `отчёт, ${mode}`)
        }

        // Состояния-сообщения: сбой с кнопкой, нет прав, карточка недоступна.
        const failures = { error: { status: 500, code: 'OSP_INTERNAL' }, forbidden: { status: 403, code: 'OSP_FORBIDDEN' }, unavailable: { status: 404, code: 'OSP_NOT_FOUND' } }
        for (const [name, failure] of Object.entries(failures)) {
          await closeCard(page)
          await page.evaluate((f) => window.__focusFake.fail('cp-2', f), failure)
          await openCard(page, 'Подрядчик 02', true)
          await openTab(page)
          await waitState(page, name)
          for (const mode of ['light', 'dark']) {
            await theme(mode)
            assert.deepEqual(await overflow(), { doc: 0, modal: 0, body: 0, wide: [] }, `${name}, ${mode}`)
          }
        }
        // «Повторить» на телефоне: касание ≥ 44 px, нажимается.
        await page.evaluate(() => window.__focusFake.fail('cp-2', { status: 500, code: 'OSP_INTERNAL' }))
        await closeCard(page)
        await openCard(page, 'Подрядчик 02', true)
        await openTab(page)
        await waitState(page, 'error')
        const box = await page.locator('.cpf-retry').boundingBox()
        assert.ok(box.height >= 44 && box.width >= 44, `цель касания ${Math.round(box.width)}×${Math.round(box.height)}`)
        await page.evaluate(() => window.__focusFake.fail('cp-2', null))
        await page.locator('.cpf-retry').tap()
        await waitState(page, 'ready')
        assert.deepEqual(errors, [])
      } finally { await close() }
    })
  }

  it('замеры (план §5 п. 4): число запросов отчёта, их размер и время — реестр, карточка, вкладка, сверка, изменившийся отчёт', async (t) => {
    const rows = []
    for (const cps of [6, 200]) {
      const began = Date.now()
      const { page, errors, close } = await openPage(q('', cps), { clock: true })
      const registryMs = Date.now() - began
      try {
        // Запросы данных страницы (шлюз) заканчиваются не сразу: счёт — после того, как они затихли.
        const settle = async () => {
          let last = -1
          for (let i = 0; i < 40; i += 1) {
            const now = await page.evaluate(() => `${window.__supabaseStats.requests.length}:${window.__supabaseStats.active}`)
            if (now === last && now.endsWith(':0')) return
            last = now
            await page.waitForTimeout(150)
          }
        }
        const snapshot = async () => {
          await settle()
          return {
            focus: await page.evaluate(() => window.__focusStats.requests.filter((r) => r.kind === 'card').map((r) => ({ bytes: r.bytes, unchanged: r.unchanged }))),
            data: await page.evaluate(() => window.__supabaseStats.requests.length),
          }
        }
        const delta = (before, after, ms) => ({
          focusRequests: after.focus.length - before.focus.length,
          focusBytes: after.focus.slice(before.focus.length).reduce((sum, r) => sum + r.bytes, 0),
          dataRequests: after.data - before.data,
          ms,
        })
        const registry = await snapshot()
        rows.push({ cps, step: 'переход в реестр (с нуля)', focusRequests: registry.focus.length, focusBytes: 0, dataRequests: registry.data, ms: registryMs })
        assert.equal(registry.focus.length, 0, 'реестр не читает отчёты')

        let mark = Date.now()
        await openCard(page, 'Подрядчик 01')
        const cardMs = Date.now() - mark
        const card = await snapshot()
        rows.push({ cps, step: 'открытие карточки', ...delta(registry, card, cardMs) })
        assert.equal(card.focus.length, 0, 'карточка без вкладки не читает отчёт')

        mark = Date.now()
        await openTab(page)
        await waitState(page, 'ready')
        const tabMs = Date.now() - mark
        const tab = await snapshot()
        rows.push({ cps, step: 'открытие вкладки «Контур.Фокус»', ...delta(card, tab, tabMs) })
        assert.equal(tab.focus.length, 1)
        assert.equal(delta(card, tab, 0).dataRequests, 0, 'вкладка не добавляет запросов данных страницы')

        mark = Date.now()
        await page.clock.fastForward(POLL_MS)
        await page.waitForFunction(() => window.__focusStats.card('cp-1').length === 2)
        const sameMs = Date.now() - mark
        const same = await snapshot()
        rows.push({ cps, step: 'сверка «не изменилось»', ...delta(tab, same, sameMs) })
        assert.equal(same.focus.at(-1).unchanged, true)

        await page.evaluate(() => window.__focusFake.setReport('cp-1', window.__focusFake.report('cp-1', { reportDate: '2026-12-20' })))
        mark = Date.now()
        await page.clock.fastForward(POLL_MS)
        await page.waitForFunction(() => window.__focusStats.card('cp-1').length === 3)
        await page.locator('.cpf-summary', { hasText: '20.12.2026' }).waitFor()
        const changedMs = Date.now() - mark
        const changed = await snapshot()
        rows.push({ cps, step: 'сверка: отчёт изменился', ...delta(same, changed, changedMs) })
        assert.equal(changed.focus.at(-1).unchanged, false)
        assert.deepEqual(errors, [])
      } finally { await close() }
    }
    const line = (r) => `${String(r.cps).padStart(3)} карточек | ${r.step.padEnd(31)} | запросов отчёта: ${r.focusRequests} | байт ответа: ${String(r.focusBytes).padStart(4)} | запросов данных страницы: ${String(r.dataRequests).padStart(2)} (байты не измерены) | ${String(r.ms).padStart(5)} мс`
    const table = rows.map(line).join('\n')
    t.diagnostic(`Замеры на стенде (байты — тело ответа синтетического сервера, без сжатия; байты запросов данных страницы не измерены: подмена шлюза их не считает; задержка сети 0):\n${table}`)
    console.log(`# Замеры на стенде (байты — тело ответа синтетического сервера, без сжатия; байты запросов данных страницы не измерены: подмена шлюза их не считает; задержка сети 0):\n${table.split('\n').map((l) => `# ${l}`).join('\n')}`)
    for (const cps of [6, 200]) {
      const full = rows.find((r) => r.cps === cps && r.step.startsWith('открытие вкладки'))
      const unchanged = rows.find((r) => r.cps === cps && r.step.startsWith('сверка «не'))
      assert.ok(unchanged.focusBytes < full.focusBytes / 4, `сверка «не изменилось» много короче полного отчёта (${cps})`)
    }
  })
})
