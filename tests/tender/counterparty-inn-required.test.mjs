// «Контрагенты»: ИП, ООО и другие организации — только с ИНН, физическое лицо можно без него — в форме и в импорте из Excel; прежняя карточка без ИНН правится.
// Подсказка в «Примечании» новой карточки необязательна. Данные вымышленные.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { chromium } from 'playwright'
import * as XLSX from 'xlsx'
import { isInnRequired, newInnProblem } from '../../src/utils/counterpartyNewInn.js'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()

it('ИНН новой карточки: обязателен у организаций и ИП, 10 или 12 цифр, пробелы не мешают', () => {
  for (const org of ['ООО «Проба»', 'ип Иванов И. И.', 'OOO Проба', 'Проба, АО', 'Индивидуальный предприниматель Иванов', 'ТОО Проба']) assert.equal(isInnRequired(org), true, org)
  for (const person of ['Иванов Иван Иванович', 'Архипов Осип', 'Самозанятый Иванов', '']) {
    assert.equal(isInnRequired(person), false, person)
    assert.equal(newInnProblem(person, ''), null)
    assert.match(newInnProblem(person, '77000'), /10 или 12 цифр/)
  }
  for (const empty of ['', '   ', '\u00A0', null, undefined]) assert.equal(newInnProblem('ООО «Проба»', empty), 'не указан ИНН (для ООО обязателен)')
  for (const bad of ['-', 'нет', '77000', '77000000011']) assert.match(newInnProblem('ООО «Проба»', bad), /10 или 12 цифр/)
  for (const good of ['7700000011', ' 7700 000011 ', '770000001122', 7700000011]) assert.equal(newInnProblem('ООО «Проба»', good), null)
})

describe('Новый контрагент без ИНН', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  const open = async () => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width: 1600, height: 1000 } })
    const page = await context.newPage()
    page.setDefaultTimeout(10000)
    const dialogs = []
    page.on('dialog', (d) => { dialogs.push(d.message()); d.accept().catch(() => {}) })
    await page.goto(`${stand.url}?route=/general/counterparties&cps=8&latency=0`, { timeout: 200000 })
    await page.locator('table.compact-table tbody tr.table-row').first().waitFor({ timeout: 200000 })
    return { page, dialogs, close: () => context.close().catch(() => {}) }
  }
  const all = (page) => page.evaluate(() => window.__fakeDb.counterparties)

  it('форма: без ИНН и с неполным ИНН не записывает, с ИНН — записывает вместе с примечанием или без него', async () => {
    const { page, dialogs, close } = await open()
    try {
      const was = (await all(page)).length
      const add = page.locator('.btn-add', { hasText: /^\+ Добавить$/ }).first()
      const form = page.locator('.modal form').first()
      const save = form.locator('button[type="submit"]').first()
      await add.click()
      await form.locator('input[required]').first().fill('ООО «Проба Первая»')
      await save.click()
      await page.waitForFunction(() => document.activeElement?.name === 'inn')
      assert.match(dialogs.at(-1), /нельзя добавить: не указан ИНН/)
      await form.locator('[name="inn"]').fill('77000')
      await save.click()
      await page.waitForTimeout(200)
      assert.match(dialogs.at(-1), /10 или 12 цифр/)
      assert.equal((await all(page)).length, was)

      assert.match(await form.locator('#cp-form-notes-hint').innerText(), /По желанию.*откуда взялся подрядчик/)
      await form.locator('[name="inn"]').fill(' 77 0000 0771 ')
      await form.locator('[name="notes"]').fill('Посоветовал коллега, делает фасады')
      await save.click()
      await page.waitForFunction((n) => window.__fakeDb.counterparties.length === n + 1, was)
      const first = (await all(page)).at(-1)
      assert.equal(first.inn, '7700000771')
      assert.equal(first.notes, 'Посоветовал коллега, делает фасады')

      await form.waitFor({ state: 'detached' })
      await add.click()
      await form.locator('input[required]').first().fill('АО «Опыт Второй»')
      await form.locator('[name="inn"]').fill('7700000772')
      await save.click()
      await page.waitForFunction((n) => window.__fakeDb.counterparties.length === n + 2, was)

      // Физическое лицо: звёздочки у ИНН нет, запись проходит без него.
      await form.waitFor({ state: 'detached' })
      await add.click()
      const label = form.locator('label[for="cp-form-inn"]')
      assert.match(await form.locator('#cp-form-inn-hint').innerText(), /ИП, ООО.*физического лица можно не указывать/)
      await form.locator('input[required]').first().fill('ИП Пробный Иван')
      assert.equal(await label.innerText(), 'ИНН *')
      await form.locator('input[required]').first().fill('Пробный Иван Иванович')
      assert.equal(await label.innerText(), 'ИНН')
      await save.click()
      await page.waitForFunction((n) => window.__fakeDb.counterparties.length === n + 3, was)
      assert.ok(!(await all(page)).at(-1).inn)
    } finally { await close() }
  })

  it('прежняя карточка без ИНН сохраняется, подсказки нет', async () => {
    const { page, dialogs, close } = await open()
    try {
      const id = await page.evaluate(() => {
        const cp = window.__fakeDb.counterparties.find((c) => !c.deleted_at)
        cp.inn = null
        return cp.id
      })
      await page.evaluate(() => window.__navigate('/'))
      await page.evaluate(() => window.__navigate('/general/counterparties'))
      const name = (await all(page)).find((c) => c.id === id).name
      const row = page.locator('table.compact-table tbody tr.table-row', { hasText: name }).first()
      await row.locator('[title="Открыть полную карточку"]').click()
      const form = page.locator('.modal form').first()
      assert.equal(await form.locator('#cp-form-notes-hint').count(), 0)
      await form.locator('[name="notes"]').fill('Новая пометка')
      await form.locator('button[type="submit"]').first().click()
      await page.waitForFunction((i) => window.__fakeDb.counterparties.find((c) => c.id === i).notes === 'Новая пометка', id)
      assert.deepEqual(dialogs.filter((d) => /нельзя добавить/.test(d)), [])
    } finally { await close() }
  })

  it('импорт из Excel: организация без ИНН пропущена с причиной, физическое лицо и остальные загружены', async () => {
    const { page, close } = await open()
    try {
      const was = (await all(page)).length
      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
        ['Наименование организации', 'ИНН'], ['ООО «Без Номера»', ''], ['Пробный Пётр Петрович', ''], ['ООО «С Номером»', '7700000773'],
      ]), 'Контрагенты')
      await page.locator('.btn-import', { hasText: 'Импорт' }).first().click()
      await page.locator('[data-choice="requisites"]').click()
      const instructions = page.locator('.modal', { hasText: 'Инструкция по импорту контрагентов из Excel' })
      await instructions.waitFor()
      await page.locator('input[type="file"][accept=".xlsx,.xls"]').setInputFiles({
        name: 'Проба.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })),
      })
      await instructions.getByRole('button', { name: 'Импортировать' }).click()
      await page.getByText('ООО «Без Номера»: пропущен — не указан ИНН').waitFor()
      const rows = await all(page)
      assert.equal(rows.length, was + 2)
      assert.equal(rows.at(-1).inn, '7700000773')
    } finally { await close() }
  })
})
