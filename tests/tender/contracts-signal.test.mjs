// «Реестр по договорам» × SIGNAL: после 18.12.2026 (решение владельца: сверка Signal уходит из реестра целиком) в реестре нет ни значков
// путей, ни фильтра «Сверка Signal», ни полосы «Данные Signal обновлялись…», ни кнопки «— сверить» на телефоне, и метки
// (GET /api/signal/marks) страница не загружает. Остаётся:
//   • сообщение после сохранения формы (Р8): сверка по снимку, «Найдена папка в Signal…» с «Сверить» и «Позже»; «Сверить»
//     открывает окно сверки по id у документа вне поиска, фильтры не меняются; после подтверждения сообщение исчезает;
//   • сверка недоступна (503) или не отвечает — сохранение не задерживается, сообщений и ошибок нет; интеграция выключена —
//     запросов к Signal нет вовсе, кроме проверки «включено ли»;
//   • сверка по документу — в карточке договора («Путь к Signal» → «Сверить…»): tests/tender/contract-card-signal.test.mjs.
// Сервер сверки — подмена в стенде (tests/tender/ui/signal-fake.js, ?signal=…), состояние — window.__signal; договору, созданному
// формой, сервер назначает состояние по номеру («ПРЕД…» — предложена папка и т. д.).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const BASE = 'route=/contracts/registry&contracts=30&contractsPaths=1&signal=1&latency=0&shell=1'

describe('Реестр договоров × SIGNAL: без меток; сообщение после сохранения и окно сверки по id', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 900000 }, () => {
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

  const open = async (extra = '', { viewport = { width: 1600, height: 1000 }, wait = '.contracts-table tbody tr.contract-row', base = BASE } = {}) => {
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Europe/Moscow', viewport })
    const page = await context.newPage()
    const errors = []
    const dialogs = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource|счётчики номеров/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', async (d) => { dialogs.push({ type: d.type(), text: d.message() }); await d.accept() })
    await page.addInitScript(() => { try { localStorage.clear() } catch { /* нет */ } })
    await page.goto(`${stand.url}?${base}${extra}`)
    // Сервер разработки перезагружает страницу, когда рядом правят исходники: одна повторная загрузка — не ошибка теста.
    try { await page.locator(wait).first().waitFor({ timeout: 40000 }) } catch {
      await page.reload()
      await page.locator(wait).first().waitFor({ timeout: 80000 })
    }
    return { page, errors, dialogs, close: () => context.close().catch(() => {}) }
  }
  const calls = (page, re) => page.evaluate((src) => window.__signal.calls.filter((c) => new RegExp(src).test(`${c.method} ${c.path}`)), re.source)
  const sentPaths = (page) => page.evaluate(() => (window.__signal?.calls || []).map((c) => `${c.method} ${c.path}`))

  // Форма нового договора: объект и контрагент — первые из списка, номер — свой (по нему стенд решает, что нашёл «Signal»).
  const createViaForm = async (page, number) => {
    await page.locator('.cr-header-actions button', { hasText: '+ Добавить договор' }).click()
    await page.locator('#contract-form-number').waitFor()
    await page.locator('.contract-object-picker .fdrop-trigger').click()
    await page.locator('.fdrop-panel .fdrop-option', { hasText: 'Северный квартал' }).first().click()
    await page.locator('#contract-form-number').fill(number)
    await page.locator('.cp-search-input').click()
    await page.locator('.cp-search-item').first().dispatchEvent('mousedown')
    const t0 = Date.now()
    await page.locator('.modal form button[type="submit"]').click()
    await page.waitForFunction((n) => window.__fakeDb.contracts.some((c) => c.contract_number === n), number)
    await page.locator('.modal form').waitFor({ state: 'detached' })
    return Date.now() - t0
  }

  it('сервер сверки включён, но в реестре Signal нет: ни значков путей, ни фильтра «Сверка Signal», ни полосы «устарели»; меток не просят', async () => {
    const { page, errors, close } = await open('&signalStale=1')
    try {
      // Проверка «включено ли» нужна — от неё зависит сообщение после формы; меток и сверок по документам реестр не просит.
      await page.waitForFunction(() => window.__signal.calls.some((c) => c.path === '/api/signal/status'))
      await page.waitForTimeout(500)
      assert.deepEqual([...new Set(await sentPaths(page))], ['GET /api/signal/status'], 'только «включено ли»: метки (allMarks) не загружаются')

      assert.equal(await page.locator('.contracts-table tr.contract-row :is(.cmarks, .dlm, .dlm-signal, .dlm-edit, .ca-mark)').count(), 0, 'в строках договоров нет значков путей и «ПС»')
      assert.equal(await page.locator('button.qfilter, .qfilter-count').count(), 0, 'фильтра «Сверка Signal» нет')
      assert.equal(await page.locator('.cr-toolbar').innerText().then((t) => /Сверка Signal/.test(t)), false)
      assert.equal(await page.locator('.srd-stale').count(), 0, 'полосы «Данные Signal обновлялись…» нет, хотя данные устарели')
      assert.equal(await page.locator('.contract-registry').innerText().then((t) => /Данные Signal|сверить/.test(t)), false)
      // Строка договора раскрыта — меток у ДС в области тоже не просят.
      await page.locator('.contracts-table .ds-toggle').first().click()
      await page.locator('.contracts-table .ce2-area-ds .ce2-ds').first().waitFor()
      assert.deepEqual([...new Set(await sentPaths(page))], ['GET /api/signal/status'])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('после формы: «Найдена папка в Signal…» с «Сверить» и «Позже»; «Сверить» открывает окно по id у документа вне поиска, фильтры не меняются', async () => {
    const { page, errors, close } = await open()
    try {
      // Поиск оставляет в реестре один документ — новый в него не попадёт.
      await page.locator('.cr-search').fill('1/26')
      const rows = page.locator('.contracts-table tbody tr.contract-row')
      const shown = await rows.count()
      await createViaForm(page, 'ПРЕД-77')
      assert.equal(await rows.filter({ hasText: 'ПРЕД-77' }).count(), 0, 'новый документ в поиск не попал')
      const notice = page.locator('.srd-notice')
      await notice.waitFor({ timeout: 5000 })
      assert.equal(await notice.getAttribute('role'), 'status')
      const text = await notice.innerText()
      assert.match(text, /Документ сохранён/)
      assert.match(text, /Найдена папка в Signal: Альфа \/ Северный квартал \/ корп\.9 \/ ДП ПРЕД-77/)
      const [match] = await calls(page, /POST \/api\/signal\/match$/)
      assert.equal(match.body.contractIds.length, 1)
      const created = await page.evaluate(() => window.__fakeDb.contracts.find((c) => c.contract_number === 'ПРЕД-77').id)
      assert.deepEqual(match.body.contractIds, [created])

      await notice.getByRole('button', { name: 'Сверить' }).click()
      const modal = page.locator('.srd-modal')
      await modal.waitFor()
      await modal.locator('.srd-grid').waitFor()
      assert.equal(await page.locator('.apop').count(), 0, 'строки документа в таблице нет — самостоятельное окно')
      assert.match(await modal.locator('.srd-col[aria-label="Договор"]').innerText(), /№ ПРЕД-77/)
      assert.match(await modal.locator('.srd-col[aria-label="Папка в Signal"]').innerText(), /корп\.9 \/ ДП ПРЕД-77/)
      // Поиск и страница не тронуты.
      assert.equal(await page.locator('.cr-search').inputValue(), '1/26')
      assert.equal(await rows.count(), shown, 'строки те же')

      // Клавиатура: Tab не уходит из окна; Escape закрывает, фокус — на «Сверить» сообщения.
      for (let i = 0; i < 12; i++) await page.keyboard.press('Tab')
      assert.equal(await page.evaluate(() => !!document.activeElement?.closest('.srd-modal')), true, 'Tab ходит по кругу внутри окна')
      await page.keyboard.press('Escape')
      await modal.waitFor({ state: 'detached' })
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Сверить')
      assert.equal(await notice.count(), 1, 'сообщение осталось')

      // «Позже» убирает сообщение; значков у строки нет и после снятия поиска.
      await notice.getByRole('button', { name: 'Позже' }).click()
      await notice.waitFor({ state: 'detached' })
      await page.locator('.cr-search').fill('ПРЕД-77')
      await rows.filter({ hasText: 'ПРЕД-77' }).first().waitFor()
      assert.equal(await rows.filter({ hasText: 'ПРЕД-77' }).locator('.cmarks, .dlm').count(), 0)
      assert.equal((await calls(page, /GET \/api\/signal\/marks/)).length, 0, 'меток не просили')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('после подтверждения из окна по id: сообщение исчезает, фокус — в панель фильтров, ссылка договора обновлена', async () => {
    const { page, errors, close } = await open()
    try {
      await createViaForm(page, 'ПРЕД-78')
      const notice = page.locator('.srd-notice')
      await notice.waitFor({ timeout: 5000 })
      await notice.getByRole('button', { name: 'Сверить' }).click()
      const modal = page.locator('.srd-modal')
      await modal.getByRole('button', { name: 'Подтвердить', exact: true }).click()
      await modal.waitFor({ state: 'detached' })
      await notice.waitFor({ state: 'detached' })
      const row = await page.evaluate(() => window.__fakeDb.contracts.find((c) => c.contract_number === 'ПРЕД-78'))
      assert.match(row.signal_link, /^https:\/\/signal\.su10\.ru\/folder\//)
      const [confirm] = await calls(page, /POST .*\/confirm$/)
      assert.equal(confirm.path, `/api/signal/contracts/${row.id}/confirm`)
      assert.equal(await page.evaluate(() => !!document.activeElement?.closest('.cr-toolbar')), true, 'фокус не потерян')
      assert.equal((await calls(page, /GET \/api\/signal\/marks/)).length, 0, 'меток не просили и после решения')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('сообщение после формы прокручивается в видимую область, когда форму сохраняли на прокрученной странице (С-13)', async () => {
    const { page, errors, close } = await open('', { base: BASE.replace('contracts=30', 'contracts=90') })
    try {
      const rows = page.locator('.contracts-table tbody tr.contract-row')
      // Последний договор страницы — в самом низу; форма правки открывается поверх, номер ставим «ПРЕД…»: сервер сверки найдёт папку.
      await rows.last().scrollIntoViewIfNeeded()
      await rows.last().locator('.btn-edit').click()
      await page.locator('#contract-form-number').waitFor()
      await page.locator('#contract-form-number').fill('ПРЕД-С13')
      // Ответ сверки придержан: реестр успеет перечитаться («Загрузка…» возвращает страницу наверх), и страницу вернут вниз до сообщения.
      await page.evaluate(() => window.__signal.hold('POST /api/signal/match'))
      await page.locator('.modal form button[type="submit"]').click()
      await page.locator('.modal form').waitFor({ state: 'detached' })
      await page.waitForFunction(() => window.__signal.held.length === 1, null, { timeout: 5000 })
      await page.waitForFunction(() => !document.querySelector('.contracts-page-v2 .sh-loading-state') && document.querySelectorAll('.contracts-table tbody tr.contract-row').length > 0)
      await rows.last().scrollIntoViewIfNeeded()
      const barBottom = await page.evaluate(() => document.querySelector('.cr-toolbar').getBoundingClientRect().bottom)
      assert.ok(barBottom < 0, `панель фильтров ушла за верхний край страницы (${barBottom}), сообщение появится выше видимой части`)

      await page.evaluate(() => window.__signal.release())
      const notice = page.locator('.srd-notice')
      await notice.waitFor({ timeout: 5000 })
      assert.match(await notice.innerText(), /Документ сохранён/)
      await page.waitForFunction(() => {
        const r = document.querySelector('.srd-notice')?.getBoundingClientRect()
        return !!r && r.top >= 0 && r.bottom <= window.innerHeight
      }, null, { timeout: 3000 })
      assert.equal(await notice.getAttribute('role'), 'status')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('противоречие после формы: «Signal: … — проверьте» с «Сверить»; жёсткое противоречие окно не подтверждает', async () => {
    const { page, errors, close } = await open()
    try {
      await createViaForm(page, 'ПРОТ-5')
      const notice = page.locator('.srd-notice.is-warn')
      await notice.waitFor({ timeout: 5000 })
      assert.match(await notice.innerText(), /Signal: .* — проверьте/)
      await notice.getByRole('button', { name: 'Сверить' }).click()
      const modal = page.locator('.srd-modal')
      await modal.locator('.srd-grid').waitFor()
      assert.equal(await modal.getByRole('button', { name: 'Подтвердить', exact: true }).count(), 0, 'жёсткое противоречие не подтверждается')
      assert.equal(await modal.getByRole('button', { name: 'Другая папка…' }).count(), 1)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('сверено или ничего не нашлось — сообщения нет', async () => {
    const { page, errors, close } = await open()
    try {
      await createViaForm(page, 'СВЕР-1')
      await page.waitForFunction(() => window.__signal.calls.some((c) => c.path === '/api/signal/match'))
      await createViaForm(page, 'Без-ссылки-1')
      await page.waitForFunction(() => window.__signal.calls.filter((c) => c.path === '/api/signal/match').length === 2)
      await page.waitForTimeout(400)
      assert.equal(await page.locator('.srd-notice').count(), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('сверка недоступна (503) или не отвечает: сохранение формы не задерживается, сообщений и ошибок нет', async () => {
    for (const [mode, extra] of [['down', ''], ['slow', '&signalDelay=4500']]) {
      const { page, errors, dialogs, close } = await open(extra, { base: BASE.replace('signal=1', `signal=${mode}`) })
      try {
        const saved = await createViaForm(page, `ПРЕД-${mode}`)
        assert.ok(saved < 3000, `${mode}: форма закрылась за ${saved} мс — не ждёт сверку`)
        const row = await page.evaluate((n) => window.__fakeDb.contracts.find((c) => c.contract_number === n), `ПРЕД-${mode}`)
        assert.ok(row, 'документ сохранён')
        await page.waitForFunction(() => window.__signal.calls.some((c) => c.path === '/api/signal/match'))
        // slow: ждём дольше 3 с — браузер перестаёт ждать, сообщения не будет; down — сразу отказ.
        await page.waitForTimeout(mode === 'slow' ? 3600 : 600)
        assert.equal(await page.locator('.srd-notice').count(), 0, mode)
        assert.deepEqual(dialogs, [], `${mode}: окон alert нет`)
        // Реестр жив, метки не запрашивались.
        assert.ok(await page.locator('.contracts-table tbody tr.contract-row').count() > 0, mode)
        assert.equal((await calls(page, /GET \/api\/signal\/marks/)).length, 0, mode)
        assert.deepEqual(errors, [], mode)
      } finally { await close() }
    }
  })

  it('без права правки «Договоров»: сообщения после сохранения нет (формы тоже нет), реестр не просит ни меток, ни сверки', async () => {
    const { page, errors, close } = await open('&noEdit=contracts')
    try {
      await page.waitForFunction(() => window.__signal.calls.some((c) => c.path === '/api/signal/status'))
      await page.waitForTimeout(400)
      assert.equal(await page.locator('.cr-header-actions button', { hasText: '+ Добавить договор' }).count(), 0)
      assert.deepEqual([...new Set(await sentPaths(page))], ['GET /api/signal/status'])
      assert.equal(await page.locator('.srd-notice, .srd-modal, .apop').count(), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('интеграция выключена (enabled: false) или маршрутов нет: сохранение документа — как до Signal, ни полосы, ни запросов сверки', async () => {
    for (const mode of ['off', 'missing']) {
      const { page, errors, dialogs, close } = await open('&signalStale=1&signalPending=1', { base: BASE.replace('signal=1', `signal=${mode}`) })
      try {
        await page.waitForTimeout(400)
        assert.equal(await page.locator('.srd-stale, .srd-notice, button.qfilter, .cmarks').count() > 0, false, mode)
        // Новый договор формой — сохраняется, сверку не запрашивает, сообщений нет.
        await createViaForm(page, `ПРЕД-${mode}-1`)
        await page.waitForTimeout(500)
        assert.equal(await page.locator('.srd-notice').count(), 0, mode)
        const sent = await sentPaths(page)
        assert.deepEqual(sent.filter((c) => c !== 'GET /api/signal/status'), [], `${mode}: кроме проверки «включено ли» запросов к Signal нет`)
        assert.deepEqual(dialogs, [], mode)
        assert.deepEqual(errors, [], mode)
      } finally { await close() }
    }
  })

  it('телефон 390 px: кнопки «— сверить» нет, карточки без значков Signal, без прокрутки вбок', async () => {
    const { page, errors, close } = await open('&signalStale=1', { viewport: { width: 390, height: 800 }, wait: '.mcard' })
    try {
      await page.waitForFunction(() => window.__signal.calls.some((c) => c.path === '/api/signal/status'))
      await page.waitForTimeout(400)
      assert.equal(await page.locator('.dlm-card, .srd-stale, .qfilter').count(), 0)
      assert.equal(await page.locator('.mcard-list').innerText().then((t) => /сверить/.test(t)), false)
      assert.deepEqual([...new Set(await sentPaths(page))], ['GET /api/signal/status'])
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
