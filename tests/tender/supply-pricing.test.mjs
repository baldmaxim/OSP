// Расценка материалов снабжением в настоящем браузере на стенде тендеров: данные в памяти
// (tests/tender/ui/seed.js), триггеры базы подменены той же логикой. Одна таблица в двух местах — страница
// снабжения (/tenders/materials/:id/pricing) и подвкладка «Материалы» вкладки «Анализ расценок и ПЗ» карточки тендера.
// Проверяется: цена → сумма и сумма → цена, запись с версией строки, одна строка на позицию (одинаковые позиции всех ВОР сложены,
// цена пишется всем ВОР строки, сумма делится по объёму), автозагрузка позиций из вкладки «ВОР», когда файлов нет, причина, если файл
// ВОР не загрузился (и что она запоминается), сохранение без Enter и постоянная галочка, гонки записи на медленном сервере (Tab через
// «Итого», правка во время записи — без ложного «изменено другим»), окно «изменено другим», только чтение, понятное сообщение без
// миграции; окно «Счета и КП»: позиция и под ней строка счёта, правильная цена не показывается, свежий документ важнее.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium } from 'playwright'
import PizZipNs from 'pizzip'
import * as XLSX from 'xlsx'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import { invoiceJpeg, jpegPdf } from '../supply/lib/scan-pdf.mjs'
import { normName } from '../../src/utils/supplyRateHelpers.js'
import { READER_VERSION } from '../../src/utils/supplyOffers.js'

const launch = browserLaunchOptions()
const PizZip = typeof PizZipNs === 'function' ? PizZipNs : PizZipNs.default
const plain = (s) => String(s ?? '').replace(/\s/g, '')
// Подпись строки: один ВОР — его имя, несколько — «ВОР: N» (как в таблице).
const vorText = (vor) => (vor.startsWith('ВОР:') ? vor : `ВОР «${vor}»`)
const price = (name, vor) => `Цена за единицу: ${name} (${vorText(vor)})`
const sum = (name, vor) => `Сумма: ${name} (${vorText(vor)})`
const commentOf = (name, vor) => `Комментарий: ${name} (${vorText(vor)})`
// Труба есть в обоих ВОР стенда; имя строки — как в первом ВОР таблицы (по алфавиту: «ВК» раньше «ОВ»).
const TRUBA = 'труба медная ∅12.7'
const TWO = 'ВОР: 2'
// Ввод как у человека: фокус (поле подставляет текущее значение и выделяет его в следующем кадре), затем
// набор поверх выделения и Enter.
async function enter(locator, text) {
  await locator.focus()
  await locator.page().waitForTimeout(60)
  await locator.fill(text)
  await locator.press('Enter')
}

describe('Расценка снабжением: таблица', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 300000 }, () => {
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

  // latency — «сетевая» задержка ответа стенда, мс: медленный сервер, на котором видны гонки записи.
  async function open(query = '', route = '/tenders/materials/mat-p/pricing', { latency = 10, context: given = null, init = null } = {}) {
    const context = given || await browser.newContext({ locale: 'ru-RU', viewport: { width: 1400, height: 900 } })
    if (init && !given) await context.addInitScript(init.fn, init.arg)
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    await page.goto(`${stand.url}?route=${route}&items=20&cps=1&tenders=3&latency=${latency}${query}`)
    return { page, context, errors }
  }
  const openPage = async (query = '', opts = {}) => {
    const r = await open(query, undefined, opts)
    await r.page.getByRole('heading', { name: 'Расценка материалов' }).waitFor({ timeout: 120000 })
    // Таблица загрузила позиции и цены (или показала, почему не может) — дальше можно менять «базу».
    await r.page.locator('.sp-table, .sp-banner').first().waitFor({ timeout: 120000 })
    return r
  }
  const pricedCount = (page, n, all) => page.getByRole('button', { name: `Расценены (${n})`, exact: true }).waitFor().then(() => page.getByRole('button', { name: `Все (${all})`, exact: true }).waitFor())
  const vors = (page, text) => page.locator('.sp-vors > summary', { hasText: text })
  const openVors = async (page) => { const d = page.locator('.sp-vors'); if (!(await d.evaluate((el) => el.open))) await d.locator('summary').click(); return d }
  // Таблица расценки в карточке тендера: вкладка-карточка «Анализ расценок и ПЗ» → подвкладка «Материалы».
  const openCardMaterials = async (page, timeout = 120000) => {
    await page.getByRole('tab', { name: /^Анализ расценок/ }).click({ timeout })
    await page.getByRole('tab', { name: /^Материалы/ }).click({ timeout })
  }
  const rowOf = (page, name, vor) => page.locator('.sp-table tbody tr', { has: page.getByLabel(price(name, vor)) })
  const ratesNamed = (page, name) => page.evaluate((n) => window.__fakeDb.tender_vor_supply_rates.filter((r) => r.material_name === n), name)
  const rateOf = (page, name, vor) => page.evaluate(([n, v]) => window.__fakeDb.tender_vor_supply_rates
    .find((r) => r.material_name === n && r.estimate_name === v) || null, [name, vor])

  it('одна строка на позицию: цена — всем ВОР строки, сумма — по объёму; другая ед. изм. — своя строка; «По ВОРам» — своими строками', async () => {
    const { page, context, errors } = await openPage()
    try {
      await vors(page, 'ВОРы тендера: 2').waitFor()
      assert.equal(await page.locator('.sp-section-head').count(), 0, 'шапок ВОР в таблице нет')
      // 6 позиций двух ВОР — 5 строк: труба в обоих ВОР одна.
      await pricedCount(page, 1, 5)
      assert.equal(await page.getByLabel(/^Цена за единицу:/).count(), 5)
      assert.equal(await page.getByRole('button', { name: /Позиции из ВОР|Загрузить позиции/ }).count(), 0)
      const pipeRow = rowOf(page, TRUBA, TWO)
      assert.match(plain(await pipeRow.locator('td[data-label="Объём"]').innerText()), /^1700,?\d*2ВОР$/)
      assert.match(await pipeRow.locator('td[data-label="Объём"]').getAttribute('title'), /ОВ: 1\s?500[\s\S]*ВК: 200|ВК: 200[\s\S]*ОВ: 1\s?500/)

      // Цена в строке — обоим ВОР: у каждого своя строка цены и свой объём, итог строки — их сумма.
      await enter(page.getByLabel(price(TRUBA, TWO)), '412,5')
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.filter((r) => r.material_key === window.__fakeDb.tender_vor_supply_rates.find((x) => x.estimate_name === 'ВК')?.material_key).length === 2)
      const ov = await rateOf(page, 'Труба медная Ø12,7', 'ОВ')
      const vk = await rateOf(page, TRUBA, 'ВК')
      assert.deepEqual([ov.tender_id, ov.price_input, ov.volume_at_input, ov.supply_total], ['tender-p', 'unit', 1500, 618750], 'цена — у основного тендера')
      assert.deepEqual([vk.supply_price, vk.supply_total], [412.5, 82500])
      await page.waitForFunction((l) => /701250,00/.test(document.querySelector(`[aria-label="${l}"]`).value.replace(/\s/g, '')), sum(TRUBA, TWO))

      // Сумма на строку из двух ВОР: цена одна, сумма — по объёму каждого.
      await enter(page.getByLabel(sum(TRUBA, TWO)), '850000')
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.filter((r) => Number(r.supply_price) === 500).length === 2)
      assert.equal((await rateOf(page, 'Труба медная Ø12,7', 'ОВ')).supply_total, 750000)
      assert.equal((await rateOf(page, TRUBA, 'ВК')).supply_total, 100000)

      // Кран в ОВ и ВК в разных единицах — разные строки: цена одного не трогает другой.
      await enter(page.getByLabel(sum('Кран шаровой Ду15', 'ОВ')), '48000')
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.some((r) => r.estimate_name === 'ОВ' && r.material_name === 'Кран шаровой Ду15'))
      assert.equal((await rateOf(page, 'Кран шаровой Ду15', 'ОВ')).supply_price, 1000)
      await page.waitForTimeout(300)
      assert.equal(await rateOf(page, 'Кран шаровой Ду15', 'ВК'), null, 'другая единица — не та же позиция')

      assert.equal(await page.getByLabel(sum('Хомут монтажный', 'ОВ')).isDisabled(), true, 'без объёма сумму не ввести')
      const before = await rateOf(page, 'Изоляция K-Flex 13×15', 'ОВ')
      await enter(page.getByLabel(price('Изоляция K-Flex 13×15', 'ОВ')), '97')
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.find((r) => r.id === 'rate-p-3').supply_price === 97)
      assert.equal((await rateOf(page, 'Изоляция K-Flex 13×15', 'ОВ')).row_version, before.row_version + 1)
      await pricedCount(page, 3, 5)
      assert.match(plain(await page.locator('.sp-table tfoot').innerText()), /Итого1004700,00/) // 850 000 + 48 000 + 106 700

      // Выбора одного ВОР нет. «По ВОРам» — позиции каждого ВОР своими строками, с именем ВОР; цена такой строки — только в её ВОР.
      assert.equal(await page.getByLabel('Показать позиции ВОР', { exact: true }).count(), 0, 'выбора одного ВОР нет')
      await page.getByRole('button', { name: 'Собранные', pressed: true }).waitFor()
      await page.getByRole('button', { name: 'По ВОРам' }).click()
      await page.getByRole('button', { name: 'Все (6)', exact: true }).waitFor()
      const vkPipe = rowOf(page, TRUBA, 'ВК')
      assert.match(plain(await vkPipe.locator('td[data-label="Объём"]').innerText()), /^200$/)
      await vkPipe.getByText('ВОР «ВК»', { exact: true }).waitFor()
      assert.match(plain(await page.getByLabel(sum(TRUBA, 'ВК')).inputValue()), /^100000,00$/)
      await enter(page.getByLabel(price(TRUBA, 'ВК')), '450')
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.some((r) => r.estimate_name === 'ВК' && Number(r.supply_price) === 450))
      await page.waitForTimeout(300)
      assert.equal((await rateOf(page, 'Труба медная Ø12,7', 'ОВ')).supply_price, 500, 'цена другого ВОР не тронута')
      await page.waitForFunction(() => /Итого994700,00/.test(document.querySelector('.sp-table tfoot').innerText.replace(/\s/g, ''))) // 750 000 + 90 000 + 48 000 + 106 700
      // Обратно — одна строка на позицию, и видно, что в ВОР разные цены.
      await page.getByRole('button', { name: 'Собранные' }).click()
      await page.getByRole('button', { name: 'Все (5)', exact: true }).waitFor()
      await rowOf(page, TRUBA, TWO).getByText('в ВОР разные цены', { exact: false }).waitFor()
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('разное написание: уверенность от 90 % — одна строка, вторая запись видна, можно разделить; другая длина — разные строки', async () => {
    const name = 'Кран шаровой полнопроходной DN15 R850X023'
    const other = 'Шаровой кран полнопроходной, резьба ВН/ВН, DN15 R850X023 Giacomini'
    const { page, context, errors } = await openPage('&samePos=1')
    try {
      // Строка — по первому ВОР таблицы («ВК»), вторая запись — подсказкой.
      const row = rowOf(page, other, TWO)
      await row.getByText(`в другом ВОР: «${name}»`).waitFor()
      assert.equal(await page.getByLabel(/^Цена за единицу: Патч-корд/).count(), 2, 'длины 0,3 м и 5 м — разные позиции, хотя текст почти один')
      await enter(page.getByLabel(price(other, TWO)), '1200')
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.filter((r) => Number(r.supply_price) === 1200).length === 2)
      const both = await page.evaluate(() => window.__fakeDb.tender_vor_supply_rates.filter((r) => Number(r.supply_price) === 1200).map((r) => r.estimate_name).sort())
      assert.deepEqual(both, ['ВК', 'ОВ'])

      // Разделили — две строки, и браузер это помнит.
      await row.getByRole('button', { name: `Разделить: ${other}` }).click()
      await page.getByLabel(price(name, 'ОВ')).waitFor()
      await page.getByLabel(price(other, 'ВК')).waitFor()
      await page.reload()
      await page.getByLabel(price(name, 'ОВ')).waitFor({ timeout: 120000 })
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('разные цены одной позиции в ВОР: подсказка и «поставить во все ВОР»; цена только в одном ВОР — то же', async () => {
    const { page, context, errors } = await openPage('&pipeRates=differ')
    try {
      const row = rowOf(page, TRUBA, TWO)
      await row.getByText('в ВОР разные цены', { exact: false }).waitFor()
      // Строка показывает самую свежую цену, итог — сумма по ВОР: 1 500 × 400 + 200 × 450.
      assert.equal(plain(await page.getByLabel(price(TRUBA, TWO)).inputValue()), '400,00')
      assert.equal(plain(await page.getByLabel(sum(TRUBA, TWO)).inputValue()), '690000,00')
      await row.getByRole('button', { name: 'поставить 400,00 во все ВОР' }).click()
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.find((x) => x.id === 'rate-pipe-vk').supply_price === 400)
      await row.getByText('в ВОР разные цены', { exact: false }).waitFor({ state: 'detached' })
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
    const partial = await openPage('&pipeRates=partial')
    try {
      const row = rowOf(partial.page, TRUBA, TWO)
      await row.getByText('цена не во всех ВОР', { exact: false }).waitFor()
      // Такая строка считается нерасценённой: цена есть не во всех ВОР.
      await partial.page.getByRole('button', { name: 'Не расценены (4)', exact: true }).waitFor()
      await row.getByRole('button', { name: 'поставить 400,00 во все ВОР' }).click()
      await partial.page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.some((x) => x.estimate_name === 'ВК' && Number(x.supply_price) === 400))
      await partial.page.getByRole('button', { name: 'Не расценены (3)', exact: true }).waitFor()
      assert.deepEqual(partial.errors, [])
    } finally {
      await partial.context.close()
    }
  })

  it('«Скачать Excel» — всем; «Версии ВОР» и спойлер ВОРов на странице снабжения — только администратору', async () => {
    const admin = await openPage()
    try {
      await admin.page.getByRole('button', { name: 'Скачать Excel' }).waitFor()
      await admin.page.getByRole('button', { name: 'Версии ВОР' }).waitFor()
      await vors(admin.page, 'ВОРы тендера: 2').waitFor()
      assert.deepEqual(admin.errors, [])
    } finally {
      await admin.context.close()
    }
    for (const q of ['&asRole=supply', '&canEdit=0']) {
      const { page, context, errors } = await openPage(q)
      try {
        await page.locator('.sp-table').waitFor()
        assert.equal(await page.getByRole('button', { name: 'Версии ВОР' }).count(), 0, q)
        assert.equal(await page.locator('.sp-vors').count(), 0, `${q}: снабжению — только позиции, без сведений о ВОР`)
        assert.equal(await page.getByLabel('Показать позиции ВОР', { exact: true }).count(), 0, q)
        await page.getByRole('button', { name: 'По ВОРам' }).waitFor()
        // Выгрузка — та же, что у администратора: лист на ВОР, без столбца «Цену поставил».
        const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Скачать Excel' }).click()])
        const wb = XLSX.read(fs.readFileSync(await download.path()), { type: 'buffer' })
        assert.equal(wb.SheetNames.length, 2, q)
        const head = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 })[0]
        assert.ok(head.includes('Наименование') && !head.includes('Цену поставил'), `${q}: ${head}`)
        assert.deepEqual(errors, [])
      } finally {
        await context.close()
      }
    }
  })

  it('выгрузка — по ВОРам, цена собранной позиции стоит во всех её ВОР; зелёный значок — только нерасценённые', async () => {
    // Труба — в ОВ (1 500 м) и ВК (200 м) одной строкой таблицы, цена 400 — только в ОВ.
    const { page, context, errors } = await openPage('&pipeRates=partial')
    const book = async (button) => {
      const [download] = await Promise.all([page.waitForEvent('download'), button.click()])
      const wb = XLSX.read(fs.readFileSync(await download.path()), { type: 'buffer' })
      const sheet = (vor) => {
        const name = wb.SheetNames.find((n) => n.includes(vor))
        return name ? XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1 }) : null
      }
      return { file: download.suggestedFilename(), names: wb.SheetNames, sheet }
    }
    const col = (rows, title) => rows[0].indexOf(title)
    const named = (rows, re) => rows.filter((r) => re.test(String(r[1] || '')))
    try {
      await page.getByRole('button', { name: 'Не расценены (4)', exact: true }).waitFor()
      // Как показана таблица — файлу всё равно: и «По ВОРам», где строка ВК без цены, труба в листе ВК — с ценой ОВ.
      await page.getByRole('button', { name: 'По ВОРам' }).click()
      await page.getByRole('button', { name: 'Все (6)', exact: true }).waitFor()
      const full = await book(page.getByRole('button', { name: 'Скачать Excel' }))
      assert.match(full.file, /^Расценка снабжения_/)
      assert.equal(full.names.length, 2, 'лист на ВОР')
      const [ov, vk] = [full.sheet('ОВ'), full.sheet('ВК')]
      const [cPrice, cTotal] = [col(vk, 'Цена за ед. с доставкой и НДС, ₽'), col(vk, 'Итого с НДС, ₽')]
      assert.equal(ov.length, 1 + 4 + 1, 'ОВ: шапка, 4 позиции, итог')
      assert.equal(vk.length, 1 + 2 + 1, 'ВК: шапка, 2 позиции, итог')
      const [vkPipe] = named(vk, /труба/i)
      assert.deepEqual([vkPipe[cPrice], vkPipe[cTotal]], [400, 80000], 'цена ОВ, сумма — по объёму ВК')
      const [ovPipe] = named(ov, /труба/i)
      assert.deepEqual([ovPipe[cPrice], ovPipe[cTotal]], [400, 600000])
      // Итог листа — сумма его строк, вместе с проставленной ценой.
      const sumOf = (rows) => rows.slice(1, -1).reduce((s, r) => s + (Number(r[cTotal]) || 0), 0)
      assert.equal(vk.at(-1)[cTotal], 80000)
      assert.equal(ov.at(-1)[cTotal], sumOf(ov))
      assert.ok(named(vk, /кран/i)[0][cPrice] == null || named(vk, /кран/i)[0][cPrice] === '', 'у другой позиции цены нет')
      // В базу выгрузка ничего не пишет: цену в ВК ставит человек («поставить во все ВОР»).
      assert.equal(await rateOf(page, TRUBA, 'ВК'), null)

      // Нерасценённые: трубы нет ни в одном листе (в ВК цена проставлена), номера позиций — как в ВОР, итога нет.
      const rest = await book(page.getByRole('button', { name: 'Нерасценённые позиции в Excel' }))
      assert.match(rest.file, /^Не расценено_/)
      const [ovRest, vkRest] = [rest.sheet('ОВ'), rest.sheet('ВК')]
      assert.equal(named(ovRest, /труба|изоляция/i).length + named(vkRest, /труба/i).length, 0)
      assert.deepEqual(ovRest.slice(1).map((r) => r[1]).sort(), ov.slice(1, -1).filter((r) => r[cPrice] == null || r[cPrice] === '').map((r) => r[1]).sort())
      assert.equal(ovRest.length, 1 + 2)
      assert.equal(vkRest.length, 1 + 1)
      assert.equal(vkRest[1][0], named(vk, /кран/i)[0][0], 'номер позиции — её место в ВОР')
      assert.ok(ovRest.concat(vkRest).every((r) => r[1] !== 'Итого'))
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('файлов ВОР нет — позиции сами берутся из вкладки «ВОР» карточки', async () => {
    const { page, context, errors } = await open('', '/tenders/materials/mat-q/pricing')
    try {
      await vors(page, 'ВОР «Корпус 7»').waitFor({ timeout: 120000 })
      await (await openVors(page)).getByText('вкладка «ВОР» карточки', { exact: false }).waitFor()
      const src = await page.evaluate(() => window.__fakeDb.tender_supply_sources.find((s) => s.tender_id === 'tender-q'))
      assert.equal(src.source, 'vor_tab')
      assert.deepEqual(src.positions.map((p) => [p.name, p.unit, p.volume]), [['Кабель ВВГнг 3×2,5', 'м', 4000], ['Щит ЩРН-12', 'шт', 3]])
      assert.equal(await page.getByLabel(price('Прокладка кабеля', 'Корпус 7')).count(), 0, 'работы — не позиции снабжения')
      await enter(page.getByLabel(price('Щит ЩРН-12', 'Корпус 7')), '15000')
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.some((r) => r.tender_id === 'tender-q' && r.supply_price === 15000))
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('файл ВОР не загрузился — плашка с причиной и что сделать', async () => {
    const { page, context, errors } = await openPage('&brokenFile=1')
    try {
      const banner = page.locator('.sp-problem', { hasText: 'ВОР_ЭОМ.xlsx' })
      await banner.waitFor()
      assert.match(await banner.innerText(), /не загрузился: файл не скачался/)
      assert.equal(await banner.getByRole('button', { name: 'Повторить' }).count(), 1)
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('в подвкладке «Материалы» карточки — та же таблица и загрузка цен из Excel, без отдельной кнопки', async () => {
    const { page, context, errors } = await open('', '/tenders/tender-p')
    try {
      await openCardMaterials(page)
      // В карточке ВОРы — общим деревом (DocTree, как во вкладках «ВОР» и «Сводные КП»), спойлера «ВОРы тендера» нет.
      const tree = page.locator('.sp-vor-tree.doc-tree')
      await tree.waitFor()
      assert.equal(await tree.locator('.doc-tree-child').count(), 2)
      assert.equal(await page.locator('.sp-vors').count(), 0)
      assert.equal(await tree.locator('.doc-tree-meta').getByRole('button', { name: /загрузить цены из Excel/ }).count(), 2, 'у каждого ВОР — своя загрузка цен')
      assert.equal(await page.getByText('Расценка снабжения на сайте').count(), 0)
      await enter(page.getByLabel(price('Кран шаровой Ду15', 'ВК')), '700')
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.some((r) => r.estimate_name === 'ВК' && r.supply_price === 700))
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  // Цены, позиции и ссылки грузит только таблица расценки — на странице снабжения или во вкладке карточки, когда её
  // открыли. Реестр — одно число «N из M» из базы (tender_supply_progress); карточка до вкладки — только счётчик.
  it('цены грузятся только в расценке: реестр и карточка без строк цен; повторное открытие — без скачивания файлов ВОР и записи', async () => {
    const ROW_TABLES = ['tender_vor_supply_rates', 'tender_supply_sources', 'tender_supply_links', 'tender_supply_rate_log', 'tender_supply_comments']
    const settle = async (page) => {
      await page.waitForFunction(() => window.__supabaseStats.active === 0)
      await page.waitForTimeout(500)
      await page.waitForFunction(() => window.__supabaseStats.active === 0)
    }
    const requests = (page) => page.evaluate(() => window.__supabaseStats.requests)
    // Строки цен, позиций, ссылок, журнала; счётчик вкладки карточки (head, без range) — не строки.
    const rowRequests = (list) => list.filter((r) => ROW_TABLES.includes(r.table)
      && !(r.table === 'tender_vor_supply_rates' && r.op === 'select' && r.count && !r.range))
    // Подстановка цен из других тендеров — функция базы (rpc): пишет, только когда есть что подставить, — отдельно.
    const writes = (list) => list.filter((r) => r.op !== 'select' && r.op !== 'rpc')

    const registry = await open('&matTenders=1&bigPricing=2000', '/tenders/materials')
    try {
      await registry.page.locator('.tp-pricing-link').first().waitFor({ timeout: 120000 })
      await settle(registry.page)
      const list = await requests(registry.page)
      assert.deepEqual(rowRequests(list), [], 'реестр не читает строки цен')
      assert.ok(list.some((r) => r.table === 'tender_supply_progress'), 'реестр берёт «N из M» из базы')
      assert.deepEqual(registry.errors, [])
    } finally {
      await registry.context.close()
    }

    const card = await open('&bigPricing=2000', '/tenders/tender-p')
    try {
      const tab = card.page.getByRole('tab', { name: /^Анализ расценок/ })
      await tab.waitFor({ timeout: 120000 })
      await settle(card.page)
      assert.deepEqual(rowRequests(await requests(card.page)), [], 'карточка до открытия вкладки цены не грузит')
      const before = (await requests(card.page)).length
      await tab.click()
      await card.page.getByRole('tab', { name: /^Материалы/ }).click()
      await card.page.locator('.sp-table').waitFor({ timeout: 120000 })
      await settle(card.page)
      const opened = (await requests(card.page)).slice(before)
      // Без колонок доставки (миграция 20261120) первая выборка узнаёт это ответом 42703 — она не загрузка.
      // Два чтения: цены тендера и свежие цены других тендеров для меню похожих (в другой ед. изм.; база их не отбирает).
      assert.equal(opened.filter((r) => r.table === 'tender_vor_supply_rates' && r.range && !r.missing).length, 2, 'вкладка загрузила цены один раз')
      assert.deepEqual(writes(opened), [], 'открытие вкладки ничего не пишет')
      assert.deepEqual(card.errors, [])
    } finally {
      await card.context.close()
    }

    // Позиции ВОР уже в базе (версия файла совпадает) — ни при первом, ни при повторном открытии файлы не скачиваются.
    const first = await openPage()
    try {
      for (const r of [first, await openPage('', { context: first.context })]) {
        await settle(r.page)
        const list = await requests(r.page)
        // Цены тендера и свежие цены других тендеров (для меню похожих в другой ед. изм.) — по одному чтению.
        assert.equal(list.filter((q) => q.table === 'tender_vor_supply_rates' && q.range && !q.missing).length, 2, 'цены — один раз за открытие')
        assert.deepEqual(writes(list), [], 'открытие страницы ничего не пишет')
        assert.ok(list.filter((q) => q.table === 'rpc:supply_autofill').length <= 1, 'подстановка — не больше одного вызова')
        assert.equal(await r.page.locator('.sp-similar-btn, .sp-origin').count(), 0, 'функций подбора нет — ни пометок, ни меню')
        assert.deepEqual(await r.page.evaluate(() => window.__fakeFileRequests || []), [], 'файлы ВОР не скачиваются')
        assert.deepEqual(r.errors, [])
      }
    } finally {
      await first.context.close()
    }
  })

  it('сохраняется само, без Enter: через секунду после ввода; галочка у строки остаётся, вверху — «Все цены сохранены»', async () => {
    const { page, context, errors } = await openPage()
    try {
      const field = page.getByLabel(price('Кран шаровой Ду15', 'ОВ'))
      await field.focus()
      await page.waitForTimeout(60)
      await field.fill('777')
      // Поле не покидали и Enter не нажимали — цена всё равно в базе.
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.some((r) => r.material_name === 'Кран шаровой Ду15' && r.supply_price === 777), null, { timeout: 5000 })
      assert.equal(await field.evaluate((el) => el === document.activeElement), true, 'фокус остался в поле')
      await page.locator('.sp-save-status.is-ok', { hasText: 'Все цены сохранены' }).waitFor()
      await field.press('Tab')
      // Через 3 с галочка на месте (раньше гасла через 2 с), и у уже расценённой изоляции — тоже.
      await page.waitForTimeout(3000)
      assert.equal(await rowOf(page, 'Кран шаровой Ду15', 'ОВ').locator('.sp-st.is-saved').count(), 1)
      assert.equal(await rowOf(page, 'Изоляция K-Flex 13×15', 'ОВ').locator('.sp-st.is-saved').count(), 1)
      assert.equal(await rowOf(page, 'Хомут монтажный', 'ОВ').locator('.sp-st.is-saved').count(), 0, 'у нерасценённой галочки нет')
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('медленный сервер: Tab через «Итого» во время записи — одна запись, без «цену уже изменили»', async () => {
    const { page, context, errors } = await openPage('', { latency: 400 })
    try {
      const field = page.getByLabel(price('Кран шаровой Ду15', 'ОВ'))
      await field.focus()
      await page.waitForTimeout(60)
      await field.fill('1500')
      await page.keyboard.press('Tab') // в «Итого» той же строки — запись цены ещё идёт
      await page.waitForTimeout(80)
      await page.keyboard.press('Tab') // и дальше, ничего не меняя
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.some((r) => r.material_name === 'Кран шаровой Ду15'))
      await page.waitForTimeout(2500)
      assert.equal(await page.getByRole('alertdialog').count(), 0, 'окна «изменено другим» нет')
      const rows = await ratesNamed(page, 'Кран шаровой Ду15')
      assert.equal(rows.length, 1)
      assert.equal(rows[0].price_input, 'unit', 'проход по «Итого» не переписал цену суммой')
      assert.equal(rows[0].row_version, 1, 'вторая запись не уходила')
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('медленный сервер: исправили цену, пока первая ещё сохраняется — пишется по новой версии, без конфликта', async () => {
    const { page, context, errors } = await openPage('', { latency: 400 })
    try {
      const field = page.getByLabel(price('Кран шаровой Ду15', 'ОВ'))
      await enter(field, '100')
      await enter(field, '150')
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.some((r) => r.material_name === 'Кран шаровой Ду15' && r.supply_price === 150), null, { timeout: 10000 })
      await page.waitForTimeout(1000)
      assert.equal(await page.getByRole('alertdialog').count(), 0)
      const rows = await ratesNamed(page, 'Кран шаровой Ду15')
      assert.equal(rows.length, 1)
      assert.equal(rows[0].row_version, 2)
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('у позиции без объёма поле итога закрыто и говорит почему — отдельной подсказкой строку не загружаем', async () => {
    const { page, context, errors } = await openPage()
    try {
      const total = page.getByLabel(sum('Хомут монтажный', 'ОВ'))
      assert.equal(await total.isDisabled(), true)
      assert.equal(await total.getAttribute('placeholder'), 'нет объёма')
      assert.match(await total.getAttribute('title'), /в ВОР у позиции нет объёма — введите цену за единицу/)
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('файл ВОР без листа «Материалы»: причина видна, запоминается — при следующем открытии файл не скачивается', async () => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Наименование работ', 'Ед.', 'Объём'], ['Монтаж', 'м', 5]]), 'РАБОТЫ')
    const dataUrl = `data:application/octet-stream;base64,${XLSX.write(wb, { type: 'base64', bookType: 'xlsx' })}`
    const init = { fn: (url) => { window.__fakeFiles = { 'tenders/tender-q/x-ВОР_Корпус7.xlsx': url } }, arg: dataUrl }
    const first = await open('&noSheetFile=1', '/tenders/materials/mat-q/pricing', { init })
    try {
      const banner = first.page.locator('.sp-problem', { hasText: 'ВОР_Корпус7.xlsx' })
      await banner.waitFor({ timeout: 120000 })
      assert.match(await banner.innerText(), /нет листа «Материалы» \(листы: РАБОТЫ\)/)
      // Позиции всё равно есть — из вкладки «ВОР» карточки.
      await vors(first.page, 'ВОР «Корпус 7»').waitFor()
      assert.equal((await first.page.evaluate(() => window.__fakeFileRequests || [])).length, 1)
      await first.page.close()

      const second = await open('&noSheetFile=1', '/tenders/materials/mat-q/pricing', { context: first.context })
      await second.page.locator('.sp-problem', { hasText: 'ВОР_Корпус7.xlsx' }).waitFor({ timeout: 120000 })
      assert.deepEqual(await second.page.evaluate(() => window.__fakeFileRequests || []), [], 'файл не скачивался снова')
      assert.deepEqual([...first.errors, ...second.errors], [])
    } finally {
      await first.context.close()
    }
  })

  it('файл ВОР без листа «Материалы», но с колонкой «КОД» — позиции из строк «мат.» самого ВОР, не из вкладки', async () => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['', 'Предмет тендера:', 'Электромонтажные работы'],
      ['№ п/п', 'КОД', 'Наименование затрат', 'Ед. изм.', 'Объем по виду работ', 'Общий расход'],
      [1, 2, 3, 4, 5, 6],
      ['1', 'Р', 'Прокладка кабеля', 'м', 4000, ''],
      ['', 'мат.', 'Кабель ВВГнг 3×2,5', 'м', '', 4200],
      ['', 'мат.', 'Щит ЩРН-24', 'шт', '', 2],
      ['', '', 'Наличие авансирования', 'да/нет'],
    ]), 'ВОР')
    const dataUrl = `data:application/octet-stream;base64,${XLSX.write(wb, { type: 'base64', bookType: 'xlsx' })}`
    const init = { fn: (url) => { window.__fakeFiles = { 'tenders/tender-q/x-ВОР_Корпус7.xlsx': url } }, arg: dataUrl }
    const { page, context, errors } = await open('&noSheetFile=1', '/tenders/materials/mat-q/pricing', { init })
    try {
      await vors(page, 'ВОР «ВОР_Корпус7»').waitFor({ timeout: 120000 })
      assert.match(await (await openVors(page)).locator('.sp-vor-line', { hasText: 'ВОР_Корпус7' }).getAttribute('title'), /строки с кодом «мат\.»/)
      const src = await page.evaluate(() => window.__fakeDb.tender_supply_sources.find((x) => x.tender_id === 'tender-q' && x.source === 'vor_file'))
      assert.deepEqual(src.positions.map((x) => [x.name, x.unit, x.volume]), [['Кабель ВВГнг 3×2,5', 'м', 4200], ['Щит ЩРН-24', 'шт', 2]])
      assert.equal(src.column_map.mode, 'code')
      assert.equal(await page.locator('.sp-problem').count(), 0, 'причины «не загрузился» нет')
      assert.equal(await page.getByText('Наличие авансирования').count(), 0, 'анкета претендента — не позиция')
      assert.equal(await page.getByLabel(price('Прокладка кабеля', 'ВОР_Корпус7')).count(), 0, 'работа — не позиция')
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('ссылка на документ к позиции без цены: «+ документ», неверный адрес — подсказка, сохранённая — ссылка в строке', async () => {
    const { page, context, errors } = await openPage()
    try {
      const row = rowOf(page, 'Кран шаровой Ду15', 'ОВ')
      await row.getByRole('button', { name: /Прикрепить документ: Кран шаровой Ду15/ }).click()
      const dialog = page.getByRole('dialog', { name: 'Документ к позиции' })
      await dialog.getByRole('tab', { name: 'Ссылка' }).click()
      await dialog.getByRole('textbox').fill('javascript:alert(1)')
      await dialog.getByRole('button', { name: 'Сохранить' }).click()
      await dialog.getByText('Нужна ссылка вида https://', { exact: false }).waitFor()
      assert.equal(await page.evaluate(() => window.__fakeDb.tender_supply_links.length), 0, 'неверный адрес не записан')
      await dialog.getByRole('textbox').fill('  https://disk.example.ru/d/chek-777  ')
      await dialog.getByRole('button', { name: 'Сохранить' }).click()
      await page.waitForFunction(() => window.__fakeDb.tender_supply_links.some((l) => l.material_name === 'Кран шаровой Ду15'))
      const link = await page.evaluate(() => window.__fakeDb.tender_supply_links.find((l) => l.material_name === 'Кран шаровой Ду15'))
      assert.deepEqual([link.tender_id, link.estimate_name, link.url], ['tender-p', 'ОВ', 'https://disk.example.ru/d/chek-777'])
      const a = row.getByRole('link', { name: 'Открыть документ к «Кран шаровой Ду15»' })
      assert.equal(await a.getAttribute('href'), 'https://disk.example.ru/d/chek-777')
      assert.equal(await a.getAttribute('target'), '_blank')
      assert.equal(await rateOf(page, 'Кран шаровой Ду15', 'ОВ'), null, 'цены по-прежнему нет — ссылка от неё не зависит')
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('ссылка нескольким сразу: отметить строки → одна ссылка всем; сетевой путь; убрать у отмеченных', async () => {
    const { page, context, errors } = await openPage()
    try {
      // Строка из двух ВОР, строка одного ВОР и строка другого.
      await page.getByLabel(`Отметить: ${TRUBA} (${TWO})`).check()
      await page.getByLabel('Отметить: Кран шаровой Ду15 (ВОР «ВК»)').check()
      await page.getByLabel('Отметить: Изоляция K-Flex 13×15 (ВОР «ОВ»)').check()
      await page.locator('.sp-sel-bar', { hasText: 'Отмечено: 3' }).waitFor()
      await page.getByRole('button', { name: 'Документ', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: /Документ — 3 позициям/ })
      await dialog.getByRole('tab', { name: 'Ссылка' }).click()
      await dialog.getByRole('textbox').fill('\\\\su10-fs\\Снабжение\\Счёт 15.pdf')
      await dialog.getByRole('button', { name: 'Прикрепить к 3' }).click()
      // Три строки — четыре записи: труба есть в двух ВОР.
      await page.waitForFunction(() => window.__fakeDb.tender_supply_links.length === 4)
      const urls = await page.evaluate(() => [...new Set(window.__fakeDb.tender_supply_links.map((l) => l.url))])
      assert.deepEqual(urls, ['\\\\su10-fs\\Снабжение\\Счёт 15.pdf'])
      assert.equal(await page.locator('.sp-sel-bar').count(), 0, 'отметка снята после прикрепления')
      assert.equal(await rowOf(page, 'Изоляция K-Flex 13×15', 'ОВ').getByRole('button', { name: 'Скопировать путь к документу «Изоляция K-Flex 13×15»' }).count(), 1)
      // Убрать у трубы и крана ВК.
      await page.getByLabel(`Отметить: ${TRUBA} (${TWO})`).check()
      await page.getByLabel('Отметить: Кран шаровой Ду15 (ВОР «ВК»)').check()
      await page.getByRole('button', { name: 'Документ', exact: true }).click()
      await page.getByRole('dialog').getByRole('button', { name: 'Убрать документ' }).click()
      await page.waitForFunction(() => window.__fakeDb.tender_supply_links.length === 1)
      assert.equal(await page.evaluate(() => window.__fakeDb.tender_supply_links[0].material_name), 'Изоляция K-Flex 13×15')
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('ссылки без права правки — видны, но без «+ документ» и отметок; без таблицы ссылок — колонки нет, цены вводятся', async () => {
    const viewer = await openPage('&canEdit=0&seedLink=1')
    try {
      await viewer.page.getByRole('link', { name: 'Открыть документ к «Изоляция K-Flex 13×15»' }).waitFor()
      assert.equal(await viewer.page.getByRole('button', { name: /Прикрепить документ/ }).count(), 0)
      assert.equal(await viewer.page.locator('.sp-select').count(), 0)
      assert.deepEqual(viewer.errors, [])
    } finally {
      await viewer.context.close()
    }
    const old = await openPage('&noLinks=1')
    try {
      assert.equal(await old.page.getByRole('columnheader', { name: 'Документ' }).count(), 0)
      assert.equal(await old.page.locator('.sp-select').count(), 0)
      await enter(old.page.getByLabel(price('Кран шаровой Ду15', 'ОВ')), '321')
      await old.page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.some((r) => r.material_name === 'Кран шаровой Ду15' && r.supply_price === 321))
      assert.deepEqual(old.errors, [])
    } finally {
      await old.context.close()
    }
  })

  // Комментарий к расценке (миграция 20270105; просьба пользователя 09.11.2026): поле крайней справа колонки, один комментарий на
  // позицию тендера — по наименованию, без имени ВОР (строка таблицы — позиция всех ВОР). Отдельно от цены.
  it('комментарий: поле справа; уход из поля и Enter сохраняют, Shift+Enter — новая строка, Esc отменяет, пустой удаляется; текст коллеги не стирается', async () => {
    const { page, context, errors } = await openPage()
    const comments = () => page.evaluate(() => window.__fakeDb.tender_supply_comments.map((c) => ({ name: c.material_name, comment: c.comment })))
    try {
      const heads = await page.locator('.sp-table thead th').evaluateAll((ths) => ths.map((th) => th.textContent.trim()))
      assert.deepEqual(heads.slice(-2), ['Комментарий', 'Состояние'], 'крайняя справа колонка — перед значками состояния')

      // Уход из поля — запись; пробелы по краям база убирает.
      const kran = page.getByLabel(commentOf('Кран шаровой Ду15', 'ОВ'))
      await kran.fill('  Цена по счёту ЭТМ, доставка отдельно  ')
      await kran.press('Tab')
      await page.waitForFunction(() => window.__fakeDb.tender_supply_comments.length === 1)
      assert.deepEqual(await comments(), [{ name: 'Кран шаровой Ду15', comment: 'Цена по счёту ЭТМ, доставка отдельно' }])
      assert.equal(await page.evaluate(() => window.__fakeDb.tender_vor_supply_rates.some((r) => r.material_name === 'Кран шаровой Ду15')), false,
        'комментарий — без цены')
      // По наименованию: тот же кран в ВК (другая ед. изм., своя строка) показывает тот же комментарий.
      assert.equal(await page.getByLabel(commentOf('Кран шаровой Ду15', 'ВК')).inputValue(), 'Цена по счёту ЭТМ, доставка отдельно')

      // Строка из двух ВОР — один комментарий; Enter — запись и поле строки ниже, Shift+Enter — новая строка.
      const pipe = page.getByLabel(commentOf(TRUBA, TWO))
      await pipe.focus()
      await page.keyboard.type('Медь — только у Мегастрой')
      await page.keyboard.press('Shift+Enter')
      await page.keyboard.type('срок 2 дня')
      await page.keyboard.press('Enter')
      await page.waitForFunction(() => window.__fakeDb.tender_supply_comments.length === 2)
      assert.equal((await comments()).find((c) => /Мегастрой/.test(c.comment)).comment, 'Медь — только у Мегастрой\nсрок 2 дня')
      const next = await page.evaluate(() => document.activeElement?.dataset.spCell || '')
      const pipeCell = await pipe.getAttribute('data-sp-cell')
      assert.equal(next, `comment-${Number(pipeCell.split('-')[1]) + 1}`, 'Enter ведёт в поле строки ниже')

      // Esc — правка не записывается, в поле прежний текст.
      await kran.focus()
      await kran.fill('не то')
      await kran.press('Escape')
      await page.waitForTimeout(200)
      assert.equal(await kran.inputValue(), 'Цена по счёту ЭТМ, доставка отдельно')
      assert.equal((await comments()).find((c) => c.name === 'Кран шаровой Ду15').comment, 'Цена по счёту ЭТМ, доставка отдельно')

      // Коллега изменил комментарий, пока писали: его текст остаётся, своё дописывается, под полем пометка.
      await pipe.focus()
      await page.evaluate(() => {
        const c = window.__fakeDb.tender_supply_comments.find((x) => /Мегастрой/.test(x.comment))
        Object.assign(c, { comment: 'Коллега: проверить НДС', updated_by: 'user-2', updated_at: new Date().toISOString() })
      })
      await page.keyboard.press('Control+End')
      await page.keyboard.press('Shift+Enter')
      await page.keyboard.type('самовывоз')
      await pipe.press('Tab')
      await page.getByText('Коллега изменил комментарий, пока вы писали: сохранены оба текста').waitFor()
      assert.equal((await comments()).find((c) => /НДС/.test(c.comment)).comment, 'Коллега: проверить НДС\nсамовывоз')
      assert.equal(await pipe.inputValue(), 'Коллега: проверить НДС\nсамовывоз')

      // Пустой — строка удаляется (у обеих строк крана — один комментарий).
      await kran.fill('')
      await kran.press('Tab')
      await page.waitForFunction(() => window.__fakeDb.tender_supply_comments.length === 1)
      assert.equal(await page.getByLabel(commentOf('Кран шаровой Ду15', 'ВК')).inputValue(), '')

      // Комментарий коллеги приходит тем же опросом, что цены (здесь — возврат на вкладку браузера).
      await page.evaluate(() => {
        const k = window.__fakeDb.tender_supply_sources.flatMap((x) => x.positions).find((p) => p.name === 'Хомут монтажный').k
        window.__fakeDb.tender_supply_comments.push({ id: 'cmt-x', tender_id: 'tender-p', material_name: 'Хомут монтажный', material_key: k,
          comment: 'Хомуты — со склада объекта', updated_by: 'user-2', updated_at: new Date(Date.now() + 1000).toISOString(), created_at: new Date().toISOString() })
      })
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      await page.waitForFunction((l) => document.querySelector(`[aria-label="${l}"]`)?.value === 'Хомуты — со склада объекта', commentOf('Хомут монтажный', 'ОВ'))
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('комментарий без права правки — текстом, без поля; без таблицы комментариев — колонки нет, цены вводятся', async () => {
    const viewer = await openPage('&canEdit=0&seedComment=1')
    try {
      await viewer.page.getByText('Цена с сайта поставщика, без доставки').waitFor()
      assert.equal(await viewer.page.getByLabel(/^Комментарий:/).count(), 0, 'поля нет')
      assert.deepEqual(viewer.errors, [])
    } finally {
      await viewer.context.close()
    }
    const old = await openPage('&noComments=1')
    try {
      assert.equal(await old.page.getByRole('columnheader', { name: 'Комментарий' }).count(), 0)
      await enter(old.page.getByLabel(price('Кран шаровой Ду15', 'ОВ')), '321')
      await old.page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.some((r) => r.material_name === 'Кран шаровой Ду15' && r.supply_price === 321))
      assert.deepEqual(old.errors, [])
    } finally {
      await old.context.close()
    }
  })

  it('столбец «Цены подрядчику»: свёрнут, только инженеру и администратору; кто просит — выбран сам; «С документом», «Все», «Сбросить» — набором ключей позиций', async () => {
    const IZO = normName('Изоляция K-Flex 13×15')
    const PIPE = normName('Труба медная Ø12,7')
    // Как bid_supply_list / bid_supply_items / bid_supply_grant (20270303): цена снабжения одна во всех ВОР — у изоляции (к ней
    // приложен документ, seedLink=1) и у трубы (pipeRates=partial). Второй подрядчик — заявка ждёт решения.
    const fake = ({ izo, pipe }) => {
      window.__supplyCalls = []
      const granted = new Set()
      const items = [
        { item_key: izo, unit_key: 'м', name: 'Изоляция K-Flex 13×15', unit: 'м', price: 96, vors: 1, taken: false },
        { item_key: pipe, unit_key: 'м', name: 'Труба медная Ø12,7', unit: 'м', price: 400, vors: 1, taken: false },
      ]
      const cp = (id, name, access, status) => ({ tender_id: 'tender-p', counterparty_id: id, counterparty_name: name, counterparty_inn: null,
        access, status, requested_at: null, requested_by_name: null, decided_at: null, decided_by_name: null, priced: 0, from_supply: 0,
        granted_items: id === 'cp-site' ? granted.size : 0, supply_items: items.length })
      window.__fakeRpc = { ...(window.__fakeRpc || {}),
        bid_supply_list: () => ({ data: [cp('cp-site', 'ООО Сайт', 'invited', granted.size ? 'granted' : 'requested'), cp('cp-wait', 'ООО Ждёт', 'pending', 'requested')], error: null }),
        bid_supply_items: () => ({ data: items.map((r) => ({ ...r, granted: granted.has(`${r.item_key}|${r.unit_key}`) })), error: null }),
        bid_supply_grant: (args) => {
          window.__supplyCalls.push(args)
          granted.clear()
          for (const r of args.p_items) granted.add(`${r.key}|${r.unit_key}`)
          return { data: granted.size, error: null }
        },
      }
    }
    const init = { fn: fake, arg: { izo: IZO, pipe: PIPE } }
    const { page, context, errors } = await openPage('&seedLink=1&pipeRates=partial', { init })
    try {
      page.on('dialog', (d) => d.accept())
      const toggle = page.getByRole('button', { name: 'Цены подрядчику: показать столбец (просят: 2)' })
      await toggle.waitFor()
      assert.equal(await page.locator('.sp-cp-fdrop').count(), 0, 'по умолчанию столбец свёрнут')
      await toggle.click()
      // Подрядчик — общим выпадающим списком (FilterDropdown): кто просит — выбран сам, под названием — состояние цен.
      const head = page.locator('th.sp-cp-th')
      await page.waitForFunction(() => document.querySelector('th.sp-cp-th .sp-cp-trig-name')?.textContent === 'ООО Сайт')
      assert.equal(await head.locator('.sp-cp-trig-meta').textContent(), 'просит цены')
      await head.locator('.sp-cp-fdrop .fdrop-trigger').click()
      const waitOpt = page.locator('.fdrop-panel .fdrop-option', { hasText: 'ООО Ждёт' })
      assert.equal(await waitOpt.isDisabled(), true, 'заявка ждёт решения — выбрать нельзя')
      assert.match(await waitOpt.textContent(), /заявка ждёт решения/)
      await page.keyboard.press('Escape')
      await page.locator('.fdrop-panel').waitFor({ state: 'detached' })
      const izo = page.getByRole('checkbox', { name: 'Открыть подрядчику цену: Изоляция K-Flex 13×15' })
      const pipe = page.getByRole('checkbox', { name: `Открыть подрядчику цену: ${TRUBA}` })
      await izo.waitFor()
      assert.equal(await rowOf(page, 'Кран шаровой Ду15', 'ОВ').locator('.sp-cp-na').count(), 1, 'без цены снабжения — «—»')

      // «с документом» — только изоляция; сохраняется ключ материала и ед. изм. позиции, в историю основного тендера.
      await head.getByRole('button', { name: 'С документом', exact: true }).click()
      assert.equal(await izo.isChecked(), true)
      assert.equal(await pipe.isChecked(), false)
      await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
      await page.waitForFunction(() => window.__supplyCalls.length === 1)
      assert.deepEqual(await page.evaluate(() => window.__supplyCalls[0]),
        { p_tender: 'tender-p', p_counterparty: 'cp-site', p_items: [{ key: IZO, unit_key: 'м' }], p_all: false })
      await page.waitForFunction(() => window.__fakeDb.tender_audit_log.some((r) => r.field_name === 'supply_prices_access' && r.tender_id === 'tender-p'))

      // «только отмеченные» — в таблице одна изоляция; «все» — обе позиции.
      await page.locator('th.sp-cp-th').getByLabel('только отмеченные').check()
      await pipe.waitFor({ state: 'detached' })
      await page.locator('th.sp-cp-th').getByLabel('только отмеченные').uncheck()
      await head.getByRole('button', { name: 'Все', exact: true }).click()
      assert.equal(await pipe.isChecked(), true)
      await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
      await page.waitForFunction(() => window.__supplyCalls.length === 2)
      assert.equal((await page.evaluate(() => window.__supplyCalls[1])).p_items.length, 2)

      // «сбросить» и «Сохранить» — пустой набор (база закрывает цены), с вопросом.
      await head.getByRole('button', { name: 'Сбросить', exact: true }).click()
      await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
      await page.waitForFunction(() => window.__supplyCalls.length === 3)
      assert.deepEqual((await page.evaluate(() => window.__supplyCalls[2])).p_items, [])
      await page.getByRole('button', { name: 'Скрыть столбец «Цены подрядчику»' }).click()
      await page.locator('th .sp-cp-fdrop').waitFor({ state: 'detached' })
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }

    // Снабжение столбца не видит: решает только инженер ОСП или администратор.
    const supply = await openPage('&seedLink=1&pipeRates=partial&asRole=supply', { init })
    try {
      await supply.page.waitForFunction(() => window.__supabaseStats.active === 0)
      assert.equal(await supply.page.locator('.sp-cp-toggle, .sp-cp-open').count(), 0)
      assert.deepEqual(supply.errors, [])
    } finally {
      await supply.context.close()
    }
  })

  it('цену изменил другой пользователь — значение не записано, окно выбора; «Записать моё» — по новой версии', async () => {
    const { page, context, errors } = await openPage()
    try {
      // Страница уже показала прежнюю цену — значит, держит версию 1.
      await page.waitForFunction((l) => /96,00/.test(document.querySelector(`[aria-label="${l}"]`)?.value || ''), price('Изоляция K-Flex 13×15', 'ОВ'))
      await page.evaluate(() => {
        const r = window.__fakeDb.tender_vor_supply_rates.find((x) => x.id === 'rate-p-3')
        Object.assign(r, { supply_price: 120, input_value: 120, supply_total: 132000, row_version: 7, updated_by: 'user-2' })
      })
      await enter(page.getByLabel(price('Изоляция K-Flex 13×15', 'ОВ')), '99')
      const dialog = page.getByRole('alertdialog')
      await dialog.getByText('Цену уже изменили').waitFor()
      assert.match(await dialog.innerText(), /Петров П\. П\./)
      assert.equal((await rateOf(page, 'Изоляция K-Flex 13×15', 'ОВ')).supply_price, 120, 'чужая цена не перетёрта')
      await dialog.getByRole('button', { name: 'Записать моё' }).click()
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.find((r) => r.id === 'rate-p-3').supply_price === 99)
      assert.equal((await rateOf(page, 'Изоляция K-Flex 13×15', 'ОВ')).row_version, 8)
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('тендер на материалы завершён — только чтение, автозагрузки нет', async () => {
    const { page, context, errors } = await openPage('&matStatus=%D0%97%D0%B0%D0%B2%D0%B5%D1%80%D1%88%D1%91%D0%BD&brokenFile=1')
    try {
      await page.getByText('Тендер на материалы завершён — расценки только для чтения', { exact: false }).first().waitFor()
      assert.equal(await page.getByLabel(price(TRUBA, TWO)).isDisabled(), true)
      assert.equal(await page.getByLabel(sum(TRUBA, TWO)).isDisabled(), true)
      assert.equal(await page.locator('.sp-problem').count(), 0, 'закрытый тендер не загружает ВОР')
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  // Тендер № 38 на проде: цены снабжения поставлены в июне по вкладке «ВОР», тендер на материалы завершён раньше,
  // чем появились списки позиций, — таблица была пустой, все цены лежали в «Ценах без позиции».
  it('расценка закрыта, а списка позиций нет — позиции по вкладке «ВОР», цены на месте, в базу ничего не пишется', async () => {
    for (const query of ['&qPriced=1&qMatStatus=%D0%97%D0%B0%D0%B2%D0%B5%D1%80%D1%88%D1%91%D0%BD', '&qPriced=1&canEdit=0']) {
      const { page, context, errors } = await open(query, '/tenders/materials/mat-q/pricing')
      try {
        const cable = page.getByLabel(price('Кабель ВВГнг 3×2,5', 'Корпус 7'))
        if (query.includes('canEdit=0')) {
          // Зрителю на странице снабжения — только позиции, без спойлера ВОРов.
          await cable.waitFor({ timeout: 120000 })
          assert.equal(await page.locator('.sp-vors').count(), 0, query)
        } else {
          await vors(page, 'ВОР «Корпус 7»').waitFor({ timeout: 120000 })
          assert.match(await (await openVors(page)).locator('.sp-vor-line').getAttribute('title'), /в расценку не загружался — позиции показаны по вкладке/)
        }
        assert.match(plain(await cable.inputValue()), /120,00/, query)
        assert.equal(await cable.isDisabled(), true, query)
        await pricedCount(page, 1, 2)
        assert.match(plain(await page.locator('.sp-table tfoot').innerText()), /480000,00/, query)
        assert.equal(await page.locator('.sp-orphans').count(), 0, `цены без позиции не остаются (${query})`)
        await page.waitForTimeout(300)
        assert.equal(await page.evaluate(() => window.__fakeDb.tender_supply_sources.filter((s) => s.tender_id === 'tender-q').length), 0,
          `список позиций в базу не записан (${query})`)
        assert.deepEqual(errors, [])
      } finally {
        await context.close()
      }
    }
  })

  it('без права правки — только просмотр, цены видны; незагруженный файл — подсказка, а не ошибка', async () => {
    const { page, context, errors } = await openPage('&canEdit=0&brokenFile=1')
    try {
      await page.getByText('Только просмотр', { exact: false }).waitFor()
      assert.equal(await page.getByLabel(price('Изоляция K-Flex 13×15', 'ОВ')).isDisabled(), true)
      assert.match(plain(await page.getByLabel(price('Изоляция K-Flex 13×15', 'ОВ')).inputValue()), /96,00/)
      await page.getByText('ещё не загружены в расценку', { exact: false }).waitFor()
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  // Цены из других тендеров (миграция 20261023; стенд — reuse=1, у тендера № 445 «ЖК Север» свежие цены).
  it('цены из других тендеров: одинаковая позиция — сама, с пометкой и документом; похожие — окно по ступеням, «Взять» с отметкой и документом', async () => {
    const { page, context, errors } = await openPage('&reuse=1')
    try {
      // Кран в ОВ — тот же, что у № 445 (шт): подставлен сам; в ВК у крана «компл» — нет.
      const kran = rowOf(page, 'Кран шаровой Ду15', 'ОВ')
      // В строке коротко: откуда и документ; объект и день — в подсказке (день ещё и своей колонкой).
      await kran.locator('.sp-origin', { hasText: 'тендера № 445' }).waitFor({ timeout: 30000 })
      assert.match(await kran.locator('.sp-origin').innerText(), /^цена из тендера № 445/)
      assert.match(await kran.locator('.sp-origin').getAttribute('title'), /ЖК Север/)
      assert.equal(await kran.locator('.sp-origin a', { hasText: 'Открыть' }).getAttribute('href'), 'https://disk.example.ru/d/chek-445')
      assert.match(plain(await page.getByLabel(price('Кран шаровой Ду15', 'ОВ')).inputValue()), /^512,50$/)
      const kranRate = await rateOf(page, 'Кран шаровой Ду15', 'ОВ')
      assert.equal(kranRate.source_kind, 'auto')
      assert.equal(kranRate.source_rate_id, 'o-kran')
      assert.equal(await rateOf(page, 'Кран шаровой Ду15', 'ВК'), null, 'другая ед. изм. — не подставляется')
      await page.getByText('Из других тендеров подставлено цен: 1', { exact: false }).waitFor()
      // Хомут: та же позиция у № 445, но цене больше 3 месяцев — сама не подставляется, а в окне цен есть — с красной пометкой
      // (решение пользователя 26.11.2026).
      assert.equal(await rateOf(page, 'Хомут монтажный', 'ОВ'), null)
      const homutBtn = rowOf(page, 'Хомут монтажный', 'ОВ').locator('.sp-similar-btn')
      await homutBtn.waitFor()
      await homutBtn.click()
      const homutWin = page.getByRole('dialog', { name: 'Цены: Хомут монтажный' })
      await homutWin.getByRole('region', { name: 'Та же позиция' }).locator('.sp-pw-stale', { hasText: 'старше 3 месяцев' }).waitFor()
      // Взять её можно: копия с отметкой источника и днём исходной цены (не «молодеет»).
      await homutWin.getByRole('button', { name: /^Взять цену 35,00 ₽: Хомут монтажный/ }).click()
      await homutWin.waitFor({ state: 'detached' })
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.some((r) => r.material_name === 'Хомут монтажный' && r.tender_id === 'tender-p' && r.source_rate_id === 'o-homut'))
      const homut = await rateOf(page, 'Хомут монтажный', 'ОВ')
      assert.deepEqual([Number(homut.supply_price), homut.source_kind], [35, 'pick'])

      // Труба медная Ø12,7: у № 445 — очень похожая (бухта) и другой диаметр (с документом). Разделы по ступеням, другой диаметр —
      // «отдалённо похожие», свёрнуты и не в счёте строки.
      const truba = rowOf(page, TRUBA, TWO)
      const btn = truba.locator('.sp-similar-btn')
      await btn.waitFor()
      assert.match(plain(await btn.innerText()), /похожиецены:1/)
      await btn.focus()
      await page.keyboard.press('Enter')
      const win = page.getByRole('dialog', { name: `Цены: ${TRUBA}` })
      await win.getByRole('region', { name: 'Очень похожие' }).getByText('Труба медная Ø12,7 мм (бухта)').waitFor()
      await win.getByRole('button', { name: /Отдалённо похожие: 1/ }).click()
      const far = win.getByRole('region', { name: 'Отдалённо похожие' })
      assert.match(await far.locator('[data-item]').first().innerText(), /Труба медная Ø15,9[\s\S]*тендер № 445[\s\S]*ЖК «Северный квартал»[\s\S]*ВОР «ОВ-2»[\s\S]*документ: Открыть/)
      // Окно не закрывается от щелчка мимо и прокрутки (прежнее меню закрывалось).
      await page.mouse.click(4, 4)
      await page.mouse.wheel(0, 400)
      assert.ok(await win.isVisible())
      // С клавиатуры: первая цена, стрелка вниз — цена другого диаметра, Enter — взять.
      await win.locator('[data-item]').first().focus()
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Enter')
      await win.waitFor({ state: 'detached' })
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.some((r) => r.material_name === 'Труба медная Ø12,7' && r.source_kind === 'pick'))
      const r = await rateOf(page, 'Труба медная Ø12,7', 'ОВ')
      assert.equal(r.source_rate_id, 'o-truba-2')
      assert.equal(Number(r.supply_price), 1100)
      assert.equal(r.price_input, 'unit')
      const trubaOrigin = truba.locator('.sp-origin', { hasText: 'Похожая цена: Труба медная Ø15,9; №445; ' })
      await trubaOrigin.waitFor()
      assert.match((await trubaOrigin.innerText()).trim(), /^Похожая цена: Труба медная Ø15,9; №445; \d\d\.\d\d\.\d{4}; документ: Открыть\.$/)
      assert.match(await trubaOrigin.getAttribute('title'), /ЖК Север · ВОР «ОВ-2»/, 'объект и ВОР — в подсказке')
      // Документ исходной позиции — к позиции в обоих ВОР (своего не было); цена в ВК — с той же отметкой.
      await page.waitForFunction(() => window.__fakeDb.tender_supply_links.filter((l) => l.tender_id !== 'tender-o' && l.url === 'https://disk.example.ru/d/chek-17').length === 2)
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.some((x) => x.estimate_name === 'ВК' && x.source_rate_id === 'o-truba-2'))
      // Похожие считаются в браузере: функции базы не спрашиваются.
      assert.equal(await page.evaluate(() => window.__supabaseStats.requests.filter((q) => /^rpc:supply_(suggestion_counts|rate_suggestions)$/.test(q.table)).length), 0)

      // Своя цена — уже своя: отметка снимается, кнопка похожих пропадает.
      await enter(page.getByLabel(price('Кран шаровой Ду15', 'ОВ')), '600')
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.find((x) => x.material_name === 'Кран шаровой Ду15' && x.estimate_name === 'ОВ')?.source_kind === null)
      await kran.locator('.sp-origin').waitFor({ state: 'detached' })
      assert.equal(await kran.locator('.sp-similar-btn').count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  // Взять из меню первую похожую цену трубы (Ø12,7 мм, документа у исходной позиции нет) или вторую (Ø15,9, документ — ссылка).
  it('окно цен: файл исходной цены открывается поверх окна (страница и вкладка карточки), Esc закрывает сначала файл', async () => {
    for (const route of ['/tenders/materials/mat-p/pricing', '/tenders/tender-p']) {
      const { page, context, errors } = await open('&reuse=1', route)
      try {
        await page.waitForFunction(() => window.__fakeDb?.tender_supply_links, null, { timeout: 120000 })
        await page.evaluate((k) => {
          window.__fakeDb.s3_documents.push({ id: 'doc-o-homut', owner_type: 'tender', owner_id: 'tender-o', doc_category: 'supply_doc', file_name: 'Счёт хомут.pdf',
            s3_key: 'tenders/tender-o/homut.pdf', created_at: '2026-07-01T09:00:00Z', size_bytes: 900, notes: null })
          window.__fakeDb.tender_supply_links.push({ id: 'link-o-homut', tender_id: 'tender-o', estimate_name: 'ОВ-2', material_name: 'Хомут монтажный', material_key: k,
            url: null, s3_document_id: 'doc-o-homut', updated_at: '2026-07-01T09:00:00Z', created_at: '2026-07-01T09:00:00Z' })
        }, normName('Хомут монтажный'))
        if (route === '/tenders/tender-p') await openCardMaterials(page)
        const btn = rowOf(page, 'Хомут монтажный', 'ОВ').locator('.sp-similar-btn')
        await btn.waitFor({ timeout: 120000 })
        await btn.click()
        const win = page.getByRole('dialog', { name: 'Цены: Хомут монтажный' })
        await win.getByRole('button', { name: 'документ: файл' }).click()
        await page.locator('.s3-doc-modal-title', { hasText: 'Счёт хомут.pdf' }).waitFor()
        assert.equal(await page.evaluate(() => !!document.elementFromPoint(window.innerWidth / 2, 60)?.closest('.s3-doc-modal-overlay')), true, `файл поверх окна: ${route}`)
        await page.keyboard.press('Escape')
        await page.locator('.s3-doc-modal-overlay').waitFor({ state: 'detached' })
        assert.ok(await win.isVisible(), 'окно цен осталось')
        assert.deepEqual(errors, [])
      } finally {
        await context.close()
      }
    }
  })

  // Цена трубы из тендера № 445 через окно цен: 0 — очень похожая (Ø12,7, бухта), 1 — другой диаметр (Ø15,9, «отдалённо похожие»,
  // они свёрнуты).
  const pickOtherTruba = async (page, nth) => {
    const truba = rowOf(page, TRUBA, TWO)
    await truba.locator('.sp-similar-btn').click()
    const win = page.getByRole('dialog', { name: `Цены: ${TRUBA}` })
    await win.locator('[data-item]').first().waitFor()
    if (nth === 1) await win.getByRole('button', { name: /Отдалённо похожие: 1/ }).click()
    const name = nth === 1 ? 'Труба медная Ø15,9' : 'Труба медная Ø12,7 мм (бухта)'
    await win.locator('[data-item].is-tender', { hasText: name }).getByRole('button', { name: /Взять/ }).first().click()
    await win.waitFor({ state: 'detached' })
    await truba.locator('.sp-origin-open').waitFor()
    return truba
  }

  it('откуда цена: нажатие на строку «Похожая цена» — тендер, ВОР и документ; ссылка открывается', async () => {
    const { page, context, errors } = await openPage('&reuse=1&originDocs=1')
    try {
      const truba = await pickOtherTruba(page, 1)
      await truba.locator('.sp-origin-open', { hasText: 'Похожая цена: Труба медная Ø15,9; №445; ' }).click()
      const dlg = page.getByRole('dialog', { name: 'Откуда цена' })
      await dlg.waitFor()
      const text = await dlg.innerText()
      assert.match(text, /Исходная позиция\s+Труба медная Ø15,9/)
      assert.match(text, /№ 445 · ЖК Север/)
      assert.match(text, /ОВ-2/)
      assert.match(text, /1\s?100,00\s₽ за м/)
      assert.equal(await dlg.getByRole('link', { name: 'Открыть документ' }).getAttribute('href'), 'https://disk.example.ru/d/chek-17')
      assert.equal(await dlg.getByRole('link', { name: '№ 445' }).getAttribute('href'), '/tenders/materials/tender-o/pricing')
      assert.doesNotMatch(text, /Документа нет/)
      await page.keyboard.press('Escape')
      await dlg.waitFor({ state: 'detached' })
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('откуда цена: документа нет — так и сказано, и почему; автор — только администратору', async () => {
    const { page, context, errors } = await openPage('&reuse=1&originDocs=1')
    try {
      const truba = await pickOtherTruba(page, 0)
      await truba.locator('.sp-origin-open').click()
      const dlg = page.getByRole('dialog', { name: 'Откуда цена' })
      await dlg.getByText('Документа нет: цену ввели вручную, документ к ней не прикрепляли.').waitFor()
      assert.equal(await dlg.getByRole('link', { name: 'Открыть документ' }).count(), 0)
      assert.match(await dlg.innerText(), /Поставил/, 'администратору')
      await dlg.getByRole('button', { name: 'Закрыть' }).click()
      await dlg.waitFor({ state: 'detached' })
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
    // Другая роль: то же окно, но автора нет (как в колонке «Дата цены»).
    const other = await openPage('&reuse=1&originDocs=1&asRole=supply')
    try {
      const truba = await pickOtherTruba(other.page, 0)
      await truba.locator('.sp-origin-open').click()
      const dlg = other.page.getByRole('dialog', { name: 'Откуда цена' })
      await dlg.getByText('Документа нет', { exact: false }).waitFor()
      assert.doesNotMatch(await dlg.innerText(), /Поставил/)
      assert.deepEqual(other.errors, [])
    } finally {
      await other.context.close()
    }
  })

  it('откуда цена: к цене не прикреплено, но в счёте тендера та же строка — файл открывается просмотром', async () => {
    const { page, context, errors } = await openPage('&reuse=1&originDocs=2')
    try {
      const truba = await pickOtherTruba(page, 0)
      await truba.locator('.sp-origin-open').click()
      const dlg = page.getByRole('dialog', { name: 'Откуда цена' })
      await dlg.getByText('в файлах тендера есть похожая строка', { exact: false }).waitFor()
      assert.match(await dlg.innerText(), /Труба медная Ø12,7 мм \(бухта\) — 980,00 ₽ за м · та же цена/)
      await dlg.getByRole('button', { name: 'Счёт на трубу.pdf' }).click()
      await dlg.waitFor({ state: 'detached' })
      await page.locator('.s3-doc-modal-title', { hasText: 'Счёт на трубу.pdf' }).waitFor()
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('цены из других тендеров без права правки: ничего не подставляется, меню только для просмотра, Esc закрывает', async () => {
    const { page, context, errors } = await openPage('&reuse=1&canEdit=0')
    try {
      const btn = rowOf(page, TRUBA, TWO).locator('.sp-similar-btn')
      await btn.waitFor()
      await btn.click()
      const menu = page.getByRole('dialog', { name: /^Цены: / })
      await menu.locator('[data-item]').first().waitFor()
      assert.equal(await menu.getByRole('button', { name: /Взять/ }).count(), 0)
      await page.keyboard.press('Escape')
      await menu.waitFor({ state: 'detached' })
      await page.waitForFunction(() => document.activeElement?.classList.contains('sp-similar-btn'))
      const tables = await page.evaluate(() => window.__supabaseStats.requests.map((q) => q.table))
      assert.ok(!tables.includes('rpc:supply_autofill'), 'без права правки подстановки нет')
      assert.equal(await rateOf(page, 'Кран шаровой Ду15', 'ОВ'), null)
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('похожие цены считаются в браузере, без запросов к базе: 2 тыс. позиций — таблица прокручивается, реестр читается после таблицы', async () => {
    const { page, context, errors } = await openPage('&reuse=1&bigPricing=2000')
    try {
      await page.locator('.sp-table tbody tr').nth(5).waitFor({ timeout: 30000 })
      // Реестр СУ-10 — не вместе с таблицей, а когда она загрузилась (через несколько секунд).
      const tables = () => page.evaluate(() => window.__supabaseStats.requests.map((q) => q.table))
      const early = await tables()
      assert.ok(!early.includes('supply_rates_registry'), 'реестр не читается вместе с таблицей')
      await page.waitForFunction(() => window.__supabaseStats.requests.some((q) => q.table === 'supply_rates_registry'), null, { timeout: 30000 })
      await page.locator('.sp-table-wrap').evaluate((el) => { el.scrollTop = el.scrollHeight / 2 })
      await page.locator('.sp-table tbody tr', { hasText: 'Материал 4.' }).first().waitFor()
      assert.equal((await tables()).filter((t) => /^rpc:supply_(suggestion_counts|rate_suggestions)$/.test(t)).length, 0)
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  // Дата цены и автор (20261023), статус разбора службой osp-api (20261024).
  it('дата цены у каждой цены и фильтр по ней; администратору — кто поставил цену', async () => {
    const { page, context, errors } = await openPage('&reuse=1')
    try {
      const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)
      const shown = (name, vor) => page.getByLabel(price(name, vor)).count()
      const kran = rowOf(page, 'Кран шаровой Ду15', 'ОВ')
      await kran.locator('.sp-origin', { hasText: 'тендера № 445' }).waitFor({ timeout: 30000 })
      await page.getByRole('columnheader', { name: 'Дата цены, кто' }).waitFor()
      const iso = rowOf(page, 'Изоляция K-Flex 13×15', 'ОВ')
      assert.match(await iso.locator('.sp-date-cell').innerText(), /^\d\d\.\d\d\.\d{4}\s+Петров П\. П\.$/)
      assert.match(await kran.locator('.sp-date-cell').innerText(), /автоматически/)
      assert.match(await kran.locator('.sp-date-cell').getAttribute('title'), /поставил: автоматически \(цену поставил Петров П\. П\.\)/)

      // Своя цена — сегодняшний день и тот, кто вошёл.
      await enter(page.getByLabel(price(TRUBA, TWO)), '400')
      const truba = rowOf(page, TRUBA, TWO)
      await truba.locator('.sp-author', { hasText: 'Стендов С. С.' }).waitFor()
      const [y, m, d] = day(0).split('-')
      assert.match(await truba.locator('.sp-date-cell').innerText(), new RegExp(`^${d}\\.${m}\\.${y}`))

      // С позавчера — только сегодняшние цены; с 4 дней по 2 дня назад — только изоляция (3 дня), кран — 5 дней.
      await page.getByRole('button', { name: 'фильтр по дате цены' }).click()
      await page.getByLabel('Дата цены: с').fill(day(2))
      await page.waitForFunction(() => !document.querySelector('[aria-label^="Цена за единицу: Изоляция"]'))
      assert.equal(await shown(TRUBA, TWO), 1)
      assert.equal(await shown('Кран шаровой Ду15', 'ОВ'), 0)
      assert.equal(await shown('Хомут монтажный', 'ОВ'), 0, 'без цены — не попадает')
      await page.getByLabel('Дата цены: с').fill(day(4))
      await page.getByLabel('Дата цены: по').fill(day(2))
      await page.waitForFunction(() => !!document.querySelector('[aria-label^="Цена за единицу: Изоляция"]'))
      assert.equal(await shown(TRUBA, TWO), 0)
      assert.equal(await shown('Кран шаровой Ду15', 'ОВ'), 0)
      await page.getByRole('button', { name: 'сбросить' }).click()
      await page.waitForFunction(() => !!document.querySelector('[aria-label^="Цена за единицу: Хомут"]'))
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('без прав администратора — дата цены без автора', async () => {
    const { page, context, errors } = await openPage('&reuse=1&canEdit=0')
    try {
      await page.getByRole('columnheader', { name: 'Дата цены', exact: true }).waitFor()
      assert.match(await rowOf(page, 'Изоляция K-Flex 13×15', 'ОВ').locator('.sp-date-cell').innerText(), /^\d\d\.\d\d\.\d{4}$/)
      assert.equal(await page.locator('.sp-author').count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('реестр тендеров на материалы: статус расценки у всех тендеров — «ВОР не загрузился» с причиной, «нет ВОР», «загружается»', async () => {
    const { page, context, errors } = await open('&matTenders=1&importStates=1', '/tenders/materials')
    try {
      const link = (id) => page.locator(`a.tp-pricing-link[href$="/tenders/materials/${id}/pricing"]`)
      await link('mat-1').filter({ hasText: 'ВОР не загрузился' }).waitFor({ timeout: 120000 })
      assert.match(await link('mat-1').getAttribute('title'), /«ВОР_ЭОМ\.xlsx»: нет листа «Материалы»/)
      assert.match(await link('mat-1').getAttribute('class'), /is-warn/)
      assert.match(await link('mat-2').innerText(), /Расценка: нет ВОР/)
      assert.match(await link('mat-3').innerText(), /Расценка: загружается/)
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('файл, который служба osp-api не смогла разобрать, страница не скачивает — причина видна сразу, и без права правки', async () => {
    for (const q of ['&brokenFile=1&serverIssue=1', '&brokenFile=1&serverIssue=1&canEdit=0']) {
      const { page, context, errors } = await openPage(q)
      try {
        await page.getByText('ВОР из файла «ВОР_ЭОМ.xlsx» не загрузился: файл не читается', { exact: false }).waitFor()
        await page.waitForTimeout(400)
        const asked = await page.evaluate(() => window.__fakePresignRequests || [])
        assert.ok(!asked.some((k) => k.includes('ВОР_ЭОМ')), `скачивали: ${asked.join(', ')}`)
        assert.equal(await page.getByText('ещё не загружены в расценку', { exact: false }).count(), 0, q)
        assert.deepEqual(errors, [])
      } finally {
        await context.close()
      }
    }
  })

  // ── Цены из счёта / КП поставщика и документ-файл (миграция 20261025) ────────────────────────────────
  // Счёт в Excel: реквизиты над таблицей, шапка «№ · Наименование товара · Ед. · Кол-во · Цена с НДС · Сумма с НДС»,
  // труба записана иначе, чем в ВОР (похожая), кран — то же наименование, изоляция — уже с ценой, доставка и болт,
  // которого в ВОР нет.
  const supplierXlsx = () => {
    const ws = XLSX.utils.aoa_to_sheet([
      ['ООО «ТеплоСнаб», ИНН 7701234567'],
      ['Счёт на оплату № 15 от 14.10.2026'],
      [],
      ['№', 'Наименование товара', 'Ед.', 'Кол-во', 'Цена с НДС, руб.', 'Сумма с НДС, руб.'],
      [1, 'Труба медная 12,7 мм (бухта 15 м)', 'м', 1500, 980, 1470000],
      [2, 'Кран шаровой Ду 15', 'шт.', 48, '512,50', '24 600,00'],
      [3, 'Изоляция K-Flex 13x15', 'м', 1100, 99, 108900],
      [4, 'Доставка', 'усл', 1, 3000, 3000],
      [5, 'Болт М12х80', 'шт', 100, 15, 1500],
      ['', 'Итого:', '', '', '', 1608000],
      ['', 'В том числе НДС (22%):', '', '', '', 289967.21],
    ])
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Счёт')
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
  }
  const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  // Окно «Счета и КП тендера»: файл читается и загружается сразу, позиция ВОР и под ней строка счёта.
  const tenderDocs = (page) => page.getByRole('dialog', { name: 'Счета и КП тендера' })
  const openTenderDocs = async (page) => {
    await page.getByRole('button', { name: /^Счета и КП/ }).click()
    await tenderDocs(page).locator('input[type=file]').waitFor({ state: 'attached' })
    return tenderDocs(page)
  }
  // Файлы тендера (24.11.2026) — не плашками над таблицей, а в окне «Документы тендера» по кнопке «Документы» в шапке окна.
  const filesDialog = (page) => page.getByRole('dialog', { name: 'Документы тендера' })
  const openFiles = async (docs) => {
    const files = filesDialog(docs.page())
    if (!(await files.count())) await docs.getByRole('button', { name: /^Документы тендера/ }).click()
    await files.waitFor()
    return files
  }
  const closeFiles = async (docs) => {
    const files = filesDialog(docs.page())
    if (!(await files.count())) return
    await files.getByRole('button', { name: 'Закрыть окно документов' }).click()
    await files.waitFor({ state: 'detached' })
  }
  const uploadsOf = (docs) => docs.getByRole('list', { name: 'Загружаемые файлы' })
  const closeTenderDocs = async (page) => {
    await closeFiles(tenderDocs(page))
    await tenderDocs(page).getByRole('button', { name: 'Закрыть', exact: true }).click()
    await tenderDocs(page).waitFor({ state: 'detached' })
  }
  // Строки выбора; обзор строк одного документа (tbody.sp-td-state, 01.12.2026) — отдельно.
  const pickRow = (docs, text) => docs.locator('.sp-td-table tbody:not(.sp-td-state) tr', { hasText: text })
  const stateRow = (docs, text) => docs.locator('.sp-td-table tbody.sp-td-state tr', { hasText: text })
  const applyBox = (row) => row.getByRole('checkbox', { name: /^Применить цену/ })

  it('счёт (Excel): позиция ВОР полужирным, строка счёта под ней, единицы совпадают; свежий документ заменяет свою цену; применённое больше не показывается', async () => {
    const { page, context, errors } = await openPage()
    try {
      const docs = await openTenderDocs(page)
      await docs.locator('input[type=file]').setInputFiles({ name: 'Счёт 15 ТеплоСнаб.xlsx', mimeType: XLSX_MIME, buffer: supplierXlsx() })
      const pipe = pickRow(docs, 'Труба медная 12,7 мм (бухта 15 м)')
      await pipe.waitFor({ timeout: 60000 })
      // Построчной проверки и переключателей больше нет.
      assert.equal(await docs.getByRole('button', { name: /Проверить построчно/ }).count(), 0)
      assert.equal(await docs.getByRole('radio').count(), 0)
      assert.equal(await docs.locator('.sp-filter').count(), 0)
      // Позиция — полужирным, строка счёта — обычным; файл — мелко; отличия подсвечены.
      assert.equal((await pipe.locator('b.sp-td-name').innerText()).trim(), TRUBA)
      assert.equal(await pipe.locator('.sp-td-line b').count(), 0)
      assert.match(await pipe.locator('.sp-td-line .sp-td-diff').allInnerTexts().then((x) => x.join(' ')), /бухта/)
      assert.match(await pipe.locator('.sp-td-line .sp-td-file').innerText(), /Счёт 15 ТеплоСнаб\.xlsx/)
      // 01.12.2026: в окне один документ (только что загружен) — строка документа слева, позиция ВОР справа, вровень, с подписями;
      // строка счёта — на подложке. Несколько документов — как с 27.11: позиция сверху, строка под ней (ниже, «Цены из»).
      assert.deepEqual(await pipe.locator('.sp-td-side').allInnerTexts(), ['В счёте', 'ВОР'])
      const posBox = await pipe.locator('.sp-td-pos b.sp-td-name').boundingBox()
      const lineBox = await pipe.locator('.sp-td-line .sp-td-name').boundingBox()
      assert.ok(posBox.x >= lineBox.x + lineBox.width, 'позиция ВОР — справа от строки документа')
      assert.ok(Math.abs(lineBox.y - posBox.y) <= 3, `вровень: ${lineBox.y} и ${posBox.y}`)
      assert.notEqual(await pipe.locator('.sp-td-line').evaluate((el) => getComputedStyle(el).backgroundColor),
        await pipe.locator('td.sp-td-cmp').evaluate((el) => getComputedStyle(el).backgroundColor), 'строка счёта — на своей подложке')
      assert.deepEqual(await docs.locator('.sp-td-table thead th').allInnerTexts().then((x) => x.slice(1, 3)), ['Строка документа и позиция ВОР', 'Ед. изм.'])
      assert.match(await pipe.locator('.sp-td-pos .sp-td-meta').getAttribute('title'), /ВК: 200 м/)
      assert.match(plain(await pipe.locator('.sp-td-pos .sp-td-meta').innerText()), /1700м·2ВОР/)
      // Единицы совпадают — статус; цена — с доставкой документа (+0,2 %).
      await pipe.locator('.sp-td-unit.is-ok').waitFor()
      assert.equal(plain(await pipe.locator('.sp-td-price').innerText()), '981,83')
      assert.equal(await applyBox(pipe).isChecked(), true)
      // Кран — та же позиция: из двух кранов ВОР — той же ед. изм.
      const kran = pickRow(docs, 'Кран шаровой Ду 15')
      assert.equal((await kran.locator('b.sp-td-name').innerText()).trim(), 'Кран шаровой Ду15')
      assert.equal(await applyBox(kran).isChecked(), true)
      // Своя цена, введённая вручную (18.11.2026: ручная важнее документа), — последним блоком, видно, что заменится, сама не
      // отмечена; заменить может человек — отметкой в строке или галочкой блока.
      const iso = pickRow(docs, 'Изоляция K-Flex 13x15')
      assert.match(await iso.locator('.sp-td-now.is-manual').innerText(), /96,00[\s\S]*введена вручную/)
      assert.equal(await applyBox(iso).isChecked(), false)
      const blocks = await docs.locator('.sp-td-group .sp-td-block-title').allInnerTexts()
      assert.deepEqual(blocks, ['Не расценены', 'Заменят цены, введённые вручную', 'Лишние — без позиции ВОР'])
      const manualAll = docs.getByRole('checkbox', { name: 'Отметить все: Заменят цены, введённые вручную' })
      await manualAll.check()
      assert.equal(await applyBox(iso).isChecked(), true)
      await manualAll.uncheck()
      assert.equal(await applyBox(iso).isChecked(), false)
      await applyBox(iso).check()
      // Обзор документа (01.12.2026, только просмотр): болт — «лишний», позиции нет, ни отметки, ни выбора. Поиск по документу —
      // фильтр. Позиции ВОР без цены из счетов — кнопкой в шапке окна (подсвечена, пока есть не расценённые).
      const bolt = stateRow(docs, 'Болт М12х80')
      assert.equal(await applyBox(bolt).count(), 0)
      assert.equal(await bolt.locator('button:not(.sp-td-file), input').count(), 0, 'в обзоре нет выбора: только файл открыть')
      assert.match(await bolt.innerText(), /позиции нет/)
      const docFind = docs.getByRole('searchbox', { name: 'Найти строку документа или позицию ВОР' })
      await docFind.fill('болт')
      await docs.getByText('В документе ничего не нашли').waitFor({ state: 'detached' })
      await docFind.fill('нет такого')
      await docs.getByText('В документе ничего не нашли').waitFor()
      await docFind.fill('')
      const unplacedBtn = docs.getByRole('button', { name: /^Позиции ВОР без цены из счетов: не расценено \d+ из \d+$/ })
      await unplacedBtn.waitFor()
      assert.match(await unplacedBtn.getAttribute('class'), /is-attn/)

      await docs.getByRole('button', { name: 'Применить цены: 3' }).click()
      await docs.waitFor({ state: 'detached', timeout: 30000 })
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.filter((r) => r.tender_id === 'tender-p').length === 4)
      assert.equal((await rateOf(page, 'Труба медная Ø12,7', 'ОВ')).supply_price, 981.83)
      assert.equal((await rateOf(page, TRUBA, 'ВК')).supply_price, 981.83)
      const iRate = await rateOf(page, 'Изоляция K-Flex 13×15', 'ОВ')
      assert.equal(iRate.id, 'rate-p-3', 'своя цена заменена по версии строки')
      assert.equal(await rateOf(page, 'Кран шаровой Ду15', 'ВК'), null)

      // Файл — в хранилище документов основного тендера, своей категорией, и документом четырёх позиций.
      const doc = await page.evaluate(() => window.__fakeDb.s3_documents.find((d) => d.doc_category === 'supply_doc'))
      assert.deepEqual([doc.owner_type, doc.owner_id, doc.file_name], ['tender', 'tender-p', 'Счёт 15 ТеплоСнаб.xlsx'])
      await page.waitForFunction(() => window.__fakeDb.tender_supply_links.length === 4)
      const links = await page.evaluate(() => window.__fakeDb.tender_supply_links)
      assert.ok(links.every((l) => l.s3_document_id === doc.id && l.url == null), JSON.stringify(links))
      await page.getByText('Цен записано: 4', { exact: false }).waitFor()
      const open = rowOf(page, TRUBA, TWO).getByRole('button', { name: `Открыть файл документа «Счёт 15 ТеплоСнаб.xlsx» к «${TRUBA}»` })
      await open.click()
      await page.locator('.s3-doc-modal-title', { hasText: 'Счёт 15 ТеплоСнаб.xlsx' }).waitFor()
      await page.locator('.s3-doc-modal-close').click()
      await page.locator('.s3-doc-modal').waitFor({ state: 'detached' })

      // Цена уже стоит правильно — такой строки в окне нет.
      const again = await openTenderDocs(page)
      await again.getByText('Все цены из документов уже стоят в расценке.').waitFor()
      // Строк выбора нет; документ у тендера один — обзор: вошедшие строки с позицией и «цена стоит», болт — лишний.
      assert.equal(await again.getByRole('checkbox', { name: /^Применить цену/ }).count(), 0)
      assert.deepEqual(await again.locator('.sp-td-block-title').allInnerTexts(), ['Вошли в расценку', 'Лишние — без позиции ВОР'])
      assert.match(await stateRow(again, 'Кран шаровой Ду 15').innerText(), /Кран шаровой Ду15[\s\S]*цена стоит/)
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('цены из КП в PDF: текст читает pdf.js в отдельном потоке; «Цена без НДС» — НДС сверху, можно поправить; скан без текста — понятный отказ', async () => {
    const maker = await browser.newPage()
    await maker.setContent(`<html><head><meta charset="utf-8"><style>body{font:10pt Arial,sans-serif}table{border-collapse:collapse}
      td,th{border:1px solid #000;padding:2px 6px;vertical-align:bottom}.r{text-align:right;white-space:nowrap}</style></head><body>
      <h3>Коммерческое предложение № 7</h3>
      <table><tr><th>№ п/п</th><th>Наименование</th><th>Ед. изм.</th><th>Кол-во</th><th>Цена без НДС, руб.</th><th>Сумма без НДС, руб.</th></tr>
      <tr><td>1</td><td style="width:14em">Кран шаровой полнопроходной латунный муфтовый Ду15 PN40</td><td>шт</td><td class="r">48</td><td class="r">1 000,00</td><td class="r">48 000,00</td></tr>
      <tr><td>2</td><td>Хомут монтажный</td><td>шт</td><td class="r">200</td><td class="r">35,50</td><td class="r">7 100,00</td></tr>
      </table><p>Итого без НДС: 55 100,00. НДС 22%: 12 122,00. Всего с НДС: 67 222,00</p></body></html>`)
    const pdf = await maker.pdf({ format: 'A4' })
    await maker.setContent('<html><body><svg width="400" height="200"><rect width="400" height="200" fill="#ccc"/></svg></body></html>')
    const scan = await maker.pdf({ format: 'A4' })
    await maker.close()
    const { page, context, errors } = await openPage()
    try {
      const docs = await openTenderDocs(page)
      await docs.locator('input[type=file]').setInputFiles({ name: 'скан.pdf', mimeType: 'application/pdf', buffer: scan })
      // Почему цен нет — у файла в окне документов (24.11.2026: не плашкой над таблицей).
      await (await openFiles(docs)).locator('tr', { hasText: 'скан.pdf' }).getByText('скан или фото: текст не распознался', { exact: false }).waitFor({ timeout: 60000 })
      await closeFiles(docs)
      await docs.locator('input[type=file]').setInputFiles({ name: 'КП 7.pdf', mimeType: 'application/pdf', buffer: pdf })
      const kran = pickRow(docs, 'Кран шаровой полнопроходной')
      await kran.waitFor({ timeout: 60000 })
      // Похоже не наверняка — пометка; то же наименование — без пометок. «Без НДС» — к цене НДС 22 %: 1 000 → 1 220.
      assert.match(await kran.locator('.sp-td-line').innerText(), /похоже на \d+ %/)
      assert.equal(await pickRow(docs, 'Хомут монтажный').locator('.sp-td-tag').count(), 0)
      assert.equal(plain(await kran.locator('.sp-td-price').innerText()), '1220,00')
      assert.equal(plain(await pickRow(docs, 'Хомут монтажный').locator('.sp-td-price').innerText()), '43,31')
      // Документ понят неверно — поправить у файла (в окне документов): цены пересчитываются и запоминаются.
      const vat = (await openFiles(docs)).getByLabel('НДС в ценах: КП 7.pdf')
      assert.equal(await vat.inputValue(), 'net')
      await vat.selectOption('gross')
      await page.waitForFunction(() => /1000,00/.test(document.querySelector('.sp-td-table')?.innerText.replace(/\s/g, '') || ''))
      await vat.selectOption('net')
      await page.waitForFunction(() => /1220,00/.test(document.querySelector('.sp-td-table')?.innerText.replace(/\s/g, '') || ''))
      await closeFiles(docs)
      await docs.getByRole('button', { name: 'Применить цены: 2' }).click()
      await docs.waitFor({ state: 'detached', timeout: 30000 })
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.some((r) => r.material_name === 'Хомут монтажный'))
      assert.equal((await rateOf(page, 'Хомут монтажный', 'ОВ')).supply_price, 43.31)
      assert.equal((await rateOf(page, 'Кран шаровой Ду15', 'ОВ')).supply_price, 1220)
      assert.deepEqual(await page.evaluate(() => window.__fakeDb.s3_documents.filter((d) => d.doc_category === 'supply_doc').map((d) => d.file_name).sort()), ['КП 7.pdf', 'скан.pdf'])
      await page.waitForFunction(() => window.__fakeDb.tender_supply_links.filter((l) => l.s3_document_id).length >= 2)

      // Тендер № 704: документ уже применён, НДС у него поменяли — цены из этого же документа предлагаются заново и отмечены.
      const again = await openTenderDocs(page)
      await again.getByText('Все цены из документов уже стоят в расценке.').waitFor()
      await (await openFiles(again)).getByLabel('НДС в ценах: КП 7.pdf').selectOption('gross')
      await again.getByText('НДС в «КП 7.pdf» изменён', { exact: false }).waitFor()
      await closeFiles(again)
      const hom = pickRow(again, 'Хомут монтажный')
      await hom.waitFor()
      assert.match(await hom.locator('.sp-td-now.is-doc').innerText(), /43,31[\s\S]*из этого же документа/)
      assert.equal(await applyBox(hom).isChecked(), true)
      assert.deepEqual(await again.locator('.sp-td-group .sp-td-block-title').allInnerTexts(), ['Заменят цены из документов'])
      await again.getByText('НДС в «КП 7.pdf» изменён', { exact: false }).waitFor()
      await again.getByRole('button', { name: 'Применить цены: 2' }).click()
      await again.waitFor({ state: 'detached', timeout: 30000 })
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.some((r) => r.material_name === 'Хомут монтажный' && Number(r.supply_price) === 35.5))
      assert.equal((await rateOf(page, 'Кран шаровой Ду15', 'ОВ')).supply_price, 1000)
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  // Доставка позиции (миграция 20261120, стенд delivery=1 — колонки есть, триггер считает как база).
  const deliveryCell = (page, name, vor, mode = 'за единицу') => page.getByLabel(`Доставка ${mode}: ${name} (${vorText(vor)})`)
  const deliveryMode = (page, name, vor) => page.getByLabel(`Доставка за единицу или на позицию: ${name} (${vorText(vor)})`)
  const rateWhen = (page, test, arg) => page.waitForFunction(test, arg, { timeout: 30000 })

  it('доставка: за единицу и на позицию, цена с доставкой и итог; смена вида — та же доставка; итог вводится с доставкой; без цены — закрыта', async () => {
    const { page, context, errors } = await openPage('&delivery=1')
    try {
      // Пока доставки нет ни у одной цены — колонка скрыта, открывается кнопкой.
      assert.equal(await page.locator('.sp-table th', { hasText: 'Доставка, ₽' }).count(), 0)
      await page.getByRole('button', { name: 'показать доставку' }).click()
      await page.locator('.sp-table th', { hasText: 'Доставка, ₽' }).waitFor()
      const iso = 'Изоляция K-Flex 13×15'
      const row = rowOf(page, iso, 'ОВ')
      const isoRate = () => page.evaluate(() => window.__fakeDb.tender_vor_supply_rates.find((r) => r.id === 'rate-p-3'))
      const parts = (r) => [r.price_input, r.input_value, r.delivery_input, r.delivery_value, r.supply_price, r.supply_total]

      // 96 за ед., объём 1 100: доставка 4 за ед. → цена позиции 100, итог 110 000; в поле цены — по-прежнему 96.
      await enter(deliveryCell(page, iso, 'ОВ'), '4')
      await rateWhen(page, () => window.__fakeDb.tender_vor_supply_rates.find((r) => r.id === 'rate-p-3').delivery_value === 4)
      assert.deepEqual(parts(await isoRate()), ['unit', 96, 'unit', 4, 100, 110000])
      assert.equal(plain(await page.getByLabel(price(iso, 'ОВ')).inputValue()), '96,00')
      assert.equal(plain(await page.getByLabel(sum(iso, 'ОВ')).inputValue()), '110000,00')
      assert.match(plain(await row.innerText()), /сдоставкой100,00/)
      assert.match(plain(await row.innerText()), /напозицию4400,00/)

      // «На позицию» — та же доставка суммой: 4 × 1 100 = 4 400, цена и итог те же.
      await deliveryMode(page, iso, 'ОВ').selectOption('total')
      await rateWhen(page, () => window.__fakeDb.tender_vor_supply_rates.find((r) => r.id === 'rate-p-3').delivery_input === 'total')
      assert.deepEqual(parts(await isoRate()), ['unit', 96, 'total', 4400, 100, 110000])
      // Своя сумма доставки: 1 100 на позицию → 1 за ед., цена 97, итог 106 700.
      await enter(deliveryCell(page, iso, 'ОВ', 'на позицию'), '1100')
      await rateWhen(page, () => window.__fakeDb.tender_vor_supply_rates.find((r) => r.id === 'rate-p-3').delivery_value === 1100)
      assert.deepEqual(parts(await isoRate()), ['unit', 96, 'total', 1100, 97, 106700])
      assert.match(plain(await row.innerText()), /заед\.1,00/)

      // «Итого» — с доставкой: ввели 110 000 → сумма материала 108 900 (99 за ед.), доставка та же.
      await enter(page.getByLabel(sum(iso, 'ОВ')), '110000')
      await rateWhen(page, () => window.__fakeDb.tender_vor_supply_rates.find((r) => r.id === 'rate-p-3').price_input === 'total')
      assert.deepEqual(parts(await isoRate()), ['total', 108900, 'total', 1100, 100, 110000])
      assert.equal(plain(await page.getByLabel(price(iso, 'ОВ')).inputValue()), '99,00')
      // Убрали доставку — цена позиции без неё.
      await enter(deliveryCell(page, iso, 'ОВ', 'на позицию'), '')
      await rateWhen(page, () => window.__fakeDb.tender_vor_supply_rates.find((r) => r.id === 'rate-p-3').delivery_input === null)
      assert.deepEqual(parts(await isoRate()), ['total', 108900, null, null, 99, 108900])

      // Хомут: цены нет — доставка закрыта; после цены — только за единицу (объёма в ВОР нет).
      assert.equal(await deliveryCell(page, 'Хомут монтажный', 'ОВ').isDisabled(), true)
      await enter(page.getByLabel(price('Хомут монтажный', 'ОВ')), '35')
      await rateWhen(page, () => window.__fakeDb.tender_vor_supply_rates.some((r) => r.material_name === 'Хомут монтажный'))
      await page.waitForFunction((l) => !document.querySelector(`[aria-label="${l}"]`)?.disabled, 'Доставка за единицу: Хомут монтажный (ВОР «ОВ»)')
      assert.equal(await deliveryMode(page, 'Хомут монтажный', 'ОВ').locator('option[value=total]').isDisabled(), true)
      await enter(deliveryCell(page, 'Хомут монтажный', 'ОВ'), '5')
      await rateWhen(page, () => window.__fakeDb.tender_vor_supply_rates.find((r) => r.material_name === 'Хомут монтажный').delivery_value === 5)
      assert.equal((await rateOf(page, 'Хомут монтажный', 'ОВ')).supply_price, 40)

      // Труба — строка из двух ВОР: доставка за единицу — обоим (у ВК свой объём), на позицию — по объёму.
      await enter(page.getByLabel(price(TRUBA, TWO)), '412,5')
      await rateWhen(page, () => window.__fakeDb.tender_vor_supply_rates.filter((r) => Number(r.supply_price) === 412.5).length === 2)
      await enter(deliveryCell(page, TRUBA, TWO), '10')
      await rateWhen(page, () => window.__fakeDb.tender_vor_supply_rates.filter((r) => r.delivery_value === 10).length === 2)
      const vk = await rateOf(page, TRUBA, 'ВК')
      assert.deepEqual([vk.input_value, vk.delivery_input, vk.supply_price, vk.supply_total], [412.5, 'unit', 422.5, 84500])
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('без колонок доставки (миграция 20261120 не применена) — колонки нет, цены пишутся как раньше', async () => {
    const { page, context, errors } = await openPage()
    try {
      await page.getByLabel(price('Изоляция K-Flex 13×15', 'ОВ')).waitFor()
      assert.equal(await page.locator('.sp-table th', { hasText: 'Доставка, ₽' }).count(), 0)
      await page.locator('.sp-table th', { hasText: 'Цена за ед. с доставкой и НДС, ₽' }).waitFor()
      await enter(page.getByLabel(price('Кран шаровой Ду15', 'ОВ')), '500')
      await rateWhen(page, () => window.__fakeDb.tender_vor_supply_rates.some((r) => r.material_name === 'Кран шаровой Ду15' && r.estimate_name === 'ОВ'))
      const kran = await rateOf(page, 'Кран шаровой Ду15', 'ОВ')
      assert.ok(!('delivery_input' in kran) && !('delivery_value' in kran), 'доставка не пишется')
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('счёт с доставкой: строка «Доставка» — по позициям пропорционально сумме, в цене позиции; колонка «Доставка» не заполняется', async () => {
    const maker = await browser.newPage()
    await maker.setContent(`<html><head><meta charset="utf-8"><style>body{font:7pt Arial,sans-serif}table{border-collapse:collapse;width:170mm;table-layout:fixed}
      td,th{border:1px solid #000;padding:0 2px;vertical-align:top;line-height:1.15}th{background:#ccc;font-weight:normal}.r{text-align:right}</style></head><body>
      <h3>Коммерческое предложение № 10068</h3>
      <table><tr><th style="width:5mm">№</th><th style="width:14mm">Артикул</th><th style="width:40mm">Наименование</th><th style="width:7mm">Ед.</th>
      <th style="width:14mm">Кол-во</th><th style="width:20mm">Цена, шт с<br>НДС</th><th>Сумма, руб. с<br>НДС</th></tr>
      <tr><td>1</td><td>13015</td><td>Изоляция K-Flex 13×15 трубная, вспененный каучук</td><td>м</td><td class="r">1 100</td><td class="r">101,00</td><td class="r">111 100,00</td></tr>
      <tr><td>2</td><td>22018</td><td>Кран шаровой Ду15 латунный муфтовый</td><td>шт</td><td class="r">48</td><td class="r">500,00</td><td class="r">24 000,00</td></tr>
      <tr><td>3</td><td></td><td>Доставка товара (без разгрузочных работ)</td><td>шт</td><td class="r">1</td><td class="r">6 755,00</td><td class="r">6 755,00</td></tr>
      </table><p style="text-align:right"><b>Итого: 141 855,00</b><br><b>В том числе НДС: 25 580,08</b></p></body></html>`)
    const pdf = await maker.pdf({ format: 'A4' })
    await maker.close()
    const { page, context, errors } = await openPage('&delivery=1')
    try {
      const docs = await openTenderDocs(page)
      await docs.locator('input[type=file]').setInputFiles({ name: 'КП 10068.pdf', mimeType: 'application/pdf', buffer: pdf })
      const kranRow = pickRow(docs, 'Кран шаровой Ду15 латунный')
      await kranRow.waitFor({ timeout: 60000 })
      // Доставка 6 755 = 5 % суммы товаров: к цене кранов +25.
      assert.equal(plain(await kranRow.locator('.sp-td-price').innerText()), '525,00')
      await applyBox(kranRow).check()
      await docs.getByRole('button', { name: /^Применить цены:/ }).click()
      await docs.waitFor({ state: 'detached', timeout: 30000 })
      await rateWhen(page, () => window.__fakeDb.tender_vor_supply_rates.some((r) => r.material_name === 'Кран шаровой Ду15' && r.estimate_name === 'ОВ'))
      const kran = await rateOf(page, 'Кран шаровой Ду15', 'ОВ')
      assert.deepEqual([kran.input_value, kran.delivery_input, kran.delivery_value, kran.supply_price], [525, null, null, 525])
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  // Второй поставщик: те же материалы своими словами и дешевле, без доставки.
  const supplierXlsx2 = () => {
    const ws = XLSX.utils.aoa_to_sheet([
      ['ООО «Климат-Опт»'],
      ['Коммерческое предложение № 3'],
      ['№', 'Наименование', 'Ед. изм.', 'Кол-во', 'Цена с НДС', 'Сумма с НДС'],
      [1, 'Кран шаровой латунный Ду15 PN40', 'шт', 48, 500, 24000],
      [2, 'Изоляция K-Flex ST 13x15', 'м', 1100, 101, 111100],
      ['', 'Итого', '', '', '', 135100],
    ])
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'КП')
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
  }
  const offerDoc = (page, name) => page.evaluate((n) => {
    const d = window.__fakeDb.s3_documents.find((x) => x.doc_category === 'supply_doc' && x.file_name === n)
    return d ? { ...d, offer: d.notes ? JSON.parse(d.notes) : null } : null
  }, name)
  const similarBtn = (row) => row.locator('.sp-similar-btn')

  it('другая строка и отказ — при файле: «нет в счетах» больше не предлагается; строке без позиции указать позицию поиском; цены не пишутся, пока не применили; «Взять» — цена и файл', async () => {
    const { page, context, errors } = await openPage()
    try {
      const ratesBefore = await page.evaluate(() => window.__fakeDb.tender_vor_supply_rates.length)
      const docs = await openTenderDocs(page)
      await docs.locator('input[type=file]').setInputFiles({ name: 'Счёт 15 ТеплоСнаб.xlsx', mimeType: XLSX_MIME, buffer: supplierXlsx() })
      const pipe = pickRow(docs, 'Труба медная 12,7')
      await pipe.waitFor({ timeout: 60000 })
      // Трубу — это не она: строка больше не предлагается и уходит в «без позиции».
      await pipe.getByRole('button', { name: 'другая строка' }).click()
      await pipe.getByRole('searchbox', { name: `Найти строку счёта для «${TRUBA}»` }).waitFor()
      await pipe.getByRole('button', { name: 'нет в счетах — не предлагать эту строку' }).click()
      // Строка уходит из выбора в обзор документа: «лишняя», позиции нет.
      await pipe.waitFor({ state: 'detached' })
      assert.match(await stateRow(docs, 'Труба медная 12,7').innerText(), /позиции нет/)
      // Окно позиций без цены из счетов (01.12.2026): позиция слева, строки счетов справа. Отвергнутая строка трубе не предлагается;
      // строку, чья цена уже у другой позиции, взять можно. Окно не закрывается само: «взята строка» и «отменить».
      await docs.getByRole('button', { name: /^Позиции ВОР без цены из счетов: не расценено \d+ из \d+$/ }).click()
      const unplaced = page.getByRole('dialog', { name: 'Позиции ВОР без цены из счетов' })
      const trubaRow = unplaced.locator('.sp-un-table > tbody > tr', { has: page.locator('td.sp-un-line', { hasText: TRUBA }) })
      await trubaRow.first().waitFor()
      assert.equal(await trubaRow.first().locator('.sp-un-opt', { hasText: 'Труба медная 12,7 мм (бухта 15 м)' }).count(), 0, 'отвергнутая строка не предлагается')
      const status = unplaced.getByRole('status')
      const statusText = await status.innerText()
      const left = Number(statusText.match(/не расценено: (\d+)/)[1])
      const tail = statusText.replace(/^не расценено: \d+/, '')
      await trubaRow.first().getByRole('searchbox', { name: `Найти строку счёта для «${TRUBA}»` }).fill('кран')
      const kranOpt = trubaRow.first().locator('.sp-un-found .sp-td-opt', { hasText: 'Кран шаровой Ду 15' })
      await kranOpt.getByText('цена уже стоит у другой позиции').waitFor()
      await kranOpt.click()
      await trubaRow.first().getByText(/Взята строка: Кран шаровой Ду 15/).waitFor()
      await status.getByText(`не расценено: ${left - 1}${tail} · взято сейчас: 1`).waitFor()
      await trubaRow.first().getByRole('button', { name: 'отменить' }).click()
      await status.getByText(`не расценено: ${left}${tail}`, { exact: true }).waitFor()
      // Строку болта (лишняя в документе) — хомуту: поиском по строкам счетов у позиции.
      const xomutDlg = unplaced.locator('.sp-un-table > tbody > tr', { has: page.locator('td.sp-un-line', { hasText: 'Хомут монтажный' }) }).first()
      await xomutDlg.getByRole('searchbox', { name: 'Найти строку счёта для «Хомут монтажный»' }).fill('болт')
      await xomutDlg.locator('.sp-un-found .sp-td-opt', { hasText: 'Болт М12х80' }).click()
      await xomutDlg.getByText(/Взята строка: Болт М12х80/).waitFor()
      await page.keyboard.press('Escape')
      await unplaced.waitFor({ state: 'detached' })
      assert.equal(await docs.isVisible(), true, 'Escape закрыл только окно позиций без цены')
      // Хомут с болтом — в таблице выбора, отмечен.
      const xomutRow = pickRow(docs, 'Хомут монтажный')
      await xomutRow.waitFor()
      assert.match(await xomutRow.innerText(), /Болт М12х80/)
      assert.equal(await applyBox(xomutRow).isChecked(), true)
      await page.waitForFunction(() => {
        const d = window.__fakeDb.s3_documents.find((x) => x.doc_category === 'supply_doc')
        return d?.notes && JSON.parse(d.notes).lines.find((l) => l.n === 'Болт М12х80').k
      })
      await closeTenderDocs(page)
      assert.equal(await page.evaluate(() => window.__fakeDb.tender_vor_supply_rates.length), ratesBefore, 'цены не записаны')
      assert.equal(await page.evaluate(() => window.__fakeDb.tender_supply_links.length), 0, 'документ позициям не прикреплён')
      const doc = await offerDoc(page, 'Счёт 15 ТеплоСнаб.xlsx')
      const byName = Object.fromEntries(doc.offer.lines.map((l) => [l.n, l]))
      assert.ok(byName['Труба медная 12,7 мм (бухта 15 м)'].kn?.length, 'отказ запомнен при файле')
      assert.ok(byName['Болт М12х80'].k, 'выбранная позиция запомнена при файле')
      assert.equal(byName['Кран шаровой Ду 15'].p, 513.46, 'цена — с доставкой')

      // В таблице: хомут без цены — «похожие цены: 1» (строка болта); труба — нигде; изоляция расценена — «цены поставщиков».
      const xomut = rowOf(page, 'Хомут монтажный', 'ОВ')
      assert.equal(plain(await similarBtn(xomut).innerText()), 'похожиецены:1')
      assert.equal(await similarBtn(rowOf(page, TRUBA, TWO)).count(), 0)
      assert.equal(plain(await similarBtn(rowOf(page, 'Изоляция K-Flex 13×15', 'ОВ')).innerText()), 'ценыпоставщиков:1')
      await similarBtn(xomut).click()
      const menu = page.getByRole('dialog', { name: 'Цены: Хомут монтажный' })
      const offer = menu.getByRole('region', { name: 'Та же позиция' }).locator('[data-item]', { hasText: 'Болт М12х80' })
      await offer.getByText('выбрано вручную').waitFor()
      await offer.getByText('счёт / КП тендера').waitFor()
      assert.match(plain(await offer.locator('.sp-pw-price').innerText()), /^15,03₽/)
      await offer.getByRole('button', { name: /Взять цену 15,03/ }).click()
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.some((r) => r.material_name === 'Хомут монтажный' && r.estimate_name === 'ОВ'))
      const r = await rateOf(page, 'Хомут монтажный', 'ОВ')
      assert.deepEqual([r.supply_price, r.source_kind ?? null], [15.03, null], 'своя цена, не копия из другого тендера')
      await page.waitForFunction((id) => window.__fakeDb.tender_supply_links.some((l) => l.material_name === 'Хомут монтажный' && l.s3_document_id === id), doc.id)
      // Взятая цена — та же, что в документе: больше не предлагается.
      await similarBtn(rowOf(page, 'Хомут монтажный', 'ОВ')).waitFor({ state: 'detached' })
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  // 27.11.2026 (просьба пользователя): подсказок больше трёх (6 и «ещё»), похожесть — цветом, отличия — жёлтым; окно не тормозит: строки
  // порциями, выбор отмечается сразу, пересчёт — следом. 01.12.2026: окно — позиции ВОР без цены из счетов (у bigPricing треть
  // расценена вручную — тоже не из счетов), справа — строки счетов (bigUnplaced — счёт, строкам которого позиция сама не нашлась);
  // строки этого счёта без позиции — внизу таблицы окна «Счета и КП» (документ у тендера один) с похожими позициями.
  it('позиции без цены из счетов: больше трёх подсказок, похожесть цветом, отличия жёлтым; строки порциями; выбор отмечается сразу', async () => {
    const { page, context, errors } = await openPage('&bigPricing=300&bigUnplaced=60')
    try {
      const docs = await openTenderDocs(page)
      // Документ один — обзор: все его строки «лишние» (позиции нет), порциями по 40, без кнопок выбора.
      const docBlock = docs.locator('tbody.sp-td-state.is-extra')
      await docBlock.locator('.sp-td-block-title', { hasText: 'Лишние — без позиции ВОР' }).waitFor({ timeout: 120000 })
      assert.equal(await docBlock.locator('td.sp-td-cmp').count(), 40)
      await docBlock.getByRole('button', { name: 'Показать ещё 20 из 20' }).waitFor()
      assert.equal(await docBlock.getByRole('searchbox').count(), 0, 'в обзоре выбора нет')
      // На кнопке — не расценённые (две трети), всего — с ценой не из счёта (треть введена вручную).
      const btn = docs.getByRole('button', { name: /^Позиции ВОР без цены из счетов: не расценено \d+ из \d+$/ })
      await btn.waitFor()
      const [, emptyN, total] = (await btn.getAttribute('aria-label')).match(/не расценено (\d+) из (\d+)/).map(Number)
      assert.deepEqual([emptyN, total], [200, 300])
      assert.equal(plain(await btn.innerText()), 'Безценыизсчетов200')
      await btn.click()
      const unplaced = page.getByRole('dialog', { name: 'Позиции ВОР без цены из счетов' })
      const rows = unplaced.locator('.sp-un-table > tbody > tr:not(.sp-un-more):not(.sp-un-sec-head)')
      await rows.first().waitFor()
      // Сверху — «Не расценены» порциями (40 и «Показать ещё»); «С ценой не из счетов» свёрнут, раскрывается по кнопке.
      assert.deepEqual(await unplaced.locator('.sp-un-sec-head .sp-td-block-title').allInnerTexts(), ['Не расценены', 'С ценой не из счетов'])
      assert.equal(await rows.count(), 40)
      await unplaced.getByRole('button', { name: `Показать ещё 40 из ${emptyN - 40}` }).waitFor()
      assert.match(await rows.first().locator('td.sp-un-line').innerText(), /нет цены/)
      const others = unplaced.getByRole('button', { name: /^С ценой не из счетов/ })
      assert.equal(await others.getAttribute('aria-expanded'), 'false')
      await others.click()
      const priced = rows.filter({ has: page.locator('td.sp-un-line', { hasText: 'Материал 1.1 — ' }) })
      await priced.getByText(/сейчас 100,00 ₽ — не из счёта/).waitFor()
      await others.click()
      await priced.waitFor({ state: 'detached' })
      assert.equal(await others.getAttribute('aria-expanded'), 'false')
      // Позиция Ø59 (тот же размер, что у отводов счёта): подсказки — строки счёта, похожесть цветом.
      const pipe = rows.filter({ has: page.locator('td.sp-un-line', { hasText: 'Материал 1.3 — ' }) })
      const pos = pipe.locator('td.sp-un-line')
      assert.equal(await pos.evaluate((el) => getComputedStyle(el).verticalAlign), 'middle')
      assert.equal(await pos.locator('.sp-td-name').evaluate((el) => getComputedStyle(el).fontWeight), '600')
      const opts = pipe.locator('.sp-un-opt')
      await opts.first().waitFor()
      assert.ok(await opts.count() <= 6)
      for (const chip of await pipe.locator('.sp-un-score:not(.is-words)').all()) {
        const pct = Number((await chip.innerText()).match(/(\d+) %/)[1])
        const tone = pct >= 60 ? 'is-high' : pct >= 45 ? 'is-mid' : 'is-low'
        assert.match(await chip.getAttribute('class'), new RegExp(tone), `${pct} %`)
      }
      // Отличия строки счёта от позиции — жёлтым, общее — без подсветки.
      const first = (await opts.first().locator('.sp-td-name').innerText()).trim()
      assert.match(first, /Отвод стальной крутоизогнутый Ø59×3,5/)
      const marks = await opts.first().locator('.sp-td-diff').allInnerTexts()
      assert.ok(marks.some((m) => /Отвод|крутоизогнутый/.test(m)), marks.join(' | '))
      assert.ok(!marks.some((m) => /стальн|Ø59/.test(m)), `общее не подсвечено: ${marks.join(' | ')}`)

      // Выбор — отметка сразу; позиция остаётся в окне. «Отменить» — снова подсказки (отменённой строки среди них нет: «не эта»).
      const status = unplaced.getByRole('status')
      await opts.first().click()
      await pipe.getByText(`Взята строка: ${first}`).waitFor()
      await status.getByText(`не расценено: ${emptyN - 1} · с ценой не из счёта: 100 · взято сейчас: 1`).waitFor()
      await pipe.getByRole('button', { name: 'отменить' }).click()
      await status.getByText(`не расценено: ${emptyN} · с ценой не из счёта: 100`, { exact: true }).waitFor()
      await pipe.getByRole('searchbox', { name: /^Найти строку счёта для/ }).waitFor()
      assert.ok(!(await opts.locator('.sp-td-name').allInnerTexts()).map((x) => x.trim()).includes(first), 'отменённая строка не предлагается')
      // Поиск по строкам счетов — по словам; выбор остаётся и попадает в таблицу окна после закрытия; ед. изм. та же (шт) — отмечен.
      const pipe3 = rows.filter({ has: page.locator('td.sp-un-line', { hasText: 'Материал 1.2 — ' }) })
      await pipe3.getByRole('searchbox', { name: /^Найти строку счёта для/ }).fill('отвод исп. 3')
      await pipe3.locator('.sp-un-found .sp-td-opt', { hasText: 'исп. 3' }).first().click()
      await pipe3.getByText(/Взята строка: Отвод стальной крутоизогнутый Ø59×3,5 ГОСТ 17375 исп\. 3/).waitFor()

      // Прокрутка к концу — следующая порция; фильтр позиций — по словам наименования.
      await unplaced.locator('.sp-tf-body').evaluate((el) => { el.scrollTop = el.scrollHeight })
      await rows.nth(79).waitFor()
      await unplaced.getByRole('searchbox', { name: 'Найти позицию ВОР среди позиций без цены' }).fill('ø96×3,5')
      await page.waitForFunction(() => [...document.querySelectorAll('.sp-un-table > tbody > tr:not(.sp-un-more):not(.sp-un-sec-head)')]
        .every((tr) => /Ø96×3,5/.test(tr.querySelector('td.sp-un-line').textContent)))
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      await unplaced.waitFor({ state: 'detached' })
      const picked = docs.locator('.sp-td-table tbody:not(.sp-td-state) tr', { hasText: 'Материал 1.2 — ' })
      await picked.waitFor()
      assert.match(await picked.innerText(), /исп\. 3/)
      assert.equal(await applyBox(picked).isChecked(), true)
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('несколько файлов на весь тендер: читаются сами, у позиции цены обоих поставщиков; тот же файл второй раз не загружается', async () => {
    const { page, context, errors } = await openPage()
    try {
      const dialog = await openTenderDocs(page)
      const invoices = [
        { name: 'Счёт 15 ТеплоСнаб.xlsx', mimeType: XLSX_MIME, buffer: supplierXlsx() },
        { name: 'КП 3 Климат-Опт.xlsx', mimeType: XLSX_MIME, buffer: supplierXlsx2() },
      ]
      await dialog.locator('input[type=file]').setInputFiles(invoices)
      const files = await openFiles(dialog)
      await files.locator('.sp-td-file', { hasText: 'Счёт 15 ТеплоСнаб.xlsx' }).waitFor({ timeout: 60000 })
      await files.locator('.sp-td-file', { hasText: 'КП 3 Климат-Опт.xlsx' }).waitFor({ timeout: 60000 })
      await closeFiles(dialog)
      const second = await offerDoc(page, 'КП 3 Климат-Опт.xlsx')
      assert.equal(second.offer.lines.length, 2)
      assert.ok(second.offer.lines.every((l) => !l.k && !l.x), 'позиции не выбраны — их найдёт расценка')
      assert.equal(await page.evaluate(() => window.__fakeDb.tender_supply_links.length), 0)

      await dialog.locator('input[type=file]').setInputFiles(invoices[1])
      // Повтор — в строке загружаемых файлов над таблицей (все файлы — в окне «Документы»).
      await uploadsOf(dialog).getByText('уже есть у тендера', { exact: false }).waitFor({ timeout: 30000 })
      assert.equal(await page.evaluate(() => window.__fakeDb.s3_documents.filter((d) => d.doc_category === 'supply_doc').length), 2)
      await closeTenderDocs(page)
      const kran = rowOf(page, 'Кран шаровой Ду15', 'ОВ')
      assert.equal(plain(await similarBtn(kran).innerText()), 'похожиецены:2')
      await similarBtn(kran).click()
      const menu = page.getByRole('dialog', { name: 'Цены: Кран шаровой Ду15' })
      const offers = menu.locator('[data-item].is-offer')
      await offers.first().waitFor()
      assert.equal(await offers.count(), 2)
      assert.match(await offers.nth(0).innerText(), /Кран шаровой Ду 15[\s\S]*то же наименование[\s\S]*Счёт 15 ТеплоСнаб\.xlsx/)
      assert.match(await offers.nth(1).innerText(), /Кран шаровой латунный Ду15 PN40[\s\S]*похоже на \d+ %[\s\S]*КП 3 Климат-Опт\.xlsx[\s\S]*500,00/)
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('файл к позиции перетаскиванием: на ячейку «Документ» — сразу окно всех расценок, файл — документ позиции; файл в окно документа — то же; мимо — ко всему тендеру', async () => {
    const { page, context, errors } = await openPage()
    try {
      const dropFile = async (target, name) => {
        const dt = await page.evaluateHandle((n) => {
          const d = new DataTransfer()
          d.items.add(new File(['%PDF-1.4\n%%EOF\n'], n, { type: 'application/pdf' }))
          return d
        }, name)
        await target.dispatchEvent('dragover', { dataTransfer: dt })
        await target.dispatchEvent('drop', { dataTransfer: dt })
      }
      await dropFile(rowOf(page, 'Кран шаровой Ду15', 'ОВ').locator('td.sp-doc'), 'Чек 9.pdf')
      const docs = tenderDocs(page)
      await (await openFiles(docs)).getByText('Чек 9.pdf').waitFor({ timeout: 60000 })
      await page.waitForFunction(() => window.__fakeDb.tender_supply_links.some((l) => l.material_name === 'Кран шаровой Ду15' && l.s3_document_id))
      await closeTenderDocs(page)
      await rowOf(page, 'Кран шаровой Ду15', 'ОВ').getByRole('button', { name: 'Открыть файл документа «Чек 9.pdf» к «Кран шаровой Ду15»' }).waitFor()

      // Окно документа: бросили файл на вкладке «Ссылка» — то же самое, подтверждать не нужно.
      await rowOf(page, 'Хомут монтажный', 'ОВ').getByRole('button', { name: /Прикрепить документ: Хомут монтажный/ }).click()
      const dialog = page.getByRole('dialog', { name: 'Документ к позиции' })
      await dialog.getByRole('tab', { name: 'Ссылка' }).click()
      await dropFile(dialog, 'Счёт 10.pdf')
      await dialog.waitFor({ state: 'detached' })
      await (await openFiles(docs)).getByText('Счёт 10.pdf').waitFor({ timeout: 60000 })
      await page.waitForFunction(() => window.__fakeDb.tender_supply_links.some((l) => l.material_name === 'Хомут монтажный' && l.s3_document_id))
      await closeTenderDocs(page)

      // Файл, брошенный мимо ячейки, страницу не уводит: это файл ко всему тендеру, позициям не прикрепляется.
      const before = await page.evaluate(() => window.__fakeDb.tender_supply_links.length)
      await dropFile(page.locator('.sp-toolbar-right'), 'мимо.pdf')
      await page.getByRole('heading', { name: 'Расценка материалов' }).waitFor()
      await (await openFiles(docs)).getByText('мимо.pdf').waitFor({ timeout: 60000 })
      await page.waitForFunction(() => window.__fakeDb.s3_documents.filter((d) => d.doc_category === 'supply_doc').length === 3, null, { timeout: 60000 })
      assert.equal(await page.evaluate(() => window.__fakeDb.tender_supply_links.length), before)
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('файл документом к позиции: с компьютера — сразу окно расценок; другой позиции — тот же файл из списка; ссылка вместо файла', async () => {
    const { page, context, errors } = await openPage()
    try {
      await rowOf(page, 'Кран шаровой Ду15', 'ОВ').getByRole('button', { name: /Прикрепить документ: Кран шаровой Ду15/ }).click()
      let dialog = page.getByRole('dialog', { name: 'Документ к позиции' })
      assert.equal(await dialog.getByRole('tab', { name: 'Файл' }).getAttribute('aria-selected'), 'true', 'обычно прикладывают файл')
      await dialog.locator('input[type=file]').setInputFiles({ name: 'Чек 777.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n') })
      const docs = tenderDocs(page)
      await (await openFiles(docs)).getByText('Чек 777.pdf').waitFor({ timeout: 60000 })
      await page.waitForFunction(() => window.__fakeDb.tender_supply_links.some((l) => l.material_name === 'Кран шаровой Ду15' && l.s3_document_id))
      await closeTenderDocs(page)
      const doc = await page.evaluate(() => window.__fakeDb.s3_documents.find((d) => d.file_name === 'Чек 777.pdf'))
      assert.deepEqual([doc.owner_id, doc.doc_category], ['tender-p', 'supply_doc'])
      await rowOf(page, 'Кран шаровой Ду15', 'ОВ').getByRole('button', { name: 'Открыть файл документа «Чек 777.pdf» к «Кран шаровой Ду15»' }).waitFor()

      // Хомуту — тот же файл из списка загруженных к тендеру: тоже окно расценок, второй раз файл не загружается.
      await rowOf(page, 'Хомут монтажный', 'ОВ').getByRole('button', { name: /Прикрепить документ: Хомут монтажный/ }).click()
      dialog = page.getByRole('dialog', { name: 'Документ к позиции' })
      await dialog.getByRole('radio', { name: /Чек 777\.pdf/ }).check()
      await dialog.getByRole('button', { name: 'Сохранить' }).click()
      await page.waitForFunction((id) => window.__fakeDb.tender_supply_links.some((l) => l.material_name === 'Хомут монтажный' && l.s3_document_id === id), doc.id)
      await docs.waitFor()
      await closeTenderDocs(page)
      assert.equal(await page.evaluate(() => window.__fakeDb.s3_documents.filter((d) => d.doc_category === 'supply_doc').length), 1, 'второй раз файл не загружается')

      // У крана — ссылка вместо файла: файл снимается (одно из двух).
      await rowOf(page, 'Кран шаровой Ду15', 'ОВ').getByRole('button', { name: /Изменить документ: Кран шаровой Ду15/ }).click()
      dialog = page.getByRole('dialog', { name: 'Документ к позиции' })
      assert.equal(await dialog.getByRole('tab', { name: 'Файл' }).getAttribute('aria-selected'), 'true', 'открывается на том, что есть')
      await dialog.getByRole('tab', { name: 'Ссылка' }).click()
      await dialog.getByRole('textbox').fill('https://disk.example.ru/d/chek-778')
      await dialog.getByRole('button', { name: 'Сохранить' }).click()
      await page.waitForFunction(() => window.__fakeDb.tender_supply_links.some((l) => l.material_name === 'Кран шаровой Ду15' && l.url === 'https://disk.example.ru/d/chek-778'))
      const kran = await page.evaluate(() => window.__fakeDb.tender_supply_links.find((l) => l.material_name === 'Кран шаровой Ду15'))
      assert.equal(kran.s3_document_id, null)
      await rowOf(page, 'Кран шаровой Ду15', 'ОВ').getByRole('link', { name: 'Открыть документ к «Кран шаровой Ду15»' }).waitFor()
      assert.equal(await tenderDocs(page).count(), 0, 'ссылка окна расценок не открывает')
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  // Счёт, как у ЭТМ: цена за упаковку, артикул отдельной колонкой.
  const packXlsx = () => {
    const ws = XLSX.utils.aoa_to_sheet([
      ['Коммерческое предложение / Спецификация № 201/1'],
      ['N', 'Код товара', 'Имя товара', 'Производитель', 'Артикул', 'Кол-во', 'Ед.изм.', 'Цена без НДС', 'Цена с НДС', 'Сумма с НДС', 'Срок поставки'],
      [1, 106843968, 'Хомут монтажный (50шт)', 'DKC', 27403, 10, 'упак', 409.84, 500, 5000, 'в наличии'],
      [2, 9106234, 'Кран шаровой Ду 15', 'Valtec', 'VT.214', 48, 'шт', 420.08, 512.5, 24600, '03/11/26'],
      [3, 7611092, 'Болт М12х80', 'Крепдил', 'B-12', 100, 'шт', 12.3, 15, 1500, 'в наличии'],
      [null, null, null, null, null, null, null, null, 'Всего', 31100],
    ])
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Лист1')
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
  }

  it('файл к позиции: счёт читается сам, окно расценок; цена за упаковку — за штуку; неизвестный пересчёт — указать; файл не загружается заново', async () => {
    const { page, context, errors } = await openPage()
    try {
      await rowOf(page, 'Хомут монтажный', 'ОВ').getByRole('button', { name: /Прикрепить документ: Хомут монтажный/ }).click()
      const link = page.getByRole('dialog', { name: 'Документ к позиции' })
      await link.getByText('Сразу откроется окно расценок', { exact: false }).waitFor()
      await link.locator('input[type=file]').setInputFiles({ name: 'Спецификация ЭТМ.xlsx', mimeType: XLSX_MIME, buffer: packXlsx() })

      const docs = tenderDocs(page)
      const row = pickRow(docs, 'Хомут монтажный (50шт)')
      await row.waitFor({ timeout: 60000 })
      assert.equal(plain(await row.locator('.sp-td-price').innerText()), '10,00')
      await row.getByText('1 упак = 50 шт').waitFor()
      assert.equal(await applyBox(row).isChecked(), true, 'пересчёт понятен — ед. изм. подходит')
      assert.equal(await page.evaluate(() => window.__fakeDb.tender_supply_links.filter((l) => l.material_name === 'Хомут монтажный' && l.s3_document_id).length), 1, 'файл уже документ позиции')
      await docs.getByRole('button', { name: /^Применить цены: 2/ }).click()
      await docs.waitFor({ state: 'detached', timeout: 30000 })

      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.some((r) => r.material_name === 'Хомут монтажный'))
      assert.equal(Number((await rateOf(page, 'Хомут монтажный', 'ОВ')).supply_price), 10)
      const doc = await page.evaluate(() => window.__fakeDb.s3_documents.filter((d) => d.doc_category === 'supply_doc'))
      assert.equal(doc.length, 1, 'файл загружен один раз')
      assert.equal((await page.evaluate(() => window.__fakeUploads.filter((u) => /Спецификация/.test(u.s3_key)))).length, 1)
      assert.equal(JSON.parse(doc[0].notes).lines.find((l) => /Хомут/.test(l.n)).p, 500, 'в файле — цена за единицу документа')
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('ед. изм. разные и пересчёт неизвестен: строка видна, не отмечена; указали — цена за единицу позиции, запомнено при файле', async () => {
    const ws = XLSX.utils.aoa_to_sheet([
      ['№', 'Наименование', 'Ед. изм.', 'Кол-во', 'Цена с НДС', 'Сумма с НДС'],
      [1, 'Хомут монтажный', 'упак', 2, 1000, 2000],
      ['', 'Итого', '', '', '', 2000],
    ])
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Счёт')
    const { page, context, errors } = await openPage()
    try {
      const docs = await openTenderDocs(page)
      await docs.locator('input[type=file]').setInputFiles({ name: 'Упаковки.xlsx', mimeType: XLSX_MIME, buffer: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) })
      const row = pickRow(docs, 'Хомут монтажный')
      await row.waitFor({ timeout: 60000 })
      await row.locator('.sp-td-unit.is-off').waitFor()
      assert.equal(await applyBox(row).isChecked(), false)
      assert.equal(await applyBox(row).isDisabled(), true)
      await row.getByLabel('Сколько шт в 1 упак: Хомут монтажный').fill('50')
      await row.getByLabel('Сколько шт в 1 упак: Хомут монтажный').press('Enter')
      await page.waitForFunction(() => /20,00/.test(document.querySelector('.sp-td-price')?.innerText || ''))
      assert.equal(await applyBox(row).isChecked(), true)
      await page.waitForFunction(() => {
        const d = window.__fakeDb.s3_documents.find((x) => x.file_name === 'Упаковки.xlsx')
        return d?.notes && JSON.parse(d.notes).lines[0].pm
      })
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('файл «Документ», прикреплённый без чтения: расценка читает его сама — цены поставщиков у позиций и строки в файле; нечитаемый не повторяется, фото не трогается; без права правки — не читает', async () => {
    const dataUrl = (buffer) => `data:application/octet-stream;base64,${Buffer.from(buffer).toString('base64')}`
    const init = {
      fn: (files) => { window.__fakeFiles = files },
      arg: { 'tenders/tender-p/unread.xlsx': dataUrl(supplierXlsx()), 'tenders/tender-p/unread-bad.xlsx': dataUrl(Buffer.from('не книга Excel')) },
    }
    let { page, context, errors } = await openPage('&supplyUnread=1', { init })
    try {
      await page.waitForFunction(() => window.__fakeDb.s3_documents.find((d) => d.id === 'doc-unread').notes
        && window.__fakeDb.s3_documents.find((d) => d.id === 'doc-unread-bad').notes, null, { timeout: 60000 })
      const stored = await page.evaluate(() => Object.fromEntries(window.__fakeDb.s3_documents.filter((d) => d.doc_category === 'supply_doc').map((d) => [d.id, d.notes])))
      assert.ok(JSON.parse(stored['doc-unread']).lines.length >= 3)
      assert.equal(JSON.parse(stored['doc-unread-bad']).lines.length, 0)
      assert.ok(JSON.parse(stored['doc-unread-bad']).failed)
      assert.equal(stored['doc-photo'], null, 'Word не скачиваем')
      await rowOf(page, 'Кран шаровой Ду15', 'ОВ').getByRole('button', { name: /похожие цены: 1|цены поставщиков: 1/i }).waitFor({ timeout: 30000 })

      // Окно документов: прочитанный файл — со строками, нечитаемый и фото — с причиной; цены применяются без новой загрузки.
      const docs = await openTenderDocs(page)
      const list = await openFiles(docs)
      await list.locator('tr', { hasText: 'Счёт старый.xlsx' }).getByText('строк с ценами:', { exact: false }).waitFor()
      await list.locator('tr', { hasText: 'Испорченный.xlsx' }).getByText('не нашли таблицу', { exact: false }).or(list.locator('tr', { hasText: 'Испорченный.xlsx' }).getByText('файл не читается', { exact: false })).waitFor()
      await list.locator('tr', { hasText: 'Чек.docx' }).getByText('цены из него не прочитать', { exact: false }).waitFor()
      await closeFiles(docs)
      await docs.getByRole('button', { name: /^Применить цены:/ }).click()
      await docs.waitFor({ state: 'detached', timeout: 30000 })
      await page.waitForFunction(() => window.__fakeDb.tender_supply_links.some((l) => l.material_name === 'Кран шаровой Ду15' && l.s3_document_id === 'doc-unread'))
      assert.equal((await page.evaluate(() => window.__fakeUploads || [])).length, 0, 'файл заново не загружается')
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }

    ;({ page, context, errors } = await openPage('&supplyUnread=1&canEdit=0', { init }))
    try {
      await page.locator('.sp-table').waitFor({ timeout: 60000 })
      await page.waitForTimeout(800)
      assert.equal(await page.evaluate(() => window.__fakeDb.s3_documents.find((d) => d.id === 'doc-unread').notes), null, 'без права правки — только смотрим')
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  // Счёт на оплату из 1С: шапка таблицы глубоко в листе, лист свёрстан объединёнными ячейками (копия по виду тендера № 902).
  const oneCBook = () => {
    const width = 76
    const rows = Array.from({ length: 70 }, () => new Array(width).fill(''))
    const merges = []
    const put = (r, c0, c1, v) => { rows[r][c0] = v; if (c1 > c0) merges.push({ s: { r, c: c0 }, e: { r, c: c1 } }) }
    put(17, 17, 74, 'Внимание! Оплата данного счета означает согласие с условиями поставки товара. Уведомление об оплате обязательно, в противном случае не гарантируется наличие товара на складе.')
    put(41, 1, 74, 'Счет на оплату № 1234 от 02 ноября 2026 г.')
    for (const [c0, c1, text] of [[1, 4, '№'], [5, 14, 'Артикул'], [15, 48, 'Товары (работы, услуги)'], [49, 54, 'Кол-во'], [55, 58, 'Ед.'], [59, 66, 'Цена'], [67, 74, 'Сумма']]) put(49, c0, c1, text)
    for (const [c0, c1, v] of [[1, 4, 1], [5, 14, 'AE500'], [15, 48, 'Хомут монтажный (75)'], [49, 54, 3], [55, 58, 'упак'], [59, 66, 737.25], [67, 74, 2211.75]]) put(50, c0, c1, v)
    put(52, 37, 60, 'Итого:')
    put(52, 61, 74, 2211.75)
    put(54, 37, 60, 'В том числе НДС 22%:')
    put(54, 61, 74, 398.84)
    const ws = XLSX.utils.aoa_to_sheet(rows)
    ws['!merges'] = merges
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'TDSheet')
    return XLSX.write(wb, { type: 'buffer', bookType: 'biff8' })
  }
  const SCAN_INVOICE = `<h2>Счет № 123456 от 2 Ноября 2026 г.</h2><p>Покупатель: ООО "Строительное Управление"</p>
    <table><tr><th style="width:4%">№</th><th>Товар</th><th>Склад</th><th>Цена с НДС</th><th>Кол-во</th><th>Ед.</th><th>Сумма, руб</th></tr>
    <tr><td class="c">1</td><td>Кран шаровой Ду15 латунный</td><td class="c">14</td><td class="r">512,50</td><td class="r">48</td><td class="c">шт</td><td class="r">24 600,00</td></tr>
    <tr><td class="c">2</td><td>Изоляция K-Flex 13×15 ГОСТ</td><td class="c">14</td><td class="r">99,00</td><td class="r">1 100</td><td class="c">м</td><td class="r">108 900,00</td></tr>
    </table><p style="text-align:right">Итого: 133 500,00 руб.<br>В том числе НДС: 24 073,77 руб.</p>`

  it('скан и счёт 1С, отвергнутые прежним чтением, читаются заново сами: цены — к позициям; пароль заново не читаем', { timeout: 280000 }, async () => {
    const dataUrl = (buffer) => `data:application/octet-stream;base64,${Buffer.from(buffer).toString('base64')}`
    const scan = await invoiceJpeg(browser, SCAN_INVOICE, { skew: 0.4 })
    const init = {
      fn: (files) => { window.__fakeFiles = files },
      arg: {
        'tenders/tender-p/scan.pdf': dataUrl(jpegPdf(scan)),
        'tenders/tender-p/1c.xls': dataUrl(oneCBook()),
      },
    }
    const { page, context, errors } = await openPage('&supplyRejected=1', { init })
    try {
      const notesOf = (id) => page.evaluate((x) => window.__fakeDb.s3_documents.find((d) => d.id === x).notes, id)
      await page.waitForFunction(() => JSON.parse(window.__fakeDb.s3_documents.find((d) => d.id === 'doc-1c').notes).lines.length > 0, null, { timeout: 60000 })
      const book = JSON.parse(await notesOf('doc-1c'))
      assert.equal(book.rv, READER_VERSION, 'прочитано нынешней версией чтения')
      assert.equal(book.date, '2026-11-02')
      assert.deepEqual(book.lines.map((l) => [l.n, l.u, l.p]), [['Хомут монтажный (75)', 'упак', 737.25]])

      await page.waitForFunction(() => JSON.parse(window.__fakeDb.s3_documents.find((d) => d.id === 'doc-scan').notes).lines.length > 0, null, { timeout: 240000 })
      const read = JSON.parse(await notesOf('doc-scan'))
      assert.equal(read.ocr, true)
      assert.equal(read.rv, READER_VERSION, 'прочитано нынешней версией чтения')
      assert.equal(read.date, '2026-11-02')
      assert.equal(read.total?.ok, true, 'итог сошёлся')
      const lines = read.lines.map((l) => [l.n.replace(/\s+/g, ' '), l.u, l.q, l.p, l.un ?? 0])
      assert.deepEqual(lines.map((l) => l.slice(1)), [['шт', 48, 512.5, 0], ['м', 1100, 99, 0]], 'цифры прочитаны верно и сошлись между собой')
      assert.match(lines[0][0], /Кран шаровой Ду15/)
      assert.match(JSON.parse(await notesOf('doc-pass')).failed, /encrypted/, 'пароль от версии чтения не зависит')

      // В окне: файл со скана помечен, цены стоят у своих позиций и отмечены сами.
      const docs = await openTenderDocs(page)
      await (await openFiles(docs)).locator('tr', { hasText: 'Скан счёта.pdf' }).getByText('со скана, итог сошёлся').waitFor()
      await closeFiles(docs)
      const row = docs.locator('tr', { hasText: 'Кран шаровой Ду15' }).first()
      await row.getByText('512,50').waitFor()
      assert.equal(await row.locator('input[type=checkbox]').isChecked(), true)
      // Цена за упаковку: «(75)» в наименовании, упак → шт.
      const pack = docs.locator('tr', { hasText: 'Хомут монтажный' }).first()
      await pack.getByText('1 упак = 75 шт').waitFor()
      await pack.getByText('9,83').waitFor()
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('автовыбор: то же наименование важнее дешёвого похожего, из двух одинаковых — самый свежий документ; другая строка — выбор человека; снятая отметка — цена не тронута', async () => {
    const { page, context, errors } = await openPage()
    try {
      const docs = await openTenderDocs(page)
      await docs.locator('input[type=file]').setInputFiles([
        { name: 'Счёт 15 ТеплоСнаб.xlsx', mimeType: XLSX_MIME, buffer: supplierXlsx() },
        { name: 'КП 3 Климат-Опт.xlsx', mimeType: XLSX_MIME, buffer: supplierXlsx2() },
      ])
      const files = await openFiles(docs)
      await files.locator('.sp-td-file', { hasText: 'КП 3 Климат-Опт.xlsx' }).waitFor({ timeout: 60000 })
      await files.locator('.sp-td-file', { hasText: 'Счёт 15 ТеплоСнаб.xlsx' }).waitFor({ timeout: 60000 })
      await closeFiles(docs)
      const rowOfPick = (text) => docs.locator('.sp-td-table tbody tr').filter({ has: page.locator('b.sp-td-name', { hasText: text }) })
      // Кран: 513,46 с тем же наименованием важнее 500 похожего; выбор можно поменять.
      const kran = rowOfPick('Кран шаровой Ду15')
      await kran.waitFor()
      assert.equal(plain(await kran.locator('.sp-td-price').innerText()), '513,46')
      assert.match(await kran.locator('.sp-td-line .sp-td-file').innerText(), /Счёт 15 ТеплоСнаб\.xlsx/)
      await kran.getByRole('button', { name: 'другая строка' }).click()
      await kran.locator('.sp-td-opt', { hasText: 'КП 3 Климат-Опт.xlsx' }).click()
      await page.waitForFunction(() => /500,00/.test(document.querySelector('.sp-td-table')?.innerText || ''))
      assert.equal(plain(await kran.locator('.sp-td-price').innerText()), '500,00')
      // Изоляция: своя ручная цена — строка видна, но сама не отмечена (ручная важнее документа).
      const iso = rowOfPick('Изоляция K-Flex')
      assert.match(await iso.locator('.sp-td-now.is-manual').innerText(), /96,00/)
      assert.equal(await applyBox(iso).isChecked(), false)

      await docs.getByRole('button', { name: /^Применить цены:/ }).click()
      await docs.waitFor({ state: 'detached', timeout: 30000 })
      await page.getByText('Цен записано:', { exact: false }).waitFor()
      await page.waitForFunction(() => window.__fakeDb.tender_supply_links.some((l) => l.material_name === 'Кран шаровой Ду15'))
      assert.equal((await rateOf(page, 'Кран шаровой Ду15', 'ОВ')).supply_price, 500)
      assert.equal((await rateOf(page, 'Изоляция K-Flex 13×15', 'ОВ')).supply_price, 96, 'своя цена не тронута')
      const docId = (name) => page.evaluate((n) => window.__fakeDb.s3_documents.find((d) => d.file_name === n).id, name)
      const linkOf = (name) => page.evaluate((n) => window.__fakeDb.tender_supply_links.find((l) => l.material_name === n)?.s3_document_id, name)
      assert.equal(await linkOf('Кран шаровой Ду15'), await docId('КП 3 Климат-Опт.xlsx'))
      // Выбор помнится при файле: при следующем открытии у крана ничего не предлагается.
      const again = await openTenderDocs(page)
      assert.equal(await again.locator('.sp-td-table tbody tr', { has: page.locator('b.sp-td-name', { hasText: 'Кран шаровой Ду15' }) }).count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('Счета и КП: убрать неотмеченные — разом и запоминается при файле; новый документ — отдельно от прежних; галочка в шапке; вернуть', async () => {
    const { page, context, errors } = await openPage()
    try {
      const docs = await openTenderDocs(page)
      await docs.locator('input[type=file]').setInputFiles({ name: 'Счёт 15 ТеплоСнаб.xlsx', mimeType: XLSX_MIME, buffer: supplierXlsx() })
      const rowOfPick = (text) => docs.locator('.sp-td-table tbody tr').filter({ has: page.locator('b.sp-td-name', { hasText: text }) })
      await rowOfPick('Изоляция K-Flex').waitFor({ timeout: 60000 })
      // Один документ — выбора документа нет.
      assert.equal(await docs.getByLabel('Цены каких документов показывать').count(), 0)
      // Галочка в шапке: снять все — применять нечего; отметить все — снова все.
      const head = docs.getByRole('checkbox', { name: 'Отметить все строки' })
      // Строки документа без позиции (блок внизу, 01.12.2026) отметок не имеют — не считаются.
      const rows = await docs.locator('.sp-td-table tbody:not(.sp-td-state) tr:not(.sp-td-group)').count()
      await head.check()
      await docs.getByRole('button', { name: `Применить цены: ${rows}` }).waitFor()
      await head.uncheck()
      await docs.getByRole('button', { name: 'Применить цены: 0' }).waitFor()
      await head.check()
      // Изоляцию расценивать не стали — убрать её одну.
      await applyBox(rowOfPick('Изоляция K-Flex')).uncheck()
      await docs.getByRole('button', { name: 'Убрать неотмеченные: 1' }).click()
      await rowOfPick('Изоляция K-Flex').waitFor({ state: 'detached' })
      await rowOfPick('Труба медная').waitFor()
      await docs.getByText('Убрано позиций: 1').waitFor()
      // Запомнено при файле: ключ позиции — в notes.
      const hidden = await offerDoc(page, 'Счёт 15 ТеплоСнаб.xlsx')
      assert.equal(hidden.offer.xh.length, 1, JSON.stringify(hidden.offer.xh))
      assert.match(hidden.offer.xh[0], /flex/i)
      // Новый документ — отдельно: в окне только его цены; изоляция им предложена заново, трубы в нём нет.
      await docs.locator('input[type=file]').setInputFiles({ name: 'КП 3 Климат-Опт.xlsx', mimeType: XLSX_MIME, buffer: supplierXlsx2() })
      await (await openFiles(docs)).locator('.sp-td-file', { hasText: 'КП 3 Климат-Опт.xlsx' }).waitFor({ timeout: 60000 })
      await closeFiles(docs)
      const view = docs.getByLabel('Цены каких документов показывать')
      await view.waitFor()
      assert.match(await view.locator('option:checked').innerText(), /^новый: КП 3 Климат-Опт\.xlsx/)
      await rowOfPick('Изоляция K-Flex').waitFor()
      assert.match(await rowOfPick('Изоляция K-Flex').locator('.sp-td-line .sp-td-file').innerText(), /КП 3 Климат-Опт\.xlsx/)
      assert.equal(await rowOfPick('Труба медная').count(), 0, 'цены прежнего документа не смешиваются с новыми')
      assert.equal(await docs.getByText('Убрано позиций:', { exact: false }).count(), 0, 'у нового документа ничего не убрано')
      // Все документы: труба снова видна, у изоляции — только цена нового документа (из прежнего убрана).
      await view.selectOption('all')
      await rowOfPick('Труба медная').waitFor()
      assert.match(await rowOfPick('Изоляция K-Flex').locator('.sp-td-line .sp-td-file').innerText(), /КП 3 Климат-Опт\.xlsx/)
      // Окно открыли снова — убранное остаётся убранным.
      await closeTenderDocs(page)
      const again = await openTenderDocs(page)
      const rowAgain = (text) => again.locator('.sp-td-table tbody tr').filter({ has: page.locator('b.sp-td-name', { hasText: text }) })
      await rowAgain('Труба медная').waitFor({ timeout: 30000 })
      const viewAgain = again.getByLabel('Цены каких документов показывать')
      await viewAgain.selectOption(await viewAgain.locator('option', { hasText: 'Счёт 15 ТеплоСнаб' }).getAttribute('value'))
      await rowAgain('Труба медная').waitFor()
      assert.equal(await rowAgain('Изоляция K-Flex').count(), 0)
      // Вернуть — у выбранного документа.
      await again.getByText('Убрано позиций: 1').waitFor()
      await again.getByRole('button', { name: 'вернуть' }).click()
      await rowAgain('Изоляция K-Flex').waitFor()
      assert.equal((await offerDoc(page, 'Счёт 15 ТеплоСнаб.xlsx')).offer.xh, undefined)
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  // 24.11.2026 (просьба пользователя): плашки файлов над таблицей — с повторами и причинами, почему цен нет, — мешали; вместо них кнопка
  // «Документы»: окно со всеми файлами таблицей, скачать один или все одним ZIP.
  it('Счета и КП: файлы — в окне по кнопке «Документы»: таблицей с состоянием, скачать один и все ZIP; Escape закрывает только его', async () => {
    const { page, context, errors } = await openPage()
    try {
      const docs = await openTenderDocs(page)
      await docs.locator('input[type=file]').setInputFiles([
        { name: 'Счёт 15 ТеплоСнаб.xlsx', mimeType: XLSX_MIME, buffer: supplierXlsx() },
        { name: 'Счёт 15 копия.xlsx', mimeType: XLSX_MIME, buffer: supplierXlsx() },
        { name: 'Письмо.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from('не Word') },
      ])
      await pickRow(docs, 'Труба медная 12,7 мм (бухта 15 м)').waitFor({ timeout: 60000 })
      // Над таблицей плашек файлов нет — кнопка со счётом файлов.
      const btn = docs.getByRole('button', { name: 'Документы тендера: 3' })
      await btn.waitFor({ timeout: 60000 })
      assert.equal(await docs.getByRole('list', { name: 'Файлы тендера' }).count(), 0)
      assert.equal(await uploadsOf(docs).count(), 0, 'загрузка закончилась — строки загрузки нет')
      await btn.click()
      const files = filesDialog(page)
      await files.waitFor()
      // Строка — по кнопке файла: имя оставленного файла есть и в строке его повтора.
      const row = (name) => files.locator('tbody tr').filter({ has: page.locator('.sp-td-file', { hasText: name }) })
      assert.equal(await files.locator('tbody tr').count(), 3)
      await files.getByText(/повтор «Счёт 15 (ТеплоСнаб|копия)\.xlsx» — цены не считаются второй раз/).waitFor()
      await row('Письмо.docx').getByText('цены из него не прочитать', { exact: false }).waitFor()
      const read = (await row('Счёт 15 ТеплоСнаб.xlsx').innerText()) + (await row('Счёт 15 копия.xlsx').innerText())
      assert.match(read, /строк с ценами: \d+/)
      assert.match(plain(await files.locator('.sp-tf-head').innerText()), /файлов:3·повторов:1·ценынепрочитаны:1/)
      // Один файл — скачивается, не открывается во вкладке.
      const [one] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), row('Письмо.docx').getByRole('button', { name: 'Скачать «Письмо.docx»' }).click()])
      assert.equal(one.suggestedFilename(), 'Письмо.docx')
      // Все — одним ZIP с исходными именами.
      const [zip] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), files.getByRole('button', { name: /Скачать всё/ }).click()])
      assert.equal(zip.suggestedFilename(), 'Тендер № 291 — Счета и КП.zip')
      const archive = new PizZip(fs.readFileSync(await zip.path()))
      assert.deepEqual(Object.keys(archive.files).sort(), ['Письмо.docx', 'Счёт 15 ТеплоСнаб.xlsx', 'Счёт 15 копия.xlsx'])
      assert.equal(archive.file('Письмо.docx').asText(), 'не Word')
      // Файл открывается просмотром поверх окна документов; Escape закрывает только просмотр.
      await row('Счёт 15 ТеплоСнаб.xlsx').locator('.sp-td-file').click()
      const preview = page.locator('.s3-doc-preview-overlay')
      await preview.waitFor()
      assert.equal(await page.evaluate(() => !!document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('.s3-doc-preview-overlay')), true, 'просмотр — сверху')
      await page.keyboard.press('Escape')
      await preview.waitFor({ state: 'detached' })
      await files.waitFor()
      // Escape закрывает только окно документов; «Счета и КП» на месте.
      await page.keyboard.press('Escape')
      await files.waitFor({ state: 'detached' })
      await docs.waitFor()
      await pickRow(docs, 'Труба медная 12,7 мм (бухта 15 м)').waitFor()
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  // 24.11.2026 (просьба пользователя: «Убрать неотмеченные очень долго делаются, также как и применение цен»): большой тендер
  // (bigPricing — позиции, bigOffers — прочитанные счета). Убранное — одной правкой окна, строки файлов пишутся по нескольку разом,
  // а не друг за другом; новые цены — вставкой порциями, а не запросом на позицию.
  it('большой тендер: «Убрать неотмеченные» — файлы пишутся параллельно; «Применить цены» — новые цены вставкой порциями', async () => {
    const { page, context, errors } = await openPage('&bigPricing=300&bigOffers=6')
    try {
      const docs = await openTenderDocs(page)
      await docs.locator('.sp-td-table').waitFor({ timeout: 120000 })
      await page.evaluate(() => {
        window.__noteWrites = []
        window.__fakeHold = ({ table, op }) => {
          if (table !== 's3_documents' || op !== 'update') return {}
          window.__noteWrites.push(performance.now())
          return { delay: 150 }
        }
      })
      // Своих цен позиций (введены вручную) не трогаем — убрать их из окна.
      const hide = docs.getByRole('button', { name: /^Убрать неотмеченные: [1-9]/ })
      await hide.click()
      await docs.getByRole('button', { name: 'Убрать неотмеченные: 0' }).waitFor({ timeout: 60000 })
      await docs.getByText(/^Убрано позиций: \d+/).waitFor()
      const writes = await page.evaluate(() => window.__noteWrites)
      const hiddenDocs = await page.evaluate(() => window.__fakeDb.s3_documents.filter((d) => /"xh"/.test(d.notes || '')).length)
      assert.ok(hiddenDocs > 1, `убрано у документов: ${hiddenDocs}`)
      assert.equal(writes.length, hiddenDocs, 'по записи на документ')
      assert.ok(writes[1] - writes[0] < 100, `записи начались одновременно, а не друг за другом: ${JSON.stringify(writes.map((t) => Math.round(t - writes[0])))}`)
      assert.deepEqual(await docs.locator('.sp-td-group .sp-td-block-title').allInnerTexts(), ['Не расценены'])

      await page.evaluate(() => {
        window.__rateWrites = []
        window.__fakeHold = ({ table, op, payload }) => {
          if (table === 'tender_vor_supply_rates' && op !== 'select') window.__rateWrites.push({ op, rows: payload?.length || 1 })
          return {}
        }
      })
      const before = await page.evaluate(() => window.__fakeDb.tender_vor_supply_rates.filter((r) => r.tender_id === 'tender-p').length)
      const apply = docs.getByRole('button', { name: /^Применить цены: [1-9]/ })
      const n = Number((await apply.innerText()).match(/\d+/)[0])
      await apply.click()
      await docs.waitFor({ state: 'detached', timeout: 120000 })
      await page.getByText(`Цен записано: ${n}`, { exact: false }).waitFor()
      const rw = await page.evaluate(() => window.__rateWrites)
      assert.deepEqual(rw.map((w) => w.op), Array.from({ length: Math.ceil(n / 100) }, () => 'insert'), 'только вставки, порциями по 100')
      assert.equal(rw.reduce((sum, w) => sum + w.rows, 0), n)
      const after = await page.evaluate(() => window.__fakeDb.tender_vor_supply_rates.filter((r) => r.tender_id === 'tender-p'))
      assert.equal(after.length, before + n)
      assert.ok(after.slice(before).every((r) => r.price_input === 'unit' && Number(r.supply_price) > 0 && r.material_key), 'цена посчитана базой')
      // Таблица страницы — с новыми ценами: расценено было 100 из 300.
      await page.getByRole('button', { name: `Расценены (${100 + n})`, exact: true }).waitFor()
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  // Новые цены пишутся вставкой порциями (24.11.2026). Порция в базе — целиком: позицию между открытием окна и «Применить» расценил
  // коллега — отказ, ничего не записано; тогда цены — по одной обычной очередью: чужая не перетирается, окно «Цену уже изменили», файл к
  // этой позиции не прикрепляется.
  it('новые цены вставкой: позицию уже расценил коллега — порция отвергнута, цены по одной; чужая цена не перетёрта', async () => {
    const { page, context, errors } = await openPage()
    try {
      const docs = await openTenderDocs(page)
      await docs.locator('input[type=file]').setInputFiles({ name: 'Счёт 15 ТеплоСнаб.xlsx', mimeType: XLSX_MIME, buffer: supplierXlsx() })
      await pickRow(docs, 'Труба медная 12,7 мм (бухта 15 м)').waitFor({ timeout: 60000 })
      const apply = docs.getByRole('button', { name: 'Применить цены: 2' })
      await apply.waitFor()
      await page.evaluate((key) => {
        window.__fakeDb.tender_vor_supply_rates.push({
          id: 'rate-colleague', tender_id: 'tender-p', estimate_name: 'ОВ', material_name: 'Кран шаровой Ду15', material_key: key, unit: 'шт',
          supply_price: 600, supply_price_exact: null, supply_total: 28800, price_input: 'unit', input_value: 600, volume_at_input: 48,
          row_version: 3, updated_by: 'user-2', updated_at: new Date().toISOString(), created_at: new Date().toISOString(),
        })
        window.__inserts = []
        window.__fakeHold = ({ table, op, payload }) => {
          if (table !== 'tender_vor_supply_rates' || op !== 'insert') return {}
          window.__inserts.push(payload.length)
          return payload.length > 1 ? { error: { code: '23505', message: 'duplicate key value violates unique constraint' } } : {}
        }
      }, normName('Кран шаровой Ду15'))
      await apply.click()
      await docs.waitFor({ state: 'detached', timeout: 30000 })
      const ask = page.getByRole('alertdialog')
      await ask.getByText('Цену уже изменили').waitFor()
      assert.match(await ask.innerText(), /Кран шаровой Ду15[\s\S]*Петров П\. П\./)
      await page.getByText('Цен записано: 2, не сохранено: 1', { exact: false }).waitFor()
      assert.deepEqual(await page.evaluate(() => window.__inserts), [3, 1, 1, 1], 'порция из трёх отвергнута — по одной')
      assert.equal((await rateOf(page, 'Кран шаровой Ду15', 'ОВ')).supply_price, 600, 'цена коллеги на месте')
      assert.equal((await rateOf(page, 'Труба медная Ø12,7', 'ОВ')).supply_price, 981.83)
      assert.equal((await rateOf(page, TRUBA, 'ВК')).supply_price, 981.83)
      await page.waitForFunction(() => window.__fakeDb.tender_supply_links.filter((l) => l.s3_document_id).length === 2)
      assert.deepEqual(await page.evaluate(() => window.__fakeDb.tender_supply_links.map((l) => l.material_name).sort()), [TRUBA, 'Труба медная Ø12,7'].sort(),
        'файл — документ только записанных цен')
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  // 19.11.2026 (просьба пользователя: «когда убираю счёт, как снять цены, которые из него проставлялись … и после удаления»).
  // Счёт применён: труба (два ВОР) и кран получили цены из него; цену крана потом исправили руками — она уже не «из файла».
  const removedDocs = (page) => page.evaluate(() => window.__fakeDb.tender_supply_removed_docs.map((t) => ({ rate: t.rate_id, doc: t.doc_name, price: t.price })))
  const supplyDocCount = (page) => page.evaluate(() => window.__fakeDb.s3_documents.filter((d) => d.doc_category === 'supply_doc').length)
  const tenderRates = (page) => page.evaluate(() => window.__fakeDb.tender_vor_supply_rates.filter((r) => r.tender_id === 'tender-p')
    .map((r) => `${r.estimate_name}: ${r.material_name} = ${r.supply_price}`).sort())
  const applyInvoice = async (page) => {
    const docs = await openTenderDocs(page)
    await docs.locator('input[type=file]').setInputFiles({ name: 'Счёт 15 ТеплоСнаб.xlsx', mimeType: XLSX_MIME, buffer: supplierXlsx() })
    await pickRow(docs, 'Труба медная 12,7 мм (бухта 15 м)').waitFor({ timeout: 60000 })
    await docs.getByRole('button', { name: 'Применить цены: 2' }).click()
    await docs.waitFor({ state: 'detached', timeout: 30000 })
    await page.waitForFunction(() => window.__fakeDb.tender_supply_links.length === 3)
    await page.getByText('Цен записано: 3', { exact: false }).waitFor()
  }
  const deleteDialog = (page) => page.getByRole('alertdialog', { name: 'Удалить файл?' })
  // Окно «Счета и КП» и в нём — окно документов (там удаление файла и строки удалённых файлов).
  const openDocsFiles = async (page) => {
    const docs = await openTenderDocs(page)
    await openFiles(docs)
    return docs
  }
  const goneChip = (docs) => filesDialog(docs.page()).getByRole('list', { name: 'Удалённые файлы, чьи цены стоят' }).locator('li')

  it('удаление счёта: окно с ценами из него; «только файл» — цены остаются и снимаются позже строкой удалённого файла; исправленная руками цена не трогается', async () => {
    const { page, context, errors } = await openPage()
    try {
      await applyInvoice(page)
      await enter(page.getByLabel(price('Кран шаровой Ду15', 'ОВ')), '555')
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.some((r) => r.material_name === 'Кран шаровой Ду15' && r.supply_price === 555))
      const before = await tenderRates(page)
      assert.equal(before.length, 4)

      const docs = await openDocsFiles(page)
      await docs.getByRole('button', { name: 'Удалить файл «Счёт 15 ТеплоСнаб.xlsx»' }).click()
      const ask = deleteDialog(page)
      await ask.waitFor()
      const text = plain(await ask.innerText())
      assert.match(text, /Счёт15ТеплоСнаб\.xlsx/)
      assert.match(text, /Ондокументупозицийэтоготендера:3/)
      assert.match(text, /Изнегопоставленыцены:2\./)
      assert.match(text, /сейчасилипозже—вокне«СчетаиКП»/)
      // В списке — только труба в двух ВОР: цену крана правили руками, изоляцию вводили сами.
      const listed = await ask.getByRole('list', { name: 'Цены, поставленные из файла' }).locator('li').allInnerTexts()
      assert.equal(listed.length, 2, JSON.stringify(listed))
      assert.ok(listed.every((t) => /труба медная/i.test(t) && /981,83/.test(t)), JSON.stringify(listed))
      assert.deepEqual(listed.map((t) => (/· ВК/.test(t) ? 'ВК' : /· ОВ/.test(t) ? 'ОВ' : '?')).sort(), ['ВК', 'ОВ'])
      // Escape закрывает только окно удаления; ничего не удалено.
      await page.keyboard.press('Escape')
      await ask.waitFor({ state: 'detached' })
      await docs.waitFor()
      assert.equal(await supplyDocCount(page), 1)
      assert.deepEqual(await removedDocs(page), [])

      await docs.getByRole('button', { name: 'Удалить файл «Счёт 15 ТеплоСнаб.xlsx»' }).click()
      await deleteDialog(page).getByRole('button', { name: 'Удалить только файл' }).click()
      await deleteDialog(page).waitFor({ state: 'detached' })
      await page.waitForFunction(() => !window.__fakeDb.s3_documents.some((d) => d.doc_category === 'supply_doc'))
      assert.equal(await page.evaluate(() => window.__fakeDb.tender_supply_links.length), 0, 'документа у позиций больше нет')
      assert.deepEqual(await tenderRates(page), before, 'цены на месте')
      const traces = await removedDocs(page)
      assert.deepEqual(traces.map((t) => [t.doc, t.price]), [['Счёт 15 ТеплоСнаб.xlsx', 981.83], ['Счёт 15 ТеплоСнаб.xlsx', 981.83]])
      // В окне: файла нет, вместо него — строка удалённого файла.
      assert.equal(await filesDialog(page).locator('.sp-td-file', { hasText: 'Счёт 15 ТеплоСнаб.xlsx' }).count(), 0)
      await goneChip(docs).waitFor()
      assert.match(plain(await goneChip(docs).innerText()), /Счёт15ТеплоСнаб\.xlsxудалён[\d.]+·егоценыстоятупозиций:2снятьценыоставить/)
      await docs.getByText('Его цены остались у позиций: 2', { exact: false }).waitFor()

      // Окно открыли заново — строка на месте (следы в базе). Снять цены: с подтверждением, только нетронутые.
      await closeTenderDocs(page)
      const again = await openDocsFiles(page)
      await goneChip(again).waitFor()
      // На кнопке окна документов — пометка: цены удалённого файла ждут решения.
      assert.equal(await again.getByRole('button', { name: 'Документы тендера: 0, ждут действия: 1' }).count(), 1)
      let asked = ''
      page.once('dialog', (d) => { asked = d.message(); d.accept() })
      await goneChip(again).getByRole('button', { name: 'снять цены' }).click()
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.filter((r) => r.tender_id === 'tender-p').length === 2)
      assert.match(asked, /Снять цены, поставленные из удалённого файла «Счёт 15 ТеплоСнаб\.xlsx»: 2\?/)
      assert.deepEqual(await tenderRates(page), ['ОВ: Изоляция K-Flex 13×15 = 96', 'ОВ: Кран шаровой Ду15 = 555'])
      await again.getByText('цен снято: 2', { exact: false }).waitFor()
      await goneChip(again).waitFor({ state: 'detached' })
      assert.deepEqual(await removedDocs(page), [])
      // Снятие — в журнале цен: цену можно вернуть из истории.
      const log = await page.evaluate(() => window.__fakeDb.tender_supply_rate_log.filter((l) => l.op === 'delete').map((l) => l.old_price))
      assert.deepEqual(log, [981.83, 981.83])
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('удаление счёта вместе с ценами; цену поправили после удаления файла — строка удалённого файла её не считает; «оставить» — цены обычные', async () => {
    let { page, context, errors } = await openPage()
    let docs
    try {
      await applyInvoice(page)
      docs = await openDocsFiles(page)
      await docs.getByRole('button', { name: 'Удалить файл «Счёт 15 ТеплоСнаб.xlsx»' }).click()
      await deleteDialog(page).getByRole('button', { name: 'Удалить файл и снять цены: 3' }).click()
      await deleteDialog(page).waitFor({ state: 'detached' })
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.filter((r) => r.tender_id === 'tender-p').length === 1)
      assert.deepEqual(await tenderRates(page), ['ОВ: Изоляция K-Flex 13×15 = 96'], 'ручная цена изоляции осталась')
      assert.equal(await supplyDocCount(page), 0)
      await docs.getByText('удалён, цен снято: 3', { exact: false }).waitFor()
      assert.equal(await goneChip(docs).count(), 0, 'снимать больше нечего')
      assert.deepEqual(await removedDocs(page), [], 'след ушёл вместе с ценами')
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }

    ;({ page, context, errors } = await openPage())
    try {
      await applyInvoice(page)
      docs = await openDocsFiles(page)
      await docs.getByRole('button', { name: 'Удалить файл «Счёт 15 ТеплоСнаб.xlsx»' }).click()
      await deleteDialog(page).getByRole('button', { name: 'Удалить только файл' }).click()
      await goneChip(docs).waitFor()
      assert.match(plain(await goneChip(docs).innerText()), /егоценыстоятупозиций:3/)
      await closeTenderDocs(page)
      // Трубу поправили руками (оба ВОР строки) — это уже не цена файла.
      await enter(page.getByLabel(price(TRUBA, TWO)), '1000')
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.filter((r) => r.supply_price === 1000).length === 2)
      docs = await openDocsFiles(page)
      await goneChip(docs).waitFor()
      assert.match(plain(await goneChip(docs).innerText()), /егоценыстоятупозиций:1/)
      const before = await tenderRates(page)
      await goneChip(docs).getByRole('button', { name: 'оставить' }).click()
      await goneChip(docs).waitFor({ state: 'detached' })
      await docs.getByText('оставлены как обычные цены', { exact: false }).waitFor()
      assert.deepEqual(await removedDocs(page), [])
      assert.deepEqual(await tenderRates(page), before, 'цены не тронуты')
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('удаление счёта, отказы: след цен не записался — файл не удаляется; файл не удалился — следа и строки удалённого файла нет; повтор — заново', async () => {
    const { page, context, errors } = await openPage()
    try {
      await applyInvoice(page)
      const docs = await openDocsFiles(page)
      const state = () => page.evaluate(() => [
        window.__fakeDb.s3_documents.filter((d) => d.doc_category === 'supply_doc').length,
        window.__fakeDb.tender_supply_links.length,
        window.__fakeDb.tender_supply_removed_docs.length,
        window.__fakeDb.tender_vor_supply_rates.filter((r) => r.tender_id === 'tender-p').length,
      ])
      // 1. Запись следа отвечает ошибкой: файл, документы позиций и цены на месте, окно говорит почему.
      await page.evaluate(() => {
        window.__fakeHold = ({ table, op }) => (table === 'tender_supply_removed_docs' && op === 'upsert' ? { error: { code: 'XX000', message: 'сбой записи' } } : {})
      })
      await docs.getByRole('button', { name: 'Удалить файл «Счёт 15 ТеплоСнаб.xlsx»' }).click()
      const ask = deleteDialog(page)
      await ask.getByRole('button', { name: 'Удалить файл и снять цены: 3' }).click()
      await ask.getByRole('alert').filter({ hasText: 'Файл не удалён: не записалось, какие цены поставлены из него' }).waitFor()
      assert.deepEqual(await state(), [1, 3, 0, 4])
      // 2. След записался, а файл не удалился: след убран, цены не тронуты, строки «удалён» нет.
      await page.evaluate(() => {
        window.__fakeHold = ({ table, op }) => (table === 's3_documents' && op === 'delete' ? { error: { code: '42501', message: 'permission denied for table s3_documents' } } : {})
      })
      await ask.getByRole('button', { name: 'Удалить файл и снять цены: 3' }).click()
      await ask.getByRole('alert').filter({ hasText: 'Файл не удалился' }).waitFor()
      await page.waitForFunction(() => window.__fakeDb.tender_supply_removed_docs.length === 0)
      assert.deepEqual(await state(), [1, 3, 0, 4])
      await ask.getByRole('button', { name: 'Отмена' }).click()
      await ask.waitFor({ state: 'detached' })
      assert.equal(await goneChip(docs).count(), 0)
      await filesDialog(page).locator('.sp-td-file', { hasText: 'Счёт 15 ТеплоСнаб.xlsx' }).waitFor()
      // 3. Сбой прошёл — удаление с ценами проходит целиком.
      await page.evaluate(() => { window.__fakeHold = null })
      await docs.getByRole('button', { name: 'Удалить файл «Счёт 15 ТеплоСнаб.xlsx»' }).click()
      await deleteDialog(page).getByRole('button', { name: 'Удалить файл и снять цены: 3' }).click()
      await deleteDialog(page).waitFor({ state: 'detached' })
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.filter((r) => r.tender_id === 'tender-p').length === 1)
      assert.deepEqual(await state(), [0, 0, 0, 1])
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('таблицы следов нет (миграция 20270223 не применена): цены файла снимаются только при удалении, об этом сказано; строки удалённого файла нет', async () => {
    const { page, context, errors } = await openPage('&noRemovedDocs=1')
    try {
      await applyInvoice(page)
      const docs = await openDocsFiles(page)
      await docs.getByRole('button', { name: 'Удалить файл «Счёт 15 ТеплоСнаб.xlsx»' }).click()
      const ask = deleteDialog(page)
      await ask.waitFor()
      assert.match(plain(await ask.innerText()), /Снятьихможнотолькосейчас/)
      await ask.getByRole('button', { name: 'Удалить только файл' }).click()
      await ask.waitFor({ state: 'detached' })
      await page.waitForFunction(() => !window.__fakeDb.s3_documents.some((d) => d.doc_category === 'supply_doc'))
      assert.equal((await tenderRates(page)).length, 4, 'цены на месте')
      assert.equal(await goneChip(docs).count(), 0)
      await docs.getByText('Его цены остались у позиций: 3.', { exact: false }).waitFor()
      const writes = await page.evaluate(() => window.__supabaseStats.requests.filter((r) => r.table === 'tender_supply_removed_docs' && r.op !== 'select').length)
      assert.equal(writes, 0, 'в таблицу, которой нет, ничего не пишем')
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('цена за упаковку, введённая руками: подсказка в строке и «исправить» — цена за единицу', async () => {
    const { page, context, errors } = await openPage()
    try {
      const docs = await openTenderDocs(page)
      await docs.locator('input[type=file]').setInputFiles({ name: 'Спецификация ЭТМ.xlsx', mimeType: XLSX_MIME, buffer: packXlsx() })
      await (await openFiles(docs)).locator('.sp-td-file', { hasText: 'Спецификация ЭТМ.xlsx' }).waitFor({ timeout: 60000 })
      await closeTenderDocs(page)
      // Новые цены из документов — числом на кнопке окна.
      await page.getByRole('button', { name: /^Счета и КП \(1\) · новых цен: \d+/ }).waitFor()
      await enter(page.getByLabel(price('Хомут монтажный', 'ОВ')), '500')
      const row = rowOf(page, 'Хомут монтажный', 'ОВ')
      await row.getByText('Похоже, это цена за упак (50 шт): за шт — 10,00 ₽.', { exact: false }).waitFor({ timeout: 30000 })
      await row.getByRole('button', { name: 'исправить' }).click()
      await page.waitForFunction(() => Number(window.__fakeDb.tender_vor_supply_rates.find((r) => r.material_name === 'Хомут монтажный')?.supply_price) === 10)
      await row.getByText('Похоже, это цена за', { exact: false }).waitFor({ state: 'detached' })
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('та же позиция в другом тендере с другой ед. изм.: сама не подставляется, в похожих — с пометкой; взять с пересчётом или как есть', async () => {
    const { page, context, errors } = await openPage('&otherUnit=1')
    try {
      const row = rowOf(page, 'Хомут монтажный', 'ОВ')
      const btn = row.locator('.sp-similar-btn')
      await btn.waitFor({ timeout: 30000 })
      assert.equal(plain(await btn.innerText()), 'похожиецены:1')
      assert.equal(await page.evaluate(() => window.__fakeDb.tender_vor_supply_rates.filter((r) => r.material_name === 'Хомут монтажный' && r.tender_id === 'tender-p').length), 0, 'сама не подставилась')
      await btn.click()
      const menu = page.getByRole('dialog', { name: 'Цены: Хомут монтажный' })
      const item = menu.getByRole('list', { name: 'Цены в другой ед. изм.' }).locator('li')
      await item.getByText('другая ед. изм.: цена за тыс. шт, здесь шт').waitFor()
      await item.getByText('тендер № 845').waitFor()
      await item.getByText('Пересчёт: 1 тыс. шт = 1000 шт', { exact: false }).waitFor()
      await item.getByRole('button', { name: /^Взять цену 10,00 ₽ за шт/ }).click()
      await page.waitForFunction(() => Number(window.__fakeDb.tender_vor_supply_rates.find((r) => r.material_name === 'Хомут монтажный' && r.tender_id === 'tender-p')?.supply_price) === 10)
      await btn.waitFor({ state: 'detached' })
      assert.equal((await rateOf(page, 'Хомут монтажный', 'ОВ')).source_rate_id ?? null, null, 'пересчитанная — своя цена')
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('ВОР обновлён: что изменилось — в шапке и строках; цена убранной позиции — перенести по согласию; ед. изм. — подтвердить; «просмотрено»', async () => {
    const { page, context, errors } = await openPage('&vorChanges=1')
    try {
      await page.getByText('Сметный отдел обновил ВОР: «ОВ»', { exact: false }).waitFor()
      await page.getByText('файл «ВОР_ОВ.xlsx» заменён новым: новых 1 · убрано 1 (с ценой 1) · объём 1 · ед. изм. 1', { exact: false }).waitFor()
      await page.getByText('загрузил(а) Сметов С. С.', { exact: false }).first().waitFor()
      // Строки: новая позиция, объём «было», ед. изм. «была», цена за другую единицу.
      await rowOf(page, 'Хомут монтажный', 'ОВ').getByText('новая позиция в ВОР').waitFor()
      assert.match(await rowOf(page, 'Хомут монтажный', 'ОВ').getAttribute('class'), /is-new/)
      const kran = rowOf(page, 'Кран шаровой Ду15', 'ОВ')
      await kran.getByText('объём изменился — было 40').waitFor()
      assert.match(await kran.getAttribute('class'), /is-changed/)
      await rowOf(page, 'Изоляция K-Flex 13×15', 'ОВ').getByText('ед. изм. изменилась — была «м2»').waitFor()
      assert.equal(await rowOf(page, 'Изоляция K-Flex 13×15', 'ОВ').locator('s.sp-was').innerText(), 'м2')
      await kran.getByText('цена — за «компл», а в ВОР теперь «шт»', { exact: false }).waitFor()
      // Фильтр «Изменения ВОР»: только изменённые строки и предложения перенести цену.
      await page.getByRole('button', { name: 'Изменения ВОР (4)' }).click()
      assert.equal(await page.getByLabel(price('Кран шаровой Ду15', 'ВК')).count(), 0, 'неизменённые скрыты')
      await rowOf(page, TRUBA, TWO).waitFor()
      await page.getByRole('button', { name: /^Все \(/ }).click()

      // Цена убранной «трубы (бухта)» сама на «трубу» не перешла — предложение перенести.
      assert.equal(await rateOf(page, 'Труба медная Ø12,7', 'ОВ'), null)
      const pipe = rowOf(page, TRUBA, TWO)
      await pipe.getByText('похоже на убранную из ВОР «Труба медная Ø12,7 (бухта)»', { exact: false }).waitFor()
      await pipe.getByRole('button', { name: `Перенести цену «Труба медная Ø12,7 (бухта)» на «${TRUBA}»` }).click()
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.find((r) => r.id === 'rate-p-old')?.material_name === 'Труба медная Ø12,7')
      await page.waitForFunction((l) => /950,00/.test(document.querySelector(`[aria-label="${l}"]`)?.value || ''), price(TRUBA, TWO))
      await page.getByText('перенесена на «Труба медная Ø12,7»', { exact: false }).waitFor()
      // Цена перенесена на позицию одного ВОР — строка говорит, что не во всех.
      await pipe.getByText('цена не во всех ВОР', { exact: false }).waitFor()
      assert.equal(await page.locator('.sp-orphans').count(), 0, 'цен без позиции не осталось')
      assert.equal((await rateOf(page, 'Труба медная Ø12,7', 'ОВ')).id, 'rate-p-old', 'та же строка цены')

      // Кран: цена верна и за «шт».
      await kran.getByRole('button', { name: 'цена верна за «шт»' }).click()
      await page.waitForFunction(() => window.__fakeDb.tender_vor_supply_rates.find((r) => r.id === 'rate-p-kran').unit === 'шт')
      await kran.getByText('цена — за «компл»', { exact: false }).waitFor({ state: 'detached' })

      // История версий: что изменилось и цены до изменения.
      await page.getByRole('button', { name: 'Версии ВОР' }).click()
      const dialog = page.getByRole('dialog', { name: 'Версии ВОР' })
      await dialog.getByRole('button', { name: /ВОР «ОВ».*ВОР обновлён/ }).click()
      await dialog.getByText('Цены ВОР до изменения: 3', { exact: false }).waitFor()
      await dialog.getByRole('cell', { name: 'Труба медная Ø12,7 (бухта)' }).first().waitFor()
      await dialog.getByRole('button', { name: 'Закрыть' }).click()

      // Просмотрено: подсветка и уведомление уходят, версия — в истории.
      await page.getByRole('button', { name: 'изменения просмотрены', exact: true }).click()
      await page.waitForFunction(() => window.__fakeDb.tender_supply_revisions.find((r) => r.id === 7).reviewed_at)
      await page.getByText('Сметный отдел обновил ВОР', { exact: false }).waitFor({ state: 'detached' })
      assert.equal(await page.getByText('новая позиция в ВОР').count(), 0)
      const rpc = await page.evaluate(() => window.__supabaseStats.requests.filter((r) => r.op === 'rpc').map((r) => [r.table, r.args]))
      assert.deepEqual(rpc.find(([t]) => t === 'rpc:supply_revisions_review')[1], { p_tender: 'tender-p', p_ids: [7] })
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('новый файл ВОР с другим именем: спросить «новая версия или отдельный ВОР»; «да» — после окна с последствиями', async () => {
    const { page, context, errors } = await openPage('&vorQuestion=1')
    try {
      const q = page.locator('.sp-version-q')
      await q.getByText('Новый файл ВОР «ВОР_ОВ изм.1.xlsx» — это новая версия ВОР «ОВ»?', { exact: false }).waitFor()
      assert.match(plain(await q.innerText()), /Совпадаетматериалов:2из4·файлпрежнегоВОРудалён/)
      await q.getByRole('button', { name: 'Да, новая версия' }).click()
      const dialog = page.getByRole('dialog', { name: 'Новая версия ВОР «ОВ»' })
      await dialog.getByText('позиций было 4, станет 3', { exact: false }).waitFor()
      await dialog.getByText('Цена останется сама у позиций с тем же наименованием: 0', { exact: false }).waitFor()
      await dialog.getByText('позиции с ценой наименования в новом файле нет', { exact: false }).waitFor()
      assert.match(plain(await dialog.innerText()), /У1позициисценой/)
      await dialog.getByRole('button', { name: 'Да, это новая версия' }).click()
      await page.waitForFunction(() => !window.__fakeDb.tender_supply_sources.some((s) => s.estimate_name === 'ВОР_ОВ изм.1'))
      await q.first().waitFor({ state: 'detached' })
      assert.match(await (await openVors(page)).locator('.sp-vor-line', { hasText: 'ВОР «ОВ»' }).getAttribute('title'), /файл «ВОР_ОВ изм\.1\.xlsx», лист «Материалы»/)
      const rpc = await page.evaluate(() => window.__supabaseStats.requests.filter((r) => r.table === 'rpc:supply_vor_adopt').map((r) => r.args))
      assert.deepEqual(rpc, [{ p_tender: 'tender-p', p_new: 'ВОР_ОВ изм.1', p_old: 'ОВ' }])
      await page.getByText('ВОР «ОВ» — новая версия из файла «ВОР_ОВ изм.1.xlsx»', { exact: false }).waitFor()
      // Изоляции в новом файле нет — её цена в «Ценах без позиции», с переносом по согласию.
      await page.locator('.sp-orphans').getByText('Изоляция K-Flex 13×15', { exact: false }).waitFor()
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
    // «Нет, отдельный ВОР» — ответ запоминается в базе, вопрос уходит.
    const second = await openPage('&vorQuestion=1')
    try {
      await second.page.locator('.sp-version-q').getByRole('button', { name: 'Нет, отдельный ВОР' }).click()
      await second.page.waitForFunction(() => window.__fakeDb.tender_supply_sources.find((s) => s.id === 'src-p3').separate_at)
      await second.page.locator('.sp-version-q').waitFor({ state: 'detached' })
      assert.equal(await second.page.evaluate(() => window.__fakeDb.tender_supply_sources.length), 3, 'оба ВОР остались')
      assert.deepEqual(second.errors, [])
    } finally {
      await second.context.close()
    }
  })

  it('реестр тендеров на материалы: «ВОР изменён», пока снабжение не посмотрело изменения', async () => {
    const { page, context, errors } = await open('&matTenders=1&vorChanges=1', '/tenders/materials')
    try {
      const link = page.locator('a.tp-pricing-link[href$="/tenders/materials/mat-1/pricing"]')
      await link.getByText('ВОР изменён').waitFor({ timeout: 120000 })
      assert.match(await link.getAttribute('title'), /ВОР «ВОР ЭОМ»: добавлен ВОР из файла «ВОР ЭОМ\.xlsx»: позиций 12/)
      assert.equal(await page.locator('a.tp-pricing-link[href$="/tenders/materials/mat-2/pricing"]').getByText('ВОР изменён').count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('таблицы версий ВОР нет (миграция 20261029 не применена) — расценка работает как раньше', async () => {
    const { page, context, errors } = await openPage('&noVersions=1')
    try {
      await vors(page, 'ВОРы тендера: 2').waitFor()
      assert.equal(await page.getByRole('button', { name: 'Версии ВОР' }).count(), 0)
      assert.equal(await page.locator('.sp-version-q, .sp-rev-banner').count(), 0)
      await pricedCount(page, 1, 5)
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  it('миграция не применена — понятное сообщение, страница не падает', async () => {
    const { page, context, errors } = await openPage('&missing=1')
    try {
      await page.getByText('Расценка на сайте ещё не включена', { exact: false }).first().waitFor()
      assert.equal(await page.locator('.sp-table').count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })
})
