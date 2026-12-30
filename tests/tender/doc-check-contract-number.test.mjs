// «Заключение: договор подряда»: номер договора в форме заявки (решения владельца 30.12.2026). Выбран объект — сервер подставляет его
// следующий номер, сменили объект или тип — номер сменился или ушёл; вписать свой может только администратор, номер не по порядку или
// с чужим кодом — после подтверждения, сменили объект — вписанный сброшен; пока форму заполняли,
// номер ушёл другому договору — заявка получает следующий; номера нет или сервер не ответил — заявка всё равно подаётся. Стенд:
// docCheck=1&contractNumbering=server (tests/tender/ui/fake-contract-numbers.js: у obj-1 код СЕВ, выдано 004; у obj-2 кода нет).
// Сервер — tests/osp-api/contract-numbers.test.mjs, договор реестра с номером заявки — contract-number-server-db.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const SUBMITTER = '&noEdit=doc_check_requests,admin&asRole=construction_manager&asUser=boss-1&asName=Строев%20Борис%20Иванович'
const FILE = { name: 'Понятийное соглашение.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') }
const YY = String(Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Moscow', year: 'numeric' }).format(new Date())) % 100).padStart(2, '0')
const NO = (seq) => `СЕВ-ДП-${YY}-${String(seq).padStart(3, '0')}`
const NORTH = 'Северный квартал'
const NURLY = 'Нурлы'

describe('Заявка на заключение договора подряда: номер договора', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 300000 }, () => {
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

  const open = async (extra = '', { route = '/doc-check-requests', viewport = { width: 1500, height: 950 }, mode = 'server' } = {}) => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport })
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    const errors = []
    const dialogs = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', async (d) => { dialogs.push(d.message()); await (page.__answer === false ? d.dismiss() : d.accept()) })
    await page.goto(`${stand.url}?route=${route}&docCheck=1&latency=0&contractNumbering=${mode}${extra}`)
    await page.locator('.dc-board, .cr-dp-add').first().waitFor({ timeout: 120000 })
    return { page, errors, dialogs, close: () => context.close().catch(() => {}) }
  }
  const form = (page) => page.locator('.dc-form-modal')
  const field = (page) => form(page).getByLabel('Номер договора')
  const row = (page) => form(page).locator('[data-testid="dc-contract-number"]')
  const shows = (page, v) => page.waitForFunction((n) => document.querySelector('#dc-contract-number')?.value === n, v)
  const type = (page, title) => form(page).locator(`.dc-type-opt[title="${title}"]`).click()
  const CONCLUDE = 'Заключение договора подряда'
  const object = async (page, name) => {
    await form(page).locator('.dc-form-row', { has: page.locator('.dc-form-label', { hasText: /^Объект$/ }) }).locator('.fdrop-trigger').click()
    await page.locator('.fdrop-panel .fdrop-option', { hasText: name }).first().click()
  }
  const create = (page) => page.getByRole('button', { name: '+ Новая заявка' }).click()
  const concept = (page) => page.locator('[data-testid="dc-concept-files"] input[type=file]').setInputFiles(FILE)
  const submit = (page) => form(page).locator('button[type=submit]').click()
  const closed = (page) => form(page).waitFor({ state: 'detached' })
  const created = (page) => page.evaluate(() => window.__fakeDb.doc_check_requests.filter((r) => !/^dcr-\d+$/.test(r.id)).map((r) => [r.doc_type, r.doc_number]))
  // Коллега завёл договор с этим номером, пока форма открыта.
  const colleague = (page, number) => page.evaluate((n) => {
    window.__fakeDb.contracts.push({ id: `ctr-colleague-${n}`, display_id: 777, record_type: 'dp', contract_number: n, deleted_at: null })
    window.__fakeTouch('contracts')
  }, number)
  const fail = (page, n) => page.evaluate((k) => {
    for (let i = 0; i < k; i += 1) window.__contractNumbers.next.push({ status: 503, body: { error: 'База недоступна' } })
  }, n)
  const edit = async (page, id) => {
    await page.locator(`.dc-card[data-id="${id}"]`).click()
    await page.locator('.dc-detail-modal').getByRole('button', { name: 'Изменить' }).click()
    await form(page).waitFor()
  }

  it('подающий: номер по объекту стоит сам и закрыт; у другого типа и объекта без кода его нет; номер — в заявке', async () => {
    const { page, errors, dialogs, close } = await open(SUBMITTER)
    try {
      await create(page)
      assert.equal(await field(page).count(), 0, 'у прочих типов поля нет')
      await type(page, CONCLUDE)
      assert.equal(await field(page).getAttribute('placeholder'), 'Выберите объект')
      await object(page, NORTH)
      await shows(page, NO(5))
      assert.equal(await field(page).evaluate((el) => el.readOnly), true)
      assert.equal((await row(page).locator('.dc-number-hint').innerText()).trim(), '')

      await object(page, NURLY)
      await shows(page, '')
      await form(page).getByText('У объекта нет кода для номеров договоров — заявка уйдёт без номера').waitFor()
      await type(page, 'Заключение договора реализации')
      assert.equal(await field(page).count(), 0, 'сменили тип — номера нет')
      await type(page, CONCLUDE)
      await object(page, NORTH)
      await shows(page, NO(5))

      await concept(page)
      await submit(page)
      await closed(page)
      assert.deepEqual(await created(page), [['conclude_dp', NO(5)]])
      assert.deepEqual(dialogs, [])

      // Следующая заявка — следующий номер: ряд у объекта один.
      await create(page)
      await type(page, CONCLUDE)
      await object(page, NORTH)
      await shows(page, NO(6))
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('номер ушёл, пока форму заполняли, — заявка получает следующий, человеку сказано; «Создать» дожидается номера', async () => {
    const { page, errors, dialogs, close } = await open(SUBMITTER)
    try {
      await create(page)
      await type(page, CONCLUDE)
      await object(page, NORTH)
      await shows(page, NO(5))
      await concept(page)
      await colleague(page, NO(5))
      await submit(page)
      await closed(page)
      assert.deepEqual(await created(page), [['conclude_dp', NO(6)]])
      assert.deepEqual(dialogs, [`Номер ${NO(5)} успел получить другой договор — договору по этой заявке присвоен ${NO(6)}.`])

      await create(page)
      await type(page, CONCLUDE)
      await concept(page)
      await page.evaluate(() => { window.__contractNumbers.next.push({ wait: new Promise((r) => { window.__letNumber = r }) }) })
      await object(page, NORTH)
      await form(page).locator('[data-state="loading"]').waitFor()
      await submit(page)
      await page.evaluate(() => window.__letNumber())
      await closed(page)
      assert.deepEqual((await created(page)).map((r) => r[1]).sort(), [NO(6), NO(7)])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('сервер не назвал номер: «Повторить»; подать без номера — только с согласия, заявка не теряется', async () => {
    const { page, dialogs, close } = await open(SUBMITTER)
    try {
      await create(page)
      await type(page, CONCLUDE)
      await fail(page, 1)
      await object(page, NORTH)
      await form(page).getByText('Номер не получен: База недоступна.').waitFor()
      await form(page).getByRole('button', { name: 'Повторить' }).click()
      await shows(page, NO(5))

      await object(page, NURLY)
      await shows(page, '')
      await concept(page)
      await fail(page, 3)
      await object(page, NORTH)
      await form(page).locator('[data-state="failed"]').waitFor()
      page.__answer = false
      await submit(page)
      await page.waitForFunction(() => window.__contractNumbers.next.length === 1)
      await form(page).locator('button[type=submit]:enabled').waitFor()
      assert.equal(dialogs.length, 1)
      assert.match(dialogs[0], /Номер договора получить не удалось: База недоступна\.\s+Сохранить заявку без номера\?/)
      assert.equal(await form(page).count(), 1, 'форма с файлами осталась')
      page.__answer = true
      await fail(page, 1)
      await submit(page)
      await closed(page)
      assert.deepEqual(await created(page), [['conclude_dp', null]])
    } finally { await close() }
  })

  it('администратор: может вписать свой; занятый — отказ с ID договора, форма остаётся; «Подставить» возвращает номер', async () => {
    const { page, errors, dialogs, close } = await open()
    try {
      await create(page)
      await type(page, CONCLUDE)
      await object(page, NORTH)
      await shows(page, NO(5))
      assert.equal(await field(page).evaluate((el) => el.readOnly), false)
      await colleague(page, 'СВОЙ-1')
      await field(page).fill('свой - 1')
      await submit(page)
      await page.waitForFunction(() => !document.querySelector('.dc-form-modal button[type=submit]').disabled)
      assert.equal(dialogs.length, 1)
      assert.match(dialogs[0], /Номер «свой - 1» уже есть у договора ID 777\. Номера договоров не повторяются/)
      await form(page).getByRole('button', { name: `Подставить ${NO(5)}` }).click()
      await shows(page, NO(5))
      await field(page).fill('СВОЙ-2')
      await submit(page)
      await closed(page)
      assert.deepEqual(await created(page), [['conclude_dp', 'СВОЙ-2']])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('администратор: номер не по порядку — вопрос, отказался — форма цела; сменили объект — вписанный номер сброшен', async () => {
    const { page, errors, dialogs, close } = await open()
    try {
      await create(page)
      await type(page, CONCLUDE)
      await object(page, NORTH)
      await shows(page, NO(5))
      await field(page).fill(NO(9))
      page.__answer = false
      await submit(page)
      await page.waitForFunction(() => !document.querySelector('.dc-form-modal button[type=submit]').disabled)
      assert.equal(dialogs.length, 1)
      assert.match(dialogs[0], new RegExp(`^Номер ${NO(9)}:\\s+• номер идёт не по порядку: следующий по счётчику — 005;[^]*Сохранить с этим номером\\?$`))
      assert.deepEqual(await created(page), [])
      assert.equal(await field(page).inputValue(), NO(9))

      await object(page, NURLY)
      await shows(page, '')
      await object(page, NORTH)
      await shows(page, NO(5))
      await field(page).fill(`ЧУЖ-ДП-${YY}-001`)
      page.__answer = true
      await submit(page)
      await closed(page)
      assert.match(dialogs[1], /код в номере не совпадает с кодом объекта «ЖК «Северный квартал»» — СЕВ/)
      assert.deepEqual(await created(page), [['conclude_dp', `ЧУЖ-ДП-${YY}-001`]])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('пока заявка сохраняется, окно не закрыть и второй раз не отправить', async () => {
    const { page, close } = await open(SUBMITTER)
    try {
      await create(page)
      await type(page, CONCLUDE)
      await concept(page)
      await page.evaluate(() => { window.__contractNumbers.next.push({ wait: new Promise((r) => { window.__letNumber = r }) }) })
      await object(page, NORTH)
      await form(page).locator('[data-state="loading"]').waitFor()
      await submit(page)
      for (const name of ['Закрыть', 'Отмена', 'Сохранение…']) assert.equal(await form(page).getByRole('button', { name, exact: true }).isDisabled(), true, name)
      await page.evaluate(() => window.__letNumber())
      await closed(page)
      assert.deepEqual(await created(page), [['conclude_dp', NO(5)]])
    } finally { await close() }
  })

  it('отдел правит заявку: стала заключением — номер подставлен; у готовой он только показан и в запись не идёт', async () => {
    const { page, errors, close } = await open('&asRole=lawyer')
    const patches = () => page.evaluate(() => window.__patches)
    try {
      await page.evaluate(() => {
        window.__patches = []
        const prev = window.__fakeHold
        window.__fakeHold = (q) => { if (q.table === 'doc_check_requests' && q.op === 'update') window.__patches.push(q.patch); return prev(q) }
      })
      await edit(page, 'dcr-3')
      const before = await form(page).getByLabel('Номер документа').inputValue()
      await type(page, CONCLUDE)
      assert.equal(await form(page).getByLabel('Номер документа').count(), 0)
      assert.equal(await form(page).getByLabel('Дата документа').count(), 1)
      await object(page, NORTH)
      await shows(page, NO(5))
      assert.equal(await field(page).evaluate((el) => el.readOnly), true)
      await type(page, 'Проверка доп. соглашения')
      assert.equal(await form(page).getByLabel('Номер документа').inputValue(), before, 'номер документа цел')
      await type(page, CONCLUDE)
      await shows(page, NO(5))
      await submit(page)
      await closed(page)
      assert.deepEqual((await patches()).map((p) => [p.doc_type, p.doc_number]), [['conclude_dp', NO(5)]])

      await page.keyboard.press('Escape')
      await page.locator('.dc-detail-modal').waitFor({ state: 'detached' }).catch(() => {})
      await edit(page, 'dcr-3')
      assert.equal(await field(page).inputValue(), NO(5))
      assert.equal(await row(page).getAttribute('data-state'), 'fixed')
      await form(page).getByText('Меняют его в «Реестре по договорам»').waitFor()
      await form(page).getByLabel('Примечание').fill('Новое примечание')
      await submit(page)
      await closed(page)
      const last = (await patches()).at(-1)
      assert.equal(last.notes, 'Новое примечание')
      assert.equal('doc_number' in last, false)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('договор по заявке уже есть, а тип сменили обратно на заключение — номер не присваивается и не пишется', async () => {
    const { page, close } = await open('&asRole=lawyer&dcRegistry=1')
    try {
      await page.evaluate(() => {
        window.__patches = []
        const prev = window.__fakeHold
        window.__fakeHold = (q) => { if (q.table === 'doc_check_requests' && q.op === 'update') window.__patches.push(q.patch); return prev(q) }
      })
      await edit(page, 'dcr-2')
      await type(page, CONCLUDE)
      await form(page).getByText('По заявке уже есть документ в «Реестре по договорам» — номер меняют там').waitFor()
      await submit(page)
      await closed(page)
      const [patch] = await page.evaluate(() => window.__patches)
      assert.equal(patch.doc_type, 'conclude_dp')
      assert.equal('doc_number' in patch, false)
    } finally { await close() }
  })

  it('по заявке заведён ДС, с которым ещё не работали, а она стала заключением — номер подставлен и пишется', async () => {
    const { page, close } = await open('&asRole=lawyer&dcRegistry=1')
    try {
      await page.evaluate(() => {
        window.__patches = []
        const prev = window.__fakeHold
        window.__fakeHold = (q) => { if (q.table === 'doc_check_requests' && q.op === 'update') window.__patches.push(q.patch); return prev(q) }
        window.__fakeDb.contracts.push({ id: 'k-dcr-3', display_id: 2090, record_type: 'ds_extra', status: 'new_request', contract_number: '4', doc_check_request_id: 'dcr-3', deleted_at: null })
      })
      await edit(page, 'dcr-3')
      await type(page, CONCLUDE)
      await object(page, NORTH)
      await shows(page, NO(5))
      await submit(page)
      await closed(page)
      const [patch] = await page.evaluate(() => window.__patches)
      assert.deepEqual([patch.doc_type, patch.doc_number], ['conclude_dp', NO(5)])
    } finally { await close() }
  })

  it('«+ Заявка на заключение ДП» в реестре: свой объект — номер сразу; после подачи он — в плашке; телефон — без прокрутки вбок', async () => {
    const { page, errors, close } = await open(`${SUBMITTER}&scope=obj-1`, { route: '/stand/dp-create', viewport: { width: 390, height: 844 } })
    try {
      await page.locator('.cr-dp-add').click()
      await shows(page, NO(5))
      assert.equal(await field(page).evaluate((el) => el.readOnly), true)
      const box = await form(page).evaluate((el) => {
        const body = el.querySelector('.dc-form')
        return { extra: body.scrollWidth - body.clientWidth, right: el.getBoundingClientRect().right, font: getComputedStyle(el.querySelector('#dc-contract-number')).fontSize }
      })
      assert.ok(box.extra <= 0 && box.right <= 390, JSON.stringify(box))
      assert.equal(box.font, '16px')
      await concept(page)
      await submit(page)
      await closed(page)
      assert.match(await page.locator('.cr-dp-created').innerText(), new RegExp(`Заявка на заключение ДП подана, номер договора ${NO(5)}:`))
      assert.deepEqual(await created(page), [['conclude_dp', NO(5)]])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('прежний портал: поля «Номер договора» нет, у отдела — «Номер документа», сервер не спрашивается', async () => {
    const { page, errors, close } = await open('', { mode: '1' })
    try {
      await create(page)
      await type(page, CONCLUDE)
      await object(page, NORTH)
      assert.equal(await field(page).count(), 0)
      await form(page).getByLabel('Номер документа').fill('ДП-1')
      await submit(page)
      await closed(page)
      assert.deepEqual(await created(page), [['conclude_dp', 'ДП-1']])
      assert.deepEqual(await page.evaluate(() => window.__contractNumbers.calls), [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
