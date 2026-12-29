// Акты КС раздела «Договоры» кабинета подрядчика в браузере (стенд tests/tender/ui/cabinet.html): объёмы → КС-2 и КС-3 → сканы →
// предъявление, суммы нарастающим итогом, НДС, загрузка КС-2 с выбором позиции и ведомость в 5000 строк. Свои договоры —
// через window.__contractsExtra. Правила без браузера — tests/contracts/contractor-contracts-*.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import JSZip from 'jszip'
import XLSX from 'xlsx'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import { markTourSeen } from './lib/tour-seen.mjs'

const launch = browserLaunchOptions()
const WAIT = 120000
const RPC = ['psdc_get', 'psdc_get_rows', 'psdc_compare'].map((name) => `rpc:${name}`)

// Текст экрана без неразрывных пробелов и мягких переносов — так суммы сравниваются строкой.
const plain = (value) => String(value).replace(/\u00ad/g, '').replace(/\s+/g, ' ').trim()

// ── Свои договоры ───────────────────────────────────────────────────────────

const contract = (id, over) => ({ id, record_type: 'dp', parent_contract_id: null, root_contract_id: null, status: 'completed', display_id: 150,
  counterparty_id: 'cp-alpha', contract_date: '2026-01-10', object_id: 'co-2', contract_number: id, work_name: id, ...over })
const section = (id, number, name) => ({ kind: 'section', id, number, name, parent: null })
const work = (id, number, name, unit, volume, matPrice, workPrice, parent) => ({ kind: 'work', id, number, name, unit, volume, matPrice, workPrice, parent })

// Цена 10,01 и объём 2,001: округление каждого акта отдельно дало бы 20,05 вместо 20,03.
const KOPECKS = {
  contracts: [contract('c-kop', { psdc_applied_id: 'p-kop' })],
  psdc: { 'p-kop': { vat: '22', included: true, rows: [section('k-s', '1', 'Мелкие работы'), work('k-1', '1.1', 'Затирка швов', 'м2', '2.001', 0, 10.01, 'k-s')] } },
}
// Основной договор с НДС в цене, доп. работы — без НДС.
const MIXED = {
  contracts: [
    contract('c-mix', { psdc_applied_id: 'p-mix' }),
    contract('c-mix-ds', { record_type: 'ds_extra', parent_contract_id: 'c-mix', root_contract_id: 'c-mix', contract_number: '1', amount_includes_vat: false,
      psdc_applied_id: 'p-mix-ds' }),
  ],
  psdc: {
    'p-mix': { vat: '22', included: true, rows: [section('a-s', '1', 'Основные'), work('a-1', '1.1', 'Стяжка пола', 'м2', '10', 0, 122, 'a-s')] },
    'p-mix-ds': { vat: '22', included: false, rows: [section('e-s', '1', 'Добавочные'), work('e-1', '1.1', 'Грунтовка', 'м2', '10', 0, 100, 'e-s')] },
  },
}
const NO_RATE = {
  contracts: [contract('c-norate', { vat_rate: null, psdc_applied_id: 'p-norate' })],
  psdc: { 'p-norate': { vat: null, included: true, rows: [section('n-s', '1', 'Работы'), work('n-1', '1.1', 'Монтаж', 'шт', '10', 0, 100, 'n-s')] } },
}
// Одно наименование в двух разделах — «несколько позиций».
const TWINS = {
  contracts: [contract('c-twins', { psdc_applied_id: 'p-twins' })],
  psdc: { 'p-twins': { vat: '22', included: true, rows: [
    section('t-s1', '1', 'Первый этаж'),
    work('t-1', '1.1', 'Штукатурка стен', 'м2', '100', 0, 500, 't-s1'),
    work('t-2', '1.2', 'Окраска стен водоэмульсионная', 'м2', '200', 0, 300, 't-s1'),
    work('t-3', '1.3', 'Монтаж перегородок', 'м2', '30', 0, 900, 't-s1'),
    section('t-s2', '2', 'Второй этаж'),
    work('t-4', '2.1', 'Штукатурка стен', 'м2', '50', 0, 500, 't-s2'),
  ] } },
}
function bigExtra(count) {
  const rows = []
  for (let i = 0; i < count; i += 1) {
    const s = Math.floor(i / 50)
    if (i % 50 === 0) rows.push(section(`bs-${s}`, String(s + 1), `Раздел ${s + 1}`))
    rows.push(work(`bw-${i}`, `${s + 1}.${(i % 50) + 1}`, `Работа номер ${i + 1}`, 'м2', '10', 100, 50, `bs-${s}`))
  }
  return { contracts: [contract('c-big', { psdc_applied_id: 'p-big' })], psdc: { 'p-big': { vat: '22', included: true, rows } } }
}

// ── Книги Excel ─────────────────────────────────────────────────────────────

const workbook = (rows) => {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'КС-2')
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })
}
const upload = (name, buffer) => ({ name, mimeType: 'application/octet-stream', buffer })
// Подвал окна «КС-2» сразу после смены вида (выбор столбца ↔ сопоставление) касаний и щелчков не принимает — человек их и не
// делает. Ждём кадр, в котором вид показан, и дольше паузы.
const settle = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(() => setTimeout(done, 600)))))
// Середина элемента — для касания по координатам: что бы там ни оказалось к этому времени.
const middle = async (locator) => {
  const box = await locator.boundingBox()
  return [box.x + box.width / 2, box.y + box.height / 2]
}
const underPoint = (page, point) => page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.textContent, point)
// Отметки времени самих нажатий — по ним, а не по часам теста, видно, сколько прошло между касаниями.
const watchClicks = (page) => page.evaluate(() => {
  window.__clicks = []
  addEventListener('click', (event) => window.__clicks.push(event.timeStamp), true)
})
const clickGap = (page) => page.evaluate(() => window.__clicks[1] - window.__clicks[0])
const scan = (name, body) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(body) })

describe('Раздел «Договоры»: акты КС', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 900000 }, () => {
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

  async function open(contractId, { extra = null, more = '', viewport = { width: 1500, height: 950 }, touch = false } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport, hasTouch: touch, acceptDownloads: true })
    await markTourSeen(context)
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|Договоры:/.test(m.text())) errors.push(m.text()) })
    if (extra) await page.addInitScript((value) => { window.__contractsExtra = value }, extra)
    const place = `/contractor?tab=contracts&contract=${contractId}&view=acts${more}`
    await page.goto(`${stand.url.replace('index.html', 'cabinet.html')}?latency=0&preview=1&route=${encodeURIComponent(place)}`)
    await page.locator('.ccn-screen [aria-label="Акты КС"], .ccn-screen .ccn-dochead').first().waitFor({ timeout: WAIT })
    return {
      page,
      // Акты живут в памяти страницы: ни одной записи на сервер и в хранилище.
      async done() {
        const { requests, actions } = await page.evaluate(() => ({
          requests: window.__supabaseStats.requests.map((r) => ({ table: r.table, op: r.op })),
          actions: (window.__fakeS3Actions || []).map((a) => a.action),
        }))
        assert.deepEqual(requests.filter((r) => !['select', 'rpc'].includes(r.op)), [], 'записи на сервер')
        assert.deepEqual(requests.filter((r) => r.op === 'rpc' && !RPC.includes(r.table)), [], 'лишние функции базы')
        assert.deepEqual(actions.filter((a) => a !== 'download'), [], 'запись в хранилище')
        assert.deepEqual(errors, [])
        await context.close()
      },
    }
  }

  const text = async (locator) => plain(await locator.innerText())
  const has = async (locator, part) => assert.ok((await text(locator)).includes(part), `нет «${part}» в «${await text(locator)}»`)
  const hasNot = async (locator, part) => assert.ok(!(await text(locator)).includes(part), `лишнее «${part}» в «${await text(locator)}»`)
  const button = (scope, name) => scope.getByRole('button', { name, exact: true })
  const field = (page, rowId) => page.locator(`.vor-grid tbody tr[data-vor-row="${rowId}"] input.ccn-qty`)
  const cellOf = (page, rowId, key) => text(page.locator(`.vor-grid tbody tr[data-vor-row="${rowId}"] td.vor-c-${key}`))
  const foot = (page) => page.locator('.vor-grid tfoot tr').allInnerTexts().then((list) => list.map(plain))
  const band = (page) => page.locator('.bid-vs-wrap').first()
  const head = (page) => page.locator('.ccn-dochead')
  const period = (page) => page.getByRole('combobox', { name: 'Отчётный период' })
  const formButton = (page) => button(page, 'Сформировать КС-2 и КС-3')
  const scanInput = (page) => page.getByLabel('Подписанные сканы КС-2 и КС-3').first()
  const block = (page, id) => page.locator(`[data-block="${id}"]`)
  const listRows = (page) => page.locator('.ccn-list tbody tr[data-act]')
  const listRow = (page, n) => page.locator(`.ccn-list tbody tr[data-act="${n}"]`)
  const toList = (page) => head(page).getByRole('link', { name: 'Акты КС' }).click()
  const dialog = (page) => page.getByRole('dialog')
  const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)

  async function download(page, click) {
    const [file] = await Promise.all([page.waitForEvent('download', { timeout: WAIT }), click()])
    return { name: file.suggestedFilename(), bytes: fs.readFileSync(await file.path()) }
  }
  const unzipped = async (bytes) => {
    const zip = await JSZip.loadAsync(bytes)
    return (await Promise.all(Object.keys(zip.files).filter((name) => name.endsWith('.xml')).map((name) => zip.file(name).async('string')))).join('')
  }

  async function newAct(page, number) {
    await button(page, 'Новый акт').click()
    await head(page).getByRole('heading', { name: `Акт № ${number}` }).waitFor({ timeout: WAIT })
  }
  // Объёмы черновика → формы → скан → предъявление.
  async function present(page, volumes) {
    for (const [rowId, value] of Object.entries(volumes)) await field(page, rowId).fill(value)
    await formButton(page).click()
    await scanInput(page).setInputFiles(scan('Скан.pdf', 'скан'))
    await button(page, 'Предъявить').click()
    await button(dialog(page), 'Предъявить').click()
    await head(page).getByText('Предъявлен', { exact: true }).waitFor({ timeout: WAIT })
  }
  async function openImport(page, file) {
    await button(page, 'Загрузить КС-2').click()
    await dialog(page).getByLabel('Файл КС-2').setInputFiles(file)
  }
  const line = (page, sourceRow) => dialog(page).locator(`.ccn-match > li[data-line="${sourceRow}"]`)
  const picker = (page, sourceRow) => line(page, sourceRow).getByRole('combobox')
  const option = (page, sourceRow, id) => line(page, sourceRow).locator(`[role="option"][data-row="${id}"]`)
  const transfer = (page) => button(dialog(page), 'Перенести в акт')
  // Строка под выбором: её называет поле для диктора.
  const activeRow = async (page, sourceRow) => {
    const id = await picker(page, sourceRow).getAttribute('aria-activedescendant')
    return id && line(page, sourceRow).locator(`[id="${id}"]`).getAttribute('data-row')
  }

  // ── Путь акта ─────────────────────────────────────────────────────────────

  it('объёмы → КС-2 и КС-3 → сканы → предъявление; один черновик; объём и период сбрасывают формы', async () => {
    const { page, done } = await open('c-mono')
    await has(page.locator('.ccn-list'), 'Актов пока нет.')
    await newAct(page, 1)
    assert.equal(await period(page).inputValue(), '2026-03')
    // Акт один на договор с его ДС: строки под названием части.
    const parts = page.locator('.vor-grid tbody tr.bid-kp-doc')
    assert.deepEqual(await parts.locator('th').allInnerTexts().then((list) => list.map(plain)),
      ['Основной договор, ПДЦ в редакции ДС № 1', 'ДС № 2, дополнительные работы'])
    assert.equal(await formButton(page).isDisabled(), true)
    await has(page.locator('.kp-confirm').first(), 'Введите объёмы за период')
    await field(page, 'd1-m-1').fill('10')
    await field(page, 'x-1').fill('1,5')
    for (const part of ['позиций 2', 'Без НДС, ₽ 92 540,98', 'НДС 22 %, ₽ 20 359,02', 'Всего с НДС, ₽ 112 900,00']) await has(band(page), part)
    for (const [i, sum] of ['97 000,00', '15 900,00'].entries()) await has(parts.nth(i), sum)
    assert.ok((await foot(page))[0].startsWith('ИТОГО за период с НДС 112 900,00'))
    assert.equal(await cellOf(page, 'd1-m-1', 'rest'), '120,5')

    // Второй черновик не начать: кнопка называет, что мешает.
    await toList(page)
    assert.equal(await button(page, 'Новый акт').isDisabled(), true)
    await has(page.locator('.kp-confirm'), 'Сначала предъявите или удалите черновик акта № 1')
    await has(listRow(page, 1), 'КС-2 и КС-3 ещё не сформированы')
    await listRow(page, 1).getByRole('link', { name: 'Продолжить: Акт № 1' }).click()
    assert.equal(await field(page, 'd1-m-1').inputValue(), '10')

    await formButton(page).click()
    await has(block(page, 'act-files'), 'КС-2 № 1.xlsx')
    const ks2 = await download(page, () => block(page, 'act-files').getByRole('button', { name: 'Скачать «КС-2 № 1.xlsx»' }).click())
    assert.equal(ks2.name, 'КС-2 № 1.xlsx')
    assert.ok((await unzipped(ks2.bytes)).includes('Устройство приямка'))
    // Без сканов предъявить нечем.
    assert.equal(await button(page, 'Предъявить').count(), 0)
    await field(page, 'd1-m-1').fill('11')
    await formButton(page).waitFor()
    assert.equal(await block(page, 'act-files').count(), 0)
    await field(page, 'd1-m-1').fill('10')
    await formButton(page).click()
    await period(page).selectOption('2026-04')
    await formButton(page).waitFor()
    assert.equal(await block(page, 'act-files').count(), 0)
    await formButton(page).click()

    // Одинаковые имена, «Убрать», отказ по размеру и скачивание того же файла.
    await scanInput(page).setInputFiles([scan('Скан.pdf', 'первый'), scan('Скан.pdf', 'второй')])
    await has(block(page, 'act-files'), 'Скан (2).pdf')
    const second = await download(page, () => block(page, 'act-files').getByRole('button', { name: 'Скачать «Скан (2).pdf»' }).click())
    assert.deepEqual([second.name, second.bytes.toString()], ['Скан (2).pdf', 'второй'])
    await block(page, 'act-files').getByRole('button', { name: 'Убрать «Скан.pdf»' }).click()
    await hasNot(block(page, 'act-files'), 'Скачать «Скан.pdf»')
    assert.equal(await block(page, 'act-files').getByRole('button', { name: 'Убрать «Скан.pdf»' }).count(), 0)
    assert.equal(await block(page, 'act-files').getByRole('button', { name: /^Убрать/ }).count(), 1)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccn-acts-'))
    try {
      const big = path.join(dir, 'Большой скан.pdf')
      fs.writeFileSync(big, '')
      fs.truncateSync(big, 50 * 1024 * 1024 + 1)
      await scanInput(page).setInputFiles(big)
      await has(page.getByRole('alert'), 'Не приложены — больше 50 МБ: Большой скан.pdf.')
      await hasNot(block(page, 'act-files'), 'Большой скан')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }

    await button(page, 'Предъявить').click()
    for (const part of ['апрель 2026', 'Всего с НДС 112 900,00 ₽', 'Скан (2).pdf', 'После предъявления изменить объёмы нельзя.']) await has(dialog(page), part)
    await button(dialog(page), 'Предъявить').click()
    await head(page).getByText('Предъявлен', { exact: true }).waitFor({ timeout: WAIT })
    for (const part of ['Акт № 1, апрель 2026', 'период 01.04.2026 – 30.04.2026']) await has(head(page), part)
    assert.equal(await page.locator('input.ccn-qty').count(), 0)
    assert.equal(await page.getByRole('button', { name: /Удалить|Отозвать|Вернуть/ }).count(), 0)
    assert.equal(await cellOf(page, 'd1-m-1', 'own'), '10')
    await has(block(page, 'ks3'), 'Всего с НДС 112 900,00 112 900,00 112 900,00')
    const signed = await download(page, () => block(page, 'scans').getByRole('button', { name: /Скачать/ }).click())
    assert.equal(signed.bytes.toString(), 'второй')
    const ks3 = await download(page, () => button(head(page), 'КС-3').click())
    assert.equal(ks3.name, 'КС-3 № 1.xlsx')

    // Второй акт: следующий месяц, «Предъявлено ранее» и остаток от первого.
    await toList(page)
    for (const part of ['апрель 2026', '112 900,00', 'сканов: 1', 'Предъявлен']) await has(listRow(page, 1), part)
    const listed = await download(page, () => button(listRow(page, 1), 'КС-2').click())
    assert.equal(listed.name, 'КС-2 № 1.xlsx')
    await newAct(page, 2)
    assert.equal(await period(page).inputValue(), '2026-05')
    assert.equal(await cellOf(page, 'd1-m-1', 'before'), '10')
    assert.equal(await cellOf(page, 'd1-m-1', 'rest'), '120,5')
    await present(page, { 'd1-m-1': '5' })
    assert.equal(await cellOf(page, 'd1-m-1', 'before'), '10')
    await has(block(page, 'ks3'), 'Всего с НДС 161 400,00 161 400,00 48 500,00')
    await toList(page)
    await has(listRow(page, 2), '48 500,00 161 400,00')
    // В первом акте «ранее» — до него, а не к сегодняшнему дню.
    await listRow(page, 1).getByRole('link', { name: 'Открыть: Акт № 1' }).click()
    assert.equal(await cellOf(page, 'd1-m-1', 'before'), '0')
    await has(block(page, 'ks3'), 'Всего с НДС 112 900,00 112 900,00 112 900,00')
    await done()
  })

  it('превышение и не число: красные поля, предъявить нельзя, остальные строки считаются; удаление черновика', async () => {
    const { page, done } = await open('c-mono')
    await newAct(page, 1)
    await field(page, 'd1-m-1').fill('200')
    await field(page, 'd1-m-2').fill('1 м')
    await field(page, 'd1-m-3').fill('10')
    assert.equal(await field(page, 'd1-m-1').getAttribute('aria-invalid'), 'true')
    assert.equal(await field(page, 'd1-m-2').getAttribute('aria-invalid'), 'true')
    assert.equal(await field(page, 'd1-m-3').getAttribute('aria-invalid'), null)
    assert.equal(await cellOf(page, 'd1-m-1', 'rest'), '−69,5')
    assert.equal(await cellOf(page, 'd1-m-3', 'total'), '3 500,00')
    assert.equal(await formButton(page).isDisabled(), true)
    await has(page.locator('.kp-confirm').first(), 'Исправьте объёмы больше ПДЦ')
    await has(page.locator('.kp-line'), 'больше ПДЦ: 1, не число: 1')
    const chip = page.locator('label.bid-chip', { hasText: 'С ошибкой' })
    await has(chip, '2')
    await chip.click()
    assert.equal(await page.locator('.vor-grid tbody tr.vor-pos').count(), 2)
    // Исправленная строка из отбора не пропадает, пока он включён.
    await field(page, 'd1-m-1').fill('1')
    assert.equal(await page.locator('.vor-grid tbody tr.vor-pos').count(), 2)
    await has(page.locator('.kp-confirm').first(), 'Исправьте объёмы: в поле не число')
    await field(page, 'd1-m-2').fill('')
    assert.equal(await formButton(page).isDisabled(), false)
    await page.locator('label.bid-chip', { hasText: 'Больше ПДЦ' }).click()
    assert.equal(await page.locator('.vor-grid tbody tr.vor-pos').count(), 6)

    await button(page, 'Очистить объёмы').click()
    await button(dialog(page), 'Очистить').click()
    assert.equal(await field(page, 'd1-m-3').inputValue(), '')
    await button(page, 'Удалить черновик акта № 1').click()
    await button(dialog(page), 'Удалить').click()
    await has(page.locator('.ccn-list'), 'Актов пока нет.')
    await newAct(page, 1)
    await done()
  })

  it('суммы нарастающим итогом: пять актов дают цену по ПДЦ до копейки, дальше акт не начать', async () => {
    const { page, done } = await open('c-kop', { extra: KOPECKS })
    const amounts = ['5,01', '5,00', '5,01', '5,00', '0,01']
    for (const [i, value] of ['0,5', '0,5', '0,5', '0,5', '0,001'].entries()) {
      await newAct(page, i + 1)
      await field(page, 'k-1').fill(value)
      assert.equal(await cellOf(page, 'k-1', 'total'), amounts[i], `акт № ${i + 1}`)
      await present(page, {})
      assert.equal(await cellOf(page, 'k-1', 'total'), amounts[i], `предъявленный акт № ${i + 1}`)
      await toList(page)
    }
    const numbers = () => listRows(page).evaluateAll((list) => list.map((el) => el.dataset.act))
    assert.deepEqual(await numbers(), ['5', '4', '3', '2', '1'])
    await page.locator('.ccn-list thead').getByRole('button', { name: '№' }).click()
    assert.deepEqual(await numbers(), ['1', '2', '3', '4', '5'])
    for (const [i, value] of amounts.entries()) await has(listRow(page, i + 1), value)
    await has(listRow(page, 5), '0,01 20,03 100 %')
    for (const part of ['актов 5', 'Остаток ПДЦ, ₽ 0,00', 'Предъявлено с НДС, ₽ 20,03', 'от ПДЦ 100 %']) await has(band(page), part)
    assert.equal(await button(page, 'Новый акт').isDisabled(), true)
    await has(page.locator('.kp-confirm'), 'Работы по ПДЦ предъявлены полностью')
    await done()
  })

  // ── НДС, «ПДЦ неполная», статусы ──────────────────────────────────────────

  it('цены без НДС и «ПДЦ неполная» — в черновике и в предъявленном акте', async () => {
    const { page, done } = await open('c-facade')
    await newAct(page, 1)
    const warning = page.locator('.ccn-act-note[role="note"]')
    assert.equal(plain(await warning.innerText()), 'ПДЦ неполная: ДС № 1')
    await field(page, 'f-1').fill('10')
    for (const part of ['Без НДС, ₽ 27 500,00', 'НДС 22 %, ₽ 6 050,00', 'Всего с НДС, ₽ 33 550,00']) await has(band(page), part)
    await present(page, {})
    assert.equal(plain(await warning.innerText()), 'ПДЦ неполная: ДС № 1')
    await has(block(page, 'ks3'), 'Без НДС 27 500,00 27 500,00 27 500,00')
    await has(block(page, 'ks3'), 'Всего с НДС 33 550,00')
    await toList(page)
    await has(page.locator('.ccn-list thead'), 'За период без НДС, ₽')
    await done()
  })

  it('ставка 0 у приостановленного договора, ставка не указана и разные режимы НДС у частей', async () => {
    const roof = await open('c-roof')
    await newAct(roof.page, 1)
    await field(roof.page, 'r-1').fill('10')
    for (const part of ['Без НДС, ₽ 11 300,00', 'Всего, ₽ 11 300,00']) await has(band(roof.page), part)
    await hasNot(band(roof.page), 'НДС 0')
    assert.equal((await foot(roof.page)).length, 1)
    await present(roof.page, {})
    await hasNot(block(roof.page, 'ks3'), 'НДС 0')
    await has(block(roof.page, 'ks3'), 'Всего 11 300,00 11 300,00 11 300,00')
    await roof.done()

    const unknown = await open('c-norate', { extra: NO_RATE })
    await newAct(unknown.page, 1)
    await field(unknown.page, 'n-1').fill('2')
    for (const part of ['Без НДС, ₽ —', 'НДС: ставка не указана, ₽ —', 'Всего с НДС, ₽ 200,00']) await has(band(unknown.page), part)
    await unknown.done()

    const mixed = await open('c-mix', { extra: MIXED })
    await newAct(mixed.page, 1)
    await field(mixed.page, 'a-1').fill('10')
    await field(mixed.page, 'e-1').fill('10')
    // 1220 с НДС — это 1000 без НДС; к ним 1000 без НДС и 220 сверху.
    for (const part of ['Без НДС, ₽ 2 000,00', 'НДС 22 %, ₽ 440,00', 'Всего с НДС, ₽ 2 440,00']) await has(band(mixed.page), part)
    await has(mixed.page.locator('.vor-grid tbody'), 'ДС № 1, дополнительные работы · цены без НДС')
    await present(mixed.page, {})
    await toList(mixed.page)
    await has(mixed.page.locator('.ccn-list thead'), 'За период без НДС, ₽')
    await has(listRow(mixed.page, 1), '2 000,00 2 000,00 100 %')
    await mixed.done()
  })

  it('договор на подписании: акты закрыты с причиной; неизвестный номер акта открывает реестр', async () => {
    const sign = await open('c-sign')
    assert.equal(await button(sign.page, 'Новый акт').isDisabled(), true)
    await has(sign.page.locator('.ccn-list'), 'Акты — после подписания договора.')
    await sign.done()
    const lost = await open('c-mono', { more: '&act=99' })
    await has(lost.page.locator('.ccn-list'), 'Актов пока нет.')
    await lost.done()
  })

  // ── Загрузка КС-2 ─────────────────────────────────────────────────────────

  it('шаблон КС-2: выгрузить, заполнить, загрузить — объёмы те же и заменяют введённые', async () => {
    const { page, done } = await open('c-mono')
    await newAct(page, 1)
    await field(page, 'd1-m-5').fill('3')
    const template = await download(page, () => button(page, 'Шаблон КС-2').click())
    assert.match(template.name, /^Шаблон КС-2 .*\.xlsx$/)
    const volumes = { 'd1-m-1': 10.5, 'd1-m-2': 1.25, 'd1-m-3': 12.34567, 'x-1': 0.00001 }
    const book = XLSX.read(template.bytes, { type: 'buffer' })
    const sheet = book.Sheets[book.SheetNames[0]]
    const grid = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' })
    const header = grid.findIndex((cells) => cells.includes('Объём за период'))
    const column = grid[header].indexOf('Объём за период')
    const idColumn = grid[header].indexOf('ID строки')
    let filled = 0
    grid.forEach((cells, r) => {
      const value = volumes[cells[idColumn]]
      if (value === undefined) return
      sheet[XLSX.utils.encode_cell({ r, c: column })] = { t: 'n', v: value }
      filled += 1
    })
    assert.equal(filled, 4)
    await openImport(page, upload('КС-2 заполненная.xlsx', XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })))
    await dialog(page).locator('.ccn-match').waitFor({ timeout: WAIT })
    assert.equal(await dialog(page).locator('.ccn-match > li').count(), 4)
    assert.equal(await dialog(page).locator('.ccn-match .cab-chip.is-done').count(), 4)
    await has(dialog(page), 'Прежние объёмы черновика заменятся')
    await hasNot(dialog(page), 'округлено')
    // До переноса черновик не тронут.
    assert.equal(await field(page, 'd1-m-5').inputValue(), '3')
    await transfer(page).click()
    const values = { 'd1-m-1': '10,5', 'd1-m-2': '1,25', 'd1-m-3': '12,34567', 'x-1': '0,00001', 'd1-m-5': '' }
    for (const [rowId, value] of Object.entries(values)) assert.equal(await field(page, rowId).inputValue(), value, rowId)
    await done()
  })

  it('загрузка своей формы: несколько позиций, нет позиции, повтор, округление, неверный объём и выбор с клавиатуры', async () => {
    const { page, done } = await open('c-twins', { extra: TWINS })
    await newAct(page, 1)
    await openImport(page, upload('Форма подрядчика.xlsx', workbook([
      ['Наименование работ', 'Ед. изм.', 'Количество'],
      ['Штукатурка стен', 'м2', 10],
      ['Окраска стен водоэмульсионная краска', 'м2', 0.1234567],
      ['Погрузка мусора', 'шт', 1],
      ['Монтаж перегородок', 'м2', '-2'],
      ['Монтаж перегородок', 'м2', 5],
    ])))
    await dialog(page).locator('.ccn-match').waitFor({ timeout: WAIT })
    await has(line(page, 2), 'несколько позиций')
    await has(line(page, 3), 'похоже, проверьте')
    await has(line(page, 3), '0,12346 м2 округлено')
    await has(line(page, 4), 'нет позиции')
    for (const n of [5, 6]) await has(line(page, n), `повтор позиции строка файла ${n}`)
    await hasNot(line(page, 2), 'округлено')
    assert.equal(await transfer(page).isDisabled(), true)
    await has(dialog(page).locator('.ccn-import-total'), 'Сумма с НДС')
    await hasNot(dialog(page), 'NaN')

    // Клавиатура: стрелка открывает список, Escape закрывает только его, Enter выбирает.
    const many = picker(page, 2)
    await many.focus()
    await many.press('ArrowDown')
    await has(line(page, 2), 'Подходят несколько: 2.')
    assert.deepEqual(await line(page, 2).getByRole('option').evaluateAll((list) => list.map((el) => el.dataset.row)), ['skip', 't-1', 't-4'])
    await many.press('Escape')
    assert.equal(await line(page, 2).getByRole('listbox').count(), 0)
    assert.equal(await dialog(page).count(), 1)
    // Открытие и Enter ничего не выбирают: из подходящих человек выбирает сам.
    await many.press('Enter')
    assert.equal(await activeRow(page, 2), null)
    await many.press('Enter')
    assert.equal(await line(page, 2).getByRole('listbox').count(), 1)
    await has(line(page, 2), 'несколько позиций')
    for (let i = 0; i < 3; i += 1) await many.press('ArrowDown')
    await many.press('Enter')
    assert.match(await many.inputValue(), /^2\.1 Штукатурка стен$/)
    await has(line(page, 2), 'выбрано')
    await has(line(page, 2), 'остаток 50 м2')

    // Осталась только строка без позиции — кнопка всё равно держится.
    await picker(page, 6).click()
    await option(page, 6, 'skip').click()
    assert.equal(await transfer(page).isDisabled(), true, 'строка без позиции держит кнопку')
    await picker(page, 4).click()
    await picker(page, 4).fill('такого нет')
    await has(line(page, 4), 'Нет позиций по запросу')
    await option(page, 4, 'skip').click()
    await has(line(page, 4), 'не переносится')
    assert.equal(await transfer(page).isDisabled(), false)
    // Пропущенные строки остаются в счёте — и в шаге, и в итоге.
    for (const part of ['.kp-line', '.ccn-import-total']) await has(dialog(page).locator(part), 'не переносится: 2')
    await hasNot(dialog(page).locator('.kp-line'), 'все с позицией')
    // Две строки на одну позицию держат кнопку и без строк без позиции.
    await picker(page, 4).click()
    await option(page, 4, 't-4').click()
    await has(line(page, 4), 'повтор позиции')
    await has(line(page, 2), 'повтор позиции')
    assert.equal(await transfer(page).isDisabled(), true, 'повтор держит кнопку')
    await picker(page, 4).click()
    await option(page, 4, 'skip').click()
    // Неверный объём не держит кнопку: в акте поле станет красным.
    await has(line(page, 5), 'неверный объём')
    await has(dialog(page).locator('.ccn-import-total'), 'неверный объём: 1')
    await hasNot(dialog(page), 'NaN')
    await transfer(page).click()
    const values = { 't-1': '', 't-4': '10', 't-2': '0,12346', 't-3': '-2' }
    for (const [rowId, value] of Object.entries(values)) assert.equal(await field(page, rowId).inputValue(), value, rowId)
    assert.equal(await field(page, 't-3').getAttribute('aria-invalid'), 'true')
    await done()
  })

  it('загрузка КС-2: ошибки чтения и превышение видны в окне', async () => {
    const { page, done } = await open('c-twins', { extra: TWINS })
    await newAct(page, 1)
    await openImport(page, upload('Прайс.xlsx', workbook([['Товар', 'Цена'], ['Кирпич', 10]])))
    await has(dialog(page).getByRole('alert'), 'не нашлась таблица КС-2')
    await dialog(page).getByLabel('Файл КС-2').setInputFiles(upload('Битый.xlsx', Buffer.from('это не книга')))
    await dialog(page).getByRole('alert').filter({ hasNotText: 'не нашлась таблица' }).waitFor({ timeout: WAIT })
    assert.equal(await transfer(page).isDisabled(), true)
    await dialog(page).getByLabel('Файл КС-2').setInputFiles(upload('Объёмы.xlsx', workbook([['Наименование', 'Количество'], ['Монтаж перегородок', 40]])))
    await has(line(page, 2), 'больше ПДЦ')
    await has(dialog(page).locator('.ccn-import-total'), 'больше ПДЦ: 1')
    assert.equal(await dialog(page).getByRole('alert').count(), 0)
    await transfer(page).click()
    assert.equal(await field(page, 't-3').getAttribute('aria-invalid'), 'true')
    assert.equal(await formButton(page).isDisabled(), true)
    await done()
  })

  // Столбец объёма по подписям не понять: его выбирает человек.
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    it(`загрузка КС-2, ${width} px: спорные столбцы на выбор, смена столбца, другой файл и перенос`, async () => {
      const { page, done } = await open('c-twins', { extra: TWINS, viewport: { width, height }, touch: width < 768 })
      await newAct(page, 1)
      const head2 = ['Наименование', 'Ед. изм.', 'Количество', 'Факт']
      const disputed = upload('Две колонки.xlsx', workbook([head2, ['Монтаж перегородок', 'м2', 5, 2.5], ['Окраска стен водоэмульсионная', 'м2', 9, 4]]))
      const radios = () => dialog(page).getByRole('radio')
      const radio = (name) => dialog(page).getByRole('radio', { name, exact: true })
      const checked = () => radios().evaluateAll((list) => list.map((el) => el.checked))
      const next = () => button(dialog(page), 'Сопоставить строки')
      const step = () => dialog(page).locator('.kp-steps li[data-step="file"]')
      const source = () => dialog(page).locator('.ccn-import-source')
      const volumes = () => dialog(page).locator('.ccn-match-qty b').allInnerTexts().then((list) => list.map(plain))
      const focused = () => page.evaluate(() => {
        const el = document.activeElement
        return el.type === 'radio' ? `radio:${document.getElementById(el.getAttribute('aria-labelledby')).textContent}` : el.className
      })
      // Окно и его содержимое не шире экрана.
      const fits = async () => assert.deepEqual(
        await dialog(page).evaluate((el) => [el, el.querySelector('.sh-dialog__body')].map((box) => box.scrollWidth - box.clientWidth)), [0, 0])

      await openImport(page, disputed)
      await radios().first().waitFor({ timeout: WAIT })
      await has(dialog(page), 'Лист «КС-2»')
      await has(dialog(page).getByRole('group'), 'По заголовкам не понять, в каком столбце объём за период, — выберите его.')
      assert.equal(await radios().count(), 2)
      assert.deepEqual(await checked(), [false, false])
      const described = await radio('Факт').getAttribute('aria-describedby')
      assert.equal(plain(await page.locator(`[id="${described}"]`).innerText()), 'первые значения: 2,5; 4')
      assert.equal(await next().isDisabled(), true)
      assert.equal(await transfer(page).count(), 0)
      assert.equal(await dialog(page).locator('.ccn-match').count(), 0)
      assert.match(await step().getAttribute('class'), /is-warn/)
      await has(step(), 'выберите столбец')
      await fits()
      await settle(page)

      // Клавиатура: фокус на первом столбце, стрелки отмечают, Enter без отметки ничего не делает, с отметкой — читает.
      assert.equal(await focused(), 'radio:Количество')
      await page.keyboard.press('Enter')
      assert.equal(await dialog(page).locator('.ccn-match').count(), 0)
      await page.keyboard.press('ArrowDown')
      assert.deepEqual(await checked(), [false, true])
      await page.keyboard.press('Enter')
      await dialog(page).locator('.ccn-match').waitFor({ timeout: WAIT })
      assert.equal(plain(await source().innerText()), 'Лист «КС-2», столбец «Факт» — выбран вами')
      assert.match(await focused(), /ccn-import-source/)
      assert.deepEqual(await volumes(), ['2,5 м2', '4 м2'])
      await has(step(), 'строк: 2')
      assert.doesNotMatch(await step().getAttribute('class'), /is-warn/)
      await fits()

      // Назад к выбору без файла: отмечен прежний столбец; он же — строки и решения по ним на месте.
      await picker(page, 3).click()
      await option(page, 3, 'skip').click()
      await button(dialog(page), 'Другой столбец').click()
      assert.deepEqual(await checked(), [false, true])
      assert.equal(await focused(), 'radio:Факт')
      assert.equal(await transfer(page).count(), 0)
      await settle(page)
      await next().click()
      assert.equal(await picker(page, 3).inputValue(), 'Не переносить')
      // Другой столбец строит строки заново.
      await button(dialog(page), 'Другой столбец').click()
      await radio('Количество').check()
      await settle(page)
      await next().click()
      await source().filter({ hasText: '«Количество»' }).waitFor({ timeout: WAIT })
      assert.deepEqual(await volumes(), ['5 м2', '9 м2'])
      assert.notEqual(await picker(page, 3).inputValue(), 'Не переносить')

      // Другой файл: понятный — без выбора, спорный — снова без отметки. Длинные названия переносятся.
      const another = (file) => dialog(page).getByLabel('Файл КС-2').setInputFiles(file)
      await another(upload('Понятный.xlsx', workbook([['Наименование', 'Количество'], ['Монтаж перегородок', 1]])))
      await dialog(page).locator('.ccn-import-file b', { hasText: 'Понятный.xlsx' }).waitFor({ timeout: WAIT })
      assert.equal(plain(await source().innerText()), 'Лист «КС-2», столбец «Количество»')
      assert.equal(await button(dialog(page), 'Другой столбец').count(), 0)
      const long = `Факт_${'оченьдлинноеназваниестолбца'.repeat(4)}`
      // «Объём за период» пуст, рядом непонятный столбец с числами.
      await another(upload('Пустой период.xlsx', workbook([['Наименование', 'Объём за период', long], ['Монтаж перегородок', '', 7]])))
      await radios().first().waitFor({ timeout: WAIT })
      assert.deepEqual(await checked(), [false, false])
      assert.equal(await next().isDisabled(), true)
      await fits()
      // Выбранный столбец без объёмов: сказано об этом, выбор остаётся открыт.
      await radio('Объём за период').check()
      await settle(page)
      await next().click()
      await has(dialog(page).getByRole('alert'), 'В столбце «Объём за период» на листе «КС-2» нет объёмов за период')
      assert.equal(await radios().count(), 2)
      await radio(long).check()
      assert.equal(await dialog(page).getByRole('alert').count(), 0)
      await next().click()
      await dialog(page).locator('.ccn-match').waitFor({ timeout: WAIT })
      assert.deepEqual(await volumes(), ['7'])
      await fits()

      // Escape и крестик закрывают окно; открытое заново — пустое, черновик не тронут.
      await button(dialog(page), 'Другой столбец').click()
      await page.keyboard.press('Escape')
      await dialog(page).waitFor({ state: 'detached', timeout: WAIT })
      await button(page, 'Загрузить КС-2').click()
      await button(dialog(page), 'Выбрать файл').waitFor({ timeout: WAIT })
      assert.equal(await radios().count(), 0)
      await another(disputed)
      await radios().first().waitFor({ timeout: WAIT })
      await dialog(page).getByRole('button', { name: 'Закрыть' }).click()
      await dialog(page).waitFor({ state: 'detached', timeout: WAIT })

      await openImport(page, disputed)
      await radio('Факт').check()
      await settle(page)
      await next().click()
      await settle(page)
      await transfer(page).click()
      // На телефоне позиции — карточки, на компьютере — строки ведомости.
      for (const [id, name, value] of [['t-3', 'Монтаж перегородок', '2,5'], ['t-2', 'Окраска стен водоэмульсионная', '4']]) {
        const input = width < 768 ? page.locator('.ccn-card', { hasText: name }).locator('input.ccn-qty') : field(page, id)
        assert.equal(await input.inputValue(), value, id)
      }
      assert.ok(await sideways(page) <= 0)
      await done()
    })
  }

  // Двойное нажатие на телефоне: после первого на месте «Сопоставить строки» уже стоит другая кнопка подвала.
  // Открытое на телефоне окно выбора с отмеченным «Факт», готовое к касанию «Сопоставить строки».
  async function disputedOnPhone(columns) {
    const { page, done } = await open('c-twins', { extra: TWINS, viewport: { width: 390, height: 664 }, touch: true })
    await newAct(page, 1)
    await openImport(page, upload('Колонки.xlsx', workbook([['Наименование', ...columns],
      ['Монтаж перегородок', ...columns.map((_, i) => i + 2)], ['Окраска стен водоэмульсионная', ...columns.map((_, i) => i + 5)]])))
    await dialog(page).getByRole('radio', { name: 'Факт', exact: true }).tap()
    await settle(page)
    const point = await middle(button(dialog(page), 'Сопоставить строки'))
    await watchClicks(page)
    const volume = page.locator('.ccn-card', { hasText: 'Монтаж перегородок' }).locator('input.ccn-qty')
    return { page, done, point, volume, source: dialog(page).locator('.ccn-import-source') }
  }

  for (const [columns, under] of [[['Количество', 'Факт', 'Отметка', 'Бригада'], 'Перенести в акт'], [['Количество', 'Факт', 'Отметка'], 'Отмена']]) {
    it(`загрузка КС-2, 390×664: второе касание двойного нажатия не задевает «${under}», обычное после паузы работает`, async () => {
      let run
      let gap
      // Между касаниями — около 300 мс. Если медленная машина сама растянула их до паузы подвала, попытка ничего не говорит.
      for (let attempt = 1; !run; attempt += 1) {
        const found = await disputedOnPhone(columns)
        const started = Date.now()
        await found.page.touchscreen.tap(...found.point)
        assert.equal(await underPoint(found.page, found.point), under)
        await found.page.waitForTimeout(Math.max(0, 300 - (Date.now() - started)))
        await found.page.touchscreen.tap(...found.point)
        gap = await clickGap(found.page)
        if (gap < 500 || attempt === 3) run = found
        else await found.page.context().close()
      }
      const { page, done, volume, source } = run
      assert.ok(gap >= 250 && gap < 500, `между касаниями ${gap} мс`)
      await has(source, 'столбец «Факт» — выбран вами')
      assert.equal(await volume.inputValue(), '')
      // То же в обратную сторону: сразу после «Другой столбец» подвал не слушает.
      await settle(page)
      await button(dialog(page), 'Другой столбец').tap()
      await button(dialog(page), 'Сопоставить строки').tap()
      await button(dialog(page), 'Отмена').tap()
      assert.equal(await dialog(page).getByRole('radio').count(), columns.length)
      await settle(page)
      await button(dialog(page), 'Сопоставить строки').tap()
      await source.filter({ hasText: 'выбран вами' }).waitFor({ timeout: WAIT })
      await settle(page)
      await button(dialog(page), under).tap()
      await dialog(page).waitFor({ state: 'detached', timeout: WAIT })
      assert.equal(await volume.inputValue(), under === 'Отмена' ? '' : '3')
      await done()
    })
  }

  it('загрузка КС-2, 390×664: пауза подвала считается от показанного вида — долгая отрисовка её не съедает', async () => {
    const { page, done, point, volume, source } = await disputedOnPhone(['Количество', 'Факт', 'Отметка', 'Бригада'])
    // Показ сопоставления задержан на 1,5 с: поток занят уже после изменения страницы, как при раскладке тысяч строк.
    await page.evaluate(() => {
      new MutationObserver((_, observer) => {
        if (!document.querySelector('.ccn-match')) return
        observer.disconnect()
        const until = performance.now() + 1500
        while (performance.now() < until);
      }).observe(document.body, { childList: true, subtree: true })
    })
    // Второе касание — пока первое ещё не отработано: человек не видит перемен и нажимает снова.
    const first = page.touchscreen.tap(...point)
    await page.waitForTimeout(800)
    await Promise.all([first, page.touchscreen.tap(...point)])
    const gap = await clickGap(page)
    assert.ok(gap > 600 && gap < 1400, `между касаниями ${gap} мс: второе — позже паузы, но до показа`)
    assert.equal(await underPoint(page, point), 'Перенести в акт')
    await has(source, 'столбец «Факт» — выбран вами')
    assert.equal(await volume.inputValue(), '')
    await done()
  })

  it('загрузка КС-2: пауза подвала клавиатуры не касается — Enter сразу после смены вида читает отмеченный столбец', async () => {
    const { page, done } = await open('c-twins', { extra: TWINS })
    await newAct(page, 1)
    await openImport(page, upload('Колонки.xlsx', workbook([['Наименование', 'Количество', 'Факт'], ['Монтаж перегородок', 2, 3]])))
    const source = dialog(page).locator('.ccn-import-source')
    const read = async (column, value) => {
      await source.filter({ hasText: `столбец «${column}» — выбран вами` }).waitFor({ timeout: 5000 })
      assert.deepEqual(await dialog(page).locator('.ccn-match-qty b').allInnerTexts(), [value])
    }
    await dialog(page).getByRole('radio').first().waitFor({ timeout: WAIT })
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await read('Факт', '3')
    await button(dialog(page), 'Другой столбец').focus()
    await page.keyboard.press('Enter')
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('Enter')
    await read('Количество', '2')
    await done()
  })

  it('загрузка КС-2: файл изменён на диске после загрузки — выбранный столбец читается из загруженного', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ks2-'))
    const file = path.join(folder, 'КС-2.xlsx')
    const content = (...values) => workbook([['Наименование', 'Количество', 'Факт'], ['Монтаж перегородок', ...values]])
    try {
      fs.writeFileSync(file, content(2, 3))
      const { page, done } = await open('c-twins', { extra: TWINS })
      await newAct(page, 1)
      await openImport(page, file)
      await dialog(page).getByRole('radio', { name: 'Факт', exact: true }).check()
      fs.writeFileSync(file, content(8, 9))
      await settle(page)
      await button(dialog(page), 'Сопоставить строки').click()
      await dialog(page).locator('.ccn-match').waitFor({ timeout: WAIT })
      assert.deepEqual(await dialog(page).locator('.ccn-match-qty b').allInnerTexts(), ['3'])
      await done()
    } finally {
      fs.rmSync(folder, { recursive: true, force: true })
    }
  })

  it('загрузка КС-2: прежний файл, прочитанный позже, не заменяет взятый после него; у другого спорного файла фокус на первом столбце', async () => {
    const { page, done } = await open('c-twins', { extra: TWINS })
    await newAct(page, 1)
    // Файлы «Медленный…» читаются только по команде теста.
    await page.evaluate(() => {
      window.__held = []
      File.prototype.arrayBuffer = async function arrayBuffer() {
        if (this.name.startsWith('Медленный')) await new Promise((resolve) => window.__held.push(resolve))
        return Blob.prototype.arrayBuffer.call(this)
      }
    })
    const file = (name, heads) => upload(name, workbook([['Наименование', ...heads], ['Монтаж перегородок', ...heads.map((_, i) => i + 2)]]))
    const another = (picked) => dialog(page).getByLabel('Файл КС-2').setInputFiles(picked)
    const taken = () => dialog(page).locator('.ccn-import-file b').innerText()
    await openImport(page, file('Медленный.xlsx', ['Количество']))
    await another(upload('Медленный битый.xlsx', Buffer.from('PK это не архив, а просто текст подлиннее')))
    await another(file('Быстрый.xlsx', ['Количество']))
    await dialog(page).locator('.ccn-match').waitFor({ timeout: WAIT })
    assert.equal(await page.evaluate(() => window.__held.length), 2)
    await page.evaluate(() => window.__held.splice(0).forEach((release) => release()))
    await page.waitForTimeout(1500)
    assert.equal(await taken(), 'Быстрый.xlsx')
    assert.equal(await dialog(page).getByRole('alert').count(), 0)

    const focused = (name) => page.waitForFunction((text) => {
      const id = document.activeElement?.getAttribute('aria-labelledby')
      return !!id && document.getElementById(id)?.textContent === text
    }, name, { timeout: 5000 })
    await another(file('Спорный.xlsx', ['Количество', 'Факт']))
    await focused('Количество')
    await page.keyboard.press('ArrowDown')
    await focused('Факт')
    await another(file('Другой спорный.xlsx', ['Количество', 'Отметка']))
    await dialog(page).getByRole('radio', { name: 'Отметка', exact: true }).waitFor({ timeout: WAIT })
    await focused('Количество')

    // Тот же по номеру столбец в следующем файле читается из него, а не берётся из прочитанного в прежнем.
    const volumes = () => dialog(page).locator('.ccn-match-qty b').allInnerTexts()
    const chooseFirst = async () => {
      await dialog(page).getByRole('radio', { name: 'Количество', exact: true }).check()
      await settle(page)
      await button(dialog(page), 'Сопоставить строки').click()
      await dialog(page).locator('.ccn-match').waitFor({ timeout: WAIT })
    }
    await chooseFirst()
    assert.deepEqual(await volumes(), ['2'])
    await another(upload('Ещё один.xlsx', workbook([['Наименование', 'Количество', 'Факт'], ['Монтаж перегородок', 9, 8]])))
    await dialog(page).getByRole('radio', { name: 'Факт', exact: true }).waitFor({ timeout: WAIT })
    await chooseFirst()
    assert.deepEqual(await volumes(), ['9'])
    await done()
  })

  it('загрузка КС-2: другая единица, формула без значения, прочитанные лист и столбец, объёмы на других листах', async () => {
    const { page, done } = await open('c-twins', { extra: TWINS })
    await newAct(page, 1)
    const book = XLSX.utils.book_new()
    const sheet = XLSX.utils.aoa_to_sheet([['Наименование работ', 'Ед. изм.', 'Количество'], ['Монтаж перегородок', '100 м2', 1.5],
      ['Окраска стен водоэмульсионная', 'м²', 0]])
    sheet.C3 = { t: 'z', f: '2*3' }
    XLSX.utils.book_append_sheet(book, sheet, 'Раздел 1')
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Наименование работ', 'Количество'], ['Штукатурка стен', 4]]), 'Раздел 2')
    await openImport(page, upload('По разделам.xlsx', XLSX.write(book, { type: 'buffer', bookType: 'xlsx', sheetStubs: true })))
    await dialog(page).locator('.ccn-match').waitFor({ timeout: WAIT })
    await has(dialog(page), 'Лист «Раздел 1», столбец «Количество»')
    await has(dialog(page), 'Объёмы есть и на других листах, они не прочитаны: «Раздел 2».')
    await has(line(page, 2), 'другая единица, проверьте')
    await has(line(page, 2), 'в файле «100 м2», в ПДЦ «м2»')
    assert.equal(await line(page, 2).locator('.cab-chip.is-wait').count(), 1)
    await has(line(page, 3), 'неверный объём')
    await has(line(page, 3), 'формула без значения')
    // Другое написание той же единицы — не другая.
    await hasNot(line(page, 3), 'другая единица')
    // Пометка о единице кнопку не держит.
    assert.equal(await transfer(page).isDisabled(), false)
    await transfer(page).click()
    assert.equal(await field(page, 't-3').inputValue(), '1,5')
    assert.equal(await field(page, 't-2').getAttribute('aria-invalid'), 'true')
    await done()
  })

  it('выбор позиции: открытие и Enter значения не меняют — у найденной, пропущенной, спорной строки и дальше первых 50', async () => {
    const many = bigExtra(120)
    for (const [id, number] of [['bw-a', '1.51'], ['bw-b', '1.52']]) many.psdc['p-big'].rows.push(work(id, number, 'Двойная работа', 'м2', '10', 100, 50, 'bs-0'))
    const { page, done } = await open('c-big', { extra: many })
    await newAct(page, 1)
    await openImport(page, upload('Объёмы.xlsx', workbook([['Наименование', 'Ед. изм.', 'Количество'],
      ['Работа номер 3', 'м2', 1], ['Работа номер 100', 'м2', 2], ['Работа номер 7', 'м2', 3], ['Двойная работа', 'м2', 4]])))
    await dialog(page).locator('.ccn-match').waitFor({ timeout: WAIT })
    const rowsOf = (n) => line(page, n).getByRole('option').evaluateAll((list) => list.map((el) => el.dataset.row))
    // Открыть с клавиатуры и тут же Enter: строка под выбором — текущее значение.
    const reopen = async (n, expected) => {
      const search = picker(page, n)
      const before = await search.inputValue()
      await search.focus()
      await search.press('Enter')
      assert.equal(await activeRow(page, n), expected, `строка ${n}`)
      await search.press('Enter')
      assert.equal(await line(page, n).getByRole('listbox').count(), 0, `строка ${n}`)
      assert.equal(await search.inputValue(), before, `строка ${n}`)
    }
    await reopen(2, 'bw-2')
    await has(line(page, 2), 'совпало')
    // То же после нажатия мышью.
    await picker(page, 2).click()
    await picker(page, 2).press('Enter')
    assert.match(await picker(page, 2).inputValue(), /^1\.3 Работа номер 3$/)
    await has(line(page, 2), 'совпало')

    // Дальше первых 50 выбранная стоит первой.
    await picker(page, 3).click()
    assert.deepEqual((await rowsOf(3)).slice(0, 3), ['skip', 'bw-99', 'bw-0'])
    await has(line(page, 3), 'Показано 51 из 122')
    await picker(page, 3).press('Escape')
    await reopen(3, 'bw-99')
    await has(line(page, 3), 'совпало')
    // После набора под выбором первая находка, без запроса — снова текущее значение.
    await picker(page, 3).click()
    await picker(page, 3).fill('номер 5')
    assert.equal(await activeRow(page, 3), 'bw-4')
    await picker(page, 3).fill('')
    assert.equal(await activeRow(page, 3), 'bw-99')
    await picker(page, 3).press('Escape')

    // «Не переносить» тоже значение: Enter его не меняет на первую позицию.
    await picker(page, 4).click()
    await option(page, 4, 'skip').click()
    await has(line(page, 4), 'не переносится')
    await reopen(4, 'skip')
    await has(line(page, 4), 'не переносится')

    // Спорная строка: пока не выбрано, под выбором ничего, Enter список не закрывает.
    await picker(page, 5).focus()
    await picker(page, 5).press('Enter')
    assert.deepEqual(await rowsOf(5), ['skip', 'bw-a', 'bw-b'])
    assert.equal(await activeRow(page, 5), null)
    await picker(page, 5).press('Enter')
    assert.equal(await line(page, 5).getByRole('listbox').count(), 1)
    await has(line(page, 5), 'несколько позиций')
    // Выбранная не из подходящих тоже стоит первой.
    await picker(page, 5).fill('номер 100')
    await picker(page, 5).press('Enter')
    await picker(page, 5).press('Enter')
    assert.deepEqual(await rowsOf(5), ['skip', 'bw-99', 'bw-a', 'bw-b'])
    assert.equal(await activeRow(page, 5), 'bw-99')
    await done()
  })

  it('загрузка КС-2: единица с цифрой не сливается с количеством, длинная пометка не выходит из строки', async () => {
    const extra = { contracts: [contract('c-units', { psdc_applied_id: 'p-units' })], psdc: { 'p-units': { vat: '22', included: true, rows: [
      section('u-s', '1', 'Стяжка'),
      work('u-1', '1.1', 'Стяжка пола', '100 м3', '12', 100, 50, 'u-s'),
      work('u-2', '1.2', 'Гидроизоляция', 'м2', '10', 100, 50, 'u-s'),
    ] } } }
    const { page, done } = await open('c-units', { extra })
    await newAct(page, 1)
    await openImport(page, upload('Объёмы.xlsx', workbook([['Наименование', 'Ед. изм.', 'Количество'],
      ['Стяжка пола', 'м3', 1], ['Гидроизоляция', '100 м3', 1]])))
    await dialog(page).locator('.ccn-match').waitFor({ timeout: WAIT })
    await has(line(page, 2), 'остаток 12 × 100 м3')
    await has(line(page, 3), '1 × 100 м3')
    await has(line(page, 3), 'другая единица, проверьте')
    await has(line(page, 3), 'остаток 10 м2')
    await picker(page, 2).click()
    await has(option(page, 2, 'u-1'), 'остаток 12 × 100 м3')
    await picker(page, 2).press('Escape')
    for (const width of [1440, 1280, 390]) {
      await page.setViewportSize({ width, height: 900 })
      const chips = await dialog(page).locator('.ccn-match > li').evaluateAll((list) => list.flatMap((li) => {
        const chip = li.querySelector('.cab-chip')
        const [own, cell, row] = [chip, chip.parentElement, li].map((el) => el.getBoundingClientRect())
        return own.left >= cell.left - 0.5 && own.right <= cell.right + 0.5 && own.bottom <= row.bottom + 0.5 && chip.scrollWidth <= chip.clientWidth
          ? [] : [`${chip.textContent}: ${own.right - cell.right} px`]
      }))
      assert.deepEqual(chips, [], `${width} px`)
    }
    await done()
  })

  it('выбор позиции: Enter на поиске без находок ничего не выбирает, «Не переносить» — только стрелкой или нажатием', async () => {
    const { page, done } = await open('c-twins', { extra: TWINS })
    await newAct(page, 1)
    await openImport(page, upload('Объёмы.xlsx', workbook([['Наименование', 'Количество'], ['Погрузка мусора', 1], ['Монтаж перегородок', 5]])))
    const search = picker(page, 2)
    const skip = option(page, 2, 'skip')
    const active = () => activeRow(page, 2)
    await search.focus()
    await search.press('ArrowDown')
    assert.equal(await active(), null)
    await search.fill('перегород')
    assert.equal(await active(), 't-3')
    await search.fill('такого нет')
    await has(line(page, 2), 'Нет позиций по запросу')
    assert.equal(await active(), null)
    assert.equal(await skip.getAttribute('aria-selected'), 'false')
    await search.press('Enter')
    assert.equal(await line(page, 2).getByRole('listbox').count(), 1)
    await has(line(page, 2), 'нет позиции')
    assert.equal(await transfer(page).isDisabled(), true)
    await search.press('ArrowDown')
    assert.equal(await active(), 'skip')
    assert.equal(await skip.getAttribute('aria-selected'), 'true')
    // Новый набор снова снимает выбор.
    await search.fill('такого нет совсем')
    assert.equal(await active(), null)
    await search.press('ArrowUp')
    assert.equal(await active(), 'skip')
    await search.press('Enter')
    await has(line(page, 2), 'не переносится')
    assert.equal(await transfer(page).isDisabled(), false)
    await done()
  })

  it('КС-3 по актам двух лет: «С начала работ», «С начала года» и «За период» — разные суммы', async () => {
    // Даты — от текущего года: периоды акта предлагаются до текущего месяца.
    const year = new Date().getFullYear()
    const extra = {
      contracts: [contract('c-years', { psdc_applied_id: 'p-years', work_start_date: `${year - 1}-12-01` })],
      psdc: { 'p-years': { vat: '22', included: true, rows: [section('y-s', '1', 'Работы'), work('y-1', '1.1', 'Кладка', 'м3', '10', 0, 122, 'y-s')] } },
    }
    const { page, done } = await open('c-years', { extra })
    for (const [i, [month, value]] of [[`${year - 1}-12`, '1'], [`${year}-01`, '2'], [null, '4']].entries()) {
      await newAct(page, i + 1)
      if (month) await period(page).selectOption(month)
      else assert.equal((await period(page).inputValue()).slice(0, 4), String(year))
      await present(page, { 'y-1': value })
      if (i < 2) await toList(page)
    }
    await has(block(page, 'ks3'), 'С начала работ, ₽ С начала года, ₽ За период, ₽')
    for (const part of ['Без НДС 700,00 600,00 400,00', 'НДС 22 % 154,00 132,00 88,00', 'Всего с НДС 854,00 732,00 488,00']) await has(block(page, 'ks3'), part)
    await done()
  })

  it('новый черновик: «Предъявлено ранее» и «Остаток» прежнего акта входят в колонки до набора, набор их не двигает', async () => {
    const extra = { contracts: [contract('c-wide', { psdc_applied_id: 'p-wide' })], psdc: { 'p-wide': { vat: '22', included: true, rows: [
      section('wd-s', '1', 'Земляные работы'),
      work('wd-1', '1.1', 'Разработка грунта', 'м3', '50000', 0, 10, 'wd-s'),
      work('wd-2', '1.2', 'Обратная засыпка', 'м3', '500000', 0, 10, 'wd-s'),
    ] } } }
    const { page, done } = await open('c-wide', { extra, viewport: { width: 1440, height: 900 } })
    await newAct(page, 1)
    await present(page, { 'wd-1': '12345,67891', 'wd-2': '123456,78912' })
    await toList(page)
    await newAct(page, 2)
    await field(page, 'wd-2').waitFor({ timeout: WAIT })
    const outside = () => page.evaluate(() => [...document.querySelectorAll('.ccn-table tbody td.is-num')].filter((cell) => {
      const edge = cell.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(cell)
      return [...range.getClientRects()].some((r) => r.left < edge.left - 1 || r.right > edge.right + 1)
    }).map((cell) => cell.textContent))
    const widths = () => page.locator('.vor-grid col').evaluateAll((list) => list.map((el) => el.style.width).join(' '))
    assert.equal(await cellOf(page, 'wd-2', 'before'), '123 456,78912')
    assert.equal(await cellOf(page, 'wd-2', 'rest'), '376 543,21088')
    assert.deepEqual(await outside(), [])
    const opened = await widths()
    for (const value of ['1', '']) {
      await field(page, 'wd-1').fill(value)
      assert.equal(await widths(), opened, `набрано «${value}»`)
    }
    await done()
  })

  it('единица с цифрой отделена от количества знаком «×» в ведомостях, карточках и подсказках', async () => {
    const extra = { contracts: [contract('c-hund', { psdc_applied_id: 'p-hund' })], psdc: { 'p-hund': { vat: '22', included: true, rows: [
      section('h-s', '1', 'Стяжка'),
      { ...work('h-1', '1.1', 'Стяжка пола', '100 м3', '12', 100, 50, 'h-s'), material: 'Раствор' },
    ] } } }
    const { page, done } = await open('c-hund', { extra })
    const phone = () => page.setViewportSize({ width: 390, height: 844 })
    const desktop = () => page.setViewportSize({ width: 1500, height: 950 })
    const tab = (key) => page.locator(`#tsc-tab-${key}`).click()
    const card = page.locator('.ccn-card', { hasText: 'Стяжка пола' })
    const row = page.locator('.vor-phone li[data-vor-row="h-1"]')
    const hint = () => page.locator('.vor-grid tbody tr[data-vor-row="h-1"] .ccn-meter').getAttribute('title').then(plain)

    await newAct(page, 1)
    await phone()
    await has(card, 'По ПДЦ: 12 × 100 м3 · остаток 12')
    await desktop()
    await present(page, { 'h-1': '3' })
    await phone()
    await has(row.locator('.vor-row-side'), '3 × 100 м3')

    await tab('pdc')
    await has(row, '12 × 100 м3')
    await page.getByRole('tab', { name: 'С материалами' }).click()
    await page.locator('.vor-phone li', { hasText: 'Раствор' }).waitFor({ timeout: WAIT })
    assert.equal((await text(page.locator('.vor-phone'))).split('12 × 100 м3').length - 1, 2, 'работа и материал')
    await desktop()
    assert.equal(await hint(), 'Предъявлено 3 из 12 × 100 м3')

    await tab('requests')
    await button(page, 'Новая заявка').click()
    await page.locator('.ccn-qty').fill('2')
    await phone()
    await has(page.locator('.ccn-card', { hasText: 'Раствор' }), 'По ПДЦ: 12 × 100 м3 · остаток 10')
    await tab('materials')
    await has(page.locator('.vor-phone .vor-row-side'), '0 / 12 × 100 м3')
    await desktop()
    assert.equal(await page.locator('.vor-grid tbody tr:not(.bid-kp-section) .ccn-meter').getAttribute('title').then(plain), 'Заказано 0 из 12 × 100 м3, в черновиках ещё 2')

    await page.getByRole('link', { name: 'Смета по объекту' }).click()
    await page.locator('.vor-grid tbody tr.bid-kp-section', { hasText: 'Стяжка' }).getByRole('button').click()
    assert.equal(await hint(), 'Предъявлено 3 из 12 × 100 м3')
    await done()
  })

  // ── Сканы после правки ────────────────────────────────────────────────────

  for (const phone of [false, true]) {
    const where = phone ? '390' : '1440'
    it(`${where}: объёмы и период изменены после подписания — отметка у скана, в шаге, перед предъявлением и в акте`, async () => {
      const viewport = phone ? { width: 390, height: 800 } : { width: 1440, height: 900 }
      const { page, done } = await open('c-twins', { extra: TWINS, viewport, touch: phone })
      await newAct(page, 1)
      const input = phone ? page.locator('.ccn-card', { hasText: 'Монтаж перегородок' }).locator('input.ccn-qty') : field(page, 't-3')
      // Пока поле в фокусе, нижняя панель телефона скрыта.
      const type = async (value) => {
        await input.fill(value)
        await input.blur()
      }
      // Набор по клавише поверх выделенного: «10» поверх «10» проходит через «1».
      const retype = async (value) => {
        await input.selectText()
        await input.pressSequentially(value)
        await input.blur()
      }
      const act = phone ? page.locator('.kp-bar .sh-action-button') : page.locator('.bid-vs-wrap .kp-confirm .sh-action-button').first()
      // Скан из блока файлов («Добавить скан»), на первом разе — кнопкой шага: поле выбора файла у них одно и то же по подписи.
      const attach = (name) => scanInput(page).setInputFiles(scan(name, name))
      // Имя скана → отметка под ним.
      const marks = (id) => block(page, id).locator('.ctp-files tr').evaluateAll((rows) => rows
        .map((row) => [row.querySelector('.ctp-fname-text').textContent, row.querySelector('.ccn-scan-mark')?.textContent || ''])
        .filter(([name]) => name.endsWith('.pdf')))
      // Шаг «Приложить подписанные сканы»: на телефоне он в окне нижней панели.
      const step = async () => {
        if (phone) await page.locator('.kp-bar-main').click()
        const item = page.locator('.kp-steps li[data-step="scans"]')
        const found = { cls: await item.getAttribute('class') || '', note: await text(item.locator('small')) }
        if (phone) {
          await page.keyboard.press('Escape')
          await dialog(page).waitFor({ state: 'detached' })
        }
        return found
      }
      // Отметка переносится внутри своей ячейки, страница не расширяется.
      const fits = async () => {
        const out = await page.locator('.ccn-scan-mark').evaluateAll((list) => list.filter((el) => {
          const [mark, cell] = [el, el.closest('td')].map((node) => node.getBoundingClientRect())
          return mark.left < cell.left - 0.5 || mark.right > cell.right + 0.5
        }).map((el) => el.textContent))
        assert.deepEqual(out, [], 'отметка вышла за ячейку')
        assert.equal(await sideways(page), 0)
      }

      const scansStep = async () => {
        const found = await step()
        return [found.cls.includes('is-done'), found.cls.includes('is-warn'), found.note]
      }
      const VOLUMES = 'объёмы изменены после подписания'
      const PERIOD = 'период изменён после подписания'
      const BOTH = 'объёмы и период изменены после подписания'

      await type('10')
      await act.click()
      await attach('Первый.pdf')
      await block(page, 'act-files').getByText('Первый.pdf').waitFor()
      const clean = [['Первый.pdf', '']]
      assert.deepEqual(await marks('act-files'), clean)
      assert.deepEqual(await scansStep(), [true, false, 'файлов: 1'])

      // Тот же объём, набранный заново, — не изменение.
      await retype('10')
      assert.deepEqual(await marks('act-files'), clean)

      // Объём изменён: скан остаётся, шаг выполнен и предупреждает, кнопка шага — прежняя «Сформировать».
      await retype('12')
      assert.deepEqual(await marks('act-files'), [['Первый.pdf', VOLUMES]])
      assert.deepEqual(await scansStep(), [true, true, 'объёмы изменены'])
      await has(act, 'Сформировать')
      assert.equal(await act.isDisabled(), false)

      // Вернули подписанное — отметки нет; КС-2 и КС-3 всё равно нужно сформировать заново.
      await retype('10')
      assert.deepEqual(await marks('act-files'), clean)
      assert.deepEqual(await scansStep(), [false, false, 'файлов: 1'])
      await has(act, 'Сформировать')

      await period(page).selectOption('2026-04')
      assert.deepEqual(await marks('act-files'), [['Первый.pdf', PERIOD]])
      await period(page).selectOption('2026-03')
      assert.deepEqual(await marks('act-files'), clean)

      // Второй скан приложен при другом объёме: у каждого своё отличие.
      await type('11')
      await attach('Второй.pdf')
      await block(page, 'act-files').getByText('Второй.pdf').waitFor()
      assert.deepEqual(await marks('act-files'), [['Первый.pdf', VOLUMES], ['Второй.pdf', '']])
      await act.click()
      await block(page, 'act-files').getByText('КС-2 № 1.xlsx').waitFor()
      assert.deepEqual(await marks('act-files'), [['Первый.pdf', VOLUMES], ['Второй.pdf', '']])
      await type('10')
      assert.deepEqual(await marks('act-files'), [['Первый.pdf', ''], ['Второй.pdf', VOLUMES]])

      await type('12')
      await period(page).selectOption('2026-04')
      const both = [['Первый.pdf', BOTH], ['Второй.pdf', BOTH]]
      assert.deepEqual(await marks('act-files'), both)
      await type('11')
      const own = [['Первый.pdf', BOTH], ['Второй.pdf', PERIOD]]
      assert.deepEqual(await marks('act-files'), own)
      assert.deepEqual((await scansStep()).slice(1), [true, 'объёмы и период изменены'])
      await fits()

      await act.click()
      await has(act, 'Предъявить')
      await act.click()
      for (const [name, mark] of own) await has(dialog(page).getByRole('note'), `${name} — ${mark}.`)
      assert.equal(await button(dialog(page), 'Предъявить').isDisabled(), false)
      await button(dialog(page), 'Предъявить').click()
      await head(page).getByText('Предъявлен', { exact: true }).waitFor({ timeout: WAIT })
      assert.deepEqual(await marks('scans'), own)
      await fits()
      // Та же отметка — у файлов акта во вкладке «Документы».
      await page.locator('#tsc-tab-docs').click()
      await block(page, 'docs-acts').waitFor({ timeout: WAIT })
      assert.deepEqual(await marks('docs-acts'), own.map(([name, mark]) => [`Акт № 1 — ${name}`, mark]))
      await fits()
      await done()
    })
  }

  it('без правок после подписания окно «Предъявить» не предупреждает, удалённый скан уносит отметку', async () => {
    const { page, done } = await open('c-twins', { extra: TWINS })
    await newAct(page, 1)
    await field(page, 't-3').fill('3')
    await formButton(page).click()
    await scanInput(page).setInputFiles(scan('Старый.pdf', 'старый'))
    await field(page, 't-3').fill('4')
    await scanInput(page).setInputFiles(scan('Новый.pdf', 'новый'))
    await formButton(page).click()
    await block(page, 'act-files').getByRole('button', { name: 'Убрать «Старый.pdf»' }).click()
    assert.equal(await page.locator('.ccn-scan-mark').count(), 0)
    await hasNot(page.locator('.kp-steps li[data-step="scans"]'), 'изменены')
    await button(page, 'Предъявить').click()
    await has(dialog(page), 'Новый.pdf')
    assert.equal(await dialog(page).getByRole('note').count(), 0)
    await done()
  })

  // ── Телефон и большая ПДЦ ─────────────────────────────────────────────────

  it('телефон 390: черновик с панелью шагов, выбор позиции касанием, ничего не выходит за край', async () => {
    const { page, done } = await open('c-twins', { extra: TWINS, viewport: { width: 390, height: 800 }, touch: true })
    await button(page, 'Новый акт').tap()
    await page.locator('.kp-bar').waitFor({ timeout: WAIT })
    const card = page.locator('.ccn-card', { hasText: 'Монтаж перегородок' })
    await card.locator('input.ccn-qty').fill('3')
    await has(card, 'По ПДЦ: 30 м2 · остаток 27')
    // Заголовков с валютой на телефоне нет: символ стоит у суммы в строке итога — в черновике и в предъявленном акте.
    const total = async () => assert.match(await text(page.locator('.bid-card-foot')), /\d,\d\d ₽$/)
    await total()
    await has(page.locator('.kp-bar'), 'Шаг 2 из 4')
    assert.equal(await sideways(page), 0)
    await openImport(page, upload('Объёмы.xlsx', workbook([['Наименование', 'Ед. изм.', 'Количество'], ['Штукатурка стен', 'м2', 7]])))
    await picker(page, 2).tap()
    await option(page, 2, 't-4').tap()
    await has(line(page, 2), 'остаток 50 м2')
    assert.equal(await sideways(page), 0)
    // Поле выбора — на всю строку и под палец.
    const [box, row] = [await picker(page, 2).boundingBox(), await line(page, 2).boundingBox()]
    assert.ok(box.width > row.width - 30 && box.height >= 40, `поле выбора: ${box.width}×${box.height}, строка ${row.width}`)
    await transfer(page).tap()
    await has(page.locator('.ccn-card', { hasText: '2.1' }), 'остаток 43')
    await page.locator('.kp-bar .sh-action-button').tap()
    await has(page.locator('.kp-bar'), 'Приложить сканы')
    await page.locator('.kp-bar').getByLabel('Подписанные сканы КС-2 и КС-3').setInputFiles(scan('Скан.pdf', 'скан'))
    await page.locator('.kp-bar .sh-action-button', { hasText: 'Предъявить' }).tap()
    await button(dialog(page), 'Предъявить').tap()
    await head(page).getByText('Предъявлен', { exact: true }).waitFor({ timeout: WAIT })
    assert.equal(await sideways(page), 0)
    // В предъявленном акте на краю карточки количество и сумма — отдельными строками.
    const side = page.locator('.vor-phone li[data-vor-row="t-4"] .vor-row-side')
    assert.deepEqual((await side.innerText()).trim().split('\n').map(plain), ['7 м2', '3 500,00'])
    await total()
    await toList(page)
    await listRows(page).first().waitFor()
    assert.equal(await sideways(page), 0)
    // С черновиком в списке «Новый акт» недоступен, и почему — написано под кнопкой: подсказку наведением с телефона не увидеть.
    await button(page, 'Новый акт').tap()
    await toList(page)
    assert.equal(await button(page, 'Новый акт').isDisabled(), true)
    const reason = await page.locator('.bid-vs-wrap .kp-left').evaluate((el) => {
      const [text, above] = [el, el.previousElementSibling].map((node) => node.getBoundingClientRect())
      return { shown: text.width > 100 && text.height > 10, under: text.top >= above.bottom - 1 }
    })
    assert.deepEqual(reason, { shown: true, under: true })
    // Длинная причина не переносит «Новый акт» под соседнюю кнопку: обе в одном ряду.
    const [template, create] = await Promise.all(['Шаблон КС-2', 'Новый акт'].map((name) => button(page, name).boundingBox()))
    assert.equal(Math.round(create.y), Math.round(template.y))
    await has(page.locator('.bid-vs-wrap .kp-left'), 'Сначала предъявите или удалите черновик акта № 2')
    assert.equal(await sideways(page), 0)
    await done()
  })

  it('ведомость в 5000 строк: ввод объёма не подвисает, поле выбора позиции открывается и ищет сразу', async () => {
    const { page, done } = await open('c-big', { extra: bigExtra(5000) })
    await newAct(page, 1)
    await has(band(page), 'позиций 0')
    assert.ok(await page.locator('.vor-grid tbody tr').count() < 200, 'в разметке только окно')
    const input = field(page, 'bw-0')
    await input.click()
    // От клавиши до кадра после перерисовки.
    await page.evaluate(() => {
      window.__keys = []
      document.addEventListener('beforeinput', () => {
        const from = performance.now()
        requestAnimationFrame(() => setTimeout(() => window.__keys.push(performance.now() - from), 0))
      }, true)
    })
    await input.pressSequentially('1,23456', { delay: 30 })
    await page.waitForFunction(() => window.__keys.length === 7)
    const keys = await page.evaluate(() => window.__keys.slice().sort((a, b) => a - b))
    assert.equal(await input.inputValue(), '1,23456')
    await has(band(page), 'позиций 1')
    console.log(`# 5000 строк, мс на клавишу: медиана ${keys[3].toFixed(0)}, максимум ${keys[6].toFixed(0)}`)
    assert.ok(keys[3] < 150, `медиана ${keys[3]} мс на клавишу`)

    await openImport(page, upload('Объёмы.xlsx', workbook([['Наименование', 'Ед. изм.', 'Количество'], ['Прочие расходы', 'шт', 1]])))
    await has(line(page, 2), 'нет позиции')
    // Одна строка без позиции — переносить нельзя.
    assert.equal(await transfer(page).isDisabled(), true)
    const search = picker(page, 2)
    // Открытие и поиск — от действия до кадра.
    const measure = (action, value) => search.evaluate((el, [kind, next]) => new Promise((resolve) => {
      const from = performance.now()
      if (kind === 'open') el.click()
      else {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, next)
        el.dispatchEvent(new Event('input', { bubbles: true }))
      }
      requestAnimationFrame(() => setTimeout(() => resolve(performance.now() - from), 0))
    }), [action, value])
    const opened = await measure('open')
    assert.equal(await line(page, 2).getByRole('option').count(), 51)
    await has(line(page, 2), 'Показано 50 из 5000')
    const found = await measure('type', 'номер 4999')
    await option(page, 2, 'bw-4998').waitFor()
    assert.equal(await line(page, 2).getByRole('option').count(), 2)
    console.log(`# 5000 позиций, мс: открытие ${opened.toFixed(0)}, поиск ${found.toFixed(0)}`)
    assert.ok(opened < 500, `открытие ${opened} мс`)
    assert.ok(found < 500, `поиск ${found} мс`)
    await option(page, 2, 'bw-4998').click()
    await transfer(page).click()
    await has(band(page), 'позиций 1')
    await done()
  })
})
