// «Реестр по договорам»: вид договора (миграция 20270431, «Дополнение 1»). Виды — подряд (ДП), реализация (ДР), аренда (ДА),
// услуги (ДУ), у каждого свой счётчик объекта. В форме нового договора стоит «Подряд», предварительный номер следует за видом и
// объектом; у внесённого без вида «Присвоить» сначала просит выбрать вид; номер другого вида — «Присвоить по новому виду», вид и
// объект сразу — одна кнопка. Вид виден в форме, карточке и окне «Нумерация договоров»; импорт — необязательная колонка «Вид
// договора». Без миграции всего этого нет. Стенд: contracts=24&contractNumbering=auto (у obj-1 код СЕВ, выдано 004; у obj-2 кода
// нет); contractNumbering=1 — до миграции; contracts=0 — пустой реестр. Есть ли колонки номера и вида, страница спрашивает у базы
// отдельно от строк реестра; открытая форма не отправляет номер, который не трогали. Номер по схеме без вида и счётчики —
// contract-numbering.test.mjs, правила — tests/contracts/contract-numbering.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Buffer } from 'node:buffer'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import * as XLSX from 'xlsx'
import * as esbuild from 'esbuild'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const BASE = 'route=/contracts/registry&contracts=24&latency=0'
const AUTO = `${BASE}&contractNumbering=auto`
const LAWYER = `${AUTO}&asRole=lawyer`
const BEFORE = `${BASE}&contractNumbering=1`
const YY = String(Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Moscow', year: 'numeric' }).format(new Date())) % 100).padStart(2, '0')
const NO = (seq, mark = 'ДП', code = 'СЕВ') => `${code}-${mark}-${YY}-${String(seq).padStart(3, '0')}`
const NUMBER = '#contract-form-number'
const KIND = '#contract-form-kind'
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const PHONE = { width: 390, height: 844 }

// Колонки шаблона — из самого модуля.
async function columns() {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'osp-kinds-tpl-')), 'contractsImport.mjs')
  await esbuild.build({
    entryPoints: [path.join(REPO, 'src', 'utils', 'contractsImport.js')],
    bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent', external: ['xlsx'], absWorkingDir: REPO,
  })
  fs.writeFileSync(out, fs.readFileSync(out, 'utf8').replaceAll('from "xlsx"', `from ${JSON.stringify(pathToFileURL(path.join(REPO, 'node_modules', 'xlsx', 'xlsx.mjs')).href)}`))
  return (await import(pathToFileURL(out).href)).IMPORT_COLUMNS
}

function workbook(cols, rows) {
  const ws = XLSX.utils.aoa_to_sheet([cols.map((c) => c.header), ...rows.map((values) => cols.map((c) => values[c.key] ?? ''))])
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Договоры')
  return { name: 'виды.xlsx', mimeType: XLSX_TYPE, buffer: Buffer.from(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })) }
}

const dpRow = (contract_number, contract_kind, extra = {}) => ({ record_type: 'Договор', contract_number, contract_kind, contract_date: '01.11.2026',
  counterparty_name: 'Подрядчик 02', object_name: 'ЖК «Северный квартал»', handled_by_us: 'Нет', ...extra })

describe('Договоры: вид договора', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
  let stand
  let browser
  let cols

  before(async () => {
    cols = await columns()
    stand = await startStand(REPO)
    browser = await chromium.launch({ ...launch, headless: true })
  })
  after(async () => {
    await browser?.close()
    await stand?.server.close()
  })

  const open = async (query, { viewport = { width: 1600, height: 1000 }, card = false, empty = false, init = null } = {}) => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport, acceptDownloads: true })
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    const errors = []
    const dialogs = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource|счётчики номеров|Не удалось проверить колонки/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', async (d) => { dialogs.push(d.message()); await (page.__answer === false ? d.dismiss() : d.accept()) })
    await page.addInitScript(() => { try { localStorage.clear() } catch { /* нет */ } })
    if (init) await page.addInitScript(...[].concat(init))
    await page.goto(`${card ? stand.url.replace('index.html', 'contract-card-stand.html') : stand.url}?${query}`)
    if (card) await page.locator('.info-row', { hasText: 'Путь к папке' }).waitFor({ timeout: 120000 })
    else if (empty) await page.locator('.cr-header-actions button', { hasText: '+ Добавить договор' }).waitFor({ timeout: 120000 })
    else await page.locator('.contracts-table tbody tr.contract-row, .contracts-table tbody tr').first().waitFor({ timeout: 120000 })
    return { page, errors, dialogs, close: () => context.close().catch(() => {}) }
  }
  const openForm = async (page) => {
    await page.locator('.cr-header-actions button', { hasText: '+ Добавить договор' }).click()
    await page.locator(NUMBER).waitFor()
  }
  // Договор стенда по номеру строки: предмет «Работы N».
  const openEdit = async (page, id) => {
    await page.locator('tr.contract-row').filter({ has: page.getByText(`Работы ${id}`, { exact: true }) }).locator('button[aria-label="Редактировать"]').click()
    await page.locator(NUMBER).waitFor()
  }
  const pickObject = async (page, name) => {
    await page.locator('.contract-object-picker .fdrop-trigger').click()
    await page.locator('.fdrop-panel .fdrop-option', { hasText: name }).first().click()
  }
  const pickCounterparty = async (page) => {
    await page.locator('.cp-search-input').click()
    await page.locator('.cp-search-item').first().dispatchEvent('mousedown')
  }
  const submit = (page) => page.locator('.modal form button[type="submit"]').click()
  const saved = (page) => page.locator(NUMBER).waitFor({ state: 'detached' })
  const preview = (page, number) => page.waitForFunction((n) => document.querySelector('#contract-form-number').value === n, number)
  const hint = (page) => page.locator('.cnum-hint').innerText()
  const apply = (page) => page.locator('.cnum-apply').allInnerTexts().then((texts) => texts.map((t) => t.trim()))
  const row = (page, id) => page.evaluate((x) => {
    const c = window.__fakeDb.contracts.find((k) => k.id === x)
    return { number: c.contract_number, source: c.number_source, kind: c.contract_kind }
  }, id)
  const inserted = (page) => page.evaluate(() => {
    const c = window.__fakeDb.contracts.at(-1)
    return { number: c.contract_number, source: c.number_source, kind: c.contract_kind }
  })
  const counters = (page) => page.evaluate((year) => Object.fromEntries(window.__fakeDb.contract_number_counters
    .filter((c) => c.year === year).map((c) => [c.code_key, c.last_number])), 2000 + Number(YY))

  for (const [who, query] of [['юрист', LAWYER], ['администратор', AUTO]]) {
    it(`новый договор, ${who}: «Подряд» по умолчанию, номер следует за видом и объектом; у вида свой счётчик`, async () => {
      const { page, errors, dialogs, close } = await open(query)
      try {
        await openForm(page)
        assert.equal(await page.locator(KIND).inputValue(), 'podryad')
        assert.deepEqual(await page.locator(`${KIND} option`).allInnerTexts(), ['Подряд', 'Реализация', 'Аренда', 'Услуги'])
        await page.locator(KIND).selectOption('sale')
        assert.match(await hint(page), /КОД-ДР-ГГ-NNN/)
        await pickObject(page, 'Северный квартал')
        await preview(page, NO(1, 'ДР'))
        for (const [kind, number] of [['lease', NO(1, 'ДА')], ['service', NO(1, 'ДУ')], ['podryad', NO(5)], ['sale', NO(1, 'ДР')]]) {
          await page.locator(KIND).selectOption(kind)
          await preview(page, number)
        }
        await pickObject(page, 'Нурлы')
        await preview(page, '')
        assert.match(await hint(page), /У объекта нет кода/)
        await pickObject(page, 'Северный квартал')
        await preview(page, NO(1, 'ДР'))
        await pickCounterparty(page)
        await submit(page)
        await saved(page)
        assert.deepEqual(await inserted(page), { number: NO(1, 'ДР'), source: 'scheme', kind: 'sale' })
        const after = await counters(page)
        assert.equal(after['СЕВ/ДР'], 1)
        assert.equal(after['СЕВ'], 4, 'счётчик подряда не тронут')

        await openForm(page)
        assert.equal(await page.locator(KIND).inputValue(), 'podryad', 'новая форма — снова «Подряд»')
        await pickObject(page, 'Северный квартал')
        await preview(page, NO(5))
        await page.locator(KIND).selectOption('sale')
        await preview(page, NO(2, 'ДР'))
        assert.deepEqual(dialogs, [])
        assert.deepEqual(errors, [])
      } finally { await close() }
    })
  }

  // Правило базы о годе (contracts_number_assign) стенд повторяет: страница такой записи не шлёт (номер у юриста — только для чтения).
  it('стенд как база: номер по схеме другого года у юриста — отказ, а не подмена номером этого года', async () => {
    const { page, errors, close } = await open(LAWYER)
    try {
      const write = (number) => page.evaluate((contract_number) => {
        const q = { table: 'contracts', op: 'insert', filters: [], payload: [{ record_type: 'dp', object_id: 'obj-1', contract_kind: 'podryad', contract_number }] }
        const res = window.__fakeHold(q)
        return { code: res?.error?.code ?? null, number: q.payload[0].contract_number }
      }, number)
      const past = `СЕВ-ДП-${String(Number(YY) - 1).padStart(2, '0')}-014`
      assert.deepEqual(await write(past), { code: '42501', number: past })
      assert.deepEqual(await write(NO(14)), { code: null, number: NO(5) })
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('администратор вписал номер другого вида — подпись и подтверждение', async () => {
    const { page, errors, dialogs, close } = await open(AUTO)
    try {
      await openForm(page)
      await pickObject(page, 'Северный квартал')
      await pickCounterparty(page)
      await page.locator(NUMBER).fill(NO(1, 'ДР'))
      assert.equal(await hint(page), 'Номер по схеме объекта, но другого вида договора.')
      page.__answer = false
      await submit(page)
      await page.waitForTimeout(200)
      assert.equal(dialogs.length, 1)
      assert.match(dialogs[0], /вид в номере \(ДР — реализация\) не совпадает с видом договора — подряд/)
      assert.equal(await page.locator(NUMBER).count(), 1, 'форма открыта')
      await page.locator(KIND).selectOption('sale')
      assert.equal(await hint(page), 'Номер по схеме объекта, вписан вручную.')
      await submit(page)
      await saved(page)
      assert.equal(dialogs.length, 1, 'вид совпал — вопросов нет')
      assert.deepEqual(await inserted(page), { number: NO(1, 'ДР'), source: 'manual', kind: 'sale' })
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  for (const [who, query] of [['юрист', LAWYER], ['администратор', AUTO]]) {
    it(`внесённый без вида и номера, ${who}: «Присвоить» сначала просит выбрать вид`, async () => {
      const { page, errors, dialogs, close } = await open(query)
      try {
        await openEdit(page, 5)
        assert.equal(await page.locator(KIND).inputValue(), '')
        assert.deepEqual(await page.locator(`${KIND} option`).allInnerTexts(), ['— Не указан —', 'Подряд', 'Реализация', 'Аренда', 'Услуги'])
        assert.deepEqual(await apply(page), ['Присвоить'])
        await page.locator('.cnum-apply').click()
        assert.equal(await hint(page), 'Сначала выберите вид договора — от него зависит номер.')
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'contract-form-kind')
        assert.equal(await page.locator(NUMBER).inputValue(), '')

        await page.locator(KIND).selectOption('lease')
        assert.deepEqual(await apply(page), [`Присвоить ${NO(1, 'ДА')}`])
        await page.locator('.cnum-apply').click()
        assert.equal(await page.locator(NUMBER).inputValue(), NO(1, 'ДА'))
        assert.match(await hint(page), /Номер присвоится при сохранении/)
        await submit(page)
        await saved(page)
        assert.deepEqual(await row(page, 'ctr-5'), { number: NO(1, 'ДА'), source: 'scheme', kind: 'lease' })
        assert.deepEqual(dialogs, [])
        assert.deepEqual(errors, [])
      } finally { await close() }
    })
  }

  it('без вида остаётся без вида, выбранный вид номер сам не меняет', async () => {
    const { page, errors, dialogs, close } = await open(LAWYER)
    try {
      // Сохранение без выбора вида: вид так и пуст.
      await openEdit(page, 1)
      assert.equal(await page.locator('.cnum-apply').count(), 0, 'номер не по схеме — кнопки нет')
      await submit(page)
      await saved(page)
      assert.deepEqual(await row(page, 'ctr-1'), { number: '1/26', source: null, kind: null })
      await openEdit(page, 1)
      await page.locator(KIND).selectOption('service')
      assert.equal(await page.locator('.cnum-apply').count(), 0)
      await submit(page)
      await saved(page)
      assert.deepEqual(await row(page, 'ctr-1'), { number: '1/26', source: null, kind: 'service' })
      // Вид уже указан — «не указан» больше не предлагается.
      await openEdit(page, 1)
      assert.equal(await page.locator(KIND).inputValue(), 'service')
      assert.equal(await page.locator(`${KIND} option`).count(), 4)
      assert.deepEqual(dialogs, [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  for (const [who, query] of [['юрист', LAWYER], ['администратор', AUTO]]) {
    it(`сменили вид у договора с номером, ${who}: номер прежний, рядом «Присвоить по новому виду»`, async () => {
      const { page, errors, dialogs, close } = await open(query)
      try {
        await openEdit(page, 7)
        assert.equal(await page.locator(KIND).inputValue(), 'podryad')
        assert.equal(await page.locator('.cnum-apply').count(), 0)
        await page.locator(KIND).selectOption('service')
        assert.equal(await page.locator(NUMBER).inputValue(), NO(4))
        assert.deepEqual(await apply(page), [`Присвоить по новому виду: ${NO(1, 'ДУ')}`])
        await submit(page)
        await saved(page)
        assert.deepEqual(await row(page, 'ctr-7'), { number: NO(4), source: 'scheme', kind: 'service' })

        await openEdit(page, 7)
        await page.locator('.cnum-apply').click()
        assert.equal(await page.locator(NUMBER).inputValue(), NO(1, 'ДУ'))
        // Вернули прежний вид — присваивать нечего, поле показывает прежний номер.
        await page.locator(KIND).selectOption('podryad')
        assert.equal(await page.locator('.cnum-apply').count(), 0)
        assert.equal(await page.locator(NUMBER).inputValue(), NO(4))
        await page.locator(KIND).selectOption('service')
        assert.equal(await page.locator(NUMBER).inputValue(), NO(1, 'ДУ'))
        await submit(page)
        await saved(page)
        assert.deepEqual(await row(page, 'ctr-7'), { number: NO(1, 'ДУ'), source: 'scheme', kind: 'service' })
        assert.deepEqual(dialogs, [])
        assert.deepEqual(errors, [])
      } finally { await close() }
    })
  }

  it('сменили и объект, и вид — одна кнопка', async () => {
    const { page, errors, dialogs, close } = await open(LAWYER)
    try {
      await openEdit(page, 4)
      await pickObject(page, 'Северный квартал')
      assert.deepEqual(await apply(page), [`Присвоить по новому объекту: ${NO(5)}`])
      await page.locator(KIND).selectOption('sale')
      assert.deepEqual(await apply(page), [`Присвоить по новому объекту и виду: ${NO(1, 'ДР')}`])
      await page.locator('.cnum-apply').click()
      await submit(page)
      await saved(page)
      assert.deepEqual(await row(page, 'ctr-4'), { number: NO(1, 'ДР'), source: 'scheme', kind: 'sale' })
      assert.deepEqual(dialogs, [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  // Что страница отправила в contracts — копия снимается до того, как стенд (вместо триггера) поправит строку.
  const spy = (page) => page.evaluate(() => {
    const prev = window.__fakeHold
    window.__sent = []
    window.__fakeHold = (q) => {
      if (q.table === 'contracts' && (q.op === 'insert' || q.op === 'update')) window.__sent.push(JSON.parse(JSON.stringify(q.op === 'insert' ? q.payload[0] : q.patch)))
      return prev?.(q) || {}
    }
  })
  const sent = (page) => page.evaluate(() => window.__sent)

  it('у ДС вида нет: ни списка в форме, ни вида и просьбы о номере в записи', async () => {
    const { page, errors, dialogs, close } = await open(AUTO)
    try {
      await spy(page)
      await openForm(page)
      await page.locator('.modal form select[name="record_type"]').selectOption('ds_extra')
      assert.equal(await page.locator(KIND).count(), 0)
      await page.locator('.modal .contract-parent-picker .fdrop-trigger').click()
      await page.locator('.fdrop-panel .fdrop-search').fill('4')
      await page.locator('.fdrop-panel .fdrop-option').first().click()
      await page.locator('.modal input[name="contract_number"]').fill('9')
      await submit(page)
      await page.locator('.modal').waitFor({ state: 'detached' })
      const [made] = await sent(page)
      assert.deepEqual({ type: made.record_type, parent: made.parent_contract_id, number: made.contract_number },
        { type: 'ds_extra', parent: 'ctr-4', number: '9' })
      assert.equal('contract_kind' in made, false, 'вид ДС не отправляется')
      assert.equal('number_source' in made, false)
      assert.deepEqual(dialogs, [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  // Пока форма открыта, номер договору присвоили (коллега, заявка): правка другого поля его не трогает.
  for (const [who, query] of [['юрист', LAWYER], ['администратор', AUTO]]) {
    it(`открытая форма, ${who}: нетронутый номер не отправляется — присвоенный тем временем остаётся`, async () => {
      const { page, errors, dialogs, close } = await open(query)
      try {
        await spy(page)
        await openEdit(page, 5)
        await page.evaluate((number) => Object.assign(window.__fakeDb.contracts.find((c) => c.id === 'ctr-5'),
          { contract_number: number, number_source: 'scheme', contract_kind: 'podryad' }), NO(5))
        await page.locator('.modal textarea[name="work_name"]').fill('Правка другого поля')
        await submit(page)
        await saved(page)
        assert.deepEqual(await row(page, 'ctr-5'), { number: NO(5), source: 'scheme', kind: 'podryad' })
        const [patch] = await sent(page)
        assert.equal(patch.work_name, 'Правка другого поля')
        for (const key of ['contract_number', 'number_source', 'contract_kind']) assert.equal(key in patch, false, key)
        assert.deepEqual(dialogs, [])
        assert.deepEqual(errors, [])
      } finally { await close() }
    })
  }

  it('изменённый номер отправляется, в том числе стёртый', async () => {
    const { page, errors, dialogs, close } = await open(AUTO)
    try {
      await spy(page)
      await openEdit(page, 1)
      await page.locator(NUMBER).fill('1/26-а')
      await submit(page)
      await saved(page)
      await openEdit(page, 1)
      await page.locator(NUMBER).fill('')
      await submit(page)
      await saved(page)
      assert.deepEqual((await sent(page)).map((p) => p.contract_number), ['1/26-а', null])
      assert.deepEqual(dialogs, [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  const history = (page) => page.evaluate(() => window.__fakeDb.contract_audit_log.map((e) => e.description))
  // «История» пишется после ответа базы: ждём нужное число записей.
  const historyOf = async (page, count) => {
    await page.waitForFunction((n) => (window.__fakeDb.contract_audit_log || []).length >= n, count)
    return history(page)
  }

  // «б/н» база считает пустым номером и выдаёт свой — страница говорит это до сохранения и пишет в «Историю» номер из ответа.
  for (const typed of ['б/н', 'б/н от 01.02.2026']) {
    it(`администратор вписал «${typed}»: подпись называет будущий номер, в «Истории» — он же`, async () => {
      const { page, errors, dialogs, close } = await open(AUTO)
      try {
        await spy(page)
        await openForm(page)
        await pickObject(page, 'Северный квартал')
        await pickCounterparty(page)
        await page.locator(NUMBER).fill(typed)
        assert.equal(await hint(page), `Это не номер — при сохранении присвоится по счётчику 20${YY} года (код СЕВ): ${NO(5)}.`)
        await submit(page)
        await saved(page)
        assert.equal((await sent(page))[0].contract_number, null)
        assert.deepEqual(await inserted(page), { number: NO(5), source: 'scheme', kind: 'podryad' })
        assert.deepEqual(await historyOf(page, 1), [`Создан договор № ${NO(5)}`])
        assert.deepEqual(dialogs, [])
        assert.deepEqual(errors, [])
      } finally { await close() }
    })
  }

  it('«б/н» у объекта без кода: договор без номера, в «Истории» так и сказано', async () => {
    const { page, errors, dialogs, close } = await open(AUTO)
    try {
      await openForm(page)
      await pickObject(page, 'Нурлы')
      await pickCounterparty(page)
      await page.locator(NUMBER).fill('б/н')
      assert.match(await hint(page), /^У объекта нет кода — договор сохранится без номера/)
      await submit(page)
      await saved(page)
      assert.equal((await inserted(page)).number, null)
      assert.deepEqual(await historyOf(page, 1), ['Создан договор (без номера)'])
      assert.deepEqual(dialogs, [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('номер для «Истории» — из ответа базы, а не из поля формы', async () => {
    const { page, errors, close } = await open(AUTO)
    try {
      // База записала не то, что в поле.
      await page.evaluate(() => {
        const prev = window.__fakeAfter.contracts
        window.__fakeAfter.contracts = (op, row, old) => { prev?.(op, row, old); if (op === 'insert') row.contract_number = 'ИЗ-БАЗЫ-1' }
      })
      await openForm(page)
      await pickObject(page, 'Северный квартал')
      await pickCounterparty(page)
      await page.locator(NUMBER).fill('СВОЙ-1')
      await submit(page)
      await saved(page)
      assert.deepEqual(await historyOf(page, 1), ['Создан договор № ИЗ-БАЗЫ-1'])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  const colleague = (page, id, over) => page.evaluate(([x, patch]) => Object.assign(window.__fakeDb.contracts.find((c) => c.id === x), patch), [id, over])
  const STALE = 'Ошибка: Номер договора уже изменили — откройте договор заново'

  // «Присвоить» из открытой формы, а номер тем временем вписал коллега: база отказывает, набранное в форме остаётся, кроме номера, и
  // повторное сохранение чужой номер не трогает — ни у договора без номера, ни там, где поле стёрли или вписали в него другое.
  for (const [who, query, id, before, typed] of [
    ['юрист, номера не было', LAWYER, 5, '', null],
    ['администратор, номер стёрт ради «Присвоить»', AUTO, 1, '1/26', ''],
    ['юрист, вписан номер другого объекта', LAWYER, 1, '1/26', `ЮГ-ДП-${YY}-019`],
  ]) {
    it(`«Присвоить» из старой формы, ${who}: отказ, набранное на месте, чужой номер цел`, async () => {
      const { page, errors, dialogs, close } = await open(query)
      try {
        await openEdit(page, id)
        if (typed !== null) await page.locator(NUMBER).fill(typed)
        await page.locator(KIND).selectOption('lease')
        await page.locator('.cnum-apply').click()
        await page.locator('.modal textarea[name="work_name"]').fill(`Работы ${id}, уточнённые`)
        await colleague(page, `ctr-${id}`, { contract_number: '15/26-АР' })
        await submit(page)
        // Реестр перечитан — новый номер виден под формой.
        await page.locator('tr.contract-row', { hasText: '15/26-АР' }).waitFor()
        assert.deepEqual(dialogs, [STALE])
        assert.equal(await page.locator('.modal textarea[name="work_name"]').inputValue(), `Работы ${id}, уточнённые`)
        assert.equal(await page.locator(KIND).inputValue(), 'lease')
        assert.equal(await page.locator(NUMBER).inputValue(), before)
        assert.equal((await row(page, `ctr-${id}`)).number, '15/26-АР')

        await spy(page)
        await submit(page)
        await saved(page)
        assert.equal('contract_number' in (await sent(page))[0], false)
        assert.deepEqual(await row(page, `ctr-${id}`), { number: '15/26-АР', source: null, kind: 'lease' })
        assert.equal((await historyOf(page, 1)).some((text) => text.includes('Номер:')), false)
        assert.deepEqual(dialogs, [STALE])
        assert.deepEqual(errors.filter((e) => !/Ошибка сохранения договора/.test(e)), [])
      } finally { await close() }
    })
  }

  it('«Присвоить», а номер по схеме договору уже присвоен: он остаётся, «История» не говорит о присвоении', async () => {
    const { page, errors, dialogs, close } = await open(LAWYER)
    try {
      await openEdit(page, 5)
      await page.locator(KIND).selectOption('podryad')
      await page.locator('.cnum-apply').click()
      await colleague(page, 'ctr-5', { contract_number: NO(7), number_source: 'scheme', contract_kind: 'podryad' })
      await submit(page)
      await saved(page)
      assert.deepEqual(await row(page, 'ctr-5'), { number: NO(7), source: 'scheme', kind: 'podryad' })
      assert.deepEqual(await historyOf(page, 1), ['Обновлены данные документа (договор). Вид договора: — → Подряд'])
      assert.deepEqual(dialogs, [`У договора уже есть номер ${NO(7)} — он остался.`])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Присвоить»: в «Истории» прежний и новый номер', async () => {
    const { page, errors, dialogs, close } = await open(LAWYER)
    try {
      await openEdit(page, 4)
      await pickObject(page, 'Северный квартал')
      await page.locator('.cnum-apply').click()
      await submit(page)
      await saved(page)
      assert.deepEqual(await historyOf(page, 1), [`Обновлены данные документа (договор). Номер: ЮГ-ДП-${YY}-002 → ${NO(5)} (присвоен по схеме объекта)`])
      assert.deepEqual(dialogs, [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«История»: ручная смена вида названа, как смена контрагента', async () => {
    const { page, errors, close } = await open(LAWYER)
    try {
      await openEdit(page, 7)
      await page.locator(KIND).selectOption('service')
      await submit(page)
      await saved(page)
      await openEdit(page, 1)
      await page.locator(KIND).selectOption('lease')
      await submit(page)
      await saved(page)
      await openEdit(page, 1)
      await submit(page)
      await saved(page)
      await page.waitForFunction(() => (window.__fakeDb.contract_audit_log || []).length === 3)
      assert.deepEqual(await history(page), [
        'Обновлены данные документа (договор). Вид договора: Подряд → Услуги',
        'Обновлены данные документа (договор). Вид договора: — → Аренда',
        'Обновлены данные документа (договор)',
      ])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  for (const [who, query] of [['юрист', LAWYER], ['администратор', AUTO]]) {
    it(`завершённый без номера или вида, ${who}: не зовём заполнять — сначала вернуть из «Завершено»`, async () => {
      const { page, errors, close } = await open(query)
      try {
        await page.evaluate(() => {
          const patch = (id, over) => Object.assign(window.__fakeDb.contracts.find((c) => c.id === id), { status: 'completed', ...over })
          patch('ctr-5', {})
          patch('ctr-2', {})
          patch('ctr-7', { contract_number: null, number_source: 'import' })
        })
        // Реестр перечитывается после сохранения любого договора.
        await openEdit(page, 1)
        await submit(page)
        await saved(page)
        await page.waitForFunction(() => document.querySelector('[data-tab="completed"] .cr-status-count')?.innerText === '3')
        for (const [id, text] of [
          [5, 'Без номера и вида договора. Договор завершён: чтобы указать их, сначала верните его из «Завершено».'],
          [2, 'Вид договора не указан. Договор завершён: чтобы указать вид, сначала верните его из «Завершено».'],
          [7, 'Без номера. Договор завершён: чтобы присвоить номер, сначала верните его из «Завершено».'],
        ]) {
          await openEdit(page, id)
          assert.equal(await hint(page), text, `ctr-${id}`)
          assert.equal(await page.locator(KIND).isDisabled(), true)
          assert.equal(await page.locator('.cnum-apply').count(), 0)
          await page.locator('.modal-close').click()
        }
        assert.deepEqual(errors, [])
      } finally { await close() }
    })
  }

  it('«Присвоить», а код у объекта уже сняли: отказ базы показан, кнопка уходит', async () => {
    const { page, errors, dialogs, close } = await open(LAWYER)
    try {
      await openEdit(page, 5)
      await page.locator(KIND).selectOption('lease')
      await page.locator('.cnum-apply').click()
      await page.evaluate(() => { window.__fakeDb.objects.find((o) => o.id === 'obj-1').contract_code = null })
      await submit(page)
      await page.locator('.cnum-apply').waitFor({ state: 'detached' })
      assert.equal(await hint(page), 'Без номера — договор подсветится в реестре.')
      assert.deepEqual(dialogs, ['Ошибка: Номер не присвоен: у объекта нет кода для номеров договоров. Код задаёт администратор'])
      assert.equal(await page.locator(NUMBER).inputValue(), '')
      assert.deepEqual(await row(page, 'ctr-5'), { number: null, source: null, kind: null })
      assert.deepEqual(errors.filter((e) => !/Ошибка сохранения договора/.test(e)), [])
    } finally { await close() }
  })

  it('телефон 390 px: список вида, номер и длинная кнопка помещаются', async () => {
    const { page, errors, close } = await open(LAWYER)
    try {
      await openEdit(page, 4)
      await pickObject(page, 'Северный квартал')
      await page.locator(KIND).selectOption('sale')
      await page.setViewportSize(PHONE)
      const box = await page.locator('.cnum-field').evaluate((el) => ({ over: el.scrollWidth - el.clientWidth,
        inside: [...el.children, document.querySelector('#contract-form-kind')].every((c) => c.getBoundingClientRect().right <= window.innerWidth) }))
      assert.ok(box.over <= 1 && box.inside, JSON.stringify(box))
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('карточка: «Вид договора» у договора; пустой — прочерк; у ДС строки нет; без права правки — только чтение', async () => {
    const value = async (page) => (await page.locator('.info-row', { has: page.locator('.info-label', { hasText: /^Вид договора$/ }) }).locator('.info-value').innerText()).trim()
    for (const [contract, expected] of [['ctr-7', 'Подряд'], ['ctr-5', '—']]) {
      const card = await open(`contracts=30&contractNumbering=auto&latency=0&canEdit=0&contract=${contract}`, { card: true })
      try {
        assert.equal(await value(card.page), expected, contract)
        assert.equal(await card.page.locator('.info-row select').count(), 0)
        assert.deepEqual(card.errors, [])
      } finally { await card.close() }
    }
    const ds = await open('contracts=30&contractNumbering=auto&latency=0&contract=ctr-6', { card: true })
    try {
      assert.equal(await ds.page.locator('.info-label', { hasText: /^Вид договора$/ }).count(), 0)
      assert.deepEqual(ds.errors, [])
    } finally { await ds.close() }
  })

  const numbering = async (page) => {
    await page.locator('.cr-header-actions button', { hasText: 'Документы' }).click()
    await page.locator('.tdm-card', { hasText: 'Нумерация договоров' }).click()
    await page.locator('.cnum-modal .cnum-table').waitFor()
    return page.locator('.cnum-modal')
  }

  it('«Нумерация договоров»: по объекту — следующий номер каждого вида; объект без кода — одна строка', async () => {
    const { page, errors, close } = await open(LAWYER)
    try {
      const modal = await numbering(page)
      await page.waitForFunction((n) => document.querySelector('.cnum-modal')?.innerText.includes(n), NO(5))
      const rows = (id) => modal.locator(`tbody[data-object-id="${id}"] tr`)
      assert.equal(await rows('obj-1').count(), 4)
      assert.equal(await rows('obj-2').count(), 1)
      for (const [kind, label, mark, next] of [['podryad', 'Подряд', 'ДП', 5], ['sale', 'Реализация', 'ДР', 1], ['lease', 'Аренда', 'ДА', 1], ['service', 'Услуги', 'ДУ', 1]]) {
        const text = await modal.locator(`tbody[data-object-id="obj-1"] tr[data-kind="${kind}"]`).innerText()
        assert.match(text, new RegExp(`${label}\\s+${next > 1 ? NO(next - 1, mark) : 'не было'}\\s+${NO(next, mark)}`), kind)
      }
      assert.match(await rows('obj-2').innerText(), /нет кода/)
      const rules = await modal.locator('.cnum-rules').innerText()
      assert.match(rules, /КОД-ВИД-ГГ-НОМЕР/)
      assert.match(rules, /ДП — подряд, ДР — реализация, ДА — аренда, ДУ — услуги/)
      assert.match(rules, /у каждого объекта и вида свой на год/)
      assert.match(await modal.locator('.tdm-sub').innerText(), /вид договора/)

      // Телефон: окно и карточки объектов помещаются по ширине.
      await page.setViewportSize(PHONE)
      const box = await modal.evaluate((el) => ({ over: el.querySelector('.cnum-body').scrollWidth - el.querySelector('.cnum-body').clientWidth,
        inside: [...el.querySelectorAll('.cnum-table td')].every((td) => td.getBoundingClientRect().right <= window.innerWidth) }))
      assert.ok(box.over <= 1 && box.inside, JSON.stringify(box))
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  const importWindow = async (page) => {
    await page.locator('.contracts-docs-btn').click()
    await page.locator('.tdm-card', { hasText: 'Импорт из Excel' }).click()
    await page.waitForFunction(() => document.querySelector('.cim-modal input[type="file"]')?.disabled === false, null, { timeout: 60000 })
    return page.locator('.cim-modal')
  }
  const template = async (page, modal) => {
    const [download] = await Promise.all([page.waitForEvent('download'), modal.locator('button', { hasText: 'Скачать шаблон' }).click()])
    const book = XLSX.read(fs.readFileSync(await download.path()), { type: 'buffer' })
    return XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1 })[0]
  }
  const load = async (page, modal, file, count) => {
    await modal.locator('input[type="file"]').setInputFiles(file)
    const confirm = page.locator('.cim-footer .btn-primary', { hasText: 'Завершить импорт' })
    await confirm.waitFor({ timeout: 60000 })
    const text = await modal.innerText()
    assert.equal((await confirm.innerText()).trim(), `Завершить импорт (${count})`, text)
    await confirm.click()
    await page.locator('.cim-result-big', { hasText: `Создано договоров: ${count}` }).waitFor({ timeout: 60000 })
    return text
  }
  const imported = (page) => page.evaluate(() => window.__fakeDb.contracts.filter((c) => /^ВИД-/.test(c.contract_number))
    .map((c) => [c.contract_number, 'contract_kind' in c ? c.contract_kind : 'нет колонки']))

  const lastRows = (page, count) => page.evaluate((n) => window.__fakeDb.contracts.slice(-n)
    .map((c) => [c.contract_number || null, c.number_source ?? null, c.contract_kind ?? null]), count)

  // Колонки номера и вида спрашиваются отдельно: по пустому или не прочитанному реестру их не угадать.
  const registryFails = () => {
    window.__fakeHold = (q) => (q.table === 'contracts' && q.op === 'select' && String(q.cols).startsWith('*') ? { error: { code: '08006', message: 'Сбой связи с базой' } } : {})
  }
  for (const [what, query, init] of [
    ['реестр пуст', 'route=/contracts/registry&contracts=0&latency=0&contractNumbering=auto&asRole=lawyer', null],
    ['реестр не загрузился', LAWYER, registryFails],
  ]) {
    it(`${what}: форма после миграции — вид и номер по схеме`, async () => {
      const { page, errors, dialogs, close } = await open(query, { empty: true, init })
      try {
        await openForm(page)
        await page.locator(KIND).selectOption('lease')
        assert.equal(await page.locator(NUMBER).getAttribute('readonly'), '')
        await pickObject(page, 'Северный квартал')
        await preview(page, NO(1, 'ДА'))
        await pickCounterparty(page)
        await submit(page)
        await saved(page)
        assert.deepEqual(await inserted(page), { number: NO(1, 'ДА'), source: 'scheme', kind: 'lease' })
        assert.deepEqual(dialogs, [])
        assert.deepEqual(errors.filter((e) => !/Ошибка загрузки договоров/.test(e)), [])
      } finally { await close() }
    })
  }

  it('реестр пуст: импорт юриста берёт номера из файла, вид — из колонки, пустой номер остаётся пустым', async () => {
    const { page, errors, close } = await open('route=/contracts/registry&contracts=0&latency=0&contractNumbering=auto&asRole=lawyer', { empty: true })
    try {
      const modal = await importWindow(page)
      await modal.locator('input[type="file"]').setInputFiles(workbook(cols, [
        dpRow('15/24', 'Подряд'), dpRow('', 'Аренда'), dpRow('ВИД-9', 'Чепуха'),
      ]))
      const confirm = page.locator('.cim-footer .btn-primary', { hasText: 'Завершить импорт' })
      await confirm.waitFor({ timeout: 60000 })
      const text = await modal.innerText()
      assert.match(text, /Вид договора «Чепуха»/)
      assert.match(text, /Пустой номер останется пустым — его можно присвоить потом в форме договора, а у завершённого — только после возврата из «Завершено»\./)
      await modal.locator('button', { hasText: 'Отметить все' }).click()
      await confirm.click()
      await page.locator('.cim-result-big', { hasText: 'Создано договоров: 2' }).waitFor({ timeout: 60000 })
      assert.deepEqual(await lastRows(page, 2), [['15/24', 'import', 'podryad'], [null, 'import', 'lease']])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  // Проверка колонок сама не удалась: не «миграции нет», а «неизвестно».
  const probeFails = () => {
    window.__probeFails = true
    window.__fakeHold = (q) => (window.__probeFails && q.table === 'contracts' && q.op === 'select' && ['number_source', 'contract_kind'].includes(q.cols)
      ? { error: { code: '08006', message: 'Сбой связи с базой' } } : {})
  }
  const BLOCK = 'Не удалось проверить, как присваиваются номера договоров: Сбой связи с базой. Пока это не проверено, сохранить договор и загрузить файл нельзя.'

  it('колонки не проверены: договор не сохранить и файл не выбрать, ДС — можно; «Повторить» всё возвращает', async () => {
    const { page, errors, dialogs, close } = await open(AUTO, { init: probeFails })
    try {
      const button = page.locator('.modal form button[type="submit"]')
      const block = page.locator('.modal form .cnum-block')
      for (const edit of [false, true]) {
        if (edit) await openEdit(page, 1)
        else await openForm(page)
        assert.equal((await block.innerText()).replace(/\s*Повторить$/, ''), BLOCK)
        assert.equal(await button.isDisabled(), true)
        assert.equal(await page.locator(KIND).count(), 0)
        await page.locator('.modal-close').click()
      }
      await openForm(page)
      await page.locator('.modal form select[name="record_type"]').selectOption('ds_extra')
      assert.equal(await block.count(), 0)
      assert.equal(await button.isDisabled(), false)
      await page.locator('.modal-close').click()

      await page.locator('.contracts-docs-btn').click()
      await page.locator('.tdm-card', { hasText: 'Импорт из Excel' }).click()
      const win = page.locator('.cim-modal')
      await win.locator('.cim-error', { hasText: BLOCK }).waitFor({ timeout: 60000 })
      assert.equal(await win.locator('input[type="file"]').isDisabled(), true)
      assert.equal(await win.locator('button', { hasText: 'Скачать шаблон' }).isDisabled(), true)
      await page.evaluate(() => { window.__probeFails = false })
      await win.locator('button', { hasText: 'Повторить' }).click()
      await page.waitForFunction(() => document.querySelector('.cim-modal input[type="file"]')?.disabled === false, null, { timeout: 60000 })
      assert.equal(await win.locator('.cim-error').count(), 0)
      assert.equal((await template(page, win)).at(-1), 'Вид договора')
      await win.locator('.modal-close').click()

      await openForm(page)
      assert.equal(await block.count(), 0)
      assert.equal(await button.isDisabled(), false)
      assert.equal(await page.locator(KIND).count(), 1)
      assert.deepEqual(dialogs, [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  // Ответ без «message» — тоже «неизвестно»: служба отвечает { error }, прокси — пустым телом или своей страницей.
  const probeAnswers = (error) => {
    window.__fakeHold = (q) => (q.table === 'contracts' && q.op === 'select' && ['number_source', 'contract_kind'].includes(q.cols) ? { error } : {})
  }
  for (const [what, error, shown] of [
    ['ответ службы без «message»', { error: 'Internal error' }, 'Internal error'],
    ['пустое тело', { message: '' }, 'нет ответа сервера'],
    ['страница прокси 502', { message: '<html>\r\n<head><title>502 Bad Gateway</title></head>\r\n<body></body></html>' }, 'нет ответа сервера'],
  ]) {
    it(`колонки не проверены, ${what}: договор не сохранить, разметки на странице нет`, async () => {
      const { page, errors, close } = await open(LAWYER, { init: [probeAnswers, error] })
      try {
        await openForm(page)
        const block = page.locator('.modal form .cnum-block')
        assert.equal((await block.innerText()).replace(/\s*Повторить$/, ''),
          `Не удалось проверить, как присваиваются номера договоров: ${shown}. Пока это не проверено, сохранить договор и загрузить файл нельзя.`)
        assert.equal(await page.locator('.modal form button[type="submit"]').isDisabled(), true)
        assert.doesNotMatch(await page.locator('.modal').innerText(), /<html|502 Bad/)
        assert.deepEqual(errors, [])
      } finally { await close() }
    })
  }

  // Пока колонки не проверены, поле номера открыто всем. После проверки у того, кто номер не вписывает, набранное не остаётся.
  const retry = async (page) => {
    await page.evaluate(() => { window.__probeFails = false })
    await page.locator('.modal form .cnum-block button', { hasText: 'Повторить' }).click()
    await page.locator(KIND).waitFor()
  }
  it('юрист набрал номер, пока колонки не были проверены: после проверки в поле — предварительный, у внесённого — прежний', async () => {
    const { page, errors, dialogs, close } = await open(LAWYER, { init: probeFails })
    try {
      await openForm(page)
      await pickObject(page, 'Северный квартал')
      await pickCounterparty(page)
      await page.locator(NUMBER).fill('15/26')
      await retry(page)
      await preview(page, NO(5))
      assert.equal(await page.locator(NUMBER).getAttribute('readonly'), '')
      assert.equal(await hint(page), `Предварительный номер: присвоится при сохранении по счётчику 20${YY} года (код СЕВ).`)
      await submit(page)
      await saved(page)
      assert.deepEqual(await inserted(page), { number: NO(5), source: 'scheme', kind: 'podryad' })
      assert.deepEqual(dialogs, [])
      assert.deepEqual(errors, [])
    } finally { await close() }
    const edit = await open(LAWYER, { init: probeFails })
    try {
      await openEdit(edit.page, 7)
      await edit.page.locator(NUMBER).fill('15/26')
      await retry(edit.page)
      await preview(edit.page, NO(4))
      assert.equal(await hint(edit.page), 'Номер присвоен по схеме объекта — меняет администратор.')
      await submit(edit.page)
      await saved(edit.page)
      assert.deepEqual(await row(edit.page, 'ctr-7'), { number: NO(4), source: 'scheme', kind: 'podryad' })
      assert.deepEqual(edit.dialogs, [])
      assert.deepEqual(edit.errors, [])
    } finally { await edit.close() }
  })

  it('администратор набрал номер, пока колонки не были проверены: после проверки он остаётся', async () => {
    const { page, errors, dialogs, close } = await open(AUTO, { init: probeFails })
    try {
      await openForm(page)
      await pickObject(page, 'Северный квартал')
      await pickCounterparty(page)
      await page.locator(NUMBER).fill('15/26')
      await retry(page)
      assert.equal(await page.locator(NUMBER).inputValue(), '15/26')
      assert.equal(await hint(page), 'Свой номер — не по схеме объекта.')
      await submit(page)
      await saved(page)
      assert.deepEqual(await inserted(page), { number: '15/26', source: 'manual', kind: 'podryad' })
      assert.deepEqual(dialogs, [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('колонки не проверены: «Повторить» в форме', async () => {
    const { page, errors, close } = await open(LAWYER, { init: probeFails })
    try {
      await openForm(page)
      await page.evaluate(() => { window.__probeFails = false })
      await page.locator('.modal form .cnum-block button', { hasText: 'Повторить' }).click()
      await page.locator(KIND).waitFor()
      assert.equal(await page.locator('.cnum-block').count(), 0)
      assert.equal(await page.locator('.modal form button[type="submit"]').isDisabled(), false)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('миграции нет, реестр пуст: форма и импорт прежние, ничего не заблокировано', async () => {
    const { page, errors, close } = await open('route=/contracts/registry&contracts=0&latency=0&contractNumbering=1', { empty: true })
    try {
      await openForm(page)
      assert.equal(await page.locator(KIND).count(), 0)
      assert.equal(await page.locator('.cnum-block').count(), 0)
      assert.equal(await page.locator('.modal form button[type="submit"]').isDisabled(), false)
      await page.locator('.modal-close').click()
      const win = await importWindow(page)
      assert.doesNotMatch(await win.innerText(), /Вид договора/)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  for (const [who, query] of [['юрист', LAWYER], ['администратор', AUTO]]) {
    it(`импорт, ${who}: колонка «Вид договора»; неизвестное значение — ошибка строки, пусто — не указан`, async () => {
      const { page, errors, close } = await open(query)
      try {
        const modal = await importWindow(page)
        assert.match(await modal.innerText(), /«Вид договора» — необязательная колонка: «Подряд», «Реализация», «Аренда» или «Услуги»; пусто — вид не указан\./)
        assert.equal((await template(page, modal)).at(-1), 'Вид договора')
        const text = await load(page, modal, workbook(cols, [
          dpRow('ВИД-1', 'Подряд'), dpRow('ВИД-2', ' договор  РЕАЛИЗАЦИИ '), dpRow('ВИД-3', 'аренда'), dpRow('ВИД-4', 'Договор услуг'),
          dpRow('ВИД-5', ''), dpRow('ВИД-6', 'Купля-продажа'),
        ]), 5)
        assert.match(text, /Вид договора «Купля-продажа» — укажите «Подряд», «Реализация», «Аренда» или «Услуги»/)
        assert.deepEqual(await imported(page), [['ВИД-1', 'podryad'], ['ВИД-2', 'sale'], ['ВИД-3', 'lease'], ['ВИД-4', 'service'], ['ВИД-5', null]])
        assert.deepEqual(errors, [])
      } finally { await close() }
    })
  }

  it('импорт: прежний файл без колонки загружается как раньше, вид не указан', async () => {
    const { page, errors, close } = await open(LAWYER)
    try {
      const modal = await importWindow(page)
      await load(page, modal, workbook(cols.filter((c) => c.key !== 'contract_kind'), [dpRow('ВИД-7')]), 1)
      assert.deepEqual(await imported(page), [['ВИД-7', null]])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('миграции нет: ни списка, ни кнопок по виду, ни колонки в шаблоне; колонка файла не читается; окно и карточка прежние', async () => {
    const { page, errors, close } = await open(BEFORE)
    try {
      await openForm(page)
      assert.equal(await page.locator(KIND).count(), 0)
      await pickObject(page, 'Северный квартал')
      await preview(page, NO(5))
      await pickCounterparty(page)
      await submit(page)
      await saved(page)
      assert.equal(await page.evaluate(() => 'contract_kind' in window.__fakeDb.contracts.at(-1)), false)

      const modal = await numbering(page)
      assert.equal(await modal.locator('.cnum-table.is-kinds').count(), 0)
      assert.deepEqual(await modal.locator('.cnum-table th').allInnerTexts().then((t) => t.map((x) => x.toLowerCase())),
        ['объект', 'код', `последний в 20${YY}`, 'следующий'])
      assert.doesNotMatch(await modal.locator('.cnum-rules').innerText(), /ДР — реализация/)
      await modal.locator('.modal-close').click()

      const win = await importWindow(page)
      assert.doesNotMatch(await win.innerText(), /Вид договора/)
      assert.equal((await template(page, win)).includes('Вид договора'), false)
      await load(page, win, workbook(cols, [dpRow('ВИД-8', 'Купля-продажа')]), 1)
      assert.deepEqual(await imported(page), [['ВИД-8', 'нет колонки']])
      assert.deepEqual(errors, [])
    } finally { await close() }
    const card = await open('contracts=30&contractNumbering=1&latency=0&contract=ctr-5', { card: true })
    try {
      assert.equal(await card.page.locator('.info-label', { hasText: /^Вид договора$/ }).count(), 0)
      assert.deepEqual(card.errors, [])
    } finally { await card.close() }
  })
})
