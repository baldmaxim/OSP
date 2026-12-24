// Реестр «Тендеры» на общей основе RegistryTable (волна реестров, 23.12.2026): первой строкой «№» — стрелка, номер и счётчик
// КП; ширины «Объекта» и «Описания работ»; сортировка с клавиатуры и aria-sort; раскрытие участников с aria-controls;
// ссылки этапов — значки «↗», действия строки — значки с именем и подсказкой.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()

describe('Тендеры: реестр на общей основе', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  async function open(query, { width = 1440, route = '/tenders/construction' } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width, height: 900 } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    await page.goto(`${stand.url}?route=${route}&items=20&cps=3&latency=0&${query}`)
    await page.locator('table.tenders-registry > tbody > tr').first().waitFor({ timeout: 120000 })
    // Счётчики КП приходят после списка.
    await page.locator('table.tenders-registry .kp-counter--inline:not(.kp-counter-unknown)').first().waitFor({ timeout: 60000 })
    return { page, context, errors }
  }
  const rowOf = (page, n) => page.locator('table.tenders-registry > tbody > tr', { has: page.locator('.tp-num-value', { hasText: new RegExp(`^${n}$`) }) })
  const colWidth = (page, cls) => page.locator(`table.tenders-registry > colgroup > col.${cls}`).evaluate((col) => getComputedStyle(col).width)
  // Прямоугольники стрелки, номера и счётчика в ячейке «№».
  const numCell = (row) => row.locator('td.tp-num-merged').evaluate((td) => {
    const box = (sel) => { const r = td.querySelector(sel).getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, mid: (r.top + r.bottom) / 2 } }
    const cell = td.getBoundingClientRect()
    return { toggle: box('.expand-toggle'), num: box('.tp-num-value'), kp: box('.kp-counter--inline'), cell: { left: cell.left, right: cell.right } }
  })

  it('«№»: стрелка, номер и счётчик КП — первой строкой; длинный счётчик переносится под номер; «0 КП»', async () => {
    const { page, context, errors } = await open('tenders=12')
    try {
      const withKp = await numCell(rowOf(page, 198))
      assert.ok(withKp.toggle.right <= withKp.num.left, 'стрелка слева от номера')
      assert.ok(withKp.kp.left >= withKp.num.right && Math.abs(withKp.kp.mid - withKp.num.mid) <= 2, `счётчик рядом с номером: ${JSON.stringify(withKp)}`)
      assert.ok(Math.abs(withKp.toggle.mid - withKp.num.mid) <= 1.5, 'стрелка по средней линии номера')
      assert.equal((await rowOf(page, 198).locator('.kp-counter--inline').innerText()).trim(), '1/1 КП')
      const empty = rowOf(page, 189).locator('.kp-counter--inline')
      assert.equal((await empty.innerText()).trim(), '0 КП')
      assert.equal(await empty.getAttribute('title'), 'Контрагенты в тендер ещё не добавлены')
      assert.equal(await empty.evaluate((el) => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)', 'счётчик без подложки')

      // Четырёхзначный номер и «12/15 КП» — в две строки: счётчик под номером, не под стрелкой и без многоточия.
      const long = rowOf(page, 199)
      await long.locator('.tp-num-value').evaluate((el) => { el.textContent = '1999' })
      await page.locator('table.tenders-registry .tp-num-value', { hasText: /^1999$/ }).locator('xpath=..')
        .locator('.kp-counter--inline').evaluate((el) => { el.textContent = '12/15 КП' })
      const wrapped = await numCell(rowOf(page, 1999))
      assert.ok(wrapped.kp.top >= wrapped.num.bottom - 2, 'счётчик перенесён')
      assert.ok(Math.abs(wrapped.kp.left - wrapped.num.left) <= 1, 'и стоит под номером')
      assert.ok(wrapped.kp.right <= wrapped.cell.right, 'не выходит из ячейки')
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('«№»: метка направления под первой строкой стрелку не задевает', async () => {
    const { page, context, errors } = await open('tenders=12&tendersDept=mixed')
    try {
      await page.locator('.tp-dept-all').click()
      await page.locator('table.tenders-registry td.tp-num-merged .tp-dept-badge').first().waitFor({ timeout: 60000 })
      const cells = await page.locator('table.tenders-registry td.tp-num-merged').evaluateAll((tds) => tds.map((td) => {
        const badge = td.querySelector('.tp-dept-badge')
        return { toggle: td.querySelector('.expand-toggle').getBoundingClientRect().bottom, badge: badge?.getBoundingClientRect().top ?? null }
      }))
      for (const { toggle, badge } of cells) if (badge !== null) assert.ok(badge >= toggle - 0.5, `метка ${badge} выше низа стрелки ${toggle}`)
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('ширины: «№» 6rem, «Объект» 11,75rem, «Описание» 12,25rem (совместные — 10,75rem); минимальная ширина прежняя', async () => {
    // Окно уже минимальной ширины таблицы: иначе браузер растягивает все столбцы пропорционально.
    for (const [route, query, width, desc, min] of [['/tenders/construction', 'tenders=12', 1440, '196px', '1472px'],
      ['/tenders/joint', 'tenders=12&tendersDept=joint', 1200, '172px', '1240px']]) {
      const { page, context, errors } = await open(query, { route, width })
      try {
        assert.equal(await colWidth(page, 'tp-c-num'), '96px')
        assert.equal(await colWidth(page, 'tp-c-object'), '188px')
        assert.equal(await colWidth(page, 'tp-c-desc'), desc)
        assert.equal(await page.locator('table.tenders-registry').evaluate((t) => getComputedStyle(t).minWidth), min)
        assert.deepEqual(errors, [])
      } finally {
        await context.close()
      }
    }
  })

  it('сортировка: кнопки в шапке, Enter и Space, aria-sort и стрелка только у активного столбца', async () => {
    const { page, context, errors } = await open('tenders=12')
    try {
      const head = page.locator('table.tenders-registry > thead')
      // По умолчанию сортировка по дате заведения — такого столбца нет.
      assert.equal(await head.locator('th[aria-sort]').count(), 0)
      assert.doesNotMatch(await head.innerText(), /[↕↑↓]/)
      const num = head.locator('th', { hasText: '№' })
      assert.equal(await num.getAttribute('title'), 'Номер тендера. Нажмите для сортировки')
      const numbers = async () => (await page.locator('table.tenders-registry > tbody > tr .tp-num-value').allInnerTexts()).map(Number)

      await num.locator('button').focus()
      await page.keyboard.press('Enter')
      assert.equal(await num.getAttribute('aria-sort'), 'ascending')
      assert.match(await num.innerText(), /↑/)
      assert.deepEqual(await numbers(), [...await numbers()].sort((a, b) => a - b))
      await page.keyboard.press('Space')
      assert.equal(await num.getAttribute('aria-sort'), 'descending')
      assert.match(await num.innerText(), /↓/)
      assert.deepEqual(await numbers(), [...await numbers()].sort((a, b) => b - a))

      const period = head.locator('th', { hasText: 'Срок тендерных' })
      await period.click()
      assert.equal(await period.getAttribute('aria-sort'), 'descending')
      assert.equal(await head.locator('th[aria-sort]').count(), 1)
      assert.doesNotMatch(await num.innerText(), /[↕↑↓]/)
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('tenders-filters:main:registry')))
      assert.deepEqual([saved.sortField, saved.sortOrder], ['tender_start_date', 'desc'])
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('раскрытие: имя кнопки, aria-controls на строку участников, открыта одна', async () => {
    const { page, context, errors } = await open('tenders=12')
    try {
      const first = rowOf(page, 200).getByRole('button', { name: 'Показать контрагентов' })
      assert.equal(await first.getAttribute('aria-expanded'), 'false')
      assert.equal(await first.getAttribute('aria-controls'), null)
      await first.focus()
      await page.keyboard.press('Enter')
      assert.equal(await first.getAttribute('aria-expanded'), 'true')
      const id = await first.getAttribute('aria-controls')
      const detail = page.locator(`#${id}`)
      await detail.locator('td.expanded-cp-row').waitFor()
      assert.equal(await detail.locator('td.expanded-cp-row').getAttribute('colspan'), String(await page.locator('table.tenders-registry > thead th').count()))

      await rowOf(page, 199).getByRole('button', { name: 'Показать контрагентов' }).click()
      assert.equal(await first.getAttribute('aria-expanded'), 'false')
      assert.equal(await page.locator('table.tenders-registry > tbody > tr.vt-part').count(), 1)
      assert.equal(await page.locator(`#${id}`).count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('этапы — значки «↗» вместо «Открыть»; действия строки — значки с именем и подсказкой', async () => {
    const { page, context, errors } = await open('tenders=12&phaseLinks=1')
    try {
      const row = rowOf(page, 199)
      const links = [['Открыть ВОР', 'vor'], ['Открыть тендерный пакет', 'package'], ['Открыть план затрат', 'plans'],
        ['Открыть КП на материалы', 'materials'], ['Открыть сводную КП', 'summary']]
      for (const [name, path] of links) {
        const link = row.getByRole('link', { name, exact: true })
        assert.equal(await link.getAttribute('href'), `https://docs.example.ru/${path}/tender-2`, name)
        assert.equal(await link.getAttribute('target'), '_blank', name)
        assert.equal(await link.getAttribute('rel'), 'noopener noreferrer', name)
        assert.equal(await link.getAttribute('title'), `${name} (в новой вкладке)`)
        assert.equal((await link.innerText()).trim(), '', 'значок без текста')
        const box = await link.boundingBox()
        assert.deepEqual([Math.round(box.width), Math.round(box.height)], [24, 24], name)
      }
      assert.equal(await page.locator('table.tenders-registry').getByText('Открыть', { exact: true }).count(), 0)
      // Значок и карандаш рядом: между центрами не меньше 24px.
      const open = await row.getByRole('link', { name: 'Открыть тендерный пакет' }).boundingBox()
      const pencil = await row.getByRole('button', { name: 'Изменить ссылку на тендерный пакет' }).boundingBox()
      assert.ok(Math.hypot(pencil.x - open.x, pencil.y - open.y) >= 24, `${JSON.stringify(open)} ${JSON.stringify(pencil)}`)

      for (const [name, title] of [['Шаблон письма подрядчикам', 'Шаблон письма подрядчикам'], ['Редактировать тендер', 'Редактировать'],
        ['Переместить тендер в корзину', 'В корзину (только для администратора)']]) {
        const button = row.getByRole('button', { name, exact: true })
        assert.equal(await button.getAttribute('title'), title)
        const box = await button.boundingBox()
        assert.deepEqual([Math.round(box.width), Math.round(box.height)], [26, 26], name)
      }
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })
})
