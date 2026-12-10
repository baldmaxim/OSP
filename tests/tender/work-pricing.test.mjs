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
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'
import * as XLSX from 'xlsx'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const TABLES = ['tender_work_rates', 'tender_work_position_notes', 'tender_work_rate_log']
const plain = (s) => String(s ?? '').replace(/\s/g, '')
const text = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()
// То же, но поле уже показывает это значение: набор «поверх» тем же числом React за ввод не считает — человек стирает и набирает заново.
async function enterAgain(locator, value) {
  await locator.focus()
  await locator.page().waitForTimeout(60)
  // Поле показывает это же значение, а набор тем же текстом React за ввод не считает: набираем его с лишним нулём («100» → «100,00»,
  // «142,86» → «142,860»), поле усекает до копеек. Одним действием — без пустых и неполных промежуточных значений, которые успели бы
  // автосохраниться через секунду на загруженной машине.
  await locator.fill(value.includes(',') ? `${value}0` : `${value},00`)
  await locator.press('Enter')
  // Enter переводит фокус в поле строки ниже в следующем кадре: ждём его, иначе он отнимет фокус у следующего ввода теста.
  await locator.page().waitForTimeout(80)
}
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
  // Enter переводит фокус в поле строки ниже в следующем кадре: ждём его, иначе он отнимет фокус у следующего ввода теста.
  await locator.page().waitForTimeout(80)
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
    // Часы страницы со сдвигом (window.__timeShift, мс): «прошло больше минуты» без ожидания; таймеры не затрагиваются.
    await page.addInitScript(() => {
      window.__timeShift = 0
      const real = Date.now.bind(Date)
      Date.now = () => real() + window.__timeShift
    })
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
  // Прошло больше минуты (порог перечитывания REREAD_AFTER_MS = 60 с).
  const later = (page, ms = 61000) => page.evaluate((m) => { window.__timeShift += m }, ms)
  const subTab = (page, name) => page.getByRole('tab', { name: new RegExp(`^${name}`) })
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

  it('до первого открытия «Работ» выборок цен работ нет; счётчик подвкладки — по ВОР; после открытия — по одной на таблицу; быстрый возврат — без выборок, возврат после минуты — перечитывание без пересоздания панели', async () => {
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
      // Быстрый переход на другую подвкладку и обратно (меньше минуты): панель остаётся (скрытой), выборок нет.
      await subTab(page, 'План затрат').click()
      assert.equal(await page.locator('[data-wp-table]').count(), 1, 'панель смонтирована')
      assert.equal(await page.locator('[data-wp-table]').isVisible(), false)
      await subTab(page, 'Работы').click()
      await page.locator('[data-wp-table]').waitFor({ state: 'visible' })
      await settle(page)
      assert.equal((await selects(page, 'tender_work_rates')).length, 1, 'быстрый возврат — без выборок')
      assert.equal((await selects(page, 'tender_work_position_notes')).length, 1)
      // Возврат после перерыва больше минуты перечитывает цены и заметки (чужие правки видны без перезагрузки): ещё по одной выборке
      // на таблицу; панель при этом не пересоздаётся — «Загрузка…» нет, ввод цел.
      await subTab(page, 'План затрат').click()
      await later(page)
      await subTab(page, 'Работы').click()
      await page.waitForFunction(() => window.__supabaseStats.requests.filter((r) => r.table === 'tender_work_rates' && r.op === 'select').length === 2)
      await settle(page)
      assert.equal((await selects(page, 'tender_work_rates')).length, 2)
      assert.equal((await selects(page, 'tender_work_position_notes')).length, 2)
      assert.equal(await page.getByText('Загрузка цен работ…').count(), 0)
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
      assert.equal((await selects(page, 'tender_work_rate_log')).length, 2, 'точное чтение по rate_id и узкое по написанию')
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

  // ── Судейство (г), раунд 1 ────────────────────────────────────────────────────────────────────────

  it('чужая правка заметки не затирается: коллега поменял ссылку, пока я писал комментарий; коллега написал комментарий, пока я менял документ; я очистил комментарий, а он добавил ссылку — строка остаётся', async () => {
    const { page, errors, close } = await open('worksPriced=1')
    try {
      await filterButton(page, 'Все (6)').waitFor()
      const note = (name) => rows(page, 'tender_work_position_notes').then((l) => l.find((n) => n.work_name === name))
      const comment = (name, vor) => page.getByLabel(`Комментарий: ${lab(name)} (${vor})`, { exact: true })
      const colleague = (id, patch) => page.evaluate(([i, p]) => {
        const n = window.__fakeDb.tender_work_position_notes.find((x) => x.id === i)
        Object.assign(n, p, { row_version: n.row_version + 1, updated_by: 'user-2' })
        window.__fakeTouch('tender_work_position_notes')
      }, [id, patch])

      // 1. Я пишу комментарий, коллега меняет ссылку: его ссылка остаётся, мой комментарий записан.
      const ins = comment(INSULATION, 'ВОР «ОВ»')
      await ins.focus()
      await ins.fill('Цена по КП подрядчика от 01.12, уточнить объём')
      await colleague('wn-1', { url: 'https://colleague.example/new-kp' })
      await ins.press('Enter')
      await page.waitForFunction(() => /уточнить объём/.test(window.__fakeDb.tender_work_position_notes.find((n) => n.id === 'wn-1').comment))
      let wn1 = await note(INSULATION)
      assert.deepEqual([wn1.url, wn1.comment, wn1.row_version], ['https://colleague.example/new-kp', 'Цена по КП подрядчика от 01.12, уточнить объём', 3], 'ссылка коллеги цела, мой текст записан')

      // 2. Я меняю документ (файл → ссылка), коллега пишет комментарий: его комментарий остаётся.
      const seamRow = rowOf(page, SEAM, TWO)
      await seamRow.getByRole('button', { name: /^Изменить документ/ }).click()
      const dialog = page.getByRole('dialog', { name: 'Документ к позиции' })
      await dialog.getByRole('tab', { name: 'Ссылка' }).click()
      await dialog.getByPlaceholder('https://').fill('https://me.example/seam')
      await colleague('wn-2', { comment: 'Коллега: швы по 3 мм' })
      await dialog.getByRole('button', { name: 'Сохранить' }).click()
      await dialog.waitFor({ state: 'detached' })
      const wn2 = await note(SEAM)
      assert.deepEqual([wn2.url, wn2.s3_document_id, wn2.comment, wn2.row_version], ['https://me.example/seam', null, 'Коллега: швы по 3 мм', 3], 'мой документ записан, комментарий коллеги цел')

      // 3. Я очищаю свой комментарий, пока коллега добавил ссылку: строка не удаляется.
      const pnr = comment(COMMISSIONING, 'ВОР «ОВ»')
      await pnr.focus()
      await pnr.fill('Только по договору')
      await pnr.press('Enter')
      await page.waitForFunction(() => window.__fakeDb.tender_work_position_notes.some((n) => n.work_name === 'Пусконаладочные работы'))
      const mine = (await note(COMMISSIONING)).id
      await pnr.focus()
      await pnr.fill('')
      await colleague(mine, { url: 'https://colleague.example/pnr' })
      await pnr.press('Enter')
      await page.waitForFunction((id) => window.__fakeDb.tender_work_position_notes.find((n) => n.id === id)?.comment === null, mine)
      const kept = await note(COMMISSIONING)
      assert.ok(kept, 'строка не удалена')
      assert.deepEqual([kept.comment, kept.url], [null, 'https://colleague.example/pnr'])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('файлы документов спрашиваются один раз: заметка с файлом, которого нет в s3_documents, не вызывает бесконечных запросов', async () => {
    const { page, errors, close } = await open('worksPriced=1&worksMissingDoc=1')
    try {
      await filterButton(page, 'Все (6)').waitFor()
      await settle(page)
      const asked = () => page.evaluate(() => window.__supabaseStats.requests.filter((r) => r.table === 's3_documents' && r.op === 'select' && r.ids?.includes('doc-gone')).length)
      assert.equal(await asked(), 1, 'один запрос за открытие')
      // Дальше панель перерисовывается (ввод цены, комментарий) — файл по-прежнему не спрашивается.
      await enter(priceField(page, CABLE, 'ВОР «ВК»'), '50')
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.some((r) => r.work_name === 'Прокладка кабельной трассы'))
      await page.waitForTimeout(800)
      assert.equal(await asked(), 1)
      // doc-work-1 есть — он тоже запрошен один раз (вместе с doc-gone или отдельно).
      assert.equal(await rowOf(page, SEAM, TWO).getByRole('button', { name: /^Скачать файл документа «КП на герметизацию\.pdf»/ }).count(), 1)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('тело запроса: вставка — row_version: null и без work_price, work_key, unit_key; правка — с прочитанной версией и без work_price; то же у заметок', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-p?tab=anl&sub=works', {
      init: () => {
        window.__bodies = []
        window.__fakeHold = ({ table, op, payload, patch }) => {
          if (['tender_work_rates', 'tender_work_position_notes'].includes(table) && ['insert', 'update'].includes(op)) {
            for (const r of payload || [patch]) window.__bodies.push({ table, op, keys: Object.keys(r), row_version: 'row_version' in r ? r.row_version : '__нет__' })
          }
          return {}
        }
      },
    })
    try {
      await filterButton(page, 'Все (6)').waitFor()
      const bodies = (table) => page.evaluate((t) => window.__bodies.filter((b) => b.table === t), table)
      const forbidden = ['work_price', 'work_price_exact', 'work_total', 'work_key', 'unit_key', 'id']
      await enter(priceField(page, INSULATION, 'ВОР «ОВ»'), '100')
      await page.waitForFunction(() => window.__bodies.length === 1)
      let [ins] = await bodies('tender_work_rates')
      assert.equal(ins.op, 'insert')
      assert.ok(ins.keys.includes('row_version'), 'ключ row_version в теле есть')
      assert.equal(ins.row_version, null, 'и он null — «новая позиция» (пропущенный ключ база читает как версию 1)')
      assert.deepEqual(forbidden.filter((k) => ins.keys.includes(k)), [], 'цену, ключи и id клиент не шлёт')
      assert.deepEqual(ins.keys.filter((k) => !['row_version', 'tender_id', 'estimate_name', 'work_name', 'unit', 'price_input', 'input_value', 'volume_at_input'].includes(k)), [])
      await enter(priceField(page, INSULATION, 'ВОР «ОВ»'), '120')
      await page.waitForFunction(() => window.__bodies.length === 2)
      const upd = (await bodies('tender_work_rates')).at(-1)
      assert.equal(upd.op, 'update')
      assert.equal(upd.row_version, 1, 'правка несёт прочитанную версию')
      assert.deepEqual(forbidden.filter((k) => upd.keys.includes(k)), [])
      assert.deepEqual([...upd.keys].sort(), ['input_value', 'price_input', 'row_version', 'volume_at_input'])
      // Заметка: новая — row_version: null, существующая — прочитанная версия.
      const field = page.getByLabel(`Комментарий: ${lab(INSULATION)} (ВОР «ОВ»)`, { exact: true })
      await field.focus()
      await field.fill('Цена по КП')
      await field.press('Enter')
      await page.waitForFunction(() => window.__fakeDb.tender_work_position_notes.length === 1)
      await field.focus()
      await field.fill('Цена по КП, ред. 2')
      await field.press('Enter')
      await page.waitForFunction(() => window.__fakeDb.tender_work_position_notes[0].row_version === 2)
      const [ni, nu] = await bodies('tender_work_position_notes')
      assert.deepEqual([ni.op, ni.row_version, nu.op, nu.row_version], ['insert', null, 'update', 1])
      assert.deepEqual(forbidden.filter((k) => [...ni.keys, ...nu.keys].includes(k)), [])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('чужие правки видны без перезагрузки: возврат на «Работы» и на вкладку браузера после минуты перечитывает цены, быстрый возврат — нет; ввод и ошибки в строках целы', async () => {
    const { page, errors, close } = await open('worksPriced=1', '/tenders/tender-p?tab=anl&sub=works', {
      init: () => {
        window.__deny = true
        window.__fakeHold = ({ table, op }) => (window.__deny && table === 'tender_work_rates' && ['insert', 'update'].includes(op)
          ? { error: { code: '42501', message: 'new row violates row-level security policy' } } : {})
      },
    })
    try {
      await filterButton(page, 'Все (6)').waitFor()
      const reads = () => selects(page, 'tender_work_rates').then((l) => l.length)
      const value = (name, vor) => priceField(page, name, vor).inputValue().then(plain)
      // Мой незаписанный ввод — строка в ошибке (записи запрещены).
      await enter(priceField(page, CABLE, 'ВОР «ВК»'), '777')
      await rowOf(page, CABLE, 'ВОР «ВК»').getByRole('button', { name: /^Не сохранено.*Повторить$/ }).waitFor()
      await page.evaluate(() => { window.__deny = false })
      assert.equal(await reads(), 1)
      // Коллега поменял цену утепления в другом окне.
      const colleague = (price) => page.evaluate((p) => {
        const r = window.__fakeDb.tender_work_rates.find((x) => x.id === 'wr-1')
        Object.assign(r, { input_value: p, work_price: p, work_price_exact: p, work_total: Math.round(p * 42 * 100) / 100, row_version: r.row_version + 1, updated_by: 'user-2' })
        window.__fakeTouch('tender_work_rates')
      }, price)
      await colleague(1300)
      assert.equal(await value(INSULATION, 'ВОР «ОВ»'), '1190,48', 'пока страница не перечитала — прежняя')
      // Быстрый возврат (меньше минуты) выборок не делает: прежняя цена остаётся.
      await subTab(page, 'План затрат').click()
      await subTab(page, 'Работы').click()
      await page.waitForTimeout(400)
      assert.equal(await reads(), 1, 'быстрый возврат — без выборок')
      assert.equal(await value(INSULATION, 'ВОР «ОВ»'), '1190,48')
      // Вернулись после перерыва больше минуты — новая цена видна.
      await subTab(page, 'План затрат').click()
      await later(page)
      await subTab(page, 'Работы').click()
      await page.waitForFunction((l) => document.querySelector(`[aria-label="${l}"]`).value.replace(/\s/g, '') === '1300,00', price(INSULATION, 'ВОР «ОВ»'))
      assert.equal(await reads(), 2)
      assert.equal(await value(CABLE, 'ВОР «ВК»'), '777,00', 'мой ввод цел')
      await rowOf(page, CABLE, 'ВОР «ВК»').getByRole('button', { name: /^Не сохранено.*Повторить$/ }).waitFor()
      // Вернулись на вкладку браузера: меньше минуты — не перечитываем, больше — перечитываем.
      await colleague(1400)
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      await page.waitForTimeout(400)
      assert.equal(await reads(), 2, 'прошло меньше минуты')
      await later(page)
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      await page.waitForFunction((l) => document.querySelector(`[aria-label="${l}"]`).value.replace(/\s/g, '') === '1400,00', price(INSULATION, 'ВОР «ОВ»'))
      assert.equal(await reads(), 3)
      assert.equal(await value(CABLE, 'ВОР «ВК»'), '777,00')
      // Повтор после перечитывания — записывает мой ввод.
      await rowOf(page, CABLE, 'ВОР «ВК»').getByRole('button', { name: /^Не сохранено.*Повторить$/ }).click()
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.some((r) => r.work_name === 'Прокладка кабельной трассы' && r.work_price === 777))
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('удаление файла из окна «Документ»: подтверждение с числом работ, у заметок поле обнулилось, ставшие пустыми удалены; сбой записи заметки после загрузки — загруженный файл удалён', async () => {
    const { page, errors, dialogs, close } = await open('worksPriced=1', '/tenders/tender-p?tab=anl&sub=works', {
      init: () => {
        window.__denyNotes = false
        window.__fakeHold = ({ table, op }) => (window.__denyNotes && table === 'tender_work_position_notes' && ['insert', 'update'].includes(op)
          ? { error: { code: '42501', message: 'new row violates row-level security policy' } } : {})
      },
    })
    try {
      await filterButton(page, 'Все (6)').waitFor()
      const dialog = page.getByRole('dialog', { name: 'Документ к позиции' })
      const files = () => rows(page, 's3_documents').then((l) => l.filter((d) => d.doc_category === 'work_doc').map((d) => d.file_name))
      const comment = (name, vor) => page.getByLabel(`Комментарий: ${lab(name)} (${vor})`, { exact: true })
      // У герметизации — комментарий, чтобы после удаления файла её строка осталась; тот же файл — документ ещё и у пусконаладки.
      await comment(SEAM, TWO).fill('Швы по 3 мм')
      await comment(SEAM, TWO).press('Enter')
      await page.waitForFunction(() => window.__fakeDb.tender_work_position_notes.find((n) => n.id === 'wn-2').comment === 'Швы по 3 мм')
      const pnrRow = rowOf(page, COMMISSIONING, 'ВОР «ОВ»')
      await pnrRow.getByRole('button', { name: /^Прикрепить документ/ }).click()
      await dialog.getByRole('tab', { name: 'Файл' }).click()
      await dialog.getByText('КП на герметизацию.pdf').click()
      await dialog.getByRole('button', { name: 'Сохранить' }).click()
      await dialog.waitFor({ state: 'detached' })
      await page.waitForFunction(() => window.__fakeDb.tender_work_position_notes.filter((n) => n.s3_document_id === 'doc-work-1').length === 2)

      // Удаление: подтверждение — у скольких работ файл, после — заметки пересчитаны.
      await pnrRow.getByRole('button', { name: /^Изменить документ/ }).click()
      await dialog.getByRole('tab', { name: 'Файл' }).click()
      await dialog.getByRole('button', { name: 'Удалить файл «КП на герметизацию.pdf»' }).click()
      await page.waitForFunction(() => !window.__fakeDb.s3_documents.some((d) => d.id === 'doc-work-1'))
      assert.match(dialogs.at(-1), /Удалить файл «КП на герметизацию\.pdf»\?[\s\S]*Он документ у работ: 2/)
      assert.equal(await page.evaluate(() => 'tenders/tender-p/work-doc-1.pdf' in (window.__fakeFiles || {})), false, 'объект удалён и из хранилища')
      await dialog.getByText('Файлов документов к работам у тендера пока нет.').waitFor()
      await page.keyboard.press('Escape')
      const notes = await rows(page, 'tender_work_position_notes')
      const seam = notes.find((n) => n.id === 'wn-2')
      assert.deepEqual([seam.s3_document_id, seam.comment], [null, 'Швы по 3 мм'], 'комментарий остался, файла нет')
      assert.equal(notes.some((n) => n.work_name === COMMISSIONING), false, 'заметка только с файлом ушла вместе с ним')
      await pnrRow.getByRole('button', { name: /^Прикрепить документ/ }).waitFor()
      await rowOf(page, SEAM, TWO).getByRole('button', { name: /^Прикрепить документ/ }).waitFor()

      // Загрузили файл, запись заметки отказала — файл не остаётся в хранилище и в списке «уже загруженных».
      await page.evaluate(() => { window.__denyNotes = true })
      await pnrRow.getByRole('button', { name: /^Прикрепить документ/ }).click()
      await dialog.getByRole('tab', { name: 'Файл' }).click()
      await dialog.locator('input[type="file"]').setInputFiles({ name: 'Сирота.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 x') })
      await dialog.getByText(/Нет права менять цены работ/).waitFor()
      assert.equal(await page.evaluate(() => window.__fakeUploads.length), 1, 'файл загружали')
      await page.waitForFunction(() => !window.__fakeDb.s3_documents.some((d) => d.file_name === 'Сирота.pdf'))
      assert.deepEqual(await files(), [])
      assert.equal(await page.evaluate(() => Object.keys(window.__fakeFiles || {}).some((k) => /Сирота/.test(k))), false)
      await dialog.getByText('Файлов документов к работам у тендера пока нет.').waitFor({ timeout: 5000 }).catch(() => {})
      assert.equal(await dialog.getByText('Сирота.pdf').count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('то же число другим способом ввода записывается: сумма 1000 при объёме 7, затем цена 142,86 — способ «цена», сумма 1000,02', async () => {
    const { page, errors, close } = await open()
    try {
      await filterButton(page, 'Все (6)').waitFor()
      await enter(sumField(page, SEAM, TWO), '1000')
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.filter((r) => r.work_name === 'Герметизация швов').length === 2)
      await page.waitForFunction((l) => document.querySelector(`[aria-label="${l}"]`).value === '142,86', price(SEAM, TWO))
      // Цена 142,86 уже показана — но введена она теперь как цена, а не как сумма. Как у человека: стёр число и набрал снова (поле с тем же
      // значением на «ввод» не отвечает — onChange у React не срабатывает).
      const typeAgain = async (field, value) => {
        await field.focus()
        await page.waitForTimeout(60)
        await field.fill(value.includes(',') ? `${value}0` : `${value},00`) // см. enterAgain: то же значение с лишним нулём
        await field.press('Enter')
      }
      await typeAgain(priceField(page, SEAM, TWO), '142,86')
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.filter((r) => r.work_name === 'Герметизация швов').every((r) => r.price_input === 'unit'))
      const seam = (await rates(page)).filter((r) => r.work_name === SEAM)
      assert.deepEqual(seam.map((r) => [r.input_value, r.row_version]), [[142.86, 2], [142.86, 2]])
      assert.equal(Math.round(seam.reduce((acc, r) => acc + r.work_total, 0) * 100), 100002)
      await page.waitForFunction((l) => document.querySelector(`[aria-label="${l}"]`).value.replace(/\s/g, '') === '1000,02', sum(SEAM, TWO))
      // То же число тем же способом — ничего не пишет.
      const before = (await rows(page, 'tender_work_rate_log')).length
      await typeAgain(priceField(page, SEAM, TWO), '142,86')
      await page.waitForTimeout(400)
      assert.equal((await rows(page, 'tender_work_rate_log')).length, before)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Вернуть» в собранной строке — только в ВОР записи журнала, способом и значением записи', async () => {
    const { page, errors, close } = await open()
    try {
      await filterButton(page, 'Все (6)').waitFor()
      await enter(priceField(page, SLOPE, TWO), '100') // обоим ВОР
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.length === 2)
      await page.getByRole('button', { name: 'По ВОРам' }).click()
      await enter(priceField(page, SLOPE, 'ВОР «ВК»'), '120')
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.some((r) => r.estimate_name === 'ВК' && r.work_price === 120))
      await enter(sumField(page, 'Монтаж откосов, м2', 'ВОР «ОВ»'), '1500') // сумма: 150 за единицу при объёме 10
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.some((r) => r.estimate_name === 'ОВ' && r.work_price === 150))
      await page.getByRole('button', { name: 'Собранные' }).click()
      await rowOf(page, SLOPE, TWO).getByRole('button', { name: `История цены: ${lab(SLOPE)}` }).click()
      const dialog = page.getByRole('dialog', { name: 'История цены' })
      await dialog.locator('.sp-history > li').nth(3).waitFor()
      assert.equal(await dialog.locator('.sp-history > li').count(), 4, 'журнал обоих ВОР, у записи — подпись ВОР')
      await dialog.getByText('ВОР «ОВ»').first().waitFor()
      // Запись ОВ «цена 100» (первая вставка): возвращается только в ОВ и ценой 100; ВК остаётся 120.
      const ovInsert = dialog.locator('.sp-history > li', { hasText: 'ВОР «ОВ»' }).filter({ hasText: /^.*Цена 100,00 ₽ за ед\./ })
      await ovInsert.getByRole('button', { name: /^Вернуть цену 100,00 ₽$/ }).click()
      await dialog.waitFor({ state: 'detached' })
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.find((r) => r.estimate_name === 'ОВ' && r.unit === 'м2').work_price === 100)
      const [ov, vk] = [await rateOf(page, SLOPE, 'ОВ'), await rateOf(page, SLOPE, 'ВК')]
      assert.deepEqual([ov.price_input, ov.input_value, ov.work_total], ['unit', 100, 1000])
      assert.deepEqual([vk.work_price, vk.row_version], [120, 2], 'ВК не тронут')
      // Запись «сумма 1500»: сумма возвращается суммой (ОВ).
      await rowOf(page, SLOPE, TWO).getByRole('button', { name: `История цены: ${lab(SLOPE)}` }).click()
      await dialog.locator('.sp-history > li', { hasText: /сумма 1\s?500,00 ₽ · итоговая сумма/ }).getByRole('button', { name: /^Вернуть сумму 1\s?500,00 ₽$/ }).click()
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.find((r) => r.estimate_name === 'ОВ' && r.unit === 'м2').price_input === 'total')
      const ov2 = await rateOf(page, SLOPE, 'ОВ')
      assert.deepEqual([ov2.price_input, ov2.input_value, ov2.work_price], ['total', 1500, 150])
      assert.equal((await rateOf(page, SLOPE, 'ВК')).work_price, 120)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('журнал без строки цены: после удаления цены значок остаётся и записи читаются по ВОРу с отбором по позиции; конфликт с удалённой строкой — значок открывает журнал', async () => {
    const { page, errors, close } = await open('worksPriced=1')
    try {
      await filterButton(page, 'Все (6)').waitFor()
      const historyButton = (name, vor) => rowOf(page, name, vor).getByRole('button', { name: `История цены: ${lab(name)}` })
      // Цену удалили: строки цены нет, журнал (вставка, правка, удаление) — по тендеру и ВОРам, отбор по ключу — на клиенте.
      await enter(priceField(page, INSULATION, 'ВОР «ОВ»'), '')
      await page.waitForFunction(() => !window.__fakeDb.tender_work_rates.some((r) => r.id === 'wr-1'))
      await historyButton(INSULATION, 'ВОР «ОВ»').click()
      const dialog = page.getByRole('dialog', { name: 'История цены' })
      await dialog.locator('.sp-history > li').nth(2).waitFor()
      assert.match(text(await dialog.locator('.sp-history > li').first().innerText()), /Цена удалена \(была 1\s?190,48 ₽ за ед\.\)/)
      assert.equal(await dialog.locator('.sp-history > li').count(), 3)
      assert.ok((await selects(page, 'tender_work_rate_log')).length >= 1)
      // Вернуть удалённую: цена записывается заново (новая строка).
      await dialog.getByRole('button', { name: /^Вернуть цену 1\s?190,48 ₽$/ }).first().click()
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.some((r) => r.work_name === 'Устройство утепления стен' && r.work_price === 1190.48))
      assert.equal((await rates(page)).filter((r) => r.work_name === INSULATION).length, 1)
      // Коллега удалил строку цены, пока я вводил: окно «Цену удалил другой пользователь», значок журнала работает.
      await page.evaluate(() => {
        const r = window.__fakeDb.tender_work_rates.find((x) => x.work_name === 'Устройство утепления стен')
        window.__fakeDb.tender_work_rates = window.__fakeDb.tender_work_rates.filter((x) => x !== r)
        window.__fakeDb.tender_work_rate_log.push({ id: 900, tender_id: 'tender-p', rate_id: r.id, op: 'delete', estimate_name: 'ОВ', work_name: r.work_name, unit: r.unit, old_price: r.work_price,
          new_price: null, old_total: null, new_total: null, old_input: 'unit', new_input: null, changed_by_name: 'Коллега', changed_at: new Date().toISOString() })
        window.__fakeTouch('tender_work_rates')
      })
      await enter(priceField(page, INSULATION, 'ВОР «ОВ»'), '1400')
      const alert = page.getByRole('alertdialog', { name: 'Цену уже изменили' })
      await alert.getByText('Цену этой позиции удалил другой пользователь.').waitFor()
      await page.keyboard.press('Escape')
      await historyButton(INSULATION, 'ВОР «ОВ»').click()
      await dialog.getByText('Коллега').first().waitFor()
      assert.ok(await dialog.locator('.sp-history > li').count() >= 4)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('частичная запись собранной строки: «Записано в 1 из 2 ВОР», «Вернуть записанные» — к прежним значениям (новая цена удаляется, прежняя возвращается)', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-p?tab=anl&sub=works', {
      init: () => {
        window.__denyVor = null
        window.__fakeHold = ({ table, op, payload, filters }) => {
          if (table !== 'tender_work_rates' || !window.__denyVor) return {}
          const hits = op === 'insert' ? (payload || []).some((r) => r.estimate_name === window.__denyVor)
            : op === 'update' ? filters.some((f) => f.col === 'id' && String(f.val) === window.__denyId) : false
          return hits ? { error: { code: '42501', message: 'new row violates row-level security policy' } } : {}
        }
      },
    })
    try {
      await filterButton(page, 'Все (6)').waitFor()
      const row = rowOf(page, SLOPE, TWO)
      const partial = row.locator('[data-wp-partial]')
      // Новая цена: ОВ записался, ВК — отказ. «Вернуть записанные» удаляет то, что записали.
      await page.evaluate(() => { window.__denyVor = 'ВК' })
      await enter(priceField(page, SLOPE, TWO), '100')
      await partial.getByText('Записано в 1 из 2 ВОР').waitFor()
      assert.deepEqual((await rates(page)).map((r) => r.estimate_name), ['ОВ'])
      await partial.getByRole('button', { name: 'Вернуть записанные' }).click()
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.length === 0)
      await partial.waitFor({ state: 'detached' })

      // Есть прежние цены: обе по 100; ввод 150 — ОВ записался, ВК отказал; откат возвращает ОВ к 100 (версии растут: 1 → 2 → 3).
      await page.evaluate(() => { window.__denyVor = null })
      await enterAgain(priceField(page, SLOPE, TWO), '100') // ВК ещё показывает 100 из прежнего ввода (ошибка), ОВ — без цены
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.length === 2)
      await page.evaluate(() => { window.__denyVor = 'ВК'; window.__denyId = window.__fakeDb.tender_work_rates.find((r) => r.estimate_name === 'ВК').id })
      await enter(priceField(page, SLOPE, TWO), '150')
      await partial.getByText('Записано в 1 из 2 ВОР').waitFor()
      assert.deepEqual((await rates(page)).map((r) => [r.estimate_name, r.work_price]).sort(), [['ВК', 100], ['ОВ', 150]])
      await partial.getByRole('button', { name: 'Вернуть записанные' }).click()
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.find((r) => r.estimate_name === 'ОВ').work_price === 100)
      const ov = await rateOf(page, SLOPE, 'ОВ')
      assert.deepEqual([ov.work_price, ov.row_version], [100, 3])
      await partial.waitFor({ state: 'detached' })
      assert.equal((await rateOf(page, SLOPE, 'ВК')).row_version, 1, 'у ВК ничего не менялось')
      // Отказ снят: новый ввод проходит у обоих ВОР, сообщения о частичной записи нет.
      await page.evaluate(() => { window.__denyVor = null })
      await enter(priceField(page, SLOPE, TWO), '120')
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.every((r) => r.work_price === 120))
      assert.equal(await partial.count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  // ── Судейство (г), раунд 2 ────────────────────────────────────────────────────────────────────────

  it('комментарий коллеги, который страница успела перечитать, пока ячейка в фокусе, не затирается без конфликта версий: в базе оба текста', async () => {
    const { page, errors, close } = await open('worksPriced=1')
    try {
      await filterButton(page, 'Все (6)').waitFor()
      const field = page.getByLabel(`Комментарий: ${lab(INSULATION)} (ВОР «ОВ»)`, { exact: true })
      const reads = () => selects(page, 'tender_work_position_notes').then((l) => l.length)
      await field.focus() // seen = «Цена по КП подрядчика от 01.12»
      await page.evaluate(() => {
        const n = window.__fakeDb.tender_work_position_notes.find((x) => x.id === 'wn-1')
        Object.assign(n, { comment: 'Коллега: цена устарела', row_version: 2, updated_by: 'user-2' })
        window.__fakeTouch('tender_work_position_notes')
        window.__timeShift = 61000
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await page.waitForFunction(() => window.__supabaseStats.requests.filter((r) => r.table === 'tender_work_position_notes' && r.op === 'select').length === 2)
      await settle(page)
      assert.equal(await reads(), 2, 'заметки перечитаны, пока ячейка в фокусе')
      // Страница уже знает версию 2 — запись идёт без конфликта версий, но текст коллеги не затирается.
      await field.fill('Цена по КП подрядчика от 01.12. Уточнить объём')
      await field.press('Enter')
      await page.waitForFunction(() => /Уточнить объём/.test(window.__fakeDb.tender_work_position_notes.find((n) => n.id === 'wn-1').comment))
      const note = (await rows(page, 'tender_work_position_notes')).find((n) => n.id === 'wn-1')
      assert.ok(note.comment.includes('Коллега: цена устарела') && note.comment.includes('Уточнить объём'), note.comment)
      assert.equal(note.row_version, 3, 'одна запись, без повтора после 40001')
      await page.getByText('Коллега изменил комментарий, пока вы писали: сохранены оба текста').waitFor()
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('перечитывание не откатывает собственную запись, закончившуюся, пока шло чтение (снимок старше): цена и комментарий остаются, следующая правка — без окна конфликта', async () => {
    const { page, errors, close } = await open('worksPriced=1', '/tenders/tender-p?tab=anl&sub=works', {
      init: () => {
        window.__holdReads = false
        window.__readsReleased = false
        // Чтение отвечает снимком на момент запроса, но ответ ждёт сигнала теста (обещание): запись успевает пройти раньше ответа без пауз.
        window.__readGate = new Promise((resolve) => { window.__openGate = resolve }).then(() => { window.__readsReleased = true })
        window.__fakeHold = ({ table, op }) => (window.__holdReads && op === 'select' && ['tender_work_rates', 'tender_work_position_notes'].includes(table) ? { stale: true, wait: window.__readGate } : {})
      },
    })
    try {
      await filterButton(page, 'Все (6)').waitFor()
      const value = (name, vor) => priceField(page, name, vor).inputValue().then((v) => Number(plain(v).replace(',', '.'))) // поле в фокусе показывает «1200» без «,00»
      await page.evaluate(() => { window.__holdReads = true })
      await subTab(page, 'План затрат').click()
      await later(page)
      await subTab(page, 'Работы').click()
      await page.waitForFunction(() => window.__supabaseStats.requests.filter((r) => r.table === 'tender_work_rates' && r.op === 'select').length === 2)
      // Пока снимок в пути: меняю цену утепления, пишу новую цену кабеля (новая строка) и комментарий пусконаладке (новая заметка).
      await enter(priceField(page, INSULATION, 'ВОР «ОВ»'), '1200')
      await enter(priceField(page, CABLE, 'ВОР «ВК»'), '70')
      const comment = page.getByLabel(`Комментарий: ${lab(COMMISSIONING)} (ВОР «ОВ»)`, { exact: true })
      await comment.focus()
      await comment.fill('Новая заметка')
      await comment.press('Enter')
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.some((r) => r.work_name === 'Прокладка кабельной трассы')
        && window.__fakeDb.tender_work_position_notes.some((n) => n.work_name === 'Пусконаладочные работы'))
      // На момент записей снимок ещё не вернулся: чтение держится, пока тест не даст сигнал.
      assert.equal(await page.evaluate(() => window.__readsReleased), false, 'ответ чтения не вернулся к моменту записей')
      assert.ok(await page.evaluate(() => window.__supabaseStats.active) > 0, 'чтение в пути')
      await page.evaluate(() => { window.__holdReads = false; window.__openGate() })
      await page.waitForFunction(() => window.__readsReleased)
      await settle(page) // снимок (старше записей) вернулся и слит
      assert.equal(await value(INSULATION, 'ВОР «ОВ»'), 1200, 'запись новее снимка: цена не откатилась')
      assert.equal(await value(CABLE, 'ВОР «ВК»'), 70, 'строка, созданная после старта чтения, не пропала')
      assert.equal(await comment.inputValue(), 'Новая заметка', 'новая заметка не пропала')
      // Следующая правка — без ложного окна «изменил другой пользователь».
      await page.getByLabel('Поиск по наименованию работы').click() // фокус после Enter в соседней строке уходит из цены утепления
      await enter(priceField(page, INSULATION, 'ВОР «ОВ»'), '1250')
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.find((r) => r.id === 'wr-1').work_price === 1250)
      assert.equal(await page.getByRole('alertdialog').count(), 0)
      assert.equal((await rates(page)).find((r) => r.id === 'wr-1').row_version, 3)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Записано в k из n ВОР»: исчезает после успешного «Повторить», «Отменить ввод» и нового ввода в строку; «Вернуть записанные» не трогает ВОР, который правили позже', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-p?tab=anl&sub=works', {
      init: () => {
        window.__denyVor = null // отказ вставки новой цены этого ВОР
        window.__denyIds = [] // отказ правки этих строк цен
        window.__fakeHold = ({ table, op, payload, filters }) => {
          if (table !== 'tender_work_rates') return {}
          const hit = (op === 'insert' && window.__denyVor && (payload || []).some((r) => r.estimate_name === window.__denyVor))
            || (op === 'update' && filters.some((f) => f.col === 'id' && window.__denyIds.includes(String(f.val))))
          return hit ? { error: { code: '42501', message: 'new row violates row-level security policy' } } : {}
        }
      },
    })
    try {
      await filterButton(page, 'Все (6)').waitFor()
      const row = rowOf(page, SLOPE, TWO)
      const partial = row.locator('[data-wp-partial]')
      const denyInsert = (vor) => page.evaluate((v) => { window.__denyVor = v }, vor)
      const denyUpdate = () => page.evaluate(() => { window.__denyIds = window.__fakeDb.tender_work_rates.filter((r) => r.estimate_name === 'ВК').map((r) => r.id) })
      // 1. Новая цена: ОВ записался, ВК — отказ. «Повторить» (успех) снимает сообщение, и оно не возвращается.
      await denyInsert('ВК')
      await enter(priceField(page, SLOPE, TWO), '100')
      await partial.getByText('Записано в 1 из 2 ВОР').waitFor()
      await denyInsert(null)
      await row.getByRole('button', { name: /Повторить$/ }).click()
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.length === 2)
      await partial.waitFor({ state: 'detached' })
      await enter(priceField(page, SLOPE, TWO), '110')
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.every((r) => r.work_price === 110))
      assert.equal(await partial.count(), 0, 'новый ввод — сообщения нет')

      // 2. «Отменить ввод» снимает сообщение (записанное остаётся).
      await denyUpdate()
      await enter(priceField(page, SLOPE, TWO), '120')
      await partial.getByText('Записано в 1 из 2 ВОР').waitFor()
      await row.getByRole('button', { name: 'Отменить ввод' }).click()
      await partial.waitFor({ state: 'detached' })
      assert.deepEqual((await rates(page)).map((r) => [r.estimate_name, r.work_price]).sort(), [['ВК', 110], ['ОВ', 120]])

      // 3. Записанное правили позже (по ВОРам): «Вернуть записанные» этот ВОР не трогает и говорит об этом; сообщение снимается.
      await enter(priceField(page, SLOPE, TWO), '130') // ОВ — 130, ВК — отказ
      await partial.getByText('Записано в 1 из 2 ВОР').waitFor()
      await page.getByRole('button', { name: 'По ВОРам' }).click()
      await enter(priceField(page, 'Монтаж откосов, м2', 'ВОР «ОВ»'), '135') // позднейшая правка ОВ
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.find((r) => r.estimate_name === 'ОВ').work_price === 135)
      await page.getByRole('button', { name: 'Собранные' }).click()
      await partial.getByRole('button', { name: 'Вернуть записанные' }).click()
      await page.getByText(/Не возвращено: цена ВОР «ОВ» изменена позже/).waitFor()
      assert.equal((await rateOf(page, SLOPE, 'ОВ')).work_price, 135, 'позднейший ввод цел')
      await partial.waitFor({ state: 'detached' })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('журнал: история позиции видна полностью, даже когда чужих записей тех же ВОР больше 5000; запросов на открытие — два; после «Вернуть удалённую» — все записи прежней и новой строки; значок у каждой строки', async () => {
    const { page, errors, close } = await open('worksPriced=1')
    try {
      await filterButton(page, 'Все (6)').waitFor()
      assert.equal(await page.getByRole('button', { name: /^История цены:/ }).count(), 6, 'значок журнала — у каждой строки')
      // Чужие записи журнала по тем же ВОР: 5200 штук (другая работа) — позиции утепления они не нужны и глубже 10 страниц по 500.
      await page.evaluate(() => {
        for (let i = 0; i < 5200; i++) {
          window.__fakeDb.tender_work_rate_log.push({ id: 1000 + i, tender_id: 'tender-p', rate_id: 'wr-2', op: 'update', estimate_name: 'ОВ', work_name: 'Герметизация швов', unit: 'м',
            old_price: 1, new_price: 2, old_total: null, new_total: null, old_input: 'unit', new_input: 'unit', input_value: 2, changed_by_name: 'Тест', changed_at: '2026-12-02T09:00:00Z' })
        }
      })
      const history = (name, vor) => rowOf(page, name, vor).getByRole('button', { name: `История цены: ${lab(name)}` })
      const dialog = page.getByRole('dialog', { name: 'История цены' })
      const before = (await selects(page, 'tender_work_rate_log')).length
      await history(INSULATION, 'ВОР «ОВ»').click()
      await dialog.locator('.sp-history > li').nth(1).waitFor()
      assert.equal(await dialog.locator('.sp-history > li').count(), 2, 'обе записи утепления, чужие не примешаны')
      assert.equal((await selects(page, 'tender_work_rate_log')).length - before, 2, 'точное чтение по rate_id и узкое по написанию — без перебора журнала ВОР')
      await page.keyboard.press('Escape')
      // Цену удалили и вернули: новая строка цены, а журнал — вся история позиции (прежняя строка + новая), без повторов.
      await enter(priceField(page, INSULATION, 'ВОР «ОВ»'), '')
      await page.waitForFunction(() => !window.__fakeDb.tender_work_rates.some((r) => r.id === 'wr-1'))
      await history(INSULATION, 'ВОР «ОВ»').click()
      await dialog.locator('.sp-history > li').nth(2).waitFor()
      await dialog.getByRole('button', { name: /^Вернуть цену 1\s?190,48 ₽$/ }).first().click()
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.some((r) => r.work_name === 'Устройство утепления стен'))
      await history(INSULATION, 'ВОР «ОВ»').click()
      await dialog.locator('.sp-history > li').nth(3).waitFor()
      assert.equal(await dialog.locator('.sp-history > li').count(), 4, 'вставка, правка и удаление прежней строки + вставка новой, каждая по разу')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('отказ первой загрузки не залипает: возврат на подвкладку перечитывает данные и показывает таблицу', async () => {
    const { page, errors, close } = await open('worksPriced=1', '/tenders/tender-p?tab=anl&sub=works', {
      ready: '.sp-error-text',
      init: () => { window.__fakeErrors = { tender_work_rates: { message: 'Failed to fetch' }, tender_work_position_notes: { message: 'Failed to fetch' } } },
    })
    try {
      assert.equal(await page.locator('[data-wp-table]').count(), 0)
      await page.evaluate(() => { window.__fakeErrors = {} })
      await subTab(page, 'План затрат').click()
      await subTab(page, 'Работы').click()
      await page.locator('[data-wp-table]').waitFor()
      await filterButton(page, 'Все (6)').waitFor()
      assert.equal(await page.locator('.sp-error-text').count(), 0)
      assert.equal(await priceField(page, INSULATION, 'ВОР «ОВ»').inputValue().then(plain), '1190,48', 'цены загружены')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Сохранить» после частичного сбоя нескольких строк: файл загружен один раз, повтор привязывает его же к оставшимся', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-p?tab=anl&sub=works', {
      init: () => {
        window.__denyName = null
        window.__fakeHold = ({ table, op, payload }) => (table === 'tender_work_position_notes' && window.__denyName && op === 'insert' && (payload || []).some((r) => r.work_name === window.__denyName)
          ? { error: { code: '42501', message: 'new row violates row-level security policy' } } : {})
      },
    })
    try {
      await filterButton(page, 'Все (6)').waitFor()
      await page.evaluate((n) => { window.__denyName = n }, CABLE)
      for (const name of [SLOPE, SEAM, CABLE]) await page.getByLabel(`Отметить: ${lab(name)} (${name === SLOPE || name === SEAM ? TWO : 'ВОР «ВК»'})`).check()
      await page.getByRole('button', { name: 'Документ', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: /^Документ/ })
      // Файл на диске: при повторном выборе у него то же время изменения (у файла из памяти оно каждый раз новое).
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-file-'))
      const file = path.join(dir, 'Общая смета.pdf')
      fs.writeFileSync(file, '%PDF-1.4 общая')
      await dialog.getByRole('tab', { name: 'Файл' }).click()
      await dialog.locator('input[type="file"]').setInputFiles(file)
      await dialog.getByText(/Прикреплено к 2 из 3, у остальных: Нет права/).waitFor()
      assert.equal(await page.evaluate(() => window.__fakeUploads.length), 1)
      assert.equal((await rows(page, 'tender_work_position_notes')).length, 2, 'у двух позиций документ есть')
      const doc = (await rows(page, 's3_documents')).find((d) => d.file_name === 'Общая смета.pdf')
      assert.ok(doc, 'файл остался: он уже документ у двух позиций')
      // Отказ снят, тот же файл выбран снова: второй загрузки нет, он привязывается к оставшейся позиции.
      await page.evaluate(() => { window.__denyName = null })
      await dialog.locator('input[type="file"]').setInputFiles(file)
      await dialog.waitFor({ state: 'detached' })
      assert.equal(await page.evaluate(() => window.__fakeUploads.length), 1, 'в хранилище — одна загрузка')
      const notes = await rows(page, 'tender_work_position_notes')
      assert.deepEqual(notes.map((n) => n.work_name).sort(), [CABLE, SEAM, SLOPE].sort())
      assert.ok(notes.every((n) => n.s3_document_id === doc.id), 'у всех трёх один файл')
      assert.equal((await rows(page, 's3_documents')).filter((d) => d.file_name === 'Общая смета.pdf').length, 1)
      fs.rmSync(dir, { recursive: true, force: true })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('удаление файла: заметки, ставшие пустыми, убираются одним DELETE по тендеру; дописанную за это время заметку условие не пропускает', async () => {
    const { page, errors, close } = await open('worksPriced=1', '/tenders/tender-p?tab=anl&sub=works', {
      init: () => {
        window.__slowNotesDelete = false
        window.__fakeHold = ({ table, op }) => (window.__slowNotesDelete && table === 'tender_work_position_notes' && op === 'delete' ? { delay: 800 } : {})
      },
    })
    try {
      await filterButton(page, 'Все (6)').waitFor()
      const dialog = page.getByRole('dialog', { name: /^Документ/ })
      // Файл doc-work-1 (сейчас — у герметизации) прикрепляем ещё двум позициям без комментариев.
      for (const [name, vor] of [[CABLE, 'ВОР «ВК»'], [COMMISSIONING, 'ВОР «ОВ»']]) await page.getByLabel(`Отметить: ${lab(name)} (${vor})`).check()
      await page.getByRole('button', { name: 'Документ', exact: true }).click()
      await dialog.getByRole('tab', { name: 'Файл' }).click()
      await dialog.getByText('КП на герметизацию.pdf').click()
      await dialog.getByRole('button', { name: /^Прикрепить к 2$/ }).click()
      await dialog.waitFor({ state: 'detached' })
      await page.waitForFunction(() => window.__fakeDb.tender_work_position_notes.filter((n) => n.s3_document_id === 'doc-work-1').length === 3)
      await page.evaluate(() => { window.__slowNotesDelete = true })
      const deletes = () => page.evaluate(() => window.__supabaseStats.requests.filter((r) => r.table === 'tender_work_position_notes' && r.op === 'delete').length)
      const before = await deletes()
      await rowOf(page, CABLE, 'ВОР «ВК»').getByRole('button', { name: /^Изменить документ/ }).click()
      await dialog.getByRole('tab', { name: 'Файл' }).click()
      await dialog.getByRole('button', { name: 'Удалить файл «КП на герметизацию.pdf»' }).click()
      await page.waitForFunction(() => !window.__fakeDb.s3_documents.some((d) => d.id === 'doc-work-1'))
      // Пока идёт общий DELETE, коллега дописывает комментарий пусконаладке: условие «всё пусто» её не пропустит.
      await page.evaluate(() => {
        const n = window.__fakeDb.tender_work_position_notes.find((x) => x.work_name === 'Пусконаладочные работы')
        Object.assign(n, { comment: 'Дописали', row_version: n.row_version + 1 })
        window.__fakeTouch('tender_work_position_notes')
      })
      await page.waitForFunction(() => !window.__fakeDb.tender_work_position_notes.some((n) => n.work_name === 'Прокладка кабельной трассы'))
      assert.equal((await deletes()) - before, 1, 'один DELETE на все пустые строки')
      const notes = await rows(page, 'tender_work_position_notes')
      assert.deepEqual(notes.find((n) => n.work_name === COMMISSIONING)?.comment, 'Дописали', 'дописанная строка осталась')
      assert.equal(notes.some((n) => n.work_name === SEAM), false, 'и у герметизации заметка была только с файлом')
      assert.equal(notes.some((n) => n.work_name === CABLE), false)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  // ── Судейство (г), раунд 3 ────────────────────────────────────────────────────────────────────────

  it('«Записано в k из n ВОР» снимается, когда отказавшую долю дописали: автоповтор после 503, ввод «По ВОРам», «Повторить»', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-p?tab=anl&sub=works', {
      init: () => {
        window.__denyVor = null
        window.__denyCode = '503'
        window.__fakeHold = ({ table, op, payload }) => (table === 'tender_work_rates' && window.__denyVor && op === 'insert' && (payload || []).some((r) => r.estimate_name === window.__denyVor)
          ? { error: { code: window.__denyCode, message: window.__denyCode === '503' ? 'Service Unavailable' : 'new row violates row-level security policy' } } : {})
      },
    })
    try {
      await filterButton(page, 'Все (6)').waitFor()
      const row = rowOf(page, SLOPE, TWO)
      const partial = row.locator('[data-wp-partial]')
      const deny = (vor, code = '503') => page.evaluate(([v, c]) => { window.__denyVor = v; window.__denyCode = c }, [vor, code])
      // 1. Сбой 503 — автоповтор (через 5 с) дописал ВК: сообщения нет, «Вернуть записанные» откатывать нечего.
      await deny('ВК')
      await enter(priceField(page, SLOPE, TWO), '100')
      await partial.getByText('Записано в 1 из 2 ВОР').waitFor()
      await deny(null)
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.length === 2, null, { timeout: 20000 }) // автоповтор
      await partial.waitFor({ state: 'detached' })
      assert.deepEqual((await rates(page)).map((r) => r.work_price), [100, 100])

      // 2. Отказ (нет права), потом та же доля дописана вводом «По ВОРам»: сообщения нет и в «Собранных».
      await page.evaluate(() => { window.__fakeDb.tender_work_rates.splice(0); window.__fakeTouch('tender_work_rates') })
      await subTab(page, 'План затрат').click()
      await later(page)
      await subTab(page, 'Работы').click()
      await page.waitForFunction((l) => document.querySelector(`[aria-label="${l}"]`).value === '', price(SLOPE, TWO))
      await deny('ВК', '42501')
      await enter(priceField(page, SLOPE, TWO), '100')
      await partial.getByText('Записано в 1 из 2 ВОР').waitFor()
      await deny(null)
      await page.getByRole('button', { name: 'По ВОРам' }).click()
      await enterAgain(priceField(page, SLOPE, 'ВОР «ВК»'), '100')
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.some((r) => r.estimate_name === 'ВК'))
      await page.getByRole('button', { name: 'Собранные' }).click()
      await partial.waitFor({ state: 'detached' })

      // 3. «Повторить» дописывает долю: сообщения нет (то же правило — любая успешная запись доли, в том числе импорт и «Вернуть» из журнала).
      await page.evaluate(() => { window.__fakeDb.tender_work_rates.splice(0); window.__fakeTouch('tender_work_rates') })
      await subTab(page, 'План затрат').click()
      await later(page)
      await subTab(page, 'Работы').click()
      await page.waitForFunction((l) => document.querySelector(`[aria-label="${l}"]`).value === '', price(SLOPE, TWO))
      await deny('ВК', '42501')
      await enter(priceField(page, SLOPE, TWO), '120')
      await partial.getByText('Записано в 1 из 2 ВОР').waitFor()
      await deny(null)
      await row.getByRole('button', { name: /Повторить$/ }).click()
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.length === 2)
      await partial.waitFor({ state: 'detached' })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('очистка комментария, который изменил коллега, не применяется: сообщение «Комментарий изменил коллега — очистка не применена», его текст остаётся', async () => {
    const { page, errors, close } = await open('worksPriced=1')
    try {
      await filterButton(page, 'Все (6)').waitFor()
      const field = page.getByLabel(`Комментарий: ${lab(INSULATION)} (ВОР «ОВ»)`, { exact: true })
      await field.focus() // seen = «Цена по КП подрядчика от 01.12»
      await page.evaluate(() => {
        const n = window.__fakeDb.tender_work_position_notes.find((x) => x.id === 'wn-1')
        Object.assign(n, { comment: 'Коллега: цена устарела', row_version: 2, updated_by: 'user-2' })
        window.__fakeTouch('tender_work_position_notes')
      })
      await field.fill('')
      await field.press('Enter')
      await page.getByText('Комментарий изменил коллега — очистка не применена').waitFor()
      assert.equal(await page.getByText('сохранены оба текста').count(), 0)
      const note = (await rows(page, 'tender_work_position_notes')).find((n) => n.id === 'wn-1')
      assert.equal(note.comment, 'Коллега: цена устарела', 'текст коллеги цел')
      assert.equal(await field.inputValue(), 'Коллега: цена устарела', 'в ячейке — его текст')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('файл документа удалён, пока выбирали (внешний ключ, 23503): понятное сообщение в окне, запись заметки не создана', async () => {
    const { page, errors, close } = await open('worksPriced=1')
    try {
      await filterButton(page, 'Все (6)').waitFor()
      const dialog = page.getByRole('dialog', { name: 'Документ к позиции' })
      await rowOf(page, CABLE, 'ВОР «ВК»').getByRole('button', { name: /^Прикрепить документ/ }).click()
      await dialog.getByRole('tab', { name: 'Файл' }).click()
      await dialog.getByText('КП на герметизацию.pdf').waitFor()
      // Файл удалил коллега (строка s3_documents и объект), список в окне прежний.
      await page.evaluate(() => { window.__fakeDb.s3_documents = window.__fakeDb.s3_documents.filter((d) => d.id !== 'doc-work-1') })
      await dialog.getByText('КП на герметизацию.pdf').click()
      await dialog.getByRole('button', { name: 'Сохранить' }).click()
      await dialog.getByText('Файл документа удалён — выберите другой файл или загрузите заново.').waitFor()
      assert.equal((await rows(page, 'tender_work_position_notes')).some((n) => n.work_name === CABLE), false)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  // ── Судейство (г), раунд 4 ────────────────────────────────────────────────────────────────────────

  it('журнал открывается у работы с «"», «,», скобками и «\\» в наименовании: список in строится с экранированием, записи прежней строки видны', async () => {
    const { page, errors, close } = await open('worksOddName=1')
    try {
      const odd = 'Устройство гидроизоляции "Техноэласт" (2 слоя), \\ узел'
      await filterButton(page, 'Все (7)').waitFor()
      const dialog = page.getByRole('dialog', { name: 'История цены' })
      // подпись у такого наименования уже с единицей: «…, \\ узел, м2» (lab берёт подпись с запятой как есть)
      await rowOf(page, `${odd}, м2`, 'ВОР «ОВ»').getByRole('button', { name: `История цены: ${odd}, м2` }).click()
      await dialog.locator('.sp-history > li').nth(2).waitFor()
      // Точное чтение даёт запись текущей строки (rate_id), узкое — две записи прежней, удалённой: все три на месте, ошибки нет.
      assert.equal(await dialog.locator('.sp-history > li').count(), 3)
      assert.equal(await dialog.locator('.sp-error-text').count(), 0)
      await dialog.getByText(/Цена удалена \(была 400,00 ₽ за ед\.\)/).waitFor()
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Записано в k из n ВОР» из трёх ВОР: две доли отказали, одна дописана — «2 из 3», «Вернуть записанные» откатывает обе записанные', async () => {
    const { page, errors, close } = await open('worksThree=1', '/tenders/tender-p?tab=anl&sub=works', {
      init: () => {
        window.__denyVors = []
        window.__fakeHold = ({ table, op, payload }) => (table === 'tender_work_rates' && op === 'insert' && (payload || []).some((r) => window.__denyVors.includes(r.estimate_name))
          ? { error: { code: '42501', message: 'new row violates row-level security policy' } } : {})
      },
    })
    try {
      await filterButton(page, 'Все (6)').waitFor()
      const THREE = 'ВОР: 3'
      const row = rowOf(page, SLOPE, THREE)
      const partial = row.locator('[data-wp-partial]')
      const deny = (list) => page.evaluate((l) => { window.__denyVors = l }, list)
      await deny(['ВК', 'ПТ'])
      await enter(priceField(page, SLOPE, THREE), '100') // ВК, ОВ, ПТ: пишется только ОВ
      await partial.getByText('Записано в 1 из 3 ВОР').waitFor()
      assert.deepEqual((await rates(page)).map((r) => r.estimate_name), ['ОВ'])
      // Одну из отказавших долей (ВК) дописали вводом «По ВОРам»: k растёт, сообщение остаётся (ПТ не записана).
      await deny(['ПТ'])
      await page.getByRole('button', { name: 'По ВОРам' }).click()
      await enterAgain(priceField(page, SLOPE, 'ВОР «ВК»'), '100')
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.some((r) => r.estimate_name === 'ВК'))
      await page.getByRole('button', { name: 'Собранные' }).click()
      await partial.getByText('Записано в 2 из 3 ВОР').waitFor()
      // «Вернуть записанные» откатывает обе записанные доли (новые цены удаляются); незаписанная (ПТ) остаётся ошибкой строки.
      await partial.getByRole('button', { name: 'Вернуть записанные' }).click()
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.length === 0)
      await partial.waitFor({ state: 'detached' })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  // ── Перекрёстное судейство ────────────────────────────────────────────────────────────────────────

  it('«Вернуть» удалённую цену возвращает точное значение и способ ввода: импорт 12,345 при объёме 1000 — цена 12,35, сумма 12 345,00', async () => {
    const { page, errors, close } = await open('worksImport=1')
    try {
      await filterButton(page, 'Все (7)').waitFor()
      const NAME = 'Огрунтовка основания, м2'
      assert.equal(await sumField(page, NAME, 'ВОР «ОВ»').inputValue().then(plain), '12345,00')
      // Цену удалили: в журнале запись об удалении с точной ценой (old_price_exact 12,345) и способом «импорт».
      await enter(priceField(page, NAME, 'ВОР «ОВ»'), '')
      await page.waitForFunction(() => !window.__fakeDb.tender_work_rates.some((r) => r.id === 'wr-imp'))
      const del = (await rows(page, 'tender_work_rate_log')).at(-1)
      assert.deepEqual([del.op, del.old_price, del.old_price_exact, del.old_total, del.old_input], ['delete', 12.35, 12.345, 12345, 'import'])
      const dialog = page.getByRole('dialog', { name: 'История цены' })
      await rowOf(page, NAME, 'ВОР «ОВ»').getByRole('button', { name: `История цены: ${NAME}` }).click()
      await dialog.getByText(/Цена удалена \(была 12,35 ₽ за ед\.\)/).waitFor()
      await dialog.getByRole('button', { name: /^Вернуть цену 12,35 ₽$/ }).first().click()
      await page.waitForFunction(() => window.__fakeDb.tender_work_rates.some((r) => r.work_name === 'Огрунтовка основания'))
      const back = (await rates(page)).find((r) => r.work_name === 'Огрунтовка основания')
      assert.deepEqual([back.price_input, back.input_value, back.work_price, back.work_total], ['import', 12.345, 12.35, 12345], 'без округления до копеек: сумма 12 345,00, а не 12 350,00')
      await page.waitForFunction((l) => document.querySelector(`[aria-label="${l}"]`).value.replace(/\s/g, '') === '12345,00', sum(NAME, 'ВОР «ОВ»'))
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })
})
