// Экраны раздела «Договоры» кабинета подрядчика в браузере: реестр, договор (шапка, ПДЦ, «Документы») и смета по объекту на
// придуманных договорах стенда (tests/tender/ui/cabinet-contracts-seed.js), 390 px и ведомость в 5000 строк.
// Доступ к разделу и чтение с памятью — contractor-contracts-access.test.mjs; вкладки материалов, заявок и актов — свои тесты.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import JSZip from 'jszip'
import XLSX from 'xlsx'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import { markTourSeen } from './lib/tour-seen.mjs'
import { clipped } from './lib/clipped.mjs'

const launch = browserLaunchOptions()
const WAIT = 120000
const RPC = ['psdc_get', 'psdc_get_rows', 'psdc_compare'].map((name) => `rpc:${name}`)

// Текст экрана без неразрывных пробелов и мягких переносов — так суммы сравниваются строкой.
const plain = (text) => String(text).replace(/\u00ad/g, '').replace(/\s+/g, ' ').trim()

// Дополнения стенда (window.__contractsExtra) для своих случаев.
const contract = (id, over) => ({ id, record_type: 'dp', parent_contract_id: null, root_contract_id: null, status: 'completed', display_id: 150,
  counterparty_id: 'cp-alpha', contract_date: '2026-01-10', object_id: 'co-2', ...over })

// В «Лесном квартале» ещё договор с давальческим материалом в ценах без НДС и договор без ПДЦ.
const DM_EXTRA = {
  contracts: [
    contract('c-dm', { object_id: 'co-1', contract_number: 'ДП-150', work_name: 'Перегородки', amount_includes_vat: false, psdc_applied_id: 'p-dm' }),
    contract('c-nopdc', { object_id: 'co-1', display_id: 151, contract_number: 'ДП-151', work_name: 'Разовые работы', contract_amount: 1000 }),
  ],
  psdc: { 'p-dm': { vat: '22', included: false, rows: [
    { kind: 'section', id: 'dm-s', number: '1', name: 'Перегородки', parent: null },
    { kind: 'work', id: 'dm-1', number: '1.1', name: 'Кладка перегородок', unit: 'м3', volume: '10', matPrice: 10000, workPrice: 100, parent: 'dm-s',
      dm: true, material: 'Блок газобетонный D500' },
    // Дороже блока только после приведения к «без НДС»: порядок свода — по показанной сумме.
    { kind: 'work', id: 'dm-2', number: '1.2', name: 'Утепление перегородок', unit: 'м3', volume: '10', matPrice: 80000, workPrice: 100, parent: 'dm-s',
      dm: true, material: 'Утеплитель каменная вата' },
  ] } },
}

function bigExtra(count) {
  const rows = []
  for (let i = 0; i < count; i += 1) {
    const s = Math.floor(i / 50)
    if (i % 50 === 0) rows.push({ kind: 'section', id: `bs-${s}`, number: String(s + 1), name: `Раздел ${s + 1}`, parent: null })
    rows.push({ kind: 'work', id: `bw-${i}`, number: `${s + 1}.${(i % 50) + 1}`, name: `Работа номер ${i + 1}`, unit: 'м2', volume: '10',
      matPrice: 100, workPrice: 50, parent: `bs-${s}`, material: `Материал ${i % 200}` })
  }
  return { contracts: [contract('c-big', { contract_number: 'ДП-150', work_name: 'Большая смета', psdc_applied_id: 'p-big' })],
    psdc: { 'p-big': { vat: '22', included: true, rows } } }
}

// Предельные числа: суммы до 99 999 999 999,99, цены до 99 999 999,99, количества до 9 999 999,99999, «компл.» и номер без пробелов.
const LONG_NUMBER = 'СУ10-ДП/2026-03/ЛК-МОН-000147-ИЗМ'
const LONG = {
  contracts: [contract('c-long', { contract_number: LONG_NUMBER, work_name: 'Предельные числа', object_id: 'co-1', psdc_applied_id: 'p-long' })],
  psdc: { 'p-long': { vat: '22', included: true, rows: [
    { kind: 'section', id: 'l-s', number: '1', name: 'Монолит', parent: null },
    { kind: 'work', id: 'l-1', number: '1.1', name: 'Бетонирование', unit: 'компл.', volume: '9999999.99999', matPrice: 4994.5, workPrice: 4994.5, parent: 'l-s', material: 'Бетон' },
    { kind: 'work', id: 'l-2', number: '1.2', name: 'Оборудование', unit: 'компл.', volume: '1', matPrice: 99999999.99, workPrice: 0, parent: 'l-s', material: 'Насос' },
  ] } },
}

// Числа таблиц, карточек и сводки: каждое в одну строку, внутри своей ячейки или поля, суммы сводки не накладываются.
const broken = (page) => page.evaluate(() => {
  const bad = []
  const box = (node) => {
    const range = document.createRange()
    range.selectNodeContents(node)
    return range
  }
  const cells = document.querySelectorAll(['.ccn-table :is(tbody, tfoot) :is(td.is-num, td.bid-col-sum, td.vor-c-unit)', '.ccn-grid td.ccn-num',
    '.ccn-ks3 td', '.ccn-list td.ui-num', '.vor-row-side span', '.vor-details dd', '.bid-card-sum', '.bid-card-foot span'].join(', '))
  for (const cell of cells) {
    const edge = cell.getBoundingClientRect()
    if (!edge.width) continue
    const texts = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      if (!/\d|компл/.test(node.textContent) || node.parentElement.closest('.tp-sub-line, .vor-sub')) continue
      const rects = [...box(node).getClientRects()]
      if (new Set(rects.map((r) => Math.round(r.top))).size > 1) bad.push(`перенос: ${node.textContent}`)
      else if (rects.some((r) => r.left < edge.left - 1 || r.right > edge.right + 1)) bad.push(`вылезло: ${node.textContent}`)
    }
  }
  for (const input of document.querySelectorAll('.ccn-qty')) if (input.scrollWidth > input.clientWidth) bad.push(`не вошло в поле: ${input.value}`)
  for (const line of document.querySelectorAll('.bid-sums')) {
    const sums = [...line.querySelectorAll('.bid-sum b')].map((b) => box(b).getBoundingClientRect()).filter((r) => r.width)
    sums.forEach((a, i) => sums.slice(i + 1).forEach((b) => {
      if (a.right > b.left && b.right > a.left && a.bottom > b.top && b.bottom > a.top) bad.push(`наложение: ${line.innerText}`)
    }))
  }
  return bad.slice(0, 5)
})

describe('Раздел «Договоры»: экраны', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 900000 }, () => {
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

  // place — продолжение адреса раздела («&contract=c-mono»); extra — свои договоры; init — подмена стенда до загрузки.
  async function open(place = '', { extra = null, init = null, viewport = { width: 1500, height: 950 } } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport, acceptDownloads: true })
    await markTourSeen(context)
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|Договоры:/.test(m.text())) errors.push(m.text()) })
    if (extra) await page.addInitScript((value) => { window.__contractsExtra = value }, extra)
    if (init) await page.addInitScript(init)
    await page.goto(`${stand.url.replace('index.html', 'cabinet.html')}?latency=0&preview=1&route=${encodeURIComponent(`/contractor?tab=contracts${place}`)}`)
    await page.locator('.ccn-registry[data-status], .ccn-screen, .ccn-unavailable').first().waitFor({ timeout: WAIT })
    return {
      page,
      // Раздел только читает: ни одной записи, из функций базы — три чтения ПСДЦ, хранилище — только выдача ссылок.
      async done() {
        const { requests, actions } = await page.evaluate(() => ({
          requests: window.__supabaseStats.requests.map((r) => ({ table: r.table, op: r.op })),
          actions: (window.__fakeS3Actions || []).map((a) => a.action),
        }))
        assert.deepEqual(requests.filter((r) => !['select', 'rpc'].includes(r.op)), [], 'записи на сервер')
        assert.deepEqual(requests.filter((r) => r.op === 'rpc' && !RPC.includes(r.table)), [], 'лишние функции базы')
        assert.deepEqual(actions.filter((a) => a === 'upload' || a === 'delete'), [], 'запись в хранилище')
        assert.deepEqual(errors, [])
        await context.close()
      },
    }
  }

  const registryRows = (page) => page.locator('.ccn-grid tbody tr[data-contract]')
  const rowIds = (page) => registryRows(page).evaluateAll((list) => list.map((el) => el.dataset.contract))
  const row = (page, id) => page.locator(`.ccn-grid tbody tr[data-contract="${id}"]`)
  const objectRow = (page, id) => page.locator(`.ccn-grid tbody tr.ccn-object[data-object="${id}"]`)
  const text = async (locator) => plain(await locator.innerText())
  const has = async (locator, part) => assert.ok((await text(locator)).includes(part), `нет «${part}» в «${await text(locator)}»`)
  const hasNot = async (locator, part) => assert.ok(!(await text(locator)).includes(part), `лишнее «${part}» в «${await text(locator)}»`)
  const table = (page) => page.locator('.vor-grid')
  const positions = (page) => page.locator('.vor-grid tbody tr.vor-pos td.vor-c-name').allInnerTexts().then((list) => list.map(plain))
  const foot = (page) => page.locator('.vor-grid tfoot tr').allInnerTexts().then((list) => list.map(plain))
  const sectionRow = (page, name) => page.locator('.vor-grid tbody tr.bid-kp-section', { hasText: name })
  const head = (page) => page.locator('.tsc-head')
  const screenTab = (page, key) => page.locator(`#tsc-tab-${key}`)
  const block = (page, id) => page.locator(`[data-block="${id}"]`)
  const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)

  async function download(page, click) {
    const [file] = await Promise.all([page.waitForEvent('download', { timeout: WAIT }), click()])
    return { name: file.suggestedFilename(), bytes: fs.readFileSync(await file.path()) }
  }

  // Акт предъявляется действиями хранилища: экраны актов — отдельный пакет. ПДЦ договора к этому времени прочитана.
  const present = (page, contractId, volumes, files = []) => page.evaluate(async ({ root, contractId, volumes, files }) => {
    const load = (file) => import(`/@fs${root}/src/${file}`)
    const [store, model, pdc, preview] = await Promise.all(['pages/contractor-contracts/model/store.js',
      'pages/contractor-contracts/model/contracts.js', 'pages/contractor-contracts/model/pdc.js', 'services/cabinetPreview.js'].map(load))
    const box = preview.cabinetSandbox()
    const found = box.contractsData.get(store.CONTRACTS_KEY).value.find((c) => c.id === contractId)
    const parts = found.refs.filter((ref) => ref.psdcId).map((ref) => pdc.buildPart(ref, box.contractsData.get(`pdc:${ref.psdcId}`).value))
    const number = store.createAct(contractId)
    for (const [rowId, value] of Object.entries(volumes)) store.setActQty(contractId, number, rowId, value)
    store.addActFiles(contractId, number, files.map(([name, body]) => new File([body], name)))
    const act = box.contracts[contractId].acts.find((a) => a.number === number)
    store.presentAct(contractId, number, model.derive(found, parts, box.contracts[contractId]).actLines(act))
  }, { root: REPO.replace(/\\/g, '/').replace(/^(?!\/)/, '/'), contractId, volumes, files })

  // ── Реестр ────────────────────────────────────────────────────────────────

  it('реестр: договоры по объектам с ценами, режимом НДС, статусом и «ПДЦ неполная»; ПДЦ не читает', async () => {
    const { page, done } = await open()
    await row(page, 'c-mono').waitFor({ timeout: WAIT })
    // Новые заявки, «в работе», удалённые и договоры другой организации не показываются.
    assert.deepEqual((await rowIds(page)).sort(), ['c-bare', 'c-facade', 'c-mono', 'c-roof', 'c-sign'])
    for (const part of ['№ ДП-101', 'от 16.02.2026 · ДС: 3', 'ДС № 3 на подписании', '2 122 214,11 с НДС', 'Заключён']) await has(row(page, 'c-mono'), part)
    await hasNot(row(page, 'c-mono'), 'неполная')
    for (const part of ['5 640 000,00 без НДС', 'ПДЦ неполная: ДС № 1']) await has(row(page, 'c-facade'), part)
    for (const part of ['282 500,00 без НДС', 'ПДЦ неполная: ДС № 1', 'Приостановлен']) await has(row(page, 'c-roof'), part)
    for (const part of ['1 050 000,00 с НДС, ставка НДС не указана', 'На подписании']) await has(row(page, 'c-sign'), part)
    for (const part of ['Без номера', 'без даты', '500 000,00 сумма договора, ПДЦ не загружена']) await has(row(page, 'c-bare'), part)
    // Объект с разными режимами НДС — итог без НДС; у объекта с неизвестной ставкой суммы нет.
    for (const part of ['ЖК «Лесной квартал»', '7 379 519,76 без НДС', 'ПДЦ неполная: № ДП-102', '2 договора']) await has(objectRow(page, 'co-1'), part)
    await has(objectRow(page, 'co-2'), 'ставка НДС не указана')
    await has(objectRow(page, ''), 'Объект не указан')
    assert.equal(await objectRow(page, '').getByRole('link').count(), 0)
    // «ПДЦ неполная» оранжевая, как в шапке договора, а не серая, как остальные подписи под ценой.
    const colors = () => page.locator('.ccn-grid .ccn-gap-line').evaluateAll((list) => [...new Set(list.map((el) => getComputedStyle(el).color))])
    assert.deepEqual(await colors(), ['rgb(180, 83, 9)'])
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
    assert.deepEqual(await colors(), ['rgb(252, 211, 77)'])
    await done()
  })

  it('реестр: вкладки, поиск, сортировка по цене, свёрнутый объект', async () => {
    const { page, done } = await open()
    await row(page, 'c-mono').waitFor({ timeout: WAIT })
    const search = page.getByRole('searchbox', { name: /Поиск по номеру договора/ })
    await search.fill('кровл')
    assert.deepEqual(await rowIds(page), ['c-roof'])
    await has(page.locator('.cab-shown'), 'Показано 1 из 5')
    await search.fill('образцовая')
    assert.deepEqual(await rowIds(page), ['c-mono', 'c-facade'])
    await search.fill('такого нет')
    await has(page.locator('.ccn-grid tbody'), 'По запросу ничего не найдено.')
    await search.fill('')
    const price = page.getByRole('button', { name: /Цена по ПДЦ/ })
    const sorted = () => page.locator('.ccn-grid thead th[aria-sort]')
      .evaluateAll((list) => list.map((el) => `${el.innerText.replace(/[^А-Яа-я ]/g, '').trim()}: ${el.getAttribute('aria-sort')}`))
    assert.deepEqual(await sorted(), ['Договор: ascending'])
    await price.click()
    assert.deepEqual(await sorted(), ['Цена по ПДЦ: ascending'])
    assert.deepEqual(await rowIds(page), ['c-roof', 'c-sign', 'c-bare', 'c-mono', 'c-facade'])
    await price.click()
    assert.deepEqual(await sorted(), ['Цена по ПДЦ: descending'])
    assert.deepEqual(await rowIds(page), ['c-facade', 'c-mono', 'c-sign', 'c-roof', 'c-bare'])
    const fold = objectRow(page, 'co-1').getByRole('button')
    await fold.click()
    assert.equal(await fold.getAttribute('aria-expanded'), 'false')
    assert.equal(await row(page, 'c-mono').count(), 0)
    // Поиск показывает найденное и в свёрнутом объекте.
    await search.fill('монолит')
    assert.deepEqual(await rowIds(page), ['c-mono'])
    await page.getByRole('tab', { name: /Завершённые/ }).click()
    await search.fill('')
    await has(page.locator('.ccn-grid tbody'), 'Завершённых договоров нет.')
    await done()
  })

  it('реестр: поиск, сортировка и свёрнутые объекты переживают заход в договор и смету', async () => {
    const { page, done } = await open()
    await row(page, 'c-mono').waitFor({ timeout: WAIT })
    const search = page.getByRole('searchbox', { name: /Поиск по номеру договора/ })
    const price = page.getByRole('button', { name: /Цена по ПДЦ/ })
    const sorted = page.locator('.ccn-grid thead th[aria-sort="descending"]')
    const fold = objectRow(page, 'co-1').getByRole('button')
    await fold.click()
    await price.click()
    await price.click()
    await search.fill('ДП-10')
    const before = await rowIds(page)
    await row(page, 'c-roof').getByRole('link', { name: /Перейти к договору/ }).click()
    await has(head(page), '№ ДП-103')
    await head(page).getByRole('link', { name: 'Договоры' }).click()
    await row(page, 'c-roof').waitFor({ timeout: WAIT })
    assert.equal(await search.inputValue(), 'ДП-10')
    assert.equal(await sorted.count(), 1)
    assert.deepEqual(await rowIds(page), before)
    await search.fill('')
    assert.equal(await fold.getAttribute('aria-expanded'), 'false')
    await objectRow(page, 'co-1').getByRole('link', { name: /Смета по объекту/ }).click()
    await table(page).waitFor({ timeout: WAIT })
    await head(page).getByRole('link', { name: 'Договоры' }).click()
    await objectRow(page, 'co-1').waitFor({ timeout: WAIT })
    assert.equal(await fold.getAttribute('aria-expanded'), 'false')
    assert.equal(await sorted.count(), 1)
    await done()
  })

  it('реестр: разные валюты общим итогом не складываются; чтение — с ходом и «Повторить»', async () => {
    const extra = { contracts: [contract('c-usd', { contract_number: 'ДП-160', currency: 'USD', work_name: 'Поставка в валюте', psdc_applied_id: 'p-usd' })],
      // Раздел «Кровля» есть и у рублёвого договора объекта, «Пусконаладка» — только у валютного.
      psdc: { 'p-usd': { vat: '22', included: true, rows: [
        { kind: 'section', id: 'u-s1', number: '1', name: 'Кровля', parent: null },
        { kind: 'work', id: 'u-1', number: '1.1', name: 'Монтаж', unit: 'шт', volume: '1', matPrice: 0, workPrice: 60, parent: 'u-s1' },
        { kind: 'section', id: 'u-s2', number: '2', name: 'Пусконаладка', parent: null },
        { kind: 'work', id: 'u-2', number: '2.1', name: 'Запуск', unit: 'шт', volume: '1', matPrice: 0, workPrice: 40, parent: 'u-s2' },
      ] } } }
    const { page, done } = await open('', { extra, init: () => { window.__fakeErrors = { contracts: { message: 'сбой стенда' } } } })
    const alert = page.getByRole('alert')
    await alert.waitFor({ timeout: WAIT })
    await has(alert, 'Не удалось загрузить договоры: сбой стенда')
    await page.evaluate(() => { window.__fakeErrors = {} })
    await alert.getByRole('button', { name: 'Повторить' }).click()
    await row(page, 'c-usd').waitFor({ timeout: WAIT })
    await has(row(page, 'c-usd'), '100,00 $')
    await has(objectRow(page, 'co-2'), 'Договоры в разных валютах')
    await hasNot(page.locator('.ccn-grid thead'), '₽')
    await objectRow(page, 'co-2').getByRole('link', { name: /Смета по объекту/ }).click()
    await table(page).waitFor({ timeout: WAIT })
    await has(head(page), 'Цена по ПДЦ Договоры в разных валютах')

    // Общего итога нет, поэтому у каждой суммы названы режим НДС и валюта её договора — словами выгрузки.
    const band = page.locator('.bid-vs-wrap')
    const docs = page.locator('.vor-grid tbody tr.bid-kp-doc')
    await has(docs.filter({ hasText: 'ДП-103' }), 'цены без НДС, ₽')
    await has(docs.filter({ hasText: 'ДП-104' }), 'цены с НДС, ₽')
    await has(docs.filter({ hasText: 'ДП-160' }), '№ ДП-160. Поставка в валюте · цены с НДС, $')
    await has(band, '№ ДП-103 · без НДС, ₽. Устройство кровли')
    await has(band, '№ ДП-160 · с НДС, $. Поставка в валюте')
    // Без общей валюты подписи общей строки — без запятой в конце.
    const bareComma = /(Материалы|Работы),(?! [₽$])/
    await has(band, 'Все договоры 3 Материалы — Работы — Итого без НДС —')
    assert.doesNotMatch(await text(band), bareComma)

    await screenTab(page, 'sections').click()
    const mixed = sectionRow(page, 'Кровля')
    await mixed.waitFor({ timeout: WAIT })
    await hasNot(mixed, '·')
    assert.equal(await mixed.locator('[title="Договоры в разных валютах"]', { hasText: '—' }).count(), 3, 'материалы, работы и итого раздела')
    await has(sectionRow(page, 'Пусконаладка'), 'Пусконаладка · цены с НДС, $')
    await has(sectionRow(page, 'Отделка'), 'Отделка · цены с НДС, ₽')
    await mixed.getByRole('button').click()
    await has(page.locator('.vor-grid tbody tr.vor-pos', { hasText: 'Монтаж' }).filter({ hasText: 'ДП-160' }), 'ДП-160 с НДС, $')
    await has(page.locator('.vor-grid tbody tr.vor-pos', { hasText: 'ДП-103' }).first(), 'ДП-103 без НДС, ₽')

    await page.setViewportSize({ width: 390, height: 844 })
    const phone = page.locator('.vor-phone')
    await phone.waitFor({ timeout: WAIT })
    await has(phone, 'Пусконаладка · цены с НДС, $')
    await phone.locator('.vor-row-main', { hasText: 'Монтаж' }).click()
    await has(phone.locator('.vor-details').first(), 'ДП-160 с НДС, $')
    await screenTab(page, 'contracts').click()
    await has(phone, '№ ДП-160. Поставка в валюте · цены с НДС, $')
    await page.getByRole('button', { name: /Выбрать часть/ }).click()
    await has(band, '№ ДП-160 · с НДС, $. Поставка в валюте')
    assert.doesNotMatch(await text(band), bareComma)
    await done()
  })

  it('смета по объекту: при одном режиме НДС и разных валютах у договоров названы и режим, и валюта', async () => {
    const part = (id) => ({ vat: '22', included: true, rows: [{ kind: 'work', id, number: '1', name: 'Монтаж', unit: 'шт', volume: '1', matPrice: 0, workPrice: 100 }] })
    const { page, done } = await open('&object=co-7', { extra: {
      objects: [{ id: 'co-7', name: 'Две валюты', address: 'Москва, ул. Пробная, 7' }],
      contracts: [['c-rub', 'ДП-171', 'RUB'], ['c-eur', 'ДП-172', 'EUR']].map(([id, contract_number, currency]) => (
        contract(id, { object_id: 'co-7', contract_number, currency, work_name: 'Поставка', psdc_applied_id: `p-${id}` }))),
      psdc: { 'p-c-rub': part('r-1'), 'p-c-eur': part('e-1') },
    } })
    const docs = page.locator('.vor-grid tbody tr.bid-kp-doc')
    await docs.first().waitFor({ timeout: WAIT })
    await has(docs.filter({ hasText: 'ДП-171' }), '· цены с НДС, ₽')
    await has(docs.filter({ hasText: 'ДП-172' }), '· цены с НДС, €')
    await has(page.locator('.bid-vs-wrap'), '№ ДП-172 · с НДС, €. Поставка')
    await done()
  })

  it('смета по объекту: раздел из договоров обоих режимов НДС назван «суммы без НДС», суммы прежние', async () => {
    const part = (id, work) => ({ vat: '22', included: work, rows: [
      { kind: 'section', id: `${id}-s`, number: '1', name: 'Общий раздел', parent: null },
      { kind: 'work', id, number: '1.1', name: 'Монтаж', unit: 'шт', volume: '1', matPrice: 0, workPrice: 100, parent: `${id}-s` },
    ] })
    const { page, done } = await open('&object=co-8&view=sections', { extra: {
      objects: [{ id: 'co-8', name: 'Два режима', address: 'Москва, ул. Пробная, 8' }],
      contracts: [['c-in', 'ДП-181', true], ['c-out', 'ДП-182', false]].map(([id, contract_number, amount_includes_vat]) => (
        contract(id, { object_id: 'co-8', contract_number, amount_includes_vat, work_name: 'Поставка', psdc_applied_id: `p-${id}` }))),
      psdc: { 'p-c-in': part('in-1', true), 'p-c-out': part('out-1', false) },
    } })
    await sectionRow(page, 'Общий раздел').waitFor({ timeout: WAIT })
    await has(sectionRow(page, 'Общий раздел'), 'Общий раздел · суммы без НДС')
    await has(sectionRow(page, 'Общий раздел'), '181,97')
    await done()
  })

  // ── Адрес ─────────────────────────────────────────────────────────────────

  it('прямая ссылка и обновление страницы открывают тот же экран; переходы между договором, сметой и реестром', async () => {
    const { page, done } = await open('&contract=c-mono&view=docs')
    await block(page, 'docs-contract').waitFor({ timeout: WAIT })
    assert.equal(await screenTab(page, 'docs').getAttribute('aria-selected'), 'true')
    await page.reload()
    await block(page, 'docs-contract').waitFor({ timeout: WAIT })
    assert.equal(await screenTab(page, 'docs').getAttribute('aria-selected'), 'true')
    await page.getByRole('link', { name: 'Смета по объекту' }).click()
    await page.locator('.vor-grid tr.bid-kp-doc').first().waitFor({ timeout: WAIT })
    await page.locator('.vor-grid tr.bid-kp-doc', { hasText: 'ДП-102' }).getByRole('link', { name: 'К договору' }).click()
    await has(head(page), '№ ДП-102')
    await head(page).getByRole('link', { name: 'Договоры' }).click()
    await row(page, 'c-mono').waitFor({ timeout: WAIT })
    await row(page, 'c-roof').getByRole('link', { name: /Перейти к договору/ }).click()
    await has(head(page), '№ ДП-103')
    await done()
    const sections = await open('&object=co-1&view=sections')
    await table(sections.page).waitFor({ timeout: WAIT })
    assert.equal(await screenTab(sections.page, 'sections').getAttribute('aria-selected'), 'true')
    await sections.done()
  })

  it('чужой, скрытый и неизвестный договор — «Договор недоступен», но только после чтения договоров', async () => {
    for (const id of ['c-beta', 'c-new', 'c-deleted', 'нет-такого']) {
      const { page, done } = await open(`&contract=${id}`)
      const gone = page.locator('.ccn-unavailable')
      await gone.waitFor({ timeout: WAIT })
      await has(gone, 'Договор недоступен')
      await gone.getByRole('link', { name: 'К списку договоров' }).click()
      await row(page, 'c-mono').waitFor({ timeout: WAIT })
      await done()
    }
    const held = await open('&contract=нет-такого', {
      init: () => {
        const wait = new Promise((resolve) => { window.__release = resolve })
        window.__fakeHold = ({ table }) => (table === 'contracts' ? { wait } : null)
      },
    })
    await held.page.getByText('Загружаем договоры…').waitFor({ timeout: WAIT })
    assert.equal(await held.page.locator('.ccn-unavailable').count(), 0)
    await held.page.evaluate(() => window.__release())
    await held.page.locator('.ccn-unavailable').waitFor({ timeout: WAIT })
    await held.done()
    const object = await open('&object=нет-такого')
    await has(object.page.locator('.ccn-unavailable'), 'Смета по объекту недоступна')
    await object.done()
  })

  // ── Договор и ПДЦ ─────────────────────────────────────────────────────────

  it('договор: шапка, дополнительные соглашения по номерам, вложенные разделы входят в итог один раз', async () => {
    const extra = { contracts: ['10', '9'].map((number) => ({ id: `c-bare-ds${number}`, record_type: 'ds_vor', parent_contract_id: 'c-bare', root_contract_id: 'c-bare',
      status: 'completed', display_id: 170 + Number(number), counterparty_id: 'cp-alpha', contract_number: number, contract_date: '2026-02-01' })) }
    const { page, done } = await open('&contract=c-mono', { extra })
    await table(page).waitFor({ timeout: WAIT })
    for (const part of ['№ ДП-101', 'Заключён', 'ЖК «Лесной квартал»', 'Монолитные работы, корпус 1', 'от 16.02.2026, ДС № 1, ДС № 2, ДС № 3',
      '01.03.2026 – 31.12.2026', 'Цена по ПДЦ 2 122 214,11 ₽ с НДС', 'Предъявлено 0 %', 'Инженерова Анна Петровна +7 900 000-00-01',
      'ДС № 3 на подписании — в суммы не входит.']) await has(head(page), part)
    await hasNot(head(page), 'ПДЦ неполная')
    for (const [key, part] of [['pdc', '6 позиций'], ['materials', '4, из них ДМ 1'], ['requests', 'заявок нет'], ['acts', 'актов нет'], ['docs', '2 файла']]) {
      await has(screenTab(page, key), part)
    }
    await has(sectionRow(page, 'Фундаменты и стены'), '1 730 850,00')
    await has(sectionRow(page, 'Фундаментная плита'), '1 590 850,00')
    await has(sectionRow(page, 'Стены подвала'), '260 500,00')
    await has(sectionRow(page, 'Дополнительные работы'), '130 864,11')
    const lines = await foot(page)
    assert.ok(lines[0].startsWith('ИТОГО с НДС 2 122 214,11'), lines[0])
    assert.ok(lines[1].startsWith('Без НДС; НДС 22 % — '), lines[1])
    await done()
    const bare = await open('&contract=c-bare', { extra })
    await head(bare.page).waitFor({ timeout: WAIT })
    for (const part of ['Без номера', 'без даты, ДС № 9, ДС № 10', 'Сумма договора 500 000,00 ₽']) await has(head(bare.page), part)
    for (const key of ['materials', 'requests', 'acts']) assert.equal(await screenTab(bare.page, key).isDisabled(), true, key)
    await has(bare.page.locator('.tsc-panel'), 'ПДЦ по договору ещё не загружена.')
    await bare.done()
  })

  it('договор: режим НДС в заголовках и итогах; «ПДЦ неполная» в шапке', async () => {
    const cases = [
      ['c-facade', 'без НДС', ['ИТОГО без НДС 5 640 000,00', 'Всего с НДС 22 %, в том числе НДС 1 240 800,00 6 880 800,00']],
      ['c-roof', 'без НДС', ['ИТОГО без НДС 282 500,00']],
      ['c-sign', 'с НДС', ['ИТОГО с НДС 1 050 000,00', 'Без НДС; НДС: ставка не указана —']],
    ]
    for (const [id, mode, expected] of cases) {
      const { page, done } = await open(`&contract=${id}`)
      await table(page).waitFor({ timeout: WAIT })
      await has(page.locator('.vor-grid thead'), `Цена за единицу ${mode}, ₽`)
      await has(page.locator('.vor-grid thead'), `Общая стоимость ${mode}, ₽`)
      const lines = await foot(page)
      assert.equal(lines.length, expected.length, `${id}: ${lines.join(' / ')}`)
      expected.forEach((start, i) => assert.ok(lines[i].startsWith(start), `${id}: ${lines[i]}`))
      if (id === 'c-facade') await has(head(page), 'ПДЦ неполная: ДС № 1 изменило цену, ПДЦ ещё не обновлена.')
      await done()
    }
  })

  it('ПДЦ: уровни, части состава, поиск и «Изменено ДС»', async () => {
    const { page, done } = await open('&contract=c-mono')
    await table(page).waitFor({ timeout: WAIT })
    const level = (name) => page.getByRole('tab', { name, exact: true }).click()
    await level('Разделы')
    assert.deepEqual(await positions(page), [])
    await level('С материалами')
    await has(table(page), 'Бетон В25 W6')
    await level('Позиции')
    await hasNot(table(page), 'Бетон В25 W6')
    assert.equal((await positions(page)).length, 6)
    const filter = page.locator('label.bid-chip', { hasText: 'Изменено ДС' })
    await has(filter, '2')
    await filter.click()
    assert.deepEqual(await positions(page), ['Устройство фундаментной плиты ДС № 1', 'Устройство перемычек ДС № 1'])
    await filter.click()
    const search = page.getByRole('searchbox', { name: 'Работа, материал, №' })
    await search.fill('приямк')
    await page.waitForFunction(() => document.querySelectorAll('.vor-grid tbody tr.vor-pos').length === 1)
    // Поиск находит позицию и по материалу — и тогда показывает его строку.
    await search.fill('арматура')
    await page.locator('.vor-grid tbody', { hasText: 'Арматура А500С' }).waitFor()
    assert.deepEqual(await positions(page), ['Армирование плиты', 'Арматура А500С d12'])
    await search.fill('такого нет')
    await page.getByText('Нет позиций по запросу').waitFor()
    await search.fill('')
    await page.getByText('ДС № 2, дополнительные работы', { exact: true }).first().click()
    await page.waitForFunction(() => document.querySelectorAll('.vor-grid tbody tr.vor-pos').length === 1)
    assert.ok((await foot(page))[0].startsWith('ИТОГО с НДС 130 864,11'))
    const file = await download(page, () => page.getByRole('button', { name: 'Скачать ПДЦ' }).click())
    assert.match(file.name, /\.xlsx$/)
    const book = await JSZip.loadAsync(file.bytes)
    const cells = (await Promise.all(Object.keys(book.files).filter((name) => name.endsWith('.xml')).map((name) => book.file(name).async('string')))).join('')
    assert.ok(cells.includes('Устройство приямка'), 'выбранная часть в файле')
    assert.ok(!cells.includes('Армирование плиты'), 'невыбранной части в файле нет')
    await done()
  })

  it('договор: шапка видна до ПДЦ; ошибка ПДЦ не мешает «Документам», «Повторить» читает заново', async () => {
    const { page, done } = await open()
    await row(page, 'c-mono').waitFor({ timeout: WAIT })
    await page.evaluate(() => {
      const real = window.__fakeRpc.psdc_get_rows
      window.__held = []
      window.__fakeRpc.psdc_get_rows = (args) => (window.__rowsOk ? real(args) : new Promise((resolve) => window.__held.push(resolve)))
    })
    await row(page, 'c-mono').getByRole('link', { name: /Перейти к договору/ }).click()
    await page.getByText('Загружаем ПДЦ…').waitFor({ timeout: WAIT })
    await has(head(page), 'Цена по ПДЦ 2 122 214,11 ₽ с НДС')
    await has(screenTab(page, 'pdc'), 'загружается…')
    await page.evaluate(() => window.__held.splice(0).forEach((resolve) => resolve({ data: null, error: { message: 'сбой стенда' } })))
    const alert = page.getByRole('alert')
    await alert.waitFor({ timeout: WAIT })
    await has(alert, 'Не удалось загрузить ПДЦ: сбой стенда')
    await screenTab(page, 'docs').click()
    await has(block(page, 'docs-contract'), 'Договор подряда ДП-101.pdf')
    await screenTab(page, 'pdc').click()
    await page.evaluate(() => { window.__rowsOk = true })
    await alert.getByRole('button', { name: 'Повторить' }).click()
    await table(page).waitFor({ timeout: WAIT })
    assert.equal((await positions(page)).length, 6)
    await done()
  })

  // ── Документы ─────────────────────────────────────────────────────────────

  it('«Документы»: блоки договора и ДС без шаблона согласования, файл и архив скачиваются; ошибка списка и «Повторить»', async () => {
    const { page, done } = await open('&contract=c-mono&view=docs', { init: () => { window.__fakeErrors = { s3_documents: { message: 'сбой стенда' } } } })
    const alert = page.getByRole('alert')
    await alert.waitFor({ timeout: WAIT })
    await has(alert, 'Не удалось загрузить список файлов: сбой стенда')
    await has(screenTab(page, 'docs'), 'не загрузились')
    await has(block(page, 'docs-acts'), 'в предъявленных актах файлов нет')
    await screenTab(page, 'pdc').click()
    await table(page).waitFor({ timeout: WAIT })
    await present(page, 'c-mono', { 'd1-m-1': '1' }, [['Скан.pdf', 'скан']])
    await screenTab(page, 'docs').click()
    await has(block(page, 'docs-acts'), 'Акт № 1 — Скан.pdf')
    // Файл акта есть, а списка файлов портала нет — архив был бы неполным, кнопки нет.
    assert.equal(await page.getByRole('button', { name: 'Скачать все документы' }).count(), 0)
    await page.evaluate(() => { window.__fakeErrors = {} })
    await alert.getByRole('button', { name: 'Повторить' }).click()
    await block(page, 'docs-contract').waitFor({ timeout: WAIT })
    await hasNot(page.locator('.ctp-blocks'), 'Шаблон для согласования')
    await has(block(page, 'docs-ds-c-mono-ds1'), 'ДС № 1 к ДП-101.pdf')
    for (const id of ['docs-ds-c-mono-ds2', 'docs-ds-c-mono-ds3']) await has(block(page, id), 'файлов нет')
    const one = await download(page, () => block(page, 'docs-contract').getByRole('button', { name: /Скачать/ }).click())
    assert.equal(one.name, 'Договор подряда ДП-101.pdf')
    assert.equal(one.bytes.toString(), '%PDF-1.4 doc-mono-1')
    const all = page.getByRole('button', { name: 'Скачать все документы' })
    const archive = await download(page, () => all.click())
    assert.equal(archive.name, 'Документы — договор № ДП-101.zip')
    const zip = await JSZip.loadAsync(archive.bytes)
    assert.deepEqual(Object.values(zip.files).filter((f) => !f.dir).map((f) => f.name).sort(),
      ['Акты КС/Акт № 1 — Скан.pdf', 'ДС № 1/ДС № 1 к ДП-101.pdf', 'Договор/Договор подряда ДП-101.pdf'])
    await has(page.locator('.ctp-zip-status'), 'Архив скачан: 3 файла')
    await page.evaluate(() => { delete window.__fakeFiles['contracts/c-mono-ds1/doc-mono-ds1'] })
    await download(page, () => all.click())
    await has(page.locator('.ctp-zip-status'), 'Архив неполный: не скачано 1 из 3')
    await done()
  })

  it('предъявленный акт: «Предъявлено», файлы в «Документах», работы выполнены — договор в «Завершённых»', async () => {
    const { page, done } = await open('&contract=c-facade')
    await table(page).waitFor({ timeout: WAIT })
    await present(page, 'c-facade', { 'f-1': '900', 'f-2': '900', 'f-3': '1' }, [['Скан КС-2.pdf', 'скан акта']])
    await head(page).getByText('100 %').waitFor({ timeout: WAIT })
    await has(head(page), 'Работы выполнены')
    await has(screenTab(page, 'acts'), '1 предъявлено')
    await has(screenTab(page, 'docs'), '2 файла')
    await screenTab(page, 'docs').click()
    await has(block(page, 'docs-acts'), 'Акт № 1 — Скан КС-2.pdf')
    const scan = await download(page, () => block(page, 'docs-acts').getByRole('button', { name: /Скачать/ }).click())
    assert.equal(scan.bytes.toString(), 'скан акта')
    await head(page).getByRole('link', { name: 'Договоры' }).click()
    await page.getByRole('tab', { name: /Завершённые/ }).click()
    assert.deepEqual(await rowIds(page), ['c-facade'])
    for (const part of ['Работы выполнены', '100 %', '5 640 000,00']) await has(row(page, 'c-facade'), part)
    await page.getByRole('tab', { name: /Действующие/ }).click()
    assert.ok(!(await rowIds(page)).includes('c-facade'))
    await done()
  })

  // ── Смета по объекту ──────────────────────────────────────────────────────

  it('смета по объекту: после предъявленного акта «Остаток» в шапке — цена без предъявленного', async () => {
    const { page, done } = await open('&object=co-1')
    await table(page).waitFor({ timeout: WAIT })
    await has(head(page), 'Остаток 7 379 519,76 ₽')
    await present(page, 'c-mono', { 'd1-m-1': '10' })
    for (const part of ['Цена по ПДЦ 7 379 519,76 ₽ без НДС', 'Предъявлено 79 508,20 ₽', 'Остаток 7 300 011,56 ₽']) await has(head(page), part)
    await done()
  })

  it('смета по объекту: итоги в разных режимах НДС, отбор и поиск, две вкладки, выгрузка', async () => {
    const { page, done } = await open('&object=co-1')
    const docs = page.locator('.vor-grid tbody tr.bid-kp-doc')
    await docs.first().waitFor({ timeout: WAIT })
    for (const part of ['Смета по объекту', 'ЖК «Лесной квартал»', 'Договоров 2', 'Цена по ПДЦ 7 379 519,76 ₽ без НДС', 'Остаток 7 379 519,76 ₽',
      'Материалы СУ-10 765 000,00 ₽ с НДС', '№ ДП-102, ПДЦ неполная: ДС № 1 изменило цену']) await has(head(page), part)
    await hasNot(head(page), 'неполный')
    await has(docs.nth(0), '№ ДП-101. Монолитные работы, корпус 1 · цены с НДС')
    await has(docs.nth(1), '· цены без НДС')
    const lines = await foot(page)
    assert.ok(lines[0].startsWith('ИТОГО без НДС') && lines[0].includes('7 379 519,76'), lines[0])
    assert.ok(lines[1].startsWith('Всего с НДС 22 %, в том числе НДС 1 623 494,35') && lines[1].includes('9 003 014,11'), lines[1])
    const search = page.getByRole('searchbox', { name: 'Работа, №, договор' })
    await search.fill('приямк')
    await page.waitForFunction(() => document.querySelectorAll('.vor-grid tbody tr.vor-pos').length === 1)
    await search.fill('')
    await page.locator('label.bid-chip', { hasText: 'Завершённые' }).click()
    await page.getByText('Нет позиций по запросу').waitFor()
    await page.locator('label.bid-chip', { hasText: 'Завершённые' }).click()
    await screenTab(page, 'sections').click()
    await sectionRow(page, 'Фасад').waitFor({ timeout: WAIT })
    assert.equal(await docs.count(), 0)
    await has(sectionRow(page, 'Фундаментная плита'), '1 590 850,00')
    await has(sectionRow(page, 'Фасад'), '5 640 000,00')
    // Режимы разные — у каждого раздела названы цены, как у договора; одна валюта — без символа.
    await page.setViewportSize({ width: 1440, height: 900 })
    await has(sectionRow(page, 'Фундаментная плита'), 'Фундаментная плита · цены с НДС')
    await has(sectionRow(page, 'Фасад'), 'Фасад · цены без НДС')
    await hasNot(sectionRow(page, 'Фасад'), '₽')
    await page.setViewportSize({ width: 390, height: 844 })
    const closed = (name) => page.locator('.vor-phone li.bid-kp-section', { hasText: name })
    await closed('Фасад').waitFor({ timeout: WAIT })
    await has(closed('Фундаментная плита'), 'Фундаментная плита · цены с НДС')
    await has(closed('Фасад'), 'Фасад · цены без НДС')
    await page.setViewportSize({ width: 1440, height: 900 })
    await sectionRow(page, 'Фасад').getByRole('button').click()
    await has(page.locator('.vor-grid tbody tr.vor-pos').first(), 'ДП-102 без НДС')
    const file = await download(page, () => page.getByRole('button', { name: 'Скачать смету' }).click())
    assert.match(file.name, /\.xlsx$/)
    await done()
  })

  it('часть в другой валюте: в реестре, шапке и ПДЦ не складывается и названа, её ведомость не читается', async () => {
    const part = (name, matPrice) => ({ vat: '22', included: true, rows: [
      { kind: 'section', id: `${name}-s`, number: '1', name: 'Раздел', parent: null },
      { kind: 'work', id: `${name}-1`, number: '1.1', name, unit: 'шт', volume: '1', matPrice, workPrice: 0, parent: `${name}-s` },
    ] })
    const { page, done } = await open('', { extra: {
      contracts: [
        contract('c-usd', { contract_number: 'ДП-160', work_name: 'Подъёмники', psdc_applied_id: 'p-rub' }),
        contract('c-usd-ds', { record_type: 'ds_extra', parent_contract_id: 'c-usd', root_contract_id: 'c-usd', display_id: 161, contract_number: '1',
          currency: 'USD', psdc_applied_id: 'p-usd' }),
      ],
      psdc: { 'p-rub': part('Монтаж подъёмника', 1000), 'p-usd': part('Импортная лебёдка', 100) },
    } })
    await page.evaluate(() => {
      const real = window.__fakeRpc.psdc_get_rows
      window.__asked = []
      window.__fakeRpc.psdc_get_rows = (args) => { window.__asked.push(args.p_psdc_id); return real(args) }
    })
    for (const expected of ['1 000,00 с НДС', 'ПДЦ неполная: ДС № 1']) await has(row(page, 'c-usd'), expected)
    await row(page, 'c-usd').getByRole('link', { name: /Перейти к договору/ }).click()
    await table(page).waitFor({ timeout: WAIT })
    await has(head(page), 'ДС № 1 — ПДЦ в другой валюте (USD), в суммы не входит.')
    await has(page.locator('.bid-vs-wrap'), 'в другой валюте (USD)')
    assert.deepEqual(await positions(page), ['Монтаж подъёмника'])
    assert.ok((await foot(page))[0].startsWith('ИТОГО с НДС 1 000,00'), (await foot(page)).join(' / '))
    assert.deepEqual(await page.evaluate(() => window.__asked), ['p-rub'])
    await done()
  })

  it('материалы СУ-10 в разных режимах НДС — «без НДС» в шапке и в своде; скачанная смета называет то, чего в ней нет', async () => {
    const { page, done } = await open('&object=co-1', { extra: DM_EXTRA })
    await page.locator('.vor-grid tbody tr.bid-kp-doc').first().waitFor({ timeout: WAIT })
    // 765 000,00 с НДС — это 627 049,18 без него; ещё 100 000,00 и 800 000,00 без НДС.
    await has(head(page), 'Материалы СУ-10 1 527 049,18 ₽ без НДС')
    const titles = async () => {
      const file = await download(page, () => page.getByRole('button', { name: 'Скачать смету' }).click())
      const book = XLSX.read(file.bytes, { type: 'buffer' })
      return XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1, defval: '' }).map((cells) => cells.filter(Boolean).join(' | '))
    }
    const whole = await titles()
    assert.ok(whole.includes('№ ДП-151 | ПДЦ не загружена'), whole.join('\n'))
    assert.equal(whole.some((line) => line.startsWith('Отбор')), false)
    await page.locator('label.bid-chip', { hasText: 'Действующие' }).click()
    const active = await titles()
    assert.ok(active.includes('Отбор: действующие договоры'), active.slice(0, 6).join('\n'))
    assert.equal(active.some((line) => line.includes('ДП-151')), false)

    await page.goto(page.url().replace(encodeURIComponent('&object=co-1'), encodeURIComponent('&contract=c-mono&view=materials')))
    await table(page).waitFor({ timeout: WAIT })
    await page.getByRole('tab', { name: 'Свод по материалам' }).click()
    await page.locator('label.bid-chip', { hasText: 'Все договоры объекта' }).click()
    const tip = page.locator('.vor-grid tbody tr.vor-pos', { hasText: 'Блок газобетонный D500' }).locator('.bid-muted-cell')
    await page.waitForFunction(() => document.querySelector('.vor-grid tbody .bid-muted-cell[title*="без НДС"]'), null, { timeout: WAIT })
    assert.match(plain(await tip.getAttribute('title')), /^727 049,18 ₽ без НДС — поставка СУ-10/)
    await page.locator('label.bid-chip', { hasText: 'Давальческие' }).click()
    const order = (await positions(page)).map((name) => name.replace(/ ДМ.*$/, ''))
    assert.deepEqual(order, ['Утеплитель каменная вата', 'Блок газобетонный D500'])
    await done()
  })

  it('смета по объекту: у выбранного договора без прочитанной ПДЦ названо, что с ней', async () => {
    const { page, done } = await open('', { extra: DM_EXTRA })
    await objectRow(page, 'co-1').waitFor({ timeout: WAIT })
    await page.evaluate(() => {
      const real = window.__fakeRpc.psdc_get_rows
      window.__held = []
      window.__fakeRpc.psdc_get_rows = (args) => (args.p_psdc_id === 'p-facade' && !window.__rowsOk
        ? new Promise((resolve) => window.__held.push(resolve))
        : real(args))
    })
    await objectRow(page, 'co-1').getByRole('link', { name: /Смета по объекту/ }).click()
    await page.locator('.vor-grid tbody tr.bid-kp-doc').first().waitFor({ timeout: WAIT })
    const band = page.locator('.bid-vs-wrap')
    const area = page.locator('.bid-ws')
    await band.getByText('ДП-102').click()
    await has(area, 'Загружаем ПДЦ…')
    await hasNot(area, 'Нет позиций по запросу')
    await page.evaluate(() => window.__held.splice(0).forEach((resolve) => resolve({ data: null, error: { message: 'сбой стенда' } })))
    const failed = area.locator('.ccn-load-error')
    await has(failed, 'ПДЦ не загрузилась.')
    await hasNot(area, 'Нет позиций по запросу')
    await band.getByText('ДП-151').click()
    await has(area, 'У договора нет ПДЦ.')
    await hasNot(area, 'Нет позиций по запросу')
    await band.getByText('ДП-102').click()
    await page.evaluate(() => { window.__rowsOk = true })
    await failed.getByRole('button', { name: 'Повторить' }).click()
    await table(page).waitFor({ timeout: WAIT })
    await done()
  })

  it('смета по объекту: пока договор не загружен, итог неполный, смету не скачать; после «Повторить» — полный', async () => {
    const { page, done } = await open()
    await objectRow(page, 'co-1').waitFor({ timeout: WAIT })
    await page.evaluate(() => {
      const real = window.__fakeRpc.psdc_get_rows
      window.__held = []
      window.__fakeRpc.psdc_get_rows = (args) => (args.p_psdc_id === 'p-facade' && !window.__rowsOk
        ? new Promise((resolve) => window.__held.push(resolve))
        : real(args))
    })
    await objectRow(page, 'co-1').getByRole('link', { name: /Смета по объекту/ }).click()
    await table(page).waitFor({ timeout: WAIT })
    const save = page.getByRole('button', { name: 'Скачать смету' })
    await has(head(page), 'Итог неполный. Загружаются договоры: № ДП-102.')
    assert.equal(await save.isDisabled(), true)
    await page.evaluate(() => window.__held.splice(0).forEach((resolve) => resolve({ data: null, error: { message: 'сбой стенда' } })))
    const alert = page.getByRole('alert')
    await alert.waitFor({ timeout: WAIT })
    await has(alert, 'Итог неполный. Не загрузилась ПДЦ договоров: № ДП-102.')
    await has(head(page), 'Цена по ПДЦ (итог неполный) 2 122 214,11 ₽')
    await has(page.locator('.bid-vs-wrap'), 'Все договоры · итог неполный')
    await has(page.locator('.bid-vs-wrap'), 'не загрузился')
    assert.equal(await save.isDisabled(), true)
    await page.evaluate(() => { window.__rowsOk = true })
    await alert.getByRole('button', { name: 'Повторить' }).click()
    await page.locator('.vor-grid tbody tr.bid-kp-doc', { hasText: 'ДП-102' }).waitFor({ timeout: WAIT })
    await has(head(page), 'Цена по ПДЦ 7 379 519,76 ₽ без НДС')
    await hasNot(head(page), 'Итог неполный')
    assert.equal(await save.isDisabled(), false)
    await done()
  })

  // ── Телефон и большая ведомость ───────────────────────────────────────────

  it('390 px: почему вкладка договора без ПДЦ закрыта, видно по касанию', async () => {
    const { page, done } = await open('&contract=c-bare', { viewport: { width: 390, height: 844 } })
    const reason = page.locator('.tsc-panel .ctp-note', { hasText: 'Откроется, когда СУ-10 загрузит ПДЦ договора.' })
    await screenTab(page, 'pdc').waitFor({ timeout: WAIT })
    assert.equal(await reason.count(), 0)
    for (const key of ['materials', 'requests', 'acts']) {
      // aria-disabled: обычный click ждал бы доступности.
      await screenTab(page, key).click({ force: true })
      await reason.waitFor({ timeout: WAIT })
      assert.equal(await screenTab(page, 'pdc').getAttribute('aria-selected'), 'true', key)
      await screenTab(page, 'docs').click()
      await block(page, 'docs-contract').or(page.locator('[data-block="docs-acts"]')).first().waitFor({ timeout: WAIT })
      assert.equal(await reason.count(), 0, key)
      await screenTab(page, 'pdc').click()
    }
    await done()
  })

  it('предельные числа: в одну строку и целиком на 1440, 1280 и 390 px; с обычными колонки прежней ширины', async () => {
    const widths = (page) => page.locator('.vor-grid col').evaluateAll((list) => list.map((el) => el.style.width).join(' '))
    const usual = await open('&contract=c-mono')
    await table(usual.page).waitFor({ timeout: WAIT })
    assert.equal(await widths(usual.page), '4rem  3.5rem 5.25rem 4.75rem 6.25rem 6rem 6.5rem 7.75rem 5.75rem')
    await screenTab(usual.page, 'acts').click()
    await usual.page.getByRole('button', { name: 'Новый акт', exact: true }).click()
    await table(usual.page).waitFor({ timeout: WAIT })
    const draft = '4rem  3.5rem 5.5rem 6.25rem 7rem 5.75rem 6.5rem 7.75rem'
    assert.equal(await widths(usual.page), draft)
    const entry = usual.page.locator('.ccn-qty').first()
    await entry.fill('12,5')
    assert.equal(await widths(usual.page), draft, 'обычное количество колонки не двигает')
    await entry.fill('999999999,12345')
    const wide = await widths(usual.page)
    assert.notEqual(wide, draft)
    await entry.fill('1')
    assert.equal(await widths(usual.page), wide, 'пока акт открыт, колонки назад не сужаются')
    await usual.done()

    for (const width of [1440, 1280, 390]) {
      const viewport = { width, height: 900 }
      const check = async (page, what) => assert.deepEqual(await broken(page), [], `${width} px, ${what}`)
      const registry = await open('', { extra: LONG, viewport })
      await row(registry.page, 'c-long').waitFor({ timeout: WAIT })
      await check(registry.page, 'реестр')
      await registry.done()

      for (const place of ['&object=co-1', '&object=co-1&view=sections']) {
        const estimate = await open(place, { extra: LONG, viewport })
        await estimate.page.locator('.vor-table').waitFor({ timeout: WAIT })
        await check(estimate.page, place)
        await estimate.done()
      }

      const { page, done } = await open('&contract=c-long', { extra: LONG, viewport })
      await page.locator('.vor-table').waitFor({ timeout: WAIT })
      // Номер договора без пробелов не выходит за шапку.
      assert.ok(await page.evaluate(() => document.querySelector('.tsc-crumb-cur').getBoundingClientRect().right
        <= document.querySelector('.tsc-head').getBoundingClientRect().right), `${width} px: номер договора за краем`)
      await check(page, 'ПДЦ')
      await page.getByRole('tab', { name: 'С материалами' }).click()
      await check(page, 'ПДЦ с материалами')
      await screenTab(page, 'materials').click()
      await page.locator('.vor-table').waitFor({ timeout: WAIT })
      await check(page, 'материалы')
      await page.getByRole('tab', { name: 'Свод по материалам' }).click()
      await check(page, 'свод материалов')
      for (const [key, create] of [['requests', 'Новая заявка'], ['acts', 'Новый акт']]) {
        await screenTab(page, key).click()
        await page.getByRole('button', { name: create, exact: true }).click()
        await page.locator('.ccn-qty').first().fill('1234567,12345')
        await page.locator('.ccn-qty').nth(1).fill('0,12345')
        await check(page, key)
        // Набранное сверх ПДЦ длиннее всего в договоре — и само, и остаток, и сумма: поле и колонки растут под него.
        await page.locator('.ccn-qty').first().fill('999999999,12345')
        await check(page, `${key}: сверх ПДЦ`)
        await page.locator('.ccn-qty').first().fill('1234567,12345')
      }
      if (width === 1280) {
        await page.getByRole('button', { name: 'Сформировать КС-2 и КС-3', exact: true }).click()
        await page.getByLabel('Подписанные сканы КС-2 и КС-3').first().setInputFiles({ name: 'Скан.pdf', mimeType: 'application/pdf', buffer: Buffer.from('скан') })
        await page.getByRole('button', { name: 'Предъявить', exact: true }).click()
        await page.getByRole('dialog').getByRole('button', { name: 'Предъявить', exact: true }).click()
        await page.locator('.ccn-ks3').waitFor({ timeout: WAIT })
        await check(page, 'предъявленный акт и КС-3')
        await page.locator('a.ccn-back').click()
        await page.locator('.ccn-list tbody tr[data-act]').waitFor({ timeout: WAIT })
        await check(page, 'список актов')
      }
      await done()
    }
  })

  it('390 px: страница не прокручивается вбок, таблицы — карточками', async () => {
    const viewport = { width: 390, height: 844 }
    const places = [
      ['', '.ccn-grid tbody tr[data-contract]'],
      ['&contract=c-mono', '.vor-phone'],
      ['&contract=c-mono&view=docs', '[data-block="docs-contract"]'],
      ['&object=co-1', '.vor-phone'],
      ['&object=co-1&view=sections', '.vor-phone'],
    ]
    for (const [place, ready] of places) {
      const { page, done } = await open(place, { viewport })
      await page.locator(ready).first().waitFor({ timeout: WAIT })
      assert.ok(await sideways(page) <= 0, `${place || 'реестр'}: вбок ${await sideways(page)} px`)
      assert.deepEqual(await clipped(page, place ? '.ccn-screen *' : '.ccn-registry *'), [], place || 'реестр')
      assert.equal(await page.locator('.vor-grid').count(), 0, place)
      // Заголовков с валютой на телефоне нет: символ стоит у суммы в строке итога.
      if (ready === '.vor-phone') assert.match(plain(await page.locator('.bid-card-foot').innerText()), /\d,\d\d ₽$/, place)
      if (!place) assert.equal(await page.locator('.ccn-grid thead').isVisible(), false, 'заголовки таблицы на телефоне')
      await done()
    }
  })

  // Замер на стенде без задержки сети: открытие ~0,25 с, прокрутка и смена уровня ~0,1 с, знак поиска ~40 мс; пороги — с запасом
  // на загруженную машину.
  it('5000 строк: строки отрисованы окном, открытие, прокрутка, поиск и смена уровня без задержек', async () => {
    const { page, done } = await open('', { extra: bigExtra(5000) })
    const link = page.getByRole('link', { name: /Перейти к договору № ?ДП-150/ })
    await link.waitFor({ timeout: WAIT })
    const shown = (part) => page.locator('.vor-grid td', { hasText: part }).first().waitFor({ timeout: WAIT })
    const timed = async (name, limit, act, ready) => {
      const started = Date.now()
      await act()
      await ready()
      assert.ok(Date.now() - started < limit, `${name}: ${Date.now() - started} мс, порог ${limit}`)
    }
    await timed('открытие договора', 4000, () => link.click(), () => shown('Работа номер 1'))
    assert.ok(await page.locator('.vor-grid tbody tr').count() < 100, 'в разметке только окно строк')
    await timed('прокрутка в конец', 1500, () => page.locator('.vor-scroll').evaluate((el) => { el.scrollTop = el.scrollHeight }), () => shown('Работа номер 5000'))
    const search = page.getByRole('searchbox', { name: 'Работа, материал, №' })
    await search.click()
    for (const ch of 'номер 4999') await timed(`набор «${ch}»`, 1000, () => page.keyboard.type(ch), async () => {})
    await timed('результат поиска', 3000, async () => {}, () => page.waitForFunction(() => document.querySelectorAll('.vor-grid tbody tr.vor-pos').length === 1))
    await timed('сброс поиска', 2000, () => search.fill(''), () => shown('Работа номер 1'))
    await timed('«С материалами»', 2000, () => page.getByRole('tab', { name: 'С материалами' }).click(), () => shown('Материал 0'))
    await timed('«Разделы»', 2000, () => page.getByRole('tab', { name: 'Разделы' }).click(),
      () => page.waitForFunction(() => !document.querySelector('.vor-grid tr.vor-pos')))
    await done()
  })
})
