// Расценка подрядчика на общей таблице ВОР (components/vor-table), стенд tests/tender/ui/cabinet.html:
//   • длинный список: Enter и Shift+Enter переходят по полям цены и за пределами смонтированных строк, набранное сразу в итоге;
//   • «Только без цены»: позиция, получив цену, остаётся на месте до переключения фильтра;
//   • Esc возвращает цену до правки — и до записи, и после неё (записывается прежняя);
//   • телефон 320 и 390: карточки с ценой и суммой рядом, страница не шире окна;
//   • «КП»: двухуровневая шапка, свёртывание разделов и материалов работы, поиск и «Свернуть всё» в строке инструментов, подвал с НДС;
//     две ведомости — обе под своими строками, выбор ведомости в сводке — одна;
//   • вкладки расценки с клавиатуры.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import * as XLSX from 'xlsx'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import { markTourSeen } from './lib/tour-seen.mjs'

const launch = browserLaunchOptions()
const pad = (n) => String(n).padStart(4, '0')

// Книга ВОР с длинным списком материалов: вместо «ВОР паркинга» в «хранилище» стенда.
function longBook(count) {
  const wb = XLSX.utils.book_new()
  const add = (name, aoa) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), name)
  const head = ['№ п/п', 'Наименование', 'Ед. изм.', 'Объём', 'Цена за ед. с доставкой и НДС', 'Итого']
  const materials = Array.from({ length: count }, (_, i) => [i + 1, `Позиция ${pad(i + 1)}`, 'м3', 10, '', ''])
  add('Материалы', [head, ...materials])
  add('Работы', [head, [1, 'Устройство монолитной плиты', 'м3', 130.5, '', '']])
  add('КП', [
    ['№ п/п', 'КОД', 'Наименование затрат', 'Примечание', 'Ед. изм.', 'Объем по виду работ', 'Общий расход по материалу'],
    ['1', '', 'Плита паркинга', '', '', '', ''],
    ['1.1', 'Р', 'Устройство монолитной плиты', '', 'м3', 130.5, ''],
    ...materials.map((m) => ['', 'мат.', m[1], '', 'м3', 10, 10]),
    ['', '', 'ИТОГО', '', '', '', ''],
  ])
  const b64 = XLSX.write(wb, { type: 'base64', bookType: 'xlsx' })
  return `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${b64}`
}

describe('Расценка подрядчика на общей таблице ВОР', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 300000 }, () => {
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

  // Открыть расценку тендера № 857; book — своя книга вместо ведомости стенда.
  async function openOffer({ viewport = { width: 1500, height: 950 }, book = null, count = 2, query = '' } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport })
    await markTourSeen(context)
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()) })
    page.on('dialog', (d) => d.accept())
    await page.goto(`${stand.url.replace('index.html', 'cabinet.html')}?latency=0${query}`)
    await page.getByRole('link', { name: 'Перейти к тендеру № 857' }).click({ timeout: 120000 })
    await page.locator('.tsc-head').waitFor({ timeout: 60000 })
    if (book) await page.evaluate((url) => { window.__fakeFiles['tenders/t-open/vor.xlsx'] = url }, book)
    await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
    await bidTab(page, 'Материалы').locator('.tender-tab-count', { hasText: new RegExp(` / ${count}$`) }).waitFor({ timeout: 90000 })
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  const bidTab = (page, name) => page.locator('.bid-tools [role="tab"]', { hasText: name })
  const saves = (page) => page.evaluate(() => window.__bidCalls.filter((c) => c.fn === 'bid_rates_save').flatMap((c) => c.rows))
  const price = (page, name) => page.getByRole('textbox', { name: `Цена за единицу: ${name}` })
  const focused = (page) => page.evaluate(() => document.activeElement?.getAttribute('aria-label') || '')
  const waitFocus = (page, label) => page.waitForFunction((l) => document.activeElement?.getAttribute('aria-label') === l, label, { timeout: 10000 })
  const saved = (page) => page.locator('.bid-save', { hasText: 'Сохранено' }).waitFor({ timeout: 15000 })
  const total = (page) => page.locator('.bid-vor tfoot td.bid-col-sum')
  const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

  it('1200 позиций: Enter и Shift+Enter переходят по ценам за пределы смонтированных строк, набранное сразу в итоге', async () => {
    const { page, errors, close } = await openOffer({ book: longBook(1200), count: 1200 })
    try {
      const rows = page.locator('.bid-vor tbody tr[data-vor-row]')
      assert.ok(await rows.count() < 300, `в разметке только окно строк: ${await rows.count()}`)
      // fill, а не keyboard.type: поле выделяет содержимое кадром позже фокуса, и мгновенный набор потерял бы первый знак.
      await price(page, 'Позиция 0001').fill('100')
      await page.waitForFunction(() => /1\s000,00/.test(document.querySelector('.bid-vor tfoot td.bid-col-sum')?.textContent || ''))
      // Shift+Enter у первой позиции: выше некуда — фокус на месте.
      await page.keyboard.press('Shift+Enter')
      assert.equal(await focused(page), 'Цена за единицу: Позиция 0001')
      for (let i = 2; i <= 80; i += 1) {
        await page.keyboard.press('Enter')
        await waitFocus(page, `Цена за единицу: Позиция ${pad(i)}`)
      }
      assert.equal(await price(page, 'Позиция 0001').count(), 0, 'первая строка уже не в разметке')
      // Поле не под шапкой и не под подвалом.
      const box = await page.evaluate(() => {
        const input = document.activeElement.getBoundingClientRect()
        return { top: input.top, bottom: input.bottom,
          head: document.querySelector('.bid-vor thead').getBoundingClientRect().bottom,
          foot: document.querySelector('.bid-vor tfoot').getBoundingClientRect().top }
      })
      assert.ok(box.top >= box.head - 1 && box.bottom <= box.foot + 1, `поле видно целиком: ${JSON.stringify(box)}`)
      for (let i = 79; i >= 1; i -= 1) {
        await page.keyboard.press('Shift+Enter')
        await waitFocus(page, `Цена за единицу: Позиция ${pad(i)}`)
      }
      assert.match(await price(page, 'Позиция 0001').inputValue(), /^100/)
      await saved(page)
      assert.deepEqual((await saves(page)).map((r) => [r.name, r.price]), [['Позиция 0001', 100]], 'проход по полям ничего не пишет')
      assert.match(await total(page).textContent(), /1\s000,00/)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Без цены» не убирает позицию после ввода; Esc возвращает цену и до записи, и после неё', async () => {
    const { page, errors, close } = await openOffer()
    try {
      const concrete = price(page, 'Бетон В25 W8')
      await page.getByLabel('Без цены').check()
      await concrete.fill('500')
      await page.keyboard.press('Escape')
      assert.equal(await concrete.inputValue(), '', 'до записи — поле снова пустое')
      assert.equal(await focused(page), 'Цена за единицу: Бетон В25 W8', 'фокус остаётся в поле')
      await page.waitForTimeout(2000)
      assert.deepEqual(await saves(page), [], 'набранное и отменённое не пишется')

      await page.keyboard.type('700')
      await page.keyboard.press('Enter')
      await saved(page)
      assert.equal(await page.locator('.bid-vor tbody tr[data-vor-row]').count(), 2, 'расценённая позиция не пропала')
      // Как человек: щёлкнуть, дождаться выделения содержимого (кадр после фокуса), набрать.
      await concrete.click()
      await page.waitForTimeout(100)
      await page.keyboard.type('900')
      await page.waitForFunction(() => window.__bidCalls.some((c) => c.fn === 'bid_rates_save' && c.rows.some((r) => r.price === 900)), null, { timeout: 15000 })
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => {
        const rows = window.__bidCalls.filter((c) => c.fn === 'bid_rates_save').flatMap((c) => c.rows)
        return rows.at(-1)?.price === 700
      }, null, { timeout: 15000 })
      assert.match(await concrete.inputValue(), /^700/)
      await page.getByLabel('Без цены').uncheck()
      await page.getByLabel('Без цены').check()
      assert.equal(await page.locator('.bid-vor tbody tr[data-vor-row]').count(), 1, 'после переключения фильтра — только без цены')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('Esc и цена снабжения: не записанная правка оставляет её с счётом, записанная — возвращает сумму уже ручной', async () => {
    const { page, errors, close } = await openOffer({ query: '&supply=granted' })
    try {
      const concrete = price(page, 'Бетон В25 W8')
      const row = page.locator('.bid-vor tbody tr', { hasText: 'Бетон В25 W8' })
      const invoice = row.getByRole('button', { name: /^Счёт снабжения/ })
      await row.getByRole('button', { name: /^Взять цену снабжения/ }).click()
      await invoice.waitFor({ timeout: 15000 })
      const edit = async (value) => {
        await concrete.click()
        await page.waitForTimeout(100)
        await page.keyboard.type(value)
      }
      // Комментарий записывается, пока курсор уже в цене: сама цена не менялась — Esc оставляет её «ценой снабжения».
      await row.locator('.bid-note-input').fill('с доставкой')
      await concrete.click()
      await page.waitForFunction(() => window.__bidCalls.some((c) => c.fn === 'bid_rates_save' && c.rows.some((r) => r.note === 'с доставкой')), null, { timeout: 15000 })
      await page.keyboard.press('Escape')
      await page.waitForTimeout(1500)
      assert.deepEqual((await saves(page)).map((r) => [r.price, r.source]), [[7500, 'supply']])
      assert.equal(await row.locator('.bid-source').textContent(), 'цена снабжения')
      await page.evaluate(() => { window.__bidCalls = window.__bidCalls.filter((c) => c.fn !== 'bid_rates_save') })

      await edit('100')
      await page.keyboard.press('Escape')
      await page.waitForTimeout(2000)
      assert.deepEqual(await saves(page), [], 'до записи — сервер не тронут')
      assert.equal(await row.locator('.bid-source').textContent(), 'цена снабжения')
      assert.equal(await invoice.count(), 1)

      await page.keyboard.press('Control+a')
      await page.keyboard.type('200')
      await page.waitForFunction(() => window.__bidCalls.some((c) => c.fn === 'bid_rates_save' && c.rows.some((r) => r.price === 200)), null, { timeout: 15000 })
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => window.__bidCalls.filter((c) => c.fn === 'bid_rates_save').flatMap((c) => c.rows).at(-1)?.price === 7500, null, { timeout: 15000 })
      assert.equal((await saves(page)).at(-1).source, 'manual', 'отметку «цена снабжения» ставит только база')
      assert.equal(await page.evaluate(() => window.__bidCalls.filter((c) => c.fn === 'bid_supply_take').length), 1, 'повторно цену у снабжения не берём')
      assert.equal(await invoice.count(), 0)
      assert.match(await concrete.inputValue(), /^7\s?500/)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('узкое окно: закрепление не закрывает колонки — справа отпускается, на широком цена закреплена', async () => {
    const { page, errors, close } = await openOffer({ viewport: { width: 1500, height: 900 } })
    try {
      const position = (cls) => page.locator(`.bid-vor tbody td.${cls}`).first().evaluate((el) => getComputedStyle(el).position)
      assert.equal(await position('bid-col-price'), 'sticky')
      for (const width of [1024, 820]) {
        await page.setViewportSize({ width, height: 900 })
        await page.waitForFunction(() => getComputedStyle(document.querySelector('.bid-vor tbody td.bid-col-price')).position !== 'sticky')
        const boxes = await page.locator('.bid-vor tbody tr[data-vor-row]').first().evaluate((tr) => {
          const rect = (s) => tr.querySelector(s).getBoundingClientRect()
          return { name: rect('.bid-col-name'), unit: rect('.bid-col-unit'), price: rect('.bid-col-price') }
        })
        assert.ok(boxes.name.right <= boxes.unit.left + 1 && boxes.unit.right <= boxes.price.left + 1, `${width}: колонки не перекрываются`)
      }
      await page.setViewportSize({ width: 1500, height: 900 })
      await page.waitForFunction(() => getComputedStyle(document.querySelector('.bid-vor tbody td.bid-col-price')).position === 'sticky')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  for (const width of [320, 390]) {
    it(`телефон ${width}: карточки с ценой и суммой рядом, итог внизу, страница не шире окна`, async () => {
      const { page, errors, close } = await openOffer({ viewport: { width, height: 844 }, book: longBook(260), count: 260 })
      try {
        assert.equal(await page.locator('.bid-vor table').count(), 0, 'таблицы на телефоне нет')
        assert.ok(await page.locator('.bid-vor li[data-vor-row]').count() < 200, 'в разметке только окно строк')
        await price(page, 'Позиция 0001').fill('123456')
        await page.keyboard.press('Enter')
        await waitFocus(page, 'Цена за единицу: Позиция 0002')
        const card = page.locator('.bid-vor li[data-vor-row]').first()
        const boxes = await card.evaluate((li) => {
          const rect = (s) => li.querySelector(s).getBoundingClientRect()
          return { price: rect('.bid-money-input'), sum: rect('.bid-card-sum'), name: rect('.bid-name') }
        })
        assert.ok(boxes.sum.top >= boxes.price.bottom - 1 && boxes.sum.right <= width, `сумма под ценой: ${JSON.stringify(boxes)}`)
        assert.ok(boxes.price.left >= boxes.name.left && boxes.price.right <= width, 'цена справа от наименования, в пределах экрана')
        assert.match(await page.locator('.bid-card-foot').textContent(), /1\s234\s560,00/)
        assert.ok(await noOverflow(page) <= 0, 'страница не шире окна')

        await bidTab(page, 'КП').click()
        await page.locator('.bid-kp .vor-list').waitFor()
        assert.ok(await noOverflow(page) <= 0, '«КП» на телефоне не шире окна')
        const work = page.locator('.bid-kp li.bid-kp-work')
        await work.locator('.vor-row-main').click()
        assert.match(await work.locator('.vor-details').textContent(), /Комментарий контрагента/)
        assert.deepEqual(errors, [])
      } finally { await close() }
    })
  }

  it('«КП»: двухуровневая шапка, свёртывание, поиск, итог и НДС', async () => {
    const { page, errors, close } = await openOffer()
    try {
      await price(page, 'Бетон В25 W8').fill('1000')
      await page.keyboard.press('Enter')
      await saved(page)
      await bidTab(page, 'КП').click()
      const kp = page.locator('.bid-kp-table')
      await kp.waitFor()
      assert.equal(await kp.locator('thead tr').count(), 2)
      assert.match(await kp.locator('thead th[scope=colgroup]').first().textContent(), /Цена за единицу/)
      assert.match(await kp.locator('thead th[scope=colgroup]').nth(1).textContent(), /Стоимость итого/)
      const works = kp.locator('tbody tr.bid-kp-work')
      const materials = kp.locator('tbody tr.bid-kp-material')
      assert.equal(await works.count(), 3)
      assert.equal(await materials.count(), 3)
      assert.match(await kp.locator('tfoot tr').first().textContent(), /130\s500,00/, '1000 × (120,5 + 10)')

      await page.getByRole('button', { name: /^Материалы к работе 1\.1/ }).click()
      assert.equal(await materials.count(), 2, 'материалы работы свёрнуты')
      // Поиск и «Свернуть всё» — в строке инструментов рядом с вкладками, не над таблицей.
      await page.locator('.bid-tools').getByRole('button', { name: 'Свернуть всё' }).click()
      assert.equal(await works.count(), 0)
      const search = page.locator('.bid-tools').getByRole('searchbox', { name: 'Найти в КП…' })
      await search.fill('арматура')
      assert.equal(await materials.count(), 1, 'поиск показывает и в свёрнутом')
      assert.equal(await works.count(), 1, 'с работой-родителем')
      await search.fill('нет такой позиции')
      await page.locator('.vor-void', { hasText: 'Нет позиций по запросу' }).waitFor()
      await search.fill('')
      await page.getByRole('button', { name: 'Развернуть всё' }).click()
      assert.equal(await materials.count(), 3)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«КП», две ведомости: обе под своими строками; ведомость, выбранная в сводке, — одна', async () => {
    const { page, errors, close } = await openOffer({ query: '&bidFiles=1' })
    try {
      await bidTab(page, 'КП').click()
      const kp = page.locator('.bid-kp-table')
      const docs = kp.locator('tbody tr.bid-kp-doc')
      const works = kp.locator('tbody tr.bid-kp-work')
      await docs.nth(1).waitFor({ timeout: 60000 })
      assert.deepEqual((await docs.allInnerTexts()).map((t) => t.match(/ВОР (корпус 2|паркинга)/)?.[0]).sort(), ['ВОР корпус 2', 'ВОР паркинга'])
      assert.equal(await works.count(), 6, 'работы обеих ведомостей')
      // Ведомость сворачивается целиком, соседняя остаётся.
      const parking = docs.filter({ hasText: 'ВОР паркинга' }).locator('.vor-fold')
      await parking.click()
      assert.equal(await works.count(), 3)
      await parking.click()
      assert.equal(await works.count(), 6)
      await page.getByRole('tab', { name: 'ВОР паркинга', exact: true }).click()
      await docs.first().waitFor({ state: 'detached' })
      assert.equal(await works.count(), 3, 'только выбранная ведомость, без строки ведомости')
      await page.getByRole('tab', { name: /^Объединённый ВОР/ }).click()
      await docs.nth(1).waitFor()
      assert.equal(await works.count(), 6)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('вкладки расценки с клавиатуры: стрелки, Home и End', async () => {
    const { page, errors, close } = await openOffer()
    try {
      const selected = () => page.locator('.bid-tools [role="tab"][aria-selected="true"]').textContent()
      assert.deepEqual((await page.locator('.bid-tools [role="tab"]').allTextContents()).map((t) => t.replace(/\s*\d.*$/, '')), ['КП', 'Материалы', 'Работы'])
      await bidTab(page, 'Материалы').focus()
      await page.keyboard.press('ArrowRight')
      assert.match(await selected(), /Работы/)
      await page.keyboard.press('ArrowRight')
      assert.equal(await selected(), 'КП', 'по кругу')
      await page.keyboard.press('ArrowLeft')
      assert.match(await selected(), /Работы/)
      await page.keyboard.press('Home')
      assert.equal(await selected(), 'КП')
      await page.keyboard.press('End')
      assert.match(await selected(), /Работы/)
      // Общий заголовок над «Материалы» и «Работы» — не вкладка, а описание обеих.
      assert.deepEqual(await page.locator('.bid-tools [role="tab"][aria-describedby]').evaluateAll((els) => els.map((el) => [el.dataset.sub,
        document.getElementById(el.getAttribute('aria-describedby')).textContent])), [['material', 'Необходимо расценить'], ['work', 'Необходимо расценить']])
      await page.keyboard.press('ArrowLeft')
      const panel = await page.locator('.bid-tools [role="tab"][aria-selected="true"]').getAttribute('aria-controls')
      assert.equal(await page.locator(`[role="tabpanel"][id="${panel}"]`).count(), 1)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
