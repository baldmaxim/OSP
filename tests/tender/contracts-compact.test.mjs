// «Реестр по договорам» (/contracts/registry), этап Р-а волны «ДС под договором» (18.12.2026, решения владельца):
//   • «Компактный вид» — переключатель (role="switch", aria-checked), по умолчанию включён; скрывает «Статус», «Юрист» и «Принят в
//     работу» — столбцы не рендерятся, а не прячутся стилем (<col>, <th>, <td> из одного набора); выбор переживает обновление
//     страницы (ключ contracts-compact), прежний ключ кнопки (contracts-hide-tail-columns) стирается;
//   • четыре набора ширин (полный, компактный, узкий, узкий + компактный): сумма 100 %, горизонтальной прокрутки таблицы нет на 1280,
//     1440 и в узком месте (< 1240);
//   • «Сумма» — одно число: действующая сумма ДП (с учётом завершённых ДС, без них — сумма документа: ПСДЦ, иначе ручная); ни
//     подписей, ни тегов, ни второй строки; сортировка — по тому же числу;
//   • в строке нет ID, значков путей и «ПС», нижней строки отметок, бейджа числа приложений; контрагент — только имена, сводку
//     документов контрагентов реестр не грузит (с этапа Р-б файлов — понятийных соглашений — тоже); фильтров «Тендер» и «Сверка Signal» нет;
//   • телефон: те же правила — без ID, «ПСДЦ», значков документов контрагента и строки «Сумма ДГП», сумма одним числом.
// Стенд: contracts=30 (у каждого третьего — ДС), contractsDivision=1 (у договора ctr-2 три ДС), contractsPaths=1 (пути у ctr-1, 2, 4).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const BASE = 'route=/contracts/registry&contracts=30&contractsDivision=1&contractsPaths=1&latency=0'
// Доли столбцов каждого из четырёх наборов, % (те же числа — таблица в docs/UI_GUIDELINES.md и tests/contracts/registry-widths.test.mjs).
const WIDTHS = {
  full: { num: 3, object: 9, ds: 15, counterparty: 12, work: 18, amount: 10, status: 9, lawyer: 9, accepted: 7, actions: 8 },
  narrow: { object: 11, ds: 16, counterparty: 13, work: 21, amount: 11, status: 10, lawyer: 9, actions: 9 },
  compact: { num: 3, object: 11, ds: 20, counterparty: 19, work: 28, amount: 11, actions: 8 },
  narrowCompact: { object: 12, ds: 20, counterparty: 20, work: 28, amount: 11, actions: 9 },
}
const setName = (cls) => (/\bis-narrow\b/.test(cls) ? (/\bis-compact\b/.test(cls) ? 'narrowCompact' : 'narrow') : (/\bis-compact\b/.test(cls) ? 'compact' : 'full'))
// Допуск ±0,3 п. п.: ширина столбца в долях таблицы должна совпасть с объявленной, а не растянуться браузером под 100 %.
const checkShares = (l, name) => {
  const want = WIDTHS[setName(l.cls)]
  assert.deepEqual(Object.keys(l.shares).sort(), Object.keys(want).sort(), `${name}: набор столбцов`)
  for (const [key, pct] of Object.entries(want)) assert.ok(Math.abs(l.shares[key] - pct) <= 0.3, `${name}: столбец ${key} — ${l.shares[key]} %, ожидалось ${pct} %`)
}

describe('Договоры и ДС: «Компактный вид», ширины, сумма одним числом', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  const open = async (width = 1600, { wait = '.contracts-table tbody tr.contract-row', query = BASE } = {}) => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width, height: 1000 } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', (d) => d.accept())
    await page.goto(`${stand.url}?${query}`)
    await page.locator(wait).first().waitFor({ timeout: 120000 })
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  const switchOf = (page) => page.locator('.cr-header-actions [role="switch"]')
  const headers = (page) => page.locator('.contracts-table thead th').evaluateAll((els) => els.map((th) => th.innerText.replace(/[▲▼⇅▾]/g, '').replace(/\s+/g, ' ').trim()))
  const rowOf = (page, number) => page.locator('.contracts-table tbody tr.contract-row', { hasText: new RegExp(`№ ${number.replace('/', '\\/')}(?![0-9])`) }).first()
  // Сведения о таблице: набор столбцов и ширины, горизонтальная прокрутка контейнера.
  const layout = (page) => page.evaluate(() => {
    const box = document.querySelector('.table-container')
    const table = box.querySelector('table.contracts-table')
    const cols = [...table.querySelectorAll('colgroup col')]
    const ths = [...table.querySelectorAll('thead th')]
    const firstRow = table.querySelector('tbody tr.contract-row')
    const tableWidth = table.getBoundingClientRect().width
    return {
      cls: table.className.replace('contracts-table contracts-table-compact', '').trim(),
      cols: cols.map((c) => c.className),
      counts: [cols.length, ths.length, firstRow.cells.length],
      shares: Object.fromEntries(cols.map((c) => [c.className.replace(/^cg-/, ''), Math.round(c.getBoundingClientRect().width / tableWidth * 1000) / 10])),
      scrollX: box.scrollWidth - box.clientWidth,
      overflowCells: [...table.querySelectorAll('thead th, tbody tr.contract-row td')].filter((td) => td.scrollWidth > td.clientWidth + 1)
        .map((td) => `${td.tagName}.${td.className}: ${td.scrollWidth}>${td.clientWidth}`),
      pageScrollX: document.documentElement.scrollWidth - window.innerWidth,
    }
  })

  it('по умолчанию включён: переключатель с aria-checked, нет «Статуса», «Юриста» и «Принят в работу»; выключили — столбцы на месте', async () => {
    const { page, errors, close } = await open(1600)
    try {
      const sw = switchOf(page)
      assert.equal(await sw.count(), 1)
      assert.equal(await sw.innerText().then((t) => t.trim()), 'Компактный вид')
      assert.equal(await sw.getAttribute('aria-checked'), 'true')
      assert.equal(await page.locator('.cr-header-actions .btn-view-toggle', { hasText: /Все столбцы|Скрыть столбцы/ }).count(), 0, 'прежней кнопки нет')
      assert.deepEqual(await headers(page), ['№', 'Объект', 'Договор / № ДС', 'Контрагент', 'Работы Все подразделения', 'Сумма', ''])
      assert.equal(await page.locator('.contracts-table td.cell-status, .contracts-table td.cell-lawyer, .contracts-table td.cell-date').count(), 0, 'ячеек нет, а не спрятаны')
      const compact = await layout(page)
      assert.match(compact.cls, /\bis-compact\b/)
      assert.deepEqual(compact.cols, ['cg-num', 'cg-object', 'cg-ds', 'cg-counterparty', 'cg-work', 'cg-amount', 'cg-actions'])
      assert.deepEqual(compact.counts, [7, 7, 7])
      checkShares(compact, 'компактный, 1600px')

      await sw.click()
      assert.equal(await sw.getAttribute('aria-checked'), 'false')
      assert.deepEqual(await headers(page), ['№', 'Объект', 'Договор / № ДС', 'Контрагент', 'Работы Все подразделения', 'Сумма', 'Статус', 'Юрист', 'Принят в работу', ''])
      const full = await layout(page)
      assert.doesNotMatch(full.cls, /\bis-compact\b/)
      assert.deepEqual(full.cols, ['cg-num', 'cg-object', 'cg-ds', 'cg-counterparty', 'cg-work', 'cg-amount', 'cg-status', 'cg-lawyer', 'cg-accepted', 'cg-actions'])
      assert.deepEqual(full.counts, [10, 10, 10])
      checkShares(full, 'полный, 1600px')
      // Раскрытие строки на всю таблицу — тем же числом столбцов.
      await rowOf(page, '2/26').locator('.ds-toggle').click()
      assert.equal(await page.locator('.contract-expanded-row > td').getAttribute('colspan'), '10')
      await sw.click()
      assert.equal(await page.locator('.contract-expanded-row > td').getAttribute('colspan'), '7')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('выбор переживает обновление страницы; прежний ключ «Скрыть столбцы» стирается; на телефоне переключателя нет', async () => {
    const { page, errors, close } = await open(1600)
    try {
      assert.equal(await page.evaluate(() => localStorage.getItem('contracts-compact')), null, 'пока не выбирали — ничего не записано, вид включён')
      await switchOf(page).click()
      assert.equal(await page.evaluate(() => localStorage.getItem('contracts-compact')), '0')
      await page.reload()
      await page.locator('.contracts-table tbody tr.contract-row').first().waitFor({ timeout: 60000 })
      assert.equal(await switchOf(page).getAttribute('aria-checked'), 'false', 'выбор помнит браузер')
      assert.equal(await page.locator('.contracts-table thead th', { hasText: 'Юрист' }).count(), 1)
      await switchOf(page).click()
      await page.reload()
      await page.locator('.contracts-table tbody tr.contract-row').first().waitFor({ timeout: 60000 })
      assert.equal(await switchOf(page).getAttribute('aria-checked'), 'true')

      // Прежний ключ кнопки «Скрыть столбцы» при загрузке стирается и на выбор не влияет.
      await page.evaluate(() => { localStorage.setItem('contracts-hide-tail-columns', '0'); localStorage.setItem('contracts-doc-kind', 'amendments') })
      await page.reload()
      await page.locator('.contracts-table tbody tr.contract-row').first().waitFor({ timeout: 60000 })
      assert.equal(await page.evaluate(() => localStorage.getItem('contracts-hide-tail-columns')), null)
      assert.equal(await page.evaluate(() => localStorage.getItem('contracts-doc-kind')), null)
      assert.equal(await switchOf(page).getAttribute('aria-checked'), 'true', 'вид остаётся включённым')
      assert.deepEqual(errors, [])
    } finally { await close() }

    const phone = await open(390, { wait: '.mcard' })
    try {
      assert.equal(await phone.page.locator('.cr-header-actions [role="switch"]').count(), 0)
      assert.equal(await phone.page.locator('.contracts-table').count(), 0, 'на телефоне — карточки, таблицы нет')
      assert.deepEqual(phone.errors, [])
    } finally { await phone.close() }
  })

  it('четыре набора ширин: сумма 100 %, горизонтальной прокрутки нет на 1440, 1280 и в узком месте', async () => {
    const cases = [
      // [ширина окна, компактный вид, узкий набор?, число столбцов]
      [1440, false, false, 10], [1440, true, false, 7],
      [1280, false, false, 10], [1280, true, false, 7],
      [1180, false, true, 8], [1180, true, true, 6],
      [1000, false, true, 8], [1000, true, true, 6],
    ]
    for (const [width, compact, narrow, count] of cases) {
      const { page, errors, close } = await open(width)
      try {
        // Выбор вида — как у человека: он лежит в localStorage и переживает обновление страницы.
        await page.evaluate((c) => localStorage.setItem('contracts-compact', c ? '1' : '0'), compact)
        await page.reload()
        await page.locator('.contracts-table tbody tr.contract-row').first().waitFor({ timeout: 60000 })
        const l = await layout(page)
        const name = `${width}px, ${compact ? 'компактный' : 'полный'}`
        assert.equal(/\bis-narrow\b/.test(l.cls), narrow, `${name}: узкий набор — ${narrow} (${l.cls})`)
        assert.equal(/\bis-compact\b/.test(l.cls), compact, name)
        assert.deepEqual(l.counts, [count, count, count], `${name}: <col>, <th>, <td> — из одного набора`)
        checkShares(l, name)
        assert.ok(l.scrollX <= 0, `${name}: горизонтальная прокрутка таблицы (${l.scrollX}px)`)
        assert.ok(l.pageScrollX <= 0, `${name}: горизонтальная прокрутка страницы (${l.pageScrollX}px)`)
        assert.deepEqual(l.overflowCells.filter((c) => /actions|amount/.test(c)), [], `${name}: действия и сумма помещаются в ячейку`)
        // Узкое место убирает «№» и «Принят в работу» и в полном, и в компактном виде.
        assert.equal(l.cols.includes('cg-num'), !narrow, name)
        assert.equal(l.cols.includes('cg-accepted'), !narrow && !compact, name)
        assert.equal(l.cols.includes('cg-status'), !compact, name)
        assert.deepEqual(errors, [], name)
      } finally { await close() }
    }
  })

  it('сервер отвечает не сразу: после загрузки набор столбцов — по ширине места, и дальше следует за окном', async () => {
    const { page, errors, close } = await open(1600, { query: BASE.replace('latency=0', 'latency=300') })
    try {
      const narrow = () => page.locator('.contracts-table').evaluate((t) => t.classList.contains('is-narrow'))
      await page.waitForTimeout(300)
      assert.equal(await narrow(), false, 'на 1600 — полный набор')
      await page.setViewportSize({ width: 1180, height: 1000 })
      await page.locator('.contracts-table.is-narrow').waitFor({ timeout: 5000 })
      await page.setViewportSize({ width: 1600, height: 1000 })
      await page.locator('.contracts-table:not(.is-narrow)').waitFor({ timeout: 5000 })
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('компактный вид отдаёт место договору, контрагенту и работам', async () => {
    const { page, close } = await open(1440)
    try {
      const widths = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.contracts-table colgroup col')].map((c) => [c.className, c.getBoundingClientRect().width])))
      const compact = await widths()
      await switchOf(page).click()
      const full = await widths()
      for (const key of ['cg-ds', 'cg-counterparty', 'cg-work']) assert.ok(compact[key] > full[key] * 1.15, `${key}: ${compact[key]} против ${full[key]}`)
    } finally { await close() }
  })

  it('строка договора: нет ID, значков путей, «ПС», бейджа приложений и второй строки; контрагент — только имена; фильтров «Тендер» и «Сверка Signal» нет', async () => {
    const { page, errors, close } = await open(1600)
    try {
      // У ctr-1 — все три пути, у ctr-2 — папка: раньше под номером стояли значки.
      const row = rowOf(page, '1/26')
      assert.equal(await row.locator('.cell-contract-num .cmarks, .dlm, .ca-mark, .cds-id').count(), 0)
      assert.equal(await row.locator('td.cell-contract-num > *').evaluateAll((els) => els.map((e) => e.className.split(' ')[0])).then((l) => l.join(',')), 'cnum-head', 'под номером нет нижней строки')
      assert.equal(await page.locator('.contracts-table tr.contract-row .expand-badge').count(), 0, 'бейджа числа приложений в «№» нет')
      assert.equal(await page.locator('.contracts-table tbody tr.contract-row').evaluateAll((trs) => trs.some((tr) => /\bID \d/.test(tr.innerText))), false, 'ID в таблице нет')
      assert.equal(await page.locator('.contracts-table thead').innerText().then((t) => /ID|Изменяемый документ|Тип ДС/.test(t)), false)

      // Контрагент — только имена: ни значков СБ и ДО, ни текста с датами; подсказка с ИНН остаётся.
      const cp = row.locator('td.cell-counterparty')
      assert.equal(await cp.innerText().then((t) => t.trim()), 'Подрядчик 01')
      assert.equal(await cp.locator('.cp-doc-badges, .cp-doc-badge, svg').count(), 0)
      assert.match(await cp.locator('li').first().getAttribute('title'), /ИНН \d+/)
      // Файлы реестр не читает вовсе: ни сводку документов контрагентов на весь реестр (s3_documents, owner_type = counterparty), ни
      // понятийные соглашения договоров (с этапа Р-б они — в карточке договора). Журнал не пустой — договоры читаются.
      await page.waitForFunction(() => window.__supabaseStats.requests.some((r) => r.table === 'contracts'))
      await page.waitForTimeout(500)
      const tables = await page.evaluate(() => [...new Set(window.__supabaseStats.requests.map((r) => r.table))])
      assert.equal(tables.includes('s3_documents'), false, 'запросов к s3_documents нет')

      // Фильтры панели: поиск, объект, контрагент, юрист — «Тендер» и «Сверка Signal» нет.
      assert.equal(await page.locator('.cr-toolbar .cr-tender-filter, .cr-toolbar .qfilter').count(), 0)
      assert.equal(await page.locator('.cr-toolbar').innerText().then((t) => /Тендер|Сверка Signal/.test(t)), false)
      assert.equal(await page.locator('.cr-toolbar .fdrop-trigger').count(), 3)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Сумма» — одно число: действующая сумма ДП с учётом завершённых ДС; сортировка — по нему же', async () => {
    const { page, errors, close } = await open(1600)
    try {
      const amountOf = async (number) => (await rowOf(page, number).locator('td.cell-amount').innerText()).replace(/\s+/g, ' ').trim()
      assert.match(await amountOf('1/26'), /^1 000 000,00 ₽$/)
      assert.equal(await rowOf(page, '1/26').locator('td.cell-amount > *').count(), 0, 'внутри ячейки — только текст: ни тегов, ни второй строки')

      // У договора ctr-2 (его собственная сумма 1 000 001): завершённое ДС на изменение ВОР ctr-3 (1 500 000), к нему завершённое ДС
      // ctr-x2 (1 800 000) заменяют сумму ветки — итог 1 800 000; завершённые доп. работы ctr-x1 (80 000) прибавляются — 1 880 000.
      // У ctr-4 — применённая ПСДЦ, у ctr-5 — ещё и сумма ДГП: на сумму не влияет.
      await page.evaluate(() => {
        const rows = window.__fakeDb.contracts
        const set = (id, patch) => Object.assign(rows.find((c) => c.id === id), patch)
        set('ctr-3', { status: 'completed', changed_fields: ['contract_amount'], contract_amount: 1500000 })
        set('ctr-x1', { status: 'completed' })
        set('ctr-x2', { status: 'completed', changed_fields: ['contract_amount'], contract_amount: 1800000 })
        set('ctr-4', { psdc_total: 2000000 })
        set('ctr-5', { gp_amount: 3000000 })
      })
      // Перечитать реестр — любое сохранение (правка ctr-7 без изменений).
      await rowOf(page, '7/26').locator('.btn-edit').click()
      await page.locator('.modal button[type="submit"]').click()
      await page.locator('.modal form').waitFor({ state: 'detached' })
      await page.waitForFunction(() => /1\s880\s000,00/.test([...document.querySelectorAll('.contracts-table tbody tr.contract-row')].find((r) => /№ 2\/26(?![0-9])/.test(r.innerText))?.querySelector('td.cell-amount')?.innerText || ''))

      assert.match(await amountOf('2/26'), /^1 880 000,00 ₽$/, 'договор + цепочка завершённых ДС на изменение ВОР + завершённые доп. работы')
      assert.match(await amountOf('4/26'), /^2 000 000,00 ₽$/, 'ПСДЦ — просто число, без тега')
      assert.match(await amountOf('5/26'), /^1 000 004,00 ₽$/, 'сумма ДГП в строке не показывается')
      const cells = await page.locator('.contracts-table td.cell-amount').allInnerTexts()
      for (const t of cells) assert.doesNotMatch(t, /ДП|ДГП|ПСДЦ|Актуальная|% ГП|\n/, t)
      assert.equal(await page.locator('.contracts-table .amt-pair, .contracts-table .amt-tag, .contracts-table .amt-markup').count(), 0)

      // Сортировка по «Сумме» — по тому же числу: 2/26 (1 880 000) выше собственной суммы 1 000 001.
      const th = page.locator('.contracts-table thead th.th-col-amount')
      const order = async () => page.locator('.contracts-table tbody tr.contract-row td.cell-contract-num .cds-main').allInnerTexts()
      await th.click()
      await page.waitForFunction(() => document.querySelector('.th-col-amount.th-sorted'))
      const asc = await order()
      assert.equal(asc.at(-1), '№ 4/26', 'по возрастанию последний — с ПСДЦ 2 000 000')
      assert.equal(asc.at(-2), '№ 2/26', 'перед ним — договор с завершёнными ДС (1 880 000), а не по собственной сумме')
      await th.click()
      const desc = await order()
      assert.deepEqual(desc.slice(0, 2), ['№ 4/26', '№ 2/26'])
      // Строка ДС в раскрытом списке — собственная сумма документа одним числом (не итог ветки): ДС 3/26 — 1 500 000, доп. работы ДР-1 — 80 000,
      // ДС 2 (к ДС 3/26) — 1 800 000, хотя договор показывает 1 880 000.
      await rowOf(page, '2/26').locator('.ds-toggle').click()
      const dsAmounts = await page.locator('.contract-expanded-row .ce2-ds-amount').allInnerTexts()
      assert.deepEqual(dsAmounts.map((t) => t.replace(/\s+/g, ' ').trim()), ['1 500 000,00 ₽', '80 000,00 ₽', '1 800 000,00 ₽'])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('телефон 390: карточка без ID, «ПСДЦ», значков контрагента и строки «Сумма ДГП»; сумма одним числом; имя контрагента — текст', async () => {
    const { page, errors, close } = await open(390, { wait: '.mcard' })
    try {
      assert.equal(await page.locator('.mcard-id, .cp-doc-badges, .cp-doc-badge, .dlm-card').count(), 0)
      const card = page.locator('.mcard', { hasText: /№ 1\/26(?![0-9])/ })
      const text = await card.innerText()
      assert.doesNotMatch(text, /\bID \d|ПСДЦ|ДГП|% ГП/)
      assert.deepEqual(await card.locator('.mcard-label').allInnerTexts(), ['Подразделение', 'Контрагент', 'Сумма', 'Юрист', 'План. подписания'],
        'строки карточки: подразделение, контрагент, сумма (одна), юрист, план. подписания — без «Суммы ДГП»')
      assert.match(await card.locator('.mcard-row', { hasText: 'Сумма' }).locator('.mcard-value').innerText(), /^1\s000\s000,00\s₽$/)
      assert.equal(await card.locator('.mcard-row', { hasText: 'Контрагент' }).locator('.mcard-value').innerText().then((t) => t.trim()), 'Подрядчик 01')
      assert.equal(await card.locator('.mcard-row', { hasText: 'Контрагент' }).locator('button, a').count(), 0, 'на телефоне имя не кнопка: карточка-ссылка целиком ведёт в договор')
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
