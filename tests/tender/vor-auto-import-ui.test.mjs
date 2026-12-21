// Вкладка «ВОР» экрана тендера сотрудника: автоимпорт книги Excel при загрузке в «Файлы ВОР» и честное пустое состояние
// (стенд tests/tender/ui, данные ?screen=1: у tender-1 90 позиций и файл «ВОР Корпус 1.xlsx» в двух версиях; функция базы
// tender_estimate_replace подменена той же логикой, что в estimate-versions-ui.test.mjs, — вызовы с p_document видны в
// window.__estimateCalls).
// Проверяем: загрузка книги → окно импорта → сохранение с p_document; две книги — окна по очереди («Отмена» → следующая); PDF — окна нет;
// новая версия книги — окно; без права правки — ни окна, ни кнопки «Загрузить позиции из …»; состав ведёт EstiMat — подсказка вместо
// окна; пустое состояние: файлов нет → «ВОР ещё не загружен», файл есть, позиций нет → честный текст и кнопка с p_document; сводка вкладки.
// Окно «ВОРы и РД» и страница «ВОР» без изменений — estimat-vor-book.test.mjs, tender-screen.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import * as XLSX from 'xlsx'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const BASE = 'screen=1&items=90&cps=6'
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const LIVE_HINT = 'Состав ВОР ведёт EstiMat — загрузите выпуск в карточке связи'
const UNKNOWN_HINT = 'Не удалось проверить связь с EstiMat — загрузите позиции позже или через «Импорт из Excel»'
const LIVE_ROUTE = '/tenders/tender-1?tab=package&sub=vor'

// Подмена функции замены: версия, которую видел пользователь; вызовы — в window.__estimateCalls (с p_document, если он передан).
function installFakeReplace() {
  window.__estimateCalls = []
  let n = 0
  window.__fakeRpc = window.__fakeRpc || {}
  window.__fakeRpc.tender_estimate_replace = (args) => {
    window.__estimateCalls.push(JSON.parse(JSON.stringify(args)))
    const all = window.__fakeDb.tender_estimate_items
    const name = args.p_estimate_name
    const meta = window.__fakeDb.tender_estimate_versions || (window.__fakeDb.tender_estimate_versions = [])
    const mv = meta.find((v) => v.tender_id === args.p_tender && v.estimate_name === name && v.superseded_at == null)
    if ((mv?.id || null) !== args.p_expected_version) {
      return { data: null, error: { code: '40001', hint: 'expected_version', message: `tender_estimate_stale: ВОР «${name}» уже изменили` } }
    }
    for (const r of all.filter((x) => x.tender_id === args.p_tender && (x.estimate_name || 'Основная смета') === name && !x.superseded_at)) all.splice(all.indexOf(r), 1)
    if (mv) meta.splice(meta.indexOf(mv), 1)
    const v = args.p_rows.length ? `ver-${++n}` : null
    if (v) meta.push({ id: v, tender_id: args.p_tender, estimate_name: name, seq: 1, rows_count: args.p_rows.length, created_at: '2026-12-10T12:00:00+03:00', superseded_at: null })
    window.__fakeTouch('tender_estimate_versions'); window.__fakeTouch('tender_estimate_items')
    args.p_rows.forEach((r, i) => all.push({ ...r, id: `${v}-${i}`, tender_id: args.p_tender, estimate_name: name, version_id: v, superseded_at: null }))
    return { data: { version_id: v, seq: v ? 1 : null, rows: args.p_rows.length, previous_version_id: mv?.id || null, previous_seq: null,
      previous_kept: false, kp_counterparties: 0 }, error: null }
  }
}

// Книга Excel: лист «ВОР», шапка и позиции (имена — по аргументу).
function workbook(names) {
  const aoa = [['№', 'Код', 'Наименование', 'Ед. изм.', 'Объём работ', 'Объём материалов'],
    ...names.map((n, i) => [i + 1, `К-${i + 1}`, n, 'м2', 10 + i, null])]
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'ВОР')
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
}
const xlsxFile = (name, names = ['Позиция 1', 'Позиция 2', 'Позиция 3']) => ({ name, mimeType: XLSX_TYPE, buffer: workbook(names) })
const pdfFile = (name) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') })

describe('Вкладка «ВОР»: автоимпорт книги Excel и пустое состояние', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 900000 }, () => {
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

  // query — параметры стенда; route — адрес внутри стенда; live=true — стенд живых ВОР (EstiMat), без данных ?screen=1.
  const open = async ({ query = '', route = '/tenders/tender-1', live = false, width = 1280 } = {}) => {
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Europe/Moscow', viewport: { width, height: 900 } })
    const page = await context.newPage()
    page.setDefaultTimeout(30000)
    const errors = []
    const dialogs = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', (d) => { dialogs.push(d.message()); d.accept() })
    const base = live ? 'liveVor=1&items=18&cps=2' : BASE
    await page.goto(`${stand.url}?route=${encodeURIComponent(route)}&${base}&latency=0${query ? `&${query}` : ''}`)
    await page.locator('.tsc-head').first().waitFor({ timeout: 120000 })
    await page.locator('.estimate-table').first().waitFor({ timeout: 120000 })
    await page.evaluate(installFakeReplace)
    // Строки tender-1 получают версии (по ВОР), как после миграции 20270317: запись и перечитывание идут версионным путём.
    if (!live) {
      await page.evaluate(() => {
        const all = window.__fakeDb.tender_estimate_items
        const groups = new Map()
        for (const r of all.filter((x) => x.tender_id === 'tender-1')) {
          Object.assign(r, { version_id: `v-${r.estimate_name}`, superseded_at: null })
          // Версию «Корпус 1» загрузили из вложения «ВОР Корпус 1.xlsx» (s3_document_id, миграция 20270317); остальные — с компьютера.
          if (!groups.has(r.version_id)) groups.set(r.version_id, { id: r.version_id, tender_id: 'tender-1', estimate_name: r.estimate_name, seq: 1, rows_count: 0, superseded_at: null, created_at: '2026-12-01T10:00:00+03:00', s3_document_id: r.estimate_name === 'Корпус 1' ? 'doc-vor-1' : null })
          groups.get(r.version_id).rows_count++
        }
        window.__fakeDb.tender_estimate_versions = [...groups.values()]
        window.__fakeTouch('tender_estimate_versions'); window.__fakeTouch('tender_estimate_items')
      })
      await renav(page)
      await page.locator('.estimate-table').first().waitFor()
    }
    return { page, errors, dialogs, close: () => context.close().catch(() => {}) }
  }
  const settle = async (page) => {
    await page.waitForFunction(() => window.__supabaseStats.active === 0)
    await page.waitForTimeout(200)
    await page.waitForFunction(() => window.__supabaseStats.active === 0)
  }
  const renav = async (page, id = 'tender-1', via = 'tender-2') => {
    await page.evaluate(async ([to, away]) => {
      window.__navigate(`/tenders/${away}`)
      await new Promise((r) => setTimeout(r, 120))
      window.__navigate(`/tenders/${to}`)
    }, [id, via])
    await page.waitForTimeout(150)
    await settle(page)
  }
  const text = (s) => s.replace(/\s+/g, ' ').trim()
  // Без позиций ВОР у tender-1 (файлы остаются); withoutFiles — и без файлов ВОР.
  const clearEstimate = async (page, { withoutFiles = false } = {}) => {
    await page.evaluate((dropFiles) => {
      const d = window.__fakeDb
      d.tender_estimate_items = d.tender_estimate_items.filter((r) => r.tender_id !== 'tender-1')
      d.tender_estimate_versions = (d.tender_estimate_versions || []).filter((v) => v.tender_id !== 'tender-1')
      if (dropFiles) d.s3_documents = d.s3_documents.filter((x) => !(x.owner_id === 'tender-1' && (x.doc_category === 'vor_statement' || x.doc_category === 'vor')))
      window.__fakeTouch('tender_estimate_items'); window.__fakeTouch('tender_estimate_versions'); window.__fakeTouch('s3_documents')
    }, withoutFiles)
    await renav(page)
    await page.locator('.empty-state').waitFor()
  }
  const openFiles = async (page) => {
    await page.locator('.tsc-files-btn').click()
    const panel = page.locator('.tsc-files')
    await panel.locator('.s3-doc-toolbar').waitFor()
    return panel
  }
  const upload = async (panel, page, files) => {
    const chooser = page.waitForEvent('filechooser')
    await panel.getByRole('button', { name: 'Загрузить', exact: true }).click()
    await (await chooser).setFiles(files)
  }
  const importWindow = (page) => page.locator('.vor-import-form')
  const docName = (page) => importWindow(page).locator('input[type="text"]').first().inputValue()
  const calls = (page) => page.evaluate(() => window.__estimateCalls)
  const doc = (page, name) => page.evaluate((n) => window.__fakeDb.s3_documents.find((d) => d.owner_id === 'tender-1' && d.file_name === n) || null, name)
  const tabText = async (page) => text(await page.getByRole('tab', { name: /^Тендерный пакет/ }).innerText())
  // «Распознать» → «Сохранить ВОР в тендер».
  const parseAndSave = async (page) => {
    await page.getByRole('button', { name: 'Распознать' }).click()
    await page.getByRole('button', { name: 'Сохранить ВОР в тендер' }).click()
    await settle(page)
  }

  it('загрузка книги Excel в «Файлы ВОР» открывает окно импорта; сохранение передаёт p_document — id загруженного вложения', async () => {
    const { page, errors, dialogs, close } = await open()
    try {
      const panel = await openFiles(page)
      await upload(panel, page, xlsxFile('Новая книга.xlsx'))
      await importWindow(page).waitFor()
      assert.equal(await docName(page), 'Новая книга', 'название ВОР — имя файла без расширения')
      assert.match(await page.locator('.vor-import-modal h3').innerText(), /Импорт ВОР/)
      await parseAndSave(page)
      const [call] = await calls(page)
      const uploaded = await doc(page, 'Новая книга.xlsx')
      assert.ok(uploaded?.id, 'вложение создано')
      assert.deepEqual([call.p_tender, call.p_estimate_name, call.p_expected_version, call.p_document], ['tender-1', 'Новая книга', null, uploaded.id])
      assert.deepEqual(call.p_rows.map((r) => r.cost_name), ['Позиция 1', 'Позиция 2', 'Позиция 3'])
      assert.equal(dialogs.at(-1), 'ВОР «Новая книга» сохранён: 3 позиций.')
      assert.equal(await importWindow(page).count(), 0, 'после сохранения окон больше нет')
      assert.equal(await tabText(page), 'Тендерный пакет ВОР: файлов 2 · позиций 93 · РД 2 · ТЗ · График')

      // «Импорт из Excel» с компьютера — как прежде: без p_document.
      await page.locator('label', { hasText: '+ Добавить ВОР' }).locator('input[type="file"]').setInputFiles(xlsxFile('Ручная.xlsx', ['Одна']))
      await importWindow(page).waitFor()
      await parseAndSave(page)
      const manual = (await calls(page))[1]
      assert.equal(manual.p_estimate_name, 'Ручная')
      assert.ok(!('p_document' in manual), 'файл с компьютера не привязывается к вложению')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('две книги за одну загрузку: окна по очереди; «Отмена» на первой оставляет файл вложением и открывает вторую', async () => {
    const { page, errors, close } = await open()
    try {
      const panel = await openFiles(page)
      await upload(panel, page, [xlsxFile('Книга А.xlsx', ['А1']), xlsxFile('Книга Б.xlsx', ['Б1', 'Б2'])])
      await importWindow(page).waitFor()
      assert.equal(await docName(page), 'Книга А')
      await page.locator('.vor-import-actions').getByRole('button', { name: 'Отмена' }).click()
      await page.waitForFunction(() => document.querySelector('.vor-import-form')?.querySelector('input[type="text"]')?.value === 'Книга Б')
      assert.equal(await importWindow(page).count(), 1, 'окно одно за раз')
      await parseAndSave(page)
      const all = await calls(page)
      assert.equal(all.length, 1, 'сохранена только вторая книга')
      assert.deepEqual([all[0].p_estimate_name, all[0].p_document], ['Книга Б', (await doc(page, 'Книга Б.xlsx')).id])
      assert.ok(await doc(page, 'Книга А.xlsx'), 'отменённая книга осталась вложением')
      assert.equal(await importWindow(page).count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Отмена» на предпросмотре первой книги тоже ведёт ко второй; после сохранения второй окон нет', async () => {
    const { page, errors, close } = await open()
    try {
      const panel = await openFiles(page)
      await upload(panel, page, [xlsxFile('Книга В.xlsx', ['В1']), xlsxFile('Книга Г.xlsx', ['Г1'])])
      await importWindow(page).waitFor()
      assert.equal(await docName(page), 'Книга В')
      await page.getByRole('button', { name: 'Распознать' }).click()
      await page.getByRole('button', { name: 'Сохранить ВОР в тендер' }).waitFor()
      assert.equal(await importWindow(page).count(), 0, 'пока идёт предпросмотр первой, второе окно не открывается')
      await page.locator('.estimate-verify-actions').getByRole('button', { name: 'Отмена' }).click()
      await page.waitForFunction(() => document.querySelector('.vor-import-form')?.querySelector('input[type="text"]')?.value === 'Книга Г')
      await parseAndSave(page)
      assert.deepEqual((await calls(page)).map((c) => c.p_estimate_name), ['Книга Г'])
      assert.equal(await importWindow(page).count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('PDF в «Файлы ВОР» — только вложение: окна импорта нет; в смеси с Excel окно открывается только для книги', async () => {
    const { page, errors, dialogs, close } = await open()
    try {
      const panel = await openFiles(page)
      await upload(panel, page, pdfFile('Чертёж.pdf'))
      await panel.getByText('Чертёж.pdf').waitFor()
      await settle(page)
      await page.waitForTimeout(400)
      assert.equal(await importWindow(page).count(), 0, 'PDF не открывает импорт')
      assert.equal(await page.locator('.vor-import-modal').count(), 0)
      assert.equal((await calls(page)).length, 0)

      await upload(panel, page, [pdfFile('Схема.pdf'), xlsxFile('Смесь.xlsx', ['М1'])])
      await importWindow(page).waitFor()
      assert.equal(await docName(page), 'Смесь')
      await page.locator('.vor-import-actions').getByRole('button', { name: 'Отмена' }).click()
      await panel.getByText('Схема.pdf').waitFor()
      await page.waitForTimeout(300)
      assert.equal(await importWindow(page).count(), 0, 'после книги другого окна нет: PDF в очередь не попал')
      assert.deepEqual(dialogs, [], 'и «Ошибки чтения файла» от PDF тоже нет: разбор PDF как книги не начинался')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('новая версия книги с другим именем файла — тот же ВОР: в окне название прежнего ВОР, ВОР не прибавилось, позиции заменены, p_document — id новой версии', async () => {
    const { page, errors, close } = await open()
    try {
      const panel = await openFiles(page)
      const row = panel.locator('.s3-doc-table tbody tr', { has: page.locator('.s3-ver-file', { hasText: 'ВОР Корпус 1.xlsx' }) })
      await row.waitFor()
      const chooser = page.waitForEvent('filechooser')
      await row.getByRole('button', { name: /Загрузить новую версию/ }).click()
      await (await chooser).setFiles(xlsxFile('ВОР Корпус 1 изм.2.xlsx', ['Новая 1', 'Новая 2']))
      await importWindow(page).waitFor()
      assert.equal(await docName(page), 'Корпус 1', 'название ВОР, в который вошла прежняя версия книги, а не имя файла')
      assert.match(await importWindow(page).innerText(), /ВОР с таким названием уже есть — будет заменён/)
      await parseAndSave(page)
      const all = await calls(page)
      assert.equal(all.length, 1)
      const fresh = await doc(page, 'ВОР Корпус 1 изм.2.xlsx')
      assert.deepEqual([all[0].p_estimate_name, all[0].p_expected_version, all[0].p_document], ['Корпус 1', 'v-Корпус 1', fresh.id],
        'сохранение идёт с версией прежнего состава — новой версией того же ВОР')
      assert.deepEqual(all[0].p_rows.map((r) => r.cost_name), ['Новая 1', 'Новая 2'])
      assert.equal(fresh.version_group_id, 'vg-vor-1', 'загружена новой версией «ВОР Корпус 1.xlsx»')
      const state = await page.evaluate(() => ({
        names: window.__fakeDb.tender_estimate_versions.filter((v) => v.tender_id === 'tender-1' && v.superseded_at == null).map((v) => v.estimate_name).sort(),
        items: window.__fakeDb.tender_estimate_items.filter((r) => r.tender_id === 'tender-1' && r.estimate_name === 'Корпус 1').map((r) => r.cost_name),
        second: window.__fakeDb.tender_estimate_items.filter((r) => r.tender_id === 'tender-1' && r.estimate_name === 'ВОР Корпус 1 изм.2').length,
      }))
      assert.deepEqual(state.names, ['Корпус 1', 'Корпус 2', 'Паркинг'], 'число ВОР не выросло')
      assert.deepEqual(state.items, ['Новая 1', 'Новая 2'], 'позиции «Корпуса 1» заменены')
      assert.equal(state.second, 0, 'второго ВОР по имени файла нет')
      assert.equal(await tabText(page), 'Тендерный пакет ВОР: файлов 1 · позиций 62 · РД 2 · ТЗ · График')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('новая версия книги, из которой ВОР не загружался, — имя файла: отдельный ВОР', async () => {
    const { page, errors, close } = await open()
    try {
      await page.evaluate(() => {
        for (const v of window.__fakeDb.tender_estimate_versions) v.s3_document_id = null
        window.__fakeTouch('tender_estimate_versions')
      })
      const panel = await openFiles(page)
      const row = panel.locator('.s3-doc-table tbody tr', { has: page.locator('.s3-ver-file', { hasText: 'ВОР Корпус 1.xlsx' }) })
      await row.waitFor()
      const chooser = page.waitForEvent('filechooser')
      await row.getByRole('button', { name: /Загрузить новую версию/ }).click()
      await (await chooser).setFiles(xlsxFile('ВОР Корпус 1 изм.3.xlsx', ['Н1']))
      await importWindow(page).waitFor()
      assert.equal(await docName(page), 'ВОР Корпус 1 изм.3')
      await parseAndSave(page)
      const [call] = await calls(page)
      assert.deepEqual([call.p_estimate_name, call.p_expected_version, call.p_document], ['ВОР Корпус 1 изм.3', null, (await doc(page, 'ВОР Корпус 1 изм.3.xlsx')).id])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('без права правки: загрузки в «Файлы ВОР» нет, окна нет; в пустом состоянии «файл есть, позиций нет» — только текст, без кнопки', async () => {
    const { page, errors, close } = await open({ query: 'canEdit=0' })
    try {
      await clearEstimate(page)
      assert.equal(text(await page.locator('.empty-state > p').first().innerText()), 'Файл ВОР загружен, позиции из него не загружены')
      assert.equal(await page.getByRole('button', { name: /Загрузить позиции из/ }).count(), 0)
      assert.equal(await page.getByText('Импорт из Excel').count(), 0, 'кнопки импорта нет')
      assert.match(await page.locator('.empty-state .hint').innerText(), /с правом правки/)
      const panel = await openFiles(page)
      await panel.getByText('ВОР Корпус 1.xlsx').waitFor()
      assert.equal(await panel.getByRole('button', { name: 'Загрузить', exact: true }).count(), 0, 'без права правки грузить нечем')
      assert.equal(await importWindow(page).count(), 0)
      assert.equal((await calls(page)).length, 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('состав ведёт EstiMat: после загрузки книги с названием живого ВОР окна нет — подсказка; другая книга — окно как обычно', async () => {
    const { page, errors, close } = await open({ live: true, route: '/tenders/tender-1?tab=package&sub=vor' })
    try {
      const panel = await openFiles(page)
      await upload(panel, page, xlsxFile('Корпус 1.xlsx'))
      await page.locator('.lv-note[role="status"]', { hasText: LIVE_HINT }).waitFor()
      await panel.getByText('Корпус 1.xlsx').waitFor()
      await page.waitForTimeout(400)
      assert.equal(await importWindow(page).count(), 0, 'состав «Корпус 1» ведёт EstiMat — окна импорта нет')
      assert.equal(text(await page.locator('.lv-note[role="status"]').innerText()), `${LIVE_HINT} Скрыть`)
      assert.equal((await calls(page)).length, 0)

      // Книга с другим названием — обычный импорт; подсказка снимается.
      await upload(panel, page, xlsxFile('Отдельная книга.xlsx', ['О1']))
      await importWindow(page).waitFor()
      assert.equal(await docName(page), 'Отдельная книга')
      assert.equal(await page.locator('.lv-note[role="status"]').count(), 0, 'подсказка снята новой загрузкой')
      await page.locator('.vor-import-actions').getByRole('button', { name: 'Отмена' }).click()

      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('сводка EstiMat ещё читается: книги ждут в очереди без окна; сводка пришла — живой ВОР получает подсказку, обычная книга — окно', async () => {
    const { page, errors, close } = await open({ live: true, route: LIVE_ROUTE, query: 'liveHold=1' })
    try {
      const panel = await openFiles(page)
      await upload(panel, page, [xlsxFile('Корпус 1.xlsx'), xlsxFile('Отдельная книга.xlsx', ['О1'])])
      await panel.getByText('Отдельная книга.xlsx').waitFor()
      await page.waitForTimeout(600)
      assert.equal(await importWindow(page).count(), 0, 'пока связи EstiMat не проверены, окна нет — даже у книги, которая «живой» не названа')
      assert.equal(await page.locator('.lv-note[role="status"]').count(), 0, 'подсказки тоже нет: решение примет проверка')
      await page.evaluate(() => window.__liveHoldRelease())
      await importWindow(page).waitFor()
      assert.equal(await docName(page), 'Отдельная книга', 'очередь не потеряна: «Корпус 1» отсеян замком, следующая книга открылась')
      assert.equal(text(await page.locator('.lv-note[role="status"]').innerText()), `${LIVE_HINT} Скрыть`)
      assert.equal((await calls(page)).length, 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('связь с EstiMat проверить не удалось: окна нет, подсказка «Не удалось проверить связь…»; EstiMat у портала нет — окно как обычно', async () => {
    const failed = await open({ live: true, route: LIVE_ROUTE, query: 'liveFail=unavailable' })
    try {
      const panel = await openFiles(failed.page)
      await upload(panel, failed.page, xlsxFile('Любая книга.xlsx', ['Л1']))
      await failed.page.locator('.lv-note[role="status"]', { hasText: UNKNOWN_HINT }).waitFor()
      await panel.getByText('Любая книга.xlsx').waitFor()
      await failed.page.waitForTimeout(400)
      assert.equal(await importWindow(failed.page).count(), 0, 'сводка не прочитана — окно не открываем')
      assert.equal(text(await failed.page.locator('.lv-note[role="status"]').innerText()), `${UNKNOWN_HINT} Скрыть`)
      assert.equal((await calls(failed.page)).length, 0)
      assert.deepEqual(failed.errors, [])
    } finally {
      await failed.close()
    }
    // Интеграции EstiMat нет (404 integration_disabled — как на прежнем портале): связей быть не может, автоимпорт не блокируется.
    const absent = await open({ live: true, route: LIVE_ROUTE, query: 'liveFail=disabled' })
    try {
      const panel = await openFiles(absent.page)
      await upload(panel, absent.page, xlsxFile('Любая книга.xlsx', ['Л1']))
      await importWindow(absent.page).waitFor()
      assert.equal(await docName(absent.page), 'Любая книга')
      assert.equal(await absent.page.locator('.lv-note[role="status"]').count(), 0)
      assert.deepEqual(absent.errors, [])
    } finally {
      await absent.close()
    }
  })

  it('файлов нет: «ВОР ещё не загружен», прежняя подсказка, кнопки «Загрузить позиции» нет; сводка «файлов 0 · позиций 0»', async () => {
    const { page, errors, close } = await open()
    try {
      await clearEstimate(page, { withoutFiles: true })
      const empty = page.locator('.empty-state')
      assert.equal(text(await empty.locator('p').first().innerText()), 'ВОР ещё не загружен')
      assert.match(text(await empty.locator('.hint').innerText()), /^Нажмите «Импорт из Excel» и загрузите исходный ВОР\. Ожидаемые столбцы: A — № п\/п, B — КОД/)
      assert.equal(await empty.getByRole('button').count(), 0)
      assert.equal(await tabText(page), 'Тендерный пакет ВОР: файлов 0 · позиций 0 · РД 2 · ТЗ · График')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('файл есть, а книги Excel среди файлов ВОР нет (только PDF): текст «Среди файлов ВОР нет книги Excel…», кнопки нет; прежняя категория с Excel — кнопка есть', async () => {
    const { page, errors, close } = await open()
    try {
      await clearEstimate(page)
      // Среди файлов ВОР остался только PDF.
      await page.evaluate(() => {
        const d = window.__fakeDb
        d.s3_documents = d.s3_documents.filter((x) => !(x.owner_id === 'tender-1' && x.doc_category === 'vor_statement'))
        d.s3_documents.push({ id: 'doc-pdf-1', owner_type: 'tender', owner_id: 'tender-1', doc_category: 'vor_statement', file_name: 'ВОР скан.pdf',
          s3_key: 'tenders/tender-1/scan.pdf', created_at: '2026-12-01T09:00:00Z', uploaded_by_name: 'Архипов А. М.', size_bytes: 9000, mime_type: null })
        window.__fakeTouch('s3_documents')
      })
      await renav(page)
      await page.locator('.empty-state').waitFor()
      const empty = page.locator('.empty-state')
      assert.equal(text(await empty.locator('p').first().innerText()), 'Файл ВОР загружен, позиции из него не загружены')
      await empty.getByText('Среди файлов ВОР нет книги Excel — загрузите её в «Файлы ВОР» или через «Импорт из Excel»', { exact: false }).waitFor()
      assert.equal(await empty.getByRole('button').count(), 0)

      // Excel нашёлся только среди прежних файлов (категория «Загружены ранее») — это тоже файл ВОР: кнопка предлагает его.
      await page.evaluate(() => {
        window.__fakeDb.s3_documents.push({ id: 'doc-old-2', owner_type: 'tender', owner_id: 'tender-1', doc_category: 'vor', file_name: 'Старый ВОР.xlsx',
          s3_key: 'tenders/tender-1/old2.xlsx', created_at: '2026-07-01T09:00:00Z', uploaded_by_name: 'Архипов А. М.', size_bytes: 9000, mime_type: null })
        window.__fakeTouch('s3_documents')
      })
      await renav(page)
      await page.locator('.empty-state').waitFor()
      await page.locator('.empty-state').getByRole('button', { name: 'Загрузить позиции из «Старый ВОР.xlsx»' }).waitFor()
      assert.equal(await page.locator('.empty-state').getByText('Среди файлов ВОР нет книги Excel').count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('файл есть, позиций нет: честный текст, сводка «файлов 1 · позиций 0»; кнопка читает книгу из хранилища, открывает окно, сохранение передаёт p_document', async () => {
    const { page, errors, close } = await open()
    try {
      await clearEstimate(page)
      const empty = page.locator('.empty-state')
      assert.equal(text(await empty.locator('p').first().innerText()), 'Файл ВОР загружен, позиции из него не загружены')
      assert.equal(await empty.getByText('ВОР ещё не загружен').count(), 0)
      assert.equal(await tabText(page), 'Тендерный пакет ВОР: файлов 1 · позиций 0 · РД 2 · ТЗ · График')
      const button = empty.getByRole('button', { name: 'Загрузить позиции из «ВОР Корпус 1.xlsx»' })
      await button.waitFor()
      // Хранилище стенда отдаёт книгу по ссылке на скачивание.
      const book = workbook(['Из хранилища 1', 'Из хранилища 2']).toString('base64')
      await page.evaluate((b64) => {
        window.__fakeFiles = { ...(window.__fakeFiles || {}), 'tenders/tender-1/doc-vor-1-ВОР Корпус 1.xlsx': `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${b64}` }
      }, book)
      await button.click()
      await importWindow(page).waitFor()
      assert.equal(await docName(page), 'ВОР Корпус 1')
      await parseAndSave(page)
      const [call] = await calls(page)
      assert.deepEqual([call.p_estimate_name, call.p_expected_version, call.p_document], ['ВОР Корпус 1', null, 'doc-vor-1'])
      assert.deepEqual(call.p_rows.map((r) => r.cost_name), ['Из хранилища 1', 'Из хранилища 2'])
      await page.locator('.estimate-table').waitFor()
      assert.equal(await page.locator('.empty-state').count(), 0, 'позиции загружены — пустого состояния нет')
      assert.equal(await tabText(page), 'Тендерный пакет ВОР: файлов 1 · позиций 2 · РД 2 · ТЗ · График')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('кнопка «Загрузить позиции»: состав ведёт EstiMat — подсказка вместо окна; файл не читается из хранилища', async () => {
    const { page, errors, close } = await open({ live: true, route: '/tenders/tender-1?tab=package&sub=vor' })
    try {
      // Слот «Корпус 1» связан с EstiMat; позиций ВОР нет, а самая свежая книга с тем же названием лежит в «Файлах ВОР».
      await page.evaluate(() => {
        const d = window.__fakeDb
        d.tender_estimate_items = d.tender_estimate_items.filter((r) => r.tender_id !== 'tender-1')
        d.tender_estimate_versions = (d.tender_estimate_versions || []).filter((v) => v.tender_id !== 'tender-1')
        d.s3_documents.push({ id: 'doc-live-1', owner_type: 'tender', owner_id: 'tender-1', doc_category: 'vor_statement', file_name: 'Корпус 1.xlsx',
          s3_key: 'tenders/tender-1/doc-live-1.xlsx', created_at: '2099-01-01T09:00:00Z', uploaded_by_name: 'Архипов А. М.', size_bytes: 9000, mime_type: null })
        window.__fakeTouch('tender_estimate_items'); window.__fakeTouch('tender_estimate_versions'); window.__fakeTouch('s3_documents')
        window.__fakePresignRequests = []
      })
      await renav(page)
      const button = page.getByRole('button', { name: 'Загрузить позиции из «Корпус 1.xlsx»' })
      await button.waitFor()
      await button.click()
      await page.locator('.lv-note[role="status"]', { hasText: LIVE_HINT }).waitFor()
      assert.equal(await importWindow(page).count(), 0)
      assert.deepEqual(await page.evaluate(() => window.__fakePresignRequests), [], 'файл из хранилища не запрашивали')
      // «Скрыть» убирает подсказку.
      await page.locator('.lv-note[role="status"]').getByRole('button', { name: 'Скрыть' }).click()
      assert.equal(await page.locator('.lv-note[role="status"]').count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })
})
