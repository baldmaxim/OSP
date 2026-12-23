// Общая табличная основа src/shared/ui/registry-table и примитивы действий.
// Без браузера — помощники сортировки и разметка таблицы (серверная отрисовка через Vite): колонки, colSpan, классы.
// Chromium — стенд tests/tender/ui, блоки «Реестр» и «Действия» на /__shared-ui (shared-ui-registry.jsx).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import { nextSort, compareRegistryValues } from '../../src/shared/ui/registry-table/sort.js'

describe('Основа реестров: помощники сортировки', () => {
  it('nextSort: тот же столбец — обратный порядок, новый — с направления первого нажатия', () => {
    assert.deepEqual(nextSort({ key: 'num', dir: 'asc' }, 'num', 'asc'), { key: 'num', dir: 'desc' })
    assert.deepEqual(nextSort({ key: 'num', dir: 'desc' }, 'num', 'asc'), { key: 'num', dir: 'asc' })
    assert.deepEqual(nextSort({ key: 'num', dir: 'asc' }, 'date', 'desc'), { key: 'date', dir: 'desc' })
    assert.deepEqual(nextSort(null, 'num'), { key: 'num', dir: 'asc' })
  })

  it('compareRegistryValues: пустые — в конце при любом направлении; строки — по-русски и с числами; числа и даты — по значению', () => {
    const sorted = (values, dir) => [...values].sort((a, b) => compareRegistryValues(a, b, { dir }))
    assert.deepEqual(sorted([null, 10, 2, undefined, -5], 'asc'), [-5, 2, 10, null, undefined])
    assert.deepEqual(sorted([null, 10, 2, -5], 'desc'), [10, 2, -5, null])
    assert.deepEqual(sorted(['', 'Ярус 2', 'ель 10', 'Ель 9', 'ёж'], 'asc'), ['ёж', 'Ель 9', 'ель 10', 'Ярус 2', ''])
    assert.deepEqual(sorted(['2026-12-01', '', '2025-01-31'], 'desc'), ['2026-12-01', '2025-01-31', ''])
    const early = new Date('2026-01-01')
    const late = new Date('2026-12-01')
    assert.deepEqual(sorted([late, early], 'asc'), [early, late])
    assert.equal(compareRegistryValues(NaN, null), 0)
    assert.equal(compareRegistryValues(0, null) < 0, true, 'ноль — не пустое значение')
  })
})

describe('Основа реестров: разметка таблицы', () => {
  let vite
  let RegistryTable
  before(async () => {
    vite = await createServer({
      configFile: false, root: REPO, logLevel: 'error', appType: 'custom', plugins: [react()],
      ...(process.env.PSDC_VITE_CACHE ? { cacheDir: `${process.env.PSDC_VITE_CACHE}-ssr` } : {}),
      server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true, include: [] },
    })
    ;({ RegistryTable } = await vite.ssrLoadModule(path.join(REPO, 'src', 'shared', 'ui', 'registry-table', 'index.js')))
  })
  after(async () => { await vite?.close() })

  const columns = [
    { key: 'num', header: '№', headerTitle: 'Номер', sortKey: 'num', headerClassName: 'own-th', colClassName: 'own-col', cellClassName: 'own-td', cell: (row) => row.num },
    false,
    { key: 'sum', header: 'Сумма', money: true, align: 'end', cell: (row) => row.sum, cellProps: () => ({ className: 'from-row', title: 'сумма' }) },
    { key: 'act', header: h('span', { className: 'ui-sr-only' }, 'Открыть'), role: 'actions', phoneLabel: null, cell: () => 'x' },
  ]
  const rows = [{ id: 'a', num: 1, sum: 10 }, { id: 'b', num: 2, sum: 20 }]
  const render = (props) => renderToStaticMarkup(h(RegistryTable, { label: 'Список', columns, rows, rowKey: (row) => row.id, ...props }))
  const count = (html, re) => (html.match(re) || []).length

  it('col, th и td — из одного описания; ложные элементы списка колонок пропускаются; классы — только из описания', () => {
    const html = render({ sort: { key: 'num', dir: 'asc' }, onSort: () => {} })
    assert.equal(count(html, /<col[\s/>]/g), 3)
    assert.equal(count(html, /<th[\s>]/g), 3)
    assert.equal(count(html, /<td[\s>]/g), 6)
    assert.match(html, /<col class="own-col"\/>/)
    assert.match(html, /<th class="sortable-th is-sorted own-th" aria-sort="ascending" title="Номер\. Нажмите для сортировки">/)
    assert.match(html, /<th data-align="end">Сумма<\/th>/, 'у несортируемого без своих классов атрибута class нет')
    assert.match(html, /<td class="own-td">1<\/td>/)
    assert.match(html, /<td data-align="end" class="ui-money from-row" title="сумма">10<\/td>/)
    assert.match(html, /<td class="actions-cell">x<\/td>/)
    assert.ok(!/data-label/.test(html), 'data-label — только у карточек телефона')
    assert.ok(!/tabindex/i.test(html))
  })

  it('свои классы сортируемого заголовка и кнопки; ключ без столбца не активирует ни один заголовок', () => {
    const html = render({ sort: { key: 'start', dir: 'desc' }, sortClassNames: { header: 'th-s', active: 'th-a', button: 'btn-s' } })
    assert.match(html, /<th class="th-s own-th" title=/)
    assert.match(html, /<button type="button" class="sh-registry-sort btn-s">/)
    assert.ok(!/aria-sort|th-a|↑|↓/.test(html))
  })

  it('карточки телефона: data-label из phoneLabel или текстового заголовка', () => {
    const html = render({ phone: 'cards' })
    assert.equal(count(html, /data-label="№"/g), 2)
    assert.equal(count(html, /data-label="Сумма"/g), 2)
    assert.equal(count(html, /data-label=/g), 4)
    assert.match(html, /<table class="sh-registry sh-registry--cards"/)
  })

  it('пустой список и раскрытая строка — на всю ширину таблицы; aria-controls — только у раскрытой', () => {
    assert.match(render({ rows: [], empty: 'Пусто' }), /<td colSpan="3" class="no-data sh-registry-empty">Пусто<\/td>/i)
    const toggles = []
    const html = render({
      columns: [...columns, { key: 'more', header: 'Ещё', cell: (row, ctx) => { toggles.push(ctx.toggleProps()); return null } }],
      expand: {
        isOpen: (row) => row.id === 'b', onToggle: () => {}, idPrefix: 'parts-', render: (row, { id, colSpan }) => `${id}/${colSpan}`,
        detailRowProps: () => ({ className: 'own-detail', 'data-detail': 'yes' }), detailCellProps: () => ({ className: 'own-cell' }),
      },
    })
    assert.equal(toggles.length, 2)
    assert.deepEqual([toggles[0]['aria-expanded'], toggles[0]['aria-controls']], [false, undefined])
    assert.deepEqual([toggles[1]['aria-expanded'], toggles[1]['aria-controls']], [true, 'parts-b'])
    assert.match(html, /<tr class="vt-part own-detail" data-detail="yes" id="parts-b"><td class="own-cell" colSpan="4">parts-b\/4<\/td><\/tr>/i)
    assert.equal(count(html, /vt-part/g), 1)
  })

  it('загрузка и ошибка — в той же обёртке вместо таблицы', () => {
    const loading = render({ status: 'loading', containerClassName: 'own-box' })
    assert.match(loading, /^<div class="table-container sh-registry-scroll own-box" role="region" aria-label="Список">/)
    assert.match(loading, /role="status"/)
    assert.match(loading, /Загружаем записи…/)
    assert.ok(!/<table/.test(loading))
    const failed = render({ status: 'error', error: 'Нет связи' })
    assert.match(failed, /<div class="sh-registry-error" role="alert">Нет связи<\/div>/)
    assert.ok(!/<table/.test(failed))
  })
})

const launch = browserLaunchOptions()

describe('Основа реестров на стенде /__shared-ui', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  async function open({ viewport = { width: 1280, height: 900 }, theme = 'light' } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()) })
    await page.goto(`${stand.url}?route=/__shared-ui`)
    await page.locator('[data-case="registry-main"] table').waitFor({ timeout: 120000 })
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    return { page, errors, main: page.locator('[data-case="registry-main"]'), close: () => context.close().catch(() => {}) }
  }
  const ids = (main) => main.locator('tbody tr[data-row]').evaluateAll((rows) => rows.map((row) => row.dataset.row))
  const sorted = (main) => main.locator('th').evaluateAll((ths) => ths.map((th) => th.getAttribute('aria-sort')))

  it('сортировка: мышью по всей ячейке и с клавиатуры; aria-sort и стрелка — только у активного столбца', async () => {
    const { page, errors, main, close } = await open()
    try {
      assert.deepEqual(await ids(main), ['r1', 'r2', 'r3'])
      assert.deepEqual(await sorted(main), [null, null, null, null, null])
      // Щелчок в угол ячейки, мимо кнопки.
      await main.locator('th').nth(0).click({ position: { x: 2, y: 2 } })
      assert.deepEqual(await ids(main), ['r3', 'r1', 'r2'])
      assert.deepEqual(await sorted(main), ['ascending', null, null, null, null])
      assert.equal((await main.locator('th').nth(0).innerText()).trim(), '№ ↑')
      await main.getByRole('button', { name: '№' }).press('Enter')
      assert.deepEqual(await ids(main), ['r2', 'r1', 'r3'])
      assert.deepEqual(await sorted(main), ['descending', null, null, null, null])
      // Пробелом по другому столбцу: пустая сумма — в конце, первое нажатие — по убыванию.
      await main.getByRole('button', { name: 'Сумма' }).press('Space')
      assert.deepEqual(await ids(main), ['r3', 'r1', 'r2'])
      assert.deepEqual(await sorted(main), [null, null, 'descending', null, null])
      assert.equal((await main.locator('th').nth(0).innerText()).trim(), '№', 'у неактивного столбца значка нет')
      assert.match(await main.locator('th').nth(3).getAttribute('title'), /^Дата записи\. Нажмите для сортировки$/)
      // Кнопка заголовка выглядит текстом заголовка, фокус с клавиатуры виден.
      await page.keyboard.press('Tab')
      const look = await main.locator('th').nth(3).locator('button').evaluate((button) => {
        const own = getComputedStyle(button)
        const th = getComputedStyle(button.parentElement)
        return { focused: document.activeElement === button, outline: own.outlineStyle, sameFont: own.fontSize === th.fontSize && own.fontWeight === th.fontWeight, border: own.borderTopWidth }
      })
      assert.deepEqual(look, { focused: true, outline: 'solid', sameFont: true, border: '0px' })
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('раскрытие: aria-expanded и aria-controls на строку с частями; стрелка — по средней линии первой строки', async () => {
    const { page, errors, main, close } = await open()
    try {
      const toggles = main.getByRole('button', { name: 'Показать части' })
      assert.equal(await toggles.count(), 2, 'у записи без частей кнопки нет')
      const first = toggles.first()
      assert.equal(await first.getAttribute('aria-expanded'), 'false')
      assert.equal(await first.getAttribute('aria-controls'), null)
      await first.press('Enter')
      assert.equal(await first.getAttribute('aria-expanded'), 'true')
      const id = await first.getAttribute('aria-controls')
      assert.equal(id, 'demo-parts-r1')
      assert.equal(await page.locator(`#${id}`).innerText(), 'Частей: 2')
      assert.equal(await page.locator(`#${id} > td`).getAttribute('colspan'), '5')
      const gap = await main.locator('tr[data-row="r1"] .sh-registry-lead').evaluate((lead) => {
        const button = lead.querySelector('button').getBoundingClientRect()
        const body = lead.querySelector('.sh-registry-lead__body')
        const range = document.createRange()
        range.selectNodeContents(body)
        const line = range.getClientRects()[0]
        return { shift: Math.abs((button.top + button.height / 2) - (line.top + line.height / 2)), beside: line.left >= button.right }
      })
      assert.ok(gap.shift <= 1, `центр стрелки от середины первой строки: ${gap.shift}`)
      assert.ok(gap.beside)
      await first.click()
      assert.equal(await page.locator(`#${id}`).count(), 0)
      assert.equal(await first.getAttribute('aria-controls'), null)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('пусто, загрузка и ошибка', async () => {
    const { page, errors, close } = await open()
    try {
      const empty = page.locator('[data-case="registry-empty"] td.no-data')
      assert.equal(await empty.innerText(), 'Записей нет.')
      assert.equal(await empty.getAttribute('colspan'), '2')
      await page.locator('[data-case="registry-loading"]').getByRole('status').filter({ hasText: 'Загружаем записи…' }).waitFor()
      const alert = page.locator('[data-case="registry-error"]').getByRole('alert')
      assert.match(await alert.innerText(), /Не удалось прочитать список/)
      assert.ok(await alert.getByRole('button', { name: 'Повторить' }).isVisible())
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('длинный список: в DOM — окно строк, прокруткой достаётся последняя', async () => {
    const { page, errors, close } = await open()
    try {
      const box = page.locator('[data-case="registry-virtual"]')
      const rows = box.locator('tbody tr:not(.vt-spacer)')
      assert.ok(await rows.count() < 120, `строк в DOM: ${await rows.count()}`)
      assert.equal(await box.locator('tr.vt-spacer > td').first().getAttribute('colspan'), '2')
      for (let i = 0; i < 20 && !(await box.getByText('Запись 300', { exact: true }).count()); i++) {
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
        await page.waitForTimeout(100)
      }
      await box.getByText('Запись 300', { exact: true }).waitFor()
      assert.ok(await rows.count() < 120)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('1280 — таблица без своей остановки Tab; 390 — карточки с подписями, без вертикальных линий и прокрутки страницы', async () => {
    const wide = await open()
    try {
      const region = wide.main.getByRole('region', { name: 'Записи стенда' })
      assert.equal(await region.getAttribute('tabindex'), null)
      assert.ok(await wide.main.locator('thead').isVisible())
    } finally { await wide.close() }
    const { page, errors, main, close } = await open({ viewport: { width: 390, height: 844 } })
    try {
      assert.equal(await main.locator('thead').isVisible(), false)
      const card = await main.locator('tr[data-row="r1"]').evaluate((row) => [...row.children].map((td) => {
        const css = getComputedStyle(td)
        const label = getComputedStyle(td, '::before').content
        return { display: css.display, align: css.textAlign === 'start' ? 'left' : css.textAlign, left: css.borderLeftWidth, label: label === 'none' ? null : label.replaceAll('"', ''), right: Math.round(td.getBoundingClientRect().right) }
      }))
      assert.deepEqual(card.map((c) => c.label), ['№', 'Название', 'Сумма', null, null], 'подпись — только у текстовых заголовков и phoneLabel')
      for (const cell of card) {
        assert.equal(cell.display, 'block')
        assert.equal(cell.left, '0px')
        if (cell.label) assert.equal(cell.align, 'left', cell.label)
        assert.ok(cell.right <= 390, `ячейка за краем: ${cell.right}`)
      }
      const region = main.getByRole('region', { name: 'Записи стенда' })
      assert.ok(await region.evaluate((box) => box.scrollWidth <= box.clientWidth), 'карточки не шире обёртки')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('обёртка шире содержимого не получает tabindex, а прокручиваемая — получает', async () => {
    const { page, errors, close } = await open({ viewport: { width: 900, height: 900 } })
    try {
      const region = page.locator('[data-case="registry-empty"] [role="region"]')
      assert.equal(await region.getAttribute('tabindex'), null)
      await region.evaluate((box) => { box.querySelector('table').style.minWidth = '80rem' })
      await page.waitForFunction(() => document.querySelector('[data-case="registry-empty"] [role="region"]').tabIndex === 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('значки действий: имя, подсказка, размеры, ссылки, недоступное, фокус', async () => {
    const { page, errors, close } = await open()
    try {
      const block = page.locator('[data-stand-block="actions"]')
      const size = async (name) => {
        const box = await block.getByLabel(name, { exact: true }).boundingBox()
        return [Math.round(box.width), Math.round(box.height)]
      }
      assert.deepEqual(await size('Изменить'), [28, 28])
      assert.deepEqual(await size('Изменить, плотно'), [26, 26])
      assert.deepEqual(await size('Изменить, в ячейке'), [24, 24])
      const remove = block.getByRole('button', { name: 'Удалить запись' })
      assert.equal(await remove.getAttribute('title'), 'В корзину')
      assert.equal(await remove.getAttribute('class'), 'btn-icon sh-icon-action sh-icon-action--danger btn-delete')
      assert.equal(await block.getByRole('button', { name: 'Изменить', exact: true }).getAttribute('title'), 'Изменить')
      assert.ok(await block.getByRole('button', { name: 'Недоступно' }).isDisabled())
      assert.equal(await block.getByRole('link', { name: 'Открыть карточку' }).getAttribute('href'), '/stand/card')
      const outer = block.getByRole('link', { name: 'Открыть документ' })
      assert.equal(await outer.getAttribute('target'), '_blank')
      assert.equal(await outer.getAttribute('rel'), 'noopener noreferrer')
      await block.getByRole('button', { name: 'Изменить', exact: true }).focus()
      await page.keyboard.press('Tab')
      const focused = block.getByRole('button', { name: 'Изменить, плотно' })
      assert.equal(await focused.evaluate((el) => document.activeElement === el && getComputedStyle(el).outlineStyle), 'solid')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('кнопка значимого действия: одна строка на всю ширину, контраст 4,5:1 в обеих темах, видимый фокус; на телефоне не ниже 40px', async () => {
    for (const theme of ['light', 'dark']) {
      const { page, errors, close } = await open({ theme })
      try {
        const link = page.getByRole('link', { name: 'Перейти к записи № 7' })
        const look = await link.evaluate((el) => {
          const rgb = (css) => {
            const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
            probe.fillStyle = css
            probe.fillRect(0, 0, 1, 1)
            return [...probe.getImageData(0, 0, 1, 1).data].slice(0, 3)
          }
          const lum = (c) => c.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 })
            .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0)
          const css = getComputedStyle(el)
          const [hi, lo] = [lum(rgb(css.color)), lum(rgb(css.backgroundColor))].sort((a, b) => b - a)
          return {
            contrast: (hi + 0.05) / (lo + 0.05),
            width: el.getBoundingClientRect().width,
            height: el.getBoundingClientRect().height,
            arrow: el.querySelector('svg').getBoundingClientRect().left > el.getBoundingClientRect().left + el.getBoundingClientRect().width / 2,
          }
        })
        assert.ok(look.contrast >= 4.5, `${theme}: контраст ${look.contrast}`)
        assert.equal(Math.round(look.width), 192, 'block — на всю ширину обёртки 12rem')
        assert.equal(Math.round(look.height), 32, 'подпись в одну строку')
        assert.ok(look.arrow, 'стрелка справа')
        await page.getByRole('link', { name: 'Открыть документ' }).focus()
        await page.keyboard.press('Tab')
        assert.equal(await link.evaluate((el) => document.activeElement === el && getComputedStyle(el).outlineStyle), 'solid')
        assert.equal(await page.getByRole('button', { name: 'Обычная кнопка' }).getAttribute('type'), 'button')
        assert.deepEqual(errors, [])
      } finally { await close() }
    }
    const phone = await open({ viewport: { width: 390, height: 844 } })
    try {
      const box = await phone.page.getByRole('link', { name: 'Перейти к записи № 7' }).boundingBox()
      assert.ok(box.height >= 40, `высота на телефоне: ${box.height}`)
    } finally { await phone.close() }
  })
})
