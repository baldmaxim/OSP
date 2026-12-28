// Импорт «Контур.Фокус (.xlsx)» из реестра контрагентов (/general/counterparties) на подменном сервере
// (tests/tender/ui/fake-counterparty-focus.js + fake-counterparty-focus-imports.js, window.__focusImports):
//   • выбор сценария в кнопке «Импорт»; прежний импорт реквизитов — прежним обработчиком; на старом портале — сразу прежний;
//   • файл с А и Б, где Б скрыт фильтром реестра: итог, обе карточки обновлены, открытая вкладка карточки — по событию;
//   • закрытие и повторное открытие, перезагрузка страницы, потеря 202 после коммита, поиск по ключу при паузе приёма, истёкший результат;
//   • смена учётки и сессии (во время отпечатка, во время ожидания 202, перед отправкой), 409 OSP_SESSION_MISMATCH;
//   • итог: несколько причин у строки, страницы причин, отсечение списка, нуль обновлений, ошибка файла;
//   • Escape, Tab, возврат фокуса; телефон 320/390, обе темы, контраст; снимки — .local/counterparty-focus-stage3-orch/c2-shots/.
// Часы страницы — page.clock: интервал опроса перескакивается fastForward.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { Buffer } from 'node:buffer'
import { chromium } from 'playwright'
import * as XLSX from 'xlsx'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const BASE = 'route=/general/counterparties&cpContacts=1&items=20&latency=0&cpCard=1&focusReady=cp-1,cp-2'
const q = (extra = '', cps = 6) => `${BASE}&cps=${cps}${extra ? `&${extra}` : ''}`
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
// Снимки — CPF_SHOTS_DIR (по умолчанию .local/counterparty-focus-stage3-orch/c2-shots дерева; .local в git не попадает).
const SHOTS = process.env.CPF_SHOTS_DIR || path.join(REPO, '.local', 'counterparty-focus-stage3-orch', 'c2-shots')
const CSRF = '__Host-osp_csrf'
const XLSX_TYPE_BY_EXT = { xlsx: XLSX_MIME, biff8: 'application/vnd.ms-excel' }
// Дата отчёта в имени — вчерашний московский день: не в будущем при любых часах машины.
const day = (offset) => new Date(Date.now() + 3 * 3600_000 - offset * 86_400_000).toISOString().slice(0, 10)
const nameOf = (offset = 1) => `Мои_контрагенты-${day(offset)}.xlsx`
const ruDate = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`

describe('Импорт «Контур.Фокус (.xlsx)» из реестра контрагентов', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 1_500_000 }, () => {
  let stand
  let browser

  before(async () => {
    stand = await startStand(REPO)
    browser = await chromium.launch({ ...launch, headless: true })
    const page = await browser.newPage()
    await page.goto(`${stand.url}?${q()}`)
    await page.locator('table.compact-table tbody tr.table-row').first().waitFor({ timeout: 120000 })
    await page.close()
    fs.mkdirSync(SHOTS, { recursive: true })
  })
  after(async () => {
    await browser?.close()
    await stand?.server.close()
  })

  async function openPage(query, { viewport = { width: 1440, height: 900 }, clock = true, phone = false } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport, ...(phone ? { isMobile: true, hasTouch: true } : {}) })
    // Подмена crypto.subtle.digest: пока задан window.__digestHold, вычисление отпечатка ждёт (проверка смены учётки во время вычисления).
    await context.addInitScript(() => {
      const original = SubtleCrypto.prototype.digest
      SubtleCrypto.prototype.digest = function digest(...args) {
        const hold = window.__digestHold
        return hold ? hold.then(() => original.apply(this, args)) : original.apply(this, args)
      }
    })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', (d) => d.accept())
    if (clock) await page.clock.install()
    // Контраст меряется на установившихся цветах: переходы кнопок (transition: all) при смене темы дают промежуточные значения.
    await page.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => {
        const style = document.createElement('style')
        style.textContent = '*, *::before, *::after { transition: none !important; animation: none !important; }'
        document.head.append(style)
      })
    })
    await page.goto(`${stand.url}?${query}${phone ? '&shell=1' : ''}`)
    await page.locator(phone ? '.cp-mrow' : 'table.compact-table tbody tr.table-row').first().waitFor({ timeout: 120000 })
    return { page, errors, context, phone, close: () => context.close().catch(() => {}) }
  }

  const importButton = (page) => page.locator('.toolbar-actions .btn-import', { hasText: 'Импорт' })
  const dialog = (page) => page.locator('.sh-dialog[role="dialog"]')
  const press = async (page, locator) => { if (page.__phone) await locator.tap(); else await locator.click() }
  async function openImport(page, { phone = false } = {}) {
    page.__phone = phone
    await press(page, importButton(page))
    await dialog(page).waitFor()
    await press(page, page.locator('[data-choice="focus"]'))
    await page.locator('input[data-focus-import-file]').waitFor({ state: 'attached' })
  }
  const chooseFile = (page, name = nameOf(), size = 2048) => page.locator('input[data-focus-import-file]').setInputFiles({ name, mimeType: XLSX_MIME, buffer: Buffer.alloc(size, 7) })
  const op = (page, index = 0) => page.locator('.cpfi-op').nth(index)
  const phaseOf = (page, index = 0) => op(page, index).getAttribute('data-phase')
  const waitPhase = (page, value, index = 0, timeout = 15000) => page.locator(`.cpfi-op[data-phase="${value}"]`).nth(index).waitFor({ timeout })
  const act = (page, name, index = 0) => op(page, index).locator(`[data-action="${name}"]`)
  const stats = (page, kind) => page.evaluate((k) => window.__focusStats.requests.filter((r) => r.kind === k).map((r) => ({ id: r.id, status: r.status })), kind)
  const plan = (page, config) => page.evaluate((c) => window.__focusImports.plan(c), config)
  const advanceJob = (page) => page.evaluate(() => window.__focusImports.advance())
  const send = async (page) => { await waitPhase(page, 'ready'); await press(page, act(page, 'send')) }
  // Один шаг хода: задание на следующий шаг плана, часы страницы — до следующего опроса.
  async function step(page, expected) {
    await advanceJob(page)
    await page.clock.fastForward(6000)
    await waitPhase(page, expected)
  }

  it('выбор сценария: «Импорт» предлагает два сценария; «Реквизиты контрагентов» ведёт в прежний импорт; на старом портале — сразу прежний, без права правки кнопки нет', async () => {
    const { page, errors, close } = await openPage(q())
    try {
      await importButton(page).click()
      const box = dialog(page)
      await box.waitFor()
      assert.equal(await box.getAttribute('aria-modal'), 'true')
      const labelledBy = await box.getAttribute('aria-labelledby')
      assert.equal(await page.locator(`[id="${labelledBy}"]`).innerText(), 'Импорт контрагентов')
      assert.deepEqual(await page.locator('.cpfi-choice__title').allInnerTexts(), ['Реквизиты контрагентов', 'Контур.Фокус (.xlsx)'])
      assert.ok(await page.evaluate(() => document.activeElement?.matches('[data-choice="requisites"]')), 'фокус — на первом пункте')
      assert.equal(await page.evaluate(() => document.body.style.overflow), 'hidden', 'прокрутка страницы под окном выключена')
      await page.locator('[data-choice="requisites"]').click()
      await box.waitFor({ state: 'detached' })
      await page.locator('.modal', { hasText: 'Инструкция по импорту контрагентов из Excel' }).waitFor()
      assert.equal(await page.evaluate(() => document.body.style.overflow), '', 'после закрытия прокрутка возвращена')
      await page.locator('.modal .btn-secondary', { hasText: 'Отмена' }).click()

      // Выбор Контур.Фокуса не трогает прежний обработчик: его окно результата не появляется, чтения реестра не повторяются.
      await importButton(page).click()
      await page.locator('[data-choice="focus"]').click()
      await page.locator('[data-action="pick"]').waitFor()
      assert.equal(await page.locator('.modal').count(), 0)
      // Подпись поля файла называет оба вида выгрузки; сам выбор файла подписан ею же.
      assert.equal((await page.locator('.cpfi-label').innerText()).trim(), 'Мои контрагенты или карточка компании (.xlsx)')
      assert.equal(await page.locator('input[data-focus-import-file]').getAttribute('aria-labelledby'), await page.locator('.cpfi-label').getAttribute('id'))
      assert.match(await page.locator('.cpfi-lead').innerText(), /«Мои контрагенты» или карточку компании/)
      assert.deepEqual(errors, [])
    } finally { await close() }

    const old = await openPage(q('focusOldPortal=1'))
    try {
      await importButton(old.page).click()
      await old.page.locator('.modal', { hasText: 'Инструкция по импорту контрагентов из Excel' }).waitFor()
      assert.equal(await dialog(old.page).count(), 0, 'на старом портале выбора сценария нет')
    } finally { await old.close() }

    const readOnly = await openPage(q('canEdit=0'))
    try {
      assert.equal(await importButton(readOnly.page).count(), 0, 'без права правки импорта нет')
    } finally { await readOnly.close() }
  })

  it('прежний импорт реквизитов не затронут: пункт «Реквизиты контрагентов» → инструкция → выбор .xlsx и .xls — файл виден, «Импортировать» отдаёт его прежнему обработчику, выгрузка Фокуса не уходит', async () => {
    const { page, errors, close } = await openPage(q())
    try {
      // Файл без обязательного поля «Наименование организации»: прежний обработчик разбирает его и показывает ошибки, записей в базу нет.
      const book = (bookType) => {
        const sheet = XLSX.utils.aoa_to_sheet([['ИНН', 'КПП'], ['7700000000', '770001001']])
        const wb = XLSX.utils.book_new()
        XLSX.utils.book_append_sheet(wb, sheet, 'Контрагенты')
        return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType }))
      }
      for (const [fileName, bookType] of [['реквизиты.xlsx', 'xlsx'], ['реквизиты.xls', 'biff8']]) {
        await importButton(page).click()
        await page.locator('[data-choice="requisites"]').click()
        const instructions = page.locator('.modal', { hasText: 'Инструкция по импорту контрагентов из Excel' })
        await instructions.waitFor()
        await instructions.locator('.btn-primary', { hasText: 'Выбрать файл' }).click()
        await page.locator('input[type="file"][accept=".xlsx,.xls"]').setInputFiles({ name: fileName, mimeType: XLSX_TYPE_BY_EXT[bookType], buffer: book(bookType) })
        await instructions.locator('.cp-import-file-name', { hasText: fileName }).waitFor()
        await instructions.getByRole('button', { name: 'Импортировать' }).click()
        const result = page.locator('.modal', { hasText: 'Результат импорта' })
        await result.waitFor({ timeout: 30000 })
        assert.match(await result.innerText(), /отсутствует обязательное поле "Наименование организации"/, fileName)
        await result.locator('.modal-close').click()
        await result.waitFor({ state: 'detached' })
      }
      assert.equal((await stats(page, 'import')).length, 0, 'файлы реквизитов в отчёт Контур.Фокуса не попали')
      assert.equal(await dialog(page).count(), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('импорт реквизитов: выбранный файл виден с именем и размером, его можно заменить и убрать; до «Импортировать» в базу ничего не пишется', async () => {
    const { page, errors, close } = await openPage(q())
    try {
      const book = (name) => {
        const wb = XLSX.utils.book_new()
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Наименование организации', 'ИНН'], [name, '7700009901']]), 'Контрагенты')
        return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }))
      }
      const instructions = page.locator('.modal', { hasText: 'Инструкция по импорту контрагентов из Excel' })
      const openImport = async () => {
        await importButton(page).click()
        await page.locator('[data-choice="requisites"]').click()
        await instructions.waitFor()
      }
      const pick = (name) => page.locator('input[type="file"][accept=".xlsx,.xls"]').setInputFiles({ name: `${name}.xlsx`, mimeType: XLSX_TYPE_BY_EXT.xlsx, buffer: book(name) })
      const total = () => page.evaluate(() => window.__fakeDb.counterparties.length)
      const file = instructions.locator('.cp-import-file')
      const before = await total()

      await openImport()
      assert.equal(await file.count(), 0)
      assert.equal(await instructions.getByRole('button', { name: 'Импортировать' }).count(), 0)
      await pick('Первый')
      assert.match(await file.innerText(), /Первый\.xlsx\s+[\d,.]+\s*(КБ|Б|KB|B)/)
      // Убрали: файла и «Импортировать» нет, тот же файл выбирается снова.
      await instructions.getByRole('button', { name: 'Убрать файл Первый.xlsx' }).click()
      assert.equal(await file.count(), 0)
      assert.equal(await instructions.getByRole('button', { name: 'Импортировать' }).count(), 0)
      await pick('Первый')
      await file.waitFor()
      await instructions.getByRole('button', { name: 'Заменить файл' }).waitFor()
      await pick('Второй')
      await file.locator('.cp-import-file-name', { hasText: 'Второй.xlsx' }).waitFor()
      // Закрыли окно — выбор забыт, записей нет.
      await instructions.getByRole('button', { name: 'Отмена' }).click()
      await openImport()
      assert.equal(await file.count(), 0)
      assert.equal(await total(), before)

      await pick('Третий')
      // Телефон: все кнопки окна и строка файла — в пределах экрана.
      await file.waitFor()
      await page.setViewportSize({ width: 360, height: 740 })
      const outside = await instructions.evaluate((modal) => [...modal.querySelectorAll('.modal-footer button, .cp-import-file')]
        .filter((el) => { const r = el.getBoundingClientRect(); return r.left < 0 || r.right > window.innerWidth }).map((el) => el.textContent.trim()))
      assert.deepEqual(outside, [])
      await page.setViewportSize({ width: 1280, height: 800 })
      await instructions.getByRole('button', { name: 'Импортировать' }).click()
      const result = page.locator('.modal', { hasText: 'Результат импорта' })
      await result.waitFor({ timeout: 30000 })
      assert.match(await result.innerText(), /Третий/)
      assert.equal(await total(), before + 1, 'записан только последний файл')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('файл с А и Б, где Б скрыт фильтром реестра: итог по шагам, обе карточки обновлены; открытая вкладка — по событию, без интервала', async () => {
    const { page, errors, close } = await openPage(q())
    try {
      const name = nameOf(1)
      await page.locator('.search-container input').fill('Подрядчик 01')
      // Поиск применяется с задержкой: ждём, пока фильтр сократит реестр, а не считаем строки сразу после ввода.
      await page.waitForFunction(() => document.querySelectorAll('table.compact-table tbody tr.table-row').length === 1, null, { timeout: 30000 })
      assert.equal(await page.locator('table.compact-table tbody tr.table-row').count(), 1, 'Б скрыт фильтром')
      await page.locator('table.compact-table tbody tr.table-row', { hasText: 'Подрядчик 01' }).locator('.company-name').click()
      await page.locator('.cp-detail-modal').waitFor()
      await page.locator('.cp-detail-tab', { hasText: 'Контур.Фокус' }).click()
      await page.locator('.cpf[data-focus-state="ready"]').waitFor()
      assert.match(await page.locator('.cpf-status').innerText(), /вымышленный отчёт cp-1/)
      const cardReads = () => page.evaluate(() => window.__focusStats.card('cp-1').length)
      const before = await cardReads()

      // Окно импорта — поверх открытой карточки (клик программно: кнопка реестра под её подложкой).
      await page.evaluate(() => [...document.querySelectorAll('.toolbar-actions .btn-import')].find((b) => b.textContent.includes('Импорт')).click())
      await dialog(page).waitFor()
      await page.locator('[data-choice="focus"]').click()
      await plan(page, { applies: ['cp-1', 'cp-2'], skips: [{ row: 5, code: 'card_not_found', field: null }] })
      await chooseFile(page, name)
      await waitPhase(page, 'ready')
      assert.match(await op(page).innerText(), new RegExp(`Дата отчёта взята из имени файла: ${ruDate(day(1))}`))
      assert.equal((await stats(page, 'import')).length, 0, 'до «Отправить» файл не уходит')
      await act(page, 'send').click()
      await waitPhase(page, 'queued')
      assert.equal(await op(page).locator('.cpfi-step[aria-current="step"] .cpfi-step__label').innerText(), 'Очередь')
      assert.match(await op(page).locator('.cpfi-status').innerText(), /в очереди/)
      await step(page, 'running')
      assert.equal(await op(page).locator('.cpfi-step[aria-current="step"] .cpfi-step__label').innerText(), 'Обработка')
      await step(page, 'succeeded')
      assert.deepEqual(await op(page).locator('.cpfi-counter dd').allInnerTexts(), ['3', '2', '0', '1'])
      assert.deepEqual(await op(page).locator('.cpfi-counter dt').allInnerTexts(), ['Строк в файле', 'Обновлено карточек', 'Уже актуальны', 'Пропущено строк'])
      assert.match(await op(page).innerText(), new RegExp(`Дата отчёта: ${ruDate(day(1))}`))
      assert.match(await op(page).locator('.cpfi-skip[data-row="5"]').innerText(), /Строка 5\s+В реестре нет карточки с таким ИНН/)
      const imports = await stats(page, 'import')
      assert.equal(imports.length, 1)
      assert.match(imports[0].id, /^cpf-/)

      // Вкладка открытой карточки перечитала отчёт по событию (часы не двигались после последнего шага, кроме опроса задания).
      await page.locator('.cpf-status', { hasText: 'Обновлено импортом' }).waitFor({ timeout: 10000 })
      assert.ok((await cardReads()) > before)
      await page.keyboard.press('Escape')
      await dialog(page).waitFor({ state: 'detached' })
      assert.match(await page.locator('.cpf-status').innerText(), new RegExp(`Обновлено импортом ${day(1)} \\(вымышленный отчёт cp-1\\)`))

      // Б — в реестре под фильтром: после сброса фильтра у неё тоже новый отчёт.
      await page.locator('.cp-detail-modal .modal-close').click()
      await page.locator('.search-container input').fill('')
      await page.locator('table.compact-table tbody tr.table-row', { hasText: 'Подрядчик 02' }).locator('.company-name').click()
      await page.locator('.cp-detail-modal').waitFor()
      await page.locator('.cp-detail-tab', { hasText: 'Контур.Фокус' }).click()
      await page.locator('.cpf[data-focus-state="ready"]').waitFor()
      assert.match(await page.locator('.cpf-status').innerText(), /Обновлено импортом/)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('итог с замечаниями: «Записано с замечаниями», незнакомые столбцы и сведения без отчёта', async () => {
    const { page, errors, close } = await openPage(q())
    try {
      await openImport(page)
      await plan(page, {
        applies: ['cp-1'],
        result: {
          v: 1, sheet: 'Список организаций', rows: 3, updated: 1, unchanged: 0, skipped: 0, codes: {}, skipsTruncated: false, missingOptional: [],
          warned: 2, unknownColumns: ['Вымышленный столбец', 'Ещё столбец'], detailsUpdated: 2,
        },
      })
      await chooseFile(page)
      await send(page)
      await waitPhase(page, 'queued')
      await step(page, 'running')
      await step(page, 'succeeded')
      const text = await op(page).innerText()
      assert.match(text, /Записано с замечаниями: 2\./)
      assert.match(text, /Незнакомые столбцы: «Вымышленный столбец», «Ещё столбец»\. Их значения не загружены\./)
      assert.match(text, /Расширенные сведения обновлены в карточках: 2\./)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('закрытие и повторное открытие: опрос в закрытом окне остановлен, незавершённая операция восстановлена; перезагрузка страницы — то же', async () => {
    const { page, errors, close } = await openPage(q())
    try {
      await openImport(page)
      await plan(page, { applies: ['cp-1'] })
      await chooseFile(page)
      await send(page)
      await waitPhase(page, 'queued')
      await step(page, 'running')
      // Закрыли: опрос стоит, пока окно закрыто.
      await page.keyboard.press('Escape')
      await dialog(page).waitFor({ state: 'detached' })
      const polls = (await stats(page, 'job')).length
      await page.clock.fastForward(120_000)
      assert.equal((await stats(page, 'job')).length, polls, 'в закрытом окне запросов хода нет')

      // Открыли снова: операция вернулась, окно продолжило опрос.
      await openImport(page)
      await waitPhase(page, 'running')
      assert.match(await op(page).innerText(), /восстановлено/)
      await advanceJob(page)
      await page.clock.fastForward(6000)
      await waitPhase(page, 'succeeded')
      await page.keyboard.press('Escape')

      // Перезагрузка страницы посреди загрузки: попытка лежит в sessionStorage, ход читается заново.
      await openImport(page)
      await plan(page, { applies: ['cp-2'] })
      await chooseFile(page, nameOf(2), 4096)
      await send(page)
      await waitPhase(page, 'queued')
      await page.reload()
      await page.locator('table.compact-table tbody tr.table-row').first().waitFor({ timeout: 60000 })
      await openImport(page)
      await waitPhase(page, 'queued')
      assert.match(await op(page).innerText(), /восстановлено/)
      await step(page, 'running')
      await step(page, 'succeeded')
      assert.deepEqual(await op(page).locator('.cpfi-counter dd').allInnerTexts(), ['1', '1', '0', '0'])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('потеря ответа 202 после коммита: задание найдено по ключу (дубликата нет), в том числе при паузе приёма', async () => {
    const { page, errors, close } = await openPage(q())
    try {
      await openImport(page)
      await page.evaluate(() => window.__focusImports.loseNext())
      await chooseFile(page)
      await send(page)
      await waitPhase(page, 'queued')
      assert.equal((await stats(page, 'import')).length, 1)
      assert.equal((await stats(page, 'find')).length, 1, 'найдено по ключу сразу после потери ответа')
      assert.equal((await stats(page, 'find'))[0].id, (await stats(page, 'import'))[0].id, 'тот же ключ')
      assert.equal(await page.evaluate(() => Object.keys(window.__focusImports.jobs).length), 1)

      // Приём встал на паузу после коммита: POST при паузе 503, а поиск и ход читаются.
      await page.evaluate(() => window.__focusImports.loseNext({ pause: true }))
      await chooseFile(page, nameOf(2), 4096)
      await waitPhase(page, 'ready')
      await act(page, 'send').click()
      await page.waitForFunction(() => window.__focusStats.requests.filter((r) => r.kind === 'find').length === 2)
      await page.waitForFunction(() => document.querySelectorAll('.cpfi-op[data-phase="queued"]').length === 2)
      assert.equal(await page.evaluate(() => Object.keys(window.__focusImports.jobs).length), 2)
      const posts = (await stats(page, 'import')).length
      assert.equal(posts, 2, 'при паузе POST не повторялся')
      assert.deepEqual((await stats(page, 'find')).map((r) => r.status), [200, 200])
      await advanceJob(page)
      await page.clock.fastForward(6000)
      assert.ok((await stats(page, 'job')).length >= 1, 'ход читается при паузе приёма')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('приём на паузе (503): выключенный приём — решение администратора (без «Повторите через»), «Повторить» после включения создаёт задание; «исход неизвестен» отделён от отказа', async () => {
    const { page, errors, close } = await openPage(q())
    try {
      await openImport(page)
      await page.evaluate(() => window.__focusImports.pause(true))
      await chooseFile(page)
      await send(page)
      await waitPhase(page, 'refused')
      // Выключенный приём — решение выкладки: свой текст, без паузы «Повторите через N с», попытка не хранится.
      assert.match(await op(page).innerText(), /Приём файлов Контур\.Фокуса сейчас выключен администратором/)
      assert.doesNotMatch(await op(page).innerText(), /Повторите через/)
      assert.equal((await stats(page, 'find')).length, 0, 'отказ — не потеря ответа')
      const key = (await stats(page, 'import'))[0].id
      await page.evaluate(() => window.__focusImports.pause(false))
      await act(page, 'retry').click()
      await waitPhase(page, 'queued')
      const imports = await stats(page, 'import')
      assert.equal(imports.length, 2)
      assert.notEqual(imports[1].id, key, 'забытая попытка — новый ключ повтора (задание не создавалось)')
      assert.equal(await page.evaluate(() => Object.keys(window.__focusImports.jobs).length), 1)

      // Допуск СУ-10 закрыт (403 OSP_SSO_REAUTH_REQUIRED): «войдите заново», отдельное сообщение, без повторов и поиска по ключу.
      await page.evaluate(() => window.__focusImports.reauth('OSP_SSO_REAUTH_REQUIRED'))
      await chooseFile(page, nameOf(2), 4100)
      await waitPhase(page, 'ready', 0)
      await act(page, 'send').click()
      await waitPhase(page, 'stopped', 0)
      assert.match(await op(page).innerText(), /Доступ через СУ-10 закрыт или истёк: войдите заново/)
      assert.equal((await stats(page, 'find')).length, 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('отказ сервера (503 OSP_BUSY): закрыть и открыть окно — «не принято» без «исхода неизвестен» и поиска по ключу, тот же файл уходит прежним ключом; «Убрать» — записи после открытия нет', async () => {
    const { page, errors, close } = await openPage(q())
    try {
      await openImport(page)
      await page.evaluate(() => window.__focusImports.refuse({ status: 503, code: 'OSP_BUSY', retryAfter: 5 }))
      await chooseFile(page)
      await send(page)
      await waitPhase(page, 'refused')
      assert.match(await op(page).innerText(), /Повторите через 5 с/)
      const key = (await stats(page, 'import'))[0].id
      await page.keyboard.press('Escape')
      await dialog(page).waitFor({ state: 'detached' })

      await openImport(page)
      await waitPhase(page, 'refused')
      const text = await op(page).innerText()
      assert.match(text, /Сервер не принял файл, задание не создано/)
      assert.doesNotMatch(text, /Исход неизвестен|связь оборвалась/)
      assert.equal((await stats(page, 'find')).length, 0, 'искать по ключу нечего: задание не создавалось')
      assert.equal(await act(page, 'retry').count(), 0, 'файла в окне нет: «Повторить» недоступна')

      // Тот же файл и дата: операции сливаются, отправка — прежним ключом.
      await page.evaluate(() => window.__focusImports.refuse(null))
      await chooseFile(page)
      await waitPhase(page, 'ready')
      await act(page, 'send').click()
      await waitPhase(page, 'queued')
      assert.equal(await page.locator('.cpfi-op').count(), 1)
      const imports = await stats(page, 'import')
      assert.equal(imports.at(-1).id, key)

      // «Убрать» у отказа: после закрытия и открытия записи нет.
      await page.evaluate(() => window.__focusImports.refuse({ status: 503, code: 'OSP_BUSY', retryAfter: 5 }))
      await chooseFile(page, nameOf(2), 3000)
      await waitPhase(page, 'ready', 0)
      await act(page, 'send').click()
      await waitPhase(page, 'refused', 0)
      await act(page, 'dismiss').click()
      await page.keyboard.press('Escape')
      await dialog(page).waitFor({ state: 'detached' })
      await openImport(page)
      assert.equal(await page.locator('.cpfi-op[data-phase="refused"]').count(), 0, 'убранный отказ не вернулся')
      assert.equal((await stats(page, 'find')).length, 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Прервать передачу»: во время отправки запрос отменяется, ключ остаётся, исход неизвестен; следующее открытие находит принятое сервером задание по ключу; при проверке файла операция снимается', async () => {
    const { page, errors, close } = await openPage(q())
    try {
      await openImport(page)
      // Подменный сервер принимает запрос сразу, а ответ удерживает: прерывание — это потерянный ответ уже созданного задания.
      await page.evaluate(() => window.__focusImports.holdPost())
      await chooseFile(page)
      await send(page)
      await page.waitForFunction(() => window.__focusStats.requests.some((r) => r.kind === 'import'))
      assert.equal(await phaseOf(page), 'sending')
      assert.equal(await dialog(page).locator('.sh-dialog__close').isDisabled(), true, 'окно закрыть нельзя, прервать передачу — можно')
      await act(page, 'cancel').click()
      await waitPhase(page, 'unknown')
      assert.match(await op(page).innerText(), /Передача прервана/)
      assert.equal(await act(page, 'check').count(), 1, 'можно проверить ещё раз')
      assert.equal(await act(page, 'resend').count(), 1, 'файл в окне есть: можно отправить снова')
      assert.equal(await dialog(page).locator('.sh-dialog__close').isDisabled(), false, 'после прерывания окно снова закрывается')
      assert.equal(await page.evaluate(() => Object.keys(window.__focusImports.jobs).length), 1, 'сервер успел принять файл')

      // Запись осталась: закрыли, открыли — поиск по ключу прерванной отправки находит задание.
      const key = (await stats(page, 'import'))[0].id
      await page.keyboard.press('Escape')
      await dialog(page).waitFor({ state: 'detached' })
      await openImport(page)
      await waitPhase(page, 'queued')
      const finds = await stats(page, 'find')
      assert.equal(finds.length, 1)
      assert.equal(finds[0].id, key, 'поиск идёт по ключу прерванной отправки')
      assert.equal(await page.locator('.cpfi-op').count(), 1)

      // Проверка файла: отпечаток ещё считается — операция снимается кнопкой, файл не отправляется.
      await page.evaluate(() => { window.__digestHold = new Promise((resolve) => { window.__digestRelease = resolve }) })
      await chooseFile(page, nameOf(2), 3000)
      await waitPhase(page, 'checking', 0)
      await act(page, 'cancel', 0).click()
      assert.equal(await page.locator('.cpfi-op').count(), 1)
      await page.evaluate(() => { window.__digestHold = null; window.__digestRelease() })
      assert.equal(await page.locator('.cpfi-op').count(), 1, 'прерванная проверка не оживает')
      assert.equal((await stats(page, 'import')).length, 1, 'файл после прерывания проверки не отправлен')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('истёкший результат: итог больше не хранится — отдельное сообщение, опрос остановлен, после перезагрузки не возвращается', async () => {
    const { page, errors, close } = await openPage(q())
    try {
      await openImport(page)
      await chooseFile(page)
      await send(page)
      await waitPhase(page, 'queued')
      await page.evaluate(() => window.__focusImports.expire())
      await page.clock.fastForward(6000)
      await waitPhase(page, 'gone')
      assert.match(await op(page).innerText(), /Результат больше не хранится/)
      const polls = (await stats(page, 'job')).length
      await page.clock.fastForward(60_000)
      assert.equal((await stats(page, 'job')).length, polls)
      await page.reload()
      await page.locator('table.compact-table tbody tr.table-row').first().waitFor({ timeout: 60000 })
      await openImport(page)
      assert.equal(await page.locator('.cpfi-op').count(), 0, 'завершённая попытка не восстанавливается')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('смена учётки: во время вычисления отпечатка, во время ожидания 202, перед отправкой (сессия), 409 OSP_SESSION_MISMATCH — операция остановлена', async () => {
    const { page, errors, close } = await openPage(q())
    try {
      // 1. Во время вычисления отпечатка.
      await openImport(page)
      await page.evaluate(() => { window.__digestHold = new Promise((resolve) => { window.__digestRelease = resolve }) })
      await chooseFile(page)
      await waitPhase(page, 'checking')
      await page.evaluate(() => { window.__testRole.user = { id: 'user-2', email: 'second@example.invalid' } })
      await page.evaluate(() => { window.__digestHold = null; window.__digestRelease() })
      await waitPhase(page, 'stopped')
      assert.match(await op(page).innerText(), /Учётная запись или сессия изменилась/)
      assert.equal((await stats(page, 'import')).length, 0)
      assert.equal(await op(page).locator('.cpfi-step').count(), 0)
      await page.evaluate(() => { window.__testRole.user = { id: 'user-1', email: 'test@example.invalid' } })
      await act(page, 'dismiss').click()

      // 2. Во время ожидания 202: запрос принят сервером и удержан; учётка сменилась; ответ не показывается.
      await page.evaluate(() => window.__focusImports.holdPost())
      await chooseFile(page, nameOf(2), 3000)
      await send(page)
      await page.waitForFunction(() => window.__focusStats.requests.some((r) => r.kind === 'import'))
      assert.equal(await phaseOf(page), 'sending')
      assert.equal(await dialog(page).locator('.sh-dialog__close').isDisabled(), true, 'пока идёт отправка, окно не закрыть')
      await page.keyboard.press('Escape')
      assert.equal(await dialog(page).count(), 1, 'Escape в занятом состоянии не закрывает окно')
      await page.evaluate(() => { window.__testRole.user = { id: 'user-2', email: 'second@example.invalid' } })
      await page.evaluate(() => window.__focusImports.releasePost())
      await waitPhase(page, 'stopped')
      assert.equal(await op(page).locator('.cpfi-step').count(), 0, 'ответ новой учётке не показан')
      assert.equal((await stats(page, 'job')).length, 0, 'ход чужого задания не читается')
      await page.evaluate(() => { window.__testRole.user = { id: 'user-1', email: 'test@example.invalid' } })
      await act(page, 'dismiss').click()

      // 3. Отметка CSRF-сессии сменилась между выбором и отправкой (тот же сотрудник, новая сессия).
      // Cookie __Host-… с Secure на http-стенде браузер не примет: чтение document.cookie подменено (значение — window.__cookies).
      await page.evaluate((name) => {
        Object.defineProperty(document, 'cookie', { configurable: true, get: () => window.__cookies ?? '', set: () => {} })
        window.__cookies = `other=1; ${name}=session-a`
      }, CSRF)
      assert.ok((await page.evaluate(() => document.cookie)).includes('session-a'), 'отметка сессии доступна')
      await chooseFile(page, nameOf(3), 3500)
      await waitPhase(page, 'ready')
      await page.evaluate((name) => { window.__cookies = `other=1; ${name}=session-b` }, CSRF)
      const importsBefore = (await stats(page, 'import')).length
      await act(page, 'send').click()
      await waitPhase(page, 'stopped')
      assert.equal((await stats(page, 'import')).length, importsBefore, 'в сеть ничего не ушло')
      await act(page, 'dismiss').click()

      // 4. Сервер видит другую сессию (ожидаемый UUID не совпал): 409, отказ до чтения тела.
      await page.evaluate(() => { window.__focusServerUser = 'user-9' })
      await chooseFile(page, nameOf(4), 3600)
      await send(page)
      await waitPhase(page, 'stopped')
      assert.match(await op(page).innerText(), /Сессия изменилась/)
      assert.equal((await stats(page, 'import')).at(-1).status, 409)
      assert.equal(await page.evaluate(() => Object.keys(window.__focusImports.jobs).length), 1, 'отказанный POST задания не создал (кроме принятого в п. 2)')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('итог: несколько причин у строки, страницы причин и отсечение списка, нуль обновлений, уже актуальные карточки, ошибка файла', async () => {
    const { page, errors, close } = await openPage(q())
    try {
      await openImport(page)
      // Длинный список: строка 4 — две причины, ещё 249 строк; сохранённая часть списка короче счётчиков.
      const skips = [{ row: 4, code: 'inn_invalid', field: 'inn' }, { row: 4, code: 'kpp_invalid', field: 'kpp' }, { row: 8, code: 'mystery_code', field: null }]
      for (let row = 9; row < 258; row += 1) skips.push({ row, code: 'card_not_found', field: null })
      await plan(page, {
        applies: ['cp-1'], skips, skipsTruncated: true, storedSkips: skips.length,
        result: { v: 1, sheet: 'Список организаций', rows: 30000, updated: 1, unchanged: 0, skipped: 29999, codes: { card_not_found: 29997, inn_invalid: 1, kpp_invalid: 1, mystery_code: 1 }, skipsTruncated: true, missingOptional: [] },
      })
      await chooseFile(page, nameOf(1), 5000)
      await send(page)
      await waitPhase(page, 'queued')
      await step(page, 'running')
      await step(page, 'succeeded')
      assert.deepEqual((await op(page).locator('.cpfi-counter dd').allInnerTexts()).map((t) => t.replace(/\s/g, '')), ['30000', '1', '0', '29999'])
      assert.match(await op(page).innerText(), /Счётчики и сводка по причинам полные, а список строк ниже — только сохранённая часть/)
      const row4 = await op(page).locator('.cpfi-skip[data-row="4"] .cpfi-skip__reasons li').allInnerTexts()
      assert.deepEqual(row4, ['Значение в столбце «ИНН» не принято', 'Значение в столбце «КПП» не принято'])
      assert.equal(await op(page).locator('.cpfi-skip[data-row="8"] li').innerText(), 'Причина пропуска не распознана')
      const rows = () => op(page).locator('.cpfi-skip').count()
      assert.equal(await rows(), 100 - 1, '100 записей первой страницы (у строки 4 их две)')
      const more = op(page).locator('.cpfi-more .btn-secondary')
      await more.click()
      await page.waitForFunction(() => document.querySelectorAll('.cpfi-skip').length > 100)
      assert.equal(await rows(), 199)
      await more.click()
      await page.waitForFunction(() => document.querySelectorAll('.cpfi-skip').length > 200)
      assert.equal(await rows(), 251, 'все 252 записи: 251 строка, у строки 4 две причины')
      assert.equal(await op(page).locator('.cpfi-more').count(), 0, 'последняя страница — кнопки больше нет')
      assert.match(await op(page).locator('.cpfi-codes').innerText(), /29\s997\s+В реестре нет карточки с таким ИНН/)
      await act(page, 'dismiss').click()

      // Успех с нулём обновлений: файл прочитан, причины — в пропусках; вкладки не трогает.
      const cardReads = await page.evaluate(() => window.__focusStats.card().length)
      await plan(page, { applies: [], skips: [{ row: 2, code: 'card_not_found', field: null }] })
      await chooseFile(page, nameOf(2), 5100)
      await send(page)
      await waitPhase(page, 'queued')
      await step(page, 'running')
      await step(page, 'succeeded')
      assert.deepEqual(await op(page).locator('.cpfi-counter dd').allInnerTexts(), ['1', '0', '0', '1'])
      assert.match(await op(page).innerText(), /Файл прочитан без ошибок, но ни одна карточка не обновлена/)
      assert.equal(await page.evaluate(() => window.__focusStats.card().length), cardReads, 'нуль обновлений — отчёт карточек не перечитывается')
      await act(page, 'dismiss').click()

      // Всё уже актуально.
      await plan(page, { applies: [], unchanged: 3 })
      await chooseFile(page, nameOf(3), 5200)
      await send(page)
      await waitPhase(page, 'queued')
      await step(page, 'running')
      await step(page, 'succeeded')
      assert.match(await op(page).innerText(), /изменений нет: во всех найденных карточках уже есть такой отчёт/)
      await act(page, 'dismiss').click()

      // Ошибка файла — другое пояснение, чем «успех с нулём».
      await plan(page, { steps: ['queued', 'failed'], errorCode: 'sheet_missing' })
      await chooseFile(page, nameOf(4), 5300)
      await send(page)
      await waitPhase(page, 'queued')
      await step(page, 'failed')
      assert.match(await op(page).innerText(), /Файл не принят в работу\. В файле нет ни листа «Список организаций».*ни листа «Сводка и история»/)
      assert.match(await op(page).innerText(), /Номер задания для администратора/)
      assert.equal(await op(page).locator('.cpfi-counter').count(), 0)
      await act(page, 'dismiss').click()

      // Отказ воркера по правам сотрудника: понятный текст, терминально.
      await plan(page, { steps: ['queued', 'failed'], errorCode: 'actor_forbidden' })
      await chooseFile(page, nameOf(6), 5350)
      await send(page)
      await waitPhase(page, 'queued')
      await step(page, 'failed')
      assert.match(await op(page).innerText(), /права или допуск перестали действовать.*Карточки не изменены\. Войдите заново или обратитесь к администратору/s)
      await act(page, 'dismiss').click()

      // Неизвестный код ошибки — общий текст.
      await plan(page, { steps: ['queued', 'failed'], errorCode: 'future_code_7' })
      await chooseFile(page, nameOf(5), 5400)
      await send(page)
      await waitPhase(page, 'queued')
      await step(page, 'failed')
      assert.match(await op(page).innerText(), /код ошибки сервера не распознан\)\. Карточки не изменены\..*Код: future_code_7/s)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('файл без даты в имени: поле даты; без неё «Отправить» недоступна; несуществующая дата в имени и не .xlsx — отказ без отправки', async () => {
    const { page, errors, close } = await openPage(q())
    try {
      await openImport(page)
      await chooseFile(page, 'выгрузка.xlsx')
      await waitPhase(page, 'ready')
      assert.equal(await act(page, 'send').isDisabled(), true)
      const input = op(page).locator('input[type="date"]')
      assert.equal(await input.getAttribute('max'), day(0))
      await input.fill(day(2))
      assert.equal(await act(page, 'send').isDisabled(), false)
      await act(page, 'send').click()
      await waitPhase(page, 'queued')
      const job = await page.evaluate(() => Object.values(window.__focusImports.jobs)[0])
      assert.equal(job.reportDate, day(2))
      assert.equal(job.fileName, 'выгрузка.xlsx')
      await chooseFile(page, 'Мои_контрагенты-2026-02-30.xlsx')
      await waitPhase(page, 'invalid', 0)
      assert.match(await op(page).innerText(), /несуществующая дата/)
      await act(page, 'dismiss').click()
      await chooseFile(page, 'таблица.xls')
      await waitPhase(page, 'invalid', 0)
      assert.match(await op(page).innerText(), /Нужен файл XLSX/)
      assert.equal((await stats(page, 'import')).length, 1)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('клавиатура: Enter на «Импорт» открывает окно, Tab и Shift+Tab ходят по кругу внутри, Escape закрывает и возвращает фокус на кнопку', async () => {
    const { page, errors, close } = await openPage(q())
    try {
      await importButton(page).focus()
      await page.keyboard.press('Enter')
      await dialog(page).waitFor()
      const inside = () => page.evaluate(() => !!document.activeElement?.closest('.sh-dialog'))
      for (let i = 0; i < 6; i += 1) { await page.keyboard.press('Tab'); assert.ok(await inside(), `Tab ${i}`) }
      for (let i = 0; i < 6; i += 1) { await page.keyboard.press('Shift+Tab'); assert.ok(await inside(), `Shift+Tab ${i}`) }
      await page.keyboard.press('Enter') // Enter на сфокусированном пункте — выбор сценария (первый — прежний импорт)
      // Прежнее окно «Инструкция» открыто (первый пункт выбран): закрываем его и идём путём Контур.Фокуса.
      await page.locator('.modal .btn-secondary', { hasText: 'Отмена' }).click()
      await importButton(page).focus()
      await page.keyboard.press('Enter')
      await dialog(page).waitFor()
      await page.keyboard.press('Tab')
      await page.keyboard.press('Enter')
      await page.locator('[data-action="pick"]').waitFor()
      assert.ok(await page.evaluate(() => document.activeElement?.matches('[data-action="pick"]')), 'после выбора сценария фокус — на «Выбрать файл»')
      await page.keyboard.press('Escape')
      await dialog(page).waitFor({ state: 'detached' })
      await page.waitForFunction(() => document.activeElement?.matches('.toolbar-actions .btn-import'))
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('чужое модальное окно поверх импорта (вход после истёкшей сессии): Tab остаётся в нём, Escape импорт не закрывает; снято — Escape снова закрывает', async () => {
    const { page, errors, close } = await openPage(q())
    try {
      await openImport(page)
      await page.evaluate(() => {
        const box = document.createElement('div')
        box.id = 'foreign-modal'
        box.setAttribute('role', 'dialog')
        box.setAttribute('aria-modal', 'true')
        box.style.cssText = 'position:fixed;inset:0;z-index:3000;background:rgba(0,0,0,.4)'
        box.innerHTML = '<button id="f1" type="button">Один</button><button id="f2" type="button">Два</button>'
        document.body.append(box)
        document.getElementById('f1').focus()
      })
      await page.keyboard.press('Tab')
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'f2', 'Tab не увёл фокус под подложку, в окно импорта')
      await page.keyboard.press('Escape')
      assert.equal(await dialog(page).count(), 1, 'Escape в чужом окне импорт не закрывает')
      // Фокус на странице (клик по подложке чужого окна), чужое окно сверху: клавиши импорта тоже не трогают.
      await page.evaluate(() => document.activeElement?.blur())
      await page.keyboard.press('Tab')
      assert.equal(await page.evaluate(() => !!document.activeElement?.closest('.sh-dialog')), false, 'Tab при фокусе на странице не затягивает фокус в импорт под чужим окном')
      await page.keyboard.press('Escape')
      assert.equal(await dialog(page).count(), 1)
      await page.evaluate(() => document.getElementById('foreign-modal').remove())
      await dialog(page).focus()
      await page.keyboard.press('Escape')
      await dialog(page).waitFor({ state: 'detached' })
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  const contrastCheck = () => {
    const parse = (css) => {
      const m = /^rgba?\(([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+%?))?\)$/.exec(css.trim()) || /^color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)(?: \/ ([\d.e-]+%?))?\)$/.exec(css.trim())
      if (!m) throw new Error(`цвет не разобран: ${css}`)
      const scale = css.startsWith('color(') ? 255 : 1
      return [+m[1] * scale, +m[2] * scale, +m[3] * scale, m[4] == null ? 1 : (m[4].endsWith('%') ? parseFloat(m[4]) / 100 : +m[4])]
    }
    const over = (top, bottom) => {
      const a = top[3] + bottom[3] * (1 - top[3])
      return [0, 1, 2].map((i) => (top[i] * top[3] + bottom[i] * bottom[3] * (1 - top[3])) / a).concat(a)
    }
    const lum = ([r, g, b]) => {
      const f = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
    }
    const bgOf = (el) => {
      const layers = []
      for (let node = el; node; node = node.parentElement) {
        layers.push(parse(getComputedStyle(node).backgroundColor))
        if (layers.at(-1)[3] >= 1) break
      }
      return layers.reduceRight((acc, layer) => (acc ? over(layer, acc) : layer), null)
    }
    const bad = []
    for (const el of document.querySelectorAll('.sh-dialog *')) {
      if (el.disabled || el.closest('[aria-hidden="true"]') || el.closest('.ui-sr-only')) continue
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())
      if (!own) continue
      const rect = el.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) continue
      const bg = bgOf(el)
      const fg = over(parse(getComputedStyle(el).color), bg)
      const [hi, lo] = [lum(fg), lum(bg)].sort((a, b) => b - a)
      const ratio = (hi + 0.05) / (lo + 0.05)
      if (ratio < 4.5) bad.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)} «${el.textContent.trim().slice(0, 30)}» ${ratio.toFixed(2)}`)
    }
    return bad
  }

  const layouts = [{ name: 'wide-1440', viewport: { width: 1440, height: 900 }, phone: false }, { name: 'phone-390', viewport: { width: 390, height: 844 }, phone: true }, { name: 'phone-320', viewport: { width: 320, height: 640 }, phone: true }]
  for (const layout of layouts) {
    it(`${layout.name}: окно и итог в обеих темах без горизонтальной прокрутки, счётчики и причины вертикально на телефоне, контраст ≥ 4,5:1`, async () => {
      const { page, errors, close } = await openPage(q(), { viewport: layout.viewport, phone: layout.phone })
      try {
        await openImport(page, { phone: layout.phone })
        const skips = [{ row: 4, code: 'inn_invalid', field: 'inn' }, { row: 4, code: 'kpp_invalid', field: 'kpp' }, { row: 6, code: 'card_ambiguous', field: null }, { row: 9, code: 'same_date_conflict', field: null }]
        await plan(page, {
          applies: ['cp-1'], skips, skipsTruncated: true, storedSkips: skips.length,
          result: { v: 1, sheet: 'Список организаций', rows: 12345, updated: 8, unchanged: 12, skipped: 4, codes: { inn_invalid: 1, kpp_invalid: 1, card_ambiguous: 1, same_date_conflict: 1 }, skipsTruncated: true, missingOptional: [] },
        })
        await chooseFile(page, 'Мои_контрагенты-очень-длинное-имя-файла-для-проверки-переноса-строк-на-узком-экране.xlsx', 3000)
        await page.locator('.cpfi-op').first().waitFor()
        const overflow = () => page.evaluate(() => {
          const box = document.querySelector('.sh-dialog')
          const body = document.querySelector('.sh-dialog__body')
          const wide = [...box.querySelectorAll('*')].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > window.innerWidth + 1 || r.left < -1) })
            .map((el) => `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)}`)
          return { doc: document.documentElement.scrollWidth - window.innerWidth, body: body.scrollWidth - body.clientWidth, wide }
        })
        // У файла с длинным именем даты нет: вводим её и отправляем.
        await waitPhase(page, 'ready')
        await op(page).locator('input[type="date"]').fill(day(1))
        await press(page, act(page, 'send'))
        await waitPhase(page, 'queued')
        await step(page, 'running')
        for (const theme of ['light', 'dark']) {
          await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
          assert.deepEqual(await overflow(), { doc: 0, body: 0, wide: [] }, `ход, ${theme}`)
          assert.deepEqual(await page.evaluate(contrastCheck), [], `контраст, ход, ${theme}`)
          await page.screenshot({ path: path.join(SHOTS, `${layout.name}-${theme}-running.png`) })
        }
        await step(page, 'succeeded')
        for (const theme of ['light', 'dark']) {
          await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
          assert.deepEqual(await overflow(), { doc: 0, body: 0, wide: [] }, `итог, ${theme}`)
          assert.deepEqual(await page.evaluate(contrastCheck), [], `контраст, итог, ${theme}`)
          const geometry = await page.evaluate(() => {
            const box = (el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), bottom: Math.round(r.bottom) } }
            const counters = [...document.querySelectorAll('.cpfi-counter')].map(box)
            const skip = document.querySelector('.cpfi-skip[data-row="4"]')
            return {
              counters, dialog: box(document.querySelector('.sh-dialog')), width: window.innerWidth,
              rowAbove: box(skip.querySelector('.cpfi-skip__row')).bottom <= box(skip.querySelector('.cpfi-skip__reasons')).top + 1,
            }
          })
          if (layout.phone) {
            assert.ok(geometry.counters.every((c, i) => i === 0 || (c.left === geometry.counters[0].left && c.top >= geometry.counters[i - 1].bottom - 1)), `счётчики вертикально, ${theme}: ${JSON.stringify(geometry.counters)}`)
            assert.ok(geometry.rowAbove, `номер строки над причинами, ${theme}`)
            assert.equal(geometry.dialog.left, 0, 'на телефоне окно на весь экран')
          } else {
            assert.ok(geometry.counters.every((c) => c.top === geometry.counters[0].top), `счётчики в ряд, ${theme}`)
          }
          await page.screenshot({ path: path.join(SHOTS, `${layout.name}-${theme}-result.png`) })
        }
        // Выбор сценария и до загрузки файла.
        assert.deepEqual(errors, [])
      } finally { await close() }
    })
  }
})
