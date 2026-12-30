// Вертикальные разделители столбцов таблиц (решение владельца 2026-12-18, п. 1 волны «7 правок»; docs/UI_GUIDELINES.md,
// «Таблицы»). Стенд tests/tender/ui, Chromium: проверяется вычисленный стиль ячеек, а не текст CSS.
//   • рабочий слой (.ui-work): у каждой ячейки, кроме первой в строке, слева 1px --table-divider; у первой слева и у
//     последней справа линии нет (внешней черты нет); справа ни у кого нет — иначе рядом с общей линией была бы
//     вторая, прежняя (рамки реестров тендеров, «Планов затрат», «Заявок на ДС», договоров 55–75 % --border-color убраны);
//   • цвет различим с фоном шапки в обеих темах — в тёмной --border-color равен фону шапки (--bg-tertiary);
//   • вне рабочего слоя (.data-table «ВОРов и РД»: у них корня .ui-work нет) — то же;
//   • карточки телефона (ширина 390): ячейка, которая уже не table-cell, линии слева не имеет.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO as ROOT } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const DIVIDER = { light: 'rgb(211, 219, 230)', dark: 'rgb(77, 94, 117)' }
const T = 'tenders=10&items=20&cps=2&latency=0'

// «ВОРы и РД» — вне рабочего слоя (корень .cost-plans-page.vors-page, без .ui-work): линию даёт CostPlansPage.css.
const OUTSIDE_LAYER = ['«ВОРы и РД»', `route=/vors&${T}`, 'table.vors-table']
const registryTab = (page) => page.getByRole('group', { name: 'Вид' }).getByRole('button', { name: 'Реестр', exact: true }).click()
// [название, адрес стенда, селектор таблицы, шаг перед замером]
const WORK_TABLES = [
  ['реестр тендеров', `route=/tenders/construction&${T}`, 'table.tp-grid'],
  ['«Планы затрат»', `route=/cost-plans&${T}`, 'table.cp-table'],
  ['«Заявки на ДС»', 'route=/dc-requests&dcStats=1&dcContracts=1&dcSubmission=1&dcSubResp=1&latency=0', 'table.dcr-table'],
  // Плотный реестр договоров (cr-dense, «Компактный вид» по умолчанию): прежние рамки справа 75 % / 55 % заменены общей линией при слиянии
  // волны «Реестр договоров: ДС под договором» с основой.
  ['реестр договоров', 'route=/contracts/registry&contracts=30&latency=0', 'table.contracts-table'],
  // По умолчанию там доска карточек; таблица — на вкладке «Реестр».
  ['доска проверок, вкладка «Реестр»', 'route=/doc-check-requests&docCheck=1&latency=0', 'table.dc-table', registryTab],
]

// Остальные семейства (этап C1): у каждого своё правило в собственном CSS; здесь — те, что открываются стендом без
// лишних шагов. [название, адрес стенда, селектор таблицы, селектор готовности, ширина карточек телефона | null]
const OTHER_FAMILIES = [
  ['реестр контрагентов (compact-table)', 'route=/general/counterparties&cps=8&cpDivisions=1&cpFilters=1&items=20&latency=0', 'table.compact-table', 'table.compact-table tbody tr.table-row', null],
  ['пользователи (users-table)', 'route=/admin&latency=0&adminUsers=6', 'table.users-table', '.users-table tbody tr', null],
  ['ключи API (ak-table)', 'route=/stand/api-keys&latency=0', 'table.ak-keys-table', '.ak-keys-table tbody tr', null],
  ['организации СУ-10 (so-table)', 'route=/stand/su10-orgs&latency=0', 'table.so-table', '.so-table tbody tr', 390],
  ['публичные тендеры (public-tenders-table)', 'route=/public/tenders&latency=0', 'table.public-tenders-table', '.public-tenders-table tbody tr', 390],
]

// Выполняется в браузере: сводка по первой строке шапки и первой «обычной» строке тела таблицы.
function probeTable(selector) {
  const rgb = (c) => (c.match(/[\d.]+/g) || []).slice(0, 3).map(Number)
  const dist = (a, b) => Math.round(Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0)))
  const table = document.querySelector(selector)
  const cellsOf = (tr) => [...tr.children].filter((c) => /^(TD|TH)$/.test(c.tagName) && getComputedStyle(c).display !== 'none')
  const side = (c) => ({ left: parseFloat(getComputedStyle(c).borderLeftWidth), right: parseFloat(getComputedStyle(c).borderRightWidth) })
  const describeRow = (tr) => {
    const cells = cellsOf(tr)
    const second = getComputedStyle(cells[1])
    return {
      count: cells.length,
      firstLeft: side(cells[0]).left,
      lastRight: side(cells[cells.length - 1]).right,
      anyRight: cells.some((c) => side(c).right > 0),
      secondLeft: parseFloat(second.borderLeftWidth),
      secondStyle: second.borderLeftStyle,
      secondColor: second.borderLeftColor,
      // Все ячейки, кроме первой, — с линией слева.
      allLeft: cells.slice(1).every((c) => side(c).left === 1),
      secondBg: second.backgroundColor,
    }
  }
  const head = [...table.querySelectorAll(':scope > thead > tr')].find((tr) => cellsOf(tr).length > 2)
  const body = [...table.querySelectorAll(':scope > tbody > tr')].find((tr) => cellsOf(tr).length > 2 && !tr.querySelector(':scope > [colspan]'))
  const out = { head: head && describeRow(head), body: body && describeRow(body) }
  if (head) {
    const th = cellsOf(head)[1]
    // Фон шапки: подложка самой ячейки или ближайшего предка с непрозрачным фоном.
    let bg = null
    for (let e = th; e && !bg; e = e.parentElement) {
      const c = getComputedStyle(e).backgroundColor
      if (!/rgba\(.*, 0\)|transparent/.test(c)) bg = c
    }
    out.headBg = bg
    out.headDistance = bg ? dist(rgb(getComputedStyle(th).borderLeftColor), rgb(bg)) : null
  }
  return out
}

describe('Таблицы: вертикальные разделители столбцов', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
  let stand
  let browser
  before(async () => {
    stand = await startStand(ROOT)
    browser = await chromium.launch({ ...launch, headless: true })
  })
  after(async () => {
    await browser?.close()
    await stand?.server.close()
  })

  async function open(query, { theme = 'light', width = 1280, page: pageName = 'index.html' } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width, height: 900 } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()) })
    page.on('dialog', (d) => d.accept())
    await page.goto(`${stand.url.replace('index.html', pageName)}?${query}`)
    // Тему ставим после загрузки: в init-скрипте document.documentElement ещё null («Cannot read properties of null»).
    // Стенд ThemeProvider не подключает — атрибут никто не сбросит.
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    return { page, errors, close: () => context.close().catch(() => {}) }
  }

  for (const theme of ['light', 'dark']) {
    for (const [name, query, selector, step] of WORK_TABLES) {
      it(`${name}: линия между столбцами в шапке и теле, без внешней черты (${theme === 'light' ? 'светлая' : 'тёмная'} тема)`, async () => {
        const { page, errors, close } = await open(query, { theme })
        try {
          if (step) {
            await page.locator('.doc-check-page').waitFor({ timeout: 120000 })
            await step(page)
          }
          await page.locator(`${selector} tbody tr`).first().waitFor({ timeout: 120000 })
          const r = await page.evaluate(probeTable, selector)
          for (const part of ['head', 'body']) {
            const row = r[part]
            assert.ok(row, `${name}: нет строки ${part}`)
            assert.equal(row.secondLeft, 1, `${name}, ${part}: линия слева у второй ячейки — 1px`)
            assert.equal(row.secondStyle, 'solid', `${name}, ${part}`)
            assert.equal(row.secondColor, DIVIDER[theme], `${name}, ${part}: цвет — --table-divider`)
            assert.ok(row.allLeft, `${name}, ${part}: линия слева у каждой ячейки, кроме первой`)
            assert.equal(row.firstLeft, 0, `${name}, ${part}: у первой ячейки внешней черты слева нет`)
            assert.equal(row.lastRight, 0, `${name}, ${part}: у последней ячейки внешней черты справа нет`)
            assert.equal(row.anyRight, false, `${name}, ${part}: прежних рамок справа нет — линия одна`)
          }
          // Линия различима на фоне шапки (в тёмной теме --border-color на нём пропадал).
          assert.ok(r.headDistance >= 25, `${name}: линия в шапке неразличима с фоном ${r.headBg} (${r.headDistance})`)
          assert.deepEqual(errors, [])
        } finally { await close() }
      })
    }
  }

  for (const theme of ['light', 'dark']) {
    for (const [name, query, selector, ready] of OTHER_FAMILIES) {
      it(`${name}: линия между столбцами, внешней черты нет (${theme === 'light' ? 'светлая' : 'тёмная'} тема)`, async () => {
        const { page, errors, close } = await open(query, { theme })
        try {
          await page.locator(ready).first().waitFor({ timeout: 120000 })
          const r = await page.evaluate(probeTable, selector)
          for (const part of ['head', 'body']) {
            const row = r[part]
            assert.ok(row, `${name}: нет строки ${part}`)
            assert.equal(row.secondLeft, 1, `${name}, ${part}`)
            assert.equal(row.secondColor, DIVIDER[theme], `${name}, ${part}: цвет — --table-divider`)
            assert.ok(row.allLeft, `${name}, ${part}: линия слева у каждой ячейки, кроме первой`)
            assert.equal(row.firstLeft, 0, `${name}, ${part}: внешней черты слева нет`)
            assert.equal(row.lastRight, 0, `${name}, ${part}: внешней черты справа нет`)
            assert.equal(row.anyRight, false, `${name}, ${part}: прежних рамок справа нет`)
          }
          assert.ok(r.headDistance >= 25, `${name}: линия в шапке неразличима с фоном ${r.headBg} (${r.headDistance})`)
          assert.deepEqual(errors, [])
        } finally { await close() }
      })
    }
  }

  for (const [name, query, selector, ready, width] of OTHER_FAMILIES.filter((f) => f[4])) {
    it(`${name}: на телефоне (${width}) ячейки-карточки без линий слева`, async () => {
      const { page, errors, close } = await open(query, { width })
      try {
        await page.locator(ready).first().waitFor({ timeout: 120000 })
        const cards = await page.evaluate((sel) => [...document.querySelectorAll(`${sel} tr`)].flatMap((tr) =>
          [...tr.children].filter((c) => /^(TD|TH)$/.test(c.tagName)).slice(1)
            .map((c) => ({ c, s: getComputedStyle(c) }))
            .filter(({ s }) => s.display !== 'table-cell' && s.display !== 'none')
            .map(({ s }) => ({ display: s.display, left: parseFloat(s.borderLeftWidth) }))), selector)
        assert.ok(cards.length > 0, 'карточки на телефоне есть (иначе проверка пуста)')
        assert.deepEqual(cards.filter((c) => c.left !== 0), [])
        assert.deepEqual(errors, [])
      } finally { await close() }
    })
  }

  it('вне рабочего слоя («ВОРы и РД», .data-table без .ui-work) линия та же, внешней черты нет — в обеих темах', async () => {
    const [name, query, selector] = OUTSIDE_LAYER
    for (const theme of ['light', 'dark']) {
      const { page, errors, close } = await open(query, { theme })
      try {
        await page.locator(`${selector} tbody tr`).first().waitFor({ timeout: 120000 })
        assert.equal(await page.locator(selector).first().evaluate((t) => !!t.closest('.ui-work')), false, `${name}: таблица — вне рабочего слоя`)
        const r = await page.evaluate(probeTable, selector)
        for (const part of ['head', 'body']) {
          const row = r[part]
          assert.ok(row, `${name}: нет строки ${part}`)
          assert.equal(row.secondLeft, 1, `${theme}, ${part}`)
          assert.equal(row.secondColor, DIVIDER[theme], `${theme}, ${part}: цвет — --table-divider`)
          assert.ok(row.allLeft, `${theme}, ${part}`)
          assert.equal(row.firstLeft, 0, `${theme}, ${part}: внешней черты слева нет`)
          assert.equal(row.lastRight, 0, `${theme}, ${part}: внешней черты справа нет`)
          assert.equal(row.anyRight, false, `${theme}, ${part}: прежних рамок справа нет`)
        }
        assert.ok(r.headDistance >= 25, `${theme}: линия в шапке неразличима с фоном ${r.headBg} (${r.headDistance})`)
        assert.deepEqual(errors, [])
      } finally { await close() }
    }
  })

  it('токен --table-divider задан в обеих темах и не лежит в shared/ui/tokens.css', async () => {
    for (const theme of ['light', 'dark']) {
      const { page, close } = await open('route=/general/departments&latency=0', { theme })
      try {
        await page.locator('.departments-page h2').waitFor({ timeout: 120000 })
        const token = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--table-divider').trim())
        assert.equal(token, theme === 'light' ? '#d3dbe6' : '#4d5e75')
      } finally { await close() }
    }
    // shared/ui/tokens.css подключается только компонентами слоя: на страницах с таблицами переменной там не было бы.
    const shared = fs.readFileSync(path.join(ROOT, 'src', 'shared', 'ui', 'tokens.css'), 'utf8')
    assert.ok(!shared.includes('--table-divider'), 'токен — в src/index.css, не в shared/ui/tokens.css')
  })

  // Карточки телефона: подпись и значение — блоками, линий между «столбцами» быть не должно. Проверка общая: любая
  // ячейка таблицы рабочего слоя, у которой display уже не table-cell, не имеет линии слева.
  const cardsWithoutLines = () => [...document.querySelectorAll('.ui-work table')].flatMap((t) =>
    [...t.querySelectorAll('tr')].flatMap((tr) => {
      const cells = [...tr.children].filter((c) => /^(TD|TH)$/.test(c.tagName))
      return cells.slice(1)
        .map((c) => ({ c, s: getComputedStyle(c) }))
        .filter(({ s }) => s.display !== 'table-cell' && s.display !== 'none')
        .map(({ c, s }) => ({ table: t.className, display: s.display, left: parseFloat(s.borderLeftWidth), text: (c.textContent || '').trim().slice(0, 30) }))
    }))

  it('телефон (390): у ячеек-карточек реестра кабинета подрядчика линий слева нет', async () => {
    const { page, errors, close } = await open('latency=0', { width: 390, page: 'cabinet.html' })
    try {
      await page.locator('table.tenders-registry tbody tr').first().waitFor({ timeout: 120000 })
      const cards = await page.evaluate(cardsWithoutLines)
      assert.ok(cards.length > 0, 'карточки на телефоне есть (иначе проверка пуста)')
      assert.deepEqual(cards.filter((c) => c.left !== 0), [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('телефон (390): у карточек «Расценки материалов» (.sp-table) линий слева нет', async () => {
    const { page, errors, close } = await open('route=/tenders/materials/mat-p/pricing&items=20&cps=1&tenders=3&latency=0', { width: 390 })
    try {
      await page.locator('table.sp-table tbody tr').first().waitFor({ timeout: 120000 })
      const cards = await page.evaluate(cardsWithoutLines)
      assert.ok(cards.length > 0, 'карточки на телефоне есть (иначе проверка пуста)')
      assert.deepEqual(cards.filter((c) => c.left !== 0), [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
