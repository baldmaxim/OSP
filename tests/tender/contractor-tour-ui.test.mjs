// Подсказки на экране тендера подрядчика (GuidedTour: четыре шага на «Тендерном пакете», пять на «Отправке КП», решения владельца
// 28.12.2026) — на стенде экрана tests/tender/ui/contractor-tender-stand.html и на стенде кабинета cabinet.html:
//   • первый вход, один раз на браузер, отказ и повтор по лампочке; завершённый тендер, отказ и просмотр — только по лампочке;
//   • показ не сбивается перечитыванием состояния, окнами и поворотом телефона; поверх окна и меню телефона сам не открывается;
//   • открывать ли — решается раз за заход на вкладку: пока набирают в поле или страницу перекрывают, не открывается;
//   • перед шагами КП рабочее место открывает вид с ценами — только если показ решено открыть, дальше вид не трогает;
//   • после показа на странице не остаётся недоступного (inert).
// Тексты шагов и отметка «показано» без браузера — contractor-tour-model.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const DESKTOP = { width: 1366, height: 768 }
const PHONE = { width: 390, height: 844 }
const PACKAGE_STEPS = ['facts', 'zip', 'blocks', 'offer']
const OFFER_STEPS = ['path', 'kinds', 'price', 'file', 'confirm']
const KEYS = { package: 'osp:contractor-tour:package', offer: 'osp:contractor-tour:offer' }
// Дольше задержки открытия (400 мс): показ, который должен был открыться сам, за это время уже на странице.
const WAIT_NOT_OPEN = 1200
// Место шага «Цена за единицу» — то же, что в шагах показа.
const PRICE_PLACE = '.ctp-screen .bid-vor :is(tbody td.bid-col-price, .bid-card-money)'

describe('Подсказки на экране тендера подрядчика', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 900000 }, () => {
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

  const address = (file, query) => `${stand.url.replace('index.html', file)}?latency=0${query ? `&${query}` : ''}`

  // marks — вкладки, подсказки которых в этом браузере уже показаны; init — скрипт до загрузки приложения.
  async function open(query = 's=participant', { viewport = DESKTOP, marks = [], init = null, file = 'contractor-tender-stand.html', ignore = null } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport, hasTouch: viewport.width < 500 })
    if (marks.length) await context.addInitScript((keys) => keys.forEach((key) => localStorage.setItem(key, '1')), marks.map((tab) => KEYS[tab]))
    if (init) await context.addInitScript(init)
    const page = await context.newPage()
    page.setDefaultTimeout(20000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text()) && !ignore?.test(m.text())) errors.push(m.text()) })
    page.on('dialog', (d) => d.accept())
    await page.goto(address(file, query))
    if (file === 'contractor-tender-stand.html') await page.locator('.tsc-head').waitFor({ timeout: 120000 })
    return { page, errors, close: () => context.close().catch(() => {}) }
  }

  const card = (page) => page.locator('.sh-tour__card')
  const waitStep = (page, key) => page.locator(`.sh-tour__card[data-step="${key}"]`).waitFor()
  const stepKey = async (page) => (await card(page).count() ? card(page).getAttribute('data-step') : null)
  const counter = (page) => page.locator('.sh-tour__count').textContent()
  const mainButton = (page) => card(page).locator('.sh-tour__btn.is-main')
  const next = (page) => mainButton(page).click()
  const closed = (page) => card(page).waitFor({ state: 'detached' })
  const skip = async (page) => { await card(page).getByRole('button', { name: 'Пропустить' }).click(); await closed(page) }
  const cross = async (page) => { await card(page).getByRole('button', { name: 'Закрыть подсказки' }).click(); await closed(page) }
  // Шаги по порядку: ждём каждый и сверяем счётчик; на последнем кнопку не нажимаем.
  const walk = async (page, keys) => {
    for (const [i, key] of keys.entries()) {
      await waitStep(page, key)
      assert.equal(await counter(page), `${i + 1} из ${keys.length}`, key)
      if (i < keys.length - 1) await next(page)
    }
  }
  const to = async (page, key) => {
    for (let i = 0; i < OFFER_STEPS.length && await stepKey(page) !== key; i += 1) await next(page)
    await waitStep(page, key)
  }
  const assertNotOpened = async (page, message) => {
    const opened = await card(page).waitFor({ timeout: WAIT_NOT_OPEN }).then(() => true, () => false)
    assert.equal(opened, false, message)
  }
  const inertCount = (page) => page.locator('[inert]').count()
  const marked = (page) => page.evaluate((keys) => keys.map((key) => localStorage.getItem(key) != null), [KEYS.package, KEYS.offer])

  const tab = (page, key) => page.locator(`.tsc-tab[data-tab="${key}"]`)
  const activeTab = (page) => page.locator('.tsc-tab.active').getAttribute('data-tab')
  const lamp = (page) => page.locator('#ctp-tour-btn')
  // Пакет на экране целиком (кнопка архива) — подсказки пакета могли бы открыться.
  const packageShown = (page) => page.locator('.ctp-zip').waitFor({ timeout: 90000 })
  // Позиции расценки на экране; editable — ещё и состояние КП: кнопка «Подтвердить».
  const offerShown = async (page, { editable = true } = {}) => {
    await page.locator('.bid-vor').first().waitFor({ timeout: 90000 })
    if (editable) await page.locator('.ctp-screen .kp-confirm').waitFor()
  }
  const bidTab = (page, name) => page.locator('.bid-tools [role="tab"]', { hasText: name })
  const activeBidTab = async (page) => (await page.locator('.bid-tools [role="tab"][aria-selected="true"]').innerText()).replace(/[\s\d/]+/g, ' ').trim()
  const priceField = (page, name) => page.getByRole('textbox', { name: `Цена за единицу: ${name}` })
  const savedPrice = (page, price) => page.waitForFunction((value) => window.__bidCalls
    .some((c) => c.fn === 'bid_rates_save' && c.rows.some((r) => r.price === value)), price)
  // Всё расценено и анкета заполнена — «Как отправить КП» открывается само при каждом входе; подтверждение запоминается.
  const fillAll = (page) => page.evaluate(async () => {
    const form = window.__fakeDb.tender_bid_forms[0]
    form.answers['f-name'] = { label: 'Наименование контрагента', value: 'ООО Альфа' }
    form.answers['f-visit'] = { label: 'Информация о посещении объекта', value: 'Осмотрели' }
    const { positions } = window.__fakeRpc.bid_positions({ p_tender: 't-part' }).data[0]
    await window.__fakeRpc.bid_rates_save({ p_tender: 't-part', p_rows: positions.map((p) => ({
      kind: p.kind, key: p.itemKey, unit_key: p.unitKey, name: p.name, unit: p.unit, volume: p.volume, price: 100, note: null, source: 'manual',
    })) })
    let mark = null
    window.__fakeRpc.bid_kp_state = () => ({ data: mark ? [mark] : [], error: null })
    window.__fakeRpc.bid_kp_confirm = () => {
      mark = { confirmed_at: new Date().toISOString(), items: positions.length, reset_at: null, stale_vor: false, stale_form: false, skipped: [] }
      return { data: [mark], error: null }
    }
  })
  const sendDialog = (page) => page.getByRole('dialog', { name: 'Как отправить КП' })
  const closeSendDialog = async (page) => {
    await sendDialog(page).getByRole('button', { name: 'Закрыть' }).last().click()
    await sendDialog(page).waitFor({ state: 'detached' })
  }
  // Меню телефона открыто, как только появилась кнопка: раньше, чем подсказки могли бы открыться. Один раз на вкладку браузера.
  const openMenuAtStart = () => {
    new MutationObserver((_, observer) => {
      const button = document.querySelector('.mobile-menu-btn')
      if (!button || sessionStorage.getItem('menu-opened')) return
      sessionStorage.setItem('menu-opened', '1')
      observer.disconnect()
      button.click()
    }).observe(document, { childList: true, subtree: true })
  }
  // Чужое модальное окно на странице с самой загрузки (вход заново, обновление портала) — убирает тест.
  const openModalAtStart = () => document.addEventListener('DOMContentLoaded', () => {
    const el = document.createElement('div')
    el.id = 'other-modal'
    el.setAttribute('aria-modal', 'true')
    document.body.appendChild(el)
  })
  const removeModal = (page) => page.evaluate(() => document.getElementById('other-modal').remove())

  it('Т-Э1: первый вход — четыре шага, «Открыть вкладку», пять шагов, «Готово»; 1366 и 390', async () => {
    for (const viewport of [DESKTOP, PHONE]) {
      const { page, errors, close } = await open('s=participant', { viewport })
      try {
        await walk(page, PACKAGE_STEPS)
        assert.equal(await mainButton(page).textContent(), 'Открыть вкладку')
        await next(page)
        if (viewport === PHONE) {
          // Подсвеченное закреплено у нижнего края — панель подсказки встаёт над ним, а не поверх.
          await waitStep(page, 'path')
          const above = () => {
            const panel = document.querySelector('.sh-tour__card').getBoundingClientRect()
            return panel.bottom <= document.querySelector('.ctp-screen .kp-bar-main').getBoundingClientRect().top
          }
          await page.waitForFunction(above, null, { timeout: 5000 }).catch(() => {})
          assert.equal(await page.evaluate(above), true, 'панель подсказки — над строкой шагов')
        }
        await walk(page, OFFER_STEPS)
        assert.equal(await activeTab(page), 'offer', `${viewport.width}`)
        assert.equal(await mainButton(page).textContent(), 'Готово')
        await next(page)
        await closed(page)
        assert.equal(await inertCount(page), 0)
        assert.deepEqual(await marked(page), [true, true])
        assert.deepEqual(errors, [])
      } finally { await close() }
    }
  })

  it('Т-Э2: после закрытия, перезагрузки и на другом тендере сам не открывается; 10 повторов', async () => {
    const ways = [skip, async (page) => { await page.keyboard.press('Escape'); await closed(page) }, cross]
    const once = async (n) => {
      const { page, errors, close } = await open()
      try {
        await waitStep(page, 'facts')
        await ways[n % ways.length](page)
        await page.reload()
        await packageShown(page)
        await assertNotOpened(page, `повтор ${n}: после перезагрузки`)
        await page.goto(address('contractor-tender-stand.html', 's=other'))
        await page.locator('.tsc-crumbs', { hasText: '452' }).waitFor()
        await packageShown(page)
        await assertNotOpened(page, `повтор ${n}: другой тендер`)
        await tab(page, 'offer').click()
        await offerShown(page)
        await assertNotOpened(page, `повтор ${n}: «Отправка КП» другого тендера`)
        assert.deepEqual(errors, [])
      } finally { await close() }
    }
    for (let from = 0; from < 10; from += 5) await Promise.all([0, 1, 2, 3, 4].map((i) => once(from + i)))
  })

  it('Т-Э3: «Повторить» у состояния КП посреди показа — шаг прежний', async () => {
    const { page, errors, close } = await open('s=participant', { marks: ['package'], ignore: /Подтверждение КП/ })
    try {
      // Первое чтение состояния КП — отказ, повторное — с задержкой: состояние на это время «ещё читается».
      await page.evaluate(() => {
        let reads = 0
        window.__fakeRpc.bid_kp_state = async () => {
          reads += 1
          if (reads === 1) return { data: null, error: { code: 'XX000', message: 'сбой' } }
          await new Promise((resolve) => { window.__releaseKp = resolve })
          return { data: [], error: null }
        }
      })
      await tab(page, 'offer').click()
      await waitStep(page, 'path')
      await next(page)
      await waitStep(page, 'kinds')
      // Состояние не загрузилось — кнопки «Подтвердить» нет, шагов четыре; состав на время показа не меняется.
      assert.equal(await counter(page), '2 из 4')
      await page.getByRole('button', { name: 'Повторить' }).click()
      await page.waitForFunction(() => !!window.__releaseKp)
      assert.equal(await card(page).count(), 1, 'карточка на месте, пока состояние перечитывается')
      assert.equal(await stepKey(page), 'kinds')
      await page.evaluate(() => window.__releaseKp())
      await page.locator('.ctp-screen .kp-confirm').waitFor()
      await page.waitForTimeout(WAIT_NOT_OPEN) // переоткрытый заново показ начал бы с первого шага
      assert.equal(await stepKey(page), 'kinds', 'после перечитывания — тот же шаг')
      assert.equal(await counter(page), '2 из 4')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('Т-Э4: отказ на первом шаге — вторая часть не открывается; закрытие на четвёртом — открывается при входе на «Отправку КП»', async () => {
    const refused = await open()
    try {
      await waitStep(refused.page, 'facts')
      await skip(refused.page)
      await tab(refused.page, 'offer').click()
      await offerShown(refused.page)
      await assertNotOpened(refused.page, 'после «Пропустить» вторая часть не открывается')
      assert.deepEqual(await marked(refused.page), [true, true])
      assert.deepEqual(refused.errors, [])
    } finally { await refused.close() }

    const later = await open()
    try {
      await walk(later.page, PACKAGE_STEPS)
      await cross(later.page)
      assert.equal(await activeTab(later.page), 'package')
      assert.deepEqual(await marked(later.page), [true, false])
      await tab(later.page, 'offer').click()
      await waitStep(later.page, 'path')
      assert.equal(await counter(later.page), '1 из 5')
      assert.deepEqual(later.errors, [])
    } finally { await later.close() }
  })

  it('Т-Э5: завершённый, отказ, просмотр сотрудником — сам не открывается, по лампочке работает; без файлов лампочки нет', async () => {
    for (const [query, secondPart] of [['s=completed', false], ['s=declined', false], ['s=participant&preview=1', true]]) {
      const { page, errors, close } = await open(query)
      try {
        await packageShown(page)
        await assertNotOpened(page, `${query}: «Тендерный пакет»`)
        await tab(page, 'offer').click()
        await offerShown(page, { editable: false })
        await assertNotOpened(page, `${query}: «Отправка КП»`)
        await tab(page, 'package').click()
        await lamp(page).click()
        await walk(page, PACKAGE_STEPS)
        assert.equal(await card(page).locator('.sh-tour__title').textContent(), secondPart ? 'Дальше — «Отправка КП»' : 'Рядом — «Отправка КП»', query)
        await next(page)
        await offerShown(page, { editable: false })
        assert.equal(await activeTab(page), 'offer')
        if (secondPart) await walk(page, OFFER_STEPS)
        else await assertNotOpened(page, `${query}: только чтение — второй части нет`)
        assert.deepEqual(errors, [])
      } finally { await close() }
    }

    // Участник, а файлов в тендере нет.
    const empty = () => {
      let db
      Object.defineProperty(window, '__fakeDb', { configurable: true, get: () => db, set: (value) => { value.s3_documents.length = 0; db = value } })
    }
    const { page, errors, close } = await open('s=participant', { init: empty })
    try {
      await page.locator('.ctp-block').first().waitFor()
      assert.equal(await page.locator('.ctp-block summary').count(), 0, 'блоки пустые')
      await assertNotOpened(page, 'нет файлов — нет подсказок')
      assert.equal(await lamp(page).count(), 0, 'нет файлов — нет лампочки')
      assert.deepEqual(await marked(page), [false, false])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('Т-Э6: цена вписывается на шаге 3 и сохраняется; 600 позиций, 390 — после прокрутки туда и обратно поле доступно', async () => {
    const desk = await open('s=participant&view=offer', { marks: ['package'] })
    try {
      await waitStep(desk.page, 'path')
      await to(desk.page, 'price')
      await priceField(desk.page, 'Бетон В25 W8').fill('1500')
      await desk.page.keyboard.press('Enter')
      await savedPrice(desk.page, 1500)
      await desk.page.locator('.bid-save', { hasText: 'Сохранено' }).waitFor()
      assert.equal(await stepKey(desk.page), 'price')
      assert.equal(await counter(desk.page), '3 из 5')
      assert.deepEqual(desk.errors, [])
    } finally { await desk.close() }

    const { page, errors, close } = await open('s=participant', { viewport: PHONE, marks: ['package'] })
    try {
      // Большая ведомость: первая позиция первой ведомости, размноженная до 600, — в разметке только окно строк.
      await page.evaluate(() => {
        const real = window.__fakeRpc.bid_positions
        window.__fakeRpc.bid_positions = (args) => {
          const res = real(args)
          const [first] = res.data
          const position = first.positions[0]
          return { ...res, data: [{ ...first, positions: Array.from({ length: 600 }, (_, i) => ({
            ...position, name: `${position.name} №${i}`, key: position.key.replace(position.itemKey, position.itemKey + i), itemKey: position.itemKey + i,
          })) }] }
        }
      })
      await tab(page, 'offer').click()
      await waitStep(page, 'path')
      await to(page, 'price')
      // Поле первого смонтированного места — оно и подсвечено; кадр после прокрутки — показ догоняет новые строки.
      const scrollTo = (y) => page.evaluate(async ([place, top]) => {
        let node = document.querySelector('.bid-money-input')
        while (node && !(/(auto|scroll)/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight + 5)) node = node.parentElement
        const scroller = window.__scroller || (window.__scroller = node || document.scrollingElement)
        scroller.scrollTop = top
        for (let i = 0; i < 12; i += 1) await new Promise((resolve) => requestAnimationFrame(resolve))
        const cell = [...document.querySelectorAll(place)].find((el) => el.getClientRects().length)
        const input = cell.querySelector('input')
        input.focus({ preventScroll: true })
        const state = { name: input.getAttribute('aria-label'), inert: !!input.closest('[inert]'), focused: document.activeElement === input }
        input.blur()
        return state
      }, [PRICE_PLACE, y])
      const start = await scrollTo(0)
      assert.deepEqual([start.inert, start.focused], [false, true], 'в начале')
      for (const y of [3000, 9000, 3000, 0]) {
        const state = await scrollTo(y)
        assert.deepEqual([state.inert, state.focused], [false, true], `после прокрутки на ${y}: ${state.name}`)
        if (y === 3000) assert.notEqual(state.name, start.name, 'строки в разметке сменились')
      }
      const first = page.locator(PRICE_PLACE).first().locator('input')
      await first.fill('700')
      await first.press('Enter')
      await savedPrice(page, 700)
      assert.equal(await stepKey(page), 'price')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('Т-Э7: «Загрузить цены» на шаге 4 — показ скрыт; «Отмена» — шаг 4', async () => {
    const { page, errors, close } = await open('s=participant&view=offer', { marks: ['package'] })
    try {
      await waitStep(page, 'path')
      await to(page, 'file')
      await page.locator('.ctp-screen .bid-tool-up').click()
      const dialog = page.getByRole('dialog', { name: 'Цены из файла' })
      await dialog.waitFor()
      await card(page).waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
      assert.equal(await card(page).count(), 0, 'под окном показ скрыт')
      await dialog.getByRole('button', { name: 'Отмена' }).click()
      await waitStep(page, 'file')
      assert.equal(await counter(page), '4 из 5')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('Т-Э8: открыто меню телефона — сам не открывается и отметки не ставит; при следующем входе покажется', async () => {
    const { page, errors, close } = await open('s=participant', { viewport: PHONE, init: openMenuAtStart })
    try {
      await page.locator('.mobile-nav-backdrop.is-open').waitFor()
      await packageShown(page)
      await assertNotOpened(page, 'поверх меню телефона сам не открывается')
      assert.equal(await page.locator('.mobile-nav-backdrop.is-open').count(), 1, 'меню всё это время открыто')
      assert.deepEqual(await marked(page), [false, false])
      await page.reload()
      await waitStep(page, 'facts')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('Т-Э9: Escape — фокус на лампочке; уход в реестр или к другому тендеру посреди показа — недоступного не остаётся', async () => {
    const focused = await open()
    try {
      await waitStep(focused.page, 'facts')
      await focused.page.keyboard.press('Escape')
      await closed(focused.page)
      assert.equal(await inertCount(focused.page), 0, 'после закрытия недоступного нет')
      await focused.page.waitForFunction(() => document.activeElement?.id === 'ctp-tour-btn', null, { timeout: 5000 })
      // Повтор по лампочке и снова Escape — туда же.
      await lamp(focused.page).click()
      await waitStep(focused.page, 'facts')
      assert.ok(await inertCount(focused.page) > 0, 'на время показа остальное недоступно')
      await focused.page.keyboard.press('Escape')
      await closed(focused.page)
      await focused.page.waitForFunction(() => document.activeElement?.id === 'ctp-tour-btn', null, { timeout: 5000 })
      assert.equal(await inertCount(focused.page), 0)
      assert.deepEqual(focused.errors, [])
    } finally { await focused.close() }

    // Кабинет: боковая панель общая у тендера и реестра — после ухода она должна быть живой.
    const cabinet = await open('', { file: 'cabinet.html' })
    try {
      await cabinet.page.getByRole('link', { name: 'Перейти к тендеру № 905' }).click({ timeout: 120000 })
      await waitStep(cabinet.page, 'facts')
      assert.ok(await inertCount(cabinet.page) > 0)
      // Человеку ссылки под затемнением не нажать — переход приходит не щелчком (вход заново, «назад»): здесь — из кода.
      await cabinet.page.locator('aside.sidebar').getByRole('link', { name: /^Тендеры/ }).evaluate((el) => el.click())
      await cabinet.page.locator('table.tenders-registry').waitFor()
      await closed(cabinet.page)
      assert.equal(await inertCount(cabinet.page), 0)
      assert.deepEqual(cabinet.errors, [])
    } finally { await cabinet.close() }

    const other = await open()
    try {
      await waitStep(other.page, 'facts')
      await next(other.page)
      await other.page.evaluate(() => window.__standSetScenario('other'))
      await other.page.locator('.tsc-crumbs', { hasText: '452' }).waitFor()
      await packageShown(other.page)
      await assertNotOpened(other.page, 'пакет уже показывали')
      assert.equal(await inertCount(other.page), 0)
      assert.deepEqual(other.errors, [])
    } finally { await other.close() }
  })

  it('Т-Э10: ВОР только из работ — пять шагов и открыты «Работы»; повтор из «КП» и из «Материалов» с отбором «Без цены» — пять шагов', async () => {
    const works = await open('s=participant', { marks: ['package'] })
    try {
      await works.page.evaluate(() => {
        const real = window.__fakeRpc.bid_positions
        window.__fakeRpc.bid_positions = (args) => {
          const res = real(args)
          return { ...res, data: res.data.map((file) => ({ ...file, positions: file.positions.filter((p) => p.kind === 'work') })) }
        }
      })
      await tab(works.page, 'offer').click()
      await waitStep(works.page, 'path')
      assert.equal(await activeBidTab(works.page), 'Работы')
      await walk(works.page, OFFER_STEPS)
      assert.deepEqual(works.errors, [])
    } finally { await works.close() }

    const replay = async (page) => {
      await tab(page, 'package').click()
      await lamp(page).click()
      await walk(page, PACKAGE_STEPS)
      await next(page)
      await waitStep(page, 'path')
      assert.equal(await counter(page), '1 из 5')
      assert.equal(await activeBidTab(page), 'Материалы')
    }

    const summary = await open('s=participant', { marks: ['package', 'offer'] })
    try {
      await tab(summary.page, 'offer').click()
      await offerShown(summary.page)
      await bidTab(summary.page, 'КП').click()
      assert.equal(await activeBidTab(summary.page), 'КП')
      await replay(summary.page)
      await walk(summary.page, OFFER_STEPS)
      assert.deepEqual(summary.errors, [])
    } finally { await summary.close() }

    const filtered = await open('s=participant', { marks: ['package', 'offer'] })
    try {
      const { page } = filtered
      await tab(page, 'offer').click()
      await offerShown(page)
      const onlyEmpty = page.getByRole('checkbox', { name: /Без цены/ })
      await onlyEmpty.check()
      for (const [name, price] of [['Бетон В25 W8', 100], ['Арматура А500С d12', 200]]) {
        await priceField(page, name).fill(String(price))
        await page.keyboard.press('Enter')
        await savedPrice(page, price)
      }
      // Расценённые держатся на месте, пока не сменят отбор: выбор ведомости убирает их — строк с ценой на экране нет.
      const vor = page.locator('.bid-vs-wrap').getByRole('tab', { name: 'ВОР Корпус 1', exact: true })
      await vor.click()
      await page.locator('.bid-state', { hasText: 'Все позиции с ценой.' }).waitFor()
      await replay(page)
      assert.equal(await onlyEmpty.count(), 0, 'отбор снят')
      assert.equal(await vor.getAttribute('aria-selected'), 'false', 'выбор ведомости снят')
      await walk(page, OFFER_STEPS)
      assert.equal(await priceField(page, 'Бетон В25 W8').inputValue().then((v) => v.replace(/\D/g, '').startsWith('100')), true, 'набранное на месте')
      assert.deepEqual(filtered.errors, [])
    } finally { await filtered.close() }
  })

  it('Т-Э11: на последнем шаге подтвердили КП — показ закрылся, «Написать» и «Скачать заполненное КП» доступны', async () => {
    const { page, errors, close } = await open()
    try {
      await fillAll(page)
      await walk(page, PACKAGE_STEPS)
      await next(page)
      // Всё готово — окно «Как отправить КП» открывается само, показ ждёт под ним.
      await sendDialog(page).waitFor({ timeout: 90000 })
      await closeSendDialog(page)
      await walk(page, OFFER_STEPS)
      await page.locator('.ctp-screen .kp-confirm button').click()
      const actions = page.locator('.ctp-screen .bid-vs-wrap')
      const mail = actions.getByRole('link', { name: 'Написать' })
      const download = actions.getByRole('button', { name: 'Скачать заполненное КП' })
      await mail.waitFor()
      await card(page).waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
      assert.equal(await card(page).count(), 0, 'места последнего шага нет — показ закрылся')
      assert.equal(await inertCount(page), 0)
      for (const action of [mail, download]) {
        assert.equal(await action.evaluate((el) => !!el.closest('[inert]')), false)
        await action.click({ trial: true })
      }
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('Т-Э12: телефон повернули на шаге «Путь до отправки КП» — шаг тот же, рамка на строке шагов', async () => {
    const { page, errors, close } = await open('s=participant&view=offer', { viewport: PHONE, marks: ['package'] })
    try {
      await waitStep(page, 'path')
      await page.locator('.ctp-screen .kp-bar-main').waitFor()
      await page.setViewportSize({ width: 844, height: 390 })
      await page.locator('.ctp-screen .kp-line').waitFor()
      // Рамка — вокруг строки шагов (отступ 4px).
      const framed = () => {
        const hole = document.querySelector('.sh-tour__hole')?.getBoundingClientRect()
        const line = document.querySelector('.ctp-screen .kp-line')?.getBoundingClientRect()
        return !!hole && !!line && ['left', 'top'].every((k) => Math.abs(line[k] - hole[k] - 4) <= 1)
          && Math.abs(hole.width - line.width - 8) <= 1 && Math.abs(hole.height - line.height - 8) <= 1
      }
      await page.waitForFunction(framed, null, { timeout: 5000 }).catch(() => {})
      assert.equal(await page.evaluate(framed), true, 'рамка на строке шагов')
      assert.equal(await stepKey(page), 'path')
      assert.equal(await counter(page), '1 из 5')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('Т-Э13: показ не открылся из-за окна поверх — «КП» и «Материалы» переключаются как обычно, посреди работы он не открывается', async () => {
    const { page, errors, close } = await open('s=participant&view=offer', { marks: ['package'], init: openModalAtStart })
    try {
      await offerShown(page)
      await assertNotOpened(page, 'поверх окна сам не открывается')
      assert.deepEqual(await marked(page), [true, false])
      await removeModal(page)
      for (const name of ['КП', 'Материалы', 'КП']) {
        await bidTab(page, name).click()
        await assertNotOpened(page, `переключили на «${name}» — подсказки не открываются`)
        assert.equal(await activeBidTab(page), name, 'вид назад не возвращается')
      }
      assert.deepEqual(await marked(page), [true, false])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('Т-Э14: пока в поле набирают цену, подсказки не открываются и число записывается целиком; откроются при следующем входе', async () => {
    const field = (page) => priceField(page, 'Бетон В25 W8')
    // Состояние КП отвечает позже цен: подрядчик успевает начать набор.
    const holdKp = (page) => page.evaluate(() => {
      const gate = new Promise((resolve) => { window.__releaseKp = resolve })
      window.__fakeRpc.bid_kp_state = async () => { await gate; return { data: [], error: null } }
    })
    const typeThrough = async (page) => {
      await field(page).click()
      // Поле выделяет содержимое кадром позже фокуса.
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
      await page.keyboard.type('1234')
      await page.evaluate(() => window.__releaseKp())
      await page.locator('.ctp-screen .kp-confirm').waitFor()
      await assertNotOpened(page, 'в поле набирают — не открываемся')
      await page.keyboard.type('567')
      assert.equal(await field(page).inputValue().then((v) => v.replace(/\D/g, '')), '1234567')
      assert.equal(await field(page).evaluate((el) => document.activeElement === el), true, 'фокус в поле')
      await page.keyboard.press('Enter')
      await savedPrice(page, 1234567)
      // Только последняя: на медленной машине обычное автосохранение успевает раньше отправить «1234» — это не обрезанное число.
      assert.equal(await page.evaluate(() => window.__bidCalls.filter((c) => c.fn === 'bid_rates_save').flatMap((c) => c.rows.map((r) => r.price)).at(-1)), 1234567)
      assert.deepEqual(await marked(page), [true, false], 'отметки второй части нет')
      // Ушли из поля — в этот заход всё равно не открываемся.
      await page.locator('.tsc-head h1').click()
      assert.equal(await page.evaluate(() => document.activeElement.matches('input, textarea, select')), false)
      await assertNotOpened(page, 'поле оставили — в этот заход не открываемся')
      await tab(page, 'package').click()
      await tab(page, 'offer').click()
      await waitStep(page, 'path')
    }

    // Сами: прямой вход на «Отправку КП».
    const auto = await open('s=participant', { marks: ['package'] })
    try {
      await holdKp(auto.page)
      await tab(auto.page, 'offer').click()
      await typeThrough(auto.page)
      assert.deepEqual(auto.errors, [])
    } finally { await auto.close() }

    // Продолжением из «Тендерного пакета».
    const goOn = await open()
    try {
      await holdKp(goOn.page)
      await walk(goOn.page, PACKAGE_STEPS)
      await next(goOn.page)
      await typeThrough(goOn.page)
      assert.deepEqual(goOn.errors, [])
    } finally { await goOn.close() }
  })

  it('Т-Э15: всё расценено, КП не подтверждено — два возвращения на вкладку: вид, отбор и ведомость прежние, подсказок и отметки нет', async () => {
    const { page, errors, close } = await open('s=participant', { marks: ['package'] })
    try {
      await fillAll(page)
      await tab(page, 'offer').click()
      await sendDialog(page).waitFor({ timeout: 90000 })
      await assertNotOpened(page, 'поверх «Как отправить КП» сам не открывается')
      await closeSendDialog(page)
      await assertNotOpened(page, 'сразу после закрытия окна — тоже')
      const search = page.locator('.bid-tools .vor-search')
      const vor = page.locator('.bid-vs-wrap').getByRole('tab', { name: 'ВОР Корпус 1', exact: true })
      await bidTab(page, 'КП').click()
      await search.fill('Бетон')
      await vor.click()
      const seen = async () => [await activeBidTab(page), await search.inputValue(), await vor.getAttribute('aria-selected')]
      assert.deepEqual(await seen(), ['КП', 'Бетон', 'true'])
      for (const n of [1, 2]) {
        await tab(page, 'package').click()
        await tab(page, 'offer').click()
        await sendDialog(page).waitFor()
        await assertNotOpened(page, `возвращение ${n}: под окном`)
        await closeSendDialog(page)
        await assertNotOpened(page, `возвращение ${n}: после окна`)
        assert.deepEqual(await seen(), ['КП', 'Бетон', 'true'], `возвращение ${n}: вид, отбор, ведомость`)
      }
      assert.deepEqual(await marked(page), [true, false])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('Т-Э16: не открылся в этот заход — не открывается до следующего: ни после перечитывания, ни когда меню убрали; лампочка работает', async () => {
    const offer = await open('s=participant', { marks: ['package'], init: openModalAtStart, ignore: /Подтверждение КП/ })
    try {
      const { page } = offer
      // Первое чтение состояния КП — отказ: «Повторить» снимает готовность и возвращает её.
      await page.evaluate(() => {
        let reads = 0
        window.__fakeRpc.bid_kp_state = () => {
          reads += 1
          return reads === 1 ? { data: null, error: { code: 'XX000', message: 'сбой' } } : { data: [], error: null }
        }
      })
      await tab(page, 'offer').click()
      await page.getByRole('button', { name: 'Повторить' }).waitFor({ timeout: 90000 })
      await assertNotOpened(page, 'поверх окна сам не открывается')
      await removeModal(page)
      await page.getByRole('button', { name: 'Повторить' }).click()
      await page.locator('.ctp-screen .kp-confirm').waitFor()
      await assertNotOpened(page, 'готовность вернулась — в этот заход не открываемся')
      assert.deepEqual(await marked(page), [true, false])
      await tab(page, 'package').click()
      await tab(page, 'offer').click()
      await waitStep(page, 'path')
      assert.deepEqual(offer.errors, [])
    } finally { await offer.close() }

    const pack = await open('s=participant', { viewport: PHONE, init: openMenuAtStart })
    try {
      const { page } = pack
      await page.locator('.mobile-nav-backdrop.is-open').waitFor()
      await packageShown(page)
      await assertNotOpened(page, 'поверх меню телефона')
      await page.keyboard.press('Escape')
      await page.locator('.mobile-nav-backdrop.is-open').waitFor({ state: 'detached' })
      await assertNotOpened(page, 'меню убрали — в этот заход не открываемся')
      await lamp(page).click()
      await waitStep(page, 'facts')
      await page.keyboard.press('Escape')
      await closed(page)
      assert.deepEqual(pack.errors, [])
    } finally { await pack.close() }

    // Следующий заход на «Тендерный пакет» — ушли на «Отправку КП» и вернулись.
    const back = await open('s=participant', { viewport: PHONE, marks: ['offer'], init: openMenuAtStart })
    try {
      const { page } = back
      await page.locator('.mobile-nav-backdrop.is-open').waitFor()
      await packageShown(page)
      await assertNotOpened(page, 'поверх меню телефона')
      await page.keyboard.press('Escape')
      await page.locator('.mobile-nav-backdrop.is-open').waitFor({ state: 'detached' })
      await tab(page, 'offer').click()
      await offerShown(page)
      await tab(page, 'package').click()
      await waitStep(page, 'facts')
      assert.deepEqual(back.errors, [])
    } finally { await back.close() }
  })
})
