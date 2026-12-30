// Управление на досках «Заявок на проверку ДП/ДС» и «Заявок на ДС» общими компонентами: меню карточки с клавиатуры и на телефоне,
// повторное нажатие на «⋮», фокус после «Переместить» и «Удалить», списки и меню поверх окна заявки, вкладки окна ДП/ДС. Стенд
// tests/tender/ui; сами компоненты — в shared-ui-controls.test.mjs, вкладки окна ДС — в dc-request-window-tabs.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const DP = 'route=/doc-check-requests&docCheck=1&docCheckMd=1&latency=0'
const DC = 'route=/dc-requests&dcStats=1&dcBoard=1&dcSto=1&dcSubmission=1&dcSubResp=1&dcTalk=1&docCheckMd=1&latency=0&shell=1'

describe('Заявки ДП/ДС и ДС: меню, вкладки и списки поверх окна', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 900000 }, () => {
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

  // confirm: что отвечать на вопрос браузера (view.answer).
  const run = async (query, body, { width = 1600, height = 1000, phone = false } = {}) => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width, height }, isMobile: phone, hasTouch: phone })
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    page.setDefaultNavigationTimeout(120000)
    const errors = []
    const view = { page, answer: true }
    page.on('pageerror', e => errors.push(e.message))
    page.on('dialog', d => (view.answer ? d.accept() : d.dismiss()).catch(() => {}))
    try {
      await page.goto(`${stand.url}?${query}`)
      await page.locator('.dc-board .dc-card').first().waitFor({ timeout: 120000 })
      await body(view)
      assert.deepEqual(errors, [])
    } finally { await context.close().catch(() => {}) }
  }

  const card = (page, id) => page.locator(`.dc-board .dc-card[data-id="${id}"]`)
  const more = (page, id) => card(page, id).locator('.dc-card-more')
  const menu = page => page.getByRole('menu', { name: 'Действия с заявкой' })
  const focusedText = page => page.evaluate(() => document.activeElement.textContent)
  // Где фокус: «⋮» или название карточки, сама доска или что-то другое.
  const focus = page => page.evaluate(() => {
    const el = document.activeElement
    const id = el.closest('.dc-card')?.dataset.id
    if (id) return `${id}:${el.classList.contains('dc-card-more') ? 'more' : el.classList.contains('dc-card-title') ? 'title' : el.tagName}`
    return el.classList.contains('dc-board') ? 'board' : el.tagName
  })
  const settle = page => page.waitForTimeout(150)

  // Меню открыто с клавиатуры: ходим стрелками, Home и End; Escape и Tab возвращают на «⋮».
  async function walkMenu(page, id, current) {
    await more(page, id).focus()
    await page.keyboard.press('Enter')
    await menu(page).waitFor()
    const all = await menu(page).getByRole('menuitem').allTextContents()
    const enabled = await menu(page).locator('[role="menuitem"]:not(:disabled)').allTextContents()
    assert.ok(all.includes(current) && !enabled.includes(current), `текущая колонка «${current}» выключена`)
    assert.equal(await focusedText(page), 'Открыть заявку')
    const seen = []
    for (let i = 0; i < enabled.length; i++) {
      seen.push(await focusedText(page))
      await page.keyboard.press('ArrowDown')
    }
    assert.deepEqual(seen, enabled, 'стрелка вниз проходит все доступные пункты по порядку')
    assert.equal(await focusedText(page), 'Открыть заявку', 'с последнего — на первый')
    await page.keyboard.press('ArrowUp')
    assert.equal(await focusedText(page), enabled.at(-1), 'с первого вверх — на последний')
    await page.keyboard.press('Home')
    assert.equal(await focusedText(page), enabled[0])
    await page.keyboard.press('End')
    assert.equal(await focusedText(page), enabled.at(-1))
    for (const key of ['Escape', 'Tab', 'Shift+Tab']) {
      if (!(await menu(page).count())) await page.keyboard.press('Enter')
      await menu(page).waitFor()
      await page.keyboard.press(key)
      await menu(page).waitFor({ state: 'detached' })
      assert.equal(await focus(page), `${id}:more`, key)
    }
    await page.keyboard.press('Enter')
    await menu(page).waitFor()
  }
  // Дойти стрелками до пункта и выбрать его.
  async function choose(page, label) {
    for (let i = 0; i < 20 && (await focusedText(page)) !== label; i++) await page.keyboard.press('ArrowDown')
    assert.equal(await focusedText(page), label)
    await page.keyboard.press('Enter')
    await menu(page).waitFor({ state: 'detached' })
  }

  async function toggleMenu(page, id, other) {
    await more(page, id).click()
    await menu(page).waitFor()
    await more(page, id).click()
    await settle(page)
    assert.equal(await menu(page).count(), 0, 'повторное нажатие закрывает меню')
    assert.equal(await focus(page), `${id}:more`)
    await more(page, id).click()
    await menu(page).waitFor()
    // Нажали на «⋮» другой карточки — меню переезжает к ней.
    await more(page, other).click()
    await settle(page)
    assert.equal(await menu(page).count(), 1)
    await more(page, other).click()
    await settle(page)
    assert.equal(await menu(page).count(), 0, 'это было меню второй карточки')
  }

  it('ДП/ДС: меню карточки только с клавиатуры', async () => {
    await run(DP, async ({ page }) => {
      await walkMenu(page, 'dcr-1', 'Новые заявки')
      await choose(page, 'Загрузка в 1С')
      await page.waitForFunction(() => window.__fakeDb.doc_check_requests.find(r => r.id === 'dcr-1').status === 'accounting')
      await page.locator('.dc-column[data-status="accounting"] .dc-card[data-id="dcr-1"]').waitFor()
    })
  })

  it('ДС: меню карточки только с клавиатуры', async () => {
    await run(DC, async ({ page }) => {
      await walkMenu(page, 'd1', 'Проверка по договору')
      await choose(page, 'Открыть заявку')
      await page.locator('.dcb-window').waitFor()
    })
  })

  it('ДП/ДС: повторное нажатие на «⋮» закрывает меню', async () => {
    await run(DP, async ({ page }) => { await toggleMenu(page, 'dcr-1', 'dcr-2') })
  })

  it('ДС: повторное нажатие на «⋮» закрывает меню', async () => {
    await run(DC, async ({ page }) => { await toggleMenu(page, 'd1', 'd2') })
  })

  it('ДС: после «Переместить» и «Удалить» фокус — на названии или на доске; перешли на «⋮» сами — там и остаётся', async () => {
    await run(DC, async (view) => {
      const { page } = view
      // Заявки перечитали (возврат на вкладку браузера спустя минуту): доска перерисовывается, фокус она не трогает.
      const reread = async (text) => {
        await page.evaluate((value) => {
          window.__fakeDb.dc_requests.find(r => r.id === 'd1').works_description = value
          window.__fakeTouch('dc_requests')
          const now = Date.now.bind(Date)
          Date.now = () => now() + 61000
          document.dispatchEvent(new Event('visibilitychange'))
        }, text)
        await card(page, 'd1').locator('.dc-card-notes', { hasText: text }).waitFor({ state: 'attached' })
        await settle(page)
      }
      const openByKey = async (id) => {
        await more(page, id).focus()
        await page.keyboard.press('Enter')
        await menu(page).waitFor()
      }
      // Удаление отменили: карточка та же, «⋮» та же.
      view.answer = false
      await openByKey('d2')
      await choose(page, 'Удалить')
      await settle(page)
      assert.equal(await focus(page), 'd2:title', 'удаление отменили')
      await page.keyboard.press('Tab')
      assert.equal(await focus(page), 'd2:more')
      await reread('Первая правка')
      assert.equal(await focus(page), 'd2:more', 'ушли с названия сами')
      // Перенос.
      view.answer = true
      await openByKey('d2')
      await choose(page, 'В работе')
      await page.locator('.dc-column[data-status="in_work"] .dc-card[data-id="d2"]').waitFor()
      await settle(page)
      assert.equal(await focus(page), 'd2:title', 'после переноса')
      await openByKey('d2')
      await choose(page, 'Удалить')
      await card(page, 'd2').waitFor({ state: 'detached' })
      await settle(page)
      assert.equal(await focus(page), 'board', 'после удаления')
    })
  })

  // Список или меню поверх окна: Escape и щелчок мимо закрывают только его. escapeCloses — окно само закрывается по Escape и
  // щелчку мимо (ДС): тогда следующее нажатие закрывает и его.
  async function above(page, window, name, { open, popup, escapeCloses, reopen }) {
    for (const way of ['Escape', 'щелчок мимо']) {
      const act = () => (way === 'Escape' ? page.keyboard.press('Escape') : page.mouse.click(3, 3))
      await open()
      await popup().waitFor()
      await act()
      await popup().waitFor({ state: 'detached' })
      await settle(page)
      assert.equal(await window.count(), 1, `${name}: ${way} закрывает только его`)
      if (!escapeCloses) continue
      await act()
      await window.waitFor({ state: 'detached' })
      await reopen()
    }
  }

  const list = page => page.locator('.fdrop-panel')
  const moveMenu = page => page.getByRole('menu', { name: /^Перенести: / })
  const mdMenu = page => page.getByRole('menu', { name: /^Файл \.md: / })
  // «⇅» с мышью видна только в фокусе — открываем с клавиатуры.
  const openMove = window => () => window.locator('.rq-doc-move').first().press('Enter')

  // Открытый список: фокус в поле поиска, на кнопке списка и на пункте.
  const places = (page, trigger) => [
    ['поиск', async () => { await trigger.click(); await page.locator('.fdrop-search').waitFor(); assert.equal(await page.evaluate(() => document.activeElement.className), 'fdrop-search') }],
    ['кнопка', async () => { await trigger.click(); await list(page).waitFor(); await trigger.focus() }],
    ['пункт', async () => { await trigger.click(); await list(page).locator('.fdrop-option').first().focus() }],
  ]

  // «Окно остаётся» здесь начнёт что-то проверять, когда окно ДП/ДС само станет слушать Escape (этап 5а).
  it('ДП/ДС: Escape и щелчок мимо при раскрытом списке, меню «.md» и «Перенести в…» окно заявки не трогают', async () => {
    await run(DP, async ({ page }) => {
      await card(page, 'dcr-2').locator('.dc-card-title').click()
      const window = page.locator('.dc-detail-modal')
      await window.locator('.dcr-doc-chip').first().waitFor()
      const status = window.locator('.dc-status-picker .fdrop-trigger')
      await above(page, window, 'статус', { open: () => status.click(), popup: () => list(page) })
      for (const [where, open] of places(page, window.locator('.dc-assign-picker .fdrop-trigger').first())) {
        await above(page, window, `исполнители, фокус — ${where}`, { open, popup: () => list(page) })
      }
      await above(page, window, 'меню «.md»', { open: () => window.locator('.dc-file-md.is-on').first().click(), popup: () => mdMenu(page) })
      await above(page, window, '«Перенести в…»', { open: openMove(window), popup: () => moveMenu(page) })
    })
  })

  it('ДС: Escape и щелчок мимо при открытом меню «.md» и «Перенести в…» закрывают только их, следующий — окно', async () => {
    await run(DC, async ({ page }) => {
      const window = page.locator('.dcb-window')
      const openWindow = async () => {
        await card(page, 'd2').locator('.dc-card-title').click()
        await window.locator('.dcr-doc-chip').first().waitFor()
      }
      await openWindow()
      await window.locator('input[aria-label="Файл .md: Было-стало.pdf"]').setInputFiles({ name: 'расчёт.md', mimeType: 'text/markdown', buffer: Buffer.from('# Расчёт') })
      const md = window.locator('.dc-file-md.is-on')
      await md.waitFor()
      await above(page, window, 'меню «.md»', { open: () => md.click(), popup: () => mdMenu(page), escapeCloses: true, reopen: openWindow })
      await above(page, window, '«Перенести в…»', { open: openMove(window), popup: () => moveMenu(page), escapeCloses: true, reopen: openWindow })
    })
  })

  // Список «Ответственный» на вкладке «ОКС» — с поиском; его правит отдел по удорожанию.
  it('ДС: Escape и щелчок мимо при раскрытом списке на «ОКС» закрывают только его', async () => {
    await run(`${DC}&asRole=udorojanie&asUser=ud-2&noEdit=dc_requests`, async ({ page }) => {
      const window = page.locator('.dcb-window')
      const toOks = async () => {
        await card(page, 'd2').locator('.dc-card-title').click()
        await window.getByRole('tab', { name: 'ОКС' }).click()
      }
      await toOks()
      for (const [where, open] of places(page, window.locator('.dcb-oks .dcr-resp-fdrop .fdrop-trigger'))) {
        await above(page, window, `ответственный ОКС, фокус — ${where}`, { open, popup: () => list(page), escapeCloses: true, reopen: toOks })
      }
    })
  })

  it('ДП/ДС: вкладки окна — стрелки, Home, End и панели', async () => {
    await run(DP, async ({ page }) => {
      await card(page, 'dcr-2').locator('.dc-card-title').click()
      const window = page.locator('.dc-detail-modal')
      await window.waitFor()
      const tab = name => window.getByRole('tab', { name, exact: true })
      const state = () => window.evaluate((root) => {
        const selected = root.querySelector('[role="tab"][aria-selected="true"]')
        const panels = [...root.querySelectorAll('[role="tabpanel"]')]
        return {
          selected: selected.textContent, focused: document.activeElement.textContent, panels: panels.length,
          linked: panels[0].id === selected.getAttribute('aria-controls') && panels[0].getAttribute('aria-labelledby') === selected.id,
          others: [...root.querySelectorAll('[role="tab"][aria-selected="false"]')].map(el => el.getAttribute('aria-controls')),
        }
      })
      const at = name => ({ selected: name, focused: name, panels: 1, linked: true, others: [null] })
      assert.equal(await window.getByRole('tablist', { name: 'Разделы заявки' }).count(), 1)
      await tab('Общая').focus()
      for (const [key, name] of [['ArrowRight', 'История'], ['ArrowRight', 'Общая'], ['ArrowLeft', 'История'], ['Home', 'Общая'], ['End', 'История']]) {
        await page.keyboard.press(key)
        assert.deepEqual(await state(), at(name), key)
        assert.equal(await window.locator('.dc-info').count(), name === 'Общая' ? 1 : 0, key)
      }
      await window.locator('.dc-history, .dc-muted', { hasText: /./ }).first().waitFor()
    })
  })

  // «Удалённые» — не отдельный вид: «Доска» остаётся нажатой, и повторное нажатие на неё возвращает доску.
  async function leaveDeleted(page) {
    const toggle = page.locator('.dc-mode-toggle--deleted')
    await toggle.click()
    await page.locator('.dc-mode-banner').waitFor()
    assert.equal(await page.locator('.dc-board').count(), 0)
    const board = page.getByRole('group', { name: 'Вид' }).getByRole('button', { name: 'Доска', exact: true })
    assert.equal(await board.getAttribute('aria-pressed'), 'true')
    await board.click()
    await page.locator('.dc-board .dc-card').first().waitFor()
    assert.equal(await page.locator('.dc-mode-banner').count(), 0)
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false')
  }

  it('ДС: нажатие на «Доску» уводит из «Удалённых»', async () => {
    await run(DC, async ({ page }) => { await leaveDeleted(page) })
  })

  it('ДС: нажатие на «Доску» уводит из «Удалённых» на телефоне', async () => {
    await run(DC, async ({ page }) => {
      await page.locator('.dc-filters-btn').click()
      await leaveDeleted(page)
    }, { width: 390, height: 844, phone: true })
  })

  // Запомнен набор колонок, которого в базе нет: на доске «Этап», и нажатие на него запоминает этот выбор.
  it('ДС: нажатие на набор колонок, показанный вместо недоступного, запоминается', async () => {
    await run(DC.replace('&dcSto=1', ''), async ({ page }) => {
      const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('dcRequests:boardSet')))
      await page.evaluate(() => localStorage.setItem('dcRequests:boardSet', JSON.stringify('sto')))
      await page.reload()
      await page.locator('.dc-board .dc-card').first().waitFor()
      const sets = page.getByRole('group', { name: 'Колонки:' })
      const stage = sets.getByRole('button', { name: 'Этап', exact: true })
      assert.equal(await sets.getByRole('button', { name: 'Статус СТО', exact: true }).count(), 0)
      assert.equal(await stage.getAttribute('aria-pressed'), 'true')
      assert.equal(await stored(), 'sto')
      await stage.click()
      assert.equal(await stored(), 'stage')
    })
  })

  // Пункт меню открывает окно, форму или подтверждение, а они фокус себе не берут: он не должен остаться на «⋮» под ними —
  // иначе пробел открывает меню поверх окна, а «пробел, вниз, Enter» пишет новый статус.
  async function keysAfterItem(view, { table, id, label, shown, noFocus }) {
    const { page } = view
    const status = () => page.evaluate(([t, i]) => window.__fakeDb[t].find(r => r.id === i).status, [table, id])
    for (const by of ['мышь', 'клавиатура']) {
      await page.reload()
      await more(page, id).waitFor()
      const before = await status()
      if (by === 'мышь') {
        await more(page, id).click()
        await menu(page).getByRole('menuitem', { name: label, exact: true }).click()
      } else {
        await more(page, id).focus()
        await page.keyboard.press('Enter')
        await menu(page).waitFor()
        await choose(page, label)
      }
      await menu(page).waitFor({ state: 'detached' })
      if (shown) await page.locator(shown).waitFor()
      await settle(page)
      for (const keys of [['Space'], ['Enter'], ['Space', 'ArrowDown', 'Enter']]) {
        for (const key of keys) {
          await page.keyboard.press(key)
          await settle(page)
        }
        assert.equal(await page.locator('[role="menu"]').count(), 0, `${label} (${by}): ${keys.join(', ')}`)
      }
      if (shown) assert.equal(await page.locator(shown).count(), 1, `${label} (${by}): окно открыто`)
      assert.equal(await status(), before, `${label} (${by}): статус не тронут`)
      // Окно фокус себе не берёт: Shift+Tab всё равно входит в него, а не ходит по доске под ним.
      if (noFocus) {
        await page.keyboard.press('Shift+Tab')
        assert.equal(await page.evaluate(selector => !!document.activeElement.closest(selector), shown), true, `${label} (${by}): Shift+Tab — в окно`)
      }
    }
  }

  const DP_ITEMS = [
    { label: 'Открыть заявку', shown: '.dc-detail-modal', noFocus: true },
    { label: 'Удалить' },
  ]
  for (const item of DP_ITEMS) {
    it(`ДП/ДС: после «${item.label}» из меню пробел и Enter не открывают меню и ничего не пишут`, async () => {
      await run(DP, async (view) => {
        view.answer = false
        await keysAfterItem(view, { table: 'doc_check_requests', id: 'dcr-2', ...item })
      })
    })
  }

  const DC_ITEMS = [
    { label: 'Открыть заявку', shown: '.dcb-window', id: 'd2' },
    { label: 'История', shown: '.dcb-window', id: 'd2' },
    { label: 'Изменить', shown: '.modal-overlay .modal', id: 'd2', noFocus: true },
    { label: 'Удалить', id: 'd2' },
    // Уйти со сверки без исхода нельзя: перенос открывает «Результат проверки».
    { label: 'В работе', shown: '.dcr-verdict-modal', id: 'd1' },
  ]
  for (const item of DC_ITEMS) {
    it(`ДС: после «${item.label}» из меню пробел и Enter не открывают меню и ничего не пишут`, async () => {
      await run(DC, async (view) => {
        view.answer = false
        await keysAfterItem(view, { table: 'dc_requests', ...item })
      })
    })
  }

  // Телефон: меню целиком на экране, пункты под палец, перенос и закрытие повторным нажатием.
  async function phoneMenu(page, id, label) {
    await more(page, id).scrollIntoViewIfNeeded()
    await page.waitForTimeout(400)
    await more(page, id).tap()
    await menu(page).waitFor()
    const box = await menu(page).boundingBox()
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 390 && box.y + box.height <= 844, JSON.stringify(box))
    await more(page, id).tap()
    await settle(page)
    assert.equal(await menu(page).count(), 0, 'повторное нажатие')
    await more(page, id).tap()
    await menu(page).getByRole('menuitem', { name: label, exact: true }).tap()
    await menu(page).waitFor({ state: 'detached' })
  }
  const PHONE = { width: 390, height: 844, phone: true }

  it('ДП/ДС: меню карточки на телефоне', async () => {
    await run(DP, async ({ page }) => {
      await phoneMenu(page, 'dcr-1', 'В работе')
      await page.locator('.dc-column[data-status="in_progress"] .dc-card[data-id="dcr-1"]').waitFor()
    }, PHONE)
  })

  it('ДС: меню карточки на телефоне', async () => {
    await run(DC, async ({ page }) => {
      await phoneMenu(page, 'd2', 'В работе')
      await page.locator('.dc-column[data-status="in_work"] .dc-card[data-id="d2"]').waitFor()
    }, PHONE)
  })

  // ── Раскладка, которую задают страницы: положение и размеры, а не классы ──
  const view = page => page.getByRole('group', { name: 'Вид', exact: true })

  it('ДП/ДС, телефон: в шапке «Доска / Реестр» — ниже кнопки окна «Заключение договора», рядом с «Фильтрами»', async () => {
    await run(DP, async ({ page }) => {
      const views = await view(page).boundingBox()
      const recipients = await page.getByRole('button', { name: 'Окно «Заключение договора»' }).boundingBox()
      const filters = await page.locator('.dc-filters-btn').boundingBox()
      assert.ok(recipients.y + recipients.height <= views.y, JSON.stringify({ recipients, views }))
      assert.ok(Math.abs(filters.y - views.y) < 2 && filters.x > views.x + views.width, JSON.stringify({ filters, views }))
    }, PHONE)
  })

  it('ДС, реестр: «Доска / Реестр» — рядом с заголовком, с отступом шире промежутка шапки', async () => {
    await run(DC, async ({ page }) => {
      await view(page).getByRole('button', { name: 'Реестр', exact: true }).click()
      // Промежуток шапки 0.75rem и ещё 0.5rem своего отступа. На 900 кнопки шапки уходят на вторую строку, и переключатель
      // остаётся у заголовка только за счёт правого отступа.
      for (const width of [1600, 900]) {
        await page.setViewportSize({ width, height: 1000 })
        const title = await page.locator('.registry-header h2').boundingBox()
        const views = await view(page).boundingBox()
        assert.equal(Math.round(views.x - (title.x + title.width)), 20, `ширина ${width}`)
      }
    })
  })

  it('ДС: меню «Перенести в…» — узкое, 11rem', async () => {
    await run(DC, async ({ page }) => {
      await card(page, 'd2').locator('.dc-card-title').click()
      await openMove(page.locator('.dcb-window'))()
      assert.equal((await moveMenu(page).boundingBox()).width, 176)
    })
  })

  it('ДС, телефон: «Колонки» — во всю ширину равными частями, мельче «Вида»', async () => {
    await run(DC, async ({ page }) => {
      await page.locator('.dc-filters-btn').click()
      const sets = page.getByRole('group', { name: 'Колонки:' })
      const group = await sets.boundingBox()
      const parts = await Promise.all((await sets.getByRole('button').all()).map(async button => (await button.boundingBox()).width))
      assert.equal(parts.length, 3)
      assert.ok(group.width >= 320, `ширина ${group.width}`)
      assert.ok(Math.max(...parts) - Math.min(...parts) <= 2, `части ${parts}`)
      const size = locator => locator.getByRole('button').first().evaluate(el => Number.parseFloat(getComputedStyle(el).fontSize))
      assert.ok(await size(sets) < await size(view(page)))
    }, PHONE)
  })
})
