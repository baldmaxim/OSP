// «Реестр по договорам» (/contracts/registry): вид раздела — как у других разделов (решение пользователя 29.10.2026),
// 11.11.2026 разгружен (решение пользователя: «сумбурный, непонятный, перегруженный», права те же).
//   • рабочий стиль (workUi.css, класс ui-work) и плотный вариант cr-dense на компьютере;
//   • шапка — одна строка: название с плиткой, отдел — один список («ОС и ГО» / ОС / ГО), справа действия (и «+ Заявка на
//     заключение ДП»); путь к общей папке — в окне «Документы» (24.11.2026);
//   • статусы — переключателями с числами; вкладок вида документа и «Все» нет (18.12.2026);
//   • панель — одной строкой: поиск и фильтры — одна высота; «Сбросить» — только при фильтре; фильтров «Тендер» и «Сверка Signal» нет;
//   • «Компактный вид» — переключатель (role="switch"), по умолчанию включён: столбцы и ширины — tests/tender/contracts-compact.test.mjs;
//   • страницы — один раз, под таблицей; над ней — только итог;
//   • договоры отделены друг от друга: каждый второй — подложкой, раскрытый договор и его область — одним блоком
//     (полоса акцентом слева у обеих строк); в таблице ничего мельче 11px;
//   • телефон: статусы — полосой с прокруткой вбок, карточки без подчёркивания.
// Правила — docs/UI_GUIDELINES.md, «Плотный вариант: реестр «Договоры и ДС»».
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const BASE = 'route=/contracts/registry&contracts=30&contractsDivision=1&contractsPaths=1&latency=0&shell=1'

describe('Договоры и ДС: вид раздела', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 300000 }, () => {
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

  const open = async (width, wait = '.contracts-table tbody tr.contract-row') => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width, height: 1000 } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    await page.goto(`${stand.url}?${BASE}`)
    await page.locator(wait).first().waitFor({ timeout: 120000 })
    return { page, errors, close: () => context.close().catch(() => {}) }
  }

  it('шапка в одну строку, панель одной высоты, «Сбросить» — только при фильтре', async () => {
    const { page, errors, close } = await open(1600)
    try {
      const root = page.locator('.contract-registry')
      assert.match(await root.getAttribute('class'), /\bui-work\b.*\bcr-dense\b/)
      assert.ok(await page.evaluate(() => document.body.classList.contains('ui-work-portal')), 'всплывающие списки — в рабочем стиле')

      const header = page.locator('.registry-header')
      assert.equal(await header.locator('h2 .ic-tile').count(), 1, 'плитка раздела у названия')
      assert.match(await header.locator('h2').innerText(), /Реестр по договорам/)
      assert.equal(await header.locator('.registry-dept .fdrop-trigger').innerText().then((t) => t.replace('▾', '').trim()), 'ОС и ГО')
      assert.doesNotMatch(await header.innerText(), /Путь к общей папке/, 'путь к общей папке — в окне «Документы»')
      assert.deepEqual(
        (await header.locator('.cr-header-actions > button').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim()),
        ['Документы', 'Компактный вид', '+ Заявка на заключение ДП', '+ Добавить договор'],
      )
      // Одна строка: название, охват и действия — на одной высоте.
      const rows = await header.evaluate((h) => {
        const top = (el) => Math.round(el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2)
        return [top(h.querySelector('h2')), top(h.querySelector('.registry-dept')), top(h.querySelector('.btn-primary'))]
      })
      assert.ok(Math.max(...rows) - Math.min(...rows) <= 2, `шапка в одну строку: ${rows}`)

      // Статусы — переключателями одной строкой, вкладок вида документа нет; «Удаленные» — справа.
      const tabsRow = await page.locator('.status-tabs.cr-tabs').evaluate((t) => ({
        kinds: [...t.querySelectorAll('.cr-kind-tab')].map((b) => b.firstChild.textContent.trim()),
        lines: new Set([...t.querySelectorAll('.cr-status-chip')].map((b) => Math.round(b.getBoundingClientRect().top + b.getBoundingClientRect().height / 2))).size,
        deletedRight: (() => {
          const chips = [...t.querySelectorAll('.cr-status-chip')]
          const del = t.querySelector('.cr-status-chip.tab-deleted').getBoundingClientRect()
          return chips.every((c) => c.classList.contains('tab-deleted') || c.getBoundingClientRect().right < del.left)
        })(),
      }))
      assert.deepEqual(tabsRow, { kinds: [], lines: 1, deletedRight: true })

      // Панель: поиск и фильтры — одна высота (32px в плотном варианте); вида документа в ней нет.
      assert.equal(await page.locator('.cr-toolbar .rf-doc-kind').count(), 0)
      const heights = await page.locator('.cr-toolbar').evaluate((t) => [
        t.querySelector('.cr-search'), ...t.querySelectorAll('.fdrop-trigger'), ...t.querySelectorAll('.qfilter'),
      ].map((el) => Math.round(el.getBoundingClientRect().height)))
      assert.deepEqual([...new Set(heights)], [32], `высоты: ${heights}`)
      assert.equal(await page.locator('.cr-toolbar .cr-filter-clear').count(), 0, 'без фильтров «Сбросить» нет')
      assert.equal(await page.locator('.cr-toolbar .qfilter').count(), 0, '«Наши договоры», «Просрочено», «Не в Larix», «Сверка Signal» убраны')
      assert.equal(await page.locator('.cr-toolbar .cr-tender-filter').count(), 0, 'фильтра «Тендер» нет')
      await page.locator('.cr-search').fill('нет такого')
      await page.locator('.cr-toolbar .cr-filter-clear').click()
      assert.equal(await page.locator('.cr-search').inputValue(), '')
      assert.equal(await page.locator('.cr-toolbar .cr-filter-clear').count(), 0)

      // «Компактный вид» — переключатель (role="switch"), по умолчанию включён; подробности — contracts-compact.test.mjs.
      const compact = page.locator('.cr-header-actions [role="switch"]', { hasText: 'Компактный вид' })
      assert.equal(await compact.getAttribute('aria-checked'), 'true')
      await page.locator('.contracts-table.is-compact').waitFor()

      // Страницы — один раз, под таблицей; над ней — только итог.
      assert.equal(await page.locator('.registry-pagination.is-top .rp-controls').count(), 0)
      assert.equal(await page.locator('.registry-pagination.is-bottom .rp-controls').count(), 1)
      assert.equal(await page.locator('.registry-pagination.is-bottom .rp-info').count(), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('договоры отделены: подложка через один, раскрытый — одним блоком, ничего мельче 11px, в строке нет значков путей', async () => {
    const { page, errors, close } = await open(1600)
    try {
      const rows = page.locator('.contracts-table tbody tr.contract-row')
      assert.deepEqual(await rows.evaluateAll((els) => els.slice(0, 4).map((r) => r.classList.contains('is-alt'))), [false, true, false, true])
      const bg = await rows.evaluateAll((els) => els.slice(0, 2).map((r) => getComputedStyle(r.cells[1]).backgroundColor))
      assert.notEqual(bg[0], bg[1], 'у второго договора — своя подложка')

      // Мельче 11px в таблице ничего нет (раньше подписи были 9–10px) — ни в компактном виде, ни в полном.
      // Стрелки списков (▾, ⇅) — значки, не текст.
      const tooSmall = () => page.locator('.contracts-table').evaluate((t) => [...t.querySelectorAll('thead *, tbody tr.contract-row *')]
        .filter((el) => [...el.childNodes].some((n) => n.nodeType === 3 && /[0-9A-Za-zА-Яа-яЁё]/.test(n.textContent)))
        .map((el) => ({ text: el.textContent.trim().slice(0, 30), px: parseFloat(getComputedStyle(el).fontSize) }))
        .filter((x) => x.px < 11))
      assert.deepEqual(await tooSmall(), [])
      await page.locator('.cr-header-actions [role="switch"]').click()
      await page.locator('.contracts-table:not(.is-compact)').waitFor()
      assert.deepEqual(await tooSmall(), [])
      // Заголовок «Сумма» — вправо, как сами суммы (и без «Статуса» с «Юристом», и с ними).
      assert.equal(await page.locator('.contracts-table thead th.th-col-amount').evaluate((th) => getComputedStyle(th).textAlign), 'right')
      await page.locator('.contracts-table .ds-toggle').first().waitFor()

      // Значков путей, «ПС» и ID в строке договора нет (они — в карточке); пути строками с адресом тоже не выводятся.
      assert.equal(await page.locator('.contracts-table tr.contract-row :is(.cmarks, .dlm, .ca-mark, .cds-id, .cpaths, .fpath, .larix-badge)').count(), 0)

      // Раскрытый договор и его область — один блок: полоса акцентом слева у обеих строк.
      await rows.first().locator('.ds-toggle').click()
      const expanded = page.locator('.contracts-table tbody tr.contract-expanded-row')
      await expanded.waitFor()
      const bars = await page.evaluate(() => {
        const row = document.querySelector('.contracts-table tbody tr.contract-row.is-expanded')
        return [getComputedStyle(row.cells[0]).boxShadow, getComputedStyle(row.nextElementSibling.cells[0]).boxShadow]
      })
      for (const b of bars) assert.match(b, /3px 0px 0px 0px inset/, `полоса слева: ${b}`)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('телефон: статусы — полосой с прокруткой, карточки без подчёркивания', async () => {
    const { page, errors, close } = await open(390, '.mcard')
    try {
      const strip = (sel, item) => page.locator(sel).evaluate((t, it) => ({
        lines: new Set([...t.querySelectorAll(it)].map((b) => Math.round(b.getBoundingClientRect().top))).size,
        scrolls: t.scrollWidth > t.clientWidth,
      }), item)
      assert.equal(await page.locator('.cr-kind-tabs, .cr-kind-tab').count(), 0, 'вкладок вида документа нет')
      assert.deepEqual(await strip('.cr-status-chips', '.cr-status-chip'), { lines: 1, scrolls: true })
      assert.equal(await page.locator('.mcard').first().evaluate((c) => getComputedStyle(c).textDecorationLine), 'none')
      assert.equal(await page.locator('.contract-registry').getAttribute('class').then((c) => /cr-dense/.test(c)), false, 'плотный вариант — только на компьютере')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
