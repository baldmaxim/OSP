// Вкладки «Материалы» и «Заявки» договора (раздел «Договоры», бета) в браузере: оба вида материалов и свод по объекту, заявка
// по РП и силами СУ-10 до отправки, превышение ПДЦ, файл счёта, таблица количеств (QtyTable), 390 px и ведомость в 5000 строк.
// Свои договоры добавляются к общим придуманным через window.__contractsExtra (tests/tender/ui/cabinet-contracts-seed.js).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import JSZip from 'jszip'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import { markTourSeen } from './lib/tour-seen.mjs'
import { clipped } from './lib/clipped.mjs'

const launch = browserLaunchOptions()
const WAIT = 120000
const RPC = ['psdc_get', 'psdc_get_rows', 'psdc_compare'].map((name) => `rpc:${name}`)

// Текст экрана без неразрывных пробелов и мягких переносов — так суммы сравниваются строкой.
const plain = (text) => String(text).replace(/\u00ad/g, '').replace(/\s+/g, ' ').trim()

const contract = (id, over) => ({ id, record_type: 'dp', parent_contract_id: null, root_contract_id: null, status: 'completed', display_id: 300,
  counterparty_id: 'cp-alpha', contract_date: '2026-01-10', object_id: 'co-3', ...over })
const work = (id, number, name, material, volume, matPrice, more = {}) => ({ kind: 'work', id, number, name, unit: 'кг', volume, matPrice, workPrice: 10,
  parent: id.startsWith('a-') ? 'a-s' : null, material, ...more })

// Объект co-3: ДП-301 (цены с НДС, все особые случаи материала), ДП-302 (без НДС), ДП-303 (без ПДЦ), ДП-304 (на подписании).
const MATERIALS = {
  objects: [{ id: 'co-3', name: 'ЖК «Три дома»', address: 'Москва, ул. Пробная, 3' }],
  contracts: [
    contract('c-mat', { contract_number: 'ДП-301', work_name: 'Отделка', display_id: 301, psdc_applied_id: 'p-mat' }),
    contract('c-mat2', { contract_number: 'ДП-302', work_name: 'Полы', display_id: 302, psdc_applied_id: 'p-mat2', amount_includes_vat: false }),
    contract('c-mat3', { contract_number: 'ДП-303', work_name: 'Без ведомости', display_id: 303, contract_amount: 1000 }),
    contract('c-mat4', { contract_number: 'ДП-304', work_name: 'Подписывается', display_id: 304, psdc_applied_id: 'p-mat4', status: 'awaiting_paper_sign' }),
  ],
  psdc: {
    'p-mat': { vat: '22', included: true, rows: [
      { kind: 'section', id: 'a-s', number: '1', name: 'Полы и стены', parent: null },
      work('a-glue', '1.1', 'Укладка плитки', 'Клей', '100', 100),
      work('a-glue2', '1.2', 'Затирка швов', 'Клей', '50', 100, { norm: '2' }),
      work('a-blank', '1.3', 'Грунтование', null, '10', 30),
      work('a-none', '1.4', 'Уборка помещений', null, '5', 0),
      work('a-sand', '1.5', 'Стяжка пола', 'Песок', '1', 100, { norm: '3' }),
      work('a-zero', '1.6', 'Резерв без объёма', 'Шнур', '0', 10),
      work('a-dm', '1.7', 'Опалубка приямка', 'Фанера', '2', 500, { dm: true }),
    ] },
    'p-mat2': { vat: '22', included: false, rows: [work('b-glue', '2.1', 'Наливной пол', 'Клей', '10', 122)] },
    'p-mat4': { vat: '22', included: true, rows: [work('d-nail', '3.1', 'Монтаж реек', 'Гвозди', '4', 122)] },
  },
}

function bigExtra(count) {
  const rows = []
  for (let i = 0; i < count; i += 1) {
    const s = Math.floor(i / 50)
    if (i % 50 === 0) rows.push({ kind: 'section', id: `bs-${s}`, number: String(s + 1), name: `Раздел ${s + 1}`, parent: null })
    rows.push({ kind: 'work', id: `bw-${i}`, number: `${s + 1}.${(i % 50) + 1}`, name: `Работа номер ${i + 1}`, unit: 'м2', volume: '10',
      matPrice: 100, workPrice: 50, parent: `bs-${s}`, material: `Материал ${i % 200}` })
  }
  return { contracts: [contract('c-big', { contract_number: 'ДП-150', object_id: 'co-2', work_name: 'Большая смета', psdc_applied_id: 'p-big' })],
    psdc: { 'p-big': { vat: '22', included: true, rows } } }
}

describe('Раздел «Договоры»: материалы и заявки', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 900000 }, () => {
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

  async function open(place, { extra = MATERIALS, viewport = { width: 1500, height: 950 } } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport, acceptDownloads: true })
    await markTourSeen(context)
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|Договоры:/.test(m.text())) errors.push(m.text()) })
    await page.addInitScript((value) => { window.__contractsExtra = value }, extra)
    await page.goto(`${stand.url.replace('index.html', 'cabinet.html')}?latency=0&preview=1&route=${encodeURIComponent(`/contractor?tab=contracts${place}`)}`)
    await page.locator('.ccn-registry[data-status], .ccn-screen').first().waitFor({ timeout: WAIT })
    return {
      page,
      // Заявки живут в памяти страницы: ни одной записи на сервер и в хранилище.
      async done() {
        const { requests, actions } = await page.evaluate(() => ({
          requests: window.__supabaseStats.requests.map((r) => ({ table: r.table, op: r.op })),
          actions: (window.__fakeS3Actions || []).map((a) => a.action),
        }))
        assert.deepEqual(requests.filter((r) => !['select', 'rpc'].includes(r.op)), [], 'записи на сервер')
        assert.deepEqual(requests.filter((r) => r.op === 'rpc' && !RPC.includes(r.table)), [], 'лишние функции базы')
        assert.deepEqual(actions.filter((a) => a !== 'download'), [], 'действия хранилища')
        assert.deepEqual(errors, [])
        await context.close()
      },
    }
  }

  const text = async (locator) => plain(await locator.innerText())
  const has = async (locator, part) => assert.ok((await text(locator)).includes(part), `нет «${part}» в «${await text(locator)}»`)
  const hasNot = async (locator, part) => assert.ok(!(await text(locator)).includes(part), `лишнее «${part}» в «${await text(locator)}»`)
  const table = (page) => page.locator('.vor-grid')
  const positions = (page) => page.locator('.vor-grid tbody tr.vor-pos')
  const line = (page, id) => page.locator(`.vor-grid tbody tr[data-vor-row="${id}"]`)
  // Ячейка строки по заголовку столбца.
  const cell = async (page, id, column) => {
    const at = await page.locator('.vor-grid thead th').allInnerTexts().then((list) => list.map(plain).findIndex((head) => head.startsWith(column)))
    assert.ok(at >= 0, `нет столбца «${column}»`)
    return text(line(page, id).locator('td').nth(at))
  }
  const foot = (page) => page.locator('.vor-grid tfoot tr').allInnerTexts().then((list) => list.map(plain))
  const chip = (page, name) => page.locator('label.bid-chip', { hasText: name })
  const input = (page, id) => line(page, id).locator('.ccn-qty')
  const send = (page) => page.getByRole('button', { name: 'Отправить заявку' })
  const hintOf = (page) => page.locator('.bid-vs-wrap .kp-left')
  const way = (page, name) => page.locator('.ccn-ways label', { hasText: name }).click()
  const textbox = (page, name) => page.getByRole('textbox', { name, exact: true })
  const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)

  // Причина недоступной кнопки — видимым текстом под ней: текст «только для диктора» занимает 1 px.
  const reasonBox = (page) => page.locator('.bid-vs-wrap .kp-left').evaluate((el) => {
    const [text, button] = [el, el.previousElementSibling].map((node) => node.getBoundingClientRect())
    return { shown: text.width > 100 && text.height > 10, under: text.top >= button.bottom - 1 }
  })
  // Край карточки только для чтения: количество и сумма — отдельными строками.
  const sideLines = async (card) => (await card.locator('.vor-row-side').innerText()).trim().split('\n').map(plain)

  async function download(page, click) {
    const [file] = await Promise.all([page.waitForEvent('download', { timeout: WAIT }), click()])
    return { name: file.suggestedFilename(), bytes: fs.readFileSync(await file.path()) }
  }
  async function cellsOf(bytes) {
    const book = await JSZip.loadAsync(bytes)
    return (await Promise.all(Object.keys(book.files).filter((name) => name.endsWith('.xml')).map((name) => book.file(name).async('string')))).join('')
  }

  async function newRequest(page) {
    await page.getByRole('button', { name: 'Новая заявка' }).click()
    await table(page).waitFor({ timeout: WAIT })
  }
  // Заявка силами СУ-10 с количествами { ID строки: текст }; отправка — отдельным шагом.
  async function su10(page, volumes) {
    await newRequest(page)
    await way(page, 'Силами')
    await page.getByLabel(/^Поставка к/).fill('2026-02-20')
    await textbox(page, 'Место поставки').fill('Секция 3')
    for (const [id, value] of Object.entries(volumes)) await input(page, id).fill(value)
  }
  async function confirmSend(page) {
    await send(page).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Отправить', exact: true }).click()
    await page.locator('.ccn-dochead .cab-chip', { hasText: 'Отправлена' }).waitFor()
  }
  const toList = async (page) => {
    await page.locator('.ccn-back').click()
    await page.locator('.ccn-list').waitFor()
  }
  const openRequest = async (page, number) => {
    await page.locator(`.ccn-list tr[data-request="${number}"] a.rg-open-btn`).click()
    await table(page).waitFor()
  }

  // ── Материалы ─────────────────────────────────────────────────────────────

  it('материалы по позициям: у каждого раздела своя сумма', async () => {
    const parts = (id, number, name) => [{ kind: 'section', id, number, name, parent: null }]
    const item = (id, number, volume, section) => ({ kind: 'work', id, number, name: `Работа ${number}`, unit: 'кг', volume, matPrice: 100, workPrice: 10,
      parent: section, material: `Смесь ${number}` })
    const extra = { ...MATERIALS, psdc: { ...MATERIALS.psdc, 'p-mat': { vat: '22', included: true, rows: [
      ...parts('two-a', '1', 'Подвал'), item('two-1', '1.1', '10', 'two-a'), item('two-2', '1.2', '5', 'two-a'),
      ...parts('two-b', '2', 'Крыша'), item('two-3', '2.1', '3', 'two-b'),
    ] } } }
    const { page, done } = await open('&contract=c-mat&view=materials', { extra })
    await table(page).waitFor({ timeout: WAIT })
    const section = (name) => page.locator('.vor-grid tbody tr.bid-kp-section', { hasText: name })
    await has(section('Подвал'), '1 500,00')
    await has(section('Крыша'), '300,00')
    await hasNot(section('Крыша'), '1 800,00')
    await done()
  })

  it('материалы по позициям: только материальные, цена единицы материала, «не в цене», «не указан», отборы, без итогового блока', async () => {
    const { page, done } = await open('&contract=c-mat&view=materials')
    await table(page).waitFor({ timeout: WAIT })
    assert.equal(await positions(page).count(), 6)
    await hasNot(table(page), 'Уборка помещений')
    const head = page.locator('.vor-grid thead')
    for (const part of ['Цена с НДС, ₽', 'Стоимость с НДС, ₽']) await has(head, part)
    assert.equal(await cell(page, 'a-glue2', 'По ПДЦ'), '100 50 × 2')
    assert.equal(await cell(page, 'a-glue2', 'Цена'), '50,00')
    assert.equal(await cell(page, 'a-glue2', 'Стоимость'), '5 000,00')
    assert.equal(await cell(page, 'a-sand', 'Цена'), '33,33')
    await has(line(page, 'a-blank'), 'Материал не указан в ПДЦ')
    assert.equal(await cell(page, 'a-dm', 'Стоимость'), 'не в цене')
    assert.match(await line(page, 'a-dm').locator('.bid-muted-cell').getAttribute('title'), /1\s000,00 ₽ — поставка СУ-10/)
    // Норма не 1 — единица взята у работы, о чём и подсказка.
    assert.equal(await line(page, 'a-glue2').getByTitle('Единица указана по позиции ПДЦ').count(), 1)
    assert.equal(await line(page, 'a-glue').getByTitle('Единица указана по позиции ПДЦ').count(), 0)
    // Материалы раздела без давальческих: 10 000 + 5 000 + 300 + 100.
    await has(page.locator('.vor-grid tbody tr.bid-kp-section'), '15 400,00')
    assert.equal(await page.locator('.vor-grid tfoot tr').count(), 0, 'итогового блока нет')
    assert.equal(await page.locator('.bid-vs-wrap').count(), 0, 'сводки нет')

    await chip(page, 'Давальческие').click()
    assert.equal(await positions(page).count(), 1)
    await chip(page, 'Подрядчика').click()
    assert.equal(await positions(page).count(), 5)
    await chip(page, 'Подрядчика').click()
    const search = page.getByRole('searchbox', { name: 'Материал, завод, №' })
    await search.fill('песок')
    assert.equal(await positions(page).count(), 1)
    await search.fill('такого нет')
    await page.getByText('Нет материалов по запросу').waitFor()
    await search.fill('')
    const file = await download(page, () => page.getByRole('button', { name: 'Скачать' }).click())
    assert.equal(file.name, 'Материалы — договор № ДП-301.xlsx')
    const cells = await cellsOf(file.bytes)
    for (const part of ['Клей', 'Фанера', 'СУ-10 (ДМ)', 'Цена с НДС, ₽']) assert.ok(cells.includes(part), part)
    assert.ok(!cells.includes('Уборка помещений'))
    await done()
  })

  it('свод по материалам: одинаковые — одной строкой, «разные» цены, позиции ПДЦ', async () => {
    const { page, done } = await open('&contract=c-mat&view=materials')
    await table(page).waitFor({ timeout: WAIT })
    await page.getByRole('tab', { name: 'Свод по материалам' }).click()
    // По убыванию стоимости: Клей, Фанера (ДМ), без названия, Песок, Шнур.
    const names = await positions(page).locator('td.vor-c-name').allInnerTexts().then((list) => list.map(plain))
    assert.deepEqual(names, ['Клей', 'Фанера ДМ', 'Материал не указан в ПДЦ', 'Песок', 'Шнур'])
    const glue = positions(page).first()
    await has(glue, 'разные')
    await has(glue, '15 000,00')
    await has(glue, '200')
    assert.deepEqual(await glue.locator('.ccn-at').allInnerTexts().then((list) => list.map(plain)), ['1.1', '1.2'])
    assert.equal(await glue.getByTitle('Единица указана по позиции ПДЦ').count(), 1)
    await has(chip(page, 'Подрядчика'), '4')
    await has(chip(page, 'Давальческие'), '1')
    await done()
  })

  it('«Все договоры объекта»: чтение других договоров, ошибка с «Повторить», без ПДЦ и на подписании названы, разный НДС — без НДС', async () => {
    // ДС № 7 изменило цену ДП-302 без своей ПДЦ.
    const changed = contract('c-mat2-ds', { record_type: 'ds_vor', parent_contract_id: 'c-mat2', root_contract_id: 'c-mat2', contract_number: '7',
      contract_amount: 5000, changed_fields: ['contract_amount'] })
    const { page, done } = await open('', { extra: { ...MATERIALS, contracts: [...MATERIALS.contracts, changed] } })
    await page.locator('.ccn-grid tr[data-contract="c-mat"]').waitFor({ timeout: WAIT })
    await page.evaluate(() => {
      const real = window.__fakeRpc.psdc_get_rows
      window.__held = []
      window.__fakeRpc.psdc_get_rows = (args) => (args.p_psdc_id === 'p-mat2' && !window.__rowsOk
        ? new Promise((resolve) => window.__held.push(resolve))
        : real(args))
    })
    await page.locator('.ccn-grid tr[data-contract="c-mat"]').getByRole('link', { name: /Перейти к договору/ }).click()
    await page.locator('#tsc-tab-materials').click()
    await table(page).waitFor({ timeout: WAIT })
    await page.getByRole('tab', { name: 'Свод по материалам' }).click()
    const all = chip(page, 'Все договоры объекта')
    await has(all, '3')
    // Пометка другого договора объекта появляется вместе с его материалами в своде.
    await hasNot(page.locator('.bid-ws'), 'неполная')
    await all.click()
    const save = page.getByRole('button', { name: 'Скачать' })
    await has(page.locator('.bid-ws'), 'Свод неполный. Загружаются договоры: № ДП-302.')
    assert.equal(await save.isDisabled(), true)
    await page.evaluate(() => window.__held.splice(0).forEach((resolve) => resolve({ data: null, error: { message: 'сбой стенда' } })))
    const alert = page.getByRole('alert')
    await alert.waitFor({ timeout: WAIT })
    await has(alert, 'Свод неполный. Не загрузилась ПДЦ договоров: № ДП-302.')
    assert.equal(await save.isDisabled(), true)
    await page.evaluate(() => { window.__rowsOk = true })
    await alert.getByRole('button', { name: 'Повторить' }).click()
    await positions(page).filter({ hasText: '2.1' }).waitFor({ timeout: WAIT })
    await hasNot(page.locator('.bid-ws'), 'Свод неполный')
    for (const part of ['Без ПДЦ, в свод не входят: № ДП-303.', 'На подписании, заявки по ним ещё не принимаются: № ДП-304.',
      '№ ДП-302, ПДЦ неполная: ДС № 7.']) await has(page.locator('.bid-ws'), part)

    await has(page.locator('.vor-grid thead'), 'Стоимость без НДС, ₽')
    await hasNot(page.locator('.vor-grid thead'), 'с НДС, ₽')
    const glue = positions(page).filter({ hasText: 'Клей' })
    // 15 000 с НДС 22 % → 12 295,08 без НДС и ещё 1 220 договора без НДС.
    for (const part of ['13 515,08', 'разные', '210', '№ ДП-301 · 1.1', '№ ДП-302 · 2.1']) await has(glue, part)
    const nail = positions(page).filter({ hasText: 'Гвозди' })
    for (const part of ['122,00 с НДС, ₽', '400,00', '№ ДП-304 · 3.1']) await has(nail, part)
    const file = await download(page, () => save.click())
    assert.equal(file.name, 'Материалы — ЖК «Три дома».xlsx')
    const cells = await cellsOf(file.bytes)
    for (const part of ['ДП-302', 'ДП-304', 'Гвозди', 'Цены указаны']) assert.ok(cells.includes(part), part)

    await all.click()
    await hasNot(page.locator('.bid-ws'), 'Без ПДЦ, в свод не входят')
    await hasNot(table(page), 'Гвозди')
    await done()
  })

  // ── Заявки ────────────────────────────────────────────────────────────────

  it('заявка по РП: подсказка называет недостающее, суммы из точной стоимости, превышение ПДЦ, отправка и файл счёта теми же байтами', async () => {
    const { page, done } = await open('&contract=c-mat&view=requests')
    await page.locator('.ccn-list').waitFor({ timeout: WAIT })
    await has(page.locator('.sh-registry-scroll'), 'Заявок пока нет.')
    await newRequest(page)
    assert.equal(await send(page).isDisabled(), true)
    await has(hintOf(page), 'Выберите способ')
    await way(page, 'Оплата по РП')
    await has(hintOf(page), 'Заполните: поставщик, № счёта, сумма счёта, файл счёта')
    await textbox(page, 'Поставщик').fill('ООО «Поставщик»')
    await textbox(page, 'ИНН поставщика').fill('0000000000')
    await textbox(page, '№ счёта').fill('15')
    await page.getByLabel(/^Дата счёта/).fill('2026-02-05')
    const sum = textbox(page, 'Сумма счёта с НДС, ₽')
    await sum.fill('двести')
    assert.equal(await sum.getAttribute('aria-invalid'), 'true')
    await has(hintOf(page), 'Заполните: сумма счёта, файл счёта')
    await sum.fill('1 200 000,5')
    assert.equal(await sum.getAttribute('aria-invalid'), null)

    const picker = page.locator('input[type=file]')
    const invoice = (body) => ({ name: 'Счёт.pdf', mimeType: 'application/pdf', buffer: Buffer.from(body) })
    await picker.setInputFiles(invoice('%PDF первый'))
    await picker.setInputFiles(invoice('%PDF второй'))
    // Файл больше 50 МБ собирается в самой странице: через драйвер такие объёмы не передают.
    await picker.evaluate((el) => {
      const data = new DataTransfer()
      data.items.add(new File([new Uint8Array(50 * 1024 * 1024 + 1)], 'Большой.pdf'))
      el.files = data.files
      el.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await has(page.getByRole('alert'), 'Не приложено — файл больше 50 МБ: Большой.pdf.')
    const files = page.locator('.ccn-form-files .ctp-fname-text')
    assert.deepEqual(await files.allInnerTexts(), ['Счёт.pdf', 'Счёт (2).pdf'])
    await page.getByRole('button', { name: 'Убрать «Счёт.pdf»' }).click()
    assert.deepEqual(await files.allInnerTexts(), ['Счёт (2).pdf'])
    await picker.setInputFiles(invoice('%PDF третий'))
    assert.deepEqual(await files.allInnerTexts(), ['Счёт (2).pdf', 'Счёт.pdf'])
    await has(hintOf(page), 'Укажите количество материалов')

    // Стоимость 100,00 на 3 кг: сумма части — от точной стоимости, всё количество — ровно стоимость позиции.
    const sand = input(page, 'a-sand')
    for (const [value, expected] of [['1', '33,33'], ['2', '66,67'], ['3', '100,00']]) {
      await sand.fill(value)
      assert.equal(await cell(page, 'a-sand', 'Сумма'), expected, value)
    }
    // Нулевое количество по ПДЦ: строка есть, поля нет, суммы нет.
    assert.equal(await input(page, 'a-zero').count(), 0)
    assert.equal(await cell(page, 'a-zero', 'Сумма'), '—')

    const glue = input(page, 'a-glue')
    await glue.fill('101')
    assert.equal(await glue.getAttribute('aria-invalid'), 'true')
    assert.equal(await cell(page, 'a-glue', 'Остаток'), '−1')
    await has(hintOf(page), 'Исправьте количество больше ПДЦ')
    assert.equal(await send(page).isDisabled(), true)
    await has(chip(page, 'Больше ПДЦ'), '1')
    await has(page.locator('.kp-line'), 'больше ПДЦ: 1')
    // Отбор держит строку и после исправления: она не уходит из-под курсора.
    await chip(page, 'Больше ПДЦ').click()
    assert.equal(await positions(page).count(), 1)
    await glue.fill('60')
    assert.equal(await positions(page).count(), 1)
    await chip(page, 'Больше ПДЦ').click()
    assert.equal(await positions(page).count(), 6)
    await glue.fill('1,5 кг')
    await has(hintOf(page), 'Исправьте количество: нужно число')
    assert.equal(await send(page).isDisabled(), true)
    await glue.fill('60')
    await chip(page, 'В заявке').click()
    assert.equal(await positions(page).count(), 2)
    await chip(page, 'В заявке').click()
    const search = page.getByRole('searchbox', { name: 'Материал, №' })
    await search.fill('такого нет')
    await page.getByText('Нет позиций по запросу').waitFor()
    await search.fill('')

    // 60 × 100,00 + 100,00
    await has(page.locator('.bid-vs-wrap'), '6 100,00')
    await has(page.locator('.bid-vs-wrap'), 'По ценам ПДЦ с НДС, ₽')
    assert.ok((await foot(page))[0].startsWith('ИТОГО по ценам ПДЦ с НДС 6 100,00'))
    await send(page).click()
    const dialog = page.getByRole('dialog')
    for (const part of ['Оплата по РП или средствами подрядчика', '6 100,00 ₽ с НДС', '№ 15, ООО «Поставщик»']) await has(dialog, part)
    await dialog.getByRole('button', { name: 'Отмена' }).click()
    assert.equal(await input(page, 'a-glue').count(), 1)
    await confirmSend(page)

    assert.equal(await page.locator('.ccn-qty').count(), 0)
    assert.equal(await positions(page).count(), 2)
    assert.ok((await foot(page))[0].startsWith('ИТОГО по ценам ПДЦ с НДС 6 100,00'))
    const details = page.locator('[data-block="request"]')
    for (const part of ['ООО «Поставщик», ИНН 0000000000', '№ 15 от 05.02.2026', '1 200 000,50 ₽']) await has(details, part)
    assert.equal(await details.getByRole('button', { name: /Убрать/ }).count(), 0)
    const kept = await download(page, () => details.getByRole('button', { name: 'Скачать «Счёт (2).pdf»' }).click())
    assert.equal(kept.name, 'Счёт (2).pdf')
    assert.deepEqual(kept.bytes, Buffer.from('%PDF второй'))
    const book = await download(page, () => page.getByRole('button', { name: 'Скачать заявку' }).click())
    assert.equal(book.name, 'Заявка № 1 — договор № ДП-301.xlsx')
    const cells = await cellsOf(book.bytes)
    for (const part of ['Песок', 'ООО «Поставщик»']) assert.ok(cells.includes(part), part)

    await toList(page)
    const row = page.locator('.ccn-list tr[data-request="1"]')
    for (const part of ['По РП', 'Клей', 'Песок', 'ООО «Поставщик»', 'счёт № 15 от 05.02.2026', '6 100,00', 'Отправлена']) await has(row, part)
    for (const part of ['отправлено 1', 'по РП 1', 'силами СУ-10 0', '6 100,00']) await has(page.locator('.bid-vs-wrap'), part)
    await has(page.locator('#tsc-tab-requests'), '1 отправлено')
    await done()
  })

  it('заявка силами СУ-10: «Заказано» — только отправленные, чужие черновики не в счёт, отправленная не меняется', async () => {
    const { page, done } = await open('&contract=c-mat&view=requests')
    await page.locator('.ccn-list').waitFor({ timeout: WAIT })
    await newRequest(page)
    await way(page, 'Силами')
    await has(hintOf(page), 'Заполните: срок поставки, место поставки')
    assert.equal(await page.locator('input[type=file]').count(), 0)
    await page.locator('.ccn-back').click()
    // № 1 удаляется: следующая заявка снова получает первый номер.
    await openRequest(page, 1)
    await page.getByRole('button', { name: 'Удалить черновик заявки № 1' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Удалить' }).click()
    await has(page.locator('.sh-registry-scroll'), 'Заявок пока нет.')

    await su10(page, { 'a-glue': '60' })
    await confirmSend(page)
    await has(page.locator('[data-block="request"]'), '20.02.2026')
    await toList(page)
    await su10(page, { 'a-glue': '30' })
    assert.equal(await cell(page, 'a-glue', 'Заказано ранее'), '60')
    await toList(page)
    // Черновик № 2 в заказанное не входит: № 3 берёт весь остаток.
    await su10(page, { 'a-glue': '41' })
    assert.equal(await cell(page, 'a-glue', 'Заказано ранее'), '60')
    assert.equal(await send(page).isDisabled(), true)
    await input(page, 'a-glue').fill('40')
    assert.equal(await send(page).isDisabled(), false)
    await confirmSend(page)
    await toList(page)
    // Черновику № 2 остатка не осталось; поля количества не убираются, пока в них введено.
    await openRequest(page, 2)
    assert.equal(await cell(page, 'a-glue', 'Заказано ранее'), '100')
    assert.equal(await input(page, 'a-glue').getAttribute('aria-invalid'), 'true')
    assert.equal(await send(page).isDisabled(), true)
    await toList(page)
    // Отправленная № 1 — снимок: «ранее» у неё прежнее, более поздняя заявка его не меняет.
    await openRequest(page, 1)
    assert.equal(await cell(page, 'a-glue', 'Заказано ранее'), '0')
    assert.equal(await cell(page, 'a-glue', 'В заявке'), '60')
    assert.equal(await cell(page, 'a-glue', 'Сумма'), '6 000,00')
    await toList(page)
    await has(page.locator('.bid-vs-wrap'), 'силами СУ-10 2')
    await has(page.locator('.bid-vs-wrap'), '10 000,00')
    const order = () => page.locator('.ccn-list tr[data-request]').evaluateAll((list) => list.map((el) => el.dataset.request))
    assert.deepEqual(await order(), ['3', '2', '1'])
    await page.getByRole('button', { name: /По ценам ПДЦ/ }).click()
    assert.deepEqual(await order(), ['1', '3', '2'])

    // Материалы: заказано по отправленным, черновик — штриховкой и в подсказке.
    await page.locator('#tsc-tab-materials').click()
    await table(page).waitFor({ timeout: WAIT })
    await has(line(page, 'a-glue'), '100 %')
    assert.equal(await line(page, 'a-glue').locator('.ccn-meter').getAttribute('title'), 'Заказано 100 из 100 кг, в черновиках ещё 30')
    assert.equal(await cell(page, 'a-glue2', 'Заказано'), '—')
    await done()

    const drafted = await open('&contract=c-mat&view=requests')
    await drafted.page.locator('.ccn-list').waitFor({ timeout: WAIT })
    await su10(drafted.page, { 'a-glue': '25' })
    await drafted.page.locator('#tsc-tab-materials').click()
    await table(drafted.page).waitFor({ timeout: WAIT })
    const meter = line(drafted.page, 'a-glue').locator('.ccn-meter')
    assert.equal(await meter.getAttribute('title'), 'Заказано 0 из 100 кг, в черновиках ещё 25')
    assert.equal(await meter.locator('.ccn-meter-bar s').evaluate((el) => el.style.width), '25%')
    assert.equal(await meter.locator('.ccn-meter-bar i').evaluate((el) => el.style.width), '0%')
    await drafted.done()
  })

  it('неизвестный номер заявки в адресе — список; на подписании заявки закрыты', async () => {
    const unknown = await open('&contract=c-mat&view=requests&request=99')
    await unknown.page.locator('.ccn-list').waitFor({ timeout: WAIT })
    await unknown.done()
    const signing = await open('&contract=c-mat4&view=requests')
    await signing.page.locator('.ccn-list').waitFor({ timeout: WAIT })
    assert.equal(await signing.page.getByRole('button', { name: 'Новая заявка' }).isDisabled(), true)
    await has(hintOf(signing.page), 'Заявки — после подписания договора')
    await signing.done()
  })

  it('валюта и НДС заявки — по договору', async () => {
    const extra = { contracts: [contract('c-usd', { contract_number: 'ДП-160', object_id: 'co-2', currency: 'USD', work_name: 'Поставка в валюте',
      psdc_applied_id: 'p-usd', amount_includes_vat: false })],
    psdc: { 'p-usd': { vat: '22', included: false, rows: [work('u-1', '1', 'Монтаж', 'Крепёж', '10', 5)] } } }
    const { page, done } = await open('&contract=c-usd&view=requests', { extra })
    await page.locator('.ccn-list').waitFor({ timeout: WAIT })
    await has(page.locator('.ccn-list thead'), 'По ценам ПДЦ без НДС, $')
    await newRequest(page)
    await way(page, 'Оплата по РП')
    await textbox(page, 'Сумма счёта с НДС, $').waitFor()
    await input(page, 'u-1').fill('2')
    for (const part of ['Цена по ПДЦ без НДС, $', 'Сумма без НДС, $']) await has(page.locator('.vor-grid thead'), part)
    const lines = await foot(page)
    assert.ok(lines[0].startsWith('ИТОГО по ценам ПДЦ без НДС 10,00'), lines[0])
    assert.ok(lines[1].startsWith('Всего с НДС 22 %, в том числе НДС 2,20 12,20'), lines[1])
    await done()
  })

  it('части договора с разными режимами НДС: у позиций режим назван у части, свод и суммы заявок — без НДС', async () => {
    const extra = {
      contracts: [
        contract('c-mix', { contract_number: 'ДП-170', object_id: 'co-2', work_name: 'Смешанный НДС', psdc_applied_id: 'p-mix' }),
        { id: 'c-mix-ds', record_type: 'ds_extra', parent_contract_id: 'c-mix', root_contract_id: 'c-mix', status: 'completed', display_id: 171,
          counterparty_id: 'cp-alpha', contract_number: '1', contract_date: '2026-02-01', object_id: 'co-2', amount_includes_vat: false, psdc_applied_id: 'p-mix-ds' },
      ],
      psdc: {
        'p-mix': { vat: '22', included: true, rows: [work('m-1', '1', 'Монтаж', 'Крепёж', '10', 122)] },
        'p-mix-ds': { vat: '22', included: false, rows: [work('m-2', '1', 'Настил', 'Доска', '10', 100)] },
      },
    }
    const { page, done } = await open('&contract=c-mix&view=materials', { extra })
    await table(page).waitFor({ timeout: WAIT })
    const head = page.locator('.vor-grid thead')
    await has(head, 'Стоимость, ₽')
    await hasNot(head, 'НДС')
    for (const part of ['цены с НДС', 'цены без НДС']) await has(table(page), part)
    assert.equal(await cell(page, 'm-1', 'Стоимость'), '1 220,00')
    await page.getByRole('tab', { name: 'Свод по материалам' }).click()
    await has(head, 'Стоимость без НДС, ₽')
    for (const name of ['Крепёж', 'Доска']) await has(positions(page).filter({ hasText: name }), '1 000,00')

    await page.locator('#tsc-tab-requests').click()
    await page.locator('.ccn-list').waitFor()
    await has(page.locator('.ccn-list thead'), 'По ценам ПДЦ без НДС, ₽')
    await su10(page, { 'm-1': '10', 'm-2': '10' })
    await has(page.locator('.bid-vs-wrap'), 'По ценам ПДЦ без НДС, ₽ 2 000,00')
    await send(page).click()
    await has(page.getByRole('dialog'), '2 000,00 ₽ без НДС')
    await done()
  })

  // ── Таблица количеств, телефон, большая ведомость ─────────────────────────

  it('поля количества: Enter и стрелки идут по позициям, пропуская строки без поля', async () => {
    const { page, done } = await open('&contract=c-mat&view=requests')
    await page.locator('.ccn-list').waitFor({ timeout: WAIT })
    await newRequest(page)
    const focused = () => page.evaluate(() => document.activeElement.closest('tr')?.dataset.vorRow)
    await page.getByRole('textbox', { name: 'В заявке: 1.1 Клей, кг' }).click()
    for (const [key, id] of [['Enter', 'a-glue2'], ['ArrowDown', 'a-blank'], ['Enter', 'a-sand'], ['Enter', 'a-dm'], ['ArrowUp', 'a-sand']]) {
      await page.keyboard.press(key)
      assert.equal(await focused(), id, key)
    }
    await done()
  })

  it('390 px: страница не прокручивается вбок, заявки и количества — карточками, действие в панели шагов', async () => {
    const viewport = { width: 390, height: 844 }
    const { page, done } = await open('&contract=c-mat&view=materials', { viewport })
    await page.locator('.vor-phone').waitFor({ timeout: WAIT })
    assert.ok(await sideways(page) <= 0, `материалы: вбок ${await sideways(page)} px`)
    assert.deepEqual(await clipped(page), [])
    await page.getByRole('tab', { name: 'Свод по материалам' }).click()
    await chip(page, 'Все договоры объекта').click()
    await page.locator('.vor-phone', { hasText: 'Гвозди' }).waitFor({ timeout: WAIT })
    assert.ok(await sideways(page) <= 0, `свод: вбок ${await sideways(page)} px`)
    assert.deepEqual(await clipped(page), [])
    await page.locator('#tsc-tab-requests').click()
    await page.getByRole('button', { name: 'Новая заявка' }).click()
    await page.locator('.kp-bar').waitFor()
    await way(page, 'Оплата по РП')
    const card = page.locator('.vor-phone li[data-vor-row="a-glue"] .ccn-card')
    await card.locator('.ccn-qty').fill('101')
    await has(card, 'остаток −1')
    // Заголовков с валютой на телефоне нет: символ стоит у суммы в строке итога — в черновике и в отправленной заявке.
    const total = async () => assert.match(await text(page.locator('.bid-card-foot')), /\d,\d\d ₽$/)
    await total()
    assert.match(await card.getAttribute('class'), /is-empty/)
    await page.locator('input[type=file]').setInputFiles({ name: 'Очень длинное имя файла счёта поставщика от пятого февраля.pdf', mimeType: 'application/pdf', buffer: Buffer.from('x') })
    assert.ok(await sideways(page) <= 0, `черновик: вбок ${await sideways(page)} px`)
    assert.deepEqual(await clipped(page), [])
    // Пока набирают количество, панель уступает место клавиатуре; действие одно — в ней, в сводке не повторяется.
    assert.equal(await page.locator('.kp-bar').isVisible(), false)
    await card.locator('.ccn-qty').blur()
    assert.equal(await page.locator('.kp-bar').getByRole('button', { name: 'Отправить заявку' }).count(), 1)
    assert.equal(await page.locator('.bid-vs-wrap').getByRole('button', { name: 'Отправить заявку' }).isVisible(), false)
    await way(page, 'Силами')
    await page.getByLabel(/^Поставка к/).fill('2026-02-20')
    await textbox(page, 'Место поставки').fill('Секция 3')
    await card.locator('.ccn-qty').fill('5')
    await card.locator('.ccn-qty').blur()
    await page.locator('.kp-bar').getByRole('button', { name: 'Отправить заявку' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Отправить', exact: true }).click()
    await page.locator('[data-block="request"]').waitFor()
    assert.deepEqual(await sideLines(page.locator('.vor-phone li[data-vor-row="a-glue"]')), ['5 кг', '500,00'])
    await total()
    assert.ok(await sideways(page) <= 0, `отправленная: вбок ${await sideways(page)} px`)
    assert.deepEqual(await clipped(page), [])
    await toList(page)
    assert.equal(await page.locator('.ccn-list thead').isVisible(), false)
    assert.ok(await sideways(page) <= 0, `список: вбок ${await sideways(page)} px`)
    assert.deepEqual(await clipped(page), [])
    await done()
  })

  it('390 px: почему «Новая заявка» недоступна, видно под кнопкой, на компьютере — в подсказке', async () => {
    const phone = await open('&contract=c-mat4&view=requests', { viewport: { width: 390, height: 844 } })
    await phone.page.locator('.ccn-list').waitFor({ timeout: WAIT })
    assert.deepEqual(await reasonBox(phone.page), { shown: true, under: true })
    await has(hintOf(phone.page), 'Заявки — после подписания договора')
    assert.ok(await sideways(phone.page) <= 0)
    assert.deepEqual(await clipped(phone.page), [])
    await phone.done()
    const desktop = await open('&contract=c-mat4&view=requests')
    await desktop.page.locator('.ccn-list').waitFor({ timeout: WAIT })
    assert.equal((await reasonBox(desktop.page)).shown, false)
    await desktop.done()
  })

  // Порог — с запасом на загруженную машину и сборку разработки; замер пишется в вывод теста.
  it('5000 строк: набор количества в заявке без задержек, переход по Enter за пределы отрисованных строк', async (t) => {
    const { page, done } = await open('&contract=c-big&view=requests', { extra: bigExtra(5000) })
    await page.locator('.ccn-list').waitFor({ timeout: WAIT })
    await newRequest(page)
    await way(page, 'Силами')
    assert.ok(await page.locator('.vor-grid tbody tr').count() < 100, 'в разметке только окно строк')
    await page.locator('.ccn-qty').first().click()
    // От нажатия до кадра после отрисовки.
    await page.evaluate(() => {
      window.__keys = []
      document.addEventListener('keydown', () => {
        const from = performance.now()
        requestAnimationFrame(() => setTimeout(() => window.__keys.push(performance.now() - from)))
      }, true)
    })
    for (const ch of '1,2345') {
      await page.keyboard.type(ch)
      await page.waitForFunction((n) => window.__keys.length >= n, await page.evaluate(() => window.__keys.length), { timeout: WAIT })
      await page.waitForTimeout(100)
    }
    const times = await page.evaluate(() => window.__keys.map(Math.round).sort((a, b) => a - b))
    const median = times[Math.floor(times.length / 2)]
    t.diagnostic(`набор на 5000 строк, мс на знак: медиана ${median}, все ${times.join(', ')}`)
    assert.ok(median < 300, `знак: медиана ${median} мс (${times.join(', ')})`)
    assert.equal(await page.locator('.ccn-qty').first().inputValue(), '1,2345')
    for (let i = 0; i < 60; i += 1) await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.activeElement.getAttribute('aria-label') === 'В заявке: 2.11 Материал 60, м2', null, { timeout: 20000 })
    await done()
  })
})
