// «Администрирование» → «Обмен справочников»: вкладка, карточки четырёх справочников, правила и промт для GPT, выгрузка и шаблон,
// окно загрузки (разбор → итог → сопоставление → записать), журнал и отмена, прежний портал, телефон 390 px.
// Стенд — route=/admin&refExchange=1 (admin-stand.jsx, данные и «сервер» — ref-exchange-stand.js / ref-exchange-data.mjs, всё из памяти).
// Логику разбора и плана проверяют tests/admin/ref-exchange-*.test.mjs, запись и отмену — tests/db/ref-exchange-db.test.mjs;
// здесь — экран: что видит администратор, что уходит на сервер (p_rows по контракту) и как показаны ошибки и отказы.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as XLSX from 'xlsx'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import { REF_SCHEMAS, schemaOf } from '../../src/utils/refExchange/schemas.js'
import { buildGptPrompt } from '../../src/utils/refExchange/prompt.js'
import {
  CP, IMP, KP_RATES, OB, U,
} from './ui/ref-exchange-data.mjs'

const launch = browserLaunchOptions()
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
// Книга из скачанного файла (xlsx в Node читает буфер: файловый ввод-вывод библиотеке не подключён).
const readBook = async (download) => XLSX.read(fs.readFileSync(await download.path()))
const DESKTOP = { width: 1280, height: 900 }
const PHONE = { width: 390, height: 844 }

// Книга для загрузки: строки — по ключам столбцов справочника (порядок столбцов — как в шаблоне).
function book(kind, rows, { name = 'книга.xlsx', headers = null } = {}) {
  const schema = schemaOf(kind)
  const head = headers || schema.columns.map((c) => c.header)
  const body = rows.map((r) => schema.columns.map((c) => r[c.key] ?? ''))
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([head, ...body]), schema.sheetName)
  return { name, mimeType: XLSX_MIME, buffer: Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })) }
}

// Строки цен КП: новые (без кода), с неизвестным подрядчиком, обновление по коду, похожая на существующую.
const KP_NEW = {
  item_type: 'Материал', item_name: 'Плитка керамическая', unit: 'м2', price: '1 200,50', counterparty: 'ООО «Альфа-Снаб»', counterparty_inn: '5001000001',
  object: 'ЖК Берёзка 1', rate_date: '01.12.2026', doc: 'https://example.com/kp/777',
}
const KP_UNKNOWN = { item_type: 'Работа', item_name: 'Монтаж профиля', unit: 'м', price: 80, counterparty: 'ООО «Новый Поставщик»', rate_date: '02.12.2026' }
const KP_UPDATE = {
  code: U(102), item_type: 'Работа', item_name: 'Монтаж трубопровода', unit: 'м', price: 520, counterparty: 'ООО «Бета-Монтаж»', counterparty_inn: '5002000002',
  tender: '№ 2401', rate_date: '12.10.2026',
}
const KP_SIMILAR = {
  item_type: 'Материал', item_name: 'Труба стальная 57х3,5', unit: 'м', price: 1250.5, counterparty: 'ООО «Альфа-Снаб»', counterparty_inn: '5001000001',
  object: 'ЖК Берёзка 1', rate_date: '05.10.2026',
}

describe('«Обмен справочников» в администрировании', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  // Страница стенда; tab=false — не открывать вкладку. Ошибки консоли и страницы копятся в errors.
  async function open({ viewport = DESKTOP, query = '', tab = true, denied = false } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport, acceptDownloads: true })
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
    // Адрес значка сайта на стенде не отдаётся (404) — это не ошибка вкладки.
    page.on('console', (m) => { if (m.type() === 'error' && !/\/favicon\.ico$/.test(m.location().url)) errors.push(`console: ${m.text()}`) })
    await page.goto(`${stand.url}?route=/admin&latency=0&refExchange=1${query}`)
    await page.locator(denied ? '.admin-denied' : '.admin-tabs').waitFor({ timeout: 120000 })
    if (tab && !denied) {
      await page.getByRole('button', { name: 'Обмен справочников', exact: true }).click()
      await page.locator('[data-testid="rx-tab"]').waitFor()
    }
    return { page, errors, close: () => context.close().catch(() => {}) }
  }

  const card = (page, kind) => page.locator(`.rx-card[data-kind="${kind}"]`)
  const dialog = (page) => page.locator('.rx-dialog')
  const rowOf = (page, n) => dialog(page).locator(`tr[data-row="${n}"]`)
  const calls = (page) => page.evaluate(() => window.__rxCalls)

  // Открыть окно загрузки справочника и выбрать книгу; ждём итог разбора.
  async function upload(page, kind, file) {
    await card(page, kind).getByRole('button', { name: 'Загрузить…' }).click()
    await dialog(page).waitFor()
    await dialog(page).locator('input[type=file]').setInputFiles(file)
    await dialog(page).locator('[data-testid="rx-summary"], .rx-error[role=alert]').first().waitFor({ timeout: 60000 })
  }
  const saveButton = (page) => dialog(page).getByRole('button', { name: 'Записать', exact: true })
  const summaryOf = (page) => dialog(page).locator('[data-testid="rx-summary"]').innerText()
  // План догоняет флажки и выбор отложенно (useDeferredValue): итог и «Записать» обновляются чуть позже самого щелчка — ждём их.
  const waitSummary = async (page, expected) => {
    await page.waitForFunction((t) => document.querySelector('[data-testid="rx-summary"]')?.textContent === t, expected)
    assert.equal(await summaryOf(page), expected)
  }
  const waitSave = (page, enabled) => page.waitForFunction((on) => {
    const b = [...document.querySelectorAll('.rx-dialog-foot button')].find((x) => x.textContent.trim() === 'Записать')
    return !!b && b.disabled === !on
  }, enabled)

  // Страница не шире экрана, внутри окна и блоков прокрутки нет горизонтального переполнения.
  const overflow = (page) => page.evaluate(() => {
    const doc = document.documentElement
    const bad = (sel) => [...document.querySelectorAll(sel)].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className || el.tagName)
    return {
      page: doc.scrollWidth - window.innerWidth,
      blocks: bad('.rx-tab, .rx-card, .rx-journal, .rx-table-wrap, .rx-dialog, .rx-dialog-body'),
    }
  })

  describe('вкладка и карточки', () => {
    it('администратору вкладка «Обмен справочников» видна после «Права доступа»; без прав администратора её нет', async () => {
      const { page, errors, close } = await open({ tab: false })
      try {
        const labels = await page.locator('.admin-tab').allInnerTexts()
        assert.ok(labels.includes('Обмен справочников'), labels.join(' | '))
        assert.equal(labels.indexOf('Обмен справочников'), labels.indexOf('Права доступа') + 1, 'вкладка — сразу после «Прав доступа»')
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
      // Сотрудник без роли администратора: страница «Администрирование» ему закрыта целиком — ни вкладок, ни вкладки обмена.
      const other = await open({ denied: true, query: '&asRole=engineer' })
      try {
        assert.match(await other.page.locator('.admin-denied').innerText(), /Доступ запрещён/)
        assert.equal(await other.page.locator('.admin-tab').count(), 0)
        assert.equal(await other.page.getByText('Обмен справочников').count(), 0)
        assert.equal(await other.page.locator('[data-testid="rx-tab"]').count(), 0)
      } finally {
        await other.close()
      }
    })

    it('четыре карточки с числом записей и кнопками; «Загрузить…» доступна, плашки «прежний портал» нет', async () => {
      const { page, errors, close } = await open()
      try {
        const titles = await page.locator('.rx-card-title').allInnerTexts()
        assert.deepEqual(titles, Object.values(REF_SCHEMAS).map((s) => s.title))
        // Записей для обмена: цены КП — 2, СУ-10 — только загруженные из файла (1 из 2), контрагенты — без удалённого (2 из 3), объекты — 2.
        await page.waitForFunction(() => document.querySelectorAll('.rx-card-count').length === 4
          && ![...document.querySelectorAll('.rx-card-count')].some((e) => e.textContent.includes('—')))
        const counts = await page.locator('.rx-card-count').allInnerTexts()
        assert.deepEqual(counts, ['записей для обмена: 2', 'записей для обмена: 1', 'записей для обмена: 2', 'записей для обмена: 2'])
        for (const kind of Object.keys(REF_SCHEMAS)) {
          const c = card(page, kind)
          for (const name of ['Выгрузить', 'Шаблон', 'Загрузить…', 'Правила и промт']) assert.equal(await c.getByRole('button', { name }).count(), 1, `${kind}: ${name}`)
          assert.equal(await c.getByRole('button', { name: 'Загрузить…' }).isDisabled(), false)
        }
        assert.equal(await page.locator('[data-testid="rx-legacy"]').count(), 0)
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })

    it('«Правила и промт»: раскрывается, правила и промт — из одной схемы, «Копировать» кладёт промт в буфер, портал в GPT ничего не отправляет', async () => {
      const { page, errors, close } = await open()
      try {
        const c = card(page, 'kp_rates')
        const toggle = c.getByRole('button', { name: 'Правила и промт' })
        assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
        assert.equal(await page.locator('[data-testid="rx-rules-kp_rates"]').count(), 0)
        await toggle.click()
        const pane = page.locator('[data-testid="rx-rules-kp_rates"]')
        await pane.waitFor()
        assert.equal(await c.getByRole('button', { name: 'Скрыть правила и промт' }).getAttribute('aria-expanded'), 'true')
        const prompt = buildGptPrompt('kp_rates')
        assert.equal(await page.locator('[data-testid="rx-prompt-kp_rates"]').textContent(), prompt)
        const text = await pane.innerText()
        assert.match(text, /Правила файла/)
        assert.match(text, /Код записи/)
        assert.match(text, /Портал ничего не отправляет в GPT: промт копируете вы/)
        // В промте нет данных портала (подрядчиков, объектов, тендеров).
        for (const real of ['Альфа-Снаб', 'Бета-Монтаж', 'Берёзка', '2401']) assert.ok(!prompt.includes(real), real)
        await pane.getByRole('button', { name: 'Копировать' }).click()
        await pane.getByText('Промт скопирован').waitFor()
        assert.equal(await page.evaluate(() => navigator.clipboard.readText()), prompt)
        // Другая карточка раскрывается независимо.
        await card(page, 'objects').getByRole('button', { name: 'Правила и промт' }).click()
        assert.equal(await page.locator('[data-testid^="rx-rules-"]').count(), 2)
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })
  })

  describe('выгрузка и шаблон', () => {
    it('«Выгрузить» — книга с листом данных и листом «Правила» (строки справочника, код записи первым); «Шаблон» — заголовки и примеры', async () => {
      const { page, errors, close } = await open()
      try {
        const [dl] = await Promise.all([page.waitForEvent('download'), card(page, 'kp_rates').getByRole('button', { name: 'Выгрузить' }).click()])
        assert.match(dl.suggestedFilename(), /^Цены КП подрядчиков — выгрузка \d{4}-\d{2}-\d{2}\.xlsx$/)
        const wb = (await readBook(dl))
        assert.deepEqual(wb.SheetNames, ['Цены КП подрядчиков', 'Правила'])
        const grid = XLSX.utils.sheet_to_json(wb.Sheets['Цены КП подрядчиков'], { header: 1 })
        assert.deepEqual(grid[0], schemaOf('kp_rates').columns.map((c) => c.header))
        assert.deepEqual(grid.slice(1).map((r) => r[0]).sort(), KP_RATES.map((r) => r.id).sort())
        assert.ok(XLSX.utils.sheet_to_json(wb.Sheets['Правила'], { header: 1 }).length > 10, 'лист «Правила» не пуст')

        const [tpl] = await Promise.all([page.waitForEvent('download'), card(page, 'objects').getByRole('button', { name: 'Шаблон' }).click()])
        assert.equal(tpl.suggestedFilename(), 'Объекты — шаблон.xlsx')
        const tb = (await readBook(tpl))
        assert.deepEqual(tb.SheetNames, ['Объекты', 'Правила'])
        assert.deepEqual(XLSX.utils.sheet_to_json(tb.Sheets['Объекты'], { header: 1 })[0], schemaOf('objects').columns.map((c) => c.header))
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })

    it('ячейка длиннее предела Excel: выгрузка не собирается, ошибка названа понятно (запись и сайт не падают)', async () => {
      const { page, errors, close } = await open()
      try {
        await page.evaluate(() => { window.__fakeDb.kp_manual_rates[0].note = 'я'.repeat(32768) })
        await page.evaluate(() => window.__fakeTouch('kp_manual_rates'))
        await card(page, 'kp_rates').getByRole('button', { name: 'Выгрузить' }).click()
        const alert = page.locator('.rx-tab > .rx-error[role=alert]')
        await alert.waitFor()
        assert.match(await alert.innerText(), /Выгрузка невозможна: в ячейке Excel не больше 32 767 знаков/)
        assert.match(await alert.innerText(), new RegExp(U(101)))
        // Кнопки снова доступны.
        assert.equal(await card(page, 'kp_rates').getByRole('button', { name: 'Выгрузить' }).isDisabled(), false)
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })
  })

  describe('окно загрузки', () => {
    it('цены КП: итог → сопоставление подрядчика → «Записать» отправляет p_rows по контракту; книга уходит в журнал', async () => {
      const { page, errors, close } = await open()
      try {
        await upload(page, 'kp_rates', book('kp_rates', [KP_NEW, KP_UNKNOWN, KP_UPDATE]))
        assert.equal(await summaryOf(page), 'новых 2 · изменится 1 · без изменений 0 · ошибок 0 · похожих 0 · исключено 0')
        // Подрядчика «ООО «Новый Поставщик»» портал не знает: запись заблокирована, пока его не сопоставят.
        assert.equal(await saveButton(page).isDisabled(), true)
        assert.match(await dialog(page).locator('[data-testid="rx-blockers"]').innerText(), /не сопоставлено значений: 1/)
        const map = dialog(page).locator('.rx-map')
        assert.equal(await map.count(), 1)
        assert.match(await map.innerText(), /Подрядчик: «ООО «Новый Поставщик»»/)
        assert.match(await map.innerText(), /строк: 1/)
        // Таблица строк: статусы и «было → станет» у изменяемой строки.
        assert.equal(await rowOf(page, 2).getAttribute('data-status'), 'new')
        assert.equal(await rowOf(page, 4).getAttribute('data-status'), 'update')
        assert.match(await rowOf(page, 4).innerText(), /Цена за ед\. с НДС, ₽: 480 → 520/)

        // «Новый Поставщик» похожих не имеет: запись ищут по справочнику портала (поле поиска над списком).
        assert.equal(await map.getByRole('option', { name: /Бета-Монтаж/ }).count(), 0)
        await map.getByRole('searchbox').fill('Бета')
        await map.getByRole('combobox').selectOption({ label: 'ООО «Бета-Монтаж» (ИНН 5002000002)' })
        await page.waitForFunction(() => !document.querySelector('[data-testid="rx-blockers"]'))
        await waitSave(page, true)
        await saveButton(page).click()
        await dialog(page).locator('[data-testid="rx-done"]').waitFor()
        assert.match(await dialog(page).locator('[data-testid="rx-done"]').innerText(), /добавлено 2, изменено 1, без изменений 0/)
        await dialog(page).getByText('Файл книги сохранён в журнале').waitFor()

        // Что ушло на сервер: вид, файл, строки (две новые и одна по коду с expect — значениями, которые видел предпросмотр).
        const { apply, attach } = await calls(page)
        assert.equal(apply.length, 1)
        const [call] = apply
        assert.equal(call.p_kind, 'kp_rates')
        const { operation_id: opId, ...file } = call.p_file
        assert.deepEqual(file, { name: 'книга.xlsx', rows_total: 3, excluded: 0, unchanged: 0 })
        assert.match(opId, UUID_RE, 'p_file.operation_id — uuid попытки записи')
        assert.deepEqual(call.p_rows.map((r) => r.op), ['insert', 'insert', 'update'])
        assert.deepEqual(call.p_rows[0].values, {
          item_type: 'material', item_name: 'Плитка керамическая', unit: 'м2', price: 1200.5, counterparty_id: CP.alfa, object_id: OB.b1, tender_id: null,
          rate_date: '2026-12-01', doc_url: 'https://example.com/kp/777', note: null,
        })
        assert.equal(call.p_rows[1].values.counterparty_id, CP.beta, 'выбранный подрядчик подставлен во все строки с этим значением')
        assert.equal(call.p_rows[1].values.item_name, 'Монтаж профиля')
        const tracked = schemaOf('kp_rates').tracked
        assert.deepEqual(call.p_rows[2], {
          op: 'update', id: U(102), values: { price: 520 }, expect: Object.fromEntries(tracked.map((c) => [c, KP_RATES[1][c] ?? null])),
        })
        // Файл книги: загрузка в хранилище и привязка к строке журнала (общий владелец, категория ref_exchange).
        assert.equal(attach.length, 1)
        const doc = await page.evaluate((id) => window.__fakeDb.s3_documents.find((d) => d.id === id), attach[0].p_doc)
        assert.equal(doc.owner_type, 'general')
        assert.equal(doc.owner_id, attach[0].p_import)
        assert.equal(doc.doc_category, 'ref_exchange')
        assert.equal(doc.file_name, 'книга.xlsx')

        await dialog(page).getByRole('button', { name: 'Готово' }).click()
        await dialog(page).waitFor({ state: 'detached' })
        const row = page.locator(`tr[data-import="${attach[0].p_import}"]`)
        await row.waitFor()
        assert.match(await row.innerText(), /Записана/)
        assert.match(await row.innerText(), /добавлено 2 · изменено 1 · без изменений 0/)
        assert.equal(await row.getByRole('button', { name: 'книга.xlsx' }).count(), 1, 'файл книги можно скачать')
        assert.equal(await row.getByText('файл не сохранён').count(), 0)
        assert.match(await page.locator('.admin-toast').innerText(), /Загрузка записана: добавлено 2, изменено 1/)
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })

    it('ошибка строки блокирует «Записать»: причина с номером строки Excel, исключить её флажком нельзя; отчёт скачивается', async () => {
      const { page, errors, close } = await open()
      try {
        await upload(page, 'kp_rates', book('kp_rates', [KP_NEW, { ...KP_NEW, item_name: 'Профиль', price: 0 }]))
        assert.equal(await summaryOf(page), 'новых 1 · изменится 0 · без изменений 0 · ошибок 1 · похожих 0 · исключено 0')
        assert.equal(await saveButton(page).isDisabled(), true)
        assert.match(await dialog(page).locator('[data-testid="rx-blockers"]').innerText(), /ошибок: 1/)
        // Фильтр по умолчанию — «Ошибки»: видна строка 3 (строка 1 — заголовки), её причина названа по столбцу.
        const bad = rowOf(page, 3)
        assert.equal(await bad.getAttribute('data-status'), 'error')
        assert.match(await bad.innerText(), /Цена за ед\. с НДС, ₽: должно быть больше 0/)
        assert.equal(await bad.locator('input[type=checkbox]').count(), 0, 'ошибку не исключают флажком: «всё или ничего»')
        assert.equal(await rowOf(page, 2).count(), 0, 'исправная строка скрыта фильтром')
        await dialog(page).getByRole('button', { name: /^Все \(2\)$/ }).click()
        assert.equal(await rowOf(page, 2).getAttribute('data-status'), 'new')

        const [dl] = await Promise.all([page.waitForEvent('download'), dialog(page).getByRole('button', { name: 'Скачать отчёт' }).click()])
        assert.equal(dl.suggestedFilename(), 'Проверка — книга.xlsx')
        const grid = XLSX.utils.sheet_to_json((await readBook(dl)).Sheets['Проверка'], { header: 1 })
        assert.deepEqual(grid[0].slice(-2), ['Статус проверки', 'Причина'])
        assert.equal(grid[2].at(-2), 'ошибка')
        assert.match(grid[2].at(-1), /больше 0/)
        assert.equal((await calls(page)).apply.length, 0, 'на сервер ничего не ушло')
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })

    it('лишний столбец и книга без нужных столбцов: понятное сообщение, окно остаётся на выборе файла', async () => {
      const { page, errors, close } = await open()
      try {
        const schema = schemaOf('kp_rates')
        const headers = [...schema.columns.map((c) => c.header), 'Лишний столбец']
        await upload(page, 'kp_rates', book('kp_rates', [KP_NEW], { headers }))
        const alert = dialog(page).locator('.rx-error[role=alert]')
        assert.match(await alert.innerText(), /Заголовки столбцов не подходят к этому справочнику/)
        assert.match(await alert.innerText(), /Неизвестный столбец «Лишний столбец»/)
        assert.equal(await dialog(page).locator('[data-testid="rx-summary"]').count(), 0)
        assert.equal(await dialog(page).locator('input[type=file]').count(), 1, 'можно выбрать другой файл')
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })

    it('«не загружать» у строки с несопоставленным значением и «не добавлять» у похожей: итог, p_file.excluded и p_rows', async () => {
      const { page, errors, close } = await open()
      try {
        await upload(page, 'kp_rates', book('kp_rates', [KP_NEW, KP_UNKNOWN, KP_SIMILAR]))
        assert.equal(await summaryOf(page), 'новых 3 · изменится 0 · без изменений 0 · ошибок 0 · похожих 1 · исключено 0')
        await dialog(page).getByRole('button', { name: /^Все \(3\)$/ }).click()
        assert.match(await rowOf(page, 4).innerText(), /Похожее уже есть/)
        // Флажки — только там, где они возможны: «не добавлять» у похожей, «не загружать» у строки со значением без сопоставления.
        assert.equal(await rowOf(page, 2).locator('input[type=checkbox]').count(), 0)
        assert.equal(await rowOf(page, 3).getByLabel('не загружать').count(), 1)
        assert.equal(await rowOf(page, 3).getByLabel('не добавлять').count(), 0)
        assert.equal(await rowOf(page, 4).getByLabel('не добавлять').count(), 1)
        assert.equal(await saveButton(page).isDisabled(), true)
        await rowOf(page, 3).getByLabel('не загружать').check()
        await rowOf(page, 4).getByLabel('не добавлять').check()
        await waitSummary(page, 'новых 1 · изменится 0 · без изменений 0 · ошибок 0 · похожих 1 · исключено 2')
        assert.equal(await rowOf(page, 3).getAttribute('data-status'), 'excluded')
        assert.equal(await rowOf(page, 4).getAttribute('data-status'), 'excluded')
        await waitSave(page, true)
        await saveButton(page).click()
        await dialog(page).locator('[data-testid="rx-done"]').waitFor()
        const [call] = (await calls(page)).apply
        const { operation_id: opId, ...file } = call.p_file
        assert.deepEqual(file, { name: 'книга.xlsx', rows_total: 3, excluded: 2, unchanged: 0 })
        assert.match(opId, UUID_RE)
        assert.equal(call.p_rows.length, 1)
        assert.equal(call.p_rows[0].values.item_name, 'Плитка керамическая')
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })

    it('ответ сервера: ошибка строки — с номером строки Excel; «запись изменена после проверки» — с «Проверить файл заново»; окно остаётся на предпросмотре', async () => {
      const { page, errors, close } = await open()
      try {
        await upload(page, 'kp_rates', book('kp_rates', [KP_NEW, { ...KP_NEW, item_name: 'Профиль', price: 90 }]))
        // Сервер называет строку номером в p_rows (с 1): вторая новая строка файла — строка 3 листа.
        await page.evaluate(() => { window.__rxApplyError = { code: '22023', message: 'ref_exchange_row: 2: «Подрядчик»: запись не найдена или удалена' } })
        await saveButton(page).click()
        const err = dialog(page).locator('[data-testid="rx-save-error"]')
        await err.waitFor()
        assert.equal(await err.innerText(), 'Строка 3 файла: «Подрядчик»: запись не найдена или удалена')
        assert.equal(await saveButton(page).isEnabled(), true, 'после отказа можно повторить')
        assert.equal(await dialog(page).locator('[data-testid="rx-summary"]').count(), 1)

        await page.evaluate(() => { window.__rxApplyError = { code: '40001', message: `ref_exchange_stale: ${'x'}: запись изменена после проверки` } })
        await saveButton(page).click()
        await page.waitForFunction(() => /изменена после проверки/.test(document.querySelector('[data-testid="rx-save-error"]')?.textContent || ''))
        assert.match(await err.innerText(), /Запись изменена после проверки — проверьте файл заново/)
        await err.getByRole('button', { name: 'Проверить файл заново' }).click()
        await err.waitFor({ state: 'detached' })
        assert.equal(await dialog(page).locator('[data-testid="rx-summary"]').count(), 1, 'файл остался, справочники перечитаны')

        await page.evaluate(() => { window.__rxApplyError = { code: '42501', message: 'Загрузка справочников доступна только администратору' } })
        await saveButton(page).click()
        await err.waitFor()
        assert.equal(await err.innerText(), 'Нужны права администратора.')
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })

    it('обрыв связи при записи: «Проверить журнал и повторить» шлёт тот же operation_id, вторая загрузка не создаётся; изменённый план — новый номер', async () => {
      const { page, errors, close } = await open()
      try {
        await upload(page, 'kp_rates', book('kp_rates', [KP_NEW]))
        await page.evaluate(() => { window.__rxApplyLostAnswer = true })
        await saveButton(page).click()
        const err = dialog(page).locator('[data-testid="rx-save-error"]')
        await err.waitFor()
        assert.match(await err.innerText(), /Связь прервалась — неизвестно, записалась ли загрузка/)
        assert.equal(await dialog(page).locator('[data-testid="rx-done"]').count(), 0)
        // Запись прошла, а ответ потерялся: после перечитывания журнала окно показывает загрузку и спрашивает, повторять ли.
        await err.getByRole('button', { name: 'Проверить журнал и повторить' }).click()
        const hit = dialog(page).locator('[data-testid="rx-journal-hit"]')
        await hit.waitFor()
        assert.match(await hit.innerText(), /В журнале уже есть загрузка этого файла: \d{2}\.\d{2}\.\d{4} \d{2}:\d{2}, Петрова Анна Сергеевна — добавлено 1 · изменено 0 · без изменений 0/)
        assert.equal(await dialog(page).locator('[data-testid="rx-done"]').count(), 0, 'без ответа пользователя повтор не уходит')
        assert.equal((await calls(page)).apply.length, 1)
        await hit.getByRole('button', { name: 'Не повторять' }).click()
        await hit.waitFor({ state: 'detached' })
        await err.getByRole('button', { name: 'Проверить журнал и повторить' }).click()
        await hit.waitFor()
        await hit.getByRole('button', { name: 'Повторить запись' }).click()
        await dialog(page).locator('[data-testid="rx-done"]').waitFor()
        const { apply } = await calls(page)
        assert.equal(apply.length, 2)
        assert.match(apply[0].p_file.operation_id, UUID_RE)
        assert.equal(apply[1].p_file.operation_id, apply[0].p_file.operation_id, 'повтор — с тем же operation_id')
        assert.deepEqual(apply[1].p_rows, apply[0].p_rows)
        assert.equal(await page.evaluate(() => window.__fakeDb.ref_exchange_imports.filter((r) => r.file_name === 'книга.xlsx').length), 1, 'загрузка записана один раз')
        assert.match(await dialog(page).locator('[data-testid="rx-done"]').innerText(), /добавлено 1, изменено 0/)
        await dialog(page).getByText('Файл книги сохранён в журнале').waitFor()
        await dialog(page).getByRole('button', { name: 'Готово' }).click()

        // Отказ сервера (не обрыв) — попытка закончена: следующая запись идёт с новым номером.
        await upload(page, 'kp_rates', book('kp_rates', [KP_NEW], { name: 'вторая.xlsx' }))
        await page.evaluate(() => { window.__rxApplyError = { code: '40001', message: 'ref_exchange_stale: x: запись изменена после проверки' } })
        await saveButton(page).click()
        await dialog(page).locator('[data-testid="rx-save-error"]').waitFor()
        await page.evaluate(() => { window.__rxApplyError = null })
        await saveButton(page).click()
        await dialog(page).locator('[data-testid="rx-done"]').waitFor()
        const ids = (await calls(page)).apply.slice(2).map((c) => c.p_file.operation_id)
        assert.equal(ids.length, 2)
        assert.notEqual(ids[0], ids[1], 'после отказа сервера — новая попытка')
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })

    it('файл книги не сохранился: загрузка записана, в окне предупреждение, в журнале пометка «файл не сохранён»', async () => {
      const { page, errors, close } = await open()
      try {
        await upload(page, 'kp_rates', book('kp_rates', [KP_NEW]))
        await page.evaluate(() => { window.__rxAttachError = { code: '55000', message: 'ref_exchange: к загрузке уже привязан файл' } })
        await saveButton(page).click()
        await dialog(page).locator('[data-testid="rx-done"]').waitFor()
        const warn = dialog(page).locator('.rx-warn[role=alert]')
        await warn.waitFor()
        assert.match(await warn.innerText(), /Загрузка записана, но файл книги не сохранён/)
        await dialog(page).getByRole('button', { name: 'Готово' }).click()
        const imp = (await calls(page)).attach[0].p_import
        const row = page.locator(`tr[data-import="${imp}"]`)
        await row.waitFor()
        assert.equal(await row.getByText('файл не сохранён').count(), 1)
        assert.match(await page.locator('.admin-toast').innerText(), /файл книги не сохранён/)
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })

    it('контрагенты: перевод в «Чёрный список» — предупреждение с числом учёток; значение «Виды работ» без совпадения — в окне сопоставления', async () => {
      const { page, errors, close } = await open()
      try {
        await page.evaluate(() => {
          window.__fakeDb.user_roles.push(
            { id: 'ur-a1', user_id: 'ua1', role: 'contractor', counterparty_id: '00000000-0000-4000-8000-000000000002', is_blocked: false },
            { id: 'ur-a2', user_id: 'ua2', role: 'contractor', counterparty_id: '00000000-0000-4000-8000-000000000002', is_blocked: false },
            { id: 'ur-a3', user_id: 'ua3', role: 'contractor', counterparty_id: '00000000-0000-4000-8000-000000000002', is_blocked: true },
          )
          window.__fakeTouch('user_roles')
        })
        const row = {
          code: CP.beta, name: 'ООО «Бета-Монтаж»', inn: '5002000002', status: 'Чёрный список', vat: 'Без НДС', notes: 'Пример', work_type: 'Электромонтаж',
        }
        await upload(page, 'counterparties', book('counterparties', [row]))
        const warn = dialog(page).locator('[data-warning="blacklist_update"]')
        await warn.waitFor()
        // Заблокированная учётка не в счёт: под блокировку попадают две.
        assert.match(await warn.innerText(), /В «Чёрный список» переходит контрагентов: 1; под блокировку попадёт учёток: 2/)
        assert.match(await warn.innerText(), /снятие статуса и отмена загрузки блокировку не снимают/)
        // «Электромонтаж» в справочнике видов работ нет: сопоставление — выбрать вид, оставить текстом нельзя.
        const map = dialog(page).locator('.rx-map')
        assert.match(await map.innerText(), /Вид работ: «Электромонтаж»/)
        assert.equal(await map.getByRole('option', { name: /Оставить текстом/ }).count(), 0)
        assert.equal(await saveButton(page).isDisabled(), true)
        await map.getByRole('searchbox').fill('Отделоч')
        await map.getByRole('combobox').selectOption({ label: 'Отделочные работы' })
        await waitSave(page, true)
        await saveButton(page).click()
        await dialog(page).locator('[data-testid="rx-done"]').waitFor()
        const [call] = (await calls(page)).apply
        assert.equal(call.p_kind, 'counterparties')
        assert.equal(call.p_rows[0].op, 'update')
        assert.equal(call.p_rows[0].id, CP.beta)
        // Ставка («Без НДС») и примечание те же, что в базе: в values — только изменившееся.
        assert.deepEqual(call.p_rows[0].values, { status: 'blacklist', work_type: 'Отделочные работы' })
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })

    it('цены СУ-10: объект и тендер можно оставить текстом; объекты: смена статуса — предупреждение с числом тендеров', async () => {
      const { page, errors, close } = await open()
      try {
        await upload(page, 'supply_rates', book('supply_rates', [{
          item_name: 'Профиль ПН 50', unit: 'м', price: 120, object: 'Дом на набережной', tender: 'Монтаж стен', rate_date: '03.12.2026',
        }]))
        const maps = dialog(page).locator('.rx-map')
        assert.equal(await maps.count(), 2)
        for (let i = 0; i < 2; i++) {
          assert.equal(await maps.nth(i).getByRole('option', { name: 'Оставить текстом, как в файле' }).count(), 1)
          await maps.nth(i).getByRole('combobox').selectOption('text')
        }
        await saveButton(page).click()
        await dialog(page).locator('[data-testid="rx-done"]').waitFor()
        const [call] = (await calls(page)).apply
        assert.equal(call.p_kind, 'supply_rates')
        assert.deepEqual(call.p_rows[0].values, {
          source_name: 'СУ-10', object_id: null, object_label: 'Дом на набережной', item_name: 'Профиль ПН 50', unit: 'м', price: 120,
          tender_id: null, tender_label: 'Монтаж стен', rate_date: '2026-12-03', contractor_label: null, doc_number: null, order_number: null,
          source_file: null, invoice_url: null,
        })
        await dialog(page).getByRole('button', { name: 'Готово' }).click()

        await upload(page, 'objects', book('objects', [{ code: OB.b2, name: 'ЖК Берёзка 2', address: 'г. Тестоград, ул. Парковая, 7', status: 'Основное строительство' }]))
        const w = dialog(page).locator('[data-warning="object_status"]')
        await w.waitFor()
        assert.match(await w.innerText(), /Смена статуса перепишет отдел у 1 тендера/)
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })
  })

  describe('журнал и отмена', () => {
    it('журнал: когда, кто, справочник, файл, итоги, состояние; файл книги скачивается; у отменённой загрузки кнопки «Отменить» нет', async () => {
      const { page, errors, close } = await open()
      try {
        const rows = page.locator('.rx-journal tbody tr')
        await rows.first().waitFor()
        assert.equal(await rows.count(), 3)
        const a = page.locator(`tr[data-import="${IMP.a}"]`)
        assert.match(await a.innerText(), /Петрова Анна Сергеевна/)
        assert.match(await a.innerText(), /Цены КП подрядчиков/)
        assert.match(await a.innerText(), /добавлено 5 · изменено 3 · без изменений 4/)
        assert.match(await a.innerText(), /Записана/)
        assert.match(await a.locator('td').first().innerText(), /^\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}$/)
        assert.equal(await a.getByRole('button', { name: 'Отменить' }).count(), 1)
        const b = page.locator(`tr[data-import="${IMP.b}"]`)
        assert.equal(await b.getByText('файл не сохранён').count(), 1)
        assert.equal(await b.getByRole('button', { name: 'контрагенты.xlsx' }).count(), 0, 'без файла скачивать нечего')
        const c = page.locator(`tr[data-import="${IMP.c}"]`)
        assert.match(await c.innerText(), /Отменена · Сидоров Пётр Иванович, \d{2}\.\d{2}\.\d{4}/)
        assert.equal(await c.getByRole('button', { name: 'Отменить' }).count(), 0)

        const [dl] = await Promise.all([page.waitForEvent('download'), a.getByRole('button', { name: 'кп-ноябрь.xlsx' }).click()])
        assert.equal(dl.suggestedFilename(), 'кп-ноябрь.xlsx')
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })

    it('«Отменить»: подтверждение с постоянными предупреждениями по виду; успех — состояние «Отменена», сообщение', async () => {
      const { page, errors, close } = await open()
      try {
        const a = page.locator(`tr[data-import="${IMP.a}"]`)
        await a.getByRole('button', { name: 'Отменить' }).click()
        const d = dialog(page)
        await d.getByRole('heading', { name: 'Отменить загрузку?' }).waitFor()
        assert.match(await d.innerText(), /«кп-ноябрь\.xlsx» — Цены КП подрядчиков/)
        assert.match(await d.locator('[data-testid="rx-revert-warnings"]').innerText(), /Файлы документов, откреплённые загрузкой от строк.*не удаляются/)
        // Закрыть без отмены — ничего не уходит на сервер.
        await d.getByRole('button', { name: 'Не отменять' }).click()
        await d.waitFor({ state: 'detached' })
        assert.equal((await calls(page)).revert.length, 0)

        await a.getByRole('button', { name: 'Отменить' }).click()
        await dialog(page).getByRole('button', { name: 'Отменить загрузку' }).click()
        await dialog(page).waitFor({ state: 'detached' })
        assert.deepEqual((await calls(page)).revert, [{ p_import: IMP.a }])
        await page.waitForFunction((id) => /Отменена/.test(document.querySelector(`tr[data-import="${id}"]`)?.textContent || ''), IMP.a)
        assert.equal(await a.getByRole('button', { name: 'Отменить' }).count(), 0)
        assert.match(await page.locator('.admin-toast').innerText(), /Загрузка отменена: удалено 5, возвращено 3/)
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })

    it('отмена с конфликтами: перечень записей и причин, ничего не изменено; предупреждения контрагентов и объектов', async () => {
      const { page, errors, close } = await open()
      try {
        await page.evaluate(() => {
          // Ответ сервера: перечень до 1000 записей, полное число — total, в конце — строка «и ещё N» (ключи и причины — как у ref_exchange_revert).
          window.__rxRevertResult = {
            ok: false,
            total: 1234,
            conflicts: [
              { row_id: '00000000-0000-4000-8000-000000000001', reason: 'запись изменена после загрузки' },
              { row_id: '00000000-0000-4000-8000-000000000002', reason: 'используется: tender_winners 2; osp_private.signal_nodes 1' },
              { row_id: '00000000-0000-4000-8000-000000000777', reason: 'прежнее значение занято другой записью (ограничение supply_registry_rates_uniq)' },
              { row_id: '00000000-0000-4000-8000-000000000888', reason: 'и ещё 1231 записей с конфликтами (список обрезан)' },
            ],
          }
        })
        const b = page.locator(`tr[data-import="${IMP.b}"]`)
        await b.getByRole('button', { name: 'Отменить' }).click()
        const warnings = await dialog(page).locator('[data-testid="rx-revert-warnings"]').innerText()
        assert.match(warnings, /«Чёрный список»/)
        assert.match(warnings, /не разблокирует учётки/)
        assert.match(warnings, /регистраций подрядчиков/)
        await dialog(page).getByRole('button', { name: 'Отменить загрузку' }).click()
        const list = dialog(page).locator('[data-testid="rx-conflicts"]')
        await list.waitFor()
        const text = await list.innerText()
        // Число — из поля total (перечень обрезан), а не длина перечня.
        assert.match(text, /Отмена не выполнена, ничего не изменено\. Записей с конфликтами: 1 234\./)
        assert.match(text, /запись изменена после загрузки/)
        // Служебные имена — русскими подписями; название записи — из справочника вида (удалённой записи нет — только код).
        assert.match(text, /на запись ссылаются: победители тендеров — 2, узлы Signal — 1/)
        assert.match(text, /прежнее значение занято другой записью: такая цена СУ-10 уже есть/)
        assert.doesNotMatch(text, /tender_winners|signal_nodes|supply_registry_rates_uniq|osp_private/)
        await page.waitForFunction(() => /Альфа-Снаб/.test(document.querySelector('[data-testid="rx-conflicts"]')?.textContent || ''))
        const items = await list.locator('li').allInnerTexts()
        assert.match(items[0], /^ООО «Альфа-Снаб» 00000000-0000-4000-8000-000000000001 — запись изменена после загрузки$/)
        assert.match(items[1], /^ООО «Бета-Монтаж» 00000000-0000-4000-8000-000000000002 — на запись ссылаются/)
        assert.match(items[2], /^00000000-0000-4000-8000-000000000777 — прежнее значение занято/, 'названия нет — код')
        // Строка «и ещё N» сервера — не запись: остаток считается от total.
        assert.equal(items.length, 4)
        assert.equal(items[3], 'и ещё 1 231 (полный перечень не показан)')
        assert.ok(!text.includes('000000000888'))
        assert.equal(await dialog(page).getByRole('button', { name: 'Отменить загрузку' }).count(), 0, 'повторять нечего')
        await dialog(page).getByRole('button', { name: 'Закрыть', exact: true }).last().click()
        await dialog(page).waitFor({ state: 'detached' })
        assert.match(await b.innerText(), /Записана/, 'состояние не изменилось')

        // Ошибка вызова (не администратор) — текстом в окне.
        await page.evaluate(() => { window.__rxRevertResult = null; window.__rxRevertError = { code: '42501', message: 'Отмена загрузки доступна только администратору' } })
        await b.getByRole('button', { name: 'Отменить' }).click()
        await dialog(page).getByRole('button', { name: 'Отменить загрузку' }).click()
        await dialog(page).locator('.rx-error[role=alert]').waitFor()
        assert.equal(await dialog(page).locator('.rx-error[role=alert]').innerText(), 'Нужны права администратора.')
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })

    it('длинный журнал читается порциями: «Показать ещё»', async () => {
      const { page, errors, close } = await open({ query: '&rxJournal=25' })
      try {
        const rows = page.locator('.rx-journal tbody tr')
        await rows.first().waitFor()
        assert.equal(await rows.count(), 20)
        await page.getByRole('button', { name: /Показать ещё/ }).click()
        await page.waitForFunction(() => document.querySelectorAll('.rx-journal tbody tr').length === 28)
        assert.equal(await page.getByRole('button', { name: /Показать ещё/ }).count(), 0)
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })
  })

  describe('прежний портал', () => {
    it('плашка «Загрузка доступна только в новом портале», «Загрузить…» недоступна, выгрузка и шаблон работают', async () => {
      const { page, errors, close } = await open({ query: '&rxLegacy=1' })
      try {
        const plate = page.locator('[data-testid="rx-legacy"]')
        await plate.waitFor()
        assert.match(await plate.innerText(), /Загрузка доступна только в новом портале/)
        for (const kind of Object.keys(REF_SCHEMAS)) {
          const up = card(page, kind).getByRole('button', { name: 'Загрузить…' })
          assert.equal(await up.isDisabled(), true, kind)
          assert.equal(await up.getAttribute('title'), 'Загрузка доступна только в новом портале')
        }
        assert.match(await page.locator('.rx-journal').innerText(), /Журнала загрузок на прежнем портале нет/)
        const [dl] = await Promise.all([page.waitForEvent('download'), card(page, 'counterparties').getByRole('button', { name: 'Выгрузить' }).click()])
        assert.match(dl.suggestedFilename(), /^Контрагенты — выгрузка /)
        const grid = XLSX.utils.sheet_to_json((await readBook(dl)).Sheets['Контрагенты'], { header: 1 })
        assert.equal(grid.length, 3, 'заголовки и два действующих контрагента (удалённый не выгружается)')
        const [tpl] = await Promise.all([page.waitForEvent('download'), card(page, 'supply_rates').getByRole('button', { name: 'Шаблон' }).click()])
        assert.equal(tpl.suggestedFilename(), 'Цены снабжения СУ-10 — шаблон.xlsx')
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })

    it('сервер без функций обмена при записи: окно сообщает об этом, плашка появляется', async () => {
      const { page, errors, close } = await open()
      try {
        await upload(page, 'kp_rates', book('kp_rates', [KP_NEW]))
        await page.evaluate(() => { window.__rxApplyError = { code: 'PGRST202', message: 'Could not find the function public.ref_exchange_apply in the schema cache' } })
        await saveButton(page).click()
        const err = dialog(page).locator('[data-testid="rx-save-error"]')
        await err.waitFor()
        assert.match(await err.innerText(), /Загрузка справочников доступна только в новом портале/)
        await page.locator('[data-testid="rx-legacy"]').waitFor()
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })
  })

  describe('исправления по судейству этапа 3', () => {
    const closeButton = (page) => dialog(page).locator('.rx-dialog-foot').getByRole('button', { name: 'Закрыть', exact: true })
    const inside = (page) => page.evaluate(() => !!document.activeElement?.closest('.rx-dialog'))

    it('503 PGRST000 и незнакомая ошибка записи — исход неизвестен: номер попытки сохраняется, повтор идёт с тем же operation_id', async () => {
      const { page, errors, close } = await open()
      try {
        await upload(page, 'kp_rates', book('kp_rates', [KP_NEW]))
        await page.evaluate(() => { window.__rxApplyError = { code: 'PGRST000', details: null, hint: null, message: 'Сервис данных временно недоступен, повторите запрос' } })
        await saveButton(page).click()
        const err = dialog(page).locator('[data-testid="rx-save-error"]')
        await err.waitFor()
        assert.match(await err.innerText(), /Связь прервалась — неизвестно, записалась ли загрузка/)
        // Повтор: журнал не показывает такой загрузки — запись уходит сразу; ответ снова неокончательный.
        await page.evaluate(() => { window.__rxApplyError = { code: 'XX000', message: 'странная ошибка' } })
        await err.getByRole('button', { name: 'Проверить журнал и повторить' }).click()
        await page.waitForFunction(() => /не подтверждена сервером/.test(document.querySelector('[data-testid="rx-save-error"]')?.textContent || ''))
        assert.match(await err.innerText(), /Загрузка не подтверждена сервером: странная ошибка/)
        await page.evaluate(() => { window.__rxApplyError = null })
        await err.getByRole('button', { name: 'Проверить журнал и повторить' }).click()
        await dialog(page).locator('[data-testid="rx-done"]').waitFor()
        const ids = (await calls(page)).apply.map((c) => c.p_file.operation_id)
        assert.equal(ids.length, 3)
        assert.match(ids[0], UUID_RE)
        assert.equal(new Set(ids).size, 1, 'три попытки — один operation_id')
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })

    it('файл, выбранный во время чтения другого, не подменяет его: принят первый, имя и книга для плана, журнала и хранилища — его', async () => {
      const { page, errors, close } = await open()
      try {
        const a = book('kp_rates', [KP_NEW], { name: 'a.xlsx' })
        const b = book('kp_rates', [KP_UNKNOWN, KP_UPDATE], { name: 'b.xlsx' })
        await card(page, 'kp_rates').getByRole('button', { name: 'Загрузить…' }).click()
        await dialog(page).waitFor()
        // Два файла в одном такте (перетаскивание поверх чтения): второй игнорируется.
        await page.evaluate(({ first, second }) => {
          const file = (x) => new File([Uint8Array.from(atob(x.b64), (c) => c.charCodeAt(0))], x.name)
          const drop = (x) => {
            const dt = new DataTransfer()
            dt.items.add(file(x))
            document.querySelector('.rx-drop').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
          }
          drop(first)
          drop(second)
        }, { first: { name: a.name, b64: a.buffer.toString('base64') }, second: { name: b.name, b64: b.buffer.toString('base64') } })
        await dialog(page).locator('[data-testid="rx-summary"]').waitFor()
        assert.equal(await dialog(page).locator('[data-testid="rx-file-name"]').innerText(), 'a.xlsx')
        assert.equal(await summaryOf(page), 'новых 1 · изменится 0 · без изменений 0 · ошибок 0 · похожих 0 · исключено 0')
        await saveButton(page).click()
        await dialog(page).locator('[data-testid="rx-done"]').waitFor()
        await dialog(page).getByText('Файл книги сохранён в журнале').waitFor()
        const { apply, attach } = await calls(page)
        assert.equal(apply[0].p_file.name, 'a.xlsx')
        assert.equal(apply[0].p_file.rows_total, 1)
        assert.equal(apply[0].p_rows.length, 1)
        const doc = await page.evaluate((id) => window.__fakeDb.s3_documents.find((d) => d.id === id), attach[0].p_doc)
        assert.equal(doc.file_name, 'a.xlsx', 'в хранилище ушла та же книга, что разобрана')
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })

    it('номер попытки переживает закрытие окна: после неизвестного исхода закрытие — с вопросом (кнопка, ×, Esc), повторное открытие с тем же файлом шлёт тот же operation_id', async () => {
      const { page, errors, close } = await open()
      try {
        await upload(page, 'kp_rates', book('kp_rates', [KP_NEW]))
        await page.evaluate(() => { window.__rxApplyError = { code: 'PGRST000', message: 'Сервис данных временно недоступен, повторите запрос' } })
        await saveButton(page).click()
        await dialog(page).locator('[data-testid="rx-save-error"]').waitFor()
        const ask = dialog(page).locator('[data-testid="rx-close-ask"]')

        await closeButton(page).click()
        await ask.waitFor()
        assert.match(await ask.innerText(), /Неизвестно, записалась ли загрузка — закрыть\?/)
        await ask.getByRole('button', { name: 'Остаться' }).click()
        await ask.waitFor({ state: 'detached' })
        // Esc спрашивает так же, второй Esc — «Остаться».
        await page.keyboard.press('Escape')
        await ask.waitFor()
        await page.keyboard.press('Escape')
        await ask.waitFor({ state: 'detached' })
        assert.equal(await dialog(page).count(), 1)
        // «×» — тот же вопрос; подтверждение закрывает окно, фокус возвращается на «Загрузить…».
        await dialog(page).getByRole('button', { name: 'Закрыть', exact: true }).first().click()
        await ask.waitFor()
        await ask.getByRole('button', { name: 'Закрыть окно' }).click()
        await dialog(page).waitFor({ state: 'detached' })
        await page.waitForFunction(() => document.activeElement?.textContent?.trim() === 'Загрузить…' && document.activeElement.closest('.rx-card')?.dataset.kind === 'kp_rates')

        await page.evaluate(() => { window.__rxApplyError = null })
        await upload(page, 'kp_rates', book('kp_rates', [KP_NEW]))
        await saveButton(page).click()
        await dialog(page).locator('[data-testid="rx-done"]').waitFor()
        const ids = (await calls(page)).apply.map((c) => c.p_file.operation_id)
        assert.equal(ids.length, 2)
        assert.equal(ids[1], ids[0], 'тот же файл и тот же план — тот же номер попытки')
        // Другой план (другая цена) — новая попытка, а не чужой номер.
        await dialog(page).getByRole('button', { name: 'Готово' }).click()
        await page.evaluate(() => { window.__rxApplyError = { code: 'PGRST000', message: 'x' } })
        await upload(page, 'kp_rates', book('kp_rates', [{ ...KP_NEW, price: 1300 }]))
        await saveButton(page).click()
        await dialog(page).locator('[data-testid="rx-save-error"]').waitFor()
        assert.notEqual((await calls(page)).apply[2].p_file.operation_id, ids[0])
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })

    it('во время записи заблокированы флажки, сопоставление и поиск, выбор другого файла и закрытие', async () => {
      const { page, errors, close } = await open()
      try {
        await upload(page, 'kp_rates', book('kp_rates', [KP_NEW, KP_UNKNOWN, KP_SIMILAR]))
        const map = dialog(page).locator('.rx-map')
        await map.getByRole('searchbox').fill('Бета')
        await map.getByRole('combobox').selectOption({ label: 'ООО «Бета-Монтаж» (ИНН 5002000002)' })
        await waitSave(page, true)
        await page.evaluate(() => { window.__rxApplyDelay = 1500 })
        await saveButton(page).click()
        await dialog(page).getByRole('button', { name: 'Записываем…' }).waitFor()
        const state = await page.evaluate(() => {
          const controls = [...document.querySelectorAll('.rx-dialog input[type=checkbox], .rx-dialog select, .rx-dialog input[type=search]')]
          return { total: controls.length, enabled: controls.filter((el) => !el.disabled).length }
        })
        assert.ok(state.total >= 4, `элементов предпросмотра: ${state.total}`)
        assert.equal(state.enabled, 0, 'все элементы предпросмотра заблокированы')
        assert.equal(await dialog(page).getByRole('button', { name: 'Выбрать другой файл' }).isDisabled(), true)
        assert.equal(await closeButton(page).isDisabled(), true)
        assert.equal(await dialog(page).getByRole('button', { name: 'Закрыть', exact: true }).first().isDisabled(), true)
        await page.keyboard.press('Escape')
        assert.equal(await dialog(page).count(), 1, 'Esc во время записи не закрывает окно')
        await dialog(page).locator('[data-testid="rx-done"]').waitFor()
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })

    it('фокус: Tab и Shift+Tab ходят по кругу внутри окна; Esc в непустом поле поиска очищает поле, а не закрывает окно; Esc в предпросмотре — с вопросом; после закрытия фокус на «Загрузить…»', async () => {
      const { page, errors, close } = await open()
      try {
        await upload(page, 'kp_rates', book('kp_rates', [KP_NEW, KP_UNKNOWN]))
        assert.equal(await inside(page), true)
        for (let i = 0; i < 30; i++) {
          await page.keyboard.press('Tab')
          assert.equal(await inside(page), true, `Tab ${i + 1}: фокус ушёл из окна`)
        }
        for (let i = 0; i < 12; i++) {
          await page.keyboard.press('Shift+Tab')
          assert.equal(await inside(page), true, `Shift+Tab ${i + 1}: фокус ушёл из окна`)
        }
        const search = dialog(page).getByRole('searchbox').first()
        await search.fill('Бет')
        await search.press('Escape')
        assert.equal(await dialog(page).count(), 1, 'Esc в поле поиска окно не закрывает')
        assert.equal(await dialog(page).locator('[data-testid="rx-close-ask"]').count(), 0)
        assert.equal(await search.inputValue(), '', 'Esc очистил поле поиска')
        // Поле пусто — Esc обычный: вопрос о закрытии предпросмотра.
        await search.press('Escape')
        const ask = dialog(page).locator('[data-testid="rx-close-ask"]')
        await ask.waitFor()
        assert.match(await ask.innerText(), /Выбор значений и отметки в этой загрузке не сохранятся/)
        await ask.getByRole('button', { name: 'Закрыть окно' }).click()
        await dialog(page).waitFor({ state: 'detached' })
        await page.waitForFunction(() => document.activeElement?.textContent?.trim() === 'Загрузить…' && document.activeElement.closest('.rx-card')?.dataset.kind === 'kp_rates')

        // До выбора файла и после записи закрытие — без вопроса.
        await card(page, 'objects').getByRole('button', { name: 'Загрузить…' }).click()
        await dialog(page).waitFor()
        await page.keyboard.press('Escape')
        await dialog(page).waitFor({ state: 'detached' })
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })

    it('окончательный отказ базы (23505, P0001 без ref_exchange): текст базы, повтор не предлагается, закрытие — как у предпросмотра, номер попытки сбрасывается', async () => {
      const { page, errors, close } = await open()
      try {
        await upload(page, 'kp_rates', book('kp_rates', [KP_NEW]))
        const err = dialog(page).locator('[data-testid="rx-save-error"]')
        await page.evaluate(() => { window.__rxApplyError = { code: '23505', message: 'duplicate key value violates unique constraint "kp_manual_rates_pkey"' } })
        await saveButton(page).click()
        await err.waitFor()
        assert.equal(await err.innerText(), 'Сервер отклонил запись: duplicate key value violates unique constraint "kp_manual_rates_pkey"')
        assert.equal(await err.getByRole('button').count(), 0, 'ни «Проверить журнал и повторить», ни другой кнопки')
        // Исход известен — вопроса «неизвестно, записалась ли» при закрытии нет, только обычный про предпросмотр.
        await closeButton(page).click()
        const ask = dialog(page).locator('[data-testid="rx-close-ask"]')
        await ask.waitFor()
        assert.doesNotMatch(await ask.innerText(), /Неизвестно/)
        assert.match(await ask.innerText(), /Выбор значений и отметки в этой загрузке не сохранятся/)
        await ask.getByRole('button', { name: 'Остаться' }).click()

        await page.evaluate(() => { window.__rxApplyError = { code: 'P0001', message: 'что-то сломалось в триггере таблицы' } })
        await saveButton(page).click()
        await page.waitForFunction(() => /триггере таблицы/.test(document.querySelector('[data-testid="rx-save-error"]')?.textContent || ''))
        assert.equal(await err.innerText(), 'Сервер отклонил запись: что-то сломалось в триггере таблицы')
        assert.equal(await err.getByRole('button').count(), 0)

        await page.evaluate(() => { window.__rxApplyError = null })
        await saveButton(page).click()
        await dialog(page).locator('[data-testid="rx-done"]').waitFor()
        const ids = (await calls(page)).apply.map((c) => c.p_file.operation_id)
        assert.equal(ids.length, 3)
        assert.equal(new Set(ids).size, 3, 'после каждого окончательного отказа — новая попытка')
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })

    it('«прежний портал» — только если функция или таблица обмена названа в ответе: прочие 42883 / 42P01 — ошибка с текстом базы', async () => {
      const { page, errors, close } = await open()
      try {
        await upload(page, 'kp_rates', book('kp_rates', [KP_NEW]))
        await page.evaluate(() => { window.__rxApplyError = { code: '42883', message: 'function public.other_function(integer) does not exist' } })
        await saveButton(page).click()
        const err = dialog(page).locator('[data-testid="rx-save-error"]')
        await err.waitFor()
        assert.match(await err.innerText(), /function public\.other_function\(integer\) does not exist/)
        assert.doesNotMatch(await err.innerText(), /только в новом портале/)
        assert.equal(await err.getByRole('button', { name: 'Проверить журнал и повторить' }).count(), 0, '42883 — окончательный отказ базы: повтор не предлагается')
        assert.equal(await page.locator('[data-testid="rx-legacy"]').count(), 0)
        assert.equal(await card(page, 'kp_rates').getByRole('button', { name: 'Загрузить…' }).isDisabled(), false)
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
      const other = await open({ query: '&rxJournalError=1' })
      try {
        const alert = other.page.locator('.rx-journal .rx-error[role=alert]')
        await alert.waitFor()
        assert.match(await alert.innerText(), /Журнал не прочитан: relation "public\.audit_log" does not exist/)
        assert.equal(await other.page.locator('[data-testid="rx-legacy"]').count(), 0)
        assert.equal(await card(other.page, 'kp_rates').getByRole('button', { name: 'Загрузить…' }).isDisabled(), false)
        assert.deepEqual(other.errors, [])
      } finally {
        await other.close()
      }
    })
  })

  describe('телефон 390 px', () => {
    it('вкладка, журнал и окно загрузки не шире экрана, таблицы — карточками, без прокрутки вбок', async () => {
      const { page, errors, close } = await open({ viewport: PHONE })
      try {
        await page.locator('.rx-journal tbody tr').first().waitFor()
        let o = await overflow(page)
        assert.ok(o.page <= 0, `страница шире экрана на ${o.page}px`)
        assert.deepEqual(o.blocks, [])
        // Журнал — карточками (шапки таблицы нет), подписи у ячеек.
        assert.equal(await page.locator('.rx-journal thead').evaluate((el) => getComputedStyle(el).display), 'none')
        assert.equal(await page.locator('.rx-cards').evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length), 1)

        await page.evaluate(() => { window.__fakeDb.counterparties.push({ ...window.__fakeDb.counterparties[0], id: '00000000-0000-4000-8000-000000000009', name: 'ООО «Тестовая компания с очень длинным названием для проверки переноса строк»' }) })
        await upload(page, 'kp_rates', book('kp_rates', [KP_NEW, KP_UNKNOWN, KP_UPDATE, { ...KP_NEW, item_name: 'Профиль', price: 0 }]))
        await dialog(page).getByRole('button', { name: /^Все \(4\)$/ }).click()
        o = await overflow(page)
        assert.ok(o.page <= 0, `страница с окном шире экрана на ${o.page}px`)
        assert.deepEqual(o.blocks, [])
        assert.equal(await dialog(page).locator('.rx-rows-table thead').evaluate((el) => getComputedStyle(el).display), 'none')
        // Окно — на весь экран, кнопки внизу видны без прокрутки страницы.
        const box = await dialog(page).boundingBox()
        assert.ok(box.width <= PHONE.width && box.x >= 0, JSON.stringify(box))
        const foot = await dialog(page).locator('.rx-dialog-foot').boundingBox()
        assert.ok(foot.y + foot.height <= PHONE.height + 1, 'подвал окна в пределах экрана')
        // Кнопки и «×» — не ниже 40 px (как в «Экспорт в Signal», UI_GUIDELINES).
        const small = await page.evaluate(() => [...document.querySelectorAll('.rx-dialog .rx-btn, .rx-dialog .rx-close')]
          .filter((el) => el.getBoundingClientRect().height < 39.5).map((el) => el.textContent.trim() || el.className))
        assert.deepEqual(small, [])
        const smallTab = await page.evaluate(() => [...document.querySelectorAll('.rx-tab .rx-btn')].filter((el) => el.getBoundingClientRect().height < 39.5).map((el) => el.textContent.trim()))
        assert.deepEqual(smallTab, [])
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })
  })
})
