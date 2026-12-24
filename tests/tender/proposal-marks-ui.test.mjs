// Ручной цвет шапки компании в сводной матрице «Сводных КП» (№ 11) в браузере на стенде карточки тендера
// (tests/tender/ui, ?screen=1): выбор мышью и клавиатурой применяется сразу и переживает перечитывание, без права правки
// тендера — только цвет, без таблицы в базе — выбора нет, отказ записи возвращает прежний цвет, таблицы позиций без
// цвета, обе темы и 390 px с контрастом шапки не ниже 4,5:1. Права и хранение в базе — proposal-marks-db.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const TABLE = 'tender_proposal_marks'
const FIRST = 'Подрядчик 01'

describe('«Сводные КП»: цвет шапок компаний', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  const open = async (query = '', { width = 1280, height = 900, init = null, hasTouch = false } = {}) => {
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Europe/Moscow', viewport: { width, height }, hasTouch })
    const page = await context.newPage()
    if (init) await page.addInitScript(init)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    await page.goto(`${stand.url}?route=${encodeURIComponent('/tenders/tender-1?tab=kp')}&screen=1&items=90&cps=4&latency=0${query ? `&${query}` : ''}`)
    await head(page, FIRST).waitFor({ timeout: 120000 })
    await settle(page)
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  const head = (page, name) => page.locator('.proposals-summary-matrix-table th[data-cp]').filter({ hasText: name })
  const button = (page, name) => head(page, name).locator('button.psmt-mark')
  const dialog = (page) => page.locator('.psmt-pop')
  const settle = async (page) => {
    await page.waitForFunction(() => window.__supabaseStats.active === 0)
    await page.waitForTimeout(100)
    await page.waitForFunction(() => window.__supabaseStats.active === 0)
  }
  const colorOf = async (page, name) => ((await head(page, name).getAttribute('class')).match(/is-mark-(\w+)/) || [])[1] || ''
  const rows = (page) => page.evaluate((t) => (window.__fakeDb[t] || []).map((r) => ({ cp: r.counterparty_id, color: r.color, name: r.updated_by_name, tender: r.tender_id })), TABLE)
  const reads = (page) => page.evaluate((t) => window.__supabaseStats.requests.filter((r) => r.table === t && r.op === 'select').length, TABLE)
  // Перечитать тендер: уйти на другой и вернуться (как F5 — отметки снова берутся из базы).
  const reopen = async (page) => {
    await page.evaluate(async () => {
      window.__navigate('/tenders/tender-2')
      await new Promise((r) => setTimeout(r, 150))
      window.__navigate('/tenders/tender-1?tab=kp')
    })
    await head(page, FIRST).waitFor({ timeout: 60000 })
    await settle(page)
  }
  const isFocused = (locator) => locator.evaluate((el) => document.activeElement === el)

  it('мышь: шапка — кнопка, четыре цвета, применяется сразу, подсказка и текст для диктора, после перечитывания на месте', async () => {
    const { page, errors, close } = await open()
    try {
      assert.equal(await page.locator('th[data-cp] button.psmt-mark').count(), 4)
      assert.equal(await button(page, FIRST).getAttribute('aria-haspopup'), 'dialog')
      assert.equal(await button(page, FIRST).getAttribute('aria-expanded'), 'false')
      assert.equal(await page.locator('th[class*="is-mark"]').count(), 0)
      assert.equal(await button(page, FIRST).getAttribute('title'), null)

      await button(page, FIRST).click()
      const box = page.getByRole('dialog', { name: `Цвет шапки: ${FIRST}` })
      await box.waitFor()
      assert.equal(await button(page, FIRST).getAttribute('aria-expanded'), 'true')
      assert.deepEqual(await box.getByRole('radio').evaluateAll((list) => list.map((i) => i.parentElement.textContent.trim())), ['Зелёный', 'Жёлтый', 'Красный', 'Без цвета'])
      assert.equal(await box.getByRole('radio', { name: 'Без цвета' }).isChecked(), true)
      assert.equal(await isFocused(box.getByRole('radio', { name: 'Без цвета' })), true)

      await box.getByText('Зелёный').click()
      assert.equal(await dialog(page).count(), 0, 'щелчок по цвету закрывает окошко')
      assert.equal(await colorOf(page, FIRST), 'green')
      assert.equal(await isFocused(button(page, FIRST)), true, 'фокус вернулся на шапку')
      assert.match(await button(page, FIRST).getAttribute('title'), /^Отмечено: зелёный · Тест, \d\d\.\d\d$/)
      assert.equal(await head(page, FIRST).locator('.ui-sr-only').textContent(), ', отмечено зелёным')
      assert.equal(await page.locator('.proposals-section [role="status"].ui-sr-only').textContent(), `${FIRST}: отмечено зелёным`)
      await settle(page)
      assert.deepEqual(await rows(page), [{ cp: 'cp-1', color: 'green', name: 'Тест', tender: 'tender-1' }])

      // Щелчок по самому переключателю и по «КП от …».
      await head(page, 'Подрядчик 02').locator('.psmt-th-cp-date').first().click()
      await page.getByRole('radio', { name: 'Красный' }).click()
      assert.equal(await dialog(page).count(), 0)
      assert.equal(await colorOf(page, 'Подрядчик 02'), 'red')
      await settle(page)

      // Таблицы позиций ниже — без цвета (В11.2).
      assert.equal(await page.locator('.proposals-table th[class*="is-mark"], .proposals-table th[data-cp]').count(), 0)

      const before = await reads(page)
      await reopen(page)
      assert.ok(await reads(page) > before, 'отметки перечитаны из базы')
      assert.equal(await colorOf(page, FIRST), 'green')
      assert.equal(await colorOf(page, 'Подрядчик 02'), 'red')

      await button(page, FIRST).click()
      assert.equal(await page.getByRole('radio', { name: 'Зелёный' }).isChecked(), true, 'текущий отмечен')
      await dialog(page).getByText('Без цвета').click()
      assert.equal(await colorOf(page, FIRST), '')
      assert.equal(await button(page, FIRST).getAttribute('title'), null)
      await settle(page)
      assert.deepEqual((await rows(page)).map((r) => r.cp), ['cp-2'], '«без цвета» — строки нет')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('клавиатура: Enter открывает, стрелки применяют сразу, Esc возвращает фокус; Enter и пробел выбирают; Tab, повторный щелчок и щелчок мимо закрывают', async () => {
    const { page, errors, close } = await open()
    try {
      const btn = button(page, FIRST)
      await btn.focus()
      await page.keyboard.press('Enter')
      await dialog(page).waitFor()
      await page.keyboard.press('ArrowUp') // с «Без цвета» на «Красный»
      assert.equal(await colorOf(page, FIRST), 'red')
      assert.equal(await dialog(page).count(), 1, 'стрелки окошко не закрывают')
      await page.keyboard.press('ArrowUp')
      assert.equal(await colorOf(page, FIRST), 'yellow')
      await page.keyboard.press('Escape')
      assert.equal(await dialog(page).count(), 0)
      assert.equal(await isFocused(btn), true)
      assert.equal(await btn.getAttribute('aria-expanded'), 'false')
      await settle(page)
      assert.deepEqual((await rows(page)).map((r) => r.color), ['yellow'], 'в базе — последний выбор')

      for (const [key, color] of [['Enter', 'red'], [' ', '']]) {
        await page.keyboard.press(key)
        await dialog(page).waitFor()
        await page.keyboard.press('ArrowDown')
        await page.keyboard.press(key)
        assert.equal(await dialog(page).count(), 0, `«${key}» закрывает`)
        assert.equal(await isFocused(btn), true, `«${key}» возвращает фокус`)
        assert.equal(await colorOf(page, FIRST), color)
      }

      await page.keyboard.press('Enter')
      await dialog(page).waitFor()
      await page.keyboard.press('Tab')
      assert.equal(await dialog(page).count(), 0, 'Tab закрывает')

      await btn.click()
      await btn.click()
      assert.equal(await dialog(page).count(), 0, 'повторный щелчок закрывает')
      await btn.click()
      await page.locator('.proposals-title').click()
      assert.equal(await dialog(page).count(), 0, 'щелчок мимо закрывает')
      // Открыто одно окошко: щелчок по другой шапке переносит его.
      await btn.click()
      await button(page, 'Подрядчик 03').click()
      assert.equal(await dialog(page).count(), 1)
      assert.equal(await dialog(page).getAttribute('aria-label'), 'Цвет шапки: Подрядчик 03')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('без права правки тендера цвет виден, выбора нет', async () => {
    const { page, errors, close } = await open('canEdit=0')
    try {
      assert.equal(await page.locator('th[data-cp] button.psmt-mark').count(), 0)
      await page.evaluate((t) => {
        window.__fakeDb[t] = [{ tender_id: 'tender-1', counterparty_id: 'cp-1', color: 'yellow', updated_at: '2026-12-24T09:00:00Z', updated_by_name: 'Иванов И. И.' }]
        window.__fakeTouch(t)
      }, TABLE)
      await reopen(page)
      assert.equal(await colorOf(page, FIRST), 'yellow')
      assert.equal(await head(page, FIRST).locator('.psmt-mark').getAttribute('title'), 'Отмечено: жёлтый · Иванов И. И., 24.12')
      await head(page, FIRST).locator('.psmt-mark').click()
      assert.equal(await dialog(page).count(), 0)
      assert.equal(await head(page, FIRST).locator('button').count(), 0, 'ни выбора, ни «×»')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('таблицы отметок в базе нет — шапки без цвета и без выбора, без сообщения об ошибке', async () => {
    const init = `window.__fakeErrors = { ${TABLE}: { code: 'PGRST205', message: "Could not find the table 'public.${TABLE}' in the schema cache" } }`
    const { page, errors, close } = await open('', { init })
    try {
      assert.ok(await reads(page) >= 1)
      assert.equal(await page.locator('th[data-cp] button.psmt-mark').count(), 0)
      assert.equal(await page.locator('th[data-cp] .psmt-mark.is-static').count(), 4)
      assert.equal(await page.locator('th[class*="is-mark"]').count(), 0)
      assert.equal(await page.locator('.proposals-section [role="alert"]').count(), 0)
      assert.equal(await head(page, FIRST).locator('.psmt-th-cp-remove').count(), 1, 'удаление КП на месте')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('отказ записи: шапка возвращается к сохранённому цвету, есть сообщение', async () => {
    const { page, errors, close } = await open()
    try {
      await button(page, FIRST).click()
      await dialog(page).getByText('Зелёный').click()
      await settle(page)
      await page.evaluate((t) => { window.__fakeErrors = { ...(window.__fakeErrors || {}), [t]: { code: '42501', message: 'permission denied' } } }, TABLE)
      await button(page, FIRST).click()
      await dialog(page).getByText('Красный').click()
      const alert = page.locator('.proposals-section [role="alert"]')
      await alert.waitFor()
      assert.equal(await alert.innerText(), 'Не удалось сохранить цвет: permission denied')
      assert.equal(await colorOf(page, FIRST), 'green')
      assert.deepEqual((await rows(page)).map((r) => r.color), ['green'])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('1280 и 390, обе темы: окошко в пределах экрана, страница не шире окна, контраст шапки на каждом цвете не ниже 4,5:1', async () => {
    for (const [width, height] of [[1280, 900], [390, 844]]) {
      const { page, errors, close } = await open('shell=1', { width, height, hasTouch: width < 500 })
      try {
        for (const theme of ['light', 'dark']) {
          await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
          for (const label of ['Зелёный', 'Жёлтый', 'Красный', 'Без цвета']) {
            const tag = `${width}, ${theme}, ${label}`
            await button(page, FIRST).click()
            const pop = await dialog(page).boundingBox()
            assert.ok(pop.x >= 0 && pop.x + pop.width <= width && pop.y >= 0 && pop.y + pop.height <= height, `${tag}: окошко ${JSON.stringify(pop)}`)
            await dialog(page).getByText(label).click()
            await settle(page)
            const m = await head(page, FIRST).evaluate((th) => {
              const parse = (s) => {
                let x = s.match(/^rgba?\(([^)]+)\)/)
                if (x) { const p = x[1].split(/[, /]+/).map(Number); return { c: p.slice(0, 3), a: p[3] ?? 1 } }
                x = s.match(/^color\(srgb ([^)]+)\)/)
                const p = x[1].split(/[ /]+/).map(Number)
                return { c: p.slice(0, 3).map((v) => v * 255), a: p[3] ?? 1 }
              }
              const lum = (c) => {
                const [r, g, b] = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 })
                return 0.2126 * r + 0.7152 * g + 0.0722 * b
              }
              const bg = parse(getComputedStyle(th).backgroundColor)
              const ratios = [...th.querySelectorAll('.psmt-th-cp-name, .psmt-th-cp-date, .psmt-th-cp-uploaded, .psmt-th-cp-remove')].map((el) => {
                const fg = parse(getComputedStyle(el).color)
                const [a, b] = [lum(fg.c), lum(bg.c)].sort((p, q) => q - p)
                return (a + 0.05) / (b + 0.05)
              })
              return {
                bg: bg.a,
                ratio: Math.min(...ratios),
                stripe: getComputedStyle(th, '::before').height,
                overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              }
            })
            assert.equal(m.bg, 1, `${tag}: подложка непрозрачная`)
            assert.ok(m.ratio >= 4.5, `${tag}: контраст ${m.ratio.toFixed(2)}`)
            assert.equal(m.stripe === '4px', label !== 'Без цвета', `${tag}: полоса сверху (${m.stripe})`)
            assert.equal(m.overflow, 0, `${tag}: страница шире окна`)
          }
        }
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    }
  })
})
