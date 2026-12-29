// «Реестр по договорам»: вид договора (миграция 20270431, «Дополнение 1»). Виды — подряд (ДП), реализация (ДР), аренда (ДА),
// услуги (ДУ), у каждого свой счётчик объекта. В форме нового договора стоит «Подряд», предварительный номер следует за видом и
// объектом; у внесённого без вида «Присвоить» сначала просит выбрать вид; номер другого вида — «Присвоить по новому виду», вид и
// объект сразу — одна кнопка. Вид виден в форме, карточке и окне «Нумерация договоров»; импорт — необязательная колонка «Вид
// договора». Без миграции всего этого нет. Стенд: contracts=24&contractNumbering=auto (у obj-1 код СЕВ, выдано 004; у obj-2 кода
// нет); contractNumbering=1 — до миграции. Номер по схеме без вида и счётчики — contract-numbering.test.mjs, правила —
// tests/contracts/contract-numbering.test.mjs.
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

  const open = async (query, { viewport = { width: 1600, height: 1000 }, card = false } = {}) => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport, acceptDownloads: true })
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    const errors = []
    const dialogs = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource|счётчики номеров/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', async (d) => { dialogs.push(d.message()); await (page.__answer === false ? d.dismiss() : d.accept()) })
    await page.addInitScript(() => { try { localStorage.clear() } catch { /* нет */ } })
    await page.goto(`${card ? stand.url.replace('index.html', 'contract-card-stand.html') : stand.url}?${query}`)
    if (card) await page.locator('.info-row', { hasText: 'Путь к папке' }).waitFor({ timeout: 120000 })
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

  it('у ДС вида нет: ни списка в форме, ни вида в записи', async () => {
    const { page, errors, close } = await open(AUTO)
    try {
      await openForm(page)
      await page.locator('.modal form select[name="record_type"]').selectOption('ds_extra')
      assert.equal(await page.locator(KIND).count(), 0)
      await page.locator('.modal form select[name="record_type"]').selectOption('dp')
      assert.equal(await page.locator(KIND).count(), 1)
      assert.deepEqual(errors, [])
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
