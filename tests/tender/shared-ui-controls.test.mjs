// Общие элементы слоя src/shared/ui: меню действий (action-menu), переключатель (segmented), вкладки (tabs).
// Chromium, стенд tests/tender/ui, блоки data-case="menu" | "segmented" | "tabs" на /__shared-ui (shared-ui-controls.jsx).
// Размеры и цвета — числами из стилей, по которым эти элементы выглядели на экранах (.dc-menu*, .doc-md-menu* с
// .dc-md-menu, .dc-view-switch и .dcb-by, .dc-detail-tab*; цвета темы — src/index.css).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import tabPanelProps from '../../src/shared/ui/tabs/tabPanelProps.js'

const THEMES = {
  light: {
    surface: 'rgb(255, 255, 255)', line: 'rgb(226, 232, 240)', text: 'rgb(15, 23, 42)', secondary: 'rgb(71, 85, 105)',
    tertiary: 'rgb(100, 116, 139)', hover: 'rgb(241, 245, 249)', tertiaryBg: 'rgb(241, 245, 249)', primary: 'rgb(8, 145, 178)',
    link: 'rgb(14, 116, 144)', danger: 'rgb(184, 71, 77)', primaryHex: '#0891b2', surfaceHex: '#ffffff',
  },
  dark: {
    surface: 'rgb(30, 41, 59)', line: 'rgb(51, 65, 85)', text: 'rgb(241, 245, 249)', secondary: 'rgb(203, 213, 225)',
    tertiary: 'rgb(148, 163, 184)', hover: 'rgb(51, 65, 85)', tertiaryBg: 'rgb(51, 65, 85)', primary: 'rgb(148, 168, 208)',
    link: 'rgb(148, 168, 208)', danger: 'rgb(232, 169, 169)', primaryHex: '#94a8d0', surfaceHex: '#1e293b',
  },
}
const DESKTOP = { width: 1366, height: 800 }
const PHONE = { width: 390, height: 844 }

describe('tabPanelProps', () => {
  it('id панели — `<префикс>-<ключ>`, подписана вкладкой `<префикс>-<ключ>-tab`', () => {
    assert.deepEqual(tabPanelProps('win', 'history'), { id: 'win-history', role: 'tabpanel', 'aria-labelledby': 'win-history-tab' })
  })
})

const launch = browserLaunchOptions()

describe('Меню действий, переключатель и вкладки на стенде /__shared-ui', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  async function open({ theme = 'light', viewport = DESKTOP, touch = false, init = null } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport, hasTouch: touch })
    if (init) await context.addInitScript(init)
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()) })
    await page.goto(`${stand.url}?route=/__shared-ui`)
    await page.locator('[data-stand-block="controls"]').waitFor({ timeout: 120000 })
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    // Переключатель и вкладки — как на рабочих экранах: внутри их рабочего слоя (шрифт и общее кольцо фокуса).
    await page.evaluate(() => {
      for (const el of document.querySelectorAll('[data-case="segmented"], [data-case="tabs"]')) el.classList.add('ui-work')
    })
    // Цвет текста страницы меняется с переходом (body в index.css) — ждём его конца.
    if (theme === 'dark') await page.waitForFunction((color) => getComputedStyle(document.body).color === color, THEMES.dark.text)

    const menu = page.locator('.sh-action-menu')
    const trigger = (id) => page.locator(`[data-menu-open="${id}"]`)
    return {
      page, errors, menu, trigger,
      close: () => context.close().catch(() => {}),
      openMenu: async (id) => { await trigger(id).click(); await menu.waitFor() },
      gone: () => menu.waitFor({ state: 'detached', timeout: 5000 }),
      log: () => page.evaluate(() => window.__controlsLog || []),
      clearLog: () => page.evaluate(() => { window.__controlsLog = [] }),
      // Нажатие без мыши: щелчок мимо закрыл бы открытое меню.
      press: (selector) => page.evaluate((s) => document.querySelector(s).click(), selector),
      // Что в фокусе: имя кнопки меню, само меню или текст элемента.
      focused: () => page.evaluate(() => {
        const el = document.activeElement
        if (el?.dataset.menuOpen) return `trigger:${el.dataset.menuOpen}`
        if (el?.getAttribute('role') === 'menu') return 'menu'
        return el === document.body ? 'body' : el.textContent
      }),
    }
  }

  // Записывает каждый вызов focus() из кода: [роль, имя кнопки меню или тег; был ли preventScroll].
  const spyFocus = (page) => page.evaluate(() => {
    window.__focusCalls = []
    const original = HTMLElement.prototype.focus
    HTMLElement.prototype.focus = function focus(options) {
      window.__focusCalls.push([this.getAttribute('role') || this.dataset.menuOpen || this.tagName, options?.preventScroll === true])
      return original.call(this, options)
    }
  })
  const focusCalls = (page) => page.evaluate(() => window.__focusCalls.splice(0))

  // Счёт подписок на window и document (до загрузки страницы): живые — по функции и фазе, и журнал самих вызовов.
  const countListeners = () => {
    const live = new Map()
    window.__listenerCalls = []
    for (const [owner, target] of [['window', window], ['document', document]]) {
      for (const method of ['addEventListener', 'removeEventListener']) {
        const original = target[method].bind(target)
        target[method] = (type, fn, options) => {
          if (['keydown', 'mousedown', 'scroll', 'resize', 'focusin'].includes(type)) {
            const capture = typeof options === 'boolean' ? options : !!options?.capture
            const key = `${owner}:${type}${capture ? ':capture' : ''}`
            if (!live.has(key)) live.set(key, new Set())
            if (method === 'addEventListener') live.get(key).add(fn)
            else live.get(key).delete(fn)
            window.__listenerCalls.push(`${method === 'addEventListener' ? '+' : '-'}${key}`)
          }
          return original(type, fn, options)
        }
      }
    }
    window.__listeners = () => Object.fromEntries([...live].map(([key, set]) => [key, set.size]))
  }

  const css = (locator, names, pseudo = null) => locator.evaluate((el, [list, p]) => {
    const style = getComputedStyle(el, p)
    return Object.fromEntries(list.map((name) => [name, style[name]]))
  }, [names, pseudo])
  const rect = (locator) => locator.evaluate((el) => {
    const r = el.getBoundingClientRect()
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height }
  })
  const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) <= 0.6, `${message}: ${actual} вместо ${expected}`)
  const frames = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 50)))))

  describe('меню действий', () => {
    it('состав: в <body> с data-popup, ложные и пустые группы пропущены, подписанная группа названа, точки — заданного цвета', async () => {
      const { page, errors, menu, trigger, openMenu, close } = await open()
      try {
        await openMenu('middle')
        assert.equal(await trigger('middle').getAttribute('aria-expanded'), 'true')
        assert.equal(await menu.evaluate((el) => el.parentElement === document.body), true)
        assert.equal(await menu.getAttribute('data-popup'), '')
        assert.equal(await page.getByRole('menu', { name: 'Действия с записью' }).count(), 1)
        assert.equal(await menu.locator('.sh-action-menu__group').count(), 3)
        assert.ok(!/Пустая группа|Её не видно/.test(await menu.innerText()))
        const group = page.getByRole('group', { name: 'Переместить в колонку' })
        assert.equal(await group.getByRole('menuitem').count(), 3)
        assert.equal(await menu.getByRole('group').count(), 1, 'группа без подписи — не role=group')
        assert.equal(await menu.getByRole('menuitem').count(), 7)
        const work = menu.getByRole('menuitem', { name: 'В работе' })
        assert.equal(await work.isDisabled(), true)
        assert.equal(await work.getAttribute('aria-current'), 'true')
        assert.match(await work.getAttribute('class'), /\bis-current\b/)
        const dot = async (name) => (await css(menu.getByRole('menuitem', { name }), ['backgroundColor'], '::before')).backgroundColor
        assert.equal(await dot('Новые'), 'rgb(37, 99, 235)')
        assert.equal(await dot('Готово'), 'rgb(124, 58, 237)', 'var(--dcs) с классом, который его задаёт')
        assert.equal((await css(menu.getByRole('menuitem', { name: 'Изменить' }), ['content'], '::before')).content, 'none')
        assert.deepEqual(errors, [])
      } finally { await close() }
    })

    it('клавиатура: фокус на первом доступном (с preventScroll), стрелки по кругу мимо недоступных, Home и End вместо прокрутки страницы', async () => {
      const { page, errors, menu, openMenu, focused, close } = await open()
      try {
        await page.locator('[data-menu-open="middle"]').scrollIntoViewIfNeeded()
        const before = await page.evaluate(() => window.scrollY)
        // Слушатель старше меню видит те же события и потом показывает, отменено ли действие клавиши по умолчанию.
        await page.evaluate(() => {
          window.__keys = []
          window.addEventListener('keydown', (event) => window.__keys.push(event), true)
        })
        await spyFocus(page)
        await openMenu('middle')
        assert.equal(await focused(), 'Открыть запись')
        const opened = await focusCalls(page)
        assert.ok(opened.length > 0)
        assert.deepEqual(opened, opened.map(() => ['menuitem', true]))
        const walk = []
        for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'Home', 'End']) {
          await page.keyboard.press(key)
          walk.push(await focused())
        }
        assert.deepEqual(walk, ['Новые', 'Готово', 'Изменить', 'Удалить', 'Открыть запись', 'Удалить', 'Открыть запись', 'Удалить'])
        assert.deepEqual(await page.evaluate(() => window.__keys.map((event) => `${event.key}:${event.defaultPrevented}`)),
          ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'Home', 'End'].map((key) => `${key}:true`))
        assert.equal(await page.evaluate(() => window.scrollY), before)
        assert.equal(await menu.count(), 1)
        assert.deepEqual(errors, [])
      } finally { await close() }
    })

    it('все пункты недоступны — фокус на самом меню; Escape, Tab и Shift+Tab закрывают и возвращают фокус на кнопку', async () => {
      const { page, errors, menu, openMenu, gone, focused, close } = await open()
      try {
        await spyFocus(page)
        await openMenu('off')
        assert.equal(await focused(), 'menu')
        const opened = await focusCalls(page)
        assert.ok(opened.length > 0)
        assert.deepEqual(opened, opened.map(() => ['menu', true]))
        await page.keyboard.press('ArrowDown')
        await page.keyboard.press('End')
        assert.equal(await focused(), 'menu')
        assert.equal((await css(menu, ['outlineStyle'])).outlineStyle, 'solid')
        await page.keyboard.press('Escape')
        await gone()
        assert.equal(await focused(), 'trigger:off')
        assert.deepEqual(await focusCalls(page), [['off', true]], 'возврат на кнопку — без прокрутки к ней')
        for (const key of ['Escape', 'Tab', 'Shift+Tab']) {
          await openMenu('middle')
          await page.keyboard.press(key)
          await gone()
          assert.equal(await focused(), 'trigger:middle', key)
        }
        assert.deepEqual(errors, [])
      } finally { await close() }
    })

    it('окно под меню Escape не видит, в какой бы фазе ни слушало', async () => {
      const { page, errors, openMenu, gone, focused, press, log, clearLog, close } = await open()
      try {
        await press('[data-plain-open]')
        await openMenu('in-plain')
        await clearLog()
        await page.keyboard.press('Escape')
        await gone()
        assert.deepEqual(await log(), ['close'])
        assert.equal(await focused(), 'trigger:in-plain')
        // Меню закрыто — те же обработчики окна слышат Escape.
        await page.keyboard.press('Escape')
        assert.deepEqual((await log()).slice(1).sort(), ['escape:document', 'escape:document-capture', 'escape:window'])
        assert.deepEqual(errors, [])
      } finally { await close() }
    })

    it('над Dialog: Escape закрывает только меню, Tab возвращает на кнопку внутри окна', async () => {
      const { page, errors, menu, openMenu, gone, focused, press, close } = await open()
      try {
        await press('[data-menu-dialog]')
        const dialog = page.getByRole('dialog', { name: 'Окно под меню' })
        await openMenu('in-dialog')
        // Меню того же слоя, но позже в DOM — поверх окна.
        const item = menu.getByRole('menuitem', { name: 'Изменить' })
        assert.equal(await item.evaluate((el) => {
          const r = el.getBoundingClientRect()
          return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
        }), true)
        await page.keyboard.press('Escape')
        await gone()
        assert.equal(await dialog.count(), 1)
        assert.equal(await focused(), 'trigger:in-dialog')
        await openMenu('in-dialog')
        await page.keyboard.press('Tab')
        await gone()
        assert.equal(await dialog.count(), 1)
        assert.equal(await focused(), 'trigger:in-dialog')
        await page.keyboard.press('Escape')
        await dialog.waitFor({ state: 'detached' })
        assert.deepEqual(errors, [])
      } finally { await close() }
    })

    it('щелчок мимо закрывает, окно под меню в этот момент ещё видит метку; щелчок по кнопке — переключает', async () => {
      const { page, errors, trigger, openMenu, gone, press, log, clearLog, close } = await open()
      try {
        await press('[data-plain-open]')
        await openMenu('in-plain')
        await clearLog()
        await page.locator('[data-plain-outside]').click()
        await gone()
        assert.deepEqual(await log(), ['under:popup=true', 'close'])
        await openMenu('in-plain')
        await clearLog()
        await trigger('in-plain').click()
        await gone()
        assert.deepEqual(await log(), ['under:popup=true'], 'кнопка — не «мимо»: onClose меню не звало')
        assert.deepEqual(errors, [])
      } finally { await close() }
    })

    it('перерисовки хозяина с новым onClose: фокус на месте, шаг один, onClose — новый и один раз', async () => {
      const { page, errors, menu, openMenu, gone, focused, press, log, clearLog, close } = await open()
      try {
        await openMenu('middle')
        await page.keyboard.press('ArrowDown')
        for (let i = 0; i < 3; i++) await press('[data-menu-tick]')
        await page.locator('[data-case="menu"][data-tick="3"]').waitFor()
        assert.equal(await focused(), 'Новые', 'перерисовка не переставляет фокус на первый пункт')
        assert.match(await menu.innerText(), /Перенос сейчас недоступен/)
        await page.keyboard.press('ArrowDown')
        assert.equal(await focused(), 'Готово', 'ровно на один шаг')
        await clearLog()
        await page.mouse.click(1300, 5)
        await gone()
        assert.deepEqual(await log(), ['close'])
        await openMenu('middle')
        await press('[data-menu-tick]')
        await clearLog()
        await page.keyboard.press('Escape')
        await gone()
        assert.deepEqual(await log(), ['close'])
        assert.deepEqual(errors, [])
      } finally { await close() }
    })

    it('подписки: при перерисовках не переставляются, после закрытия любым способом не остаются', async () => {
      const { page, errors, menu, trigger, openMenu, gone, press, close } = await open({ init: countListeners })
      try {
        await page.locator('[data-menu-open="middle"]').evaluate((el) => el.scrollIntoView({ block: 'center' }))
        const live = () => page.evaluate(() => window.__listeners())
        const calls = () => page.evaluate(() => window.__listenerCalls.splice(0))
        const base = await live()
        const extra = async () => {
          const now = await live()
          return Object.fromEntries(Object.keys(now).map((key) => [key, now[key] - (base[key] || 0)]).filter(([, count]) => count))
        }
        const own = { 'document:mousedown': 1, 'document:focusin': 1, 'window:keydown:capture': 1, 'window:scroll:capture': 1, 'window:resize': 1 }
        const ways = {
          Escape: () => page.keyboard.press('Escape'),
          Tab: () => page.keyboard.press('Tab'),
          'щелчок мимо': () => page.mouse.click(1300, 5),
          выбор: () => menu.getByRole('menuitem', { name: 'Новые' }).click(),
          кнопка: () => trigger('middle').click(),
          'изменение размера': () => page.setViewportSize({ width: 1300, height: 800 }),
          прокрутка: async () => { await page.waitForTimeout(300); await page.evaluate(() => window.scrollBy(0, 30)) },
        }
        for (const [way, leave] of Object.entries(ways)) {
          await openMenu('middle')
          assert.deepEqual(await extra(), own, `${way}: открыто`)
          await calls()
          for (let i = 0; i < 3; i++) await press('[data-menu-tick]')
          await frames(page)
          assert.deepEqual(await calls(), [], `${way}: перерисовки`)
          await leave()
          await gone()
          assert.deepEqual(await extra(), {}, `${way}: закрыто`)
        }
        assert.deepEqual(errors, [])
      } finally { await close() }
    })

    it('окно, открывшееся поверх меню: меню закрывается, фокус не забирает, клавиши достаются окну', async () => {
      const { page, errors, menu, openMenu, gone, focused, press, log, clearLog, close } = await open()
      try {
        await openMenu('middle')
        await clearLog()
        await press('[data-menu-alert]')
        await gone()
        assert.deepEqual(await log(), ['close'])
        const field = page.getByRole('textbox', { name: 'Поле окна' })
        const caret = () => field.evaluate((el) => el.selectionStart)
        assert.equal(await field.evaluate((el) => el === document.activeElement), true)
        assert.equal(await caret(), 10)
        await page.keyboard.press('Home')
        assert.equal(await caret(), 0)
        await page.keyboard.press('Tab')
        assert.equal(await focused(), 'Понятно')
        await page.keyboard.press('Escape')
        assert.deepEqual(await log(), ['close', 'escape:alert'])
        assert.equal(await menu.count(), 0)
        assert.deepEqual(errors, [])
      } finally { await close() }
    })

    it('фокус уже в чужом месте, а меню ещё открыто: клавиши идут дальше нетронутыми', async () => {
      const { page, errors, menu, openMenu, focused, press, log, clearLog, close } = await open()
      try {
        // focusin до меню не доходит — остаётся только проверка в самом обработчике клавиш.
        await page.evaluate(() => window.addEventListener('focusin', (event) => event.stopPropagation(), true))
        await openMenu('middle')
        await clearLog()
        await press('[data-menu-alert]')
        const field = page.getByRole('textbox', { name: 'Поле окна' })
        await field.waitFor()
        assert.equal(await menu.count(), 1)
        const caret = () => field.evaluate((el) => el.selectionStart)
        await page.keyboard.press('Home')
        assert.equal(await caret(), 0)
        await page.keyboard.press('End')
        assert.equal(await caret(), 10)
        await page.keyboard.press('Tab')
        assert.equal(await focused(), 'Понятно')
        for (const key of ['ArrowDown', 'ArrowUp']) await page.keyboard.press(key)
        assert.equal(await focused(), 'Понятно')
        await page.keyboard.press('Escape')
        assert.deepEqual(await log(), ['escape:alert'])
        assert.equal(await menu.count(), 1)
        assert.deepEqual(errors, [])
      } finally { await close() }
    })

    it('фокус на кнопке меню или на странице — клавиши всё ещё у меню', async () => {
      const { page, errors, menu, trigger, openMenu, gone, focused, close } = await open()
      try {
        await openMenu('middle')
        await trigger('middle').evaluate((el) => el.focus())
        await frames(page)
        assert.equal(await menu.count(), 1, 'фокус на кнопке меню не закрывает')
        await page.keyboard.press('ArrowDown')
        assert.equal(await focused(), 'Открыть запись')
        await page.evaluate(() => document.activeElement.blur())
        assert.equal(await focused(), 'body')
        await page.keyboard.press('ArrowDown')
        assert.equal(await focused(), 'Открыть запись')
        await page.evaluate(() => document.activeElement.blur())
        await page.keyboard.press('Escape')
        await gone()
        assert.equal(await focused(), 'trigger:middle')
        assert.deepEqual(errors, [])
      } finally { await close() }
    })

    it('щелчок мимо фокус не переставляет: ни на кнопку меню, ни со щёлкнутого поля', async () => {
      const { page, errors, openMenu, gone, focused, log, clearLog, close } = await open()
      try {
        await spyFocus(page)
        await openMenu('middle')
        await focusCalls(page)
        await clearLog()
        await page.mouse.click(1300, 5)
        await gone()
        assert.equal(await focused(), 'body')
        assert.deepEqual(await focusCalls(page), [])
        await openMenu('middle')
        await focusCalls(page)
        await clearLog()
        const field = page.getByRole('textbox', { name: 'Поле рядом с меню' })
        await field.click()
        await gone()
        assert.equal(await field.evaluate((el) => el === document.activeElement), true)
        assert.deepEqual(await focusCalls(page), [])
        assert.deepEqual(await log(), ['close'])
        assert.deepEqual(errors, [])
      } finally { await close() }
    })

    it('пункт с returnFocus: false — фокус на кнопку не ставится и после выбора остаётся на странице; Escape возвращает его на кнопку', async () => {
      const { page, errors, menu, openMenu, gone, focused, log, clearLog, close } = await open()
      try {
        for (const way of ['мышь', 'Enter']) {
          await openMenu('focus')
          await clearLog()
          const item = menu.getByRole('menuitem', { name: 'Без возврата на кнопку' })
          if (way === 'мышь') await item.click()
          else await item.press('Enter')
          await gone()
          await frames(page)
          // К onSelect фокус ещё на пункте меню (у кнопки меню в журнале было бы её имя).
          assert.deepEqual(await log(), ['close', 'select:stay:focus=BUTTON'], way)
          assert.equal(await focused(), 'body', way)
        }
        await openMenu('focus')
        await page.keyboard.press('Escape')
        await gone()
        assert.equal(await focused(), 'trigger:focus')
        assert.deepEqual(errors, [])
      } finally { await close() }
    })

    it('действие само переводит фокус — onClose зовётся один раз, фокус остаётся у действия', async () => {
      const { page, errors, menu, openMenu, gone, log, clearLog, close } = await open()
      try {
        for (const [item, key, name] of [['В готовое поле', 'field', 'Поле рядом с меню'], ['С новым полем', 'fresh', 'Новое поле']]) {
          await openMenu('focus')
          await clearLog()
          await menu.getByRole('menuitem', { name: item }).click()
          await gone()
          await frames(page)
          assert.deepEqual(await log(), ['close', `select:${key}`], item)
          assert.equal(await page.getByRole('textbox', { name }).evaluate((el) => el === document.activeElement), true, item)
        }
        assert.deepEqual(errors, [])
      } finally { await close() }
    })

    it('прокрутка и изменение размера закрывают: фокус из меню — на кнопку без прокрутки к ней, чужой фокус не трогается', async () => {
      const { page, errors, trigger, openMenu, gone, focused, close } = await open()
      try {
        const center = () => trigger('middle').evaluate((el) => el.scrollIntoView({ block: 'center' }))
        const scrollAway = async () => {
          await page.waitForTimeout(300)
          return page.evaluate(() => { window.scrollBy(0, 600); return window.scrollY })
        }
        await center()
        await openMenu('middle')
        const away = await scrollAway()
        await gone()
        await frames(page)
        assert.equal(await focused(), 'trigger:middle')
        assert.equal(await page.evaluate(() => window.scrollY), away, 'страница не прыгнула обратно к кнопке')
        assert.ok((await rect(trigger('middle'))).bottom < 0, 'кнопка за краем окна')

        await center()
        await openMenu('middle')
        await page.setViewportSize({ width: 1300, height: 800 })
        await gone()
        assert.equal(await focused(), 'trigger:middle')

        for (const [way, leave] of [['прокрутка', scrollAway], ['размер', () => page.setViewportSize({ width: 1366, height: 800 })]]) {
          await center()
          await openMenu('middle')
          await page.evaluate(() => document.activeElement.blur())
          await leave()
          await gone()
          assert.equal(await focused(), 'body', way)
        }
        assert.deepEqual(errors, [])
      } finally { await close() }
    })

    it('длинное меню: колесо у его края не прокручивает страницу и не закрывает меню', async () => {
      const { page, errors, menu, trigger, openMenu, close } = await open({ viewport: { width: 1366, height: 400 } })
      try {
        await trigger('long').evaluate((el) => el.scrollIntoView({ block: 'center' }))
        await openMenu('long')
        assert.deepEqual(await css(menu, ['overscrollBehaviorY', 'maxHeight']), { overscrollBehaviorY: 'contain', maxHeight: '384px' })
        await page.waitForTimeout(300)
        const before = await page.evaluate(() => window.scrollY)
        const box = await rect(menu)
        await page.mouse.move(box.left + box.width / 2, box.top + box.height / 2)
        for (const [edge, delta] of [['низ', 400], ['верх', -400]]) {
          await menu.evaluate((el, down) => { el.scrollTop = down ? el.scrollHeight : 0 }, delta > 0)
          await frames(page)
          await page.mouse.wheel(0, delta)
          await page.waitForTimeout(400)
          assert.equal(await page.evaluate(() => window.scrollY), before, edge)
          assert.equal(await menu.count(), 1, edge)
        }
        assert.deepEqual(errors, [])
      } finally { await close() }
    })

    it('выбор пункта: закрыть, вернуть фокус на кнопку, затем onSelect — мышью и Enter', async () => {
      const { page, errors, menu, openMenu, gone, focused, log, clearLog, close } = await open()
      try {
        await openMenu('middle')
        await clearLog()
        await menu.getByRole('menuitem', { name: 'Новые' }).click()
        await gone()
        assert.deepEqual(await log(), ['close', 'select:new:focus=middle'])
        await openMenu('middle')
        await clearLog()
        await page.keyboard.press('Enter')
        await gone()
        await frames(page)
        assert.equal(await menu.count(), 0, 'Enter не нажимает кнопку, получившую фокус')
        assert.deepEqual(await log(), ['close', 'select:open:focus=middle'])
        assert.equal(await focused(), 'trigger:middle')
        assert.deepEqual(errors, [])
      } finally { await close() }
    })

    it('кнопки уже нет — выбор и Escape проходят без ошибки', async () => {
      const { page, errors, menu, trigger, openMenu, gone, press, log, clearLog, close } = await open()
      try {
        // onSelect сам убирает кнопку.
        await openMenu('drop')
        await menu.getByRole('menuitem', { name: 'Убрать кнопку' }).click()
        await gone()
        assert.equal(await trigger('drop').count(), 0)
        // Кнопка исчезла, пока меню открыто: место прежнее, меню работает.
        for (const way of ['select', 'escape']) {
          await press('[data-menu-reset]')
          await openMenu('middle')
          const at = await rect(menu)
          await press('[data-menu-drop]')
          await press('[data-menu-tick]')
          await trigger('middle').waitFor({ state: 'detached' })
          assert.deepEqual([(await rect(menu)).top, (await rect(menu)).left], [at.top, at.left])
          await clearLog()
          if (way === 'select') await menu.getByRole('menuitem', { name: 'Новые' }).click()
          else await page.keyboard.press('Escape')
          await gone()
          assert.equal((await log())[0], 'close')
          assert.equal((await log()).length, way === 'select' ? 2 : 1)
        }
        assert.deepEqual(errors, [])
      } finally { await close() }
    })

    it('прокрутка мимо меню закрывает (не в первые 250 мс), внутри меню — нет; изменение размера окна закрывает', async () => {
      const { page, errors, menu, openMenu, gone, close } = await open({ viewport: { width: 1366, height: 500 } })
      try {
        // Сразу после открытия: открытие и прокрутка — в одном вызове, чтобы уложиться в 250 мс.
        await page.locator('[data-scroll-box]').scrollIntoViewIfNeeded()
        await page.evaluate(() => new Promise((resolve) => {
          document.querySelector('[data-menu-open="boxed"]').click()
          requestAnimationFrame(() => {
            document.querySelector('[data-scroll-box]').scrollTop = 5
            requestAnimationFrame(() => setTimeout(resolve, 30))
          })
        }))
        assert.equal(await menu.count(), 1, 'прокрутка от самого щелчка меню не закрывает')
        await page.waitForTimeout(300)
        await page.locator('[data-scroll-box]').evaluate((el) => { el.scrollTop = 20 })
        await gone()

        await openMenu('long')
        await page.waitForTimeout(300)
        await menu.evaluate((el) => { el.scrollTop = 100 })
        await frames(page)
        assert.equal(await menu.count(), 1, 'своя прокрутка')
        await page.evaluate(() => window.scrollBy(0, 40))
        await gone()

        await openMenu('middle')
        await page.setViewportSize({ width: 1300, height: 500 })
        await gone()
        assert.deepEqual(errors, [])
      } finally { await close() }
    })

    for (const viewport of [DESKTOP, PHONE]) {
      it(`${viewport.width}: место — под кнопкой или над ней, не ближе 8px к краям окна`, async () => {
        const { page, errors, menu, trigger, openMenu, gone, press, close } = await open({ viewport })
        try {
          const measure = async (id) => {
            await openMenu(id)
            const result = { menu: await rect(menu), button: await rect(trigger(id)), inner: await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight })) }
            const { menu: m, inner } = result
            assert.ok(m.left >= 7.4 && m.top >= 7.4 && m.right <= inner.width - 7.4 && m.bottom <= inner.height - 7.4, `${id}: ${JSON.stringify(result)}`)
            await page.keyboard.press('Escape')
            await gone()
            return result
          }
          // Под кнопкой, правые края вровень.
          // На широком экране — кнопка в окне по центру; на телефоне — кнопка с меню уже самой кнопки от левого края.
          if (viewport === DESKTOP) await press('[data-menu-dialog]')
          const below = await measure(viewport === DESKTOP ? 'in-dialog' : 'sm')
          near(below.menu.top, below.button.bottom + 4, 'под кнопкой')
          if (viewport === DESKTOP) near(below.menu.right, below.button.right, 'правые края')
          if (viewport === DESKTOP) await page.keyboard.press('Escape')
          // Левый край: кнопка у левого края, меню шире неё.
          await page.locator('[data-menu-open="middle"]').evaluate((el) => el.scrollIntoView({ block: 'center' }))
          near((await measure('middle')).menu.left, 8, 'левый край')

          await press('[data-fixed-toggle]')
          const right = await measure('fixed-right')
          assert.ok(right.button.right > right.inner.width - 8)
          near(right.menu.right, right.inner.width - 8, 'правый край')
          for (const id of ['fixed-bottom', 'fixed-corner']) {
            const at = await measure(id)
            near(at.menu.bottom, at.button.top - 4, `${id}: над кнопкой`)
          }
          // Высота меняется, пока меню открыто над кнопкой, — место пересчитывается.
          await openMenu('fixed-bottom')
          const short = await rect(menu)
          await press('[data-menu-tick]')
          await menu.locator('.sh-action-menu__note').waitFor()
          const tall = await rect(menu)
          assert.ok(tall.height > short.height)
          near(tall.bottom, (await rect(trigger('fixed-bottom'))).top - 4, 'после перерисовки')
          assert.deepEqual(errors, [])
        } finally { await close() }
      })
    }

    it('длиннее окна — прокручивается внутри, End доводит до последнего пункта', async () => {
      const { page, errors, menu, openMenu, focused, close } = await open({ viewport: { width: 1366, height: 400 } })
      try {
        await openMenu('long')
        const box = await rect(menu)
        near(box.height, 400 - 16, 'высота')
        near(box.top, 8, 'верх')
        assert.equal(await menu.evaluate((el) => el.scrollHeight > el.clientHeight), true)
        assert.equal(await focused(), 'Пункт 2')
        await page.keyboard.press('End')
        assert.equal(await focused(), 'Пункт 39')
        const last = await rect(menu.getByRole('menuitem', { name: 'Пункт 39', exact: true }))
        assert.ok(last.top >= box.top && last.bottom <= box.bottom, JSON.stringify({ last, box }))
        assert.equal(await menu.count(), 1)
        assert.deepEqual(errors, [])
      } finally { await close() }
    })

    for (const [theme, color] of Object.entries(THEMES)) {
      for (const viewport of [DESKTOP, PHONE]) {
        it(`вид md и sm: ${theme}, ${viewport.width}`, async () => {
          const { page, errors, menu, openMenu, gone, close } = await open({ theme, viewport })
          try {
            await openMenu('middle')
            const box = await css(menu, ['position', 'zIndex', 'width', 'paddingTop', 'paddingLeft', 'borderTopWidth', 'borderTopColor',
              'borderTopLeftRadius', 'backgroundColor', 'boxShadow', 'fontSize', 'lineHeight', 'color'])
            assert.deepEqual(box, {
              position: 'fixed', zIndex: '1300', width: '280px', paddingTop: '4px', paddingLeft: '4px', borderTopWidth: '1px',
              borderTopColor: color.line, borderTopLeftRadius: '8px', backgroundColor: color.surface,
              boxShadow: 'rgba(15, 23, 42, 0.18) 0px 10px 30px 0px', fontSize: '14px', lineHeight: '20px', color: color.text,
            })
            assert.match((await css(menu, ['fontFamily'])).fontFamily, /^"?Inter OSP/)
            const groups = menu.locator('.sh-action-menu__group')
            const edges = ['paddingTop', 'paddingBottom', 'borderTopWidth', 'borderTopColor']
            assert.equal((await css(groups.nth(0), edges)).borderTopWidth, '0px')
            assert.equal((await css(groups.nth(0), edges)).paddingBottom, '0px')
            assert.deepEqual(await css(groups.nth(1), edges), { paddingTop: '4px', paddingBottom: '4px', borderTopWidth: '1px', borderTopColor: color.line })
            assert.deepEqual(await css(menu.locator('.sh-action-menu__caption'), ['fontSize', 'lineHeight', 'color', 'paddingTop', 'paddingLeft']),
              { fontSize: '12px', lineHeight: '20px', color: color.tertiary, paddingTop: '4px', paddingLeft: '8px' })

            const names = ['display', 'columnGap', 'paddingTop', 'paddingLeft', 'borderTopWidth', 'borderTopLeftRadius', 'fontSize', 'lineHeight', 'color', 'textAlign', 'height']
            const item = (name) => menu.getByRole('menuitem', { name })
            const plain = { display: 'flex', columnGap: '8px', paddingTop: '6px', paddingLeft: '8px', borderTopWidth: '0px', borderTopLeftRadius: '6px', fontSize: '14px', lineHeight: '20px', color: color.text, textAlign: 'left', height: '32px' }
            assert.deepEqual(await css(item('Изменить'), names), plain)
            assert.deepEqual(await css(item('Новые'), names), { ...plain, fontSize: '13px', lineHeight: '18px', height: '30px' })
            assert.deepEqual(await css(item('Новые'), ['width', 'height', 'borderTopLeftRadius'], '::before'), { width: '8px', height: '8px', borderTopLeftRadius: '50%' })
            assert.equal((await css(item('Удалить'), ['color'])).color, color.danger)
            assert.equal((await css(item('Удалить').locator('svg'), ['color'])).color, color.danger)
            assert.equal((await css(item('Изменить').locator('svg'), ['color'])).color, color.tertiary)
            assert.deepEqual(await css(item('В работе'), ['color', 'cursor']), { color: color.tertiary, cursor: 'default' })

            // Фокус с клавиатуры и наведение.
            await page.keyboard.press('ArrowDown')
            assert.deepEqual(await css(item('Новые'), ['outlineStyle', 'outlineWidth', 'outlineColor', 'outlineOffset']),
              { outlineStyle: 'solid', outlineWidth: '2px', outlineColor: color.primary, outlineOffset: '-2px' })
            await item('Изменить').hover()
            assert.equal((await css(item('Изменить'), ['backgroundColor'])).backgroundColor, color.hover)
            await item('В работе').hover()
            assert.equal((await css(item('В работе'), ['backgroundColor'])).backgroundColor, 'rgba(0, 0, 0, 0)')
            await page.keyboard.press('Escape')
            await gone()

            await openMenu('sm')
            assert.deepEqual(await css(menu, ['width', 'paddingTop', 'borderTopWidth', 'borderTopColor', 'borderTopLeftRadius', 'backgroundColor', 'boxShadow', 'fontSize', 'zIndex']), {
              width: '176px', paddingTop: '4px', borderTopWidth: '1px', borderTopColor: color.line, borderTopLeftRadius: '8px',
              backgroundColor: color.surface, boxShadow: 'rgba(15, 23, 42, 0.16) 0px 4px 16px 0px', fontSize: '13px', zIndex: '1300',
            })
            assert.match((await css(menu, ['fontFamily'])).fontFamily, /^"?Golos Text/)
            assert.deepEqual(await css(menu.locator('.sh-action-menu__caption'), ['fontSize', 'lineHeight', 'color', 'paddingTop', 'paddingBottom', 'paddingLeft', 'whiteSpace', 'textOverflow', 'height']),
              { fontSize: '12px', lineHeight: '16px', color: color.tertiary, paddingTop: '4px', paddingBottom: '6px', paddingLeft: '8px', whiteSpace: 'nowrap', textOverflow: 'ellipsis', height: '26px' })
            const calc = item('Расчёт')
            assert.deepEqual(await css(calc, ['borderTopLeftRadius', 'paddingTop', 'paddingLeft', 'fontSize', 'lineHeight', 'height', 'width']),
              { borderTopLeftRadius: '4px', paddingTop: '6px', paddingLeft: '8px', fontSize: '13px', lineHeight: '19.5px', height: '31.5px', width: '166px' })
            await page.keyboard.press('ArrowDown')
            assert.deepEqual(await css(calc, ['outlineStyle', 'outlineWidth', 'outlineColor', 'outlineOffset']),
              { outlineStyle: 'solid', outlineWidth: '2px', outlineColor: color.link, outlineOffset: '1px' })
            await calc.hover()
            assert.equal((await css(calc, ['backgroundColor'])).backgroundColor, color.tertiaryBg)
            assert.deepEqual(errors, [])
          } finally { await close() }
        })
      }
    }

    it('палец: пункты узкого меню — 2.5rem, широкого — прежние', async () => {
      const { page, errors, menu, openMenu, gone, close } = await open({ viewport: PHONE, touch: true })
      try {
        assert.equal(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), true)
        await openMenu('sm')
        assert.equal((await rect(menu.getByRole('menuitem', { name: 'Расчёт' }))).height, 40)
        await page.keyboard.press('Escape')
        await gone()
        await openMenu('middle')
        assert.equal((await rect(menu.getByRole('menuitem', { name: 'Изменить' }))).height, 32)
        assert.deepEqual(errors, [])
      } finally { await close() }
    })
  })

  describe('переключатель', () => {
    const at = (page, name) => page.locator(`[data-segmented="${name}"] .sh-segmented`)

    it('группа с именем, aria-pressed и title; нажатие на выбранное тоже зовёт onChange; работает с клавиатуры', async () => {
      const { page, errors, log, close } = await open()
      try {
        const view = page.getByRole('group', { name: 'Вид', exact: true })
        const board = view.getByRole('button', { name: 'Доска' })
        const list = view.getByRole('button', { name: 'Реестр' })
        assert.equal(await list.getAttribute('title'), 'Все записи таблицей')
        assert.equal(await board.getAttribute('title'), null)
        const pressed = async () => [await board.getAttribute('aria-pressed'), await list.getAttribute('aria-pressed')]
        assert.deepEqual(await pressed(), ['true', 'false'])
        await board.click()
        assert.deepEqual(await log(), ['segmented:view:board'])
        assert.deepEqual(await pressed(), ['true', 'false'])
        await list.click()
        assert.deepEqual(await log(), ['segmented:view:board', 'segmented:view:list'])
        assert.deepEqual(await pressed(), ['false', 'true'])
        await board.press('Enter')
        await board.press('Space')
        assert.deepEqual(await log(), ['segmented:view:board', 'segmented:view:list', 'segmented:view:board', 'segmented:view:board'])
        assert.equal(await page.getByRole('group', { name: 'Колонки:', exact: true }).count(), 1)
        assert.match(await at(page, 'sm').getAttribute('class'), /\bstand-outer\b/)
        assert.deepEqual(errors, [])
      } finally { await close() }
    })

    for (const [theme, color] of Object.entries(THEMES)) {
      for (const viewport of [DESKTOP, PHONE]) {
        it(`вид md, sm и во всю ширину; кольцо фокуса внутри: ${theme}, ${viewport.width}`, async () => {
          const { page, errors, close } = await open({ theme, viewport })
          try {
            const frame = ['display', 'height', 'borderTopWidth', 'borderTopColor', 'borderTopLeftRadius', 'overflowX']
            const button = ['paddingTop', 'paddingLeft', 'fontSize', 'fontWeight', 'color', 'backgroundColor', 'borderTopWidth', 'borderLeftWidth', 'cursor']
            const mix = await page.evaluate(({ primaryHex, surfaceHex }) => {
              const probe = document.body.appendChild(document.createElement('div'))
              probe.style.background = `color-mix(in srgb, ${primaryHex} 14%, ${surfaceHex})`
              const value = getComputedStyle(probe).backgroundColor
              probe.remove()
              return value
            }, color)

            const md = at(page, 'md')
            assert.deepEqual(await css(md, frame), { display: 'inline-flex', height: '34px', borderTopWidth: '1px', borderTopColor: color.line, borderTopLeftRadius: '6px', overflowX: 'hidden' })
            const [first, second] = [md.locator('button').nth(0), md.locator('button').nth(1)]
            await page.mouse.move(0, 0)
            const idle = { paddingTop: '0px', paddingLeft: '14px', fontSize: '14px', fontWeight: '500', color: color.secondary, backgroundColor: color.surface, borderTopWidth: '0px', borderLeftWidth: '1px', cursor: 'pointer' }
            assert.deepEqual(await css(second, button), idle)
            assert.deepEqual(await css(first, button), { ...idle, color: color.text, backgroundColor: mix, borderLeftWidth: '0px' })
            assert.equal((await css(second, ['borderLeftColor'])).borderLeftColor, color.line)
            assert.equal((await rect(first)).height, 32)
            await second.hover()
            assert.deepEqual(await css(second, ['color', 'backgroundColor']), { color: color.text, backgroundColor: color.hover })
            await first.hover()
            assert.equal((await css(first, ['backgroundColor'])).backgroundColor, mix, 'наведение не перекрашивает выбранное')

            const sm = at(page, 'sm')
            assert.equal((await css(sm, ['height'])).height, '30px', 'высота — из --ui-control-h места')
            assert.deepEqual(await css(sm.locator('button').nth(1), ['paddingLeft', 'fontSize', 'fontWeight']), { paddingLeft: '10px', fontSize: '13px', fontWeight: '500' })

            const wide = at(page, 'stretch')
            assert.deepEqual(await css(wide, ['display', 'width', 'height']), { display: 'flex', width: '320px', height: '38px' })
            const widths = await wide.locator('button').evaluateAll((list) => list.map((el) => el.getBoundingClientRect().width))
            assert.equal(widths.length, 3)
            assert.ok(Math.max(...widths) - Math.min(...widths) <= 1.1, `равные части: ${widths}`)
            near(widths.reduce((sum, width) => sum + width, 0), 318, 'вся ширина')
            assert.equal((await css(wide.locator('button').nth(0), ['paddingLeft'])).paddingLeft, '4px')

            // С клавиатуры: кольцо — внутри кнопки, рамка с overflow: hidden его не срезает.
            await first.focus()
            await page.keyboard.press('Tab')
            assert.equal(await second.evaluate((el) => el === document.activeElement), true)
            assert.deepEqual(await css(second, ['outlineStyle', 'outlineWidth', 'outlineColor', 'outlineOffset']),
              { outlineStyle: 'solid', outlineWidth: '2px', outlineColor: color.primary, outlineOffset: '-2px' })
            assert.deepEqual(errors, [])
          } finally { await close() }
        })
      }
    }
  })

  describe('вкладки', () => {
    const at = (page, name) => {
      const root = page.locator(`[data-tabs="${name}"]`)
      return { root, bar: root.locator('.sh-tabs__bar'), list: root.getByRole('tablist'), tab: (label) => root.getByRole('tab', { name: label }) }
    }
    const current = (page) => page.evaluate(() => document.activeElement.textContent)

    it('в tablist только вкладки; aria-selected, aria-controls у выбранной и mounted; панели подписаны вкладками', async () => {
      const { page, errors, log, close } = await open()
      try {
        const { root, list, tab } = at(page, 'aside')
        assert.equal(await list.getAttribute('aria-label'), 'Разделы aside')
        assert.equal(await list.locator(':scope > *').count(), 2)
        assert.equal(await list.locator(':scope > [role="tab"]').count(), 2)
        assert.equal(await list.locator('[data-aside]').count(), 0)
        assert.equal(await root.locator('.sh-tabs__aside [data-aside]').count(), 1)
        assert.equal(await at(page, 'pair').root.locator('.sh-tabs__aside').count(), 0)
        assert.match(await root.locator('.sh-tabs').getAttribute('class'), /\bstand-bar\b/)

        const state = () => list.getByRole('tab').evaluateAll((tabs) => tabs.map((el) => [el.id, el.getAttribute('aria-selected'), el.getAttribute('aria-controls')]))
        assert.deepEqual(await state(), [['stand-aside-general-tab', 'true', 'stand-aside-general'], ['stand-aside-history-tab', 'false', null]])
        assert.equal(await page.getByRole('tabpanel', { name: 'Общая' }).count(), 4, 'по открытой панели у каждого из четырёх рядов')
        await tab('История').click()
        assert.deepEqual(await state(), [['stand-aside-general-tab', 'false', 'stand-aside-general'], ['stand-aside-history-tab', 'true', 'stand-aside-history']])
        assert.equal(await root.locator('#stand-aside-general').getAttribute('aria-labelledby'), 'stand-aside-general-tab')
        assert.equal(await root.locator('#stand-aside-general').isHidden(), true)
        assert.equal(await root.locator('#stand-aside-history').isVisible(), true)
        // Повторное нажатие на выбранную тоже доходит до хозяина.
        await tab('История').click()
        assert.deepEqual(await log(), ['tabs:aside:history', 'tabs:aside:history'])
        assert.deepEqual(errors, [])
      } finally { await close() }
    })

    it('стрелки по кругу, Home и End, выбранная получает фокус; все вкладки — в порядке Tab; Alt+стрелка не занята', async () => {
      const { page, errors, close } = await open()
      try {
        const { list, tab } = at(page, 'narrow')
        await tab('Общая').focus()
        const walk = []
        for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowLeft', 'ArrowRight', 'End', 'Home']) {
          await page.keyboard.press(key)
          walk.push(`${await current(page)}|${await list.locator('[aria-selected="true"]').innerText()}`)
        }
        assert.deepEqual(walk, ['Документы', 'Общая', 'История', 'Общая', 'История', 'Общая'].map((name) => `${name}|${name}`))
        await page.keyboard.press('Tab')
        assert.equal(await current(page), 'Документы')
        assert.equal(await list.locator('[aria-selected="true"]').innerText(), 'Общая', 'Tab не выбирает')
        // Стрелка идёт от вкладки в фокусе.
        await page.keyboard.press('ArrowRight')
        assert.equal(await current(page), 'Обсуждение')
        assert.equal(await list.getByRole('tab').evaluateAll((tabs) => tabs.every((el) => el.tabIndex === 0)), true)
        const prevented = await tab('Обсуждение').evaluate((el) => !el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true })))
        assert.equal(prevented, false)
        assert.equal(await list.locator('[aria-selected="true"]').innerText(), 'Обсуждение')
        assert.deepEqual(errors, [])
      } finally { await close() }
    })

    it('390: одна строка с прокруткой без видимой полосы; с клавиатуры вкладка въезжает в вид вместе с кольцом фокуса', async () => {
      const { page, errors, close } = await open({ viewport: PHONE })
      try {
        const { root, bar, tab } = at(page, 'narrow')
        const metrics = () => bar.evaluate((el) => ({
          scrollX: el.scrollWidth - el.clientWidth, scrollY: el.scrollHeight - el.clientHeight,
          scrollbar: el.offsetHeight - el.clientHeight, left: el.scrollLeft,
        }))
        const start = await metrics()
        assert.ok(start.scrollX > 100, `прокрутка вбок: ${start.scrollX}`)
        assert.deepEqual([start.scrollY, start.scrollbar, start.left], [0, 0, 0])
        assert.deepEqual(await css(bar, ['overflowX', 'scrollbarWidth', 'paddingLeft']), { overflowX: 'auto', scrollbarWidth: 'none', paddingLeft: '12px' })
        const heights = await root.getByRole('tab').evaluateAll((tabs) => tabs.map((el) => el.getBoundingClientRect().height))
        assert.deepEqual(heights, heights.map(() => 38), 'подписи не переносятся')
        assert.equal((await rect(root.locator('.sh-tabs'))).height, 38, 'высота строки прежняя')

        // Кольцо: outline 2px с отступом 2px — все четыре стороны внутри прокручиваемой полосы.
        const ringInside = async (label) => {
          const ring = await css(tab(label), ['outlineStyle', 'outlineWidth', 'outlineOffset'])
          assert.deepEqual(ring, { outlineStyle: 'solid', outlineWidth: '2px', outlineOffset: '2px' }, label)
          const [t, b] = [await rect(tab(label)), await rect(bar)]
          assert.ok(t.left - 4 >= b.left - 0.5 && t.right + 4 <= b.right + 0.5 && t.top - 4 >= b.top - 0.5 && t.bottom + 4 <= b.bottom + 0.5,
            `${label}: кольцо срезано ${JSON.stringify({ tab: t, bar: b })}`)
        }
        await tab('Общая').focus()
        for (const [key, label] of [['ArrowRight', 'Документы'], ['ArrowRight', 'Обсуждение'], ['ArrowRight', 'Согласование'], ['End', 'История'], ['ArrowLeft', 'Замечания'], ['ArrowLeft', 'Расчёты'], ['ArrowLeft', 'Согласование'], ['Home', 'Общая']]) {
          await page.keyboard.press(key)
          assert.equal(await current(page), label)
          await ringInside(label)
          assert.equal((await metrics()).scrollY, 0)
        }
        assert.equal((await metrics()).left, 0)
        assert.equal(await page.evaluate(() => window.scrollX), 0, 'вбок едет полоса, а не страница')
        assert.deepEqual(errors, [])
      } finally { await close() }
    })

    for (const [theme, color] of Object.entries(THEMES)) {
      for (const viewport of [DESKTOP, PHONE]) {
        it(`вид и размеры: ${theme}, ${viewport.width}`, async () => {
          const { page, errors, close } = await open({ theme, viewport })
          try {
            const phone = viewport === PHONE
            const { root, bar, list, tab } = at(page, 'pair')
            const frame = root.locator('.sh-tabs')
            assert.deepEqual(await css(frame, ['borderBottomWidth', 'borderBottomColor', 'flexShrink', 'height']),
              { borderBottomWidth: '1px', borderBottomColor: color.line, flexShrink: '0', height: '38px' })
            assert.deepEqual(await css(bar, ['display', 'paddingLeft', 'paddingRight', 'overflowX']),
              { display: 'flex', paddingLeft: phone ? '12px' : '20px', paddingRight: phone ? '12px' : '20px', overflowX: phone ? 'auto' : 'visible' })
            assert.equal((await css(list, ['columnGap'])).columnGap, '4px')
            const names = ['paddingTop', 'paddingLeft', 'marginBottom', 'borderTopWidth', 'borderBottomWidth', 'borderBottomColor', 'backgroundColor',
              'color', 'fontSize', 'lineHeight', 'fontWeight', 'cursor', 'height']
            const idle = {
              paddingTop: '8px', paddingLeft: '12px', marginBottom: '-1px', borderTopWidth: '0px', borderBottomWidth: '2px',
              borderBottomColor: 'rgba(0, 0, 0, 0)', backgroundColor: 'rgba(0, 0, 0, 0)', color: color.secondary, fontSize: '14px',
              lineHeight: '20px', fontWeight: '500', cursor: 'pointer', height: '38px',
            }
            await page.mouse.move(0, 0)
            assert.deepEqual(await css(tab('История'), names), idle)
            assert.deepEqual(await css(tab('Общая'), names), { ...idle, borderBottomColor: color.primary, color: color.text, fontWeight: '600' })
            // Черта выбранной лежит поверх нижней линии строки.
            near((await rect(tab('Общая'))).bottom, (await rect(frame)).bottom, 'черта на линии')
            await tab('История').hover()
            assert.equal((await css(tab('История'), ['color'])).color, color.text)
            await tab('Общая').focus()
            await page.keyboard.press('Tab')
            assert.deepEqual(await css(tab('История'), ['outlineStyle', 'outlineWidth', 'outlineColor', 'outlineOffset']),
              { outlineStyle: 'solid', outlineWidth: '2px', outlineColor: color.primary, outlineOffset: '2px' })

            // Слот справа: у правого края, вкладки прижаты к низу строки.
            const aside = at(page, 'aside')
            const [slot, strip, tabs, first] = [await rect(aside.root.locator('.sh-tabs__aside')), await rect(aside.bar), await rect(aside.list), await rect(aside.tab('Общая'))]
            near(slot.right, strip.right - (phone ? 12 : 20), 'слот у края')
            near(first.bottom, (await rect(aside.root.locator('.sh-tabs'))).bottom, 'вкладки у нижней линии')
            assert.ok(slot.left >= tabs.right + 11.4, 'между вкладками и слотом — не меньше 0.75rem')
            // Высота под палец — переменной хозяина.
            assert.equal((await rect(at(page, 'tall').tab('Общая'))).height, 40)
            assert.deepEqual(errors, [])
          } finally { await close() }
        })
      }
    }
  })
})
