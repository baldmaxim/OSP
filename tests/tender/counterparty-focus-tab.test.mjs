// Вкладка «Контур.Фокус» карточки контрагента (/general/counterparties) на подменном сервере (tests/tender/ui/fake-counterparty-focus.js):
//   • до открытия вкладки запросов отчёта нет, при открытии — один; закрытие вкладки и карточки останавливает сверку;
//   • сверка по version — по штатному интервалу (page.clock), только при видимой странице; возврат из фона — сразу, без дублей;
//   • переход А → Б до ответа по А: у Б только данные Б, запрос по А отменён; смена учётки и сохранение новых ИНН/КПП сбрасывают отчёт;
//   • 403, 404, сбой и «Повторить», пауза простоя, сбой сверки при показанном отчёте;
//   • событие «импорт применён» — одна новая сверка вместо начатой;
//   • телефон 320/390 и обе темы — без переполнения; замеры запросов и байтов (план §5 п. 4) — в выводе теста;
//   • расширенные сведения (детальная выгрузка «карточка компании»): свёрнутые разделы без пустых, источник отчёта, своя дата сведений, таблицы и «Показать все»;
//   • кнопка «Обновить из файла Фокуса»: только с правом правки; чужой ИНН, не карточка компании, мусор — отказ до отправки (сети нет); свой файл — задание и обновлённая вкладка.
// Чтобы не ждать реальных 20 секунд, часы страницы — page.clock (fastForward перескакивает интервал).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { Buffer } from 'node:buffer'
import * as XLSX from 'xlsx'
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

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const CARD_INN = '123456789012' // ИНН всех карточек стенда (tests/tender/ui/seed.js)
const OTHER_INN = '210987654321'
// Дата отчёта в имени карточки компании — вчерашний московский день: не в будущем при любых часах машины.
const yesterday = () => new Date(Date.now() + 3 * 3600_000 - 86_400_000).toISOString().slice(0, 10)
const companyFileName = (date = yesterday()) => `ООО_Вымышленная_компания-1990000000012-${date}.xlsx`
// Книга карточки компании: лист «Сводка и история» (поле — значение) и листы, которые разбирает сервер (здесь они не читаются). Реквизиты вымышленные.
function workbook(sheets) {
  const wb = XLSX.utils.book_new()
  for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name)
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }))
}
const companyBook = (inn) => workbook({
  'Сводка и история': [['Наименование поля', 'Значение'], ['Полное наименование', 'Общество с ограниченной ответственностью «Вымышленная компания»'], ['ИНН', inn], ['ОГРН', '1990000000012']],
  Финансы: [['Код', 'Показатель']],
})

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
      assert.equal((await page.locator('.cpf-state').innerText()).trim(), TEXT.empty)

      await page.evaluate(() => window.__focusFake.setReport('cp-4', window.__focusFake.report('cp-4')))
      await page.clock.fastForward(POLL_MS)
      await waitState(page, 'ready')

      await page.evaluate(() => { window.__fakeDb.counterparties.find((c) => c.id === 'cp-4').inn = ''; window.__focusFake.bump('cp-4') })
      await page.clock.fastForward(POLL_MS)
      await waitState(page, 'no-inn')
      assert.equal((await page.locator('.cpf-state').innerText()).trim(), TEXT.noInn)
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

  // ── Расширенные сведения ─────────────────────────────────────────────────────────────────────────────────
  const SECTION_TITLES = [
    'Контакты и регистрация', 'Руководство и владельцы', 'Коды и виды деятельности', 'Банковские счета', 'Численность и статистика', 'Финансы по годам', 'Налоги',
    'Арбитраж — списки дел', 'Лизинг', 'Лицензии', 'СРО', 'ЭКГ-рейтинг', 'Замечания разбора файла',
  ]
  const section = (page, id) => page.locator(`.cpf-ext-section[data-section="${id}"]`)
  const sectionTitles = (page) => page.locator('.cpf-ext-section > summary .cpf-ext-title').evaluateAll((nodes) => nodes.map((n) => n.firstChild.textContent.trim()))
  const openSection = async (page, id) => { await section(page, id).locator('> summary').click(); await section(page, id).locator('.cpf-ext-body > *').first().waitFor() }

  it('расширенные сведения карточки компании: разделы свёрнуты и без пустых, таблицы строятся при раскрытии, длинный список — «Показать все»; метка источника', async () => {
    const { page, errors, close } = await openPage(q('focusCompany=cp-1'))
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      // Метка источника и вид выгрузки в реквизитах.
      assert.equal((await page.locator('.cpf-source .cpf-inline').first().innerText()).trim(), 'По карточке компании от 22.12.2026')
      assert.equal(await page.locator('.cpf-source').getAttribute('data-source-kind'), 'company')
      // Заголовок группы без даты: дата сведений совпала с датой отчёта; все разделы есть, свёрнуты, в порядке задания.
      assert.equal((await page.locator('[data-focus-details] .cpf-ext-heading').innerText()).trim(), 'Расширенные сведения')
      assert.deepEqual(await sectionTitles(page), SECTION_TITLES)
      assert.equal(await page.locator('.cpf-ext-section[open]').count(), 0, 'по умолчанию всё свёрнуто')
      assert.equal(await page.locator('.cpf-table').count(), 0, 'свёрнутые разделы таблиц не строят')
      // Счётчики записей: люди 1+2+1, арбитраж 30+1, доп. ОКВЭД 40 — в «Кодах».
      const counts = await page.locator('.cpf-ext-section').evaluateAll((nodes) => Object.fromEntries(nodes.map((n) => [n.dataset.section, n.querySelector('.cpf-ext-count')?.textContent ?? null])))
      assert.equal(counts.people, '4')
      assert.equal(counts.arbitration, '31')
      assert.equal(counts.codes, '40')
      assert.equal(counts.contacts, null)

      // Контакты: пары «подпись — значение», пустые поля не показываются.
      await openSection(page, 'contacts')
      const contacts = await section(page, 'contacts').locator('.sh-field-list__row').evaluateAll((rows) => rows.map((r) => [r.querySelector('dt').textContent, r.querySelector('dd').textContent]))
      assert.deepEqual(contacts.map(([label]) => label), ['Адрес', 'Телефоны', 'Электронная почта', 'Сайты', 'Иностранное наименование', 'Код органа регистрации', 'Код налогового органа', 'Дата постановки на налоговый учёт', 'Входит в списки'])
      assert.match(contacts[0][1], /Вымышленная, д\. 1.*\(с 10\.05\.2022\)/)
      assert.equal(contacts[7][1], '20.03.2016')

      // Руководство и владельцы: три таблицы; доля с процентом.
      await openSection(page, 'people')
      assert.deepEqual(await section(page, 'people').locator('.cpf-subheading').allInnerTexts(), ['Руководители', 'Учредители и участники', 'Конечные владельцы'])
      assert.match(await section(page, 'people').locator('.cpf-table').nth(1).innerText(), /50\s%/)

      // Финансы: таблицы форм 1 и 2, значения с разделителями разрядов, убыток — минусом.
      await openSection(page, 'finance')
      assert.deepEqual(await section(page, 'finance').locator('.cpf-subheading').allInnerTexts(), ['Форма 1 — бухгалтерский баланс, тыс. руб. (значение на конец года)', 'Форма 2 — отчёт о финансовых результатах, тыс. руб. (значение на конец года)'])
      const finance = await section(page, 'finance').locator('.cpf-table').first().innerText()
      assert.match(finance, /123\s000/)
      assert.match(finance, /\u221215\s800/)
      assert.match(await section(page, 'finance').locator('.sh-field-list').innerText(), /Доходы по данным ФНС за 2025 год, тыс\. руб\.\s+120\s500/)
      assert.equal(await section(page, 'finance').locator('td.is-neg').count() > 0, true, 'отрицательные значения выделены')

      // Арбитраж: истец 30 дел — показаны 25, «Показать все (30)» раскрывает; ответчик — одно дело.
      await openSection(page, 'arbitration')
      const plaintiff = section(page, 'arbitration').locator('.cpf-table').first().locator('tbody tr')
      assert.equal(await plaintiff.count(), 25)
      const more = section(page, 'arbitration').locator('.cpf-more')
      assert.equal((await more.innerText()).trim(), 'Показать все (30)')
      await more.click()
      assert.equal(await plaintiff.count(), 30)
      assert.equal((await more.innerText()).trim(), 'Свернуть')
      assert.equal(await section(page, 'arbitration').locator('.cpf-table').nth(1).locator('tbody tr').count(), 1)
      assert.match(await section(page, 'arbitration').locator('.cpf-table').first().locator('tbody tr').first().innerText(), /01\.03\.2026\s+А40-1000\/2026/)

      // Раздел сворачивается: тело убирается из страницы.
      await section(page, 'arbitration').locator('> summary').click()
      await page.waitForFunction(() => !document.querySelector('.cpf-ext-section[data-section="arbitration"] .cpf-table'))
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('сокращённые при загрузке списки и таблицы: подписи «Показано N из M» и «Показаны последние N из M» по ключам разбора', async () => {
    const { page, errors, close } = await openPage(q('focusCompany=cp-1'))
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      await page.evaluate(() => window.__focusFake.setReport('cp-1', window.__focusFake.companyReport('cp-1', {
        details: window.__focusFake.details({ truncated: { 'arbitration.plaintiff': 340, 'contacts.phones': 80, 'finance.years': 25, 'taxDebts.periods': 80, okvedExtra: 400, warnings: 90 } }),
      })))
      await page.evaluate(() => window.__focusFake.importApplied())
      await page.waitForFunction(() => window.__focusStats.card('cp-1').length >= 2)
      for (const id of ['contacts', 'codes', 'finance', 'taxes', 'arbitration', 'warnings']) await openSection(page, id)
      const note = (id) => section(page, id).locator('.cpf-note').allInnerTexts()
      assert.deepEqual(await note('contacts'), ['Телефоны: Показано 2 из 80 — остальное в выгрузке не сохранено.'])
      assert.deepEqual(await note('codes'), ['Показано 40 из 400 — остальное в выгрузке не сохранено.'])
      assert.deepEqual(await note('finance'), ['Показаны последние 4 из 25 лет — более ранние в выгрузке не сохранены.'])
      assert.deepEqual(await note('taxes'), ['Показаны последние 2 из 80 периодов — более ранние в выгрузке не сохранены.'])
      assert.deepEqual(await note('arbitration'), ['Показано 30 из 340 — остальное в выгрузке не сохранено.'])
      assert.deepEqual(await note('warnings'), ['Показано 1 из 90 — остальное в выгрузке не сохранено.'])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('реестровый отчёт без сведений: группы расширенных сведений нет, метка «По реестру»; только «пустые» разделы не показываются; своя дата сведений в заголовке', async () => {
    const { page, errors, close } = await openPage(q())
    try {
      await openCard(page, 'Подрядчик 02')
      await openTab(page)
      await waitState(page, 'ready')
      assert.equal(await page.locator('[data-focus-details]').count(), 0, 'details: null — группы нет')
      assert.equal((await page.locator('.cpf-source .cpf-inline').first().innerText()).trim(), 'По реестру от 18.12.2026')
      assert.equal(await page.locator('.cpf-source').getAttribute('data-source-kind'), 'registry')
      // Вид выгрузки в реквизитах (источник).
      await page.locator('.cpf-details > summary').click()
      assert.equal(await page.locator('.cpf-details dt', { hasText: /^Вид выгрузки$/ }).locator('xpath=following-sibling::dd[1]').innerText(), 'Реестр «Мои контрагенты»')

      // Приходит отчёт с одним разделом (остальное пусто) и сведениями на 22.12 при отчёте от 23.12 (реестр вышел позже карточки).
      await page.evaluate(() => window.__focusFake.setReport('cp-2', window.__focusFake.report('cp-2', {
        reportDate: '2026-12-23', details: window.__focusFake.details({ reportDate: '2026-12-22', contacts: {}, names: {}, registration: {}, lists: [], heads: [], founders: [], owners: [], okvedExtra: [], codes: {},
          bankAccounts: [], staff: [], statistics: [], fns: {}, finance: { years: [], rows: [] }, taxesPaid: {}, taxDebts: {}, taxBurden: {}, arbitration: { plaintiff: [], defendant: [] },
          leasing: [], licenses: [], sro: [], warnings: [] }),
      })))
      await page.evaluate(() => window.__focusFake.importApplied())
      await page.locator('.cpf-ext-heading', { hasText: 'Расширенные сведения на 22.12.2026' }).waitFor()
      assert.deepEqual(await sectionTitles(page), ['ЭКГ-рейтинг'], 'в сведениях остался один непустой раздел')
      assert.equal((await page.locator('.cpf-source .cpf-inline').first().innerText()).trim(), 'По реестру от 23.12.2026')
      await openSection(page, 'ekg')
      assert.match(await section(page, 'ekg').innerText(), /BB - Пример/)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  // ── Кнопка «Обновить из файла Фокуса» ────────────────────────────────────────────────────────────────────
  const updateButton = (page) => page.locator('[data-action="company-update"]')
  const importRequests = (page) => page.evaluate(() => window.__focusStats.requests.filter((r) => r.kind === 'import' || r.kind === 'job' || r.kind === 'find').length)
  const chooseCompanyFile = (page, file) => page.locator('input[data-focus-company-file]').setInputFiles(file)
  const dialog = (page) => page.locator('.sh-dialog[role="dialog"]')
  const op = (page) => page.locator('.cpfi-op').first()
  const waitOpPhase = (page, phase, timeout = 15000) => page.locator(`.cpfi-op[data-phase="${phase}"]`).first().waitFor({ timeout })

  it('кнопка «Обновить из файла Фокуса»: есть только с правом правки и только при отчёте или его отсутствии; без права, без ИНН и при сбое — нет', async () => {
    const edit = await openPage(q())
    try {
      await openCard(edit.page, 'Подрядчик 01')
      await openTab(edit.page)
      await waitState(edit.page, 'ready')
      assert.equal(await updateButton(edit.page).count(), 1)
      assert.match(await updateButton(edit.page).innerText(), /Обновить из файла Фокуса/)
      assert.equal(await edit.page.locator('input[data-focus-company-file]').getAttribute('accept'), `.xlsx,${XLSX_MIME}`)
      await closeCard(edit.page)

      // Карточка без отчёта — кнопка есть (первый отчёт можно загрузить файлом).
      await openCard(edit.page, 'Подрядчик 04')
      await openTab(edit.page)
      await waitState(edit.page, 'empty')
      assert.equal(await updateButton(edit.page).count(), 1)
      await closeCard(edit.page)

      // Без ИНН сверять файл не с чем: кнопки нет. Сбой чтения — тоже нет.
      await edit.page.evaluate(() => { window.__fakeDb.counterparties.find((c) => c.id === 'cp-5').inn = ''; window.__focusFake.bump('cp-5') })
      await openCard(edit.page, 'Подрядчик 05')
      await openTab(edit.page)
      await waitState(edit.page, 'no-inn')
      assert.equal(await updateButton(edit.page).count(), 0)
      await closeCard(edit.page)
      await edit.page.evaluate(() => window.__focusFake.fail('cp-6', { status: 500, code: 'OSP_INTERNAL' }))
      await openCard(edit.page, 'Подрядчик 06')
      await openTab(edit.page)
      await waitState(edit.page, 'error')
      assert.equal(await updateButton(edit.page).count(), 0)
      assert.deepEqual(edit.errors, [])
    } finally { await edit.close() }

    const readOnly = await openPage(q('canEdit=0'))
    try {
      await openCard(readOnly.page, 'Подрядчик 01')
      await openTab(readOnly.page)
      await waitState(readOnly.page, 'ready')
      assert.equal(await updateButton(readOnly.page).count(), 0, 'без права «Контрагенты: изменение» кнопки нет')
      assert.equal(await readOnly.page.locator('input[data-focus-company-file]').count(), 0, 'и поля выбора файла нет')
      await closeCard(readOnly.page)
      await openCard(readOnly.page, 'Подрядчик 04')
      await openTab(readOnly.page)
      await waitState(readOnly.page, 'empty')
      assert.equal(await updateButton(readOnly.page).count(), 0)
      assert.deepEqual(readOnly.errors, [])
    } finally { await readOnly.close() }
  })

  it('кнопка: файл другой компании, не карточка компании, реестр и мусор — отказ в окне до отправки, на сервер ничего не уходит', async () => {
    const { page, errors, close } = await openPage(q())
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      const cases = [
        { name: companyFileName(), buffer: companyBook(OTHER_INN), expect: new RegExp(`^Файл о другой компании: ИНН ${OTHER_INN}, а в карточке — ИНН ${CARD_INN}`) },
        { name: companyFileName(), buffer: workbook({ Лист1: [['ИНН', CARD_INN]] }), expect: /^Это не карточка компании Контур\.Фокуса: в файле нет листа «Сводка и история»/ },
        { name: 'Мои_контрагенты-2026-12-18.xlsx', buffer: workbook({ 'Список организаций': [['ИНН', CARD_INN]] }), expect: /^Это не карточка компании Контур\.Фокуса, а выгрузка «Мои контрагенты»/ },
        { name: companyFileName(), buffer: workbook({ 'Сводка и история': [['Наименование поля', 'Значение'], ['КПП', '770101001']] }), expect: /не найден ИНН компании/ },
        { name: companyFileName(), buffer: Buffer.from('это не книга xlsx, а просто текст'), expect: /не удалось прочитать как книгу XLSX/ },
      ]
      for (const [index, { name, buffer, expect }] of cases.entries()) {
        await chooseCompanyFile(page, { name, mimeType: XLSX_MIME, buffer })
        await dialog(page).waitFor()
        await waitOpPhase(page, 'invalid')
        assert.match(await op(page).locator('[role="alert"]').innerText(), expect, `случай ${index + 1}`)
        assert.equal(await op(page).locator('[data-action="send"]').count(), 0, 'отправки нет')
        assert.equal(await importRequests(page), 0, `случай ${index + 1}: к серверу импорта не обращались`)
        if (index === 0) {
          // Окно режима одной компании: заголовок, подпись файла и ИНН карточки.
          assert.equal((await dialog(page).locator('h2, .sh-dialog__title').first().innerText()).trim(), 'Обновление из файла Контур.Фокуса')
          assert.match(await dialog(page).innerText(), new RegExp(`ИНН карточки: ${CARD_INN}[\\s\\S]*Карточка компании \\(\\.xlsx\\)`))
        }
        await dialog(page).locator('[data-action="close"]').click()
        await dialog(page).waitFor({ state: 'detached' })
      }
      assert.equal(await page.locator('.cpf-ext-section').count(), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('кнопка: свой файл — дата из имени, «Отправить», задание, итог; вкладка перечитывает отчёт и показывает карточку компании со сведениями', async () => {
    const { page, errors, close } = await openPage(q(), { clock: true })
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      assert.equal((await page.locator('.cpf-source .cpf-inline').first().innerText()).trim(), 'По реестру от 18.12.2026')
      const date = yesterday()
      await page.evaluate(() => window.__focusImports.plan({ applies: ['cp-1'], steps: ['queued', 'running', 'succeeded'] }))
      await chooseCompanyFile(page, { name: companyFileName(date), mimeType: XLSX_MIME, buffer: companyBook(CARD_INN) })
      await dialog(page).waitFor()
      await waitOpPhase(page, 'ready')
      assert.equal(await importRequests(page), 0, 'до «Отправить» запросов нет')
      assert.match(await op(page).innerText(), new RegExp(`Дата отчёта взята из имени файла: ${date.slice(8, 10)}\\.${date.slice(5, 7)}\\.${date.slice(0, 4)}`))
      await op(page).locator('[data-action="send"]').click()
      await waitOpPhase(page, 'queued')
      const sent = await page.evaluate(() => window.__focusImports.jobs[window.__focusImports.lastJobId()])
      assert.equal(sent.fileName, companyFileName(date))
      assert.equal(sent.reportDate, date)
      for (const expected of ['running', 'succeeded']) {
        await page.evaluate(() => window.__focusImports.advance())
        await page.clock.fastForward(6000)
        await waitOpPhase(page, expected)
      }
      assert.match(await dialog(page).innerText(), /Обновлено карточек[\s\S]*1/)
      await dialog(page).locator('[data-action="close"]').click()
      await dialog(page).waitFor({ state: 'detached' })
      // Вкладка перечитала отчёт: источник — карточка компании, сведения появились, разделы свёрнуты.
      await page.locator('.cpf-source[data-source-kind="company"]').waitFor()
      assert.equal((await page.locator('.cpf-source .cpf-inline').first().innerText()).trim(), `По карточке компании от ${date.slice(8, 10)}.${date.slice(5, 7)}.${date.slice(0, 4)}`)
      assert.deepEqual(await sectionTitles(page), SECTION_TITLES)
      assert.equal(await page.locator('.cpf-ext-section[open]').count(), 0)
      assert.equal(await page.evaluate(() => window.__focusStats.requests.filter((r) => r.kind === 'import').length), 1, 'файл отправлен один раз')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('реестр «Мои контрагенты»: подпись файла в окне импорта — «Мои контрагенты или карточка компании (.xlsx)»', async () => {
    const { page, errors, close } = await openPage(q())
    try {
      await page.locator('.toolbar-actions .btn-import', { hasText: 'Импорт' }).click()
      await dialog(page).waitFor()
      assert.match(await page.locator('[data-choice="focus"]').innerText(), /карточка компании/)
      await page.locator('[data-choice="focus"]').click()
      await page.locator('[data-action="pick"]').waitFor()
      assert.equal((await page.locator('.cpfi-label').innerText()).trim(), 'Мои контрагенты или карточка компании (.xlsx)')
      assert.equal(await page.locator('input[data-focus-import-file]').getAttribute('aria-labelledby'), await page.locator('.cpfi-label').getAttribute('id'))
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

  for (const width of [360, 390]) {
    it(`телефон ${width}: расширенные сведения — таблицы прокручиваются внутри, страница не шире экрана; окно обновления из файла помещается; обе темы`, async () => {
      const { page, errors, close } = await openPage(q('focusCompany=cp-1'), { viewport: { width, height: 800 }, phone: true })
      try {
        const overflow = () => page.evaluate(() => {
          const modal = document.querySelector('.cp-detail-modal')
          const box = modal.getBoundingClientRect()
          // Таблицы шире экрана прокручиваются в своей обёртке: сама обёртка не выходит за карточку.
          const wide = [...document.querySelectorAll('.cp-detail-body .cpf, .cp-detail-body .cpf *')]
            .filter((el) => !el.closest('.cpf-table-wrap') || el.classList.contains('cpf-table-wrap'))
            .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > box.right + 1 || r.left < box.left - 1) })
            .map((el) => `${el.tagName.toLowerCase()}.${el.className}`.slice(0, 60))
          return { doc: document.documentElement.scrollWidth - window.innerWidth, modal: modal.scrollWidth - modal.clientWidth, wide }
        })
        const theme = (value) => page.evaluate((v) => document.documentElement.setAttribute('data-theme', v), value)
        await openCard(page, 'Подрядчик 01', true)
        await openTab(page)
        await waitState(page, 'ready')
        for (const id of ['people', 'finance', 'arbitration', 'leasing']) {
          await section(page, id).locator('> summary').tap()
          await section(page, id).locator('.cpf-ext-body > *').first().waitFor()
        }
        for (const mode of ['light', 'dark']) {
          await theme(mode)
          assert.deepEqual(await overflow(), { doc: 0, modal: 0, wide: [] }, `сведения, ${mode}`)
        }
        // Широкая таблица (финансы, арбитраж) прокручивается по горизонтали внутри обёртки и достаётся с клавиатуры.
        const scroll = await section(page, 'finance').locator('.cpf-table-wrap').first().evaluate((el) => ({ scrolls: el.scrollWidth > el.clientWidth, tab: el.tabIndex, role: el.getAttribute('role') }))
        assert.deepEqual(scroll, { scrolls: true, tab: 0, role: 'region' })
        // Кнопка и окно обновления: цель касания ≥ 44 px, окно не шире экрана.
        const box = await updateButton(page).boundingBox()
        assert.ok(box.height >= 44, `кнопка ${Math.round(box.height)} px`)
        await chooseCompanyFile(page, { name: companyFileName(), mimeType: XLSX_MIME, buffer: companyBook(OTHER_INN) })
        await dialog(page).waitFor()
        await waitOpPhase(page, 'invalid')
        for (const mode of ['light', 'dark']) {
          await theme(mode)
          const fit = await page.evaluate(() => { const r = document.querySelector('.sh-dialog').getBoundingClientRect(); return { left: r.left >= -1, right: r.right <= window.innerWidth + 1, doc: document.documentElement.scrollWidth - window.innerWidth } })
          assert.deepEqual(fit, { left: true, right: true, doc: 0 }, `окно, ${mode}`)
        }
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
