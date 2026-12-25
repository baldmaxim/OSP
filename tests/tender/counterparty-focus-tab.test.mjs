// Вкладка «Контур.Фокус» карточки контрагента (/general/counterparties) на подменном сервере (tests/tender/ui/fake-counterparty-focus.js):
//   • до открытия вкладки запросов отчёта нет, при открытии — один; закрытие вкладки и карточки останавливает сверку;
//   • сверка по version — по штатному интервалу (page.clock), только при видимой странице; возврат из фона — сразу, без дублей;
//   • переход А → Б до ответа по А: у Б только данные Б, запрос по А отменён; смена учётки и сохранение новых ИНН/КПП сбрасывают отчёт;
//   • 403, 404, сбой и «Повторить», пауза простоя, сбой сверки при показанном отчёте;
//   • событие «импорт применён» — одна новая сверка вместо начатой;
//   • телефон 320/390 и обе темы — без переполнения; замеры запросов и байтов (план §5 п. 4) — в выводе теста;
//   • разделы «Другой информации» («Раздел [число]») — свои вкладки с числом и ссылкой в Фокус; ряд вкладок: стрелки для мыши, прокрутка к выбранной;
//   • «Лизинг» и «Лицензии» таблицами: сортировка, раскрытие, «Показать все», статусы лицензий, линии столбцов, карточки телефона;
//   • подвкладки по темам: пустые не показываются, стрелки, таблицы, дела раскрываются, «Показать все», под подвкладкой — из какой выгрузки данные;
//   • тексты судов тяжёлого отчёта — один запрос при первом раскрытии дела, загрузка и сбой с «Повторить»;
//   • каждое поле отчёта, собранного настоящим focusReport из обеих выгрузок (в том числе из настоящих книг через базу), видно хотя бы в одной подвкладке;
//   • кнопка «Обновить из файла Фокуса»: только с правом правки; чужой ИНН, не карточка компании, мусор — отказ до отправки (сети нет); свой файл — задание и обновлённая вкладка.
// Чтобы не ждать реальных 20 секунд, часы страницы — page.clock (fastForward перескакивает интервал).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import path from 'node:path'
import * as XLSX from 'xlsx'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import { focusReport } from '../../server/osp-api/src/lib/counterpartiesData.js'
import { formatExactMoney, formatImportedAt, formatStaffCount } from '../../src/components/counterparty/focus/focusModel.js'
import { FOCUS_COMPANY_URL } from '../../src/components/counterparty/focus/focusSectionsModel.js'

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

// Разделы «Другой информации»: названия — как в выгрузке; второе значение — id вкладки раздела.
const SECTION_NAMES = [
  'Проверки', 'Лизингополучатель', 'Лицензии', 'Товарные знаки', 'Сертификаты и декларации', 'Сайты', 'Смена региона', 'Учрежденные юрлица', 'Залогодатель',
]
const SECTION_TABS = {
  Проверки: 'checks', Лизингополучатель: 'leasing', Лицензии: 'permits', 'Товарные знаки': 'marks', 'Сертификаты и декларации': 'certs',
  Сайты: 'sites', 'Смена региона': 'region', 'Учрежденные юрлица': 'founded', Залогодатель: 'pledges',
}
// Пять разделов только с количеством: [id вкладки, подпись, заголовок карточки, число].
const COUNT_SECTIONS = [
  ['checks', 'Проверки', 'Проверки', 3], ['marks', 'Товарные знаки', 'Товарные знаки', 1], ['certs', 'Сертификаты', 'Сертификаты и декларации', 12],
  ['region', 'Смена региона', 'Смена региона', 1], ['pledges', 'Залоги', 'Залоги', 4],
]
const COUNT_LINES = ['Проверки [3]', 'Товарные знаки [1]', 'Сертификаты и декларации [12]', 'Смена региона [1]', 'Залогодатель [4]']
const COUNT_NOTICE = 'В выгрузке реестра только количество. Записи смотрите в Фокусе.'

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
  // Подвкладки отчёта.
  const panel = (page) => page.locator('.cpf-panel[role="tabpanel"]')
  const subTab = (page, title) => page.locator('.cpf-tabs [role="tab"]', { hasText: title })
  const subTitles = (page) => page.locator('.cpf-tabs [role="tab"]').evaluateAll((nodes) => nodes.map((n) => n.firstChild.textContent.trim()))
  const selectedSub = (page) => page.locator('.cpf-tabs [role="tab"][aria-selected="true"]').evaluate((n) => n.firstChild.textContent.trim())
  const sourceLines = (page) => page.locator('.cpf-source .cpf-source-date').allInnerTexts().then((lines) => lines.map((l) => l.trim()))
  const fieldOf = (page, label) => panel(page).locator('dt', { hasText: new RegExp(`^${label}$`) }).locator('xpath=following-sibling::dd[1]')
  const MAIN_SUBTABS = ['Сводка', 'Связи', 'Финансы', 'Налоги', 'Суды', 'СРО', 'Реквизиты']
  // Отчёт по карточке компании без строк разделов: лизинг, лицензии и сайты — по спискам.
  const ALL_SUBTABS = [...MAIN_SUBTABS, 'Лизинг', 'Лицензии', 'Сайты']
  const tabCounts = (page) => page.locator('.cpf-tabs [role="tab"]').evaluateAll((nodes) => Object.fromEntries(nodes.map((n) => [n.dataset.tab, n.querySelector('.cpf-tab-count')?.textContent ?? null])))
  // Отчёт из обеих выгрузок с заданной «Другой информацией» реестра — вместо показанного.
  const pushSections = (page, otherInfo, patch = {}, id = 'cp-1') => page.evaluate((args) => {
    window.__focusFake.setReport(args.id, window.__focusFake.sectionsReport(args.id, args.otherInfo, args.patch))
    window.__focusFake.importApplied()
  }, { id, otherInfo, patch })
  const otherCard = (page) => panel(page).locator('.cpf-card', { has: page.locator('.cpf-heading', { hasText: 'Другая информация' }) })
  // Контраст текста элементов с их фоном (слои фона предков складываются на холсте: color-mix и прозрачность считает браузер).
  const contrasts = (page, selector) => page.evaluate((query) => {
    const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true })
    const paint = (colors) => {
      for (const color of ['#fff', ...colors]) { ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1) }
      return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
    }
    const light = (rgb) => rgb.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0)
    return [...document.querySelectorAll(query)].map((el) => {
      const layers = []
      for (let node = el; node; node = node.parentElement) layers.unshift(getComputedStyle(node).backgroundColor)
      const [hi, lo] = [light(paint([...layers, getComputedStyle(el).color])), light(paint(layers))].sort((a, b) => b - a)
      return { text: el.textContent.trim().slice(0, 30), ratio: Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100 }
    })
  }, selector)
  const noTransitions = (page) => page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; }' })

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
      await subTab(page, 'Реквизиты').click()
      assert.equal(await fieldOf(page, 'ИНН').innerText(), NEW_INN)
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
      await subTab(page, 'Реквизиты').click()
      assert.equal(await fieldOf(page, 'ИНН').innerText(), NEW_INN)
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

  // ── Подвкладки и сведения ────────────────────────────────────────────────────────────────────────────────
  it('подвкладки по темам без пустых, стрелками и мышью; таблицы, дела, «Показать все», ссылка ЭКГ; под подвкладкой — из какой выгрузки', async () => {
    const { page, errors, close } = await openPage(q('focusCompany=cp-1'))
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      // «Госзакупок» нет: в карточке компании их не бывает. Счётчики: связи 1+2+1, суды 30+1, СРО, лизинг, лицензии и сайты — по одной.
      assert.deepEqual(await subTitles(page), ALL_SUBTABS)
      assert.deepEqual(await page.locator('.cpf-tabs [role="tab"]').evaluateAll((nodes) => nodes.map((n) => n.querySelector('.cpf-tab-count')?.textContent ?? null)), [null, '4', null, null, '31', '1', null, '1', '1', '1'])
      assert.equal(await selectedSub(page), 'Сводка')
      assert.deepEqual(await sourceLines(page), ['Карточка компании от 22.12.2026'])
      assert.equal(await page.locator('.cpf-source').getAttribute('data-source-kind'), 'company')
      assert.match(await page.locator('.cpf-source').innerText(), /Совпадение по ИНН/)
      assert.match(await panel(page).innerText(), /Входит в списки[\s\S]*Список поставщиков \(вымышленный\)/)

      // Ряд вкладок: в порядке Tab — только выбранная; стрелки, Home и End переключают и переносят фокус; панель подписана вкладкой.
      assert.deepEqual(await page.locator('.cpf-tabs [role="tab"]').evaluateAll((nodes) => nodes.map((n) => n.tabIndex)), [0, -1, -1, -1, -1, -1, -1, -1, -1, -1])
      await subTab(page, 'Сводка').focus()
      for (const [key, title] of [['ArrowRight', 'Связи'], ['End', 'Сайты'], ['ArrowRight', 'Сводка'], ['ArrowLeft', 'Сайты'], ['Home', 'Сводка']]) {
        await page.keyboard.press(key)
        assert.equal(await selectedSub(page), title, key)
        assert.equal(await page.evaluate(() => document.activeElement?.firstChild?.textContent.trim()), title, `фокус после ${key}`)
      }
      assert.equal(await panel(page).count(), 1)
      assert.equal(await panel(page).getAttribute('aria-labelledby'), await subTab(page, 'Сводка').getAttribute('id'))
      assert.equal(await subTab(page, 'Сводка').getAttribute('aria-controls'), await panel(page).getAttribute('id'))

      // Связи: таблицы по спискам, пустые во всём списке столбцы скрыты.
      await subTab(page, 'Связи').click()
      assert.deepEqual(await panel(page).locator('.cpf-subheading').allInnerTexts(), ['Руководители', 'Учредители и участники', 'Конечные владельцы'])
      const founders = panel(page).locator('.cpf-table').nth(1)
      assert.deepEqual(await founders.locator('thead th').allTextContents(), ['Наименование / ФИО', 'ИНН', 'ОГРН', 'Доля', 'Сумма, ₽', 'С даты'])
      assert.match(await founders.innerText(), /50\s%/)

      // Финансы: формы с группами, по умолчанию — конец года; «Начало и конец» добавляет столбцы.
      await subTab(page, 'Финансы').click()
      assert.deepEqual(await panel(page).locator('.cpf-subheading').allInnerTexts(), ['Форма 1 — бухгалтерский баланс', 'Форма 2 — отчёт о финансовых результатах'])
      const form1 = panel(page).locator('.cpf-table').first()
      assert.deepEqual(await form1.locator('thead th').allTextContents(), ['Код', 'Показатель', '2022', '2023', '2024', '2025'])
      assert.deepEqual(await form1.locator('.cpf-group-row th').allTextContents(), ['Актив', 'Пассив'])
      assert.match(await form1.innerText(), /123\s000[\s\S]*\u221215\s800/)
      assert.ok(await panel(page).locator('td.is-neg').count() > 0, 'отрицательные значения выделены')
      assert.match(await panel(page).innerText(), /Доходы по данным ФНС за 2025 год, тыс\. руб\.\s+120\s500/)
      const both = panel(page).locator('button', { hasText: 'Начало и конец' })
      assert.equal(await both.getAttribute('aria-pressed'), 'false')
      await both.click()
      assert.equal(await both.getAttribute('aria-pressed'), 'true')
      assert.deepEqual((await form1.locator('thead th').allTextContents()).slice(2, 4), ['2022, начало', '2022, конец'])
      assert.match(await form1.innerText(), /113\s000/)

      // Налоги: таблицы и сноска.
      await subTab(page, 'Налоги').click()
      assert.match(await panel(page).innerText(), /Вымышленная сноска: задолженность на 01\.11\.2026\./)
      assert.ok((await panel(page).locator('.cpf-table thead th').allTextContents()).includes('11.2026'))

      // Суды: истец 30 дел — показаны 25; дело раскрывается кнопкой, переносы строк аннотации сохранены; дело без сторон и текстов — не кнопка.
      await subTab(page, 'Суды').click()
      const plaintiff = panel(page).locator('.cpf-cases[data-role="plaintiff"] > li')
      assert.equal(await plaintiff.count(), 25)
      const more = panel(page).locator('.cpf-more')
      assert.equal((await more.innerText()).trim(), 'Показать все (30)')
      await more.click()
      assert.equal(await plaintiff.count(), 30)
      assert.equal((await more.innerText()).trim(), 'Свернуть')
      assert.equal(await panel(page).locator('.cpf-cases[data-role="defendant"] > li').count(), 1)
      assert.equal(await panel(page).locator('.cpf-cases[data-role="defendant"] button').count(), 0, 'раскрывать нечего')
      const head = plaintiff.first().locator('button.cpf-case-head')
      assert.match(await head.innerText(), /01\.03\.2026[\s\S]*А40-1000\/2026[\s\S]*Взыскание задолженности[\s\S]*Рассмотрено/)
      assert.equal(await head.getAttribute('aria-expanded'), 'false')
      assert.equal(await panel(page).locator('.cpf-case-body').count(), 0)
      await head.focus()
      await page.keyboard.press('Enter')
      assert.equal(await head.getAttribute('aria-expanded'), 'true')
      const body = plaintiff.first().locator('.cpf-case-body')
      assert.equal(await body.getAttribute('id'), await head.getAttribute('aria-controls'))
      const bodyText = await body.innerText()
      assert.match(bodyText, /Истцы\s+ООО «Вымышленный истец» · ИНН 5001007321 · ОГРН 1027739000001\s+Ответчики\s+ООО «Вымышленный ответчик»/)
      assert.match(bodyText, /Аннотация\s+Вымышленная аннотация дела\.\nВторая строка аннотации\./)
      assert.match(bodyText, /Инстанции\s+Первая инстанция: вымышленный суд\.\nАпелляция/)
      assert.match(bodyText, /Примечание\s+Сумма: 100 000 долл\./, 'нераспознанные дата и сумма дела видны')
      await head.click()
      assert.equal(await panel(page).locator('.cpf-case-body').count(), 0)

      // СРО и ЭКГ (лицензий здесь нет — у них своя вкладка): ссылка на первоисточник — обычная внешняя.
      await subTab(page, 'СРО').click()
      assert.deepEqual(await panel(page).locator('.cpf-heading').allInnerTexts(), ['СРО', 'ЭКГ-рейтинг'])
      assert.equal(await fieldOf(page, 'Право в отношении объектов капитального строительства').innerText(), 'Да')
      const link = panel(page).locator('a', { hasText: 'Ссылка на первоисточник' })
      assert.deepEqual(await link.evaluate((a) => [a.getAttribute('href'), a.target, a.rel]), ['https://ekg.example.invalid/company', '_blank', 'noopener noreferrer'])

      // Реквизиты: адрес с датами, вид выгрузки, «Показать все» у дополнительных ОКВЭД, замечания разбора.
      await subTab(page, 'Реквизиты').click()
      assert.match(await fieldOf(page, 'Адрес').innerText(), /Вымышленная, д\. 1.*\(с 10\.05\.2022, первая запись 14\.03\.2016\)/)
      assert.equal(await fieldOf(page, 'Дата постановки на налоговый учёт').innerText(), '20.03.2016')
      assert.equal(await fieldOf(page, 'Вид выгрузки').innerText(), 'Карточка компании')
      assert.match(await panel(page).locator('.cpf-more').innerText(), /Показать все \(40\)/)
      assert.match(await panel(page).innerText(), /Замечания разбора файла\s+Неизвестное поле «Прочее» пропущено/)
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
        details: window.__focusFake.details({ truncated: { 'arbitration.plaintiff': 340, 'contacts.phones': 80, 'finance.years': 25, 'taxDebts.periods': 80, okvedExtra: 400, warnings: 90, caseTexts: 3, strings: 2 } }),
      })))
      await page.evaluate(() => window.__focusFake.importApplied())
      await page.waitForFunction(() => window.__focusStats.card('cp-1').length >= 2)
      const notes = async (title) => { await subTab(page, title).click(); return panel(page).locator('.cpf-note').allInnerTexts() }
      const requisites = await notes('Реквизиты')
      for (const expected of [
        'Показано 40 из 400 — остальное в выгрузке не сохранено.', 'Показано 1 из 90 — остальное в выгрузке не сохранено.',
      ]) assert.ok(requisites.includes(expected), `${expected}: ${requisites.join(' | ')}`)
      assert.ok(!requisites.join(' ').includes('из 80'), `телефоны ушли на «Сайты»: ${requisites.join(' | ')}`)
      assert.match(await panel(page).innerText(), /Длинные значения сокращены при загрузке: 2\./)
      assert.deepEqual(await notes('Сайты'), ['Телефоны: показано 2 из 80 — остальное в выгрузке не сохранено.'])
      assert.ok((await notes('Финансы')).includes('Показаны последние 4 из 25 лет — более ранние в выгрузке не сохранены.'))
      assert.ok((await notes('Налоги')).includes('Показаны последние 2 из 80 периодов — более ранние в выгрузке не сохранены.'))
      const courts = await notes('Суды')
      assert.ok(courts.includes('Показано 30 из 340 — остальное в выгрузке не сохранено.'), courts.join(' | '))
      assert.ok(courts.includes('Тексты инстанций и аннотаций самых старых дел не сохранены (дел: 3).'), courts.join(' | '))
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('отчёт без сведений — только «Сводка» и «Реквизиты»; из двух выгрузок — две даты под подвкладкой; пропавшая подвкладка уступает «Сводке»', async () => {
    const { page, errors, close } = await openPage(q())
    try {
      await openCard(page, 'Подрядчик 02')
      await openTab(page)
      await waitState(page, 'ready')
      assert.deepEqual(await subTitles(page), ['Сводка', 'Реквизиты'], 'details: null')
      assert.deepEqual(await sourceLines(page), ['Реестр от 18.12.2026'])
      assert.equal(await page.locator('.cpf-source').getAttribute('data-source-kind'), 'registry')
      await subTab(page, 'Реквизиты').click()
      assert.equal(await fieldOf(page, 'Вид выгрузки').innerText(), 'Реестр «Мои контрагенты»')

      // Обе выгрузки: отчёт по карточке компании от 22.12, реестр — от 23.12; руководители из реестра, финансы из карточки.
      const push = (patch) => page.evaluate((p) => {
        window.__focusFake.setReport('cp-2', window.__focusFake.companyReport('cp-2', { details: window.__focusFake.details(p) }))
        window.__focusFake.importApplied()
      }, patch)
      await push({
        registryDate: '2026-12-23', notes: 'Вымышленная заметка', procurement: { supplierContracts: { amountRub: 1500000, count: 2 }, supplierPurchases: {}, customerContracts: {}, customerPurchases: {} },
        sources: { heads: 'registry', 'procurement.supplierContracts': 'registry', notes: 'registry', finance: 'company' },
      })
      await subTab(page, 'Госзакупки').waitFor()
      assert.equal(await selectedSub(page), 'Реквизиты', 'выбранная подвкладка при обновлении отчёта остаётся')
      await subTab(page, 'Сводка').click()
      assert.deepEqual(await sourceLines(page), ['Карточка компании от 22.12.2026', 'Реестр от 23.12.2026'])
      assert.match(await panel(page).innerText(), /Госзакупки за 12 месяцев\s+Участник госконтрактов\s+1\s500\s000\s₽ · 2 шт\./)
      assert.match(await panel(page).innerText(), /Заметки\s+Вымышленная заметка/)
      await subTab(page, 'Связи').click()
      assert.deepEqual(await sourceLines(page), ['Реестр от 23.12.2026'])
      await subTab(page, 'Финансы').click()
      assert.deepEqual(await sourceLines(page), ['Карточка компании от 22.12.2026'])
      await subTab(page, 'Госзакупки').click()
      assert.deepEqual(await sourceLines(page), ['Реестр от 23.12.2026'])
      assert.deepEqual(await panel(page).locator('tbody td').allInnerTexts(), ['Участник госконтрактов', '1\u00a0500\u00a0000', '2'])

      // Отчёт лишился выбранной подвкладки — показана «Сводка».
      await push({ reportDate: '2026-12-22' })
      await subTab(page, 'Госзакупки').waitFor({ state: 'detached' })
      assert.equal(await selectedSub(page), 'Сводка')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  // ── Разделы «Другой информации» на своих вкладках ─────────────────────────────────────────────────────────
  it('пять разделов «Другой информации» — свои вкладки с числом и датой реестра, ссылка в Фокус; в «Сводке» остаются только прочие строки', async () => {
    const { page, errors, close } = await openPage(q('focusCompany=cp-1'))
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      await pushSections(page, ['Член ТПП РФ', 'Неизвестный раздел [2]', 'Лизингополучатель [2]', ...COUNT_LINES].join('\n'))
      await subTab(page, 'Залоги').waitFor()
      const [checks, ...others] = COUNT_SECTIONS.map(([, title]) => title)
      const [marks, certs, region, pledges] = others
      assert.deepEqual(await subTitles(page), [...MAIN_SUBTABS, checks, 'Лизинг', 'Лицензии', marks, certs, 'Сайты', region, pledges])
      const counts = await tabCounts(page)
      for (const [id, , , count] of COUNT_SECTIONS) assert.equal(counts[id], String(count), id)

      // Незнакомый раздел остаётся строкой «Сводки»; под ней по-прежнему обе даты.
      assert.equal(await otherCard(page).locator('.cpf-prewrap').innerText(), 'Член ТПП РФ\nНеизвестный раздел [2]')
      assert.deepEqual(await sourceLines(page), ['Карточка компании от 22.12.2026', 'Реестр от 23.12.2026'])

      for (const [id, title, heading, count] of COUNT_SECTIONS) {
        await subTab(page, title).click()
        assert.equal(await panel(page).getAttribute('data-tab'), id)
        assert.equal((await panel(page).locator('.cpf-heading').innerText()).trim(), heading)
        assert.equal(await panel(page).locator('.cpf-big').innerText(), String(count))
        assert.equal((await panel(page).locator('.sh-notice').innerText()).trim(), COUNT_NOTICE)
        const link = panel(page).locator('a', { hasText: 'Открыть в Фокусе' })
        assert.deepEqual(await link.evaluate((a) => [a.getAttribute('href'), a.target, a.rel]), [`${FOCUS_COMPANY_URL}${CARD_INN}`, '_blank', 'noopener noreferrer'])
        assert.deepEqual(await sourceLines(page), ['Реестр от 23.12.2026'])
        assert.equal(await page.locator('.cpf-source').getAttribute('data-source-kind'), 'registry')
      }

      // Лизинг: карточка компании (22.12) старше реестра — на вкладке число реестра, расхождение подписано, под вкладкой обе даты.
      assert.equal((await tabCounts(page)).leasing, '2')
      await subTab(page, 'Лизинг').click()
      assert.equal(await panel(page).locator('tbody tr').count(), 1)
      assert.ok((await panel(page).locator('.cpf-note').allInnerTexts()).includes('По реестру от 23.12.2026 — 2, в списке — 1.'))
      assert.deepEqual(await sourceLines(page), ['Карточка компании от 22.12.2026', 'Реестр от 23.12.2026'])
      await subTab(page, 'Залоги').click()

      // Отчёт обновился, выбранный раздел пропал — открывается «Сводка»; без прочих строк карточки «Другая информация» нет, а даты реестра
      // под «Сводкой» не называется.
      await pushSections(page, COUNT_LINES.slice(0, -1).join('\n'))
      await subTab(page, 'Залоги').waitFor({ state: 'detached' })
      assert.equal(await selectedSub(page), 'Сводка')
      assert.equal(await otherCard(page).count(), 0)
      assert.deepEqual(await sourceLines(page), ['Карточка компании от 22.12.2026'])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('разделы без сведений (только реестр) и без права правки: вкладки с числами и датой отчёта; ссылка — по ИНН из 10 или 12 цифр', async () => {
    const { page, errors, close } = await openPage(q('canEdit=0'), { clock: true })
    try {
      await openCard(page, 'Подрядчик 02')
      await openTab(page)
      await waitState(page, 'ready')
      await page.evaluate((otherInfo) => {
        window.__focusFake.setReport('cp-2', window.__focusFake.report('cp-2', { company: { otherInfo } }))
        window.__focusFake.importApplied()
      }, COUNT_LINES.join('\n'))
      await subTab(page, 'Залоги').waitFor()
      assert.deepEqual(await subTitles(page), ['Сводка', 'Реквизиты', ...COUNT_SECTIONS.map(([, title]) => title)])
      assert.equal(await page.locator('[data-action="company-update"]').count(), 0)
      assert.equal(await otherCard(page).count(), 0)
      await subTab(page, 'Проверки').click()
      assert.deepEqual(await sourceLines(page), ['Реестр от 18.12.2026'])
      const link = panel(page).locator('a', { hasText: 'Открыть в Фокусе' })
      assert.equal(await link.getAttribute('href'), `${FOCUS_COMPANY_URL}${CARD_INN}`)

      // ИНН на сервере сменился: 10 цифр — ссылка по нему; другое число знаков — ссылки нет, число и пояснение остаются.
      for (const [inn, expected] of [[NEW_INN, `${FOCUS_COMPANY_URL}${NEW_INN}`], ['12345', null]]) {
        await page.evaluate((value) => { window.__fakeDb.counterparties.find((c) => c.id === 'cp-2').inn = value; window.__focusFake.bump('cp-2') }, inn)
        await page.clock.fastForward(POLL_MS)
        if (expected) await panel(page).locator(`a[href="${expected}"]`).waitFor()
        else await link.waitFor({ state: 'detached' })
        assert.equal(await panel(page).locator('.cpf-big').innerText(), '3')
      }
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('ряд вкладок шире окна: стрелки для мыши, выбранная вкладка на виду; прокручивается только ряд, при «меньше движения» — без анимации', async () => {
    const { page, errors, close } = await openPage(q('focusCompany=cp-1'), { viewport: { width: 900, height: 700 } })
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      await pushSections(page, COUNT_LINES.join('\n'))
      await subTab(page, 'Залоги').waitFor()
      const row = page.locator('.cpf-tabs')
      const left = page.locator('.cpf-tabs-move.is-left')
      const right = page.locator('.cpf-tabs-move.is-right')
      const scrollLeft = () => row.evaluate((el) => el.scrollLeft)
      assert.equal(await row.evaluate((el) => el.scrollWidth > el.clientWidth), true, 'ряд шире окна')
      await right.waitFor()
      assert.equal(await left.count(), 0, 'в начале ряда левой стрелки нет')
      assert.deepEqual(await right.evaluate((b) => [b.getAttribute('aria-hidden'), b.tabIndex]), ['true', -1], 'клавиатуре и диктору стрелка не нужна')

      // Клавиатура: End — последняя вкладка целиком на виду и не под стрелкой; страница и карточка не сдвинулись.
      const shifts = () => page.evaluate(() => [window.scrollX, window.scrollY, document.querySelector('.cp-detail-body').scrollLeft])
      const before = await shifts()
      await subTab(page, 'Сводка').focus()
      await page.keyboard.press('End')
      assert.equal(await selectedSub(page), 'Залоги')
      const visible = () => page.evaluate(() => {
        const box = document.querySelector('.cpf-tabs').getBoundingClientRect()
        const tab = document.querySelector('.cpf-tabs [aria-selected="true"]').getBoundingClientRect()
        const arrows = [...document.querySelectorAll('.cpf-tabs-move')].map((b) => b.getBoundingClientRect())
        return tab.left >= box.left - 1 && tab.right <= box.right + 1 && arrows.every((a) => a.right <= tab.left + 1 || a.left >= tab.right - 1)
      })
      await left.waitFor()
      await right.waitFor({ state: 'detached' })
      await page.waitForFunction(() => { const el = document.querySelector('.cpf-tabs'); return el.scrollLeft + el.clientWidth >= el.scrollWidth - 1 })
      assert.equal(await visible(), true)
      assert.deepEqual(await shifts(), before)

      // Выбранная вкладка посередине ряда — целиком между стрелками.
      for (let i = 0; i < 6; i += 1) {
        await page.keyboard.press('ArrowLeft')
        await page.waitForTimeout(400)
        assert.equal(await visible(), true, await selectedSub(page))
      }
      await page.keyboard.press('Home')
      await left.waitFor({ state: 'detached' })

      // Мышь: стрелка прокручивает ряд, фокус и выбор остаются на вкладке.
      await right.click()
      await page.waitForFunction(() => document.querySelector('.cpf-tabs').scrollLeft > 100)
      assert.equal(await selectedSub(page), 'Сводка')
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('role')), 'tab', 'фокус не ушёл на стрелку')
      await left.click()
      await page.waitForFunction(() => document.querySelector('.cpf-tabs').scrollLeft === 0)

      // «Меньше движения»: прокрутка мгновенная — сдвиг виден сразу после нажатия.
      await page.emulateMedia({ reducedMotion: 'reduce' })
      const moved = await right.evaluate((button) => { button.click(); return document.querySelector('.cpf-tabs').scrollLeft })
      assert.ok(moved > 100, `сдвиг сразу: ${moved}`)
      assert.equal(await scrollLeft(), moved)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  for (const width of [1440, 390]) {
    it(`ширина ${width}: отчёт добавил вкладки перед выбранной — она остаётся на виду; отчёт с тем же набором вкладок ряд не двигает`, async () => {
      const phone = width < 640
      const { page, errors, close } = await openPage(q('focusCompany=cp-1'), { viewport: { width, height: 900 }, phone })
      try {
        await openCard(page, 'Подрядчик 01', phone)
        await openTab(page)
        await waitState(page, 'ready')
        await noTransitions(page)
        const visible = () => {
          const box = document.querySelector('.cpf-tabs').getBoundingClientRect()
          const tab = document.querySelector('.cpf-tabs [aria-selected="true"]').getBoundingClientRect()
          return tab.left >= box.left - 1 && tab.right <= box.right + 1
        }
        await pushSections(page, 'Залогодатель [4]')
        await subTab(page, 'Залоги').click()
        await page.waitForFunction(visible)

        await pushSections(page, COUNT_LINES.join('\n'))
        await subTab(page, 'Смена региона').waitFor()
        assert.equal(await selectedSub(page), 'Залоги')
        await page.waitForFunction(visible, null, { timeout: 10000 })

        // Ряд прокручен рукой: плановая сверка («не изменилось») и новый отчёт с теми же вкладками его не двигают.
        const row = page.locator('.cpf-tabs')
        await row.evaluate((el) => el.scrollTo({ left: 0, behavior: 'instant' }))
        const requests = await page.evaluate(() => window.__focusStats.card('cp-1').length)
        await page.evaluate(() => window.__focusFake.importApplied())
        await page.waitForFunction((n) => window.__focusStats.card('cp-1').length > n, requests)
        await page.waitForTimeout(500)
        assert.equal(await row.evaluate((el) => el.scrollLeft), 0, 'сверка без изменений')

        await pushSections(page, COUNT_LINES.join('\n'), { registryDate: '2026-12-24' })
        await page.locator('.cpf-source-date', { hasText: '24.12.2026' }).waitFor()
        await page.waitForTimeout(500)
        assert.equal(await row.evaluate((el) => el.scrollLeft), 0, 'те же вкладки')
        assert.deepEqual(errors, [])
      } finally { await close() }
    })
  }

  for (const width of [320, 360, 390]) {
    it(`телефон ${width}: вкладки разделов — страница не шире экрана, цели касания от 44 px; контраст в обеих темах`, async () => {
      const { page, errors, close } = await openPage(q('focusCompany=cp-1'), { viewport: { width, height: 800 }, phone: true })
      try {
        await openCard(page, 'Подрядчик 01', true)
        await openTab(page)
        await waitState(page, 'ready')
        await noTransitions(page)
        await pushSections(page, COUNT_LINES.join('\n'))
        await subTab(page, 'Залоги').waitFor()
        const overflow = () => page.evaluate(() => {
          const modal = document.querySelector('.cp-detail-modal')
          const box = modal.getBoundingClientRect()
          const wide = [...document.querySelectorAll('.cp-detail-body .cpf, .cp-detail-body .cpf *')]
            .filter((el) => !el.closest('.cpf-tabs') || el.classList.contains('cpf-tabs'))
            .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > box.right + 1 || r.left < box.left - 1) })
            .map((el) => `${el.tagName.toLowerCase()}.${el.className}`.slice(0, 60))
          return { doc: document.documentElement.scrollWidth - window.innerWidth, modal: modal.scrollWidth - modal.clientWidth, wide }
        })
        // Края ряда пальцу не мешают: касание достаётся вкладке под ними.
        assert.equal(await page.locator('.cpf-tabs-move.is-right').evaluate((el) => getComputedStyle(el).pointerEvents), 'none')
        for (const [, title] of COUNT_SECTIONS) {
          await subTab(page, title).tap()
          assert.ok((await subTab(page, title).boundingBox()).height >= 44, `вкладка «${title}»`)
          const link = await panel(page).locator('a.cpf-focus-link').boundingBox()
          assert.ok(link.height >= 44, `ссылка ${Math.round(link.height)} px`)
          for (const mode of ['light', 'dark']) {
            await page.evaluate((v) => document.documentElement.setAttribute('data-theme', v), mode)
            assert.deepEqual(await overflow(), { doc: 0, modal: 0, wide: [] }, `«${title}», ${mode}`)
            const measured = await contrasts(page, '.cpf-only-count .cpf-big, .cpf-only-count .sh-notice__text, .cpf-only-count .cpf-focus-link, .cpf-tab[aria-selected="true"], .cpf-tab[aria-selected="true"] .cpf-tab-count')
            assert.equal(measured.length, 5)
            assert.deepEqual(measured.filter((m) => m.ratio < 4.5), [], `контраст «${title}», ${mode}`)
          }
        }
        assert.deepEqual(errors, [])
      } finally { await close() }
    })
  }

  // ── «Лизинг» и «Лицензии» таблицами ──────────────────────────────────────────────────────────────────────
  const lease = (patch) => ({
    number: null, lessor: null, lessee: null, sublease: null, startDate: null, plannedEndDate: null, subject: null, status: null, endDate: null,
    endReason: null, note: null, ...patch,
  })
  const LEASES = [
    lease({ number: 'Л-2', subject: 'Кран', lessor: 'Бета-лизинг', startDate: '2023-05-01', plannedEndDate: '2027-05-01', status: 'Действует' }),
    lease({ number: 'Л-10', subject: 'Бульдозер', lessor: 'Альфа-лизинг', startDate: '2022-01-01', plannedEndDate: '2024-01-01', status: 'Завершён', endDate: '2023-12-01', endReason: 'Выкуп', lessee: 'Вымышленный получатель', sublease: 'Нет' }),
    lease({ number: 'Л-1' }),
  ]
  const license = (patch) => ({
    source: null, number: null, registeredAt: null, startDate: null, endDate: null, status: null, authority: null, activity: null, territory: null,
    addresses: null, other: null, note: null, ...patch,
  })
  const PERMITS = [
    license({ activity: 'Монтаж', authority: 'Орган Б', endDate: '2027-02-01', status: 'Действует', number: 'ЛО-1' }),
    license({ activity: 'Охрана', authority: 'Орган А', endDate: '2030-01-01' }),
    license({ activity: 'Перевозки', note: 'Дата окончания действия: Бессрочно' }),
    license({ activity: 'Разборка', endDate: '2026-01-01', status: 'Действует' }),
    license({ activity: 'Связь', status: 'Приостановлена' }),
    license({ activity: 'Торговля' }),
  ]
  const pushDetails = async (page, patch) => {
    await page.evaluate((details) => {
      window.__focusFake.setReport('cp-1', window.__focusFake.companyReport('cp-1', { details: window.__focusFake.details(details) }))
      window.__focusFake.importApplied()
    }, patch)
  }
  // Строки записей (без раскрытых) и значения их ячеек по подписи столбца.
  const records = (page) => panel(page).locator('.cpf-grid > tbody > tr:not(.cpf-detail-row)')
  const column = (page, label) => records(page).locator(`td[data-label="${label}"]`).allInnerTexts().then((list) => list.map((text) => text.trim()))
  const heads = (page) => panel(page).locator('.cpf-grid thead th').allTextContents().then((list) => list.map((text) => text.replace(/\s*[↑↓]$/, '').trim()))
  const sortBy = (page, label) => panel(page).locator('.cpf-grid thead button', { hasText: label }).click()
  const sortedAs = (page) => panel(page).locator('.cpf-grid thead th[aria-sort]').evaluateAll((nodes) => nodes.map((n) => [n.textContent.replace(/\s*[↑↓]$/, ''), n.getAttribute('aria-sort')]))
  // Каждый столбец — в обе стороны; пустые значения в конце при любом направлении.
  const checkSorting = async (page, keyColumn, cases) => {
    for (const [label, first, second] of cases) {
      await sortBy(page, label)
      assert.deepEqual(await column(page, keyColumn), first, `${label}: первое нажатие`)
      await sortBy(page, label)
      assert.deepEqual(await column(page, keyColumn), second, `${label}: второе нажатие`)
    }
  }

  it('«Лизинг»: шесть столбцов, сортировка каждого в обе стороны, раскрытие остальных полей кнопкой и нажатием на строку', async () => {
    const { page, errors, close } = await openPage(q('focusCompany=cp-1'))
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      await pushDetails(page, { leasing: LEASES })
      await subTab(page, 'Лизинг').click()
      await records(page).nth(2).waitFor()
      assert.equal((await panel(page).locator('.cpf-heading').innerText()).trim(), 'Лизинг')
      assert.equal(await panel(page).locator('table').getAttribute('aria-label'), 'Договоры лизинга')
      assert.deepEqual(await heads(page), ['Номер', 'Предмет', 'Лизингодатель', 'Начало', 'Окончание', 'Статус'])
      // По умолчанию — по окончанию, новые сверху.
      assert.deepEqual(await sortedAs(page), [['Окончание', 'descending']])
      assert.deepEqual(await column(page, 'Номер'), ['Л-2', 'Л-10', 'Л-1'])
      assert.deepEqual(await column(page, 'Начало'), ['01.05.2023', '01.01.2022', '—'])
      await checkSorting(page, 'Номер', [
        ['Номер', ['Л-1', 'Л-2', 'Л-10'], ['Л-10', 'Л-2', 'Л-1']],
        ['Предмет', ['Л-10', 'Л-2', 'Л-1'], ['Л-2', 'Л-10', 'Л-1']],
        ['Лизингодатель', ['Л-10', 'Л-2', 'Л-1'], ['Л-2', 'Л-10', 'Л-1']],
        ['Начало', ['Л-2', 'Л-10', 'Л-1'], ['Л-10', 'Л-2', 'Л-1']],
        ['Окончание', ['Л-2', 'Л-10', 'Л-1'], ['Л-10', 'Л-2', 'Л-1']],
        ['Статус', ['Л-2', 'Л-10', 'Л-1'], ['Л-10', 'Л-2', 'Л-1']],
      ])

      // Раскрывать нечего (все прочие поля пусты) — кнопки нет, нажатие на строку ничего не делает.
      const row = (number) => records(page).filter({ has: page.locator(`td[data-label="Номер"]`, { hasText: new RegExp(`^${number}$`) }) })
      assert.equal(await row('Л-2').locator('button').count(), 0)
      await row('Л-2').click()
      assert.equal(await panel(page).locator('.cpf-detail-row').count(), 0)
      // Кнопкой с клавиатуры.
      const toggle = row('Л-10').locator('button[aria-expanded]')
      assert.equal(await toggle.getAttribute('aria-label'), 'Подробности договора лизинга Л-10')
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
      await toggle.focus()
      await page.keyboard.press('Enter')
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
      const controls = await toggle.getAttribute('aria-controls')
      assert.doesNotMatch(controls, /\s/)
      const detail = panel(page).locator(`[id="${controls}"]`)
      assert.equal(await detail.evaluate((el) => el.classList.contains('cpf-detail-row')), true, 'aria-controls находит раскрытую строку')
      assert.match(await detail.innerText(), /Лизингополучатель\s+Вымышленный получатель\s+Сублизинг\s+Нет\s+Дата завершения\s+01\.12\.2023\s+Причина завершения\s+Выкуп/)
      assert.doesNotMatch(await detail.innerText(), /Примечание/, 'пустого поля нет')
      await page.keyboard.press('Space')
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
      // Нажатием на строку и обратно.
      await row('Л-10').locator('td[data-label="Предмет"]').click()
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
      await row('Л-10').locator('td[data-label="Предмет"]').click()
      assert.equal(await panel(page).locator('.cpf-detail-row').count(), 0)

      // Обновление отчёта с новой строкой в начале: раскрытой остаётся та же запись.
      await toggle.click()
      await pushDetails(page, { leasing: [lease({ number: 'Л-0', plannedEndDate: '2030-01-01', note: 'Новый договор' }), ...LEASES] })
      await records(page).nth(3).waitFor()
      assert.equal(await row('Л-10').locator('button').getAttribute('aria-expanded'), 'true')
      assert.equal(await row('Л-0').locator('button').getAttribute('aria-expanded'), 'false')
      assert.equal(await panel(page).locator('.cpf-detail-row').count(), 1)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Лизинг»: переносы строк предмета — как в файле, и в карточке на 320; выделение текста мышью строку не раскрывает', async () => {
    const { page, errors, close } = await openPage(q('focusCompany=cp-1'))
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      const subject = 'Кран башенный\nКомплект секций'
      await pushDetails(page, { leasing: [lease({ number: 'Л-1', subject, lessee: 'Вымышленный получатель' })] })
      await subTab(page, 'Лизинг').click()
      const value = records(page).locator('td[data-label="Предмет"] .cpf-lines')
      await value.waitFor()
      assert.equal(await value.innerText(), subject)

      const toggle = records(page).locator('button[aria-expanded]')
      const box = await value.boundingBox()
      await page.mouse.move(box.x + 1, box.y + box.height / 4)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width - 1, box.y + (box.height * 3) / 4, { steps: 8 })
      await page.mouse.up()
      assert.notEqual(await page.evaluate(() => window.getSelection().toString()), '', 'текст выделен')
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
      // Обычное нажатие по строке (выделение снято) раскрывает её.
      await records(page).locator('td[data-label="Номер"]').click()
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true')

      await page.setViewportSize({ width: 320, height: 800 })
      await page.locator('.cpf .cpf-sortbar').waitFor()
      assert.equal(await value.innerText(), subject)
      const fit = await value.evaluate((el) => {
        const cell = el.closest('td').getBoundingClientRect()
        const own = el.getBoundingClientRect()
        return { inside: own.left >= cell.left && own.right <= cell.right + 0.5, page: document.documentElement.scrollWidth - window.innerWidth }
      })
      assert.deepEqual(fit, { inside: true, page: 0 })
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('таблица раздела: одинаковые записи раскрываются по отдельности; 25 строк и «Показать все»; пустой столбец скрыт, без столбца сортировки — порядок файла', async () => {
    const { page, errors, close } = await openPage(q('focusCompany=cp-1'))
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      const twin = lease({ number: 'Л-7', note: 'Одинаковая запись' })
      await pushDetails(page, { leasing: [twin, twin] })
      await subTab(page, 'Лизинг').click()
      await records(page).nth(1).waitFor()
      const toggles = records(page).locator('button[aria-expanded]')
      await toggles.first().click()
      assert.deepEqual(await toggles.evaluateAll((nodes) => nodes.map((n) => n.getAttribute('aria-expanded'))), ['true', 'false'])
      await toggles.nth(1).click()
      const ids = await toggles.evaluateAll((nodes) => nodes.map((n) => n.getAttribute('aria-controls')))
      assert.equal(new Set(ids).size, 2)
      assert.equal(await panel(page).locator('.cpf-detail-row').count(), 2)
      for (const id of ids) assert.equal(await panel(page).locator(`[id="${id}"]`).count(), 1)
      await toggles.first().click()
      assert.deepEqual(await toggles.evaluateAll((nodes) => nodes.map((n) => n.getAttribute('aria-expanded'))), ['false', 'true'])

      // Только номер и предмет: прочие столбцы скрыты, порядок — как в файле.
      const many = Array.from({ length: 30 }, (_, i) => lease({ number: `Л-${30 - i}`, subject: `Предмет ${i + 1}` }))
      await pushDetails(page, { leasing: many, truncated: { leasing: 40 } })
      await records(page).nth(24).waitFor()
      assert.deepEqual(await heads(page), ['Номер', 'Предмет'])
      assert.deepEqual(await sortedAs(page), [])
      assert.equal(await records(page).count(), 25)
      assert.deepEqual((await column(page, 'Номер')).slice(0, 3), ['Л-30', 'Л-29', 'Л-28'])
      assert.equal((await tabCounts(page)).leasing, '40', 'на вкладке — длина списка до сокращения')
      const more = panel(page).locator('.cpf-more')
      assert.equal((await more.innerText()).trim(), 'Показать все (30)')
      assert.ok((await panel(page).locator('.cpf-note').allInnerTexts()).includes('Показано 30 из 40 — остальное в выгрузке не сохранено.'))
      await more.click()
      assert.equal(await records(page).count(), 30)
      assert.equal((await more.innerText()).trim(), 'Свернуть')
      assert.equal(await panel(page).locator('.cpf-grid button[aria-expanded]').count(), 0, 'раскрывать нечего ни у одной строки')
      await sortBy(page, 'Номер')
      assert.deepEqual((await column(page, 'Номер')).slice(0, 3), ['Л-1', 'Л-2', 'Л-3'])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Лицензии»: статус по слову из файла и дате, «Бессрочно» только со слов файла, сортировка столбцов, все поля — в раскрытии', async () => {
    const { page, errors, close } = await openPage(q('focusCompany=cp-1'))
    try {
      await page.clock.setFixedTime(new Date('2026-12-25T12:00:00+03:00'))
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      await pushDetails(page, { licenses: PERMITS })
      await subTab(page, 'Лицензии').click()
      await records(page).nth(5).waitFor()
      assert.deepEqual(await heads(page), ['Вид деятельности', 'Орган', 'Окончание', 'Статус'])
      assert.deepEqual(await sortedAs(page), [['Окончание', 'descending']])
      assert.deepEqual(await column(page, 'Вид деятельности'), ['Перевозки', 'Охрана', 'Монтаж', 'Разборка', 'Связь', 'Торговля'])
      assert.deepEqual(await column(page, 'Окончание'), ['Бессрочно', '01.01.2030', '01.02.2027', '01.01.2026', '—', '—'])
      assert.deepEqual(await column(page, 'Статус'), ['Действует', 'Действует', 'Истекает', 'Срок истёк', 'Приостановлена', '—'])
      await checkSorting(page, 'Вид деятельности', [
        ['Вид деятельности', ['Монтаж', 'Охрана', 'Перевозки', 'Разборка', 'Связь', 'Торговля'], ['Торговля', 'Связь', 'Разборка', 'Перевозки', 'Охрана', 'Монтаж']],
        ['Орган', ['Охрана', 'Монтаж', 'Перевозки', 'Разборка', 'Связь', 'Торговля'], ['Монтаж', 'Охрана', 'Перевозки', 'Разборка', 'Связь', 'Торговля']],
        ['Окончание', ['Перевозки', 'Охрана', 'Монтаж', 'Разборка', 'Связь', 'Торговля'], ['Разборка', 'Монтаж', 'Охрана', 'Перевозки', 'Связь', 'Торговля']],
        ['Статус', ['Монтаж', 'Охрана', 'Перевозки', 'Связь', 'Разборка', 'Торговля'], ['Разборка', 'Связь', 'Охрана', 'Перевозки', 'Монтаж', 'Торговля']],
      ])
      const mount = records(page).filter({ hasText: 'Монтаж' })
      await mount.locator('button[aria-expanded]').click()
      assert.match(await panel(page).locator('.cpf-detail-row').innerText(), /Номер\s+ЛО-1\s+Статус в выгрузке\s+Действует/)
      assert.equal(await records(page).filter({ hasText: 'Торговля' }).locator('button').count(), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('перенос: в «Финансах» и «СРО» лизинга и лицензий нет; только лизинг и лицензии — ни пустых «Финансов», ни «СРО»', async () => {
    const { page, errors, close } = await openPage(q('focusCompany=cp-1'))
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      await subTab(page, 'Финансы').click()
      assert.doesNotMatch(await panel(page).innerText(), /лизинг/i)
      await subTab(page, 'СРО').click()
      assert.doesNotMatch(await panel(page).innerText(), /Лицензи/)
      await pushDetails(page, {
        fns: { year: null, incomeThousandRub: null, expensesThousandRub: null }, finance: { years: [], rows: [], notes: [] }, sro: [], ekg: {},
        leasing: LEASES, licenses: PERMITS,
      })
      await subTab(page, 'СРО').waitFor({ state: 'detached' })
      assert.deepEqual(await subTitles(page), ['Сводка', 'Связи', 'Налоги', 'Суды', 'Реквизиты', 'Лизинг', 'Лицензии', 'Сайты'])
      const counts = await tabCounts(page)
      assert.deepEqual([counts.leasing, counts.permits], ['3', '6'])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  // Левая черта ячеек строки: [ширина, цвет].
  const lines = (row) => row.locator(':scope > :is(th, td)').evaluateAll((cells) => cells.map((cell) => [getComputedStyle(cell).borderLeftWidth, getComputedStyle(cell).borderLeftColor]))
  const tokenColor = (page, token) => page.evaluate((name) => {
    const probe = document.body.appendChild(Object.assign(document.createElement('i'), { style: `color: var(${name})` }))
    const color = getComputedStyle(probe).color
    probe.remove()
    return color
  }, token)

  it('таблицы разделов на компьютере: линии между столбцами цветом --table-divider в обеих темах, плашки читаются (контраст от 4,5:1)', async () => {
    const { page, errors, close } = await openPage(q('focusCompany=cp-1'))
    try {
      await page.clock.setFixedTime(new Date('2026-12-25T12:00:00+03:00'))
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      await noTransitions(page)
      await pushDetails(page, { licenses: PERMITS })
      await subTab(page, 'Лицензии').click()
      await records(page).nth(5).waitFor()
      await records(page).filter({ hasText: 'Монтаж' }).locator('button[aria-expanded]').click()
      for (const mode of ['light', 'dark']) {
        await page.evaluate((v) => document.documentElement.setAttribute('data-theme', v), mode)
        const divider = await tokenColor(page, '--table-divider')
        for (const row of [panel(page).locator('.cpf-grid thead tr'), records(page).first()]) {
          const [first, ...rest] = await lines(row)
          assert.equal(first[0], '0px', `${mode}: внешней черты нет`)
          assert.deepEqual(rest, rest.map(() => ['1px', divider]), mode)
          assert.equal(rest.length, 3)
        }
        assert.deepEqual((await lines(panel(page).locator('.cpf-detail-row'))).map(([width]) => width), ['0px'], `${mode}: раскрытая строка`)
        const pills = await contrasts(page, '.cpf-pill')
        assert.equal(pills.length, 5)
        assert.deepEqual(pills.filter((m) => m.ratio < 4.5), [], `контраст плашек, ${mode}`)
        const texts = await contrasts(page, '.cpf-grid th, .cpf-grid td[data-label="Окончание"], .cpf-detail-row dt, .cpf-detail-row dd')
        assert.deepEqual(texts.filter((m) => m.ratio < 4.5), [], `контраст текста, ${mode}`)
      }
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  for (const width of [320, 390]) {
    it(`телефон ${width}: таблицы разделов — карточки с выбором сортировки, цели касания от 44 px, без линий и переполнения; обе темы`, async () => {
      const { page, errors, close } = await openPage(q('focusCompany=cp-1'), { viewport: { width, height: 800 }, phone: true })
      try {
        await page.clock.setFixedTime(new Date('2026-12-25T12:00:00+03:00'))
        await openCard(page, 'Подрядчик 01', true)
        await openTab(page)
        await waitState(page, 'ready')
        await noTransitions(page)
        await pushDetails(page, { licenses: PERMITS, leasing: LEASES })
        const overflow = () => page.evaluate(() => {
          const modal = document.querySelector('.cp-detail-modal')
          const box = modal.getBoundingClientRect()
          const wide = [...document.querySelectorAll('.cp-detail-body .cpf, .cp-detail-body .cpf *')]
            .filter((el) => !el.closest('.cpf-tabs') || el.classList.contains('cpf-tabs'))
            .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > box.right + 1 || r.left < box.left - 1) })
            .map((el) => `${el.tagName.toLowerCase()}.${el.className}`.slice(0, 60))
          return { doc: document.documentElement.scrollWidth - window.innerWidth, modal: modal.scrollWidth - modal.clientWidth, wide }
        })
        const select = panel(page).locator('.cpf-sortbar select')
        const direction = panel(page).locator('.cpf-sortbar button')
        for (const [title, key] of [['Лицензии', 'Вид деятельности'], ['Лизинг', 'Номер']]) {
          await subTab(page, title).tap()
          await records(page).nth(2).waitFor()
          assert.equal(await panel(page).locator('.cpf-grid thead').isVisible(), false, 'шапки у карточек нет')
          for (const target of [select, direction, records(page).locator('button[aria-expanded]').first()]) {
            const box = await target.boundingBox()
            assert.ok(box.height >= 44 && box.width >= 44, `${title}: цель ${Math.round(box.width)}×${Math.round(box.height)}`)
          }
          assert.deepEqual([...new Set((await lines(records(page).first())).map(([w]) => w))], ['0px'], 'на телефоне линий между полями нет')
          await records(page).locator('button[aria-expanded]').first().tap()
          await panel(page).locator('.cpf-detail-row').waitFor()
          for (const mode of ['light', 'dark']) {
            await page.evaluate((v) => document.documentElement.setAttribute('data-theme', v), mode)
            assert.deepEqual(await overflow(), { doc: 0, modal: 0, wide: [] }, `«${title}», ${mode}`)
            assert.deepEqual((await contrasts(page, '.cpf-pill, .cpf-sortbar label, .cpf-sortbar select')).filter((m) => m.ratio < 4.5), [], `контраст «${title}», ${mode}`)
          }
          // Выбор сортировки и направление вместо нажатий по шапке.
          await select.selectOption({ label: key })
          const asc = await column(page, key)
          await direction.tap()
          assert.equal(await direction.getAttribute('aria-label'), 'По убыванию')
          const desc = await column(page, key)
          assert.deepEqual(desc.filter((v) => v !== '—'), asc.filter((v) => v !== '—').reverse(), title)
        }
        // Столбец сортировки по умолчанию скрыт — «Как в выгрузке».
        await pushDetails(page, { leasing: [lease({ number: 'Л-9', subject: 'Кран' }), lease({ number: 'Л-3', subject: 'Пресс' })] })
        await subTab(page, 'Лизинг').tap()
        await records(page).nth(1).waitFor()
        await page.waitForFunction(() => document.querySelectorAll('.cpf-grid > tbody > tr').length === 2)
        await select.selectOption({ label: 'Как в выгрузке' })
        assert.deepEqual(await column(page, 'Номер'), ['Л-9', 'Л-3'])
        assert.equal(await direction.isDisabled(), true)
        assert.deepEqual(errors, [])
      } finally { await close() }
    })
  }

  // ── «Сайты» и «Юрлица» ──────────────────────────────────────────────────────────────────────────────────
  const CONTACTS = {
    address: '123456, г. Тестоград, ул. Вымышленная, д. 1', addressSince: null, addressFirstRecordAt: null,
    sites: ['example.invalid', 'http://two.invalid/about', 'javascript:alert(1)', 'сайта нет'],
    emails: ['info@example.invalid', 'не почта'], phones: ['+7 (000) 000-00-01', 'доб. 5'],
  }
  const CONTACTS_PATCH = {
    contacts: CONTACTS, registryDates: { 'contacts.phones': '2026-11-03' }, truncated: { 'registry.phones': 80 },
    sources: { 'contacts.address': 'company', 'contacts.sites': 'company', 'contacts.emails': 'company', 'contacts.phones': 'registry' },
  }
  const links = (page) => panel(page).locator('.cpf-grid a').evaluateAll((nodes) => nodes.map((a) => [a.getAttribute('href'), a.textContent, a.target, a.rel]))

  it('«Сайты»: сайты, почта и телефоны одной таблицей со ссылками; свои даты и сокращения; в «Реквизитах» их больше нет; без сайтов не переезжают', async () => {
    const { page, errors, close } = await openPage(q('focusCompany=cp-1'))
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      await pushSections(page, 'Сайты [3]', CONTACTS_PATCH)
      await subTab(page, 'Сайты').click()
      await records(page).nth(7).waitFor()
      // Реестр (23.12) новее карточки компании (22.12): на вкладке число реестра, оно сверяется с одними сайтами.
      assert.equal((await tabCounts(page)).sites, '3')
      assert.equal((await panel(page).locator('.cpf-heading').innerText()).trim(), 'Сайты и контакты')
      assert.equal(await panel(page).locator('table').getAttribute('aria-label'), 'Сайты и контакты')
      assert.deepEqual(await heads(page), ['Контакт', 'Вид'])
      assert.deepEqual(await sortedAs(page), [['Вид', 'ascending']])
      const values = [...CONTACTS.sites, ...CONTACTS.emails, ...CONTACTS.phones]
      assert.deepEqual(await column(page, 'Контакт'), values)
      assert.deepEqual(await column(page, 'Вид'), ['Сайт', 'Сайт', 'Сайт', 'Сайт', 'Почта', 'Почта', 'Телефон', 'Телефон'])
      const external = ['_blank', 'noopener noreferrer']
      assert.deepEqual(await links(page), [
        ['https://example.invalid/', 'example.invalid', ...external], ['http://two.invalid/about', 'http://two.invalid/about', ...external],
        ['mailto:info@example.invalid', 'info@example.invalid', '', ''], ['tel:+70000000001', '+7 (000) 000-00-01', '', ''],
      ])
      assert.deepEqual(await panel(page).locator('.cpf-note').allInnerTexts(), [
        'Реестр от 03.11.2026: телефоны. Телефоны: показано 2 из 80 — остальное в выгрузке не сохранено. По реестру от 23.12.2026 — 3, в списке — 4.',
      ])
      assert.deepEqual(await sourceLines(page), ['Карточка компании от 22.12.2026', 'Реестр от 03.11.2026', 'Реестр от 23.12.2026'])
      await sortBy(page, 'Вид')
      assert.deepEqual(await column(page, 'Вид'), ['Телефон', 'Телефон', 'Почта', 'Почта', 'Сайт', 'Сайт', 'Сайт', 'Сайт'])

      // «Реквизиты»: переехавшего нет — ни полей, ни дат, ни подписей о сокращении; адрес на месте со своим источником.
      await subTab(page, 'Реквизиты').click()
      for (const label of ['Телефоны', 'Электронная почта', 'Сайты']) assert.equal(await fieldOf(page, label).count(), 0, label)
      assert.match(await fieldOf(page, 'Адрес').innerText(), /Вымышленная, д\. 1/)
      assert.doesNotMatch(await panel(page).innerText(), /example\.invalid|000-00-01|из 80|телефоны/)
      assert.deepEqual(await sourceLines(page), ['Карточка компании от 22.12.2026'])

      // Только число: сайтов нет — контакты остаются в «Реквизитах», на вкладке число и ссылка.
      await pushSections(page, 'Сайты [3]', { ...CONTACTS_PATCH, contacts: { ...CONTACTS, sites: [] } })
      await subTab(page, 'Сайты').click()
      await panel(page).locator('.cpf-big').waitFor()
      assert.equal((await panel(page).locator('.cpf-heading').innerText()).trim(), 'Сайты')
      assert.equal(await panel(page).locator('.cpf-big').innerText(), '3')
      assert.equal(await panel(page).locator('table').count(), 0)
      assert.equal(await panel(page).locator('a', { hasText: 'Открыть в Фокусе' }).count(), 1)
      assert.deepEqual(await sourceLines(page), ['Реестр от 23.12.2026'])
      await subTab(page, 'Реквизиты').click()
      assert.equal(await fieldOf(page, 'Телефоны').innerText(), CONTACTS.phones.join('\n'))
      assert.equal(await fieldOf(page, 'Электронная почта').innerText(), CONTACTS.emails.join('\n'))
      const requisites = await panel(page).locator('.cpf-note').allInnerTexts()
      assert.ok(requisites.join(' ').includes('Реестр от 03.11.2026: телефоны.') && requisites.join(' ').includes('Показано 2 из 80'), requisites.join(' | '))

      // Ни числа, ни сайтов — вкладки нет, даже с телефонами.
      await pushSections(page, 'Член ТПП РФ', { ...CONTACTS_PATCH, contacts: { ...CONTACTS, sites: [] } })
      await subTab(page, 'Сайты').waitFor({ state: 'detached' })
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  const FOUNDED_LINK = { name: null, inn: null, ogrn: null, sharePercent: null, amountRub: null, since: null, firstRecordAt: null, group: null, note: null }
  const FOUNDED = [
    { name: 'Нет такой компании', inn: '7700000123', sharePercent: 10 },
    { name: 'ООО «Дальняя»' },
    {
      name: 'Другое название', inn: CARD_INN, ogrn: '1027739000009', sharePercent: 100, amountRub: 10000, since: '2024-02-01', firstRecordAt: '2024-02-05',
      group: 'Группа тестовая', note: 'Первая строка\nвторая строка',
    },
    { name: 'Удалённая компания' },
  ].map((item) => ({ ...FOUNDED_LINK, ...item }))
  const FOUNDED_PATCH = { foundedCompanies: FOUNDED, sources: { foundedCompanies: 'registry' } }
  const searchHref = (query) => `/general/counterparties?q=${encodeURIComponent(query)}`
  // 1100 контрагентов сверх стенда: «ООО «Дальняя»» — за первой тысячей строк, «Удалённая компания» — в корзине. Запросы названий
  // считаются; window.__namesAnswer — чем ответить на них ({ error } или { wait }).
  const manyCounterparties = (page) => page.evaluate(() => {
    const list = window.__fakeDb.counterparties
    for (let i = 1; i <= 1100; i += 1) list.push({ id: `zz-${String(i).padStart(4, '0')}`, name: `Фирма ${i}`, inn: null, deleted_at: null })
    list.push({ id: 'zz-8000', name: 'ООО «Дальняя»', inn: '7700000099', deleted_at: null })
    list.push({ id: 'zz-9000', name: 'Удалённая компания', inn: null, deleted_at: '2026-10-01T00:00:00Z' })
    window.__fakeTouch('counterparties')
    window.__namesQueries = 0
    window.__fakeHold = ({ table, cols }) => {
      if (table !== 'counterparties' || String(cols).replace(/\s/g, '') !== 'id,name,inn') return {}
      window.__namesQueries += 1
      return window.__namesAnswer || {}
    }
  })
  const namesQueries = (page) => page.evaluate(() => window.__namesQueries)
  const portalCells = (page) => records(page).locator('td[data-label="В портале"]').evaluateAll((cells) => cells.map((td) => {
    const link = td.querySelector('a')
    return link ? link.getAttribute('href') : td.textContent.trim()
  }))

  it('«Юрлица»: столбцы и раскрытие; «Найти» или «Нет» по всем контрагентам, и за тысячей строк; названия читаются раз при открытии вкладки', async () => {
    const { page, errors, close } = await openPage(q('focusCompany=cp-1&maxRows=1000'))
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      await manyCounterparties(page)
      await page.evaluate(() => { window.__namesAnswer = { wait: new Promise((resolve) => { window.__releaseNames = resolve }) } })
      await pushSections(page, 'Учрежденные юрлица [5]', FOUNDED_PATCH)
      await subTab(page, 'Юрлица').waitFor()
      // До открытия вкладки контрагенты не читаются; в «Связях» учреждённых юрлиц больше нет.
      await subTab(page, 'Связи').click()
      assert.doesNotMatch(await panel(page).innerText(), /Учрежденные|Учреждённые|Дальняя/)
      assert.equal((await tabCounts(page)).links, '4')
      assert.equal(await namesQueries(page), 0)

      await subTab(page, 'Юрлица').click()
      await records(page).nth(3).waitFor()
      assert.equal((await tabCounts(page)).founded, '5')
      assert.equal((await panel(page).locator('.cpf-heading').innerText()).trim(), 'Учреждённые юрлица')
      assert.equal(await panel(page).locator('table').getAttribute('aria-label'), 'Учреждённые юрлица')
      assert.deepEqual(await heads(page), ['Название', 'ИНН', 'Доля', 'В портале'])
      assert.deepEqual(await panel(page).locator('.cpf-note').allInnerTexts(), ['В выгрузке реестра названы 4 из 5.'])
      assert.deepEqual(await sourceLines(page), ['Реестр от 23.12.2026'])
      const byName = ['Другое название', 'Нет такой компании', 'ООО «Дальняя»', 'Удалённая компания']
      const names = () => column(page, 'Название')
      assert.deepEqual(await names(), byName)
      // Пока названия читаются — «Найти» у всех (по названию), а не «Нет».
      assert.deepEqual(await portalCells(page), byName.map(searchHref))

      await page.evaluate(() => window.__releaseNames())
      await records(page).filter({ hasText: 'Нет такой компании' }).locator('td[data-label="В портале"]', { hasText: 'Нет' }).waitFor()
      // Нашлось по ИНН — в поиск идёт ИНН, по названию — название; удалённая — «Нет».
      assert.deepEqual(await portalCells(page), [searchHref(CARD_INN), 'Нет', searchHref('ООО «Дальняя»'), 'Нет'])
      assert.equal(await namesQueries(page), 2, 'две страницы по 1000 строк, один раз')
      const find = records(page).filter({ hasText: 'Дальняя' }).locator('a')
      assert.deepEqual([await find.getAttribute('aria-label'), await find.getAttribute('title')], ['Найти в «Контрагентах»: ООО «Дальняя»', 'Найти в «Контрагентах»'])
      assert.equal(await find.locator('svg').count(), 1)

      await checkSorting(page, 'Название', [
        // Равные — в порядке файла.
        ['В портале', ['ООО «Дальняя»', 'Другое название', 'Нет такой компании', 'Удалённая компания'],
          ['Нет такой компании', 'Удалённая компания', 'ООО «Дальняя»', 'Другое название']],
        // «Доля» — сначала крупные.
        ['Доля', ['Другое название', 'Нет такой компании', 'ООО «Дальняя»', 'Удалённая компания'],
          ['Нет такой компании', 'Другое название', 'ООО «Дальняя»', 'Удалённая компания']],
        ['Название', byName, [...byName].reverse()],
      ])
      assert.equal(await namesQueries(page), 2)

      // Остальные поля — в раскрытой строке. Нажатие по значку строку не раскрывает (переход отменён, чтобы карточка осталась).
      const toggle = records(page).filter({ hasText: 'Другое название' }).locator('button[aria-expanded]')
      assert.equal(await toggle.getAttribute('aria-label'), 'Подробности: Другое название')
      assert.equal(await records(page).filter({ hasText: 'Дальняя' }).locator('button[aria-expanded]').count(), 0, 'раскрывать нечего')
      await page.evaluate(() => document.addEventListener('click', (e) => e.preventDefault(), { capture: true, once: true }))
      await records(page).filter({ hasText: 'Другое название' }).locator('a').click()
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
      await records(page).filter({ hasText: 'Другое название' }).locator('td[data-label="ИНН"]').click()
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
      const detail = panel(page).locator('.cpf-detail-row')
      assert.deepEqual(await detail.locator('dt').allInnerTexts(), ['ОГРН', 'Сумма, ₽', 'С даты', 'Первая запись', 'Группа', 'Примечание'])
      assert.deepEqual((await detail.locator('dd').allInnerTexts()).map((t) => t.replace(/\u00a0/g, ' ')),
        ['1027739000009', '10 000', '01.02.2024', '05.02.2024', 'Группа тестовая', 'Первая строка\nвторая строка'])

      // «Найти» из карточки на «Контрагентах»: карточка закрывается, текст — в поиске, параметр из адреса убран.
      await records(page).filter({ hasText: 'Дальняя' }).locator('a').click()
      await page.locator('.cp-detail-modal').waitFor({ state: 'detached' })
      await page.waitForFunction(() => window.__location?.search === '')
      assert.equal(await page.locator('.search-container input').inputValue(), 'ООО «Дальняя»')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Юрлица»: список контрагентов не прочитался — «Найти» у всех; ответ после ухода с вкладки не мешает; открытие вкладки читает заново', async () => {
    const { page, errors, close } = await openPage(q('focusCompany=cp-1'))
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      await manyCounterparties(page)
      await page.evaluate(() => { window.__namesAnswer = { error: { message: 'вымышленный сбой' } } })
      await pushSections(page, 'Учрежденные юрлица [5]', FOUNDED_PATCH)
      const warned = page.waitForEvent('console', (msg) => msg.type() === 'warning' && msg.text().includes('список контрагентов не прочитан'))
      await subTab(page, 'Юрлица').click()
      await warned
      assert.deepEqual(await portalCells(page), ['Другое название', 'Нет такой компании', 'ООО «Дальняя»', 'Удалённая компания'].map(searchHref))
      assert.equal(await namesQueries(page), 1)

      await page.evaluate(() => { window.__namesAnswer = { wait: new Promise((resolve) => { window.__releaseNames = resolve }) } })
      await subTab(page, 'Сводка').click()
      await subTab(page, 'Юрлица').click()
      await page.waitForFunction(() => window.__namesQueries === 2)
      await subTab(page, 'Сводка').click()
      await page.evaluate(() => window.__releaseNames())
      await page.waitForFunction(() => window.__supabaseStats.active === 0)
      assert.equal(await selectedSub(page), 'Сводка')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Юрлица»: переносы строк названия — как в файле, и в карточке на 320', async () => {
    const { page, errors, close } = await openPage(q('focusCompany=cp-1'))
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      const name = 'ООО «Первая строка»\nфилиал «Вторая строка»'
      await pushDetails(page, { foundedCompanies: [{ ...FOUNDED_LINK, name }], sources: { foundedCompanies: 'registry' } })
      await subTab(page, 'Юрлица').click()
      const value = records(page).locator('td[data-label="Название"] .cpf-lines')
      await value.waitFor()
      assert.equal(await value.innerText(), name)
      await page.setViewportSize({ width: 320, height: 800 })
      await page.locator('.cpf .cpf-sortbar').waitFor()
      assert.equal(await value.innerText(), name)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  for (const width of [320, 390]) {
    it(`телефон ${width}: «Сайты» и «Юрлица» — карточки без переполнения, ссылки и значок от 44 px, контраст в обеих темах`, async () => {
      const { page, errors, close } = await openPage(q('focusCompany=cp-1'), { viewport: { width, height: 800 }, phone: true })
      try {
        await openCard(page, 'Подрядчик 01', true)
        await openTab(page)
        await waitState(page, 'ready')
        await noTransitions(page)
        const long = `https://очень-длинный-адрес-сайта.invalid/${'раздел/'.repeat(12)}`
        await pushSections(page, 'Сайты [1]', { foundedCompanies: FOUNDED, contacts: { ...CONTACTS, sites: [long, ...CONTACTS.sites] } })
        for (const [title, count] of [['Сайты', 9], ['Юрлица', 4]]) {
          await subTab(page, title).click()
          await records(page).nth(count - 1).waitFor()
          // Кнопки скрытой шапки карточек не в счёт.
          const small = await panel(page).locator('.cpf-grid tbody :is(a, button)').evaluateAll((nodes) => nodes
            .map((n) => { const r = n.getBoundingClientRect(); return { name: n.getAttribute('aria-label') || n.textContent.slice(0, 30), w: Math.round(r.width), h: Math.round(r.height) } })
            .filter((r) => r.h < 44 || (r.w < 44)))
          assert.deepEqual(small, [], title)
          const fit = await page.evaluate(() => {
            const wide = [...document.querySelectorAll('.cpf-panel, .cpf-panel *')]
              .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > window.innerWidth + 0.5 || r.left < -0.5) })
              .map((el) => `${el.tagName}.${String(el.className).slice(0, 40)}`)
            return { doc: document.documentElement.scrollWidth - window.innerWidth, wide }
          })
          assert.deepEqual(fit, { doc: 0, wide: [] }, title)
          for (const mode of ['light', 'dark']) {
            await page.evaluate((v) => document.documentElement.setAttribute('data-theme', v), mode)
            const texts = await contrasts(page, '.cpf-grid td, .cpf-grid td a')
            assert.deepEqual(texts.filter((m) => m.ratio < 4.5), [], `${title}: контраст, ${mode}`)
          }
        }
        assert.deepEqual(errors, [])
      } finally { await close() }
    })
  }

  it('перенесённые из прежней выгрузки реестра поля подписаны своей датой; КПП по выгрузке, сноски финансов, примечания и повторные значения видны', async () => {
    const { page, errors, close } = await openPage(q('focusCompany=cp-1'))
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      const link = (name) => ({ name, inn: '5001007321' })
      await page.evaluate((patch) => {
        window.__focusFake.setReport('cp-1', window.__focusFake.companyReport('cp-1', { details: window.__focusFake.details(patch) }))
        window.__focusFake.importApplied()
      }, {
        registryDate: '2026-12-23',
        registryDates: { formerHeads: '2026-11-01', 'codes.okpo': '2026-11-02', 'contacts.phones': '2026-11-03', 'procurement.supplierContracts': '2026-11-04', notes: '2026-11-05', kpp: '2026-11-06' },
        sources: { formerHeads: 'registry', 'codes.okpo': 'registry', 'contacts.phones': 'registry', 'procurement.supplierContracts': 'registry', notes: 'registry', successors: 'registry', kpp: 'registry' },
        kpp: '770901001', notes: 'Вымышленная заметка', formerHeads: [link('Бывший руководитель')], successors: [link('Преемник')],
        procurement: { supplierContracts: { amountRub: 1000, count: 1 }, supplierPurchases: {}, customerContracts: {}, customerPurchases: {} },
        codes: { okpo: '12345678' }, contacts: { phones: ['+7 (000) 000-00-07'] },
        owners: [{ name: 'Владелец Тестовый', ogrn: '1027739000009', amountRub: 700, note: 'Хвост строки владельца' }],
        finance: { years: [], rows: [], notes: ['* Вымышленная сноска об отчётности'] },
        recordDates: [{ label: 'Адрес', value: 'г. Тестоград, второй адрес', since: null, firstRecordAt: null }],
        ekg: { note: 'Экология: нет оценки' }, licenses: [{ number: 'ЛО-9', note: 'Окончание: бессрочно' }],
      })
      await subTab(page, 'Связи').waitFor()
      const notes = () => panel(page).locator('.cpf-note').allInnerTexts()

      await subTab(page, 'Связи').click()
      assert.ok((await notes()).includes('Реестр от 01.11.2026.'), 'бывшие руководители — из прежней выгрузки')
      assert.deepEqual(await sourceLines(page), ['Реестр от 01.11.2026', 'Реестр от 23.12.2026'])
      assert.match(await panel(page).innerText(), /Владелец Тестовый[\s\S]*Хвост строки владельца/)

      await subTab(page, 'Сводка').click()
      const summary = await notes()
      assert.ok(summary.includes('Реестр от 04.11.2026: участник госконтрактов.'), summary.join(' | '))
      assert.ok(summary.includes('Реестр от 05.11.2026.'), 'заметки')
      await subTab(page, 'Госзакупки').click()
      assert.ok((await notes()).includes('Реестр от 04.11.2026: участник госконтрактов.'))

      await subTab(page, 'Реквизиты').click()
      assert.equal(await fieldOf(page, 'КПП по выгрузке').innerText(), '770901001')
      const requisites = await notes()
      for (const expected of ['Реестр от 06.11.2026: КПП по выгрузке.', 'Реестр от 03.11.2026: телефоны.', 'Реестр от 02.11.2026: ОКПО.']) {
        assert.ok(requisites.includes(expected), `${expected}: ${requisites.join(' | ')}`)
      }
      assert.match(await panel(page).innerText(), /Значение из файла[\s\S]*г\. Тестоград, второй адрес/)

      // Только сноски, без строк форм: подвкладка «Финансы» есть, переключателя и подписи о значениях нет.
      await subTab(page, 'Финансы').click()
      assert.match(await panel(page).innerText(), /\* Вымышленная сноска об отчётности/)
      assert.equal(await panel(page).locator('button[aria-pressed], .cpf-caption').count(), 0)

      await subTab(page, 'Лицензии').click()
      await panel(page).locator('button[aria-expanded="false"]').click()
      assert.match(await panel(page).innerText(), /Окончание: бессрочно/)
      await subTab(page, 'СРО').click()
      assert.match(await panel(page).innerText(), /Экология: нет оценки/)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('значения, перенесённые в отчёт из выгрузки с другой датой, подписаны у своих разделов «Сводки» и «Реквизитов» и под подвкладкой', async () => {
    const { page, errors, close } = await openPage(q('focusCompany=cp-1'))
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      const push = (patch) => page.evaluate((next) => {
        window.__focusFake.setReport('cp-1', window.__focusFake.report('cp-1', next))
        window.__focusFake.importApplied()
      }, patch)
      const registry = { date: '2026-12-10', kind: 'registry' }
      const captions = () => panel(page).locator('.cpf-caption').allInnerTexts()
      const sectionCaption = async (heading) => (await panel(page).locator('.cpf-card', { hasText: heading }).locator('.cpf-caption').allInnerTexts()).join(' | ')

      await push({
        source: { fileName: 'Карточка.xlsx', sheet: 'Сводка и история', row: 1, kind: 'company', importedAt: '2026-12-18T07:30:00.123Z' },
        keptFields: {
          'company.staff': registry, 'finance.year': registry, 'finance.revenue': registry, 'finance.netProfit': registry, 'finance.balance': registry,
          'arbitration.defendant.count': registry, 'arbitration.defendant.amount': registry,
          'enforcement.count': { date: '2026-12-05', kind: 'registry' }, 'enforcement.amount': { date: '2026-12-05', kind: 'registry' },
          'company.otherInfo': registry, checks: { date: '2026-12-01', kind: 'company' }, 'company.authorizedCapital': registry,
        },
      })
      await panel(page).getByText('Реестр от 05.12.2026').first().waitFor()
      assert.equal(await sectionCaption('Статус организации'), 'Статус организации | Реестр от 10.12.2026: численность.')
      assert.equal(await sectionCaption('Автоматическая проверка'), 'Карточка компании от 01.12.2026')
      assert.equal(await sectionCaption('Финансы за 2025 год'), 'Реестр от 10.12.2026', 'все показатели из одной выгрузки — без перечня')
      assert.equal(await sectionCaption('Арбитраж за 12 месяцев'), 'Реестр от 10.12.2026: ответчик.')
      assert.equal(await sectionCaption('Исполнительные производства'), 'Реестр от 05.12.2026')
      assert.equal(await sectionCaption('Другая информация'), 'Реестр от 10.12.2026')
      assert.deepEqual(await sourceLines(page), ['Карточка компании от 01.12.2026', 'Карточка компании от 18.12.2026', 'Реестр от 05.12.2026', 'Реестр от 10.12.2026'])

      await subTab(page, 'Реквизиты').click()
      assert.equal(await sectionCaption('Полное наименование'), 'Реестр от 10.12.2026: численность, уставный капитал.')
      assert.deepEqual(await sourceLines(page), ['Карточка компании от 18.12.2026', 'Реестр от 10.12.2026'])

      // Перенесённых значений нет (или ответ старого сервера без keptFields) — подписей нет.
      await subTab(page, 'Сводка').click()
      await push({ keptFields: undefined })
      await panel(page).getByText('Реестр от 05.12.2026').first().waitFor({ state: 'detached' })
      assert.deepEqual(await captions(), ['Статус организации'])
      assert.deepEqual(await sourceLines(page), ['Реестр от 18.12.2026'])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('тяжёлый отчёт: тексты судов запрашиваются один раз при первом раскрытии дела; загрузка, сбой и «Повторить»', async () => {
    const { page, errors, close } = await openPage(q('focusCompany=cp-1&focusTextsLimit=1000'))
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      await subTab(page, 'Суды').click()
      const cases = panel(page).locator('.cpf-cases[data-role="plaintiff"] button.cpf-case-head')
      assert.equal((await cardRequests(page, 'cp-1')).length, 1, 'открытие подвкладки текстов не тянет')

      // Сбой: дело раскрыто, участники видны, вместо текстов — сообщение и «Повторить»; отчёт на месте, запрос сам не повторяется.
      await page.evaluate(() => window.__focusFake.fail('cp-1', { status: 500, code: 'OSP_INTERNAL' }))
      await cases.first().click()
      const body = panel(page).locator('.cpf-case-body').first()
      await body.locator('[role="alert"]').waitFor()
      assert.match(await body.innerText(), /Истцы[\s\S]*Не удалось загрузить инстанции и аннотацию\./)
      assert.equal(await state(page), 'ready')
      await page.waitForTimeout(300)
      assert.equal((await cardRequests(page, 'cp-1')).length, 2)

      // «Повторить»: пока ответа нет — «Загружаем тексты дела…», затем тексты.
      await page.evaluate(() => { window.__focusFake.fail('cp-1', null); window.__focusFake.hold('cp-1') })
      await body.locator('.cpf-retry-texts').click()
      await body.locator('[role="status"]', { hasText: 'Загружаем тексты дела…' }).waitFor()
      await page.waitForFunction(() => window.__focusFake.held('cp-1') === 1)
      await page.evaluate(() => window.__focusFake.release('cp-1'))
      await body.getByText('Вымышленная аннотация дела.').waitFor()
      assert.equal(await body.locator('[role="status"], [role="alert"]').count(), 0)
      const requests = await cardRequests(page, 'cp-1')
      assert.deepEqual(requests.map((r) => [r.texts, r.version === null]), [[false, true], [true, true], [true, true]])

      // Тексты пришли: раскрывать у дел без сторон и текстов больше нечего; повторное раскрытие и переход по подвкладкам запросов не дают.
      assert.equal(await cases.count(), 1)
      await cases.first().click()
      await cases.first().click()
      await subTab(page, 'Сводка').click()
      await subTab(page, 'Суды').click()
      await cases.first().click()
      await page.waitForTimeout(300)
      assert.equal((await cardRequests(page, 'cp-1')).length, 3)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  // ── Полнота: каждое поле ответа видно на вкладке ─────────────────────────────────────────────────────────
  // Строка карточки с уникальными вымышленными значениями во всех полях обеих выгрузок → настоящий focusReport → вкладка.
  function completeRow({ companyDate, registryDate, kind }) {
    let seq = 0
    const next = () => { seq += 1; return seq }
    const m = () => `Метка-${String(next()).padStart(4, '0')}`
    const day = () => new Date(Date.UTC(1991, 0, 1) + next() * 86_400_000).toISOString().slice(0, 10)
    const n = () => 7_000_000 + next()
    const money = () => `${8_000_000 + next()}.00`
    const many = (make) => [make(), make()]
    const link = () => ({ name: m(), inn: m(), ogrn: m(), sharePercent: next() % 90 + 1, amountRub: n(), since: day(), firstRecordAt: day(), group: m(), note: `${m()}\n${m()}` })
    const party = () => ({ name: m(), inn: m(), ogrn: m() })
    const courtCase = () => ({
      date: day(), number: m(), category: m(), amountRub: n(), status: m(), plaintiffs: many(party), defendants: many(party), thirdParties: many(party),
      interestedParties: many(party), instances: `${m()}\n${m()}`, annotation: `${m()}\n${m()}`, note: `${m()}\n${m()}`,
    })
    const tax = (keys, value) => ({ name: m(), values: Object.fromEntries(keys.map((k) => [k, value()])) })
    const details = {
      version: 2, reportDate: companyDate,
      lists: many(m), names: { short: m(), foreign: m() }, registration: { authorityCode: m(), taxAuthorityCode: m(), taxRegisteredAt: day() },
      contacts: { address: m(), addressSince: day(), addressFirstRecordAt: day(), phones: many(m), emails: many(m), sites: many(m) },
      heads: many(() => ({ position: m(), ...link() })), founders: many(link),
      owners: many(() => ({ name: m(), inn: m(), ogrn: m(), sharePercent: 33, amountRub: n(), since: day(), firstRecordAt: day(), note: `${m()}\n${m()}` })),
      kpp: m(),
      okvedExtra: many(() => ({ code: m(), name: m() })),
      codes: Object.fromEntries(['okpo', 'okato', 'oktmo', 'okopf', 'okogu', 'okfs', 'sfr'].map((k) => [k, m()])),
      bankAccounts: many(() => ({ bank: m(), note: m() })), staff: many(() => ({ year: 2001 + next() % 20, headcount: n(), avgSalaryRub: n() })), statistics: many(m),
      fns: { year: 2019, incomeThousandRub: n(), expensesThousandRub: n() },
      finance: {
        years: [2031, 2032], notes: many(m),
        rows: [1, 2, 3, 4, 6].map((form) => ({ form, code: m(), name: m(), group: m(), values: { 2031: n(), 2032: -n() }, startValues: { 2031: n(), 2032: n() } })),
      },
      taxesPaid: { years: [2033, 2034], rows: many(() => tax([2033, 2034], n)), notes: [`${m()}\n${m()}`] },
      taxDebts: { periods: ['2035-01', '2035-02'], rows: many(() => tax(['2035-01', '2035-02'], n)), notes: [m()] },
      taxBurden: { years: [2036], rows: many(() => tax([2036], m)) },
      arbitration: { plaintiff: many(courtCase), defendant: many(courtCase) },
      leasing: many(() => ({
        number: m(), lessor: m(), lessee: m(), sublease: m(), startDate: day(), plannedEndDate: day(), subject: m(), status: m(), endDate: day(), endReason: m(), note: `${m()}\n${m()}`,
      })),
      licenses: many(() => ({
        source: m(), number: m(), registeredAt: day(), startDate: day(), endDate: day(), status: m(), authority: m(), activity: m(), territory: m(), addresses: m(), other: m(), note: m(),
      })),
      sro: many(() => ({
        regNumber: m(), name: m(), memberStatus: m(), sroStatus: m(), registeredAt: day(), endedAt: day(), responsibility: m(), basis: m(), rightCapital: m(),
        rightHazardous: m(), rightNuclear: m(), obligations: m(), damageFund: m(), contractFund: m(), note: m(),
      })),
      ekg: { grade: m(), status: m(), score: n(), ecology: n(), staff: n(), state: n(), sourceUrl: `https://ekg.example.invalid/${next()}`, note: m() },
      recordDates: many(() => ({ label: m(), value: `${m()}\n${m()}`, since: day(), firstRecordAt: day() })),
      warnings: many(m),
      registry: {
        reportDate: registryDate,
        shortName: m(), kpp: m(),
        keptDates: { formerHeads: '2026-03-01', taxOffice: '2026-03-02', supplierContracts: '2026-03-03', notes: '2026-03-04', pfr: '2026-03-05', enforcement: '2026-03-06' },
        address: { address: m(), since: day(), firstRecordAt: day() }, formerAddresses: many(() => ({ address: m(), since: day(), firstRecordAt: day() })),
        phones: many(m), sites: many(m), lists: many(m), heads: many(link), founders: many(link), formerHeads: many(link), shareholders: many(link),
        formerFounders: many(link), shares: many(link), foundedCompanies: many(link), predecessors: many(link), successors: many(link),
        ...Object.fromEntries(['okpo', 'sfr', 'pfr', 'fss', 'foms', 'okato', 'oktmo', 'okopf', 'okogu', 'okfs'].map((k) => [k, m()])),
        ...Object.fromEntries(['supplierContracts', 'supplierPurchases', 'customerContracts', 'customerPurchases'].map((k) => [k, { amountRub: n(), count: n() }])),
        taxOffice: m(), notes: `${m()}\n${m()}`, enforcement: { count: n(), amount: money() },
        // Свободные строки и по строке «Раздел [число]» на каждый раздел.
        otherInfo: [m(), ...SECTION_NAMES.map((name) => `${name} [${n()}]`), m()].join('\n'), warnings: [m()],
      },
    }
    return {
      name: 'Подрядчик 01', full_name: m(), inn: CARD_INN, kpp: m(), ogrn: m(),
      focus_data: {
        company: { status: m(), registeredOn: day(), liquidatedOn: day(), okvedCode: m(), okvedName: m(), smeCategory: m(), staff: n(), authorizedCapital: money(), otherInfo: m() },
        checks: many(() => ({ text: m(), tone: 'neutral' })).concat(many(() => ({ text: m(), tone: 'warning' }))),
        finance: { year: 2018, revenue: money(), netProfit: money(), balance: money() },
        arbitration: { defendant: { count: n(), amount: money() }, plaintiff: { count: n(), amount: money() } },
        enforcement: { count: n(), amount: money() },
        source: { kind, fileName: m(), sheet: m(), row: n() },
      },
      report_date: kind === 'company' ? companyDate : registryDate,
      imported_at: '2026-12-21T07:30:00.000Z',
      focus_details: details,
    }
  }

  const MONEY_PATHS = /^(company\.authorizedCapital|finance\.(revenue|netProfit|balance)|arbitration\.(defendant|plaintiff)\.amount|enforcement\.amount)$/
  // Служебное: не сведения о компании (версия формата, карта источников, пометки сокращений, тон отметки, вид выгрузки — он подписан словами).
  const TECHNICAL = /^(details\.(version|sources|truncated|caseTextsOmitted)($|\.)|source\.kind$|keptFields\..+\.kind$|checks\.\d+\.tone$|details\.finance\.rows\.\d+\.form$)/
  const squash = (value) => String(value).replace(/[\s\u00a0\u202f]+/g, '').replaceAll('\u2212', '-').toLowerCase()
  // Как значение поля выглядит на экране.
  function shownAs(path, value) {
    if (path === 'source.importedAt') return formatImportedAt(value)
    if (path === 'company.staff') return formatStaffCount(value)
    if (MONEY_PATHS.test(path)) return formatExactMoney(value)
    if (typeof value === 'number') return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(value)
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
    if (day) return `${day[3]}.${day[2]}.${day[1]}`
    const period = /^(\d{4})-(\d{2})$/.exec(value)
    return period ? `${period[2]}.${period[1]}` : value
  }
  function leaves(value, path = '', out = []) {
    if (value === null || value === undefined || value === '') return out
    if (typeof value === 'object') for (const [key, inner] of Object.entries(value)) leaves(inner, path ? `${path}.${key}` : key, out)
    else if (!TECHNICAL.test(path)) out.push({ path, value })
    return out
  }

  // Весь видимый текст всех подвкладок: раскрыты дела и «Показать все», включены «Начало и конец» и «Точные суммы».
  async function collect(page) {
    const texts = [await page.locator('.cpf-tabs').innerText()]
    const links = []
    const panels = {}
    for (const title of await subTitles(page)) {
      await subTab(page, title).click()
      for (const selector of ['button[aria-pressed="false"]', 'button[aria-expanded="false"]']) {
        const closed = panel(page).locator(selector)
        for (let guard = 0; guard < 200 && await closed.count() > 0; guard += 1) await closed.first().click()
        assert.equal(await closed.count(), 0, `${title}: всё раскрыто`)
      }
      texts.push(await panel(page).innerText())
      panels[await panel(page).getAttribute('data-tab')] = squash(texts.at(-1))
      links.push(...await panel(page).locator('a[href]').evaluateAll((nodes) => nodes.map((a) => a.getAttribute('href'))))
    }
    return { text: squash(texts.join('\n')), links, panels, counts: await tabCounts(page) }
  }

  // Значения, которых нет на экране. «Другая информация» сверяется построчно: строка раздела со своей вкладкой показана, когда на этой
  // вкладке стоит её число (а когда на ней длина более свежего списка — число названо в подписи под таблицей); остальные строки — текстом.
  function notShown({ path, value }, { text, links, panels, counts }) {
    if (path === 'details.ekg.sourceUrl') return links.includes(value) ? [] : [value]
    if (path !== 'company.otherInfo') return text.includes(squash(shownAs(path, value))) ? [] : [value]
    return value.split('\n').filter((line) => {
      const section = /^(.+) \[(\d+)\]$/.exec(line)
      const tab = section && SECTION_TABS[section[1]]
      if (!tab) return !text.includes(squash(line))
      const number = squash(new Intl.NumberFormat('ru-RU').format(Number(section[2])))
      return squash(counts[tab] ?? '') !== number && !panels[tab]?.includes(`—${number},всписке`)
    })
  }

  // Отдаёт ответ вкладке и сверяет: каждое значение видно хотя бы в одной подвкладке. moved — ещё и что контакты и учреждённые юрлица
  // видны только на своих вкладках (метки в ответе не должны повторяться в других полях).
  async function assertAllShown(report, { moved = false } = {}) {
    const expected = leaves(report)
    const { page, errors, close } = await openPage(q('focusTextsLimit=100000000'))
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      await page.evaluate((r) => { window.__focusFake.setReport('cp-1', r); window.__focusFake.importApplied() }, report)
      await subTab(page, 'Госзакупки').waitFor()
      const screen = await collect(page)
      const missing = expected.flatMap((leaf) => notShown(leaf, screen).map((value) => `${leaf.path} = ${value}`))
      assert.deepEqual(missing, [])
      if (moved) assertMoved(report.details, screen.panels)
      assert.deepEqual(errors, [])
    } finally { await close() }
  }

  function assertMoved(details, panels) {
    const { sites, emails, phones } = details.contacts
    const founded = details.foundedCompanies.flatMap((c) => [c.name, c.inn, c.ogrn, c.group, ...String(c.note ?? '').split('\n')])
    for (const [tab, values] of [['sites', [...sites, ...emails, ...phones]], ['founded', founded.filter(Boolean)]]) {
      assert.ok(values.length >= 6, `${tab}: значений ${values.length}`)
      for (const value of values) {
        const shown = Object.keys(panels).filter((id) => panels[id].includes(squash(value)))
        assert.deepEqual(shown, [tab], value)
      }
    }
  }

  for (const [name, dates] of [
    ['реестр позже карточки компании', { companyDate: '2026-12-10', registryDate: '2026-12-18', kind: 'company' }],
    ['карточка компании позже реестра', { companyDate: '2026-12-18', registryDate: '2026-12-10', kind: 'company' }],
  ]) {
    it(`каждое поле ответа видно хотя бы в одной подвкладке (${name})`, async () => {
      const report = focusReport(completeRow(dates))
      assert.ok(leaves(report).length > 350, `полей с значениями: ${leaves(report).length}`)
      await assertAllShown(report, { moved: true })
    })
  }

  // Ответы, собранные настоящим путём (файл → разбор → база → focusReport) из книг с метками в каждой ячейке: их пишет и сверяет
  // tests/osp-api/focus-completeness.test.mjs. Название и ИНН вкладке отдаёт карточка стенда.
  const realReports = JSON.parse(fs.readFileSync(path.join(REPO, 'tests', 'osp-api', 'fixtures', 'focus-completeness-reports.json'), 'utf8'))
  for (const [key, name] of [['registryNewer', 'реестр новее'], ['companyNewer', 'карточка компании новее']]) {
    it(`ответ из настоящих выгрузок виден целиком (${name})`, async () => {
      const source = realReports[key]
      const report = { ...source, company: { ...source.company, name: 'Подрядчик 01', inn: CARD_INN } }
      assert.ok(leaves(report).filter(({ value }) => /МЕТКА|metka/.test(value)).length > 100, 'ответ действительно помечен')
      await assertAllShown(report)
    })
  }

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
      assert.deepEqual(await subTitles(page), ['Сводка', 'Реквизиты'])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('кнопка: свой файл — дата из имени, «Отправить», задание, итог; вкладка перечитывает отчёт и показывает карточку компании со сведениями', async () => {
    const { page, errors, close } = await openPage(q(), { clock: true })
    try {
      await openCard(page, 'Подрядчик 01')
      await openTab(page)
      await waitState(page, 'ready')
      assert.deepEqual(await sourceLines(page), ['Реестр от 18.12.2026'])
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
      // Вкладка перечитала отчёт: источник — карточка компании, появились подвкладки сведений.
      await page.locator('.cpf-source[data-source-kind="company"]').waitFor()
      assert.deepEqual(await sourceLines(page), [`Карточка компании от ${date.slice(8, 10)}.${date.slice(5, 7)}.${date.slice(0, 4)}`])
      assert.deepEqual(await subTitles(page), ALL_SUBTABS)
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
            // Ряд подвкладок прокручивается внутри себя: его кнопки за краем — норма, сам ряд за карточку не выходит.
            .filter((el) => !el.closest('.cpf-tabs') || el.classList.contains('cpf-tabs'))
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
        for (const title of ['Сводка', 'Реквизиты']) {
          await subTab(page, title).tap()
          for (const mode of ['light', 'dark']) {
            await theme(mode)
            assert.deepEqual(await overflow(), { doc: 0, modal: 0, body: 0, wide: [] }, `отчёт «${title}», ${mode}`)
          }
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
    it(`телефон ${width}: все подвкладки — страница не шире экрана, ряд вкладок и таблицы прокручиваются внутри; окно обновления помещается; обе темы`, async () => {
      const { page, errors, close } = await openPage(q('focusCompany=cp-1'), { viewport: { width, height: 800 }, phone: true })
      try {
        const overflow = () => page.evaluate(() => {
          const modal = document.querySelector('.cp-detail-modal')
          const box = modal.getBoundingClientRect()
          // Ряд вкладок и таблицы шире экрана прокручиваются внутри себя: сами они не выходят за карточку.
          const wide = [...document.querySelectorAll('.cp-detail-body .cpf, .cp-detail-body .cpf *')]
            .filter((el) => ['cpf-tabs', 'cpf-table-wrap'].every((name) => !el.closest(`.${name}`) || el.classList.contains(name)))
            .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > box.right + 1 || r.left < box.left - 1) })
            .map((el) => `${el.tagName.toLowerCase()}.${el.className}`.slice(0, 60))
          return { doc: document.documentElement.scrollWidth - window.innerWidth, modal: modal.scrollWidth - modal.clientWidth, wide }
        })
        const theme = (value) => page.evaluate((v) => document.documentElement.setAttribute('data-theme', v), value)
        await openCard(page, 'Подрядчик 01', true)
        await openTab(page)
        await waitState(page, 'ready')
        assert.equal(await page.locator('.cpf-tabs').evaluate((el) => el.scrollWidth > el.clientWidth), true, 'ряд вкладок прокручивается')
        for (const title of ALL_SUBTABS) {
          await subTab(page, title).tap()
          const tab = await subTab(page, title).boundingBox()
          assert.ok(tab.height >= 44, `вкладка «${title}» ${Math.round(tab.height)} px`)
          if (title === 'Суды') {
            const head = panel(page).locator('button.cpf-case-head').first()
            await head.tap()
            assert.ok((await head.boundingBox()).height >= 44, 'строка дела — цель касания')
            await panel(page).locator('.cpf-case-body').waitFor()
          }
          if (title === 'Финансы') {
            await panel(page).locator('button', { hasText: 'Начало и конец' }).tap()
            // Широкая таблица прокручивается по горизонтали внутри обёртки и достаётся с клавиатуры.
            const scroll = await panel(page).locator('.cpf-table-wrap').first().evaluate((el) => ({ scrolls: el.scrollWidth > el.clientWidth, tab: el.tabIndex, role: el.getAttribute('role') }))
            assert.deepEqual(scroll, { scrolls: true, tab: 0, role: 'region' })
          }
          for (const mode of ['light', 'dark']) {
            await theme(mode)
            assert.deepEqual(await overflow(), { doc: 0, modal: 0, wide: [] }, `«${title}», ${mode}`)
          }
        }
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
