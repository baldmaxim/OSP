// «Заявки на ДС»: обсуждение в окне заявки и счётчик на карточке доски (миграция 20270424) — общие компоненты с «Заявками на проверку
// ДП/ДС» (components/discussion; их поведение у ДП/ДС — doc-check-chat.test.mjs). Здесь — то, что у раздела своё: размещение в окне, подраздел
// «Из обсуждения», файлы переписки вне реестра и выгрузки, закрытие окна с неотправленным, окна поверх, удаление заявки насовсем и база
// без миграции. Стенд tests/tender/ui (route=/dc-requests&dcStats=1&dcBoard=1&dcTalk=1, см. seed.js); база и права —
// dc-request-talk-db.test.mjs. Люди вымышленные.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import { DC_CHAT_CATEGORY, dcRequestDocRows, splitChatFiles } from '../../src/utils/dcRequestDocs.js'
import { groupDocsByRequest } from '../../src/utils/dcRequestView.js'
import { postedChatFiles } from '../../src/utils/discussion.js'

const PDF = (name) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') })

describe('Файлы обсуждения «Заявок на ДС»: правила без браузера', () => {
  const rows = [
    { id: 'f1', owner_id: 'd2', doc_category: 'general' }, { id: 'c1', owner_id: 'd2', doc_category: DC_CHAT_CATEGORY },
    { id: 'f2', owner_id: 'd2', doc_category: 'final' }, { id: 'c2', owner_id: 'd4', doc_category: DC_CHAT_CATEGORY },
    { id: 'c3', owner_id: 'd2', doc_category: DC_CHAT_CATEGORY }, { id: 'f3', owner_id: 'd4', doc_category: null },
  ]
  it('отделяются от документов заявки: ни в реестр, ни в выгрузку не попадают, число — отдельно', () => {
    const { docs, chatCounts } = splitChatFiles(rows)
    assert.deepEqual(docs.map(d => d.id), ['f1', 'f2', 'f3'])
    assert.deepEqual([...chatCounts], [['d2', 2], ['d4', 1]])
    assert.deepEqual(dcRequestDocRows([{ id: 'd2' }, { id: 'd4' }], groupDocsByRequest(docs)).map(r => [r.section.key, r.doc.id]),
      [['general', 'f1'], ['final', 'f2'], ['general', 'f3']])
    assert.deepEqual(splitChatFiles(null), { docs: [], chatCounts: new Map() })
  })
  it('«Из обсуждения» — снимки файлов из сообщений: кто и когда отправил, по порядку переписки', () => {
    assert.deepEqual(postedChatFiles([
      { author_name: 'А', created_at: '1', attachments: [{ id: 'x', file_name: 'x.pdf' }, null, {}] },
      { author_name: 'Б', created_at: '2', attachments: null },
      { author_name: 'В', created_at: '3', attachments: [{ id: 'y', file_name: 'y.png' }] },
    ]), [{ id: 'x', file_name: 'x.pdf', uploaded_by_name: 'А', created_at: '1' }, { id: 'y', file_name: 'y.png', uploaded_by_name: 'В', created_at: '3' }])
    assert.deepEqual(postedChatFiles(null), [])
  })
})

const launch = browserLaunchOptions()
describe('Обсуждение в окне «Заявки на ДС»', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  // answer — что ответить на вопросы браузера (confirm); все сообщения — в dialogs.
  const run = async (extra, { width = 1600, height = 1000, clock = false } = {}, body) => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width, height }, isMobile: width < 500, hasTouch: width < 500 })
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    if (clock) await page.clock.install()
    const errors = []
    const dialogs = []
    const view = { page, dialogs, answer: true }
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !/Failed to load resource/.test(m.text())) errors.push(m.text()) })
    page.on('dialog', (d) => { dialogs.push(d.message()); (view.answer ? d.accept() : d.dismiss()).catch(() => {}) })
    try {
      await page.goto(`${stand.url}?route=/dc-requests&dcStats=1&dcBoard=1&docCheckMd=1&latency=0&shell=1${extra}`)
      await page.locator('.dcb-board .dc-card').first().waitFor({ timeout: 120000 })
      await body(view)
      assert.deepEqual(errors.filter(e => !view.expected?.test(e)), [])
    } finally { await context.close().catch(() => {}) }
  }
  const TALK = '&dcTalk=1'
  const card = (page, id) => page.locator(`.dcb-board .dc-card[data-id="${id}"]`)
  const counter = (page, id) => card(page, id).locator('.dc-count--talk')
  const win = page => page.locator('.dcb-window')
  const open = async (page, id) => {
    await card(page, id).locator('.dc-card-title').click()
    await win(page).waitFor()
    await win(page).locator('.dc-talk-title').waitFor()
    return win(page)
  }
  const field = modal => modal.getByRole('textbox', { name: 'Новое сообщение' })
  const attach = (modal, files) => modal.getByLabel('Файлы к сообщению', { exact: true }).setInputFiles(files)
  const fromTalk = modal => modal.locator('.rq-part').filter({ hasText: 'Из обсуждения' })
  const chatFilesOf = (page, id) => page.evaluate(key => window.__fakeDb.s3_documents
    .filter(d => d.owner_id === key && d.doc_category === 'dc_request_chat').map(d => d.file_name).sort(), id)
  const isOpen = page => win(page).count().then(n => n === 1)

  it('карточка: число сообщений, непрочитанные — цветом; открыли окно — прочитано, отметка в базе', async () => {
    await run(TALK, {}, async ({ page }) => {
      await page.waitForFunction(() => document.querySelectorAll('.dcb-board .dc-count--talk.is-unread').length === 2)
      assert.equal(await counter(page, 'd2').innerText(), '3')
      assert.equal(await counter(page, 'd2').getAttribute('title'), 'Обсуждение: 3 сообщения, непрочитанных: 1', 'до своего ответа — прочитано')
      assert.equal(await counter(page, 'd3').count(), 0, 'сообщений нет — значка нет')
      assert.equal(await card(page, 'd2').locator('.dc-count[title="Файлы заявки"]').innerText(), '5', 'скрепка считает и файлы обсуждения, как в ДП/ДС')

      const modal = await open(page, 'd2')
      await modal.locator('.dc-talk-new-mark').waitFor()
      assert.equal(await modal.locator('.dc-talk-msg').count(), 3)
      assert.equal(await modal.locator('.dc-talk-msg.is-mine').count(), 1)
      assert.equal(await modal.locator('.dc-talk-msg.is-unread').count(), 1, 'новое подсвечено, пока окно открыто')
      await page.waitForFunction(() => !document.querySelector('.dc-card[data-id="d2"] .dc-count--talk.is-unread'))
      const last = await page.evaluate(() => Date.parse(window.__fakeDb.dc_request_comments.find(c => c.id === 'dcm-3').created_at))
      assert.deepEqual(await page.evaluate(() => window.__fakeDb.dc_request_talk_reads['user-1'].seen), { d2: last })
      assert.equal(await card(page, 'd1').locator('.dc-count--talk.is-unread').count(), 1, 'другая заявка осталась непрочитанной')
    })
  })

  it('окно — размером с окно ДП/ДС, обсуждение справа; в «Из обсуждения» файлы не удаляют и не добавляют', async () => {
    for (const [viewport, want] of [[{ width: 1700, height: 950 }, [1664, 918]], [{ width: 1280, height: 800 }, [1248, 768]]]) {
      await run(TALK, viewport, async ({ page }) => {
        const modal = await open(page, 'd2')
        await fromTalk(modal).locator('.dcr-doc-chip').nth(1).waitFor()
        const box = await modal.boundingBox()
        assert.deepEqual([Math.round(box.width), Math.round(box.height)], want)
        const info = await modal.locator('.dc-general-main').boundingBox()
        const talk = await modal.locator('.dc-general-talk').boundingBox()
        assert.ok(talk.x >= info.x + info.width - 1 && talk.width >= 352 && info.width > talk.width, 'справа, не уже 22rem, сведения шире')
        assert.deepEqual(await fromTalk(modal).locator('.dcr-doc-chip-desc').allInnerTexts(),
          ['Замечания к расчёту.pdf', 'Скриншот 01.12.2026 10-00-00.png'])
        assert.equal(await fromTalk(modal).locator('.dcr-doc-chip-del, .dcr-doc-add').count(), 0)
        const work = modal.locator('.rq-part').filter({ hasText: 'Рабочие документы' })
        assert.equal(await work.locator('.dcr-doc-chip').count(), 2, 'к рабочим документам файлы обсуждения не примешаны')
        await fromTalk(modal).getByRole('button', { name: 'Просмотр' }).nth(1).click()
        await page.locator('.s3-doc-preview').waitFor()
      })
    }
  })

  it('сообщение с файлом: снимок — от базы, файл — в «Из обсуждения», числа на карточке растут, в «Истории» — запись', async () => {
    await run(TALK, {}, async ({ page, dialogs }) => {
      const modal = await open(page, 'd3')
      await modal.getByText('Сообщений пока нет.').waitFor()
      assert.equal(await fromTalk(modal).locator('.dcr-doc-chip').count(), 0, 'файлов обсуждения нет — раздел пуст, в него можно перенести')
      await attach(modal, [PDF('Протокол.pdf'), PDF('Лишний.pdf')])
      await modal.getByRole('button', { name: 'Убрать Лишний.pdf' }).click()
      await field(modal).fill('Протокол — во вложении')
      await field(modal).press('Enter')
      await fromTalk(modal).getByText('Протокол.pdf').waitFor()
      assert.equal(await modal.locator('.dc-talk-msg').count(), 1)
      const { message, file } = await page.evaluate(() => ({
        message: window.__fakeDb.dc_request_comments.find(c => c.request_id === 'd3'),
        file: window.__fakeDb.s3_documents.find(d => d.owner_id === 'd3'),
      }))
      assert.deepEqual([file.owner_type, file.doc_category, file.file_name], ['dc_request', 'dc_request_chat', 'Протокол.pdf'])
      assert.deepEqual(message.attachments, [{ id: file.id, file_name: 'Протокол.pdf', mime_type: 'application/pdf', size_bytes: 8, sha256: null, s3_key: file.s3_key }])
      await page.waitForFunction(() => document.querySelector('.dc-card[data-id="d3"] .dc-count[title="Файлы заявки"]')?.textContent === '1')
      assert.equal(await counter(page, 'd3').innerText(), '1')
      assert.equal(await counter(page, 'd3').getAttribute('class'), 'dc-count dc-count--talk', 'своё сообщение — не новое')
      await modal.getByRole('button', { name: 'История' }).click()
      const event = page.locator('.dcr-history-modal .audit-item').filter({ hasText: 'В обсуждении, файлов: 1' })
      assert.equal(await event.locator('.audit-type').innerText(), 'Файл прикреплён')
      assert.deepEqual(dialogs, [])
    })
  })

  it('скриншот из буфера — миниатюрой в переписке; пока поверх открыто другое окно, вставка в обсуждение не попадает', async () => {
    await run(TALK, {}, async ({ page }) => {
      const modal = await open(page, 'd2')
      await fromTalk(modal).waitFor()
      const paste = target => target.evaluate((el) => {
        const dt = new DataTransfer()
        const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), c => c.charCodeAt(0))
        dt.items.add(new File([png], 'image.png', { type: 'image/png' }))
        const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
        el.dispatchEvent(ev)
        return ev.defaultPrevented
      })
      const pending = modal.locator('.dc-talk-pending-item')
      // Картинка коллеги — поверх окна заявки, окно под ней выключено.
      await modal.locator('.dc-talk-shot-open').click()
      const preview = page.locator('.s3-doc-preview')
      await preview.locator('img.s3-doc-modal-img').waitFor()
      assert.equal(await paste(page.locator('body')), false)
      assert.equal(await pending.count(), 0)
      await page.keyboard.press('Escape')
      await preview.waitFor({ state: 'detached' })
      assert.equal(await isOpen(page), true, 'Escape закрыл только просмотр')

      assert.equal(await paste(modal.locator('.dc-info')), true)
      await pending.locator('img.dc-talk-pending-thumb').waitFor()
      assert.match(await pending.locator('.dc-talk-pending-name').innerText(), /^Скриншот \d\d\.\d\d\.\d{4} \d\d-\d\d-\d\d\.png$/)
      await modal.getByRole('button', { name: 'Отправить' }).click()
      await modal.locator('.dc-talk-msg').nth(3).locator('.dc-talk-shot').waitFor()
      assert.equal(await fromTalk(modal).locator('.dcr-doc-chip').count(), 3)
    })
  })

  it('неотправленное: щелчок мимо и Escape окно не закрывают, «×» переспрашивает; пустое поле — закрываются как раньше', async () => {
    await run(TALK, {}, async (view) => {
      const { page, dialogs } = view
      const modal = await open(page, 'd3')
      const aside = () => page.mouse.click(5, 5)
      const escape = async () => { await modal.locator('.dc-general-main').click({ position: { x: 5, y: 5 } }); await page.keyboard.press('Escape') }
      await field(modal).fill('Не дописано')
      await aside()
      await escape()
      assert.equal(await isOpen(page), true)
      assert.deepEqual(dialogs, [])
      view.answer = false
      await modal.locator('.modal-close').click()
      assert.deepEqual(dialogs, ['Сообщение в обсуждении не отправлено. Закрыть окно без него?'])
      assert.equal(await field(modal).inputValue(), 'Не дописано')

      // Выбранный файл без текста — тоже неотправленное.
      await field(modal).fill('')
      await attach(modal, [PDF('Черновик.pdf')])
      await aside()
      assert.equal(await isOpen(page), true)
      await modal.getByRole('button', { name: 'Убрать Черновик.pdf' }).click()
      await escape()
      await win(page).waitFor({ state: 'detached' })

      await open(page, 'd3')
      await aside()
      await win(page).waitFor({ state: 'detached' })
      await open(page, 'd3')
      await field(modal).fill('Передумал')
      view.answer = true
      await modal.locator('.modal-close').click()
      await win(page).waitFor({ state: 'detached' })
      assert.equal(dialogs.length, 2)
      assert.equal(await page.evaluate(() => window.__fakeDb.dc_request_comments.some(c => c.request_id === 'd3')), false)
    })
  })

  it('файл, брошенный мимо переписки, браузер не открывает; в переписку — прикрепляется', async () => {
    await run(TALK, {}, async ({ page }) => {
      const modal = await open(page, 'd3')
      await modal.getByText('Сообщений пока нет.').waitFor()
      const drop = target => target.evaluate((el) => {
        const dt = new DataTransfer()
        dt.items.add(new File(['%PDF-1.4'], 'Скан.pdf', { type: 'application/pdf' }))
        return ['dragover', 'drop'].map((type) => {
          const ev = new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true })
          el.dispatchEvent(ev)
          return ev.defaultPrevented
        })
      })
      assert.deepEqual(await drop(modal.locator('.dc-detail-head')), [true, true])
      assert.equal(await modal.locator('.dc-talk-pending-item').count(), 0)
      assert.deepEqual(await drop(modal.locator('.dc-talk-list')), [true, true])
      await modal.locator('.dc-talk-pending-item').getByText('Скан.pdf').waitFor()
    })
  })

  it('сообщение не ушло: черновики файлов убраны, текст и выбранные файлы остались', async () => {
    await run(TALK, {}, async ({ page, dialogs }) => {
      const modal = await open(page, 'd3')
      await attach(modal, [PDF('Первый.pdf'), PDF('Второй.pdf')])
      await field(modal).fill('Не дойдёт')
      await page.evaluate(() => {
        window.__fakeHold = ({ table, op }) => (table === 'dc_request_comments' && op === 'insert' ? { error: { code: '42501', message: 'нет права' } } : {})
      })
      await modal.getByRole('button', { name: 'Отправить' }).click()
      await page.waitForFunction(() => document.querySelector('.dc-talk .btn-primary')?.textContent === 'Отправить')
      assert.match(dialogs.at(-1), /Не удалось отправить сообщение: нет права/)
      await page.waitForFunction(() => !window.__fakeDb.s3_documents.some(d => d.owner_id === 'd3'))
      assert.equal(await field(modal).inputValue(), 'Не дойдёт')
      assert.equal(await modal.locator('.dc-talk-pending-item').count(), 2)
    })
  })

  it('сообщения не прочитались: «Повторить»; остальное окно работает', async () => {
    await run(TALK, {}, async (view) => {
      const { page } = view
      view.expected = /Не удалось загрузить обсуждение заявки/
      await counter(page, 'd2').waitFor()
      await page.evaluate(() => { window.__fakeHold = ({ table }) => (table === 'dc_request_comments' ? { error: { code: '57014', message: 'время вышло' } } : {}) })
      const modal = await open(page, 'd2')
      await modal.getByText('Не удалось загрузить.').waitFor()
      assert.equal(await field(modal).count(), 0)
      assert.equal(await modal.locator('.rq-part').first().locator('.dcr-doc-chip').count(), 2)
      await page.evaluate(() => { window.__fakeHold = null })
      await modal.getByRole('button', { name: 'Повторить' }).click()
      await modal.locator('.dc-talk-msg').nth(2).waitFor()
    })
  })

  it('окно открыли раньше, чем прочитались отметки: новое всё равно подсвечено, прочитано — после показа', async () => {
    await run(TALK, {}, async ({ page }) => {
      // Уйти и вернуться: страница начинает заново, а отметки «прочитано» задерживаются до сигнала.
      await page.evaluate(() => {
        window.__navigate('/tasks')
        const state = window.__fakeRpc.dc_request_talk_state
        window.__marked = 0
        const mark = window.__fakeRpc.dc_request_talk_mark
        window.__fakeRpc.dc_request_talk_mark = (args) => { window.__marked += 1; return mark(args) }
        window.__fakeRpc.dc_request_talk_state = async (args) => { await new Promise((r) => { window.__letReads = r }); return state(args) }
      })
      await page.locator('.dcb-board').waitFor({ state: 'detached' })
      await page.evaluate(() => { window.__navigate('/dc-requests') })
      const modal = await open(page, 'd2')
      await modal.locator('.dc-talk-msg').nth(2).waitFor()
      assert.equal(await modal.locator('.dc-talk-msg.is-unread').count(), 0)
      assert.equal(await page.evaluate(() => window.__marked), 0, 'отметки ещё не известны — прочитанным не помечаем')
      await page.evaluate(() => window.__letReads())
      await modal.locator('.dc-talk-msg.is-unread').waitFor()
      await page.waitForFunction(() => window.__marked === 1)
      assert.equal(await modal.locator('.dc-talk-msg.is-unread').count(), 1)
    })
  })

  it('числа не прочитались из-за сбоя: доска и окно как без обсуждения, при открытии окна — ещё попытка', async () => {
    await run(TALK, {}, async (view) => {
      const { page } = view
      view.expected = /Не удалось посчитать сообщения заявок/
      await counter(page, 'd2').waitFor()
      await page.evaluate(() => {
        window.__navigate('/tasks')
        window.__fakeHold = ({ table }) => (table === 'dc_request_comments' ? { error: { code: 'PGRST000', message: 'нет связи с базой' } } : {})
      })
      await page.locator('.dcb-board').waitFor({ state: 'detached' })
      await page.evaluate(() => window.__navigate('/dc-requests'))
      await card(page, 'd2').locator('.dc-card-title').click()
      await win(page).waitFor()
      await page.waitForTimeout(200)
      assert.equal(await page.locator('.dc-talk, .dc-count--talk').count(), 0)
      await page.keyboard.press('Escape')
      await win(page).waitFor({ state: 'detached' })
      await page.evaluate(() => { window.__fakeHold = null })
      const modal = await open(page, 'd2')
      await modal.locator('.dc-talk-msg').nth(2).waitFor()
      await counter(page, 'd2').waitFor()
    })
  })

  it('возврат на вкладку браузера: новое сообщение коллеги — на карточке и в открытом окне, не чаще раза в 30 с', async () => {
    await run(TALK, { clock: true }, async ({ page }) => {
      const say = id => page.evaluate(rid => window.__fakeDb.dc_request_comments.push({ id: `new-${rid}`, request_id: rid, author_user_id: 'user-3',
        author_name: 'Юристова Мария Андреевна', body: 'Новое', attachments: [], created_at: new Date().toISOString() }), id)
      const back = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      const modal = await open(page, 'd3')
      await modal.getByText('Сообщений пока нет.').waitFor()
      await say('d3')
      await say('d5')
      await back()
      await page.waitForTimeout(300)
      assert.equal(await modal.locator('.dc-talk-msg').count(), 0)
      await page.clock.fastForward(31000)
      await back()
      await modal.locator('.dc-talk-msg.is-unread .dc-talk-body').getByText('Новое').waitFor()
      await page.waitForFunction(() => document.querySelector('.dc-card[data-id="d5"] .dc-count--talk.is-unread'))
      assert.equal(await card(page, 'd3').locator('.dc-count--talk.is-unread').count(), 0, 'открытое окно — прочитано')
    })
  })

  it('своё сообщение перерисовывает только свою карточку', async () => {
    await run(`${TALK}&dcMany=5`, {}, async ({ page }) => {
      const modal = await open(page, 'd3')
      await modal.getByText('Сообщений пока нет.').waitFor()
      await page.waitForTimeout(200)
      await page.evaluate(() => {
        window.__props = el => el[Object.keys(el).find(k => k.startsWith('__reactProps$'))]
        window.__marks = new Map([...document.querySelectorAll('.dcb-board .dc-card')].map(el => [el.dataset.id, window.__props(el)]))
      })
      await field(modal).fill('Набор текста доску не трогает')
      const redrawn = () => page.evaluate(() => [...document.querySelectorAll('.dcb-board .dc-card')]
        .filter(el => window.__marks.get(el.dataset.id) !== window.__props(el)).map(el => el.dataset.id))
      assert.deepEqual(await redrawn(), [])
      await field(modal).press('Enter')
      await counter(page, 'd3').waitFor()
      assert.deepEqual(await redrawn(), ['d3'])
    })
  })

  it('только просмотр раздела: пишет и прикладывает файлы, а документы заявки не меняет', async () => {
    await run(`${TALK}&canEdit=0`, {}, async ({ page }) => {
      const modal = await open(page, 'd2')
      await fromTalk(modal).waitFor()
      assert.equal(await modal.locator('.dcr-doc-chip-del, .dcr-doc-add').count(), 0)
      await attach(modal, [PDF('От инженера.pdf')])
      await modal.getByRole('button', { name: 'Отправить' }).click()
      await fromTalk(modal).getByText('От инженера.pdf').waitFor()
    })
  })

  it('в реестре файлов обсуждения нет, и обсуждение не читается', async () => {
    await run(TALK, {}, async ({ page }) => {
      await page.locator('.dc-view-switch[aria-label="Вид"]').getByRole('button', { name: 'Реестр', exact: true }).click()
      const row = page.locator('.dcr-table tbody tr').filter({ hasText: 'ДС-d2' }).first()
      await row.locator('.dcr-docs-toggle').click()
      await row.getByText('Письмо.docx').waitFor()
      assert.doesNotMatch(await page.locator('.dcr-table').innerText(), /Замечания к расчёту|Скриншот 01/)
      const reads = () => page.evaluate(() => window.__supabaseStats.requests.filter(r => r.table === 'dc_request_comments').length)
      const was = await reads()
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      await page.waitForTimeout(200)
      assert.equal(await reads(), was)
    })
  })

  it('удаление заявки насовсем: документы, затем сама заявка с сообщениями, затем файлы обсуждения', async () => {
    await run(TALK, {}, async ({ page, dialogs }) => {
      await page.evaluate(() => {
        const fdb = window.__fakeDb
        Object.assign(fdb.dc_requests.find(r => r.id === 'd2'), { deleted_at: new Date().toISOString() })
        window.__fakeTouch('dc_requests')
        // Как в базе: файл из отправленного сообщения не удалить, пока сообщение есть.
        window.__order = []
        window.__fakeHold = ({ table, op, filters }) => {
          if (op !== 'delete') return {}
          const id = filters.find(f => f.col === 'id')?.val
          const posted = table === 's3_documents' && fdb.dc_request_comments.some(c => c.attachments.some(a => a.id === id))
          window.__order.push([table, id, posted])
          return posted ? { error: { code: '42501', message: 'файл из обсуждения не удаляется' } } : {}
        }
        window.__navigate('/tasks')
      })
      await page.locator('.dcb-board').waitFor({ state: 'detached' })
      await page.evaluate(() => window.__navigate('/dc-requests'))
      await page.getByRole('button', { name: /^Удалённые \(2\)/ }).click()
      await page.locator('.dcr-table tbody tr').filter({ hasText: 'ДС-d2' }).first()
        .getByRole('button', { name: 'Удалить заявку безвозвратно' }).click()
      await page.getByRole('button', { name: /^Удалённые \(1\)/ }).waitFor()
      await page.waitForFunction(() => !window.__fakeDb.s3_documents.some(d => d.owner_id === 'd2'))
      assert.equal(await page.evaluate(() => window.__fakeDb.dc_request_comments.some(c => c.request_id === 'd2')), false)
      const s3 = await page.evaluate(() => window.__fakeS3Actions.filter(a => a.action === 'delete').map(a => a.s3_key.split('/').at(-1).slice(0, 5)))
      assert.deepEqual(s3.slice(0, 3).sort(), ['dcf-1', 'dcf-2', 'dcf-3'])
      assert.deepEqual(s3.slice(3).sort(), ['dct-1', 'dct-2'])
      assert.deepEqual(dialogs.length, 1, 'только вопрос об удалении')
    })
  })

  it('телефон (390 px): одной лентой — сведения, документы, обсуждение; без горизонтальной прокрутки', async () => {
    await run(`${TALK}&dcTalkMany=12`, { width: 390, height: 844 }, async ({ page }) => {
      const modal = await open(page, 'd1')
      await modal.locator('.dc-talk-msg').nth(11).waitFor()
      const box = await modal.boundingBox()
      assert.deepEqual([box.x, box.y, box.width, box.height], [0, 0, 390, 844])
      const docs = await modal.locator('.rq-part').first().boundingBox()
      const talk = await modal.locator('.dc-general-talk').boundingBox()
      assert.ok(talk.y > docs.y + docs.height && talk.width === 390, 'обсуждение — под сведениями, во всю ширину')
      assert.equal(await modal.locator('.dc-talk-list').evaluate(el => el.scrollHeight - el.clientHeight), 0, 'своей прокрутки у переписки нет')
      assert.equal(await modal.locator('.dc-detail-body').evaluate(el => el.scrollWidth - el.clientWidth), 0)
      for (const el of await modal.locator('.dc-talk-attach').all()) assert.ok((await el.boundingBox()).height >= 40)
    })
  })

  it('миграции ещё нет: ни значка, ни обсуждения, окно прежнего размера, функций «прочитано» страница не зовёт', async () => {
    await run('', {}, async ({ page }) => {
      await page.evaluate(() => { window.__fakeRpc = new Proxy({}, { get: (_, name) => { (window.__rpcAsked ||= []).push(String(name)); return undefined } }) })
      await card(page, 'd2').locator('.dc-card-title').click()
      await win(page).waitFor()
      await page.waitForTimeout(200)
      assert.equal(await page.locator('.dc-count--talk, .dc-talk, .dc-general-talk').count(), 0)
      assert.equal(await fromTalk(win(page)).count(), 0)
      assert.equal(Math.round((await win(page).boundingBox()).width), 1056)
      assert.deepEqual(await page.evaluate(() => (window.__rpcAsked || []).filter(n => /talk/.test(n))), [])
      assert.equal(await card(page, 'd2').locator('.dc-count[title="Файлы заявки"]').innerText(), '3')
      await page.keyboard.press('Escape')
      await win(page).waitFor({ state: 'detached' })
    })
  })

  it('чужая учётка: свои отметки «прочитано»', async () => {
    const since = Date.now() - 1.5 * 24 * 3600 * 1000
    await run(`${TALK}&asUser=user-4&dcTalkSince=${since}`, {}, async ({ page }) => {
      await page.waitForFunction(() => document.querySelector('.dc-card[data-id="d2"] .dc-count--talk.is-unread'))
      assert.equal(await counter(page, 'd2').getAttribute('title'), 'Обсуждение: 3 сообщения, непрочитанных: 1', 'раньше границы — прочитано')
      assert.equal(await card(page, 'd1').locator('.dc-count--talk.is-unread').count(), 0)
      assert.equal((await chatFilesOf(page, 'd2')).length, 2)
    })
  })
})
