// Общая таблица ВОР (components/vor-table) на экране тендера сотрудника: колонки и номера, свёртывание разделов, документов и
// материалов работы, пустая строка и объём «не своего» вида, дерево документов с клавиатуры, телефон (список с раскрываемыми
// сведениями) и граница 760 / 761 px, закрепление при прокрутке вбок, большое число строк.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const HEADERS = ['№ п/п', 'КОД', 'Тип', 'Наименование затрат', 'Комментарий контрагента', 'Ед. изм.',
  'Объём по виду работ / материалов', 'Коэф. расхода по материалу', 'Примечание']

// В первом ВОР: пустая строка и объём в поле «не своего» вида.
const EXTRA = () => {
  let db
  Object.defineProperty(window, '__fakeDb', {
    configurable: true,
    get() { return db },
    set(value) {
      db = value
      const items = db.tender_estimate_items
      const work = items.find((r) => r.id === 'it-0-1')
      work.material_consumption = 7
      work.calculation_note = 'Высота до 5 м'
      const at = items.findIndex((r) => r.id === 'it-0-3')
      items.splice(at + 1, 0, { ...items[at], id: 'it-empty', cost_name: '', code: null, unit: null, work_volume: null, material_consumption: null, row_number: items[at].row_number })
    },
  })
}

describe('Общая таблица ВОР', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  const open = async ({ width = 1280, items = 90, init = EXTRA } = {}) => {
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Europe/Moscow', viewport: { width, height: 800 } })
    const page = await context.newPage()
    if (init) await page.addInitScript(init)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    await page.goto(`${stand.url}?route=${encodeURIComponent('/tenders/tender-1')}&screen=1&items=${items}&cps=2&latency=0`)
    await page.locator('.vor-table').waitFor({ timeout: 120000 })
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  const text = (s) => s.replace(/\s+/g, ' ').trim()
  const rowOf = (page, name) => page.locator('.vor-table .vor-pos', { has: page.getByText(name, { exact: true }) })
  const cells = async (page, name) => (await rowOf(page, name).locator('td').allInnerTexts()).map(text)
  const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

  it('компьютер: колонки, номера, пустая строка, объём «не своего» вида и примечание; материалы, раздел и документ сворачиваются', async () => {
    const { page, errors, close } = await open()
    try {
      assert.deepEqual((await page.locator('.vor-grid thead th').allTextContents()).map(text), HEADERS)
      assert.deepEqual(await cells(page, 'Работа 0-1'), ['1', 'Р', '—', 'Работа 0-1', '—', 'м2', '11 Расход: 7', '—', 'Высота до 5 м'])
      assert.deepEqual((await cells(page, 'Материал 0-2')).slice(0, 4), ['1.1', 'мат.', '—', 'Материал 0-2'])
      const empty = page.locator('.vor-grid tr.vor-empty').first()
      assert.match(await empty.innerText(), /\(пустая строка\)/)
      assert.equal(await empty.locator('th').count(), 0, 'пустая строка — не заголовок')
      // Экран сотрудника cellClass (состояние ячейки — для «КП» подрядчика) не передаёт: у ячеек только классы самой основы.
      assert.deepEqual(await page.locator('.vor-grid tbody tr.vor-pos td').evaluateAll((els) => [...new Set(els.flatMap((el) => [...el.classList]))]
        .filter((name) => !/^(vor-|is-(left|num)$)/.test(name))), [])

      const toggle = page.getByRole('button', { name: 'Материалы к работе 1 · Работа 0-1' }).first()
      await toggle.click()
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
      assert.equal(await rowOf(page, 'Материал 0-2').count(), 0, 'материалы работы скрыты')
      assert.equal(await rowOf(page, 'Работа 0-4').count(), 1, 'следующая работа на месте')
      assert.equal((await cells(page, 'Работа 0-4'))[0], '2', 'номера не сдвинулись')
      await toggle.click()
      assert.equal(await rowOf(page, 'Материал 0-2').count(), 1)

      const doc = page.locator('.vor-grid tr.vor-g-doc').first()
      assert.match(text(await doc.innerText()), /ВОР ?Корпус 1 .*позиц/)
      await doc.locator('.vor-fold').click()
      assert.equal(await rowOf(page, 'Работа 0-1').count(), 0, 'документ свёрнут')
      assert.equal(await rowOf(page, 'Работа 1-1').count(), 1, 'соседний — нет')
      await doc.locator('.vor-fold').click()

      await page.locator('.vor-grid tr.vor-g-doc').nth(1).getByRole('button', { name: 'Открыть отдельно' }).click()
      assert.equal(await page.getByRole('tab', { name: /^Корпус 2/ }).getAttribute('aria-selected'), 'true')
      assert.equal(await page.locator('.vor-grid tr.vor-g-doc').count(), 0)
      await page.getByRole('button', { name: 'Свернуть всё' }).click()
      assert.equal(await rowOf(page, 'Работа 1-1').count(), 0)
      await page.getByRole('button', { name: 'Развернуть всё' }).click()
      assert.equal(await rowOf(page, 'Работа 1-1').count(), 1)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('дерево документов с клавиатуры: стрелки, Home и End выбирают ВОР; значок xlsx — отдельная кнопка', async () => {
    const { page, errors, close } = await open()
    try {
      const tabs = page.getByRole('tab', { name: /^(Объединённый ВОР|Корпус 1|Корпус 2|Паркинг)/ })
      const selected = async () => text(await page.locator('.doc-tree-tab[aria-selected="true"] .doc-tree-label').innerText())
      await tabs.first().focus()
      await page.keyboard.press('ArrowDown')
      assert.equal(await selected(), 'Корпус 1')
      await page.keyboard.press('End')
      assert.equal(await selected(), 'Паркинг')
      await page.keyboard.press('ArrowRight')
      assert.equal(await selected(), 'Объединённый ВОР', 'по кругу')
      await page.keyboard.press('ArrowUp')
      assert.equal(await selected(), 'Паркинг')
      await page.keyboard.press('Home')
      assert.equal(await selected(), 'Объединённый ВОР')
      await page.keyboard.press('Tab')
      assert.match(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), /xlsx/)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('закрепление: при прокрутке вбок «№» и наименование на месте, шапка — при прокрутке вниз', async () => {
    const { page, errors, close } = await open({ width: 900 })
    try {
      const scroller = page.locator('.vor-scroll')
      const left = (sel) => page.locator(sel).first().evaluate((el) => Math.round(el.getBoundingClientRect().left - el.closest('.vor-scroll').getBoundingClientRect().left))
      assert.ok(await scroller.evaluate((el) => el.scrollWidth > el.clientWidth), 'таблица шире окна')
      const numBefore = await left('.vor-pos .vor-c-num')
      const numWidth = await page.locator('.vor-pos .vor-c-num').first().evaluate((el) => Math.round(el.getBoundingClientRect().width))
      assert.ok(await left('.vor-pos .vor-c-name') > numWidth * 2, 'до прокрутки перед наименованием — «КОД» и «Тип»')
      await scroller.evaluate((el) => { el.scrollLeft = el.scrollWidth })
      await page.waitForFunction(() => document.querySelector('.vor-scroll').classList.contains('from-left'))
      assert.equal(await left('.vor-pos .vor-c-num'), numBefore)
      const nameAfter = await left('.vor-pos .vor-c-name')
      assert.ok(Math.abs(nameAfter - numBefore - numWidth) <= 2, `наименование прижато к «№»: ${nameAfter}`)
      await scroller.evaluate((el) => { el.scrollTop = 400 })
      const head = await page.locator('.vor-grid thead th').first().evaluate((el) => Math.round(el.getBoundingClientRect().top - el.closest('.vor-scroll').getBoundingClientRect().top))
      assert.ok(head >= 0 && head <= 2, `шапка наверху: ${head}`)
      assert.equal(await overflow(page), 0, 'страница вбок не прокручивается')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('телефон: 760 — список, 761 — таблица; 320 и 390 без прокрутки вбок, сведения раскрываются, материалы сворачиваются', async () => {
    for (const [width, phone] of [[761, false], [760, true], [390, true], [320, true]]) {
      const { page, errors, close } = await open({ width })
      try {
        assert.equal(await page.locator('.vor-table ul.vor-list').count(), phone ? 1 : 0, `${width}: список`)
        assert.equal(await page.locator('.vor-table table').count(), phone ? 0 : 1, `${width}: таблица`)
        assert.equal(await overflow(page), 0, `${width}: страница вбок не прокручивается`)
        if (!phone) continue
        const row = rowOf(page, 'Работа 0-1')
        assert.match(text(await row.innerText()), /^1 Работа 0-1 м2 11 Расход: 7$/)
        const main = row.locator('.vor-row-main')
        assert.equal(await main.getAttribute('aria-expanded'), 'false')
        await main.click()
        assert.deepEqual((await row.locator('dt').allTextContents()).map(text),
          ['КОД', 'Тип', 'Комментарий контрагента', 'Коэф. расхода по материалу', 'Примечание'])
        assert.deepEqual((await row.locator('dd').allTextContents()).map(text), ['Р', '—', '—', '—', 'Высота до 5 м'])
        // Без cellClass у значений карточки нет атрибута class вовсе — разметка прежняя.
        assert.equal(await page.locator('.vor-list :is(.vor-row-side > span, .vor-details dd)[class]').count(), 0, `${width}: лишние классы`)
        await row.getByRole('button', { name: 'Материалы к работе 1 · Работа 0-1' }).click()
        assert.equal(await rowOf(page, 'Материал 0-2').count(), 0)
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    }
  })

  it('1200 позиций: в разметке только окно строк, конец списка достижим — в таблице и в списке телефона', async () => {
    for (const width of [1280, 390]) {
      const { page, errors, close } = await open({ items: 1200, width, init: null })
      try {
        const rows = page.locator('.vor-table .vor-pos')
        await rows.first().waitFor()
        assert.ok(await rows.count() < 200, `${width}: ${await rows.count()} строк в разметке`)
        const last = rowOf(page, 'Материал 2-399')
        for (let i = 0; i < 40 && !await last.count(); i++) {
          await page.evaluate(() => {
            const el = document.querySelector('.vor-scroll') || document.querySelector('.vor-list')
            if (el.classList.contains('vor-scroll')) el.scrollTop = el.scrollHeight
            else el.lastElementChild.scrollIntoView({ block: 'end' })
          })
          await page.waitForTimeout(100)
        }
        assert.equal(await last.count(), 1, `${width}: последняя строка`)
        assert.ok(await rows.count() < 200)
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    }
  })
})
