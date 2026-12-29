// «Заявки на ДС»: примечания и срока согласования в портале нет (решения владельца 29.12.2026), а накопленные примечания стали
// сообщениями обсуждения с подписью «Примечание» (миграция 20270427). Здесь — что на странице их не видно и она их не пишет, как
// показано перенесённое сообщение и как портал работает с базой без колонки отметки. Колонка notes (миграция 20261230) и mergeNote
// (им дописывают примечания разделы расценок) остаются. Стенд tests/tender/ui: route=/dc-requests&dcStats=1 с dcNotes=1 (колонка
// примечания), dcTalk=1&dcTalkNote=1 (перенесённые сообщения), dcTalkNoColumn=1. Перенос в базе — dc-request-note-transfer-db.test.mjs.
// Люди и тексты вымышленные.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'
import * as XLSX from 'xlsx'
import { mergeNote } from '../../src/utils/dcRequestNotes.js'
import { cardCountsById, isUnreadMessage, talkTimes, unreadTalkCount } from '../../src/utils/discussion.js'
import { TestDatabase, pgAvailable } from '../psdc/lib/pg.mjs'
import { startStand, browserLaunchOptions, REPO as ROOT } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const SUPABASE = path.join(ROOT, 'supabase/migrations/20261230_dc_request_notes.sql')
const YANDEX = path.join(ROOT, 'migration/yandex/20261230_dc_request_notes.sql')
const YANDEX_CHECK = path.join(ROOT, 'migration/yandex/20261230_dc_request_notes.check.sql')
const PROD_CHECK = path.join(ROOT, 'migration/backup/checks/20261230.sql')
const ROLLBACK = path.join(ROOT, 'migration/rollback/20261230_dc_request_notes_rollback.sql')
// Предел ограничения dc_requests_notes_check.
const NOTE_LIMIT = 5000

describe('Дописывание примечания (расценки)', () => {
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

  it('миграции колонки в обеих базах делают одно и то же', () => {
    const body = (file) => fs.readFileSync(file, 'utf8')
      .replace(/--.*$/gm, '')
      .replace(/^\s*(BEGIN|COMMIT|SET LOCAL lock_timeout = '10s');\s*$/gm, '')
      .replace(/\s+/g, ' ')
      .trim()
    assert.equal(body(YANDEX), body(SUPABASE))
    assert.ok(body(SUPABASE).includes(`char_length(notes) <= ${NOTE_LIMIT}`))
  })
})

describe('Сообщение «Примечание»: правила обсуждения без браузера', () => {
  const at = (h) => `2026-12-01T${String(h).padStart(2, '0')}:00:00Z`
  const msg = (h, author, over) => ({ request_id: 'r', author_user_id: author, created_at: at(h), ...over })
  const note = (h) => msg(h, null, { is_note: true })

  it('в общем числе считается, а в непрочитанные и в границу — нет', () => {
    const rows = [msg(1, 'other'), msg(2, 'me'), msg(3, 'other'), note(4)]
    const counts = cardCountsById(rows, 'me').get('r')
    assert.equal(counts.commentsCount, 4)
    assert.equal(unreadTalkCount(counts, 0), 1, 'новое — только сообщение после своего')
    assert.deepEqual(talkTimes(rows, 'me'), { lastMine: Date.parse(at(2)), lastOther: Date.parse(at(3)) })
    assert.equal(isUnreadMessage(note(4), 'me', 0), false)
    const only = cardCountsById([note(4)], 'me').get('r')
    assert.deepEqual([only.commentsCount, unreadTalkCount(only, 0)], [1, 0])
    assert.deepEqual(talkTimes([note(4)], 'me'), { lastMine: 0, lastOther: 0 })
  })

  it('обычное сообщение после примечания — новое; без отметки в строке всё по-прежнему', () => {
    const counts = cardCountsById([note(1), msg(2, 'other')], 'me').get('r')
    assert.deepEqual([counts.commentsCount, unreadTalkCount(counts, 0)], [2, 1])
    const plain = cardCountsById([msg(4, null)], 'me').get('r')
    assert.equal(unreadTalkCount(plain, 0), 1, 'сообщение внешней программы без учётки — новое')
    assert.equal(isUnreadMessage(msg(4, null), 'me', 0), true)
  })
})

const BOOTSTRAP = `
CREATE TABLE public.dc_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ds_number text);
ALTER TABLE public.dc_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dc_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY dc_requests_all ON public.dc_requests FOR ALL USING (true) WITH CHECK (true);
INSERT INTO public.dc_requests (ds_number) VALUES ('old-1');
`

describe('Колонка примечания заявки на ДС в базе', { skip: pgAvailable() ? false : 'Нет PostgreSQL' }, () => {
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

    db.exec(`UPDATE public.dc_requests SET notes = repeat('я', ${NOTE_LIMIT});`)
    assert.throws(() => db.exec(`UPDATE public.dc_requests SET notes = repeat('я', ${NOTE_LIMIT + 1});`), /dc_requests_notes_check/)

    db.applyFile(ROLLBACK)
    assert.equal(db.exec(`SELECT count(*) FROM information_schema.columns
      WHERE table_name = 'dc_requests' AND column_name = 'notes';`).trim(), '0')
    db.applyFile(SUPABASE)
  })
})

describe('«Заявки на ДС» без примечаний и срока', { skip: !launch && 'Нет Chromium/Chrome/Edge (PSDC_BROWSER)', timeout: 600000 }, () => {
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

  const NOTE = 'Ждём письмо заказчика'

  async function open(extra = '', { width = 1920 } = {}) {
    const context = await browser.newContext({
      locale: 'ru-RU', viewport: { width, height: 1000 }, acceptDownloads: true, hasTouch: width < 700,
    })
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('dialog', (d) => { errors.push(`диалог: ${d.message()}`); d.dismiss().catch(() => {}) })
    await page.goto(`${stand.url}?route=/dc-requests&dcStats=1&dcNotes=1&latency=10&shell=1${extra}`)
    await page.locator(width < 700 ? '.mcard' : '.dcr-table td.ui-rownum').first().waitFor({ timeout: 120000 })
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  const row = (page, ds) => page.locator('.dcr-table tbody tr', { hasText: `ДС-${ds}` })
  const stored = (page, id) => page.evaluate((key) => window.__fakeDb.dc_requests.find(x => x.id === key), id)
  const exported = async (page) => {
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('.dcr-export-btn').click()])
    const sheet = XLSX.read(fs.readFileSync(await download.path()), { type: 'buffer', cellStyles: true })
    const first = sheet.Sheets[sheet.SheetNames[0]]
    return { head: XLSX.utils.sheet_to_json(first, { header: 1 })[0], cols: first['!cols'] }
  }

  it('реестр: ни кнопки и строк примечания, ни срока; по тексту примечания не находит', async () => {
    const { page, errors, close } = await open()
    try {
      assert.equal(await page.locator('.dcr-note-expand, .dcr-note-row, .dcr-note, .dcr-meta-deadline, .dcr-deadline-btn').count(), 0)
      const text = await page.locator('.dc-requests-page').innerText()
      assert.doesNotMatch(text, new RegExp(`${NOTE}|Примечани|Любой срок|Срок согласования`))
      assert.equal(await page.locator('.dc-count--talk').count(), 0, 'числа сообщений в реестре нет')

      await page.locator('.dcr-toolbar input').first().fill(NOTE)
      await page.getByText('Ничего не найдено.').waitFor()
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('выгрузка: без столбцов срока и примечания, ширина — у каждого столбца', async () => {
    for (const extra of ['', '&dcSto=1&dcSubmission=1&dcContracts=1']) {
      const { page, errors, close } = await open(extra)
      try {
        const { head, cols } = await exported(page)
        assert.ok(!head.includes('Примечание') && !head.includes('Срок согласования'), head.join(' | '))
        assert.equal(cols.length, head.length, head.join(' | '))
        assert.deepEqual(errors, [])
      } finally { await close() }
    }
  })

  it('телефон: в карточке нет ни примечания, ни срока', async () => {
    const { page, errors, close } = await open('', { width: 390 })
    try {
      const card = page.locator('.mcard', { hasText: 'ДС-d2' })
      assert.equal(await card.locator('textarea, .dcr-note, .dcr-note-toggle').count(), 0)
      assert.doesNotMatch(await card.innerText(), new RegExp(`${NOTE}|Примечани|Ориент|Срок согласования`))
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('правка заявки не шлёт ни срок, ни примечание: сохранённое остаётся', async () => {
    const { page, errors, close } = await open()
    try {
      const before = await stored(page, 'd2')
      assert.ok(before.expected_approval_date && before.notes, 'на стенде у заявки есть и срок, и примечание')
      await row(page, 'd2').getByRole('button', { name: 'Редактировать заявку' }).click()
      const form = page.locator('.modal', { hasText: 'Редактировать заявку' })
      await form.waitFor()
      assert.doesNotMatch(await form.innerText(), /Ориент|Срок согласования|Примечани/)
      await form.locator('button[type="submit"]').click()
      await form.waitFor({ state: 'detached' })

      const writes = await page.evaluate(() => window.__dcWrites.filter(w => w.op === 'update').map(w => Object.keys(w.patch)))
      assert.equal(writes.length, 1)
      assert.ok(!writes[0].includes('expected_approval_date') && !writes[0].includes('notes'), writes[0].join(', '))
      const after = await stored(page, 'd2')
      assert.deepEqual([after.expected_approval_date, after.notes], [before.expected_approval_date, before.notes])
      const audited = await page.evaluate(() => window.__fakeDb.dc_request_audit_log
        .filter(e => ['expected_approval_date', 'notes'].includes(e.field_name) && e.dc_request_id === 'd2').length)
      assert.equal(audited, 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('новая заявка создаётся без срока и примечания', async () => {
    const { page, errors, close } = await open()
    try {
      const known = await page.evaluate(() => window.__fakeDb.dc_requests.map(r => r.id))
      await page.getByRole('button', { name: '+ Добавить заявку' }).click()
      const form = page.locator('.modal', { hasText: 'Добавить заявку на ДС' })
      await form.getByRole('button', { name: 'Выберите объект' }).click()
      await page.locator('.fdrop-panel .dcr-obj-name').first().click()
      await form.locator('.cp-search-input').fill('Подрядчик 01')
      await form.locator('.cp-search-item').first().click()
      await form.locator('button[type="submit"]').click()
      await form.waitFor({ state: 'detached' })

      const added = await page.evaluate((ids) => window.__fakeDb.dc_requests.filter(r => !ids.includes(r.id)), known)
      assert.equal(added.length, 1)
      assert.deepEqual([added[0].expected_approval_date ?? null, added[0].notes ?? null], [null, null])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})

describe('Сообщение «Примечание» в окне «Заявки на ДС»', { skip: !launch && 'Нет Chromium/Chrome/Edge (PSDC_BROWSER)', timeout: 600000 }, () => {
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

  // init — что подставить до скриптов стенда; warnings — предупреждения и ошибки консоли.
  async function run(extra, body, { width = 1600, height = 1000, clock = false, init = null, route = '/dc-requests&dcStats=1&dcBoard=1' } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width, height }, isMobile: width < 500, hasTouch: width < 500 })
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    if (clock) await page.clock.install()
    if (init) await page.addInitScript(init)
    const errors = []
    const warnings = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !/Failed to load resource/.test(m.text())) warnings.push(m.text()) })
    try {
      await page.goto(`${stand.url}?route=${route}&docCheckMd=1&latency=0&shell=1${extra}`)
      // Первая загрузка стенда собирается дольше обычного ожидания.
      await page.locator('.doc-check-page .dc-card').first().waitFor({ timeout: 120000 })
      await body(page, warnings)
      assert.deepEqual(errors, [])
    } finally { await context.close().catch(() => {}) }
  }
  const TALK = '&dcTalk=1&dcTalkNote=1'
  const card = (page, id) => page.locator(`.dcb-board .dc-card[data-id="${id}"]`)
  const counter = (page, id) => card(page, id).locator('.dc-count--talk')
  const win = page => page.locator('.dcb-window')
  const open = async (page, id) => {
    await card(page, id).locator('.dc-card-title').click()
    await win(page).locator('.dc-talk-msg').first().waitFor()
    return win(page)
  }
  const close = async (page) => {
    await win(page).getByRole('button', { name: 'Закрыть' }).click()
    await win(page).waitFor({ state: 'detached' })
  }
  const seen = page => page.evaluate(() => ({ ...window.__fakeDb.dc_request_talk_reads['user-1'].seen }))
  const timeOf = (page, id) => page.evaluate(key => Date.parse(window.__fakeDb.dc_request_comments.find(c => c.id === key).created_at), id)

  it('карточка: примечание — в общем числе, но не в непрочитанных', async () => {
    await run(TALK, async (page, warnings) => {
      await page.waitForFunction(() => document.querySelectorAll('.dcb-board .dc-count--talk.is-unread').length === 3)
      assert.equal(await counter(page, 'd2').getAttribute('title'), 'Обсуждение: 4 сообщения, непрочитанных: 1')
      assert.equal(await counter(page, 'd3').getAttribute('title'), 'Обсуждение: 1 сообщение')
      assert.equal(await counter(page, 'd4').getAttribute('title'), 'Обсуждение: 2 сообщения, непрочитанных: 1', 'обычное после примечания')
      assert.deepEqual(warnings, [])
    })
  })

  it('окно: подпись «Примечание» за автором, не «новое»; отметка «прочитано» — по обычному сообщению', async () => {
    await run(TALK, async (page, warnings) => {
      await page.waitForFunction(() => document.querySelectorAll('.dcb-board .dc-count--talk.is-unread').length === 3)
      const modal = await open(page, 'd2')
      const note = modal.locator('.dc-talk-msg.is-note')
      assert.equal(await note.count(), 1)
      assert.equal(await note.locator('.dc-talk-head b').innerText(), 'Сметчикова Анна Петровна')
      assert.equal(await note.locator('.dc-talk-note').innerText(), 'Примечание')
      assert.equal(await note.locator('.dc-talk-new').count(), 0)
      assert.equal(await note.evaluate(el => el.classList.contains('is-unread') || el.classList.contains('is-mine')), false)
      assert.equal(await modal.locator('.dc-talk-msg.is-unread').count(), 1)
      assert.equal(await modal.locator('.dc-talk-new-mark').innerText(), 'Новое сообщение')
      const [author, caption, time, headBox] = await Promise.all(['.dc-talk-head b', '.dc-talk-note', '.dc-talk-time', '.dc-talk-head']
        .map(sel => note.locator(sel).boundingBox()))
      assert.ok(caption.x - (author.x + author.width) < 16, 'подпись — сразу за автором')
      assert.ok(headBox.x + headBox.width - (time.x + time.width) < 2, `дата — у правого края: ${JSON.stringify({ author, caption, time, headBox })}`)
      await page.waitForFunction(() => window.__fakeDb.dc_request_talk_reads['user-1'].seen.d2)
      assert.equal((await seen(page)).d2, await timeOf(page, 'dcm-3'), 'время примечания в отметку не идёт')
      await close(page)

      await open(page, 'd4')
      await page.waitForFunction(() => window.__fakeDb.dc_request_talk_reads['user-1'].seen.d4)
      assert.equal((await seen(page)).d4, await timeOf(page, 'dcm-d4-1'))
      assert.deepEqual(warnings, [])
    })
  })

  it('без автора — только подпись и дата; длинный текст и переносы — целиком; отмечать прочитанным нечего', async () => {
    for (const viewport of [{ width: 1600, height: 1000 }, { width: 390, height: 844 }]) {
      await run(TALK, async (page, warnings) => {
        await counter(page, 'd3').waitFor()
        const modal = await open(page, 'd3')
        const note = modal.locator('.dc-talk-msg.is-note')
        assert.equal(await note.locator('.dc-talk-head b').count(), 0)
        assert.equal(await note.locator('.dc-talk-head').innerText().then(t => /Сотрудник|новое/.test(t)), false)
        assert.match(await note.locator('.dc-talk-time').innerText(), /\d{2}\.\d{2}\.\d{4}/)
        assert.equal(await modal.locator('.dc-talk-new-mark').count(), 0)
        const body = note.locator('.dc-talk-body')
        const text = await page.evaluate(() => window.__fakeDb.dc_request_comments.find(c => c.id === 'dcm-note-d3').body)
        assert.equal(await body.innerText(), text)
        assert.ok(await body.evaluate(el => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1), 'не обрезан')
        for (const theme of ['light', 'dark']) {
          await page.evaluate(value => document.documentElement.setAttribute('data-theme', value), theme)
          assert.ok(await note.locator('.dc-talk-note').isVisible(), theme)
          assert.ok(await note.locator('.dc-talk-note').evaluate(el => getComputedStyle(el).color !== getComputedStyle(el).backgroundColor), theme)
        }
        await page.waitForTimeout(300)
        assert.equal((await seen(page)).d3, undefined)
        assert.deepEqual(warnings, [])
      }, viewport)
    }
  })

  it('база без колонки отметки: числа и переписка как прежде, колонку спрашивают один раз', async () => {
    await run('&dcTalk=1&dcTalkNoColumn=1', async (page, warnings) => {
      await card(page, 'd2').locator('.dc-count--talk.is-unread').waitFor()
      assert.equal(await counter(page, 'd2').getAttribute('title'), 'Обсуждение: 3 сообщения, непрочитанных: 1')
      const asked = () => page.evaluate(() => window.__supabaseStats.requests.filter(r => r.table === 'dc_request_comments' && r.op === 'select'))
      const before = await asked()
      assert.equal(before.filter(r => r.missing === 'is_note').length, 1)
      await page.clock.fastForward(31000)
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await page.waitForFunction(n => window.__supabaseStats.requests.filter(r => r.table === 'dc_request_comments' && r.op === 'select').length > n, before.length)
      assert.equal((await asked()).filter(r => r.missing).length, 1, 'повторно без колонки не спрашивает')
      const modal = await open(page, 'd2')
      assert.equal(await modal.locator('.dc-talk-msg').count(), 3)
      assert.equal(await modal.locator('.dc-talk-note').count(), 0)
      assert.deepEqual(warnings, [])
    }, { clock: true })
  })

  // Отказ на запрос чисел с колонкой отметки; все запрошенные списки полей — в window.__talkCols.
  const refuse = (error) => `window.__talkCols = []
    window.__fakeHold = ({ table, op, cols }) => {
      if (table !== 'dc_request_comments' || op !== 'select' || !String(cols).startsWith('request_id')) return {}
      window.__talkCols.push(cols)
      return String(cols).includes('is_note') ? { error: ${JSON.stringify(error)} } : {}
    }`
  for (const [name, error] of [
    ['время ожидания', { code: '57014', message: 'canceling statement due to statement timeout' }],
    ['нет другой колонки', { code: '42703', message: 'column dc_request_comments.created_at does not exist' }],
  ]) {
    it(`другой отказ (${name}) за отсутствие колонки не принимается`, async () => {
      await run(TALK, async (page, warnings) => {
        await page.waitForFunction(() => window.__talkCols.length > 0)
        await page.waitForTimeout(200)
        assert.equal(await counter(page, 'd2').count(), 0, 'чисел нет — не посчитаны')
        const cols = await page.evaluate(() => window.__talkCols)
        assert.ok(cols.every(c => c.includes('is_note')), cols.join(' | '))
        assert.ok(warnings.some(w => w.includes(error.message)), warnings.join(' | '))
      }, { init: refuse(error) })
    })
  }

  it('доска ДП/ДС колонку отметки не спрашивает', async () => {
    const record = `window.__talkCols = []
      window.__fakeHold = ({ table, op, cols }) => {
        if (table === 'doc_check_request_comments' && op === 'select') window.__talkCols.push(cols)
        return {}
      }`
    await run('', async (page) => {
      await page.waitForFunction(() => window.__talkCols?.includes('request_id, author_user_id, created_at'))
      assert.ok(!(await page.evaluate(() => window.__talkCols)).some(c => String(c).includes('is_note')))
    }, { route: '/doc-check-requests&docCheck=1', init: record })
  })
})
