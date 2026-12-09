// Расценка работ ВОР в браузере на стенде (tests/tender/ui, данные ?works=1 — у tender-p два ВОР «ОВ» и «ВК» с работами; триггеры базы
// подменены той же логикой: расчёт цены и суммы, версия строки, 40001 на чужую версию и на одновременное создание, журнал). Подвкладка
// «Работы» вкладки «Анализ расценок и ПЗ» экрана тендера: до первого открытия выборок цен работ нет; ввод цены и суммы (точная цена одна,
// сумма по ВОРам сходится до копейки), Enter, «Сохранено» и время, фильтры с числами, поиск, «Собранные» / «По ВОРам», «разные»,
// «Скачать Excel» и «нерасценённые», документ (ссылка, файл), комментарий, журнал и «Вернуть», загрузка цен из Excel с конфликтами,
// чужая правка и одновременное создание → окно конфликта, права (canEdit=0; noEdit=tenders), нет таблиц, отказ записи, 2000 работ,
// телефон 390, тёмная тема. Модель без браузера — work-pricing-model.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium } from 'playwright'
import * as XLSX from 'xlsx'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const TABLES = ['tender_work_rates', 'tender_work_position_notes', 'tender_work_rate_log']
const plain = (s) => String(s ?? '').replace(/\s/g, '')
const text = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()
// Метки полей строки: один ВОР — «ВОР «ОВ»», собранная из двух — «ВОР: 2».
// В подписи — наименование и ед. изм.: одно наименование бывает в разных единицах («Монтаж откосов», м2 и пог. м). Подпись с запятой берётся как есть.
const UNITS = { 'монтаж откосов': 'м²', 'Герметизация швов': 'м', 'Устройство утепления стен': 'м2', 'Прокладка кабельной трассы': 'м', 'Пусконаладочные работы': 'компл', 'Монтаж откосов': 'пог. м' }
const lab = (name) => (name.includes(',') || !UNITS[name] ? name : `${name}, ${UNITS[name]}`)
const price = (name, vor) => `Цена за единицу: ${lab(name)} (${vor})`
const sum = (name, vor) => `Сумма: ${lab(name)} (${vor})`
const SLOPE = 'монтаж откосов' // «Монтаж  откосов» м2 (ОВ) и «монтаж откосов» м² (ВК) — одна работа; первое написание — по порядку ВОР
const SEAM = 'Герметизация швов'
const INSULATION = 'Устройство утепления стен'
const CABLE = 'Прокладка кабельной трассы'
const COMMISSIONING = 'Пусконаладочные работы'
const TWO = 'ВОР: 2'

// Ввод как у человека: фокус (поле подставляет текущее значение и выделяет его в следующем кадре), набор поверх и Enter.
async function enter(locator, value) {
  await locator.focus()
  await locator.page().waitForTimeout(60)
  await locator.fill(value)
  await locator.press('Enter')
}

describe('Расценка работ ВОР', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 900000 }, () => {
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

  // route — адрес внутри стенда (MemoryRouter). По умолчанию — «Работы» тендера tender-p; ready — что ждать после загрузки.
  async function open(query = '', route = '/tenders/tender-p?tab=anl&sub=works', { width = 1280, height = 900, items = 30, ready = '[data-wp-table]', init = null, ctxOpts = {} } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Europe/Moscow', viewport: { width, height }, acceptDownloads: true, ...ctxOpts })
    const page = await context.newPage()
    if (init) await page.addInitScript(init)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    const dialogs = []
    page.on('dialog', (d) => { dialogs.push(d.message()); d.accept() })
    await page.goto(`${stand.url}?route=${encodeURIComponent(route)}&works=1&screen=1&cps=2&items=${items}&latency=0${query ? `&${query}` : ''}`)
    await page.locator(ready).first().waitFor({ timeout: 120000 })
    return { page, errors, dialogs, close: () => context.close().catch(() => {}) }
  }
  const settle = async (page) => {
    await page.waitForFunction(() => window.__supabaseStats.active === 0)
    await page.waitForTimeout(250)
    await page.waitForFunction(() => window.__supabaseStats.active === 0)
  }
  const selects = (page, table) => page.evaluate((t) => window.__supabaseStats.requests.filter((r) => r.table === t && r.op === 'select'), table)
  const rows = (page, table) => page.evaluate((t) => window.__fakeDb[t].map((r) => ({ ...r })), table)
  const rates = (page, estimate = null) => rows(page, 'tender_work_rates').then((list) => (estimate ? list.filter((r) => r.estimate_name === estimate) : list))
  const rateOf = (page, name, doc) => rates(page, doc).then((list) => list.find((r) => r.work_name.toLowerCase().replace(/\s+/g, ' ') === name.toLowerCase()) || null)
  const priceField = (page, name, vor) => page.getByLabel(price(name, vor), { exact: true })
  const sumField = (page, name, vor) => page.getByLabel(sum(name, vor), { exact: true })
  const rowOf = (page, name, vor) => page.locator('[data-wp-table] tbody tr', { has: priceField(page, name, vor) })
  const tableRows = (page) => page.locator('[data-wp-table] tbody tr:not(.vt-spacer)')
  const filterButton = (page, label) => page.getByRole('button', { name: label, exact: true })
  const subTab = (page, name) => page.getByRole('tab', { name: new RegExp(`^${name}`) })
  const touched = (page, table) => page.evaluate((t) => window.__fakeTouch(t), table)
  const book = async (page, button) => {
    const [download] = await Promise.all([page.waitForEvent('download'), button.click()])
    const wb = XLSX.read(fs.readFileSync(await download.path()), { type: 'buffer' })
    return { file: download.suggestedFilename(), names: wb.SheetNames, sheet: (n) => XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1 }) }
  }
  // Excel с ценами работ: первая строка — заголовок документа, вторая — шапка таблицы.
  const priceBook = (list, name = 'Цены работ ОВ.xlsx') => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Смета на работы ОВ'], ['Наименование работ', 'Ед. изм.', 'Цена'], ...list]), 'Работы')
    return { name, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })) }
  }

  it('до первого открытия «Работ» выборок цен работ нет; счётчик подвкладки — по ВОР; после открытия — по одной на таблицу; возврат — без выборок', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-p', { ready: '.tsc-head' })
    try {
      await settle(page)
      for (const t of TABLES) assert.equal((await selects(page, t)).length, 0, `${t}: до вкладки «Анализ»`)
      await page.getByRole('tab', { name: /^Анализ расценок/ }).click()
      await subTab(page, 'Работы').waitFor()
      await settle(page)
      for (const t of TABLES) assert.equal((await selects(page, t)).length, 0, `${t}: «План затрат» цен работ не грузит`)
      assert.match(text(await subTab(page, 'Работы').innerText()), /^Работы 6$/, 'шесть собранных работ — счётчик без загрузки цен')
      assert.equal(await page.locator('[data-wp-table]').count(), 0)
      await subTab(page, 'Работы').click()
      await page.locator('[data-wp-table]').waitFor()
      await settle(page)
      assert.equal((await selects(page, 'tender_work_rates')).length, 1)
      assert.equal((await selects(page, 'tender_work_position_notes')).length, 1)
      assert.equal((await selects(page, 'tender_work_rate_log')).length, 0, 'журнал — только окном истории')
      assert.deepEqual((await selects(page, 'tender_work_rates')).map((r) => r.range), [[0, 999]])
      // Переход на другую подвкладку и обратно: панель остаётся (скрытой), цены не перечитываются.
      await subTab(page, 'План затрат').click()
      assert.equal(await page.locator('[data-wp-table]').count(), 1, 'панель смонтирована')
      assert.equal(await page.locator('[data-wp-table]').isVisible(), false)
      await subTab(page, 'Работы').click()
      await page.locator('[data-wp-table]').waitFor({ state: 'visible' })
      await settle(page)
      assert.equal((await selects(page, 'tender_work_rates')).length, 1)
      assert.match(text(await subTab(page, 'Работы').innerText()), /^Работы 6$/)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('адрес ?tab=anl&sub=works открывает «Работы»; строки — работы ВОР (материалы не входят), собранные по ключу «наименование + ед. изм.»', async () => {
    const { page, errors, close } = await open()
    try {
      assert.equal(await page.locator('.tsc-seg .btn-view-toggle.active').getAttribute('data-sub'), 'works')
      await filterButton(page, 'Все (6)').waitFor()
      assert.equal(await tableRows(page).count(), 6)
      const names = (await tableRows(page).locator('.sp-name-text').allInnerTexts()).map(text)
      assert.deepEqual(names.sort(), [CABLE, COMMISSIONING, INSULATION, 'Монтаж откосов', SLOPE, SEAM].sort())
      assert.ok(!names.some((n) => /Утеплитель|Раздел/.test(n)), 'материал и раздел в расценку работ не попадают')
      const slope = rowOf(page, SLOPE, TWO)
      assert.match(plain(await slope.locator('td[data-label="Объём"]').innerText()), /^15,?2ВОР$/, 'объём сложен: 10 + 5, «2 ВОР»')
      assert.match(await slope.locator('td[data-label="Объём"]').getAttribute('title'), /ВК: 5 м²[\s\S]*ОВ: 10 м2|ОВ: 10 м2[\s\S]*ВК: 5 м²/)
      assert.equal(await page.getByRole('button', { name: /Цены из файла|Версии ВОР/ }).count(), 0, '«Цены из файла» и «Версии ВОР» — не в этой версии')
      assert.equal(await page.getByRole('tab', { name: /^Материалы/ }).count(), 1)
      await page.reload()
      await page.locator('[data-wp-table]').waitFor({ timeout: 120000 })
      assert.equal(await page.locator('.tsc-seg .btn-view-toggle.active').getAttribute('data-sub'), 'works', 'после F5')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('ввод цены и суммы: цена — всем ВОР строки; сумма — долями по объёму, точная цена одна, сумма сходится до копейки; Enter — в поле строки ниже', async () => {
    const { page, errors, close } = await open()
    try {
      await filterButton(page, 'Все (6)').waitFor()
      // Цена на собранную работу — обоим ВОР: у каждого своя строка цены, способ — «цена за единицу».
      await enter(priceField(page, SLOPE, TWO), '100')
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.length === 2)
      const [ov, vk] = [await rateOf(page, SLOPE, 'ОВ'), await rateOf(page, SLOPE, 'ВК')]
      assert.deepEqual([ov.tender_id, ov.price_input, ov.input_value, ov.volume_at_input, ov.work_total, ov.row_version], ['tender-p', 'unit', 100, 10, 1000, 1])
      assert.deepEqual([vk.work_price, vk.work_total, vk.volume_at_input], [100, 500, 5], 'у ВК — свой объём')
      assert.equal(ov.work_name, 'Монтаж откосов', 'первое написание из ВОР (пробелы схлопнуты) сохраняется, а не «монтаж откосов» первой строки таблицы')
      assert.equal(vk.work_name, 'монтаж откосов')
      await page.waitForFunction((l) => document.querySelector(`[aria-label="${l}"]`).value.replace(/\s/g, '') === '1500,00', sum(SLOPE, TWO))
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), price(SEAM, TWO), 'Enter — в цену строки ниже')
      // «Сохранено» у строки и время внизу.
      await rowOf(page, SLOPE, TWO).getByRole('img', { name: /^Сохранено/ }).waitFor()
      assert.match(text(await page.locator('.sp-save-status.is-ok').innerText()), /^Все цены сохранены · \d\d:\d\d$/)

      // Сумма на строку из двух ВОР: объёмы 3 и 4 — доли 428,57 и 571,43, цена одна (142,86), итог — ровно 1000.
      await enter(sumField(page, SEAM, TWO), '1000')
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.filter((r) => /Герметизация/.test(r.work_name)).length === 2)
      const seam = (await rates(page)).filter((r) => r.work_name === SEAM).sort((a, b) => a.estimate_name.localeCompare(b.estimate_name, 'ru'))
      assert.deepEqual(seam.map((r) => [r.estimate_name, r.price_input, r.input_value, r.volume_at_input]), [['ВК', 'total', 571.43, 4], ['ОВ', 'total', 428.57, 3]])
      assert.equal(Math.round(seam.reduce((s, r) => s + r.work_total, 0) * 100), 100000, 'суммы ВОР сходятся до копейки')
      assert.deepEqual(seam.map((r) => r.work_price), [142.86, 142.86])
      // Цена одна — 1000 ÷ 7: точная цена каждого ВОР даёт его долю суммы с точностью до копейки (доли округлены до копейки).
      for (const r of seam) assert.ok(Math.abs(r.work_price_exact * r.volume_at_input - (1000 * r.volume_at_input) / 7) < 0.01, `${r.estimate_name}: цена одна`)
      await page.waitForFunction((l) => document.querySelector(`[aria-label="${l}"]`).value === '142,86', price(SEAM, TWO))
      assert.equal(plain(await sumField(page, SEAM, TWO).inputValue()), '1000,00')
      assert.equal(await rowOf(page, SEAM, TWO).locator('.sp-hint.is-warn').count(), 0, 'цена строки одна — «разные» нет')

      // Один ВОР: сумма — точная цена; затем цена — сумма пересчитана, версия растёт.
      await enter(sumField(page, INSULATION, 'ВОР «ОВ»'), '1000')
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.some((r) => r.work_name === 'Устройство утепления стен'))
      let ins = await rateOf(page, INSULATION)
      assert.deepEqual([ins.price_input, ins.input_value, ins.work_price, ins.work_total, ins.row_version], ['total', 1000, 23.81, 1000, 1])
      assert.ok(Math.abs(ins.work_price_exact - 1000 / 42) < 1e-9)
      await enter(priceField(page, INSULATION, 'ВОР «ОВ»'), '25')
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.find((r) => r.work_name === 'Устройство утепления стен').row_version === 2)
      ins = await rateOf(page, INSULATION)
      assert.deepEqual([ins.price_input, ins.work_price, ins.work_total], ['unit', 25, 1050])
      await page.waitForFunction((l) => document.querySelector(`[aria-label="${l}"]`).value.replace(/\s/g, '') === '1050,00', sum(INSULATION, 'ВОР «ОВ»'))

      // Без объёма сумму не ввести, цену — можно.
      assert.equal(await sumField(page, COMMISSIONING, 'ВОР «ОВ»').isDisabled(), true)
      assert.equal(await sumField(page, COMMISSIONING, 'ВОР «ОВ»').getAttribute('placeholder'), 'нет объёма')
      await enter(priceField(page, COMMISSIONING, 'ВОР «ОВ»'), '15000')
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.some((r) => r.work_name === 'Пусконаладочные работы'))
      const pnr = await rateOf(page, COMMISSIONING)
      assert.deepEqual([pnr.work_price, pnr.work_total, pnr.volume_at_input], [15000, null, null])
      // Очистка поля — цена удалена (запись в журнал).
      await enter(priceField(page, COMMISSIONING, 'ВОР «ОВ»'), '')
      await page.waitForFunction(() => !window.__fakeDb.tender_work_rates.some((r) => r.work_name === 'Пусконаладочные работы'))
      assert.equal((await rows(page, 'tender_work_rate_log')).at(-1).op, 'delete')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('число не больше нуля и «Сумма» без объёма не записываются; значение остаётся в поле, причина — в подсказке', async () => {
    const { page, errors, close } = await open()
    try {
      await filterButton(page, 'Все (6)').waitFor()
      await enter(priceField(page, INSULATION, 'ВОР «ОВ»'), '0')
      const row = rowOf(page, INSULATION, 'ВОР «ОВ»')
      await row.getByRole('img', { name: /Не сохранено: Цена и сумма должны быть больше нуля/ }).waitFor()
      assert.equal((await rates(page)).length, 0, 'в базу ничего не ушло')
      await row.getByRole('button', { name: 'Отменить ввод' }).click()
      assert.equal(await row.getByRole('img', { name: /Не сохранено/ }).count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('фильтры с числами и поиск; «Собранные» / «По ВОРам»: цена только своему ВОР, «разные» в собранной строке', async () => {
    const { page, errors, close } = await open('worksPriced=1')
    try {
      await filterButton(page, 'Все (6)').waitFor()
      await filterButton(page, 'Не расценены (5)').waitFor()
      await filterButton(page, 'Расценены (1)').waitFor()
      await filterButton(page, 'Расценены (1)').click()
      assert.equal(await tableRows(page).count(), 1)
      await filterButton(page, 'Не расценены (5)').click()
      assert.equal(await tableRows(page).count(), 5)
      await filterButton(page, 'Все (6)').click()
      await page.getByLabel('Поиск по наименованию работы').fill('ОТКОС')
      assert.equal(await tableRows(page).count(), 2, 'без регистра: «монтаж откосов» и «Монтаж откосов» (пог. м)')
      await filterButton(page, 'Все (6)').waitFor() // поиск счётчики не меняет
      await page.getByLabel('Поиск по наименованию работы').fill('нет такой')
      assert.equal(text(await page.locator('[data-wp-table] tbody .no-data').innerText()), 'Позиций нет')
      await page.getByLabel('Поиск по наименованию работы').fill('')

      // По ВОРам: у каждого ВОР свои строки, цена пишется только в него.
      await page.getByRole('button', { name: 'По ВОРам' }).click()
      await filterButton(page, 'Все (8)').waitFor()
      assert.equal(await page.locator('[data-wp-table] .sp-vor-tag').count(), 8)
      await enter(priceField(page, SLOPE, 'ВОР «ВК»'), '100')
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.some((r) => r.estimate_name === 'ВК' && /откосов/.test(r.work_name)))
      await enter(priceField(page, 'Монтаж откосов, м2', 'ВОР «ОВ»'), '120')
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.some((r) => r.estimate_name === 'ОВ' && /откосов/.test(r.work_name) && r.unit === 'м2'))
      assert.equal((await rates(page)).filter((r) => /откосов/.test(r.work_name) && r.unit !== 'пог. м' && r.id !== 'wr-orphan').length, 2)
      assert.deepEqual((await rates(page)).filter((r) => /откосов/.test(r.work_name) && r.id !== 'wr-orphan').map((r) => [r.estimate_name, r.work_price]).sort(), [['ВК', 100], ['ОВ', 120]])
      // Собранные: цены ВОР разные.
      await page.getByRole('button', { name: 'Собранные' }).click()
      const merged = priceField(page, SLOPE, TWO)
      await merged.waitFor()
      assert.equal(await merged.inputValue(), '')
      assert.equal(await merged.getAttribute('placeholder'), 'разные')
      assert.match(text(await rowOf(page, SLOPE, TWO).locator('.sp-hint.is-warn').innerText()), /^в ВОР разные цены: 100,00 · 120,00$/)
      assert.equal(plain(await sumField(page, SLOPE, TWO).inputValue()), '1700,00', 'итог — сумма по ВОРам: 120 × 10 + 100 × 5')
      // Одна цена строке — всем ВОР.
      await enter(merged, '150')
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.filter((r) => /откосов/.test(r.work_name) && r.unit !== 'пог. м' && r.id !== 'wr-orphan').every((r) => r.work_price === 150))
      await page.waitForFunction((l) => document.querySelector(`[aria-label="${l}"]`).placeholder === '—', price(SLOPE, TWO))
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Скачать Excel»: лист на ВОР, цена собранной работы — во всех её ВОР, ИТОГО; зелёный значок — только нерасценённые; в базу ничего не пишется', async () => {
    const { page, errors, close } = await open()
    try {
      await filterButton(page, 'Все (6)').waitFor()
      await page.getByRole('button', { name: 'По ВОРам' }).click()
      await enter(priceField(page, SLOPE, 'ВОР «ВК»'), '100')
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.length === 1)
      await page.getByRole('button', { name: 'Собранные' }).click()
      const full = await book(page, page.getByRole('button', { name: 'Скачать Excel' }))
      assert.match(full.file, /^Расценки работ_№291_Монтаж систем ОВ и ВК\.xlsx$/)
      assert.deepEqual(full.names, ['ВК', 'ОВ'])
      const [vk, ov] = [full.sheet('ВК'), full.sheet('ОВ')]
      assert.deepEqual(vk[0], ['№', 'Наименование', 'Ед. изм.', 'Объём', 'Цена за ед. с НДС, ₽', 'Итого с НДС, ₽'])
      assert.deepEqual(vk[1], [1, SLOPE, 'м²', 5, 100, 500])
      assert.equal(vk.length, 1 + 3 + 1, 'ВК: шапка, 3 работы, итог')
      assert.deepEqual(vk.at(-1), ['', 'ИТОГО', '', '', '', 500])
      const ovSlope = ov.find((r) => r[1] === 'Монтаж откосов' && r[2] === 'м2')
      assert.deepEqual([ovSlope[3], ovSlope[4], ovSlope[5]], [10, 100, 1000], 'у ОВ своей цены нет — цена ВК, сумма по объёму ОВ')
      assert.deepEqual(ov.at(-1), ['', 'ИТОГО', '', '', '', 1000])
      assert.equal(ov.length, 1 + 5 + 1, 'ОВ: шапка, 5 работ, итог')

      const rest = await book(page, page.getByRole('button', { name: 'Нерасценённые работы в Excel' }))
      assert.match(rest.file, /^Работы без цены_№291_/)
      const [vkRest, ovRest] = [rest.sheet('ВК'), rest.sheet('ОВ')]
      assert.equal(vkRest.length, 1 + 2, 'в ВК цена стоит только у откосов')
      assert.ok(![...vkRest, ...ovRest].some((r) => /откосов/.test(String(r[1])) && r[2] === 'м²'))
      assert.ok(![...vkRest, ...ovRest].some((r) => r[1] === 'ИТОГО'))
      assert.equal(ovRest.length, 1 + 4, 'у ОВ откосы м2 расценены ценой ВК, остальные четыре — нет')
      assert.equal(ovRest.find((r) => r[1] === COMMISSIONING)[0], 5, 'номер — место работы в ВОР')
      assert.equal((await rates(page)).length, 1, 'выгрузка в базу не пишет')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('все работы расценены — «нерасценённых» файла нет: сообщение', async () => {
    const { page, errors, close } = await open()
    try {
      await filterButton(page, 'Все (6)').waitFor()
      for (const [name, vor] of [[SLOPE, TWO], [SEAM, TWO], [CABLE, 'ВОР «ВК»'], [INSULATION, 'ВОР «ОВ»'], ['Монтаж откосов', 'ВОР «ОВ»'], [COMMISSIONING, 'ВОР «ОВ»']]) {
        await enter(priceField(page, name, vor), '10')
        await page.waitForTimeout(150)
      }
      await filterButton(page, 'Расценены (6)').waitFor({ timeout: 20000 })
      await page.getByRole('button', { name: 'Нерасценённые работы в Excel' }).click()
      await page.getByText('Все работы расценены — выгружать нечего.').waitFor()
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('документ: ссылка (адрес и сетевой путь), файл (загрузка с категорией work_doc, скачивание), «Убрать документ», нескольким отмеченным позициям сразу', async () => {
    const { page, errors, close } = await open('worksPriced=1')
    try {
      await filterButton(page, 'Все (6)').waitFor()
      const row = rowOf(page, 'Монтаж откосов', 'ВОР «ОВ»')
      await row.getByRole('button', { name: /^Прикрепить документ/ }).click()
      const dialog = page.getByRole('dialog', { name: 'Документ к позиции' })
      await dialog.getByRole('tab', { name: 'Ссылка' }).click()
      await dialog.getByPlaceholder('https://').fill('не ссылка')
      await dialog.getByRole('button', { name: 'Сохранить' }).click()
      await dialog.getByText(/Нужна ссылка вида/).waitFor()
      await dialog.getByPlaceholder('https://').fill('https://disk.example.ru/d/kp-otkosy')
      await dialog.getByRole('button', { name: 'Сохранить' }).click()
      await dialog.waitFor({ state: 'detached' })
      const link = row.getByRole('link', { name: /^Открыть документ/ })
      assert.equal(await link.getAttribute('href'), 'https://disk.example.ru/d/kp-otkosy')
      const note = (await rows(page, 'tender_work_position_notes')).find((n) => n.work_name === 'Монтаж откосов')
      assert.deepEqual([note.url, note.s3_document_id, note.row_version, note.tender_id, note.unit], ['https://disk.example.ru/d/kp-otkosy', null, 1, 'tender-p', 'пог. м'])

      // Файл вместо ссылки: загрузка сразу, категория work_doc, владелец — тендер.
      await row.getByRole('button', { name: /^Изменить документ/ }).click()
      await dialog.getByRole('tab', { name: 'Файл' }).click()
      await dialog.locator('input[type="file"]').setInputFiles({ name: 'КП на откосы.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 kp') })
      await dialog.waitFor({ state: 'detached' })
      const fileButton = row.getByRole('button', { name: /^Скачать файл документа «КП на откосы\.pdf»/ })
      await fileButton.waitFor()
      const doc = (await rows(page, 's3_documents')).find((d) => d.file_name === 'КП на откосы.pdf')
      assert.deepEqual([doc.owner_type, doc.owner_id, doc.doc_category], ['tender', 'tender-p', 'work_doc'])
      const fileNote = (await rows(page, 'tender_work_position_notes')).find((n) => n.work_name === 'Монтаж откосов')
      assert.deepEqual([fileNote.url, fileNote.s3_document_id, fileNote.row_version], [null, doc.id, 2], 'файл заменил ссылку')
      assert.equal(await row.getByRole('link', { name: /^Открыть документ/ }).count(), 0)
      const [download] = await Promise.all([page.waitForEvent('download'), fileButton.click()])
      assert.equal(download.suggestedFilename(), 'КП на откосы.pdf', 'скачивание — файлом, не новой вкладкой')
      assert.equal(page.context().pages().length, 1)

      // Файл, уже загруженный к тендеру, — выбор из списка у другой позиции; сетевой путь копируется, а не открывается.
      const cable = rowOf(page, CABLE, 'ВОР «ВК»')
      await cable.getByRole('button', { name: /^Прикрепить документ/ }).click()
      await dialog.getByRole('tab', { name: 'Ссылка' }).click()
      await dialog.getByPlaceholder('https://').fill('\\\\su10-fs\\Тендеры\\КП\\кабель.pdf')
      await dialog.getByRole('button', { name: 'Сохранить' }).click()
      await dialog.waitFor({ state: 'detached' })
      await cable.getByRole('button', { name: /^Скопировать путь/ }).waitFor()
      assert.equal(await cable.locator('a[href]').count(), 0, 'сетевой путь не ссылка')

      // «Убрать документ»: у позиции только документ — строка заметки удалена.
      await row.getByRole('button', { name: /^Изменить документ/ }).click()
      await dialog.getByRole('button', { name: 'Убрать документ' }).click()
      await dialog.waitFor({ state: 'detached' })
      await row.getByRole('button', { name: /^Прикрепить документ/ }).waitFor()
      assert.equal((await rows(page, 'tender_work_position_notes')).some((n) => n.work_name === 'Монтаж откосов'), false)

      // Отмеченным строкам — один документ.
      await page.getByLabel(`Отметить: ${lab(SLOPE)} (${TWO})`).check()
      await page.getByLabel(`Отметить: ${lab(COMMISSIONING)} (ВОР «ОВ»)`).check()
      await page.getByText('Отмечено:').waitFor()
      await page.getByRole('button', { name: 'Документ', exact: true }).click()
      const many = page.getByRole('dialog', { name: 'Документ — 2 позициям' })
      await many.getByRole('tab', { name: 'Ссылка' }).click()
      await many.getByPlaceholder('https://').fill('https://disk.example.ru/d/obshchee')
      await many.getByRole('button', { name: 'Прикрепить к 2' }).click()
      await many.waitFor({ state: 'detached' })
      const attached = (await rows(page, 'tender_work_position_notes')).filter((n) => n.url === 'https://disk.example.ru/d/obshchee')
      assert.deepEqual(attached.map((n) => n.work_name).sort(), [COMMISSIONING, SLOPE].sort(), 'каждой отмеченной позиции — своя строка по ключу')
      assert.equal(await page.getByText('Отмечено:').count(), 0, 'отметка снята')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('комментарий позиции: Enter и уход из поля сохраняют, Esc отменяет, пустой убирает строку; у позиции с документом строка остаётся', async () => {
    const { page, errors, close } = await open('worksPriced=1')
    try {
      await filterButton(page, 'Все (6)').waitFor()
      const field = (name, vor) => page.getByLabel(`Комментарий: ${lab(name)} (${vor})`, { exact: true })
      assert.equal(await field(INSULATION, 'ВОР «ОВ»').inputValue(), 'Цена по КП подрядчика от 01.12')
      const pnr = field(COMMISSIONING, 'ВОР «ОВ»')
      await pnr.focus()
      await pnr.fill('Только по договору подряда')
      await pnr.press('Escape')
      assert.equal(await pnr.inputValue(), '', 'Esc — прежнее значение')
      assert.equal((await rows(page, 'tender_work_position_notes')).length, 2)
      await pnr.focus()
      await pnr.fill('  Только по договору подряда ')
      await pnr.press('Enter')
      await page.waitForFunction(() => window.__fakeDb.tender_work_position_notes.length === 3)
      const note = (await rows(page, 'tender_work_position_notes')).find((n) => n.work_name === COMMISSIONING)
      assert.deepEqual([note.comment, note.row_version, note.url, note.s3_document_id], ['Только по договору подряда', 1, null, null], 'без пробелов по краям, версия 1')
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), null, 'после последней строки перейти некуда')
      await pnr.focus()
      await pnr.fill('Только по договору подряда, согласовано')
      await page.getByLabel('Поиск по наименованию работы').focus()
      await page.waitForFunction(() => window.__fakeDb.tender_work_position_notes.find((n) => n.work_name === 'Пусконаладочные работы').row_version === 2)
      // Очистили — строка без комментария, ссылки и файла удалена.
      await pnr.focus()
      await pnr.fill('')
      await pnr.press('Enter')
      await page.waitForFunction(() => window.__fakeDb.tender_work_position_notes.length === 2)
      // У позиции с файлом очистка комментария строку не удаляет.
      const seam = field(SEAM, TWO)
      await seam.focus()
      await seam.fill('Швы по 3 мм')
      await seam.press('Enter')
      await page.waitForFunction(() => window.__fakeDb.tender_work_position_notes.find((n) => n.work_name === 'Герметизация швов').comment === 'Швы по 3 мм')
      await seam.focus()
      await seam.fill('')
      await seam.press('Enter')
      await page.waitForFunction(() => window.__fakeDb.tender_work_position_notes.find((n) => n.work_name === 'Герметизация швов').comment === null)
      assert.equal((await rows(page, 'tender_work_position_notes')).find((n) => n.work_name === SEAM).s3_document_id, 'doc-work-1')

      // Коллега успел написать своё, пока вы писали: сохранены оба текста.
      const ins = field(INSULATION, 'ВОР «ОВ»')
      await ins.focus()
      await ins.fill('Цена по КП подрядчика от 01.12, уточнить объём')
      await page.evaluate(() => {
        const n = window.__fakeDb.tender_work_position_notes.find((x) => x.id === 'wn-1')
        Object.assign(n, { comment: 'Коллега: цена устарела', row_version: 2, updated_by: 'user-2' })
        window.__fakeTouch('tender_work_position_notes')
      })
      await ins.press('Enter')
      await page.getByText('Коллега изменил комментарий, пока вы писали: сохранены оба текста').waitFor()
      const merged = (await rows(page, 'tender_work_position_notes')).find((n) => n.id === 'wn-1')
      assert.ok(merged.comment.includes('Коллега: цена устарела') && merged.comment.includes('уточнить объём'), merged.comment)
      assert.equal(merged.row_version, 3)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('журнал: окно истории цены, «Вернуть» — обычная правка с версией и новая запись журнала', async () => {
    const { page, errors, close } = await open('worksPriced=1')
    try {
      await filterButton(page, 'Все (6)').waitFor()
      assert.equal((await selects(page, 'tender_work_rate_log')).length, 0)
      await rowOf(page, INSULATION, 'ВОР «ОВ»').getByRole('button', { name: `История цены: ${lab(INSULATION)}` }).click()
      const dialog = page.getByRole('dialog', { name: 'История цены' })
      await dialog.getByText('Сметов С. С.').first().waitFor()
      assert.equal((await selects(page, 'tender_work_rate_log')).length, 1)
      const items = dialog.locator('.sp-history > li')
      assert.equal(await items.count(), 2)
      assert.match(text(await items.nth(0).innerText()), /1\s?000,00 ₽ → 1\s?190,48 ₽ за ед\., сумма 50\s?000,16 ₽ · цена за ед\./)
      assert.match(text(await items.nth(1).innerText()), /Цена 1\s?000,00 ₽ за ед\., сумма 42\s?000,00 ₽ · цена за ед\./)
      await items.nth(1).getByRole('button', { name: /^Вернуть цену 1\s?000,00 ₽$/ }).click()
      await dialog.waitFor({ state: 'detached' })
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.find((r) => r.id === 'wr-1').work_price === 1000)
      const back = (await rates(page)).find((r) => r.id === 'wr-1')
      assert.deepEqual([back.price_input, back.input_value, back.work_total, back.row_version, back.updated_by], ['unit', 1000, 42000, 2, 'user-1'])
      const log = await rows(page, 'tender_work_rate_log')
      assert.deepEqual([log.at(-1).op, log.at(-1).old_price, log.at(-1).new_price, log.at(-1).changed_by_name], ['update', 1190.48, 1000, 'Тест'])
      await rowOf(page, INSULATION, 'ВОР «ОВ»').getByRole('button', { name: `История цены: ${lab(INSULATION)}` }).click()
      await dialog.locator('.sp-history > li').nth(2).waitFor()
      assert.equal(await dialog.locator('.sp-history > li').count(), 3)
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })
      // Вернуть сумму: цена, введённая суммой, возвращается суммой.
      await rowOf(page, SEAM, TWO).getByRole('button', { name: `История цены: ${lab(SEAM)}` }).click()
      assert.equal(await dialog.locator('.sp-history > li').count(), 0, 'у герметизации в журнале ничего нет')
      await dialog.getByText('Изменений нет.').waitFor()
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('загрузка цен из Excel по ВОР: отчёт, «Итого» и чужие работы не берутся, ручная цена без согласия не меняется, «Обновить» — правка с версией', async () => {
    const { page, errors, close } = await open('worksPriced=1')
    try {
      await filterButton(page, 'Все (6)').waitFor()
      await page.locator('.sp-vors > summary').click()
      assert.equal(await page.getByRole('button', { name: /^Загрузить цены из Excel: ВОР/ }).count(), 2)
      const file = priceBook([
        [INSULATION, 'м2', '1 300,50'], // цена стоит (1190,48) — конфликт
        [COMMISSIONING, 'компл', 15000], // новая
        ['монтаж  откосов', 'м2', 100], // новая (в ОВ)
        ['Герметизация швов', 'м', 100], // уже есть: 1000 / 3 = 333,33 — другая цена
        ['Монтаж откосов', 'шт', 50], // в ВОР другая единица
        ['Устройство кровли', 'м2', 10], // такой работы нет
        ['Итого', '', 16500.5], // итоговая строка
      ])
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Загрузить цены из Excel: ВОР «ОВ»' }).click()])
      await chooser.setFiles(file)
      const config = page.locator('.supply-import-modal')
      await config.getByRole('heading', { name: 'Загрузка цен работ из Excel — «ОВ»' }).waitFor()
      assert.equal(await config.locator('input[type="number"]').first().inputValue(), '3', '«Со строки»: за шапкой «Наименование работ»')
      await config.getByRole('button', { name: 'Распознать' }).click()
      const report = page.getByRole('dialog', { name: 'Цены работ — «ОВ»' })
      await report.waitFor()
      const stat = async (label) => text(await report.locator('.supply-stat', { hasText: label }).locator('.supply-stat-value').innerText())
      assert.deepEqual([await stat('Новых'), await stat('Без изменений'), await stat('Требуют решения')], ['2', '0', '2'])
      assert.match(text(await report.locator('.supply-import-file').innerText()), /найдено цен: 6 · итоговых строк пропущено: 1/)
      await report.getByRole('heading', { name: 'Нет в ВОР (2)' }).waitFor()
      await report.getByText('в ВОР другая ед. изм.').waitFor()
      assert.ok(await report.locator('.supply-conflict-row.keep').count() === 2, 'по умолчанию у каждой строки «Оставить»')
      await report.getByRole('button', { name: 'Применить' }).click()
      await report.waitFor({ state: 'detached' })
      await page.getByText(/Загрузка цен работ «ОВ» из Excel завершена: добавлено 2, обновлено 0, без изменений 2/).waitFor()
      let list = await rates(page, 'ОВ')
      const ins = list.find((r) => r.id === 'wr-1')
      assert.deepEqual([ins.work_price, ins.row_version], [1190.48, 1], 'ручная цена без согласия не перезаписана')
      const added = list.filter((r) => r.price_input === 'import')
      assert.deepEqual(added.map((r) => [r.work_name, r.input_value, r.work_price]).sort(), [['Монтаж откосов', 100, 100], [COMMISSIONING, 15000, 15000]].sort())
      assert.ok(added.every((r) => r.row_version === 1 && r.updated_by === 'user-1'))
      assert.equal(list.some((r) => r.work_name === 'Устройство кровли' || r.work_name === 'Итого'), false)

      // Второй раз: те же цены — «без изменений»; утепление — «Обновить»: правка с версией, импорт.
      const [chooser2] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Загрузить цены из Excel: ВОР «ОВ»' }).click()])
      await chooser2.setFiles(file)
      await config.getByRole('button', { name: 'Распознать' }).click()
      await report.waitFor()
      assert.deepEqual([await stat('Новых'), await stat('Без изменений'), await stat('Требуют решения')], ['0', '2', '2'])
      await report.locator('.supply-conflict-row', { hasText: INSULATION }).getByLabel('Обновить').check()
      await report.getByRole('button', { name: 'Применить' }).click()
      await report.waitFor({ state: 'detached' })
      await page.getByText(/добавлено 0, обновлено 1, без изменений 3/).waitFor()
      list = await rates(page, 'ОВ')
      const upd = list.find((r) => r.id === 'wr-1')
      assert.deepEqual([upd.price_input, upd.input_value, upd.work_price, upd.work_total, upd.row_version], ['import', 1300.5, 1300.5, 54621, 2])
      assert.equal(list.find((r) => r.work_name === SEAM).work_price, 333.33, 'отказ «Оставить» цену не тронул')
      assert.equal((await rows(page, 'tender_work_rate_log')).at(-1).new_input, 'import')
      await page.waitForFunction((l) => document.querySelector(`[aria-label="${l}"]`).value.replace(/\s/g, '') === '1300,50', price(INSULATION, 'ВОР «ОВ»'))
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('чужая правка: окно «Цену уже изменили» — «Оставить их» или «Записать моё»; одновременное создание позиции — то же окно', async () => {
    const { page, errors, close } = await open('worksPriced=1')
    try {
      await filterButton(page, 'Все (6)').waitFor()
      // Коллега в другом окне поменял цену утепления (версия 2).
      await page.evaluate(() => {
        Object.assign(window.__fakeDb.tender_work_rates.find((r) => r.id === 'wr-1'), {
          price_input: 'unit', input_value: 1300, work_price: 1300, work_price_exact: 1300, work_total: 54600, row_version: 2, updated_by: 'user-2', updated_at: '2026-12-08T12:00:00Z',
        })
        window.__fakeTouch('tender_work_rates')
      })
      await enter(priceField(page, INSULATION, 'ВОР «ОВ»'), '1400')
      const dialog = page.getByRole('alertdialog', { name: 'Цену уже изменили' })
      await dialog.waitFor()
      assert.match(text(await dialog.innerText()), /записал\(а\): 1\s?300,00 ₽ за ед\. · сумма 54\s?600,00 ₽/)
      assert.match(text(await dialog.innerText()), /Ваше значение: цена 1\s?400,00 ₽ за ед\.\. Оно не записано\./)
      assert.equal((await rates(page)).find((r) => r.id === 'wr-1').work_price, 1300, 'до выбора ничего не записано')
      assert.equal(await priceField(page, INSULATION, 'ВОР «ОВ»').inputValue().then(plain), '1400,00', 'введённое не потеряно')
      await dialog.getByRole('button', { name: 'Оставить их значение' }).click()
      await dialog.waitFor({ state: 'detached' })
      await page.waitForFunction((l) => document.querySelector(`[aria-label="${l}"]`).value.replace(/\s/g, '') === '1300,00', price(INSULATION, 'ВОР «ОВ»'))
      assert.equal((await rates(page)).find((r) => r.id === 'wr-1').row_version, 2)

      // «Записать моё»: строка перечитана — запись с актуальной версией.
      await page.evaluate(() => {
        Object.assign(window.__fakeDb.tender_work_rates.find((r) => r.id === 'wr-1'), { input_value: 1310, work_price: 1310, work_price_exact: 1310, work_total: 55020, row_version: 3 })
        window.__fakeTouch('tender_work_rates')
      })
      await enter(priceField(page, INSULATION, 'ВОР «ОВ»'), '1500')
      await dialog.waitFor()
      await dialog.getByRole('button', { name: 'Записать моё' }).click()
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.find((r) => r.id === 'wr-1').work_price === 1500)
      assert.equal((await rates(page)).find((r) => r.id === 'wr-1').row_version, 4)

      // Одновременное создание: позицию расценил коллега, пока страница о ней не знала (вставка с row_version: null → 40001).
      await page.evaluate(() => {
        window.__fakeDb.tender_work_rates.push({
          id: 'wr-race', tender_id: 'tender-p', estimate_name: 'ВК', work_name: 'Прокладка кабельной трассы', unit: 'м', ...window.__fakeGenerated.tender_work_rates({ work_name: 'Прокладка кабельной трассы', unit: 'м' }),
          price_input: 'unit', input_value: 80, volume_at_input: 7.5, work_price: 80, work_price_exact: 80, work_total: 600, row_version: 1, updated_by: 'user-2', updated_at: '2026-12-08T12:05:00Z', created_at: '2026-12-08T12:05:00Z',
        })
        window.__fakeTouch('tender_work_rates')
      })
      await enter(priceField(page, CABLE, 'ВОР «ВК»'), '90')
      await dialog.waitFor()
      assert.match(text(await dialog.innerText()), /записал\(а\): 80,00 ₽ за ед\./)
      assert.equal((await rates(page)).find((r) => r.id === 'wr-race').work_price, 80, 'существующая строка не изменена')
      assert.equal((await rates(page)).filter((r) => r.work_name === CABLE).length, 1, 'вторая строка не создана')
      await dialog.getByRole('button', { name: 'Записать моё' }).click()
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.find((r) => r.id === 'wr-race').work_price === 90)
      assert.equal((await rates(page)).filter((r) => r.work_name === CABLE).length, 1)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Нет в ВОР»: цена без позиции в ВОР — списком, удаление с подтверждением и записью в журнал', async () => {
    const { page, errors, dialogs, close } = await open('worksPriced=1')
    try {
      await filterButton(page, 'Все (6)').waitFor()
      const orphans = page.locator('[data-wp-orphans]')
      await orphans.locator('summary', { hasText: 'Нет в ВОР (1)' }).click()
      assert.match(text(await orphans.innerText()), /Демонтаж старых откосов · ВОР «ОВ» м2 300,00 ₽ за ед\./)
      await orphans.getByRole('button', { name: /^Удалить цену: Демонтаж старых откосов/ }).click()
      await page.waitForFunction(() => !window.__fakeDb.tender_work_rates.some((r) => r.id === 'wr-orphan'))
      assert.match(dialogs.at(-1), /Удалить цену «Демонтаж старых откосов»\?/)
      assert.equal(await page.locator('[data-wp-orphans]').count(), 0, 'список пуст — блока нет')
      assert.equal((await rows(page, 'tender_work_rate_log')).at(-1).op, 'delete')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('canEdit=0: цены, суммы, комментарии, документы — только чтение (полей ввода, импорта и удаления нет); «Скачать Excel» и журнал доступны', async () => {
    const { page, errors, close } = await open('worksPriced=1&canEdit=0')
    try {
      await filterButton(page, 'Все (6)').waitFor()
      await page.getByText(/Только просмотр: цены работ вводит тот, у кого есть право правки раздела «Тендеры»/).waitFor()
      assert.equal(await page.locator('[data-wp-table] input[type="text"], [data-wp-table] textarea, [data-wp-table] input[type="checkbox"]').count(), 0, 'ни одного поля ввода')
      assert.equal(await page.getByRole('button', { name: /^Прикрепить документ|^Изменить документ|^Удалить цену|Удалить все/ }).count(), 0)
      await page.locator('.sp-vors > summary').click()
      assert.equal(await page.getByRole('button', { name: /Загрузить цены из Excel/ }).count(), 0)
      const ins = rowOf(page, INSULATION, 'ВОР «ОВ»')
      assert.equal(await page.locator('[data-wp-table] tbody tr', { hasText: INSULATION }).locator('td[data-label="Цена с НДС, ₽"]').innerText().then(plain), '1190,48')
      assert.equal(await page.locator('[data-wp-table] tbody tr', { hasText: INSULATION }).locator('td[data-label="Комментарий"]').innerText(), 'Цена по КП подрядчика от 01.12')
      assert.equal(await page.locator('[data-wp-table] tbody tr', { hasText: INSULATION }).getByRole('link', { name: /^Открыть документ/ }).getAttribute('href'), 'https://disk.example.ru/d/kp-utep')
      assert.equal(await ins.count(), 0, 'поля цены у строки нет')
      // Журнал и «Вернуть»: история открывается, возврата нет.
      await page.getByRole('button', { name: `История цены: ${lab(INSULATION)}` }).click()
      const dialog = page.getByRole('dialog', { name: 'История цены' })
      await dialog.getByText('Сметов С. С.').first().waitFor()
      assert.equal(await dialog.getByRole('button', { name: /^Вернуть/ }).count(), 0)
      await page.keyboard.press('Escape')
      // Файл документа — скачивается.
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /^Скачать файл документа «КП на герметизацию\.pdf»/ }).click()])
      assert.equal(download.suggestedFilename(), 'КП на герметизацию.pdf')
      const full = await book(page, page.getByRole('button', { name: 'Скачать Excel' }))
      assert.deepEqual(full.names, ['ВК', 'ОВ'])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('noEdit=tenders (правка «Тендеров на материалы» есть): «Работы» только чтение, «Материалы» правятся по своему праву', async () => {
    const { page, errors, close } = await open('noEdit=tenders', '/tenders/tender-p?tab=anl&sub=works')
    try {
      await filterButton(page, 'Все (6)').waitFor()
      assert.equal(await page.locator('[data-wp-table] input[type="text"], [data-wp-table] textarea').count(), 0)
      await page.getByText(/Только просмотр: цены работ вводит тот/).waitFor()
      await subTab(page, 'Материалы').click()
      const mats = page.locator('.sp-table:not([data-wp-table])')
      await mats.waitFor({ timeout: 120000 })
      await page.waitForFunction(() => document.querySelectorAll('.sp-table:not([data-wp-table]) input.sp-money-input').length > 0)
      assert.equal(await page.locator('.sp-table:not([data-wp-table]) input.sp-money-input:not([disabled])').count() > 0, true, '«Материалы» правятся: право «Тендеры на материалы»')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('удалённый тендер — «Работы» только чтение, как прочие кнопки правки экрана', async () => {
    const { page, errors, close } = await open('worksPriced=1')
    try {
      await filterButton(page, 'Все (6)').waitFor()
      assert.ok(await page.locator('[data-wp-table] input[type="text"]').count() > 0, 'до удаления — поля есть')
      await page.evaluate(async () => {
        window.__fakeDb.tenders.find((t) => t.id === 'tender-p').deleted_at = '2026-12-08T10:00:00Z'
        window.__fakeTouch('tenders')
        window.__navigate('/tenders/tender-1')
        await new Promise((r) => setTimeout(r, 150))
        window.__navigate('/tenders/tender-p?tab=anl&sub=works')
      })
      await page.locator('[data-wp-table]').waitFor()
      await page.getByText(/Только просмотр: цены работ вводит тот/).waitFor({ timeout: 30000 })
      assert.equal(await page.locator('[data-wp-table] input[type="text"], [data-wp-table] textarea').count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('нет таблиц (миграция не применена): позиции и объёмы видны, плашка «Цены работ появятся после обновления базы», ввода нет', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-p?tab=anl&sub=works', {
      init: () => {
        const err = { code: '42P01', message: 'relation "tender_work_rates" does not exist' }
        window.__fakeErrors = { tender_work_rates: err, tender_work_position_notes: { ...err, message: 'relation "tender_work_position_notes" does not exist' }, tender_work_rate_log: err }
      },
    })
    try {
      await page.getByText(/Цены работ появятся после обновления базы/).waitFor()
      assert.equal(await tableRows(page).count(), 6, 'позиции видны')
      assert.match(plain(await page.locator('[data-wp-table] tbody tr', { hasText: INSULATION }).locator('td[data-label="Объём"]').innerText()), /^42$/)
      assert.equal(await page.locator('[data-wp-table] input[type="text"], [data-wp-table] textarea, [data-wp-table] input[type="checkbox"]').count(), 0)
      assert.equal(await page.getByRole('button', { name: /Загрузить цены из Excel|^Прикрепить документ|Изменить документ/ }).count(), 0)
      await page.locator('.sp-vors > summary').click()
      assert.equal(await page.getByRole('button', { name: /Загрузить цены из Excel/ }).count(), 0)
      assert.equal(await page.getByText(/Только просмотр/).count(), 0, 'причина одна — база, а не права')
      const full = await book(page, page.getByRole('button', { name: 'Скачать Excel' }))
      assert.deepEqual(full.names, ['ВК', 'ОВ'], 'выгрузка объёмов работает и без таблиц цен')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('отказ записи (нет права на сервере): строка — «Не сохранено», «Повторить» и «Отменить ввод», значение не теряется', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-p?tab=anl&sub=works', {
      init: () => {
        window.__deny = true
        window.__fakeHold = ({ table, op }) => (window.__deny && table === 'tender_work_rates' && ['insert', 'update'].includes(op)
          ? { error: { code: '42501', message: 'new row violates row-level security policy for table "tender_work_rates"' } } : {})
      },
    })
    try {
      await filterButton(page, 'Все (6)').waitFor()
      const row = rowOf(page, INSULATION, 'ВОР «ОВ»')
      await enter(priceField(page, INSULATION, 'ВОР «ОВ»'), '777')
      const retry = row.getByRole('button', { name: /^Не сохранено: Нет права менять цены работ.*Повторить$/ })
      await retry.waitFor()
      assert.equal(await priceField(page, INSULATION, 'ВОР «ОВ»').inputValue().then(plain), '777,00', 'значение осталось в поле')
      assert.equal((await rates(page)).length, 0)
      await page.getByText('Не сохранено: 1 — нажмите красный значок в строке').waitFor()
      // Права вернули (или сеть): «Повторить» записывает то же значение.
      await page.evaluate(() => { window.__deny = false })
      await retry.click()
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.some((r) => r.work_price === 777))
      await row.getByRole('img', { name: /^Сохранено/ }).waitFor()
      assert.equal(await row.getByRole('button', { name: /Повторить/ }).count(), 0)
      // Снова отказ: «Отменить ввод» возвращает прежнюю цену.
      await page.evaluate(() => { window.__deny = true })
      await enter(priceField(page, INSULATION, 'ВОР «ОВ»'), '888')
      await row.getByRole('button', { name: 'Отменить ввод' }).click()
      await page.waitForFunction((l) => document.querySelector(`[aria-label="${l}"]`).value.replace(/\s/g, '') === '777,00', price(INSULATION, 'ВОР «ОВ»'))
      assert.equal((await rates(page))[0].work_price, 777)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('большой ВОР: 2000+ работ — таблица виртуальная (в DOM десятки строк), поиск и цена в дальней строке работают', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-1?tab=anl&sub=works', { items: 6300, height: 900, ready: '[data-wp-table]' })
    try {
      await page.getByRole('button', { name: /^Все \(\d{4}\)$/ }).waitFor({ timeout: 120000 })
      const total = Number((await page.getByRole('button', { name: /^Все \(\d+\)$/ }).innerText()).match(/\((\d+)\)/)[1])
      assert.ok(total >= 2000, `работ: ${total}`)
      assert.equal(await page.locator('.sp-table-wrap.is-virtual').count(), 1)
      const inDom = await tableRows(page).count()
      assert.ok(inDom > 10 && inDom < 150, `в DOM строк: ${inDom}`)
      await page.locator('.sp-table-wrap').evaluate((el) => { el.scrollTop = el.scrollHeight })
      await page.waitForFunction(() => [...document.querySelectorAll('[data-wp-table] tbody .sp-name-text')].some((e) => /^Работа 2-20\d\d$/.test(e.textContent)))
      assert.ok(await tableRows(page).count() < 150)
      // Поиск находит работу, которой в окне не было, и цена в ней записывается.
      await page.getByLabel('Поиск по наименованию работы').fill('Работа 2-2089')
      await page.waitForFunction(() => document.querySelectorAll('[data-wp-table] tbody tr:not(.vt-spacer)').length === 1)
      await enter(page.getByLabel(/^Цена за единицу: Работа 2-2089/), '99,5')
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.some((r) => r.work_name === 'Работа 2-2089' && r.work_price === 99.5))
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('телефон 390: «Работы» без лишней ширины, строки — карточками с подписями, поля ввода доступны, окна в пределах экрана', async () => {
    const { page, errors, close } = await open('worksPriced=1&shell=1', '/tenders/tender-p?tab=anl&sub=works', { width: 390, height: 844 })
    try {
      await filterButton(page, 'Все (6)').waitFor()
      const overflow = () => page.evaluate(() => ({
        doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        main: (() => { const m = document.querySelector('.main-content'); return m ? m.scrollWidth - m.clientWidth : 0 })(),
        panel: (() => { const p = document.querySelector('.wp-panel'); return p.scrollWidth - p.clientWidth })(),
        wrap: (() => { const w = document.querySelector('.sp-table-wrap'); return w.scrollWidth - w.clientWidth })(),
      }))
      assert.deepEqual(await overflow(), { doc: 0, main: 0, panel: 0, wrap: 0 })
      const m = await page.evaluate(() => {
        const row = [...document.querySelectorAll('[data-wp-table] tbody tr')].find((r) => /утепления/.test(r.textContent))
        const label = (col) => getComputedStyle(row.querySelector(`td[data-label="${col}"]`), '::before').content
        return { theadHidden: getComputedStyle(document.querySelector('[data-wp-table] thead')).display === 'none', labels: [label('Объём'), label('Цена с НДС, ₽'), label('Итого с НДС, ₽')] }
      })
      assert.equal(m.theadHidden, true, 'шапки таблицы на телефоне нет')
      assert.deepEqual(m.labels, ['"Объём"', '"Цена с НДС, ₽"', '"Итого с НДС, ₽"'], 'подписи — у каждой ячейки')
      const field = priceField(page, INSULATION, 'ВОР «ОВ»')
      await field.scrollIntoViewIfNeeded()
      const box = await field.boundingBox()
      assert.ok(box.x >= 0 && box.x + box.width <= 390 && box.width >= 80, `поле цены в экране: ${JSON.stringify(box)}`)
      await enter(field, '1200')
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.find((r) => r.id === 'wr-1').work_price === 1200)
      await page.getByRole('button', { name: `История цены: ${lab(INSULATION)}` }).first().click()
      const dialog = page.getByRole('dialog', { name: 'История цены' })
      await dialog.waitFor()
      const dbox = await dialog.boundingBox()
      assert.ok(dbox.x >= 0 && dbox.x + dbox.width <= 390, 'окно истории в пределах экрана')
      await page.keyboard.press('Escape')
      assert.deepEqual(await overflow(), { doc: 0, main: 0, panel: 0, wrap: 0 })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('тёмная тема: таблица, поля цены и суммы, фильтры и окно читаются, ошибок консоли нет', async () => {
    const { page, errors, close } = await open('worksPriced=1&shell=1&sidebar=1')
    try {
      await filterButton(page, 'Все (6)').waitFor()
      await page.locator('.theme-toggle').first().click()
      await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'dark')
      const colors = await page.evaluate(() => {
        const bg = (el) => getComputedStyle(el).backgroundColor
        const lum = (css) => { const [r, g, b] = css.match(/\d+/g).map(Number); return (r + g + b) / 3 }
        const row = [...document.querySelectorAll('[data-wp-table] tbody tr')].find((r) => /утепления/.test(r.textContent))
        const input = row.querySelector('input.sp-money-input')
        return {
          panel: lum(bg(document.querySelector('.tsc-panel'))), table: lum(bg(document.querySelector('.sp-table-wrap'))), input: lum(bg(input)),
          inputText: lum(getComputedStyle(input).color), name: lum(getComputedStyle(row.querySelector('.sp-name-text')).color),
          filter: lum(getComputedStyle(document.querySelector('.sp-filter-btn.active')).color), foot: lum(getComputedStyle(document.querySelector('[data-wp-table] tfoot td')).color),
        }
      })
      assert.ok(colors.panel < 100 && colors.table < 100 && colors.input < 120, `фон тёмный: ${JSON.stringify(colors)}`)
      assert.ok(colors.inputText > 150 && colors.name > 150 && colors.filter > 150 && colors.foot > 150, `текст светлый: ${JSON.stringify(colors)}`)
      await page.getByRole('button', { name: `История цены: ${lab(INSULATION)}` }).click()
      const dialog = page.getByRole('dialog', { name: 'История цены' })
      await dialog.waitFor()
      const modal = await dialog.evaluate((el) => { const [r, g, b] = getComputedStyle(el).backgroundColor.match(/\d+/g).map(Number); return (r + g + b) / 3 })
      assert.ok(modal < 120, `окно тёмное: ${modal}`)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })
})
