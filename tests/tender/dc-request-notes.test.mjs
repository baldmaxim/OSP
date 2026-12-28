// «Заявки на ДС»: примечание под заявкой (миграция 20261230, обе базы; решение пользователя 05.11.2026). С 03.12.2026 на
// компьютере — кнопка под номером и блок с карандашом, как «Примечание по тендеру»; на телефоне — полоса в карточке, как
// примечание юриста в реестре договоров. Заметка коллеги, написанная после открытия страницы, не стирается.
// Стенд tests/tender/ui (route=/dc-requests&dcStats=1&dcNotes=1; без dcNotes — колонки в базе нет).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'
import * as XLSX from 'xlsx'
import { DC_NOTE_MAX, hasNoteColumn, mergeNote, notePreview } from '../../src/utils/dcRequestNotes.js'
import { TestDatabase, pgAvailable } from '../psdc/lib/pg.mjs'
import { startStand, browserLaunchOptions, REPO as ROOT } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const SUPABASE = path.join(ROOT, 'supabase/migrations/20261230_dc_request_notes.sql')
const YANDEX = path.join(ROOT, 'migration/yandex/20261230_dc_request_notes.sql')
const YANDEX_CHECK = path.join(ROOT, 'migration/yandex/20261230_dc_request_notes.check.sql')
const PROD_CHECK = path.join(ROOT, 'migration/backup/checks/20261230.sql')
const ROLLBACK = path.join(ROOT, 'migration/rollback/20261230_dc_request_notes_rollback.sql')

describe('Примечание заявки на ДС: правила', () => {
  it('никто не мешал — записывается своё', () => {
    assert.equal(mergeNote(null, 'моё', null), 'моё')
    assert.equal(mergeNote('было', 'стало', 'было'), 'стало')
    assert.equal(mergeNote('было', null, 'было'), null, 'стёр — пусто')
    assert.equal(mergeNote('было', 'то же', 'то же'), 'то же', 'коллега написал то же самое')
  })

  it('коллега успел написать — его текст остаётся, своё дописывается', () => {
    assert.equal(mergeNote(null, 'моё', 'коллеги'), 'коллеги\nмоё', 'в пустое поле написали оба')
    assert.equal(mergeNote('было', 'было\nмоё', 'было\nколлеги'), 'было\nколлеги\nмоё', 'оба дописали в конец — без повтора общего')
    assert.equal(mergeNote('было', 'переписал', 'было\nколлеги'), 'было\nколлеги\nпереписал', 'переписал начало — ничего не теряется')
    assert.equal(mergeNote('было', null, 'коллеги'), 'коллеги', 'стёр старое, а коллега написал новое — новое остаётся')
    assert.equal(mergeNote('было', 'моё', null), 'моё', 'коллега стёр — своё записывается')
  })

  it('полоса — только когда в базе есть колонка; свёрнутый текст — одной строкой', () => {
    assert.equal(hasNoteColumn([{ id: 'a' }]), false)
    assert.equal(hasNoteColumn([]), false)
    assert.equal(hasNoteColumn([{ id: 'a', notes: null }]), true)
    assert.equal(notePreview('  первая\n\n вторая '), 'первая вторая')
    assert.equal(notePreview(null), '')
  })

  it('миграции обеих баз делают одно и то же; предел тот же, что на странице', () => {
    const body = (file) => fs.readFileSync(file, 'utf8')
      .replace(/--.*$/gm, '')
      .replace(/^\s*(BEGIN|COMMIT|SET LOCAL lock_timeout = '10s');\s*$/gm, '')
      .replace(/\s+/g, ' ')
      .trim()
    assert.equal(body(YANDEX), body(SUPABASE))
    assert.ok(body(SUPABASE).includes(`char_length(notes) <= ${DC_NOTE_MAX}`))
  })
})

const BOOTSTRAP = `
CREATE TABLE public.dc_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ds_number text);
ALTER TABLE public.dc_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dc_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY dc_requests_all ON public.dc_requests FOR ALL USING (true) WITH CHECK (true);
INSERT INTO public.dc_requests (ds_number) VALUES ('old-1');
`

describe('Примечание заявки на ДС в базе', { skip: pgAvailable() ? false : 'Нет PostgreSQL' }, () => {
  let db
  const lines = (out) => out.split('\n').filter(Boolean)
  const isAllOk = (out) => out.length >= 3 && out.every(l => l.startsWith('OK '))

  before(() => {
    db = new TestDatabase()
    db.start()
    db.exec(BOOTSTRAP)
  })
  after(() => db?.stop())

  it('проверка до миграции — FAIL, а не ошибка; после — только OK; повтор безопасен; откат убирает колонку', () => {
    const early = lines(db.exec(fs.readFileSync(PROD_CHECK, 'utf8')))
    assert.ok(early.every(l => /^(OK|FAIL) /.test(l)) && early.some(l => l.startsWith('FAIL ')), early.join('\n'))

    db.applyFile(SUPABASE)
    db.applyFile(SUPABASE)
    for (const file of [PROD_CHECK, YANDEX_CHECK]) {
      const out = lines(db.exec(fs.readFileSync(file, 'utf8')))
      assert.ok(isAllOk(out), `${path.basename(file)}:\n${out.join('\n')}`)
    }

    db.exec(`UPDATE public.dc_requests SET notes = repeat('я', ${DC_NOTE_MAX});`)
    assert.throws(() => db.exec(`UPDATE public.dc_requests SET notes = repeat('я', ${DC_NOTE_MAX + 1});`), /dc_requests_notes_check/)

    db.applyFile(ROLLBACK)
    assert.equal(db.exec(`SELECT count(*) FROM information_schema.columns
      WHERE table_name = 'dc_requests' AND column_name = 'notes';`).trim(), '0')
    db.applyFile(SUPABASE)
  })
})

describe('Реестр заявок на ДС: примечание', { skip: !launch && 'Нет Chromium/Chrome/Edge (PSDC_BROWSER)' }, () => {
  let stand
  let browser

  before(async () => {
    stand = await startStand(ROOT)
    browser = await chromium.launch({ ...launch, headless: true })
  })
  after(async () => {
    await browser?.close()
    await stand?.server.close()
  })

  async function open(extra = '&dcNotes=1', { width = 1920 } = {}) {
    const context = await browser.newContext({
      locale: 'ru-RU', viewport: { width, height: 1000 }, acceptDownloads: true, hasTouch: width < 700,
    })
    const page = await context.newPage()
    const errors = []
    const dialogs = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('dialog', (d) => { dialogs.push(d.message()); d.dismiss().catch(() => {}) })
    await page.goto(`${stand.url}?route=/dc-requests&dcStats=1&latency=10&shell=1${extra}`)
    await page.locator(width < 700 ? '.mcard' : '.dcr-table td.ui-rownum').first().waitFor({ timeout: 120000 })
    return { page, errors, dialogs, close: () => context.close().catch(() => {}) }
  }
  // 03.12.2026: примечание раскрывает кнопка под номером заявки — блоком в следующей строке таблицы, как «Примечание по
  // тендеру»; карандаш открывает поле, запись — «Сохранить» или Ctrl+Enter. На телефоне — прежняя полоса в карточке.
  const ROWS = '.dcr-table tbody tr:not(.dcr-note-row):not(.vt-spacer)'
  const rowOf = (page, ds) => page.locator(ROWS, { hasText: `ДС-${ds}` })
  const toggleOf = (page, ds) => rowOf(page, ds).locator('.dcr-note-expand')
  const noteOf = (page, ds) => rowOf(page, ds).locator('xpath=following-sibling::tr[1][contains(@class, "dcr-note-row")]')
  const openNote = async (page, ds) => {
    await toggleOf(page, ds).click()
    await noteOf(page, ds).waitFor()
    return noteOf(page, ds)
  }
  const pencil = (note) => note.getByRole('button', { name: /^(Редактировать|Добавить) примечание$/ })
  const startEdit = async (note) => {
    await pencil(note).click()
    await note.locator('textarea').waitFor()
    return note.locator('textarea')
  }
  const save = (note) => note.getByRole('button', { name: 'Сохранить', exact: true }).click()
  const textOf = (note) => note.locator('.dcr-note-block-text')
  const dbNote = (page, id) => page.evaluate((rid) => window.__fakeDb.dc_requests.find(x => x.id === rid).notes, id)
  const audit = (page, id) => page.evaluate((rid) => window.__fakeDb.dc_request_audit_log
    .filter(e => e.dc_request_id === rid && e.field_name === 'notes').map(e => e.description), id)

  it('колонки в базе нет — кнопки и строк примечания нет', async () => {
    const { page, errors, close } = await open('')
    try {
      assert.equal(await page.locator('.dcr-note-expand').count(), 0)
      assert.equal(await page.locator('.dcr-note-row').count(), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('свёрнуто: кнопка у каждой заявки, у заполненных отмечена, текст — в подсказке; раскрыто: во всю ширину, текст целиком', async () => {
    const { page, errors, close } = await open()
    try {
      assert.equal(await page.locator('.dcr-note-row').count(), 0)
      assert.equal(await page.locator('.dcr-note-expand').count(), await page.locator(ROWS).count())
      const has = (ds) => toggleOf(page, ds).evaluate(el => el.classList.contains('has-note'))
      assert.deepEqual([await has('d1'), await has('d2')], [false, true])
      assert.equal(await toggleOf(page, 'd1').getAttribute('title'), 'Примечание — добавить')
      assert.equal(await toggleOf(page, 'd2').getAttribute('title'), 'Примечание: Ждём письмо заказчика\nСрок — до 15.11')
      assert.equal(await toggleOf(page, 'd2').getAttribute('aria-expanded'), 'false')

      const d2 = await openNote(page, 'd2')
      assert.equal(await toggleOf(page, 'd2').getAttribute('aria-expanded'), 'true')
      assert.equal(await textOf(d2).innerText(), 'Ждём письмо заказчика\nСрок — до 15.11')
      assert.equal(await d2.locator('textarea').count(), 0, 'сначала — для чтения')
      const widths = await d2.evaluate((tr) => [tr.getBoundingClientRect().width, tr.closest('table').getBoundingClientRect().width])
      assert.ok(Math.abs(widths[0] - widths[1]) < 1, `строка ${widths[0]} при таблице ${widths[1]}`)

      const field = await startEdit(d2)
      assert.equal(await field.inputValue(), 'Ждём письмо заказчика\nСрок — до 15.11')
      assert.ok(await field.evaluate((el) => el.scrollHeight <= el.clientHeight + 1), 'поле растёт по тексту, без своей прокрутки')

      await toggleOf(page, 'd2').click()
      await page.waitForFunction(() => !document.querySelector('.dcr-note-row'))
      assert.equal(await toggleOf(page, 'd2').getAttribute('aria-expanded'), 'false')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('раскрытие — для чтения; карандаш открывает поле с фокусом, и пустое, и заполненное', async () => {
    const { page, close } = await open()
    try {
      const focused = () => page.evaluate(() => document.activeElement?.matches('.dcr-note-row textarea') === true)
      const d1 = await openNote(page, 'd1')
      assert.equal(await textOf(d1).innerText(), 'Примечание не заполнено')
      assert.equal(await focused(), false)
      assert.equal(await pencil(d1).getAttribute('aria-label'), 'Добавить примечание')
      await startEdit(d1)
      await page.waitForFunction(() => document.activeElement?.matches('.dcr-note-row textarea'))
      await page.keyboard.press('Escape')
      await d1.locator('textarea').waitFor({ state: 'detached' })

      const d2 = await openNote(page, 'd2')
      assert.equal(await focused(), false)
      assert.equal(await pencil(d2).getAttribute('aria-label'), 'Редактировать примечание')
      await startEdit(d2)
      await page.waitForFunction(() => document.activeElement?.matches('.dcr-note-row textarea'))
    } finally { await close() }
  })

  it('«Сохранить» и Ctrl+Enter пишут; лишние пробелы убираются; запись в истории; стереть можно', async () => {
    const { page, errors, close } = await open()
    try {
      const d1 = await openNote(page, 'd1')
      await (await startEdit(d1)).fill('  Первая заметка  ')
      await save(d1)
      await d1.locator('textarea').waitFor({ state: 'detached' })
      assert.equal(await dbNote(page, 'd1'), 'Первая заметка')
      assert.deepEqual(await audit(page, 'd1'), ['Примечание: — → Первая заметка'])
      assert.equal(await textOf(d1).innerText(), 'Первая заметка')
      assert.equal(await d1.locator('.dcr-note-status').count(), 0)

      // Заметка осталась на экране: можно дописать сразу, перечитывать страницу не надо.
      const field = await startEdit(d1)
      assert.equal(await field.inputValue(), 'Первая заметка')
      await field.fill('Первая заметка\nВторая заметка')
      await field.press('Control+Enter')
      await d1.locator('textarea').waitFor({ state: 'detached' })
      assert.equal(await dbNote(page, 'd1'), 'Первая заметка\nВторая заметка')

      // Стереть можно: в базе снова пусто, кнопка под номером — без отметки.
      await (await startEdit(d1)).fill('   ')
      await save(d1)
      await d1.locator('textarea').waitFor({ state: 'detached' })
      assert.equal(await dbNote(page, 'd1'), null)
      assert.equal(await textOf(d1).innerText(), 'Примечание не заполнено')
      assert.equal(await toggleOf(page, 'd1').evaluate(el => el.classList.contains('has-note')), false)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('без изменений ничего не пишется; Esc и «Отмена» отменяют правку; уход из поля сам не пишет', async () => {
    const { page, errors, close } = await open()
    try {
      const text = 'Ждём письмо заказчика\nСрок — до 15.11'
      const d2 = await openNote(page, 'd2')
      await startEdit(d2)
      await save(d2)
      await d2.locator('textarea').waitFor({ state: 'detached' })

      for (const cancel of [(f) => f.press('Escape'), () => d2.getByRole('button', { name: 'Отмена', exact: true }).click()]) {
        const field = await startEdit(d2)
        await field.fill('черновик')
        await field.press('Tab')
        await page.waitForTimeout(100)
        assert.equal(await field.inputValue(), 'черновик', 'поле открыто, написанное на месте')
        await field.focus()
        await cancel(field)
        await d2.locator('textarea').waitFor({ state: 'detached' })
        assert.equal(await textOf(d2).innerText(), text)
      }
      await page.waitForTimeout(100)
      assert.equal(await dbNote(page, 'd2'), text)
      assert.deepEqual(await audit(page, 'd2'), [])
      const writes = await page.evaluate(() => window.__supabaseStats.requests.filter(r => r.table === 'dc_requests' && r.op !== 'select').length)
      assert.equal(writes, 0, 'в базу ничего не ушло')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('коллега написал после открытия страницы — его заметка не стирается, видны оба текста', async () => {
    const { page, errors, close } = await open()
    try {
      const d2 = await openNote(page, 'd2')
      const field = await startEdit(d2)
      await page.evaluate(() => {
        window.__fakeDb.dc_requests.find(x => x.id === 'd2').notes = 'Ждём письмо заказчика\nСрок — до 15.11\nПисьмо пришло'
      })
      await field.fill('Ждём письмо заказчика\nСрок — до 15.11\nПередано юристу')
      await save(d2)
      await d2.locator('.dcr-note-status.is-warn').waitFor()
      const expected = 'Ждём письмо заказчика\nСрок — до 15.11\nПисьмо пришло\nПередано юристу'
      assert.equal(await dbNote(page, 'd2'), expected)
      assert.equal(await textOf(d2).innerText(), expected)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('не сохранилось — сообщение, поле открыто с написанным; повторное «Сохранить» пишет', async () => {
    const { page, errors, dialogs, close } = await open()
    try {
      const d1 = await openNote(page, 'd1')
      const field = await startEdit(d1)
      await page.evaluate(() => { window.__fakeHold = ({ table, op }) => (table === 'dc_requests' && op === 'update' ? { error: { message: 'сеть' } } : {}) })
      await field.fill('Важная заметка')
      await save(d1)
      await d1.locator('.dcr-note-status.is-error').waitFor()
      assert.match(dialogs.join(), /Ошибка сохранения примечания: сеть/)
      assert.equal(await dbNote(page, 'd1'), null)
      assert.equal(await d1.locator('textarea').inputValue(), 'Важная заметка')

      await page.evaluate(() => { window.__fakeHold = null })
      await save(d1)
      await d1.locator('textarea').waitFor({ state: 'detached' })
      assert.equal(await dbNote(page, 'd1'), 'Важная заметка')
      assert.equal(await textOf(d1).innerText(), 'Важная заметка')
      assert.equal(await d1.locator('.dcr-note-status').count(), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Отдел по удорожанию» пишет и без права правки раздела', async () => {
    const { page, errors, close } = await open('&dcNotes=1&asRole=udorojanie&noEdit=dc_requests')
    try {
      const d1 = await openNote(page, 'd1')
      await (await startEdit(d1)).fill('Смотрим расчёт')
      await save(d1)
      await page.waitForFunction(() => window.__fakeDb.dc_requests.find(x => x.id === 'd1').notes === 'Смотрим расчёт')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('только просмотр: кнопка — там, где что-то написано, текст без карандаша и поля', async () => {
    const { page, errors, close } = await open('&dcNotes=1&canEdit=0')
    try {
      assert.equal(await page.locator('.dcr-note-expand').count(), 1)
      const d2 = await openNote(page, 'd2')
      assert.equal(await d2.locator('textarea, button').count(), 0)
      assert.equal(await textOf(d2).innerText(), 'Ждём письмо заказчика\nСрок — до 15.11')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('сотрудник, привязанный к объектам, примечания не видит и не находит по ним', async () => {
    const all = await open()
    const scope = await all.page.evaluate(() => window.__fakeDb.dc_requests.find(x => x.id === 'd2').object_id)
    await all.close()
    const { page, errors, close } = await open(`&dcNotes=1&scope=${scope}`)
    try {
      assert.equal(await page.locator('.dcr-note-expand').count(), 0)
      assert.equal(await page.locator('.dcr-note-row').count(), 0)
      const search = page.locator('.dcr-toolbar input').first()
      await search.fill('Ждём письмо')
      await page.getByText('Ничего не найдено.').waitFor()
      await search.fill('')
      const [download] = await Promise.all([page.waitForEvent('download'), page.locator('.dcr-export-btn').click()])
      const wb = XLSX.read(fs.readFileSync(await download.path()), { type: 'buffer' })
      const head = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 })[0]
      assert.ok(!head.includes('Примечание'), head.join(' | '))
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('в «Удаленных» — только чтение, у пустых кнопки нет', async () => {
    const { page, errors, close } = await open()
    try {
      // Рядом с d6 (примечание есть) — вторая удалённая, без примечания.
      await page.evaluate(() => {
        window.__fakeDb.dc_requests.find(x => x.id === 'd5').deleted_at = new Date().toISOString()
        window.__fakeTouch('dc_requests')
        window.__navigate('/general')
      })
      await page.waitForFunction(() => !document.querySelector('.dc-requests-page'))
      await page.evaluate(() => window.__navigate('/dc-requests'))
      await page.locator('.status-tab', { hasText: 'Удаленные' }).click()
      await rowOf(page, 'd6').waitFor()
      assert.equal(await page.locator(ROWS).count(), 2)
      assert.equal(await page.locator('.dcr-note-expand').count(), 1, 'у пустого d5 кнопки нет')
      const d6 = await openNote(page, 'd6')
      assert.equal(await d6.locator('textarea, button').count(), 0)
      assert.equal(await textOf(d6).innerText(), 'Заявку сняли')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('поиск находит по примечанию; выгрузка — столбец «Примечание»', async () => {
    const { page, errors, close } = await open()
    try {
      const [download] = await Promise.all([page.waitForEvent('download'), page.locator('.dcr-export-btn').click()])
      const wb = XLSX.read(fs.readFileSync(await download.path()), { type: 'buffer', cellStyles: true })
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]])
      assert.equal(rows.find(r => r['№ ДС'] === 'ДС-d2')['Примечание'], 'Ждём письмо заказчика\nСрок — до 15.11')
      const head = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 })[0]
      assert.equal(wb.Sheets[wb.SheetNames[0]]['!cols'].length, head.length, 'ширина — у каждого столбца')

      await page.locator('.dcr-toolbar input').first().fill('письмо заказчика')
      await page.waitForFunction(() => document.querySelectorAll('.dcr-table tbody tr:not(.dcr-note-row)').length === 1)
      assert.match(await page.locator('.dcr-table tbody tr').first().innerText(), /ДС-d2/)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('раскрытое примечание переживает обновление страницы', async () => {
    const { page, errors, close } = await open()
    try {
      await openNote(page, 'd2')
      await page.waitForFunction(() => sessionStorage.getItem('dcRequests:view:v1')?.includes('"notesOpen":["d2"]'))
      await page.reload()
      await noteOf(page, 'd2').waitFor()
      assert.equal(await textOf(noteOf(page, 'd2')).innerText(), 'Ждём письмо заказчика\nСрок — до 15.11')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('меню статуса последней заявки помещается: под строкой — раскрытое примечание', async () => {
    const { page, errors, close } = await open()
    try {
      // Одна заявка в реестре: меню идёт вниз и строка подрастает под него (высокий реестр открыл бы его вверх).
      await page.locator('.dcr-toolbar input').first().fill('ДС-d3')
      await page.waitForFunction(() => document.querySelectorAll('.dcr-table tbody tr:not(.dcr-note-row)').length === 1)
      await openNote(page, 'd3')
      const last = page.locator('.dcr-table tbody tr:not(.dcr-note-row)').last()
      assert.equal(await page.locator('.dcr-note-row').count(), 1)
      await last.locator('.dcr-status-chip, .dcr-status-wrap button').first().click()
      await last.locator('.dcr-status-popover').waitFor()
      assert.equal(await last.locator('.dcr-status-popover.is-up').count(), 0, 'места хватает — меню вниз')
      const height = await last.evaluate(tr => tr.getBoundingClientRect().height)
      const rem = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize))
      assert.ok(height >= 13 * rem - 1, `строка ${height}px`)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('ширина столбца при длинном реестре: раскрытые примечания скрываются и возвращаются вместе со строками', async () => {
    const { page, errors, close } = await open('&dcNotes=1&dcMany=150')
    try {
      // Раскрыты все примечания — строка под каждой заявкой.
      await page.evaluate(() => {
        const view = JSON.parse(sessionStorage.getItem('dcRequests:view:v1') || '{}')
        sessionStorage.setItem('dcRequests:view:v1', JSON.stringify({ ...view, tab: 'all', notesOpen: window.__fakeDb.dc_requests.map(r => r.id) }))
      })
      await page.reload()
      await page.locator('.dcr-note-row').first().waitFor({ timeout: 120000 })
      const handle = page.locator('.dcr-table thead th .col-resize-handle, .dcr-table thead th [role="separator"]').nth(2)
      const box = await handle.boundingBox()
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.down()
      await page.mouse.move(box.x + 40, box.y + box.height / 2, { steps: 4 })
      assert.ok(await page.locator('tbody tr[data-col-frozen="hidden"].dcr-note-row').count() > 0, 'примечания вне экрана скрыты')
      await page.mouse.up()
      await page.waitForFunction(() => !document.querySelector('.dcr-table tbody[data-col-frozen]'), null, { timeout: 15000 })
      assert.equal(await page.locator('.dcr-table tbody tr[data-col-frozen]').count(), 0)
      const rows = await page.locator('.dcr-table tbody tr:not(.dcr-note-row):not(.vt-spacer)').count()
      assert.equal(await page.locator('.dcr-note-row').count(), rows)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('телефон: полоса в карточке, поле пишет так же', async () => {
    const { page, errors, close } = await open('&dcNotes=1', { width: 390 })
    try {
      const card = page.locator('.mcard', { hasText: 'ДС-d1' })
      await card.locator('.dcr-note-toggle').click()
      await card.locator('textarea').fill('С телефона')
      await card.locator('textarea').blur()
      await page.waitForFunction(() => window.__fakeDb.dc_requests.find(x => x.id === 'd1').notes === 'С телефона')
      await card.locator('.dcr-note-status').waitFor({ state: 'detached' })
      const size = await card.locator('textarea').evaluate(el => parseFloat(getComputedStyle(el).fontSize))
      assert.equal(size, 16, 'мельче iOS увеличивает страницу при вводе')
      const scroll = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
      assert.ok(scroll, 'страница не шире экрана')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  // Черновик: набранный и не сохранённый текст переживает снятие блока со страницы (решение владельца — карточка «Три дефекта портала…»).
  const type = async (page, ds, text) => { const n = await openNote(page, ds); await (await startEdit(n)).fill(text); return n }
  const draftKept = async (page, ds, text) => {
    await noteOf(page, ds).locator('textarea').waitFor({ timeout: 5000 })
    assert.equal(await noteOf(page, ds).locator('textarea').inputValue(), text)
    assert.equal(await noteOf(page, ds).locator('.dcr-note-status').innerText(), 'Не сохранено')
  }

  it('несохранённый текст переживает сворачивание: на кнопке отметка, в базу ничего не ушло; «Отмена» и «Сохранить» её снимают', async () => {
    const { page, errors, dialogs, close } = await open()
    try {
      const marked = () => toggleOf(page, 'd1').evaluate((el) => el.classList.contains('is-unsaved'))
      await type(page, 'd1', 'Черновик')
      await toggleOf(page, 'd1').click()
      await page.waitForFunction(() => !document.querySelector('.dcr-note-row'))
      assert.equal(await marked(), true)
      assert.match(await toggleOf(page, 'd1').getAttribute('aria-label'), /несохранённый текст/)
      assert.equal(await dbNote(page, 'd1'), null)
      await toggleOf(page, 'd1').click()
      await draftKept(page, 'd1', 'Черновик')
      await noteOf(page, 'd1').getByRole('button', { name: 'Отмена', exact: true }).click()
      await toggleOf(page, 'd1').click()
      assert.equal(await marked(), false)

      const d1 = await type(page, 'd1', 'Готово')
      await toggleOf(page, 'd1').click()
      await toggleOf(page, 'd1').click()
      await save(d1)
      await d1.locator('textarea').waitFor({ state: 'detached' })
      assert.equal(await dbNote(page, 'd1'), 'Готово')
      assert.equal(await d1.locator('.dcr-note-status').count(), 0)
      await toggleOf(page, 'd1').click()
      assert.equal(await marked(), false)
      assert.deepEqual(dialogs, [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('несохранённый текст переживает поиск, вкладку, другой раздел и обновление страницы', async () => {
    const { page, errors, close } = await open()
    try {
      await type(page, 'd1', 'Черновик')
      const search = page.locator('.dcr-toolbar input').first()
      await search.fill('ДС-d3')
      await rowOf(page, 'd1').waitFor({ state: 'detached' })
      await search.fill('')
      await draftKept(page, 'd1', 'Черновик')
      await page.locator('.status-tab', { hasText: 'Завершен' }).first().click()
      await rowOf(page, 'd1').waitFor({ state: 'detached' })
      await page.locator('.status-tab').first().click()
      await draftKept(page, 'd1', 'Черновик')
      await page.evaluate(() => window.__navigate('/general'))
      await page.waitForFunction(() => !document.querySelector('.dc-requests-page'))
      await page.evaluate(() => window.__navigate('/dc-requests'))
      await draftKept(page, 'd1', 'Черновик')
      await page.reload()
      await rowOf(page, 'd1').waitFor({ timeout: 60000 })
      await draftKept(page, 'd1', 'Черновик')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('длинный реестр: строка ушла за экран и вернулась — текст на месте, экран к полю не прыгает', async () => {
    const { page, errors, close } = await open('&dcNotes=1&dcMany=150')
    try {
      const m1 = () => page.locator(ROWS).filter({ hasText: /ДС-m1(?![0-9])/ })
      await m1().locator('.dcr-note-expand').click()
      const field = page.locator('.dcr-note-row textarea')
      await page.locator('.dcr-note-row').getByRole('button', { name: /примечание$/ }).click()
      await field.fill('Черновик')
      await page.mouse.move(900, 700)
      const wheel = async (dy, done) => { for (let i = 0; i < 40 && !(await done()); i++) { await page.mouse.wheel(0, dy); await page.waitForTimeout(40) } }
      await wheel(900, async () => (await m1().count()) === 0)
      assert.equal(await m1().count(), 0, 'строка снята')
      await wheel(-900, async () => (await field.count()) > 0)
      assert.equal(await field.inputValue(), 'Черновик')
      assert.equal(await field.evaluate((el) => document.activeElement === el), false, 'фокус поле себе не забирает')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('реестр перечитался во время правки — заметка коллеги не стирается', async () => {
    const { page, errors, close } = await open()
    try {
      const d2 = await type(page, 'd2', 'Ждём письмо заказчика\nСрок — до 15.11\nМоё')
      await page.evaluate(() => { window.__fakeDb.dc_requests.find((x) => x.id === 'd2').notes += '\nКоллега' })
      page.removeAllListeners('dialog')
      page.on('dialog', (d) => d.accept())
      await rowOf(page, 'd5').getByRole('button', { name: 'Удалить заявку' }).click()
      await rowOf(page, 'd5').waitFor({ state: 'detached' })
      await save(d2)
      await d2.locator('textarea').waitFor({ state: 'detached' })
      assert.equal(await dbNote(page, 'd2'), 'Ждём письмо заказчика\nСрок — до 15.11\nКоллега\nМоё')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('заявка в «Удаленных» — без отметки (примечание там не правят), после восстановления черновик на месте', async () => {
    const { page, errors, close } = await open()
    try {
      const marked = () => toggleOf(page, 'd2').evaluate((el) => el.classList.contains('is-unsaved'))
      await type(page, 'd2', 'Черновик')
      await toggleOf(page, 'd2').click()
      assert.equal(await marked(), true)
      page.removeAllListeners('dialog')
      page.on('dialog', (d) => d.accept())
      await rowOf(page, 'd2').getByRole('button', { name: 'Удалить заявку' }).click()
      await rowOf(page, 'd2').waitFor({ state: 'detached' })
      await page.locator('.status-tab', { hasText: 'Удаленные' }).first().click()
      await rowOf(page, 'd2').waitFor()
      assert.equal(await marked(), false)
      await rowOf(page, 'd2').getByRole('button', { name: /Восстановить/ }).click()
      await rowOf(page, 'd2').waitFor({ state: 'detached' })
      await page.locator('.status-tab').first().click()
      assert.equal(await marked(), true)
      await toggleOf(page, 'd2').click()
      await draftKept(page, 'd2', 'Черновик')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('телефон: свернули, а поле не потеряло фокус — текст записан; запись не удалась — текст переживает вкладку', async () => {
    const { page, errors, close } = await open('&dcNotes=1', { width: 390 })
    try {
      const card = page.locator('.mcard', { hasText: 'ДС-d1' })
      const toggle = card.locator('.dcr-note-toggle')
      await toggle.click()
      await card.locator('textarea').fill('С телефона')
      await toggle.evaluate((el) => el.click()) // касание, которое фокус не уводит
      await page.waitForFunction(() => window.__fakeDb.dc_requests.find((x) => x.id === 'd1').notes === 'С телефона', null, { timeout: 5000 })

      await page.evaluate(() => { window.__fakeHold = ({ table, op }) => (table === 'dc_requests' && op === 'update' ? { error: { message: 'сеть' } } : {}) })
      await toggle.click()
      await card.locator('textarea').fill('С телефона, второе')
      await card.locator('textarea').blur()
      await card.locator('.dcr-note-status.is-error').waitFor()
      await page.locator('.status-tab', { hasText: 'Завершен' }).first().click()
      await card.waitFor({ state: 'detached' })
      await page.locator('.status-tab').first().click()
      assert.equal(await card.locator('textarea').inputValue(), 'С телефона, второе')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
