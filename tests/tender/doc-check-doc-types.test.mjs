// Шесть типов документа в двух группах на доске «Заявки на проверку ДП/ДС» (решение владельца 29.12.2026, миграция 20270430).
// Правила без браузера и форма в Chromium (стенд tests/tender/ui, данные — seed.js ?docCheck=1&dcDpc=1). Что держит база (архивный
// тип не присвоить, реестр, большое окно) — doc-check-doc-types-db.test.mjs. Люди и объекты вымышленные.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import {
  ARCHIVED_DOC_TYPES, DEFAULT_DOC_TYPE, DOC_TYPES, DOC_TYPE_GROUPS, docTypeBase, isArchivedDocType, isConclusion, isDpConclusion,
} from '../../src/utils/docCheckHelpers.js'
import { computeDocCheckStats, filterDocCheckRequests } from '../../src/utils/docCheckStats.js'

const launch = browserLaunchOptions()
const PDF = (name) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') })
const CHECK = ['Договоры (подряда, услуг, аренды и т.д.)', 'Договор реализации', 'Доп. соглашение']
const CONCLUDE = ['Договор подряда', 'Договор реализации', 'Прочие договоры (аренда, услуги и т.д.)']

describe('Типы документа заявки: правила без браузера', () => {
  it('две группы по три типа; прежние три — архивные, в группах их нет; новая заявка по умолчанию — не архивная', () => {
    assert.deepEqual(DOC_TYPE_GROUPS.map((g) => [g.label, g.types.map((t) => t.value)]), [
      ['Проверка документов', ['check_contract', 'check_sale', 'check_ds']],
      ['Заключение договора', ['conclude_dp', 'conclude_sale', 'conclude_other']],
    ])
    assert.deepEqual(ARCHIVED_DOC_TYPES.map((t) => t.value), ['dp', 'ds', 'dp_conclusion'])
    assert.deepEqual(DOC_TYPES.filter((t) => isArchivedDocType(t.value)), ARCHIVED_DOC_TYPES)
    assert.equal(isArchivedDocType(DEFAULT_DOC_TYPE), false)
    assert.equal(new Set(DOC_TYPES.map((t) => t.option)).size, 9, 'в фильтре и истории подписи не повторяются')
  })

  it('поведение нового типа — как у прежнего; понятийное и тендер — только у договора подряда', () => {
    assert.deepEqual(DOC_TYPES.map((t) => [t.value, docTypeBase(t.value)]), [
      ['check_contract', 'dp'], ['check_sale', 'dp'], ['check_ds', 'ds'],
      ['conclude_dp', 'dp_conclusion'], ['conclude_sale', 'dp_conclusion'], ['conclude_other', 'dp_conclusion'],
      ['dp', 'dp'], ['ds', 'ds'], ['dp_conclusion', 'dp_conclusion'],
    ])
    const by = (test) => DOC_TYPES.map((t) => t.value).filter((v) => test({ doc_type: v }))
    assert.deepEqual(by(isConclusion), ['conclude_dp', 'conclude_sale', 'conclude_other', 'dp_conclusion'])
    assert.deepEqual(by(isDpConclusion), ['conclude_dp', 'dp_conclusion'])
    assert.equal(docTypeBase('unknown'), null)
  })

  it('отчёт: новые типы считаются вместе с прежними; отбор — по точному типу и по группе', () => {
    const rows = DOC_TYPES.map((t) => ({ id: t.value, doc_type: t.value, status: 'new', created_at: '2026-12-29T09:00:00Z' }))
    assert.deepEqual(computeDocCheckStats(rows, new Map(), new Map()).byType, { dp: 3, ds: 2, dp_conclusion: 4 })
    const ids = (filter) => filterDocCheckRequests(rows, filter).map((r) => r.id)
    assert.deepEqual(ids({ docType: 'check_sale' }), ['check_sale'])
    assert.deepEqual(ids({ docBase: 'dp_conclusion' }), ['conclude_dp', 'conclude_sale', 'conclude_other', 'dp_conclusion'])
  })
})

describe('Типы документа заявки: форма и доска', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 300000 }, () => {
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

  const CREATOR = '&noEdit=doc_check_requests,admin&asRole=construction_manager&asUser=boss-1&asName=Строев%20Борис%20Иванович&scope=obj-1'
  const open = async (extra = '', viewport = { width: 1600, height: 950 }) => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport })
    const page = await context.newPage()
    const errors = []
    const dialogs = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', (d) => { dialogs.push(d.message()); d.accept() })
    await page.goto(`${stand.url}?route=/doc-check-requests&docCheck=1&dcDpc=1&dpRecipient=0&latency=0${extra}`)
    await page.locator('.dc-board').waitFor({ timeout: 120000 })
    return { page, errors, dialogs, close: () => context.close().catch(() => {}) }
  }
  const form = (page) => page.locator('.dc-form-modal')
  const group = (page, name) => form(page).getByRole('group', { name })
  const pick = (page, groupName, name) => group(page, groupName).getByRole('button', { name, exact: true }).click()
  const pressed = (page) => form(page).locator('.dc-type-opt[aria-pressed="true"]').allInnerTexts()
  const fresh = (page) => page.evaluate(() => window.__fakeDb.doc_check_requests.filter((r) => !/^dcr-(\d+|dpc-\d+)$/.test(r.id)))
  const typeOf = (page, id) => page.evaluate((x) => window.__fakeDb.doc_check_requests.find((r) => r.id === x).doc_type, id)
  const newRequest = async (page) => {
    await page.getByRole('button', { name: '+ Новая заявка' }).click()
    await form(page).waitFor()
  }
  const edit = async (page, id) => {
    await page.locator(`.dc-card[data-id="${id}"]`).first().click()
    await page.locator('.dc-detail-modal').getByRole('button', { name: 'Изменить' }).click()
    await form(page).waitFor()
  }

  it('новая заявка: две подписанные группы по три типа, архивных среди них нет, выбран один', async () => {
    const { page, errors, close } = await open()
    try {
      await newRequest(page)
      assert.deepEqual(await group(page, 'Проверка документов').getByRole('button').allInnerTexts(), CHECK)
      assert.deepEqual(await group(page, 'Заключение договора').getByRole('button').allInnerTexts(), CONCLUDE)
      assert.deepEqual(await pressed(page), ['Доп. соглашение'])
      assert.equal(await form(page).locator('.dc-type-archived').count(), 0)
      await pick(page, 'Заключение договора', 'Договор реализации')
      assert.deepEqual(await pressed(page), ['Договор реализации'], 'выбор один на обе группы')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('понятийное соглашение обязательно и тендер есть только у заключения договора подряда', async () => {
    const { page, errors, close } = await open(CREATOR)
    try {
      await newRequest(page)
      const look = async () => ({
        concept: await form(page).locator('[data-testid="dc-concept-files"]').count(),
        required: /\*/.test(await form(page).locator('#dc-concept-files-label').innerText().catch(() => '')),
        tender: await form(page).locator('[data-testid="dc-tender"]').count(),
        number: await form(page).locator('#dc-num').count(),
      })
      await pick(page, 'Заключение договора', 'Договор подряда')
      assert.deepEqual(await look(), { concept: 1, required: true, tender: 1, number: 0 })
      for (const name of ['Договор реализации', CONCLUDE[2]]) {
        await pick(page, 'Заключение договора', name)
        const { required, tender, number } = await look()
        assert.deepEqual({ required, tender, number }, { required: false, tender: 0, number: 0 }, name)
      }
      await pick(page, 'Проверка документов', 'Договор реализации')
      const { required, tender, number } = await look()
      assert.deepEqual({ required, tender, number }, { required: false, tender: 0, number: 1 })
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('заключение прочего договора: без контрагента и примечания не подать, понятийное не требуется; карточка светло-фиолетовая', async () => {
    const { page, errors, dialogs, close } = await open(CREATOR)
    try {
      await newRequest(page)
      await pick(page, 'Заключение договора', CONCLUDE[2])
      await form(page).getByRole('button', { name: 'Создать заявку' }).click()
      await form(page).getByRole('alert').getByText('Укажите контрагента или опишите заявку в примечании').waitFor()
      assert.equal((await fresh(page)).length, 0)
      await form(page).getByLabel('Примечание').fill('Аренда склада')
      await page.locator('[data-testid="dc-files"] input[type=file]').setInputFiles(PDF('Проект договора аренды.pdf'))
      await form(page).getByRole('button', { name: 'Создать заявку' }).click()
      await form(page).waitFor({ state: 'detached' })
      const [row] = await fresh(page)
      assert.deepEqual([row.doc_type, row.status, row.tender_id ?? null], ['conclude_other', 'new', null])
      const card = page.locator(`.dc-card.is-dp-conclusion[data-id="${row.id}"]`)
      await card.waitFor()
      // Карточка за краем экрана не отрисована (content-visibility) и innerText у неё пустой: доезжаем и ждём текст.
      await card.scrollIntoViewIfNeeded()
      await page.waitForFunction(id => document.querySelector(`.dc-card[data-id="${id}"] .dc-card-doc`)?.innerText, row.id)
      assert.equal(await card.locator('.dc-card-doc').innerText(), 'Заключение: прочий договор')
      assert.deepEqual(dialogs, [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('заявка с архивным типом: правка его не трогает; заменить можно, вернуть — нет', async () => {
    const { page, errors, dialogs, close } = await open()
    try {
      const note = form(page).locator('.dc-type-archived')
      await edit(page, 'dcr-1')
      assert.deepEqual(await pressed(page), [], 'архивный тип кнопкой не показан')
      assert.match(await note.innerText(), /Сейчас стоит архивный тип «ДС»\. Его можно оставить или заменить новым\./)
      await form(page).locator('#dc-notes').fill('Правка без смены типа')
      await form(page).getByRole('button', { name: 'Сохранить' }).click()
      await form(page).waitFor({ state: 'detached' })
      assert.equal(await typeOf(page, 'dcr-1'), 'ds')

      await edit(page, 'dcr-1')
      await pick(page, 'Проверка документов', 'Доп. соглашение')
      assert.match(await note.innerText(), /Архивный тип «ДС» будет заменён\. После сохранения вернуть его нельзя\./)
      await form(page).getByRole('button', { name: 'Сохранить' }).click()
      await form(page).waitFor({ state: 'detached' })
      assert.equal(await typeOf(page, 'dcr-1'), 'check_ds')

      await edit(page, 'dcr-1')
      assert.equal(await note.count(), 0, 'архивного типа больше нет — и пометки нет')
      assert.deepEqual(await pressed(page), ['Доп. соглашение'])
      assert.deepEqual(dialogs, [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('фильтр «Тип»: все новые типы и архивные с пометкой, отбор по точному типу', async () => {
    const { page, errors, close } = await open()
    try {
      const filter = page.locator('.fdrop', { hasText: 'Тип' }).first()
      await filter.locator('.fdrop-trigger').click()
      const options = await page.locator('.fdrop-panel .fdrop-option').allInnerTexts()
      for (const t of DOC_TYPES) assert.ok(options.some((o) => o.includes(t.option)), t.option)
      assert.equal(options.filter((o) => /архивный тип/.test(o)).length, 3)
      await page.locator('.fdrop-panel .fdrop-option', { hasText: 'Заключение ДП (архивный тип)' }).click()
      await page.waitForFunction(() => document.querySelectorAll('.dc-card').length === 2)
      assert.deepEqual((await page.locator('.dc-card').evaluateAll((els) => els.map((e) => e.dataset.id))).sort(), ['dcr-dpc-1', 'dcr-dpc-2'])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('телефон 390 px: типы — столбиком, целиком в форме, вбок ничего не уходит, кнопки не ниже 40 px', async () => {
    const { page, errors, close } = await open(CREATOR, { width: 390, height: 844 })
    try {
      await newRequest(page)
      const box = await form(page).boundingBox()
      const opts = await form(page).locator('.dc-type-opt').evaluateAll((els) => els.map((el) => {
        const r = el.getBoundingClientRect()
        return { left: r.left, right: r.right, height: r.height, cut: el.scrollWidth > el.clientWidth + 1 }
      }))
      assert.equal(opts.length, 6)
      for (const o of opts) {
        assert.ok(o.left >= box.x && o.right <= box.x + box.width + 0.5, `кнопка в форме: ${JSON.stringify(o)}`)
        assert.ok(o.height >= 40, `высота ${o.height}`)
        assert.equal(o.cut, false, 'текст не обрезан')
      }
      assert.equal(await form(page).evaluate((el) => el.scrollWidth > el.clientWidth + 1), false)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
