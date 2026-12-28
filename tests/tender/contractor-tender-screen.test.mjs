// Экран тендера подрядчика (src/pages/contractor-tender, решения владельца 2026-12-18 В6, превью П2) на своём стенде
// tests/tender/ui/contractor-tender-stand.html (данные в памяти, contractor-tender-stand.seed.js); в кабинет экран пока не включён:
//   • две вкладки — «Тендерный пакет» (по умолчанию) и «Отправка КП»; вкладка — в адресе ?view=; в пакете блоки раскрыты, свёрнутое помнится
//     по тендеру, прежняя ссылка ?sub= раскрывает свой блок;
//   • вход до заявки: «Отправка КП» недоступна (подсказка), «Участвовать и расценить» в шапке → заявка → вкладка доступна и открыта;
//   • прямая ссылка ?view=offer и F5; у отклонённой заявки ссылка ведёт в пакет с объяснением;
//   • шапка: статус участия — между номером и названием объекта, сведения «Сроки проведения работ» и ФИО инженера целиком;
//   • один экземпляр рабочего места на тендер; цены не теряются при смене вкладки во время записи; отказ сервера → повтор;
//   • анкета — в «Моей компании» (блок «Для тендера № N», стенд показывает его по ?tab=company&from=): ответ не теряется при уходе в
//     тендер, повтор записи по отказу и сбою связи, отметка незаполненного у расценки и «Подставить»;
//   • завершённый тендер — только чтение и каждый вид итога; старая база без функции итога — «Тендер завершён» без ошибки в консоли;
//   • нет предпросмотров (кроме счёта снабжения), скачивание — downloadS3File; учётка с регистрации — файлы ВОР отдельным маршрутом;
//   • «Скачать все документы» — ZIP по папкам блоков с шаблоном договора: ход, итог, неполный архив, предупреждение о большом объёме;
//   • «Инструкции» — справа вверху в шапке на «Отправке КП»; на телефоне вместо кнопки панель шагов, и места она не занимает;
//   • 1280 и 390, обе темы, страница не шире окна.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import PizZipNs from 'pizzip'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import { markTourSeen } from './lib/tour-seen.mjs'

const launch = browserLaunchOptions()
const PizZip = typeof PizZipNs === 'function' ? PizZipNs : PizZipNs.default

describe('Экран тендера подрядчика', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  // Ошибки консоли браузера — отказ теста (expectErrors — те, что тест вызывает сам: сбой чтения итога).
  // clock — часы страницы подменены (page.clock): паузы автоповтора проверяются прокруткой времени, без ожидания.
  async function open(query = '', { viewport = { width: 1500, height: 950 }, theme = null, clock = false, init = null } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport, acceptDownloads: true })
    // Подсказки по экрану сами открываются при первом входе и закрывают остальное: здесь они уже показаны.
    await markTourSeen(context)
    if (init) await context.addInitScript(init) // до приложения: отказы базы с самого начала
    if (theme) await context.addInitScript((t) => localStorage.setItem('theme', t), theme)
    await context.addInitScript(() => {
      window.__opened = 0
      const original = window.open
      window.open = (...args) => { window.__opened += 1; return original?.apply(window, args) }
    })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()) })
    page.on('dialog', (d) => d.accept())
    if (clock) await page.clock.install()
    await page.goto(`${stand.url.replace('index.html', 'contractor-tender-stand.html')}?latency=0${query ? `&${query}` : ''}`)
    await page.locator('.tsc-head').waitFor({ timeout: 120000 })
    return { page, context, errors, close: () => context.close().catch(() => {}) }
  }
  const text = async (loc) => (await loc.innerText()).replace(/\s+/g, ' ').trim()
  const calls = (page, fn) => page.evaluate((name) => window.__bidCalls.filter((c) => c.fn === name), fn)
  const tab = (page, key) => page.locator(`.tsc-tab[data-tab="${key}"]`)
  const activeTab = (page) => page.locator('.tsc-tab.active').getAttribute('data-tab')
  // Сведение шапки по ключу (значение, без подписи).
  const fact = (page, key) => page.locator(`.tsc-head .tsc-facts-line [data-col="${key}"] dd`)
  const view = (page) => new URL(page.url()).searchParams.get('view')
  const waitCalls = (page, fn, n) => page.waitForFunction(([name, count]) => window.__bidCalls.filter((c) => c.fn === name).length >= count, [fn, n], { timeout: 30000 })
  const concreteRow = (page) => page.locator('.bid-vor tbody tr', { hasText: 'Бетон В25 W8' })
  const openOffer = async (page) => {
    await tab(page, 'offer').click()
    await page.locator('.bid-ws').waitFor({ timeout: 60000 })
    await concreteRow(page).waitFor({ timeout: 60000 })
  }
  const requestedTables = (page) => page.evaluate(() => [...new Set(window.__supabaseStats.requests.map((r) => r.table))])
  // Блоки пакета: <details data-block>; пустой — без <summary>. openBlock ждёт список, свёрнутый — раскрывает щелчком по заголовку.
  const block = (page, key) => page.locator(`.ctp-block[data-block="${key}"]`)
  const isOpen = async (page, key) => (await block(page, key).getAttribute('open')) !== null
  const openBlock = async (page, key) => {
    await block(page, key).locator('summary').waitFor()
    if (!(await isOpen(page, key))) await block(page, key).locator('summary').click()
    await block(page, key).locator('.ctp-files').waitFor()
  }
  const names = (page, key) => block(page, key).locator('.ctp-fname-text').allTextContents()
  const zipButton = (page) => page.locator('.ctp-zip')
  const zipStatus = (page) => page.locator('.ctp-zip-status')
  // Скачивание всего пакета → { name, zip, files: пути внутри архива по алфавиту }.
  const downloadZip = async (page) => {
    const [download] = await Promise.all([page.waitForEvent('download'), zipButton(page).click()])
    const zip = new PizZip(await readFile(await download.path()))
    return { name: download.suggestedFilename(), zip, files: Object.values(zip.files).filter((f) => !f.dir).map((f) => f.name).sort() }
  }

  it('две вкладки, по умолчанию «Тендерный пакет»: шапка по превью П2, раскрытые блоки с числом файлов, без служебного', async () => {
    const { page, errors, close } = await open('s=participant')
    try {
      assert.equal(await page.locator('.tsc-tab').count(), 2)
      assert.deepEqual(await page.locator('.tsc-tab b').allTextContents(), ['Тендерный пакет', 'Отправка КП'])
      assert.equal(await activeTab(page), 'package')
      assert.equal(view(page), null, 'адрес без ?view= — открывается пакет')
      await page.locator('.ctp-blocks').waitFor()
      assert.equal(await page.locator('.tsc-seg').count(), 0, 'подвкладок нет')
      assert.deepEqual(await page.locator('.ctp-block summary').evaluateAll((els) => els.map((e) => e.innerText.replace(/\s+/g, ' ').trim())),
        ['ВОР · 2 файла', 'Рабочая документация · 4 файла', 'Документы · 2 файла'], 'РД: три файла «rd» и PDF категории «vor»')
      assert.equal(await page.locator('details.ctp-block[open]').count(), 3, 'все раскрыты')
      assert.equal(await page.locator('.ctp-files:visible').count(), 3)
      assert.match(await text(tab(page, 'package').locator('small')), /^ВОР 2 · РД 4 · документов 2$/)

      const head = page.locator('.tsc-head')
      assert.equal(await text(head.locator('.tsc-crumbs')), 'Тендеры / № 451')
      assert.equal(await text(head.locator('h1')), 'ЖК «Северный квартал»')
      assert.equal(await text(head.locator('.tsc-addr')), 'г. Москва, ул. Лесная, вл. 12, корп. 1–3')
      assert.match(await head.locator('.tsc-addr a').getAttribute('href'), /^https:\/\/yandex\.ru\/maps\/\?text=/)
      assert.match(await text(head.locator('.tsc-works')), /Выполняемые работы: Устройство вентилируемого фасада/)
      assert.deepEqual(await head.locator('.tsc-facts-line dt').allTextContents(), ['Приём КП', 'Сроки проведения работ', 'Ответственный инженер'])
      assert.match(await text(fact(page, 'period')), /^10\.01\.2027 – \d{2}\.\d{2}\.\d{4}$/)
      assert.match(await text(fact(page, 'tenderEnd')), /^до \d{2}\.\d{2}\.\d{4}( через \d+ дн\.| сегодня)?$/)
      assert.equal(await head.locator('a[href^="tel:"]').getAttribute('href'), 'tel:+79000000001')
      assert.match(await text(fact(page, 'responsible')), /Иванов Иван Иванович.*\+7 \(900\) 000-00-01/)
      assert.equal(await fact(page, 'responsible').locator('.tsc-person').textContent(), 'Иванов Иван Иванович', 'ФИО — целиком, без инициалов')
      assert.equal(await text(head.locator('[data-chip]')), 'Участник')
      assert.equal(await page.getByRole('button', { name: 'Участвовать и расценить' }).count(), 0, 'участник уже участвует')

      // Служебного нет: ни «Создан», ни ✎ и ⟲, ни примечания, ни почты ответственного, ни статуса тендера.
      const screen = await text(page.locator('.tsc'))
      assert.doesNotMatch(screen, /Создан|Редактировать|История|Примечание|Комментарий|Идёт тендерная процедура|Идет тендерная процедура|mailto/i)
      assert.equal(await head.locator('a[href^="mailto:"]').count(), 0)
      // Права не расширяются: экран читает только то, что разрешено подрядчику (файлы пакета, функции кабинета), но не тендеры и контакты.
      const tables = await requestedTables(page)
      for (const forbidden of ['tenders', 'contacts', 'tender_counterparties', 'tender_estimate_items', 'tender_docs']) assert.ok(!tables.includes(forbidden), `читается ${forbidden}: ${tables}`)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('блоки пакета: раскрыты, сворачиваются мышью и с клавиатуры, файлы — только имя и «Скачать», ссылка отдела; свёрнутое помнится после F5 и по тендеру', async () => {
    const { page, errors, close } = await open('s=participant')
    try {
      await block(page, 'vor').locator('.ctp-files').waitFor()
      assert.deepEqual(await names(page, 'vor'), ['ВОР Корпус 1.xlsx', 'ВОР Корпус 2.xlsx'])
      assert.deepEqual(await block(page, 'vor').locator('.ctp-files button').allTextContents(), ['Скачать', 'Скачать'])
      assert.deepEqual(await names(page, 'rd'), ['Ведомость по корпусам.pdf', 'РД КЖ лист 1.pdf', 'РД КЖ лист 2.pdf', 'РД КЖ лист 3.pdf'])
      assert.deepEqual(await names(page, 'docs'), ['Техническое задание.pdf', 'График производства работ.pdf'])
      const link = page.getByRole('link', { name: 'Тендерный пакет целиком (ссылка отдела)' })
      assert.equal(await link.getAttribute('href'), 'https://disk.example.ru/pack')
      assert.equal(await link.getAttribute('target'), '_blank')
      assert.match(await link.getAttribute('rel'), /noopener/)

      const opened = async () => [await isOpen(page, 'vor'), await isOpen(page, 'rd'), await isOpen(page, 'docs')]
      const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('osp:contractor-package-closed:t-part')))
      // Событие toggle у <details> приходит после щелчка: память ждём.
      const waitStored = (want) => page.waitForFunction((value) => localStorage.getItem('osp:contractor-package-closed:t-part') === value, JSON.stringify(want))
      // С клавиатуры: фокус на заголовке, Enter и пробел сворачивают и раскрывают.
      await block(page, 'rd').locator('summary').focus()
      await page.keyboard.press('Enter')
      await waitStored(['rd'])
      assert.deepEqual(await opened(), [true, false, true])
      await page.keyboard.press('Space')
      await waitStored([])
      await block(page, 'rd').locator('.ctp-files').waitFor()
      // Мышью: свёрнута одна «Рабочая документация».
      await block(page, 'rd').locator('summary').click()
      await waitStored(['rd'])

      // Переход на «Отправку КП» и обратно, затем F5 — свёрнута только она.
      await tab(page, 'offer').click()
      await tab(page, 'package').click()
      await page.locator('.ctp-blocks').waitFor()
      assert.deepEqual(await opened(), [true, false, true])
      await page.reload()
      await block(page, 'docs').locator('.ctp-files').waitFor()
      assert.deepEqual(await opened(), [true, false, true])
      assert.deepEqual(await stored(), ['rd'])

      // Другой тендер — своя память: всё раскрыто.
      await page.evaluate(() => window.__standSetScenario('other'))
      await page.locator('.tsc-crumbs', { hasText: '452' }).waitFor()
      await block(page, 'vor').locator('summary').waitFor()
      assert.equal(await page.locator('details.ctp-block[open]').count(), 3)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('прежняя ссылка ?sub=rd раскрывает свёрнутую «Рабочую документацию» (и помнит это); прочие свёрнутые и неизвестное значение — как были', async () => {
    // Свёрнутое прежде — один раз на вкладку браузера: при F5 и переходах память остаётся той, что оставил экран.
    const init = () => {
      if (sessionStorage.getItem('seeded')) return
      sessionStorage.setItem('seeded', '1')
      localStorage.setItem('osp:contractor-package-closed:t-part', '["rd","docs"]')
    }
    const { page, errors, close } = await open('s=participant&view=package&sub=rd', { init })
    try {
      const opened = async () => [await isOpen(page, 'vor'), await isOpen(page, 'rd'), await isOpen(page, 'docs')]
      const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('osp:contractor-package-closed:t-part')))
      await block(page, 'rd').locator('.ctp-files').waitFor()
      assert.deepEqual(await opened(), [true, true, false])
      assert.deepEqual(await stored(), ['docs'])
      // Переключение вкладок убирает sub из адреса, а блок остаётся раскрытым.
      await tab(page, 'offer').click()
      await tab(page, 'package').click()
      assert.equal(new URL(page.url()).searchParams.get('sub'), null)
      await block(page, 'rd').locator('.ctp-files').waitFor()
      await page.goto(page.url().replace(/view=package/, 'view=package&sub=мусор'))
      await block(page, 'rd').locator('.ctp-files').waitFor()
      assert.deepEqual(await opened(), [true, true, false])
      await block(page, 'rd').locator('summary').click()
      await page.waitForFunction(() => localStorage.getItem('osp:contractor-package-closed:t-part') === '["docs","rd"]')
      await page.reload()
      await block(page, 'vor').locator('.ctp-files').waitFor()
      assert.deepEqual(await opened(), [true, false, false], 'неизвестный sub свёрнутое не раскрывает')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('вход до заявки: «Отправка КП» недоступна; «Участвовать и расценить» → заявка → вкладка доступна и открыта', async () => {
    const { page, errors, close } = await open('s=open&openDocs=1')
    try {
      assert.equal(await page.locator('.tsc-head [data-chip]').count(), 0, 'у «Не участвуете» нет плашки-чипа')
      assert.equal(await text(page.locator('.tsc-head .ctp-none')), 'Не участвуете')
      const offer = tab(page, 'offer')
      assert.equal(await offer.getAttribute('aria-disabled'), 'true')
      assert.equal(await offer.getAttribute('title'), 'Доступно после заявки на участие')
      assert.equal(await text(offer.locator('small')), 'после заявки')
      assert.equal(await activeTab(page), 'package')
      assert.equal(await page.locator('.ctp-block').count(), 0, 'без заявки блоков и файлов нет')
      assert.equal(await page.locator('.ctp-files').count(), 0)
      assert.match(await text(page.locator('[data-note="join"]')), /Файлы тендера откроются после заявки на участие\. Чтобы расценить ВОР и отправить КП, нажмите «Участвовать и расценить»/)
      assert.equal(await text(tab(page, 'package').locator('small')), 'файлы — после заявки')
      // Файлы лежат в базе, но экран их не читает: без доступа строки s3_documents не отдаются.
      assert.ok(!(await requestedTables(page)).includes('s3_documents'), 'без заявки файлы не запрашиваются')
      assert.equal(await page.locator('.tsc-head').getByRole('button', { name: 'Участвовать и расценить' }).count(), 1, 'кнопка — в шапке')

      // Щелчок по недоступной вкладке её не открывает (кнопка помечена aria-disabled, не disabled: Playwright без force считает её недоступной).
      await offer.click({ force: true })
      assert.equal(await activeTab(page), 'package')
      assert.equal(await page.locator('.bid-ws').count(), 0)

      await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
      await page.locator('.bid-ws').waitFor({ timeout: 60000 })
      assert.equal((await calls(page, 'bid_request')).length, 1)
      assert.equal(await offer.getAttribute('aria-disabled'), null)
      assert.equal(await activeTab(page), 'offer')
      assert.equal(view(page), 'offer')
      assert.equal(await text(page.locator('.tsc-head [data-chip]')), 'Участник')
      assert.equal(await page.getByRole('button', { name: /Участвовать и расценить/ }).count(), 0, 'кнопка исчезает после заявки')
      assert.equal(await page.locator('[data-note="offer"]').count(), 0, 'участнику пояснений нет: порядок показывают шаги, жёлтой плашки о заявке тоже нет')
      assert.deepEqual(await page.evaluate(() => window.__tenderChanges), [{ access: 'pending' }], 'страница узнаёт о заявке')
      await concreteRow(page).waitFor({ timeout: 60000 })
      assert.equal(await page.getByRole('button', { name: 'Отказаться от участия' }).count(), 0, 'заявку отказом не отзывают')
      // Заявка открыла и файлы тендера: блоки пакета с числом файлов.
      await tab(page, 'package').click()
      await block(page, 'vor').locator('summary').waitFor()
      assert.equal(await text(block(page, 'vor').locator('summary')), 'ВОР · 2 файла')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('прямая ссылка ?view=offer и F5; неизвестное значение — пакет; ?tab=company вкладку экрана не меняет', async () => {
    const { page, errors, close } = await open('s=participant&view=offer')
    try {
      await page.locator('.bid-ws').waitFor({ timeout: 60000 })
      assert.equal(await activeTab(page), 'offer')
      assert.equal(await page.locator('.tsc-seg:not([data-seg="bid"])').count(), 0, 'подвкладок нет: переключатель — только у расценки')
      await page.reload()
      await page.locator('.bid-ws').waitFor({ timeout: 60000 })
      assert.equal(await activeTab(page), 'offer')
      assert.equal(view(page), 'offer')
      // Переход по вкладкам пишет только свой параметр view: чужие параметры адреса остаются.
      await tab(page, 'package').click()
      assert.equal(view(page), 'package')
      assert.equal(new URL(page.url()).searchParams.get('s'), 'participant')
      assert.equal(new URL(page.url()).searchParams.get('tab'), null, '?tab= экран не пишет')
      await page.goto(page.url().replace(/view=package/, 'view=мусор'))
      await page.locator('.tsc-head').waitFor()
      assert.equal(await activeTab(page), 'package')
      await page.goto(page.url().replace(/view=[^&]*/, 'tab=offer'))
      await page.locator('.tsc-head').waitFor()
      assert.equal(await activeTab(page), 'package', '?tab=offer экран подрядчика не читает')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('отклонённая заявка: «Отправка КП» недоступна, прямая ссылка ведёт в пакет с объяснением, файлов нет', async () => {
    const { page, errors, close } = await open('s=rejected&view=offer&openDocs=1')
    try {
      assert.equal(await activeTab(page), 'package')
      const note = page.locator('[data-note="rejected"]')
      assert.match(await text(note), /^Заявка на участие отклонена, отправка КП недоступна\. Вопросы — tender\.osp@su10\.ru\.$/)
      assert.equal(await note.locator('a').getAttribute('href'), 'mailto:tender.osp@su10.ru')
      assert.equal(await tab(page, 'offer').getAttribute('aria-disabled'), 'true')
      assert.equal(await tab(page, 'offer').getAttribute('title'), 'Заявка отклонена — отправка КП недоступна')
      assert.equal(await text(tab(page, 'offer').locator('small')), 'заявка отклонена')
      assert.equal(await text(page.locator('.tsc-head [data-chip]')), 'Отклонена')
      assert.equal(await page.getByRole('button', { name: /Участвовать и расценить/ }).count(), 0, 'отклонённая заявка заново не подаётся')
      assert.equal(await page.locator('.bid-ws').count(), 0)
      assert.equal(await page.locator('.ctp-files').count(), 0)
      assert.ok(!(await requestedTables(page)).includes('s3_documents'), 'файлы отклонённой заявки не запрашиваются')
      // Сведения и ссылка на пакет отдела остаются.
      assert.equal(await page.getByRole('link', { name: 'Тендерный пакет целиком (ссылка отдела)' }).count(), 1)

      // Без ?view=offer пояснения нет, пока подрядчик сам не нажмёт недоступную карточку.
      await page.goto(page.url().replace(/&view=offer/, ''))
      await page.locator('.tsc-head').waitFor()
      assert.equal(await page.locator('[data-note="rejected"]').count(), 0)
      await tab(page, 'offer').click({ force: true })
      await page.locator('[data-note="rejected"]').waitFor()
      assert.equal(await activeTab(page), 'package')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('шапка: статус участия — сразу после номера, перед названием объекта', async () => {
    for (const [query, label] of [['s=participant', 'Участник'], ['s=open', 'Не участвуете']]) {
      const { page, errors, close } = await open(query)
      try {
        const head = page.locator('.tsc-head')
        const status = head.locator('[data-chip], .ctp-none')
        await status.waitFor()
        assert.equal(await text(status), label)
        const [num, chip, title] = await Promise.all([head.locator('.tsc-crumbs').boundingBox(), status.boundingBox(), head.locator('h1').boundingBox()])
        assert.ok(num.x + num.width <= chip.x, `статус правее номера: ${JSON.stringify({ num, chip })}`)
        assert.ok(chip.x + chip.width <= title.x, `название объекта правее статуса: ${JSON.stringify({ chip, title })}`)
        const middle = (box) => box.y + box.height / 2
        assert.ok(Math.abs(middle(num) - middle(chip)) < 8 && Math.abs(middle(title) - middle(chip)) < 8, `в одну строку: ${JSON.stringify({ num, chip, title })}`)
        assert.deepEqual(errors, [])
      } finally { await close() }
    }
  })

  it('один экземпляр рабочего места: при смене вкладки не пересоздаётся и не читает ведомости заново', async () => {
    const { page, errors, close } = await open('s=participant')
    try {
      assert.equal(await page.locator('.bid-ws').count(), 0, 'пока вкладку не открывали, рабочего места нет')
      await openOffer(page)
      assert.equal(await page.locator('.bid-ws').count(), 1)
      assert.equal((await calls(page, 'bid_positions')).length, 1)
      const kept = page.locator('.tsc-pane[data-kept-tab="offer"]')
      for (let i = 0; i < 3; i++) {
        await tab(page, 'package').click()
        // Роутер меняет адрес отложенным обновлением (startTransition): выбор вкладки ждём, а не читаем сразу после щелчка.
        await page.locator('.tsc-tab[data-tab="package"][aria-selected="true"]').waitFor()
        assert.equal(await activeTab(page), 'package')
        assert.equal(await page.locator('.bid-ws').count(), 1, 'в пакете рабочее место остаётся в странице, скрытое')
        assert.equal(await kept.getAttribute('hidden'), '')
        assert.equal(await page.locator('.bid-ws:visible').count(), 0)
        await tab(page, 'offer').click()
        await page.locator('.tsc-tab[data-tab="offer"][aria-selected="true"]').waitFor()
        assert.equal(await page.locator('.bid-ws').count(), 1, 'ровно один экземпляр — не два')
        assert.equal(await kept.getAttribute('hidden'), null)
      }
      assert.equal((await calls(page, 'bid_positions')).length, 1, 'ведомости читались один раз')
      assert.equal(await page.locator('.tsc-pane').count(), 1, 'в панели — только сохранённая «Отправка КП»')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('цена, набранная во время записи, не теряется при смене вкладки; запись доходит, ввод на месте', async () => {
    const { page, errors, close } = await open('s=participant')
    try {
      await openOffer(page)
      // Запись «зависает» на сервере: пока она идёт, подрядчик уходит в пакет и возвращается.
      await page.evaluate(() => { window.__hold = { bid_rates_save: new Promise((resolve) => { window.__release = resolve }) } })
      const input = concreteRow(page).locator('.bid-money-input')
      await input.fill('7800,5')
      await input.press('Enter')
      await waitCalls(page, 'bid_rates_save', 1)
      await tab(page, 'package').click()
      assert.equal(await activeTab(page), 'package')
      await page.evaluate(() => window.__release())
      await page.waitForFunction(() => window.__fakeDb.tender_bid_rates.length === 1)
      await tab(page, 'offer').click()
      assert.match((await input.inputValue()).replace(/\s/g, ''), /^7800,50?$/, 'цена на месте (после записи — с копейками)')
      await page.locator('.bid-save', { hasText: 'Сохранено' }).waitFor({ timeout: 10000 })
      const saves = await calls(page, 'bid_rates_save')
      assert.equal(saves.length, 1)
      assert.equal(saves[0].rows[0].price, 7800.5)
      assert.equal(await page.evaluate(() => window.__fakeDb.tender_bid_rates[0].price), 7800.5)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('отказ сервера при записи цены: вкладки меняются, ввод и очередь остаются, «Повторить» дописывает', async () => {
    const { page, errors, close } = await open('s=participant')
    try {
      await openOffer(page)
      await page.evaluate(() => { window.__fail = { bid_rates_save: { times: 1, code: '42501', message: 'Приём предложений закрыт' } } })
      const input = concreteRow(page).locator('.bid-money-input')
      await input.fill('7800,5')
      await input.press('Enter')
      const bar = page.getByRole('alert').filter({ hasText: 'Не сохранено' })
      await bar.waitFor({ timeout: 15000 })
      assert.match(await text(bar), /Не сохранено: 1 — Приём предложений закрыт/)
      await tab(page, 'package').click()
      await tab(page, 'offer').click()
      assert.match((await input.inputValue()).replace(/\s/g, ''), /^7800,50?$/, 'после ухода в пакет и возврата ввод на месте')
      assert.match(await text(bar), /Не сохранено: 1/, 'очередь не потеряна')
      assert.equal(await page.evaluate(() => window.__fakeDb.tender_bid_rates.length), 0, 'в базе цены ещё нет')
      await bar.getByRole('button', { name: 'Повторить' }).click()
      await page.locator('.bid-save', { hasText: 'Сохранено' }).waitFor({ timeout: 15000 })
      assert.equal((await calls(page, 'bid_rates_save')).length, 2)
      assert.equal(await page.evaluate(() => window.__fakeDb.tender_bid_rates[0].price), 7800.5)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  // Анкета — в «Моей компании» (решение 24.12.2026 № 9): туда ведёт ссылка шага «Заполнить анкету» («осталось N полей»), обратно —
  // «Вернуться к тендеру № N»; поля этого тендера — в блоке «Для тендера № N».
  const anketaLink = (page) => page.locator('.kp-line [data-step="anketa"] a')
  const visitField = (page) => page.locator('textarea#bid-f-f-visit')
  const formRow = (page, label = 'Информация о посещении') => page.locator('.cab-org-form .cab-org-row', { hasText: label })
  const formNote = (page) => page.locator('.cab-org .cab-note.is-warn')
  const savedVisit = (page) => page.evaluate(() => window.__fakeDb.tender_bid_forms.find((f) => f.tender_id === 't-part').answers['f-visit']?.value)
  const openAnketa = async (page) => {
    await anketaLink(page).click()
    await visitField(page).waitFor({ timeout: 60000 })
  }
  const backToTender = async (page) => {
    await page.getByRole('link', { name: /^← Вернуться к тендеру № / }).click()
    await page.locator('.bid-ws').waitFor({ timeout: 60000 })
  }

  it('анкета: ответ, который записывается во время ухода в тендер, не теряется и при возврате читается после записи', async () => {
    const { page, errors, close } = await open('s=participant')
    try {
      await openOffer(page)
      await openAnketa(page)
      assert.equal(await text(page.locator('#cab-org-tender')), 'Для тендера № 451 · ЖК «Северный квартал»')
      const field = visitField(page)
      await page.evaluate(() => { window.__hold = { bid_form_save: new Promise((resolve) => { window.__release = resolve }) } })
      await field.fill('Объект посетили 12.12')
      await field.blur()
      await waitCalls(page, 'bid_form_save', 1)
      await backToTender(page)
      assert.equal(view(page), 'offer')
      // Кнопкой «назад» — снова в анкету, пока запись идёт: анкета читается после записи, прежний пустой ответ не показывается.
      await page.goBack()
      await page.locator('.cab-org .cab-state', { hasText: 'Загрузка анкеты' }).waitFor()
      assert.equal(await field.count(), 0)
      assert.equal(await savedVisit(page), undefined, 'в базе ответа ещё нет')
      await page.evaluate(() => window.__release())
      await field.waitFor()
      assert.equal(await field.inputValue(), 'Объект посетили 12.12')
      assert.equal(await savedVisit(page), 'Объект посетили 12.12')
      assert.equal((await calls(page, 'bid_form_save')).length, 1)
      // Расценка видит записанный ответ: незаполненным осталось одно поле.
      await backToTender(page)
      await page.locator('.kp-line [data-step="anketa"]').getByRole('link', { name: 'осталось 1 поле' }).waitFor()
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('анкета: отказ сервера — ответ остаётся, запись повторяется (по потере фокуса и по «Повторить»); уход в тендер дописывает несохранённое', async () => {
    const { page, errors, close } = await open('s=participant')
    try {
      await openOffer(page)
      await openAnketa(page)
      const field = visitField(page)
      await page.evaluate(() => { window.__fail = { bid_form_save: { times: 2, code: '42501', message: 'Нет доступа к анкете' } } })
      await field.fill('Объект посетили 12.12')
      await field.blur()
      const row = formRow(page)
      await row.locator('.cab-org-state.is-error').waitFor()
      assert.match(await text(row.locator('.cab-org-state')), /не сохранено/)
      assert.match(await text(formNote(page)), /Нет доступа к анкете/)
      assert.equal(await field.inputValue(), 'Объект посетили 12.12', 'ответ на месте')

      // 1) Потеря фокуса без правки повторяет запись (не только у «изменённого» поля): вторая попытка тоже отказана.
      await field.focus()
      await field.blur()
      await waitCalls(page, 'bid_form_save', 2)
      await row.locator('.cab-org-state.is-error').waitFor()
      // 2) «Повторить» — третья попытка проходит.
      await formNote(page).getByRole('button', { name: 'Повторить' }).click()
      await row.locator('.cab-org-state.is-saved').waitFor({ timeout: 15000 })
      assert.equal((await calls(page, 'bid_form_save')).length, 3)
      assert.equal(await savedVisit(page), 'Объект посетили 12.12')
      assert.equal(await formNote(page).count(), 0)

      // 3) Отказ и сразу уход в тендер: блок при закрытии пишет несохранённое ещё раз — ввод не пропадает.
      await page.evaluate(() => { window.__fail = { bid_form_save: { times: 1, code: '42501', message: 'Нет доступа к анкете' } } })
      await field.fill('Объект посетили 13.12')
      await field.blur()
      await row.locator('.cab-org-state.is-error').waitFor()
      await backToTender(page)
      await waitCalls(page, 'bid_form_save', 5)
      await page.waitForFunction(() => window.__fakeDb.tender_bid_forms[0].answers['f-visit']?.value === 'Объект посетили 13.12')
      await page.goBack()
      await field.waitFor()
      assert.equal(await field.inputValue(), 'Объект посетили 13.12')
      assert.equal((await calls(page, 'bid_form_save')).length, 5)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('анкета: сбой связи — запись повторяется сама с растущей паузой 3 → 6 → 12 → 30 → 30 с, не больше пяти раз; дальше только «Повторить»', async () => {
    const { page, errors, close } = await open('s=participant', { clock: true })
    try {
      await openOffer(page)
      await openAnketa(page)
      const field = visitField(page)
      // Шесть отказов подряд (первая запись и пять автоповторов), седьмая попытка — по кнопке — проходит.
      await page.evaluate(() => { window.__fail = { bid_form_save: { times: 6, message: 'Failed to fetch' } } })
      await field.fill('Ответ после сбоя')
      await field.blur()
      const row = formRow(page)
      const note = formNote(page)
      const saves = async () => (await calls(page, 'bid_form_save')).length
      // n-й отказ получен и показан (плашка и состояние поля), повтор по таймеру назначен.
      const refused = async (n) => {
        await page.waitForFunction((k) => (window.__refused || []).length >= k, n)
        await page.waitForTimeout(200)
        await row.locator('.cab-org-state.is-error').waitFor()
        await note.waitFor()
      }
      // Время страницы идёт вперёд: до паузы повтора нет, после неё — ровно один.
      const notYet = async (ms, n) => { await page.clock.fastForward(ms); await page.waitForTimeout(300); assert.equal(await saves(), n, `за ${ms} мс повтора ещё быть не должно`) }
      const due = async (ms, n) => { await page.clock.fastForward(ms); await waitCalls(page, 'bid_form_save', n); await refused(n) }

      await refused(1)
      assert.equal(await note.getAttribute('role'), 'alert', 'первый сбой объявляется как alert')
      await notYet(1000, 1)
      await due(2500, 2) // пауза 3 с
      assert.equal(await note.getAttribute('role'), 'status', 'повторные сбои — status, а не новый alert')
      await notYet(4000, 2)
      await due(2500, 3) // пауза 6 с
      await notYet(8000, 3)
      await due(5000, 4) // пауза 12 с
      await notYet(20000, 4)
      await due(11000, 5) // пауза 30 с
      await notYet(20000, 5)
      await due(11000, 6) // пауза 30 с — пятый и последний автоповтор
      assert.equal(await note.getAttribute('role'), 'status')
      // Автоповторов больше нет: сколько бы времени ни прошло.
      await notYet(10 * 60 * 1000, 6)
      assert.equal(await row.locator('.cab-org-state.is-error').count(), 1, 'ошибка остаётся на виду')
      // «Повторить» — работает и после последнего автоповтора.
      await note.getByRole('button', { name: 'Повторить' }).click()
      await row.locator('.cab-org-state.is-saved').waitFor({ timeout: 15000 })
      assert.equal(await saves(), 7)
      assert.equal(await savedVisit(page), 'Ответ после сбоя')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('анкета: успешный автоповтор записывает ответ без нажатий', async () => {
    const { page, errors, close } = await open('s=participant', { clock: true })
    try {
      await openOffer(page)
      await openAnketa(page)
      const field = visitField(page)
      await page.evaluate(() => { window.__fail = { bid_form_save: { times: 1, message: 'Failed to fetch' } } })
      await field.fill('Ответ после сбоя')
      await field.blur()
      const row = formRow(page)
      await row.locator('.cab-org-state.is-error').waitFor()
      await page.waitForTimeout(200)
      await page.clock.fastForward(3500)
      await row.locator('.cab-org-state.is-saved').waitFor({ timeout: 15000 })
      assert.equal((await calls(page, 'bid_form_save')).length, 2)
      assert.equal(await savedVisit(page), 'Ответ после сбоя')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('анкета: отметка у расценки — сколько полей пусто; «Подставить» ответы прошлой анкеты заполняет блок, и отметка снимается', async () => {
    const { page, errors, close } = await open('s=other') // № 452: анкета по этому тендеру ещё не заполнялась
    try {
      // Прошлая анкета — до открытия расценки: выборки стенда кэшируются.
      await page.evaluate(() => window.__fakeDb.tender_bid_forms.push({
        id: 'form-prev', tender_id: 't-done', counterparty_id: 'cp-alpha', updated_at: '2026-11-20T10:00:00Z',
        answers: {
          'f-name': { label: 'Наименование контрагента', value: 'ООО Альфа' },
          'f-vat': { label: 'Ставка НДС', value: '7 %' },
          'f-visit': { label: 'Информация о посещении объекта', value: 'Были на объекте 10.11' },
        },
      }))
      await openOffer(page)
      assert.equal(await text(anketaLink(page)), 'осталось 3 поля')
      await page.locator('.kp-confirm[title*="анкета — не заполнено 3 поля"]').first().waitFor()
      assert.equal(await page.locator('.bid-tools [role="tab"]', { hasText: 'Анкета' }).count(), 0, 'вкладки «Анкета» в расценке нет')

      await openAnketa(page)
      const fill = page.getByRole('button', { name: 'Подставить ответы из прошлой анкеты' })
      await fill.click()
      await formRow(page).locator('.cab-org-state.is-saved').waitFor({ timeout: 15000 })
      assert.equal(await visitField(page).inputValue(), 'Были на объекте 10.11')
      assert.equal(await page.locator('select#bid-f-f-vat').inputValue(), '7 %')
      assert.equal(await fill.count(), 0, 'после подстановки кнопки нет')
      const saved = await calls(page, 'bid_form_save')
      assert.equal(saved.length, 1)
      assert.equal(saved[0].p_tender, 't-other')
      assert.deepEqual(saved[0].answers, { 'f-name': 'ООО Альфа', 'f-vat': '7 %', 'f-visit': 'Были на объекте 10.11' })

      await backToTender(page)
      // Анкета прочитана (остались только цены) — отметки больше нет.
      await page.locator('.kp-confirm[title^="Осталось: без цены"]').first().waitFor({ timeout: 60000 })
      assert.doesNotMatch(await page.locator('.kp-confirm').first().getAttribute('title'), /анкета/)
      assert.equal(await anketaLink(page).count(), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('переход к другому тендеру: цена, не дожидавшаяся записи, дописывается; экран начинается заново', async () => {
    const { page, errors, close } = await open('s=participant')
    try {
      await openOffer(page)
      const input = concreteRow(page).locator('.bid-money-input')
      await input.fill('7800,5')
      await input.press('Enter')
      // Не дожидаясь записи (пауза 600 мс) — к другому тендеру.
      await page.evaluate(() => window.__standSetScenario('other'))
      await page.waitForFunction(() => document.querySelector('.tsc-crumb-cur')?.textContent === '№ 452')
      await waitCalls(page, 'bid_rates_save', 1)
      const saves = await calls(page, 'bid_rates_save')
      assert.equal(saves.length, 1, 'прощальная запись ушла')
      assert.equal(saves[0].p_tender, 't-part')
      assert.equal(saves[0].rows[0].price, 7800.5)
      assert.equal(await page.locator('.bid-ws').count() <= 1, true)
      assert.equal(await text(page.locator('.tsc-head h1')), 'ЖК «Лесной»')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Инструкции» — кнопкой справа вверху в шапке, только на «Отправке КП»; открывает «Как отправить КП»', async () => {
    const { page, errors, close } = await open('s=participant')
    try {
      const button = page.locator('.tsc-head .ctp-how')
      await page.locator('.ctp-blocks').waitFor()
      assert.equal(await button.count(), 0, 'на «Тендерном пакете» кнопки нет')
      await openOffer(page)
      await button.waitFor()
      assert.equal(await text(button), 'Инструкции')
      const [own, head] = await Promise.all([button.boundingBox(), page.locator('.tsc-head').boundingBox()])
      assert.ok(head.x + head.width - (own.x + own.width) <= 20 && own.y - head.y <= 20, `правый верхний угол шапки: ${JSON.stringify({ own, head })}`)
      await button.click()
      await page.getByRole('dialog', { name: /Как отправить КП/ }).waitFor()
      await page.keyboard.press('Escape')
      await page.getByRole('dialog').waitFor({ state: 'detached' })
      await tab(page, 'package').click()
      await button.waitFor({ state: 'detached' })
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('телефон 390: вместо «Инструкций» — панель шагов, пустое место под кнопку строку в шапке не занимает; с кнопкой — на виду', async () => {
    const phone = { viewport: { width: 390, height: 844 } }
    // Высота строки названия с местом под кнопки и без него: пустое место не должно её менять.
    const headRows = (page) => page.evaluate(() => {
      const title = document.querySelector('.tsc-title')
      const tools = title.querySelector('.tsc-tools')
      const withTools = title.getBoundingClientRect().height
      const shown = tools.getClientRects().length > 0
      tools.style.display = 'none'
      const without = title.getBoundingClientRect().height
      tools.style.display = ''
      return { shown, extra: Math.round(withTools - without) }
    })
    const running = await open('s=participant', phone)
    try {
      await running.page.locator('.ctp-blocks').waitFor()
      // В пакете справа — лампочка подсказок: шапку она не увеличивает.
      assert.equal(await running.page.locator('.ctp-tour-btn').count(), 1)
      assert.deepEqual(await headRows(running.page), { shown: true, extra: 0 }, '«Тендерный пакет»')
      // На телефоне позиции — карточками, а не строками таблицы: ждём панель шагов (она появляется, когда ведомости прочитаны).
      await tab(running.page, 'offer').click()
      await running.page.locator('.kp-bar').waitFor({ timeout: 60000 })
      assert.equal(await running.page.locator('.ctp-how').count(), 0, 'на телефоне кнопки нет')
      assert.equal(await running.page.locator('.tsc-head .ctp-head-slot').count(), 1)
      assert.deepEqual(await headRows(running.page), { shown: false, extra: 0 }, '«Отправка КП»')
      assert.deepEqual(running.errors, [])
    } finally { await running.close() }
    // Приём закрыт — панели нет, «Инструкции» остаются в шапке.
    const done = await open('s=completed', phone)
    try {
      await tab(done.page, 'offer').click()
      await done.page.locator('.tsc-head .ctp-how').waitFor({ timeout: 60000 })
      assert.equal((await headRows(done.page)).shown, true)
      assert.deepEqual(done.errors, [])
    } finally { await done.close() }
  })

  it('отказ от участия: участнику — кнопка в «Отправке КП»; после подтверждения расценка становится только для чтения', async () => {
    const { page, errors, close } = await open('s=participant')
    try {
      await openOffer(page)
      await page.getByRole('button', { name: 'Отказаться от участия' }).click()
      await page.locator('.tsc-head [data-chip]', { hasText: 'Отказались' }).waitFor()
      const rpc = await calls(page, 'contractor_set_participation')
      assert.deepEqual(rpc.map((c) => c.p_status), ['declined'])
      assert.equal(await page.evaluate(() => window.__declined), 1)
      assert.deepEqual(await page.evaluate(() => window.__tenderChanges), [{ participationStatus: 'declined' }])
      assert.equal(await page.getByRole('button', { name: 'Отказаться от участия' }).count(), 0)
      assert.match(await text(page.locator('[data-note="offer"]')), /Вы отказались от участия в тендере — расценка и анкета только для чтения/)
      await page.waitForFunction(() => document.querySelectorAll('.bid-money-input:not([disabled])').length === 0)
      assert.equal(await text(tab(page, 'offer').locator('small')), 'только чтение')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('завершённый тендер: только чтение; итог «Вы на 2-м месте · победитель дешевле на 7 %»; срок без отсчёта; ни отказа, ни заявки', async () => {
    const { page, errors, close } = await open('s=completed&result=second')
    try {
      const chip = page.locator('.tsc-head [data-chip="place"]')
      await chip.waitFor()
      assert.equal(await text(chip), 'Вы на 2-м месте победитель дешевле на 7 %')
      assert.equal(await text(fact(page, 'tenderEnd')), 'до 12.11.2026', 'срок без «через N дн.»')
      assert.equal(await page.getByRole('button', { name: /Участвовать и расценить/ }).count(), 0)
      const resultCalls = await calls(page, 'bid_tender_result')
      assert.equal(resultCalls.length, 1)
      assert.equal(resultCalls[0].p_tender, 't-done')
      assert.equal(resultCalls[0].p_account, undefined, 'подрядчик вызывает без учётки: организацию определяет сервер')
      await openOffer(page)
      assert.match(await text(page.locator('[data-note="offer"]')), /^Приём КП завершён — расценка и анкета только для чтения\.$/)
      assert.equal(await page.locator('.bid-money-input:not([disabled])').count(), 0)
      assert.ok(await page.locator('.bid-money-input[disabled]').count() > 0)
      assert.match(await text(page.locator('.bid-save')), /Только просмотр/)
      assert.equal(await page.getByRole('button', { name: 'Отказаться от участия' }).count(), 0)
      assert.equal(await page.getByRole('button', { name: 'Загрузить файл с ценами' }).count(), 0)
      assert.equal(await text(tab(page, 'offer').locator('small')), 'только чтение')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('каждый вид итога: победа (со своей частью работ), 2-е место без процента, итоги подводятся, перезапуск, итога нет', async () => {
    const cases = [
      ['win', 'Вы победили', null],
      ['win-scope', 'Вы победили', 'часть работ: монтаж оконных блоков, секции 1–2'],
      ['second', 'Вы на 2-м месте', 'победитель дешевле на 7 %'],
      ['second-nopct', 'Вы на 2-м месте', null],
      ['summing', 'Итоги подводятся', null],
      ['restart', 'Тендер перезапущен', null],
      ['closed', 'Тендер завершён', null],
      ['empty', 'Тендер завершён', null],
    ]
    for (const [mode, label, note] of cases) {
      const { page, errors, close } = await open(`s=completed&result=${mode}`)
      try {
        const box = page.locator('.tsc-head .ctp-result')
        await box.waitFor()
        assert.equal(await text(box.locator('.cab-chip')), label, mode)
        assert.equal(await box.locator('small').count() ? await text(box.locator('small')) : null, note, mode)
        assert.doesNotMatch(await text(page.locator('.tsc-head')), /(победител[ья]|Победител).*(Ромашк|ООО)/, 'имени победителя нет')
        assert.deepEqual(errors, [], mode)
      } finally { await close() }
    }
  })

  it('старая база без функции итога: «Тендер завершён» без итога и без ошибки в консоли; сбой чтения — тоже без итога, экран работает', async () => {
    const old = await open('s=completed&result=missing')
    try {
      await old.page.locator('.tsc-head .ctp-result').waitFor()
      assert.equal(await text(old.page.locator('.tsc-head .cab-chip')), 'Тендер завершён')
      assert.equal(await old.page.locator('.tsc-head .ctp-result small').count(), 0)
      assert.equal((await calls(old.page, 'bid_tender_result')).length, 1)
      await openOffer(old.page)
      assert.deepEqual(old.errors, [], 'нет функции — это не ошибка')
    } finally { await old.close() }
    const broken = await open('s=completed&result=error')
    try {
      await broken.page.locator('.tsc-head .ctp-result').waitFor()
      assert.equal(await text(broken.page.locator('.tsc-head .cab-chip')), 'Тендер завершён')
      assert.ok(broken.errors.some((e) => /Итог тендера/.test(e)), 'настоящий сбой в консоль пишется')
    } finally { await broken.close() }
  })

  it('идущий тендер итога не запрашивает; учётка с регистрации — тоже (функции ей нет, завершённые не показываются)', async () => {
    const running = await open('s=participant')
    try {
      await running.page.locator('.tsc-head [data-chip]').waitFor()
      assert.equal((await calls(running.page, 'bid_tender_result')).length, 0)
    } finally { await running.close() }
    const self = await open('s=completed&selfReg=1')
    try {
      await self.page.locator('.tsc-head .ctp-result').waitFor()
      assert.equal(await text(self.page.locator('.tsc-head .cab-chip')), 'Тендер завершён')
      assert.equal((await calls(self.page, 'bid_tender_result')).length, 0)
      assert.deepEqual(self.errors, [])
    } finally { await self.close() }
  })

  it('нет предпросмотров: в пакете у файла только «Скачать», ни веса, ни окна; счёт снабжения в расценке открывается окном', async () => {
    const { page, context, errors, close } = await open('s=participant&supply=1&supplyTaken=1')
    try {
      for (const sub of ['vor', 'rd', 'docs']) {
        await openBlock(page, sub)
        const pane = await text(page.locator('.tsc-panel'))
        assert.doesNotMatch(pane, /Открыть|Просмотр|Предпросмотр|\d\s?(КБ|МБ|Б)\b|\d+[.,]\d+\s?МБ/, `в «${sub}» есть предпросмотр или вес файла`)
        assert.equal(await page.getByRole('button', { name: /Открыть|Просмотр|Предпросмотр/ }).count(), 0)
        for (const name of await block(page, sub).locator('.ctp-fname-text').all()) {
          await name.click()
          assert.equal(await page.locator('[role="dialog"], .s3-doc-modal, .s3-doc-preview-overlay').count(), 0, 'щелчок по имени файла окна не открывает')
        }
        assert.equal(await page.locator('.ctp-files a').count(), 0, 'имя файла — не ссылка')
      }
      assert.equal(await page.locator('iframe, embed, object').count(), 0)
      // Единственное исключение — просмотр счёта снабжения в расценке.
      await openOffer(page)
      await page.getByRole('button', { name: /^Счёт снабжения «Счёт ПСК № 072813\.pdf»/ }).first().click()
      const viewer = page.getByRole('dialog', { name: /Счёт снабжения «Счёт ПСК № 072813\.pdf»/ })
      await viewer.waitFor({ timeout: 30000 })
      assert.equal((await page.evaluate(() => window.__supplyDocCalls)).some((c) => c.view === true), true)
      await page.keyboard.press('Escape')
      await viewer.waitFor({ state: 'detached' })
      assert.equal(context.pages().length, 1)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('скачивание — downloadS3File: файл сохраняется со своим именем, новых вкладок и window.open нет', async () => {
    const { page, context, errors, close } = await open('s=participant')
    try {
      await openBlock(page, 'vor')
      const [saved] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Скачать «ВОР Корпус 2.xlsx»' }).click()])
      assert.equal(saved.suggestedFilename(), 'ВОР Корпус 2.xlsx')
      const presign = await page.evaluate(() => window.__fakeLastPresign)
      assert.equal(presign.download, true, 'ссылка на скачивание, а не на просмотр')
      assert.equal(presign.file_name, 'ВОР Корпус 2.xlsx')
      assert.match(presign.s3_key, /^tenders\/t-part\/.*ВОР Корпус 2\.xlsx$/)
      await openBlock(page, 'docs')
      const [pdf] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Скачать «Техническое задание.pdf»' }).click()])
      assert.equal(pdf.suggestedFilename(), 'Техническое задание.pdf')
      assert.equal(await page.evaluate(() => window.__opened), 0, 'window.open не вызывался')
      assert.equal(context.pages().length, 1, 'новых вкладок нет')
      assert.equal(await page.locator('.ctp-note.is-warn').count(), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('скачивание не удалось — сообщение в пакете, а не окно alert', async () => {
    const { page, errors, close } = await open('s=participant')
    try {
      await openBlock(page, 'vor')
      await page.evaluate(() => { window.__fakeRemoteFiles = 'missing' })
      await page.getByRole('button', { name: 'Скачать «ВОР Корпус 1.xlsx»' }).click()
      const note = page.locator('.ctp-note.is-warn[role="alert"]')
      await note.waitFor()
      assert.match(await text(note), /^«ВОР Корпус 1\.xlsx» не скачался: /)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('шаблон договора подряда: последней строкой «Документов», скачивается маршрутом со своим именем; сводка считает его', async () => {
    const { page, errors, close } = await open('s=participant&template=1')
    try {
      await block(page, 'docs').locator('summary').waitFor()
      await page.waitForFunction(() => document.querySelector('.ctp-block[data-block="docs"] .ctp-block-count')?.textContent.includes('3'))
      assert.match(await text(tab(page, 'package').locator('small')), /^ВОР 2 · РД 4 · документов 3$/)
      await openBlock(page, 'docs')
      assert.deepEqual(await names(page, 'docs'), ['Техническое задание.pdf', 'График производства работ.pdf', 'Шаблон договора подряда.docx'])
      const row = block(page, 'docs').locator('tbody tr').last()
      assert.equal(await row.locator('.ctp-ext').textContent(), 'DOCX', 'вид — как у остальных файлов')
      assert.deepEqual(await page.evaluate(() => window.__templateCalls), [{ tender_id: 't-part', meta: true }], 'список — без ссылки')
      const [saved] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Скачать «Шаблон договора подряда.docx»' }).click()])
      assert.equal(saved.suggestedFilename(), 'Шаблон договора подряда.docx')
      assert.deepEqual((await page.evaluate(() => window.__templateCalls)).at(-1), { tender_id: 't-part' })
      assert.ok(await page.evaluate(() => !window.__fakeLastPresign), 'прямой ссылки по ключу файла нет')
      assert.equal(await page.locator('.ctp-note.is-warn').count(), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('шаблона нет (не прикреплён), заявки нет или отклонена — строки нет; без доступа маршрут не вызывается', async () => {
    const none = await open('s=participant')
    try {
      await openBlock(none.page, 'docs')
      assert.deepEqual(await names(none.page, 'docs'), ['Техническое задание.pdf', 'График производства работ.pdf'])
      assert.equal((await none.page.evaluate(() => window.__templateCalls)).length, 1)
      assert.deepEqual(none.errors, [])
    } finally { await none.close() }
    for (const query of ['s=open&template=1', 's=rejected&template=1']) {
      const { page, errors, close } = await open(query)
      try {
        await page.locator('[data-note], .ctp-none, .tsc-head [data-chip]').first().waitFor()
        assert.equal(await page.locator('.ctp-block').count(), 0, query)
        assert.deepEqual(await page.evaluate(() => window.__templateCalls), [], query)
        assert.deepEqual(errors, [])
      } finally { await close() }
    }
  })

  it('учётка с регистрации без ведомостей и с шаблоном: «Документы · 1 файл» (только шаблон), сводка «ВОР 2 · документов 1»', async () => {
    const { page, errors, close } = await open('s=participant&selfReg=1&template=1')
    try {
      await openBlock(page, 'docs')
      assert.equal(await text(block(page, 'docs').locator('summary')), 'Документы · 1 файл')
      assert.deepEqual(await names(page, 'docs'), ['Шаблон договора подряда.docx'])
      assert.match(await text(tab(page, 'package').locator('small')), /^ВОР 2 · документов 1$/)
      const [saved] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Скачать «Шаблон договора подряда.docx»' }).click()])
      assert.equal(saved.suggestedFilename(), 'Шаблон договора подряда.docx')
      assert.ok(!(await requestedTables(page)).includes('s3_documents'), 's3_documents учётке с регистрации не читаются')
      assert.ok(!(await requestedTables(page)).includes('section_templates'), 'таблица шаблонов подрядчику не читается')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Скачать все документы»: над блоками, ZIP по папкам с шаблоном договора в «Документах», ход «N из M» и итог', async () => {
    const { page, errors, close } = await open('s=participant&template=1')
    try {
      await zipButton(page).waitFor()
      assert.equal(await text(zipButton(page)), 'Скачать все документы')
      assert.equal(await zipStatus(page).isVisible(), false, 'до скачивания строки итога не видно')
      const [bar, first] = await Promise.all([zipButton(page).boundingBox(), page.locator('.ctp-block').first().boundingBox()])
      assert.ok(bar.y + bar.height <= first.y, 'кнопка над блоками')
      assert.ok(Math.abs(bar.x + bar.width - (first.x + first.width)) <= 1, 'и прижата вправо')
      await page.evaluate(() => {
        const labels = window.__zipLabels = []
        const button = document.querySelector('.ctp-zip')
        new MutationObserver(() => labels.push([button.textContent, button.getAttribute('aria-busy')]))
          .observe(button, { subtree: true, childList: true, characterData: true, attributes: true })
      })
      const { name, files } = await downloadZip(page)
      assert.match(name, /^451 .+ — тендерный пакет\.zip$/)
      assert.deepEqual(files, [
        'ВОР/ВОР Корпус 1.xlsx', 'ВОР/ВОР Корпус 2.xlsx',
        'Документы/График производства работ.pdf', 'Документы/Техническое задание.pdf', 'Документы/Шаблон договора подряда.docx',
        'Рабочая документация/Ведомость по корпусам.pdf', 'Рабочая документация/РД КЖ лист 1.pdf', 'Рабочая документация/РД КЖ лист 2.pdf',
        'Рабочая документация/РД КЖ лист 3.pdf',
      ])
      await zipStatus(page).locator('b').waitFor()
      assert.equal(await text(zipStatus(page).locator('b')), 'Архив скачан: 9 файлов')
      assert.equal(await zipStatus(page).getAttribute('role'), 'status')
      const labels = await page.evaluate(() => window.__zipLabels)
      assert.ok(labels.some(([label, busy]) => /^Собираем архив: \d из 9…/.test(label) && busy === 'true'), JSON.stringify(labels))
      assert.equal(await text(zipButton(page)), 'Скачать все документы')
      assert.equal(await zipButton(page).getAttribute('aria-busy'), null)
      assert.deepEqual((await page.evaluate(() => window.__templateCalls)).map((c) => !!c.meta), [true, false], 'ссылка на шаблон — одна')
      assert.equal(await page.evaluate(() => window.__opened), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Скачать все документы»: не скачавшийся файл — «Архив неполный» и список внутри архива', async () => {
    const { page, errors, close } = await open('s=participant')
    try {
      await zipButton(page).waitFor()
      await page.evaluate(() => {
        const key = Object.keys(window.__fakeFiles).find((k) => k.startsWith('tenders/t-part/') && k.endsWith('Техническое задание.pdf'))
        delete window.__fakeFiles[key]
      })
      const { files, zip } = await downloadZip(page)
      assert.ok(files.includes('Не скачано.txt') && !files.includes('Документы/Техническое задание.pdf'), JSON.stringify(files))
      const list = Buffer.from(zip.file('Не скачано.txt').asUint8Array()).toString('utf8')
      assert.match(list, /в «Тендерном пакете»:[\s\S]*Документы — Техническое задание\.pdf: \S/)
      await zipStatus(page).locator('b').waitFor()
      assert.equal(await text(zipStatus(page).locator('b')), 'Архив неполный: не скачано 1 из 8')
      assert.match(await text(zipStatus(page)), /Список — в файле «Не скачано\.txt» внутри архива\./)
      assert.equal(await zipStatus(page).evaluate((el) => el.classList.contains('is-warn')), true)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Скачать все документы»: больше 500 МБ — сперва вопрос; отказ — ни ссылок, ни архива', async () => {
    const { page, errors, close } = await open('s=participant&big=1')
    try {
      await zipButton(page).waitFor()
      page.removeAllListeners('dialog')
      const asked = []
      page.on('dialog', (d) => { asked.push([d.type(), d.message()]); d.dismiss() })
      let downloads = 0
      page.on('download', () => { downloads += 1 })
      await zipButton(page).click()
      await page.waitForFunction(() => document.querySelector('.ctp-zip')?.textContent.trim() === 'Скачать все документы')
      await page.waitForTimeout(200)
      assert.deepEqual(asked, [['confirm', 'Файлов: 8, общий размер 1600 МБ. Архив собирается в памяти браузера — это займёт время. Скачать?']])
      assert.equal(downloads, 0)
      assert.equal(await zipStatus(page).isVisible(), false)
      assert.equal(await page.evaluate(() => !!window.__fakeLastPresign), false)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Скачать все документы» у учётки с регистрации: ведомости по id и шаблон — ключей файлов и s3_documents нет', async () => {
    const { page, errors, close } = await open('s=participant&selfReg=1&template=1')
    try {
      await zipButton(page).waitFor()
      const { files } = await downloadZip(page)
      assert.deepEqual(files, ['ВОР/ВОР Корпус 1.xlsx', 'ВОР/ВОР Корпус 2.xlsx', 'Документы/Шаблон договора подряда.docx'])
      assert.deepEqual((await page.evaluate(() => window.__vorFileCalls)).map((c) => c.file_id).sort(), ['t-part-vor1', 't-part-vor2'])
      assert.ok(!(await requestedTables(page)).includes('s3_documents'))
      assert.equal(await page.evaluate(() => !!window.__fakeLastPresign), false)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('учётка с регистрации: ведомости .xls и .xlsm в архиве — под настоящими именами, одинаковые разведены', async () => {
    const { page, errors, close } = await open('s=participant&selfReg=1')
    try {
      await zipButton(page).waitFor()
      await page.evaluate(() => { window.__vorNames = { 't-part-vor1': 'ВОР кровля.xls', 't-part-vor2': 'ВОР фасад.xlsm' } })
      assert.deepEqual((await downloadZip(page)).files, ['ВОР/ВОР кровля.xls', 'ВОР/ВОР фасад.xlsm'])
      await page.evaluate(() => { window.__vorNames = { 't-part-vor1': 'ВОР.xls', 't-part-vor2': 'ВОР.xls' } })
      assert.deepEqual((await downloadZip(page)).files, ['ВОР/ВОР (2).xls', 'ВОР/ВОР.xls'])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  // Список не прочитан: ни «ещё не опубликовано», ни архива из одного шаблона, выдающего себя за полный.
  for (const [name, query, init] of [
    ['участнику (s3_documents)', 's=participant&template=1', () => { window.__fakeErrors = { s3_documents: { code: 'XX000', message: 'Сбой чтения файлов' } } }],
    ['учётке с регистрации (bid_positions)', 's=participant&selfReg=1&template=1', () => { window.__fail = { bid_positions: { times: 99, code: 'XX000', message: 'Сбой чтения файлов' } } }],
  ]) {
    it(`список файлов не загрузился ${name}: кнопки архива нет, пустые блоки — «не удалось загрузить»`, async () => {
      const { page, close } = await open(query, { init })
      try {
        await page.locator('.ctp-note.is-warn', { hasText: 'Сбой чтения файлов' }).waitFor()
        await page.waitForFunction(() => document.querySelector('.ctp-block[data-block="docs"] summary'))
        assert.equal(await zipButton(page).count(), 0)
        assert.equal(await text(block(page, 'vor')), 'ВОР · не удалось загрузить')
        assert.equal(await text(block(page, 'docs').locator('summary')), 'Документы · 1 файл')
        assert.equal(await text(tab(page, 'package').locator('small')), 'файлы не загрузились')
      } finally { await close() }
    })
  }

  for (const status of ['500', '429']) {
    it(`шаблон договора не прочитался (${status}): пометка, а не «шаблона нет»; архив — «неполный», шаблон в «Не скачано.txt»`, async () => {
      const { page, errors, close } = await open(`s=participant&template=1&templateFail=99&templateStatus=${status}`)
      try {
        await page.locator('[data-note="template"]').waitFor()
        assert.equal(await text(page.locator('[data-note="template"]')), 'Шаблон договора не загрузился — обновите страницу')
        await zipButton(page).waitFor()
        const { files, zip } = await downloadZip(page)
        assert.ok(files.includes('Не скачано.txt') && !files.some((f) => f.includes('Шаблон')), JSON.stringify(files))
        assert.match(Buffer.from(zip.file('Не скачано.txt').asUint8Array()).toString('utf8'), /Документы — Шаблон договора подряда: \S/)
        await zipStatus(page).locator('b').waitFor()
        assert.equal(await text(zipStatus(page).locator('b')), 'Архив неполный: не скачано 1 из 9')
        assert.deepEqual(errors, [])
      } finally { await close() }
    })
  }

  it('шаблон не прочитался один раз: «Скачать все документы» спрашивает ещё раз и кладёт его в архив', async () => {
    const { page, errors, close } = await open('s=participant&template=1&templateFail=1')
    try {
      await page.locator('[data-note="template"]').waitFor()
      const { files } = await downloadZip(page)
      assert.ok(files.includes('Документы/Шаблон договора подряда.docx') && !files.includes('Не скачано.txt'), JSON.stringify(files))
      await zipStatus(page).locator('b').waitFor()
      assert.equal(await text(zipStatus(page).locator('b')), 'Архив скачан: 9 файлов')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('сервер без маршрута шаблона (прежний портал, 404 / 405) — ни строки, ни пометки', async () => {
    for (const status of ['404', '405']) {
      const { page, errors, close } = await open(`s=participant&template=1&templateFail=99&templateStatus=${status}`)
      try {
        await zipButton(page).waitFor()
        assert.equal(await page.locator('[data-note="template"]').count(), 0, status)
        await openBlock(page, 'docs')
        assert.equal((await names(page, 'docs')).length, 2, status)
        assert.deepEqual(errors, [])
      } finally { await close() }
    }
  })

  it('маршрут шаблона не отвечает: через 20 с — пометка, кнопка архива появляется', async () => {
    const { page, errors, close } = await open('s=participant&template=1&templateFail=99&templateStatus=hang', { clock: true })
    try {
      await page.locator('.ctp-block').first().waitFor()
      await page.waitForFunction(() => window.__templateCalls.length === 1)
      assert.equal(await zipButton(page).count(), 0, 'пока имя шаблона читается, кнопки нет')
      await page.clock.fastForward(21000)
      await page.locator('[data-note="template"]').waitFor()
      await zipButton(page).waitFor()
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('просмотр «как подрядчик»: шаблон читается путём сотрудника — виден, скачивается и входит в архив; маршрут подрядчика не зовётся', async () => {
    const { page, errors, close } = await open('s=participant&preview=1')
    try {
      await openBlock(page, 'docs')
      await page.waitForFunction(() => document.querySelectorAll('.ctp-block[data-block="docs"] tbody tr').length === 3)
      assert.equal((await names(page, 'docs')).at(-1), 'Шаблон договора подряда.docx')
      const [saved] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Скачать «Шаблон договора подряда.docx»' }).click()])
      assert.equal(saved.suggestedFilename(), 'Шаблон договора подряда.docx')
      const { files } = await downloadZip(page)
      assert.ok(files.includes('Документы/Шаблон договора подряда.docx') && !files.includes('Не скачано.txt'), JSON.stringify(files))
      assert.deepEqual(await page.evaluate(() => window.__templateCalls), [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('пустые блоки: «ещё не опубликовано» без раскрытия', async () => {
    const { page, errors, close } = await open('s=open')
    try {
      // Заявка без файлов: у № 741 в базе ничего нет.
      await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
      await page.locator('.bid-ws').waitFor({ timeout: 60000 })
      await tab(page, 'package').click()
      await page.locator('.ctp-block').first().waitFor()
      assert.deepEqual(await page.locator('.ctp-block').evaluateAll((els) => els.map((e) => e.innerText.replace(/\s+/g, ' ').trim())),
        ['ВОР · ещё не опубликовано', 'Рабочая документация · ещё не опубликовано', 'Документы · ещё не опубликовано'])
      assert.equal(await page.locator('.ctp-block summary').count(), 0, 'раскрывать нечего')
      assert.equal(await zipButton(page).count(), 0, 'и скачивать нечего')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('учётка с регистрации: в пакете блоки «ВОР» (отдельным маршрутом) и «Документы», РД нет, s3_documents не читаются, расценка читает ведомости службы', async () => {
    const { page, errors, close } = await open('s=participant&selfReg=1')
    try {
      await openBlock(page, 'vor')
      assert.deepEqual(await page.locator('.ctp-block').evaluateAll((els) => els.map((e) => e.dataset.block)), ['vor', 'docs'], 'РД нет')
      assert.equal(await page.locator('details.ctp-block[open]').count(), 1, 'раскрыт только тот, что раскрыли сами')
      assert.deepEqual(await names(page, 'vor'), ['ВОР Корпус 1.xlsx', 'ВОР Корпус 2.xlsx'])
      assert.equal(await text(tab(page, 'package').locator('small')), 'ВОР 2')
      assert.ok(!(await requestedTables(page)).includes('s3_documents'), 's3_documents учётке с регистрации не открыты — и не запрашиваются')
      const [saved] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Скачать «ВОР Корпус 1.xlsx»' }).click()])
      assert.match(saved.suggestedFilename(), /\.xlsx$/)
      assert.deepEqual(await page.evaluate(() => window.__vorFileCalls), [{ file_id: 't-part-vor1' }], 'файл — по id, маршрутом /api/fn/bid-vor-file')
      assert.ok(await page.evaluate(() => !window.__fakeLastPresign), 'прямой ссылки по ключу файла нет')
      assert.equal(await page.getByRole('link', { name: 'Тендерный пакет целиком (ссылка отдела)' }).count(), 1)
      await openOffer(page)
      assert.ok((await calls(page, 'bid_positions')).length >= 1)
      assert.equal(await page.getByRole('button', { name: 'Отказаться от участия' }).count(), 0, 'учётке с регистрации отказ не нужен')
      assert.ok(!(await requestedTables(page)).includes('s3_documents'))
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  for (const [name, query, tabKey] of [
    ['без заявки (№ 741)', 's=open', 'package'],
    ['участник (№ 451)', 's=participant', 'package'],
    ['участник, «Отправка КП» (№ 451)', 's=participant&view=offer', 'offer'],
    ['отклонённая заявка (№ 823)', 's=rejected&view=offer', 'package'],
    ['завершённый (№ 355)', 's=completed&view=offer', 'offer'],
  ]) {
    for (const [width, height, theme] of [[1280, 900, 'light'], [1280, 900, 'dark'], [390, 844, 'light'], [390, 844, 'dark']]) {
      it(`${name}: ${width}×${height}, тема «${theme}» — страница не шире окна, вкладки и шапка помещаются`, async () => {
        const { page, errors, close } = await open(query, { viewport: { width, height }, theme })
        try {
          await page.locator('.tsc-tab.active').waitFor()
          if (tabKey === 'offer') await page.locator('.bid-ws').waitFor({ timeout: 60000 })
          else await page.locator('.ctp-block, .ctp-empty, [data-note]').first().waitFor({ timeout: 30000 })
          assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme)
          assert.equal(await activeTab(page), tabKey)
          const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
          assert.ok(over <= 0, `страница шире окна на ${over}px`)
          const tabs = await page.locator('.tsc-tabs').evaluate((el) => ({ inner: el.scrollWidth, outer: el.clientWidth }))
          assert.ok(tabs.inner <= tabs.outer, `вкладки прокручиваются вбок: ${tabs.inner} > ${tabs.outer}`)
          // Обе карточки видны целиком и в одной полосе.
          const boxes = await page.locator('.tsc-tab').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right } }))
          assert.ok(boxes[0].r <= boxes[1].l + 1 && boxes[1].r <= width, JSON.stringify(boxes))
          const join = page.getByRole('button', { name: 'Участвовать и расценить' })
          if (await join.count()) {
            const box = await join.boundingBox()
            assert.ok(box.height < 48, `кнопка не в одну строку: высота ${box.height}`)
            if (width === 390) assert.ok(box.width > width * 0.7, `на телефоне кнопка не во всю ширину: ${box.width}`)
          }
          if (width === 390) {
            const title = await page.locator('.tsc-title h1').boundingBox()
            assert.ok(title.x + title.width <= width, 'заголовок не вылезает за окно')
          }
          if (tabKey === 'package' && await page.locator('.ctp-block summary').count()) {
            await page.locator('.ctp-zip').waitFor()
            const zip = await page.locator('.ctp-zip').boundingBox()
            if (width === 390) assert.ok(zip.width > width * 0.7 && zip.height >= 39, `«Скачать все документы» на телефоне — во всю ширину: ${zip.width}×${zip.height}`)
          }
          assert.deepEqual(errors, [])
        } finally { await close() }
      })
    }
  }
})
