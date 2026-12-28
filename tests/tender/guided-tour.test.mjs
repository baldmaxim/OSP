// Подсказки по шагам GuidedTour (src/shared/ui/guided-tour). Первая часть — место карточки (placeCard), без браузера.
// Вторая — Chromium и стенд tests/tender/ui, страница /__shared-ui (блок data-stand-block="guided-tour" в shared-ui-stand.jsx):
// что закрыто на время показа, замена и пропажа места, окно поверх, клавиши, фокус, телефон.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import { placeCard } from '../../src/shared/ui/guided-tour/placeCard.js'

describe('GuidedTour: место карточки (placeCard)', () => {
  const view = { w: 1200, h: 800 }
  const card = { w: 320, h: 160 }
  const at = (hole, order) => placeCard(hole, card, view, order)
  const inWindow = ({ x, y }) => x >= 12 && y >= 12 && x + card.w <= view.w - 12 && y + card.h <= view.h - 12
  const middle = { x: 500, y: 300, w: 200, h: 60 }

  it('Т-А1: стороны — по порядку: под местом, над ним, слева, справа; свой порядок шага важнее', () => {
    const below = at(middle)
    assert.deepEqual([below.side, below.y], ['below', 374])
    const above = at({ x: 500, y: 700, w: 200, h: 60 })
    assert.deepEqual([above.side, above.y], ['above', 526])
    const left = at({ x: 500, y: 20, w: 200, h: 760 })
    assert.deepEqual([left.side, left.x], ['left', 166])
    const right = at({ x: 20, y: 20, w: 200, h: 760 })
    assert.deepEqual([right.side, right.x], ['right', 234])
    assert.equal(at(middle, ['right', 'below']).side, 'right')
    assert.equal(at(middle, ['above', 'below']).side, 'above')
    for (const spot of [below, above, left, right]) assert.ok(inWindow(spot), JSON.stringify(spot))
  })

  it('Т-А1: у краёв окна карточка не выходит за него, стрелка остаётся в пределах карточки', () => {
    const atRight = at({ x: 1180, y: 300, w: 16, h: 40 }, ['below'])
    assert.deepEqual([atRight.side, atRight.x, atRight.arrow], ['below', 868, 304])
    const atLeft = at({ x: 0, y: 300, w: 16, h: 40 }, ['below'])
    assert.deepEqual([atLeft.side, atLeft.x, atLeft.arrow], ['below', 12, 16])
    const atTop = at({ x: 500, y: 0, w: 200, h: 20 }, ['right'])
    assert.deepEqual([atTop.side, atTop.y, atTop.arrow], ['right', 12, 16])
    for (const spot of [atRight, atLeft, atTop]) assert.ok(inWindow(spot), JSON.stringify(spot))
  })

  it('Т-А1: не помещается ни с одной стороны — внутри рамки, в окне и без стрелки', () => {
    const spot = at({ x: 0, y: 0, w: 1200, h: 800 })
    assert.deepEqual([spot.side, spot.arrow], ['inside', 0])
    assert.ok(inWindow(spot), JSON.stringify(spot))
  })
})

const launch = browserLaunchOptions()
const PHONE = { width: 390, height: 844 }

describe('GuidedTour на стенде /__shared-ui', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  async function open({ viewport = { width: 1100, height: 900 } } = {}) {
    // Без плавной прокрутки: место сразу там, где его меряют.
    const context = await browser.newContext({ locale: 'ru-RU', viewport, reducedMotion: 'reduce' })
    // Ожидание состояния внутри страницы: шаги «убрал → увидел → вернул» идут без задержек на обмен с тестом.
    await context.addInitScript(() => {
      window.__until = (check) => new Promise((done, fail) => {
        const end = performance.now() + 5000
        const tick = () => {
          if (check()) done()
          else if (performance.now() > end) fail(new Error(`не дождались: ${check}`))
          else requestAnimationFrame(tick)
        }
        tick()
      })
    })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()) })
    await page.goto(`${stand.url}?route=/__shared-ui`)
    await page.locator('[data-stand-block="guided-tour"]').waitFor({ timeout: 120000 })
    return { page, errors, close: () => context.close().catch(() => {}) }
  }

  const card = (page) => page.locator('.sh-tour__card')
  const counter = (page) => page.locator('.sh-tour__count').innerText()
  const atStep = (page, key) => page.locator(`.sh-tour__card[data-step="${key}"]`).waitFor({ timeout: 5000 })
  const start = async (page, kind = 'area') => {
    await page.locator(`[data-tour-start="${kind}"]`).click()
    await atStep(page, 'first')
  }
  const press = (page, selector) => page.locator(selector).dispatchEvent('click') // кнопки управления стенда могут быть закрыты показом
  const main = (page) => page.locator('.sh-tour__btn.is-main').click({ timeout: 5000 })
  const toSecond = async (page) => { await main(page); await atStep(page, 'second') }
  // Два кадра: перемены на странице разобраны наблюдателем показа.
  const frames = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  const sleep = (page, ms) => page.waitForTimeout(ms) // только там, где проверяется сама секунда ожидания
  const closedOff = (page, selector) => page.evaluate((s) => !!document.querySelector(s).closest('[inert]'), selector)
  const inertState = (page) => page.evaluate(() => ({
    own: document.querySelectorAll('[inert]:not([data-tour-foreign])').length,
    foreign: document.querySelector('[data-tour-foreign]').inert,
  }))
  const step = (page) => card(page).getAttribute('data-step')
  const result = (page) => page.locator('[data-stand-block="guided-tour"]').getAttribute('data-tour-result')
  const rect = (page, selector) => page.evaluate((s) => document.querySelector(s).getBoundingClientRect().toJSON(), selector)
  const holeOver = async (page, selector) => {
    const hole = await rect(page, '.sh-tour__hole')
    const place = await rect(page, selector)
    for (const [side, pad] of [['left', -4], ['top', -4], ['right', 4], ['bottom', 4]]) {
      assert.ok(Math.abs(hole[side] - (place[side] + pad)) <= 1, `рамка не на месте ${selector}: ${side} ${hole[side]} / ${place[side]}`)
    }
  }

  it('Т-А2: место заменили узлом внутри закрытого соседа — оно доступно, фокус ставится, остальное в соседе закрыто', async () => {
    const { page, errors, close } = await open()
    try {
      await start(page)
      await toSecond(page)
      assert.equal(await closedOff(page, '[data-tour-hit="neighbor"]'), true, 'сосед закрыт до переезда')
      await press(page, '[data-tour-move]')
      await frames(page)
      assert.equal(await closedOff(page, '[data-tour-neighbor] [data-tour-place="second"]'), false, 'новое место доступно')
      assert.equal(await closedOff(page, '[data-tour-hit="neighbor"]'), true, 'остальное в соседе закрыто')
      const focused = await page.evaluate(() => {
        const button = document.querySelector('[data-tour-hit="second"]')
        button.focus()
        return document.activeElement === button
      })
      assert.ok(focused, 'фокус ставится на новое место')
      await holeOver(page, '[data-tour-place="second"]')
      assert.equal((await inertState(page)).foreign, true, 'чужой inert на месте')
      await page.locator('.sh-tour__close').click({ timeout: 5000 })
      await card(page).waitFor({ state: 'detached' })
      assert.deepEqual(await inertState(page), { own: 0, foreign: true })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('Т-А3: без scope область — вся страница, а кнопки карточки нажимаются', async () => {
    const { page, errors, close } = await open()
    try {
      await start(page, 'page')
      assert.equal(await closedOff(page, '.sh-tour__card'), false, 'карточка показа доступна')
      assert.equal(await closedOff(page, '[data-tour-start="area"]'), true, 'страница вне места закрыта')
      assert.equal(await closedOff(page, '[data-tour-hit="first"]'), false)
      await toSecond(page)
      await page.getByRole('button', { name: 'Назад' }).click({ timeout: 5000 })
      await atStep(page, 'first')
      await page.getByRole('button', { name: 'Пропустить' }).click({ timeout: 5000 })
      await card(page).waitFor({ state: 'detached' })
      assert.deepEqual(await inertState(page), { own: 0, foreign: true })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  // Убрали место и тут же, до истечения секунды, вернули: всё внутри страницы, чтобы обмен с тестом не занимал эту секунду.
  const blink = (page, key, first) => page.evaluate(async ([place, before]) => {
    if (before) document.querySelector(before).click()
    else document.querySelector(`[data-tour-hide="${place}"]`).click()
    await window.__until(() => document.querySelector('.sh-tour__shade'))
    const closed = (s) => !!document.querySelector(s)?.closest('[inert]')
    const seen = {
      step: document.querySelector('.sh-tour__card').dataset.step,
      hole: !!document.querySelector('.sh-tour__hole'),
      shade: getComputedStyle(document.querySelector('.sh-tour__shade')).backgroundColor,
      instead: closed('[data-tour-hit="instead"]'),
      neighbor: closed('[data-tour-hit="neighbor"]'),
    }
    document.querySelector('[data-tour-show]').click()
    await window.__until(() => document.querySelector('.sh-tour__hole'))
    return seen
  }, [key, first])

  it('Т-А4: место убрали и вернули раньше секунды — шаг тот же, на это время сплошное затемнение, новое недоступно', async () => {
    const { page, errors, close } = await open()
    try {
      await start(page)
      await toSecond(page)
      const seen = await blink(page, 'second')
      assert.deepEqual(seen, { step: 'second', hole: false, shade: 'rgba(15, 23, 42, 0.5)', instead: true, neighbor: true })
      await sleep(page, 1300)
      assert.equal(await step(page), 'second', 'вернувшееся место не переключает шаг')
      assert.equal(await page.locator('.sh-tour__shade').count(), 0)
      assert.equal(await closedOff(page, '[data-tour-place="second"]'), false)
      await holeOver(page, '[data-tour-place="second"]')

      // Место внутри соседа: пока его нет, сосед закрыт целиком; вернулось — путь к нему снова открыт.
      await press(page, '[data-tour-move]')
      await frames(page)
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
      assert.equal((await blink(page, 'second')).shade, 'rgba(0, 0, 0, 0.6)')
      await frames(page)
      assert.equal(await closedOff(page, '[data-tour-place="second"]'), false, 'вернувшееся внутри соседа доступно')
      assert.equal(await closedOff(page, '[data-tour-hit="neighbor"]'), true)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('Т-А4: вернулось сразу после паузы — тот же шаг', async () => {
    const { page, errors, close } = await open()
    try {
      await start(page)
      await toSecond(page)
      await press(page, '[data-tour-window]')
      await card(page).waitFor({ state: 'detached' })
      await press(page, '[data-tour-hide="second"]')
      const seen = await blink(page, 'second', '.sh-dialog__close')
      assert.equal(seen.step, 'second')
      assert.equal(seen.instead, true)
      await sleep(page, 1300)
      assert.equal(await step(page), 'second')
      assert.equal(await closedOff(page, '[data-tour-place="second"]'), false)
      await holeOver(page, '[data-tour-place="second"]')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  // Место пропало (before — действие, после которого его нет на виду): сколько прошло от затемнения до следующего состояния.
  const waitOut = (page, before, next) => page.evaluate(async ([action, key]) => {
    document.querySelector(action).click()
    await window.__until(() => document.querySelector('.sh-tour__shade'))
    const from = performance.now()
    const instead = !!document.querySelector('[data-tour-hit="instead"]').closest('[inert]')
    await window.__until(() => (key ? document.querySelector(`.sh-tour__card[data-step="${key}"]`) : !document.querySelector('.sh-tour')))
    return { instead, waited: performance.now() - from }
  }, [before, next])

  it('Т-А9: место не вернулось — через секунду следующий шаг, на последнем показ закрыт, новые кнопки нажимаются', async () => {
    const { page, errors, close } = await open()
    try {
      await start(page)
      const first = await waitOut(page, '[data-tour-hide="first"]', 'second')
      assert.ok(first.instead, 'новое на время ожидания недоступно')
      assert.ok(first.waited >= 900, `ждали ${first.waited} мс`)
      await main(page)
      await atStep(page, 'third')
      const last = await waitOut(page, '[data-tour-hide="third"]', null)
      assert.ok(last.instead)
      assert.ok(last.waited >= 900, `ждали ${last.waited} мс`)
      assert.equal(await result(page), 'true', 'onClose(true)')
      assert.deepEqual(await inertState(page), { own: 0, foreign: true })
      await page.locator('[data-tour-hit="instead"]').click({ timeout: 5000 })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('Т-А9: то же к концу паузы; смена шага и пауза отменяют ожидание', async () => {
    const { page, errors, close } = await open()
    try {
      await start(page)
      await toSecond(page)
      await press(page, '[data-tour-window]')
      await card(page).waitFor({ state: 'detached' })
      await press(page, '[data-tour-hide="second"]')
      const after = await waitOut(page, '.sh-dialog__close', 'third')
      assert.ok(after.waited >= 900, `после паузы ждали ${after.waited} мс`)

      // «Назад», не дожидаясь: отсчёт не переносится на другой шаг.
      await press(page, '[data-tour-show]')
      await page.getByRole('button', { name: 'Назад' }).click()
      await atStep(page, 'second')
      await press(page, '[data-tour-hide="second"]')
      await page.locator('.sh-tour__shade').waitFor()
      await page.getByRole('button', { name: 'Назад' }).click()
      await atStep(page, 'first')
      await sleep(page, 1300)
      assert.equal(await step(page), 'first')
      assert.equal(await page.locator('.sh-tour__shade').count(), 0)

      // Окно поверх во время ожидания: пока оно открыто, шаг не меняется.
      await press(page, '[data-tour-show]')
      await toSecond(page)
      await press(page, '[data-tour-hide="second"]')
      await page.locator('.sh-tour__shade').waitFor()
      await press(page, '[data-tour-window]')
      await card(page).waitFor({ state: 'detached' })
      await sleep(page, 1300)
      await press(page, '[data-tour-show]')
      await page.locator('.sh-dialog__close').click()
      await atStep(page, 'second')
      await holeOver(page, '[data-tour-place="second"]')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('Т-А5: после любого закрытия своих inert нет, чужой остаётся, запас прокрутки прежний', async () => {
    const ways = {
      крестик: (page) => page.locator('.sh-tour__close').click(),
      Пропустить: (page) => page.getByRole('button', { name: 'Пропустить' }).click(),
      Escape: (page) => page.keyboard.press('Escape'),
      Готово: async (page) => {
        await toSecond(page)
        await main(page)
        await atStep(page, 'third')
        await page.getByRole('button', { name: 'Готово' }).click()
      },
      'снят со страницы': (page) => press(page, '[data-tour-drop]'),
      'крестик, пока места нет': async (page) => {
        await press(page, '[data-tour-hide="first"]')
        await page.locator('.sh-tour__shade').waitFor({ timeout: 5000 })
        await page.locator('.sh-tour__close').click()
      },
    }
    const { page, errors, close } = await open({ viewport: PHONE })
    try {
      const padding = () => page.evaluate(() => document.scrollingElement.style.paddingBottom)
      await page.evaluate(() => { document.scrollingElement.style.paddingBottom = '7px' })
      for (const [name, way] of Object.entries(ways)) {
        await start(page)
        const during = await inertState(page)
        assert.ok(during.own > 0 && during.foreign, `${name}: во время показа закрыто своё, чужое тоже`)
        assert.notEqual(await padding(), '7px', `${name}: под панелью добавлен запас`)
        await way(page)
        await card(page).waitFor({ state: 'detached', timeout: 5000 })
        await frames(page)
        assert.deepEqual(await inertState(page), { own: 0, foreign: true }, name)
        assert.equal(await padding(), '7px', `${name}: запас прокрутки`)
      }
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('Т-А6: окно поверх — показ скрыт, страница жива; закрыли — тот же шаг; Escape окна показ не закрывает', async () => {
    const { page, errors, close } = await open()
    try {
      await start(page)
      const dialog = page.getByRole('dialog', { name: 'Окно поверх подсказок' })
      // Окно открыла подсвеченная кнопка.
      await page.locator('[data-tour-hit="first"]').click({ timeout: 5000 })
      await dialog.waitFor()
      await frames(page)
      assert.equal(await page.locator('.sh-tour').count(), 0, 'показ скрыт')
      assert.deepEqual(await inertState(page), { own: 0, foreign: true }, 'страница жива')
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })
      await atStep(page, 'first')
      assert.equal(await result(page), '', 'Escape окна — только окну')
      // Окно открылось само, на втором шаге.
      await toSecond(page)
      await press(page, '[data-tour-window]')
      await dialog.waitFor()
      await frames(page)
      assert.equal(await page.locator('.sh-tour').count(), 0, 'показ скрыт')
      await page.locator('.sh-dialog__close').click()
      await atStep(page, 'second')
      assert.equal(await closedOff(page, '[data-tour-hit="neighbor"]'), true)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('Т-А7: Escape в поле ввода показ не закрывает; фокус после закрытия — на returnFocus', async () => {
    const { page, errors, close } = await open()
    try {
      const focusedStart = () => page.evaluate(() => new Promise((done) => setTimeout(() => done(document.activeElement?.dataset?.tourStart || document.activeElement?.tagName), 0)))
      await start(page)
      const input = page.getByRole('textbox', { name: 'Поле первого места' })
      await input.fill('набрано', { timeout: 5000 })
      await input.press('Escape')
      await frames(page)
      assert.equal(await card(page).count(), 1, 'Escape в поле показ не закрывает')
      assert.equal(await result(page), '')
      await page.locator('.sh-tour__btn.is-main').focus()
      await page.keyboard.press('Escape')
      await card(page).waitFor({ state: 'detached', timeout: 5000 })
      assert.equal(await result(page), 'false')
      await frames(page)
      assert.equal(await focusedStart(), 'area', 'фокус — на returnFocus после Escape')

      await start(page)
      await page.locator('.sh-tour__close').click()
      await card(page).waitFor({ state: 'detached' })
      await frames(page)
      assert.equal(await focusedStart(), 'area', 'фокус — на returnFocus после крестика')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('Т-А8: шаг без места пропущен, счётчик — по найденным', async () => {
    const { page, errors, close } = await open()
    try {
      await start(page)
      assert.equal(await counter(page), '1 из 3')
      await toSecond(page)
      assert.equal(await counter(page), '2 из 3')
      await main(page)
      await atStep(page, 'third')
      assert.equal(await counter(page), '3 из 3')
      assert.equal(await page.locator('.sh-tour__btn.is-main').innerText(), 'Готово')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('Т-А8: 390 — панель у нижнего края, место над ней', async () => {
    const { page, errors, close } = await open({ viewport: PHONE })
    try {
      await start(page)
      for (const key of ['first', 'second', 'third']) {
        await atStep(page, key)
        await frames(page)
        const panel = await rect(page, '.sh-tour__card')
        const place = await rect(page, `[data-tour-place="${key}"]`)
        assert.deepEqual([Math.round(panel.left), Math.round(panel.right), Math.round(panel.bottom)], [0, PHONE.width, PHONE.height], key)
        assert.equal(await card(page).getAttribute('data-side'), 'sheet')
        assert.ok(place.top >= 0 && place.bottom <= panel.top, `${key}: место ${place.top}–${place.bottom}, панель с ${panel.top}`)
        await holeOver(page, `[data-tour-place="${key}"]`)
        if (key !== 'third') await main(page)
      }
      // Место не нашлось к концу паузы и появилось: шаг настраивается заново — страница прокручена к нему.
      await press(page, '[data-tour-window]')
      await card(page).waitFor({ state: 'detached' })
      await press(page, '[data-tour-hide="third"]')
      await page.evaluate(async () => {
        window.scrollTo(0, 0)
        document.querySelector('.sh-dialog__close').click()
        await window.__until(() => document.querySelector('.sh-tour__shade'))
        document.querySelector('[data-tour-show]').click()
        await window.__until(() => document.querySelector('.sh-tour__hole'))
      })
      await frames(page)
      const panel = await rect(page, '.sh-tour__card')
      const place = await rect(page, '[data-tour-place="third"]')
      assert.ok(place.top >= 0 && place.bottom <= panel.top, `после паузы: место ${place.top}–${place.bottom}, панель с ${panel.top}`)
      await holeOver(page, '[data-tour-place="third"]')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('Т-А10: телефон повернули посреди шага — запас под панелью появляется и убирается, поле в месте не теряет фокус', async () => {
    const WIDE = { width: 844, height: 390 }
    for (const [from, to] of [[WIDE, PHONE], [PHONE, WIDE]]) {
      const { page, errors, close } = await open({ viewport: from })
      try {
        const label = `${from.width} → ${to.width} → ${from.width}`
        const padding = () => page.evaluate(() => document.scrollingElement.style.paddingBottom)
        // Запас — высота панели и поле вокруг места; на широком экране — прежнее значение страницы.
        const settled = async (viewport, what) => {
          const phone = viewport === PHONE
          await page.locator(phone ? '.sh-tour.is-sheet' : '.sh-tour:not(.is-sheet)').waitFor({ timeout: 5000 })
          const want = () => (document.querySelector('.sh-tour.is-sheet')
            ? `${document.querySelector('.sh-tour__card').offsetHeight + 16}px` : '7px') === document.scrollingElement.style.paddingBottom
          await page.waitForFunction(want, null, { timeout: 3000 }).catch(() => {})
          assert.equal(await page.evaluate(want), true, `${label}, ${what}: запас прокрутки «${await padding()}»`)
        }
        const inField = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Поле первого места')
        await page.evaluate(() => { document.scrollingElement.style.paddingBottom = '7px' })
        await start(page)
        await settled(from, 'в начале')
        await page.getByRole('textbox', { name: 'Поле первого места' }).click({ timeout: 5000 })
        for (const [viewport, what] of [[to, 'повернули'], [from, 'повернули обратно']]) {
          await page.setViewportSize(viewport)
          await settled(viewport, what)
          assert.equal(await inField(), true, `${label}, ${what}: фокус остался в поле`)
          assert.equal(await step(page), 'first')
          if (viewport === PHONE) {
            const panel = await rect(page, '.sh-tour__card')
            const place = await rect(page, '[data-tour-place="first"]')
            assert.ok(place.bottom <= panel.top, `${label}, ${what}: место до ${place.bottom}, панель с ${panel.top}`)
          }
        }
        await page.locator('.sh-tour__close').click({ timeout: 5000 })
        await card(page).waitFor({ state: 'detached' })
        assert.equal(await padding(), '7px', `${label}: после закрытия запас прежний`)
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    }
  })
})
