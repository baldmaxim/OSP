// Введённое на экранах «Заявки на проверку ДП/ДС» и «Заявки на ДС» не теряется (план экранов заявок, этап 1):
//   • неотправленное сообщение (текст и файлы) и идущая отправка — в памяти вкладки, по пользователю и заявке
//     (components/discussion/draftStore.js);
//   • щелчок мимо не закрывает окна с вводом: форму ДП/ДС (на доске и у кнопки реестра), «Результат проверки», ссылку на
//     общую таблицу и загрузку файла «Заявок на ДС».
// Стенд tests/tender/ui; «сеть» задерживает __fakeHold (seed.js, fake-supabase.js). Люди вымышленные.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const PDF = (name) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') })
const QUESTION = 'Сообщение в обсуждении не отправлено. Закрыть окно без него?'
const FAILED = 'Не удалось отправить сообщение: нет права'
const DENIED = { code: '42501', message: 'нет права' }

const DP = { route: '/doc-check-requests', extra: '&docCheck=1', board: '.dc-column .dc-card', table: 'doc_check_request_comments',
  card: (id) => `.dc-column .dc-card[data-id="${id}"]`, window: '.dc-detail-modal', category: 'doc_check_chat' }
const DS = { route: '/dc-requests', extra: '&dcStats=1&dcBoard=1&docCheckMd=1&shell=1&dcTalk=1', board: '.dcb-board .dc-card',
  table: 'dc_request_comments', card: (id) => `.dcb-board .dc-card[data-id="${id}"] .dc-card-title`, window: '.dcb-window', category: 'dc_request_chat' }

const launch = browserLaunchOptions()
let stand
let browser

// view.answer — что ответить на вопросы браузера; все вопросы и сообщения — в view.dialogs.
async function run(screen, extra, body, { clock = false } = {}) {
  const context = await browser.newContext({ locale: 'ru-RU', viewport: { width: 1700, height: 950 } })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  if (clock) await page.clock.install()
  const errors = []
  const view = { page, screen, dialogs: [], answer: true }
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()) })
  page.on('dialog', (d) => { view.dialogs.push(d.message()); (view.answer ? d.accept() : d.dismiss()).catch(() => {}) })
  try {
    await page.goto(`${stand.url}?route=${screen.route}&latency=0${screen.extra}${extra}`)
    await page.locator(screen.board).first().waitFor({ timeout: 120000 })
    await body(view)
    assert.deepEqual(errors, [])
  } finally { await context.close().catch(() => {}) }
}

const win = (v) => v.page.locator(v.screen.window)
const field = (v) => win(v).getByRole('textbox', { name: 'Новое сообщение' })
const sendButton = (v) => win(v).locator('.dc-talk .dc-inline-add .btn-primary')
const attach = (v, ...names) => win(v).getByLabel('Файлы к сообщению', { exact: true }).setInputFiles(names.map(PDF))
const pendingNames = (v) => win(v).locator('.dc-talk-pending-name').allInnerTexts()
const bodies = (v) => win(v).locator('.dc-talk-msg .dc-talk-body').allInnerTexts()
const openCard = async (v, id) => {
  await v.page.locator(v.screen.card(id)).first().click()
  await win(v).waitFor()
}
const open = async (v, id) => {
  await openCard(v, id)
  await field(v).waitFor()
}
const close = async (v) => {
  await win(v).locator('.modal-close').click()
  await win(v).waitFor({ state: 'detached' })
}
const go = (v, path) => v.page.evaluate((to) => window.__navigate(to), path)
// Уход, который ни о чём не спрашивает (ссылка, оповещение, «Назад»): другая страница, потом обратно.
const leave = async (v) => {
  await go(v, '/contracts/nowhere')
  await v.page.getByTestId('stand-location').waitFor()
}
const back = async (v) => {
  await go(v, v.screen.route)
  await v.page.locator(v.screen.board).first().waitFor()
}
const stored = (v, id) => v.page.evaluate(([table, key]) => window.__fakeDb[table].filter((c) => c.request_id === key).map((c) => c.body), [v.screen.table, id])
const chatFiles = (v, id) => v.page.evaluate(([category, key]) => window.__fakeDb.s3_documents
  .filter((d) => d.owner_id === key && d.doc_category === category).map((d) => d.file_name), [v.screen.category, id])
const waitStored = (v, id, count) => v.page.waitForFunction(([table, key, n]) => window.__fakeDb[table].filter((c) => c.request_id === key).length === n,
  [v.screen.table, id, count])
const waitMessages = (v, count) => v.page.waitForFunction(([sel, n]) => document.querySelectorAll(`${sel} .dc-talk-msg`).length === n, [v.screen.window, count])
// Задержать отправку: ответ на вставку сообщения ждёт release(). written — строка уже записана, а ответ в пути.
const holdSend = (v, { error = null, written = false } = {}) => v.page.evaluate(([table, err, after]) => {
  const gate = new Promise((resolve) => { window.__release = () => { window.__fakeHold = null; resolve() } })
  window.__fakeHold = (q) => (q.table === table && q.op === 'insert' ? { [after ? 'after' : 'wait']: gate, ...(err ? { error: err } : {}) } : {})
}, [v.screen.table, error, written])
const release = (v) => v.page.evaluate(() => window.__release())
// Набрать, задержать и отправить: поле пустеет сразу, на кнопке — «Отправка…».
const sendHeld = async (v, text, options) => {
  await field(v).fill(text)
  await holdSend(v, options)
  await field(v).press('Enter')
  await win(v).locator('.dc-talk .dc-inline-add .btn-primary', { hasText: 'Отправка…' }).waitFor()
  assert.equal(await field(v).inputValue(), '', 'поле пустеет сразу')
}
const assertDraft = async (v, text, files = []) => {
  await field(v).waitFor()
  assert.equal(await field(v).inputValue(), text)
  assert.deepEqual(await pendingNames(v), files)
}
const assertIdle = async (v) => {
  await win(v).locator('.dc-talk .dc-inline-add .btn-primary', { hasText: 'Отправить' }).waitFor()
}
const assertSentOnce = async (v, id, texts) => {
  await waitStored(v, id, texts.length)
  await waitMessages(v, texts.length)
  assert.deepEqual(await stored(v, id), texts, 'в базе')
  assert.deepEqual(await bodies(v), texts, 'в списке')
  assert.equal(await win(v).locator('.dc-talk-list').getByText('Загрузка…').count(), 0)
}

before(async () => {
  if (!launch) return
  stand = await startStand(REPO)
  browser = await chromium.launch({ ...launch, headless: true })
})
after(async () => {
  await browser?.close()
  await stand?.server.close()
})

const skip = !launch && 'Нет Chromium/Chrome/Edge'

describe('Черновик сообщения: окно заявки на проверку ДП/ДС', { skip, timeout: 600000 }, () => {
  const draft = async (v, id = 'dcr-4') => {
    await open(v, id)
    await attach(v, 'Акт.pdf')
    await field(v).fill('Не дописано')
  }

  it('переживает «Изменить»', async () => {
    await run(DP, '', async (v) => {
      await draft(v)
      await win(v).getByRole('button', { name: 'Изменить' }).click()
      const form = v.page.locator('.dc-form-modal')
      await form.waitFor()
      await form.locator('.modal-close').click()
      await open(v, 'dcr-4')
      await assertDraft(v, 'Не дописано', ['Акт.pdf'])
      assert.deepEqual(v.dialogs, [])
    })
  })

  it('переживает вкладку «История»', async () => {
    await run(DP, '', async (v) => {
      await draft(v)
      await win(v).getByRole('tab', { name: 'История' }).click()
      assert.equal(await field(v).count(), 0)
      await win(v).getByRole('tab', { name: 'Общая' }).click()
      await assertDraft(v, 'Не дописано', ['Акт.pdf'])
    })
  })

  it('переживает ссылку из окна и «Назад»', async () => {
    await run(DP, '&dcDpc=1&dcDpcTender=1', async (v) => {
      await draft(v, 'dcr-dpc-2')
      await win(v).locator('a.dc-detail-tender').click()
      await win(v).waitFor({ state: 'detached' })
      await go(v, -1)
      await v.page.locator(DP.board).first().waitFor()
      await open(v, 'dcr-dpc-2')
      await assertDraft(v, 'Не дописано', ['Акт.pdf'])
      assert.deepEqual(v.dialogs, [])
    })
  })

  it('переживает открытие другой заявки из окна оповещения', async () => {
    await run(DP, '&dcDpc=1&dpAlert=1&dpRecipient=0&asRole=economist&asUser=economist-1', async (v) => {
      await draft(v)
      await v.page.evaluate(() => {
        window.__addAssigned('dcr-3', 'psdc')
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await v.page.locator('.dpa-dialog').getByRole('button', { name: 'Открыть заявку' }).click()
      await win(v).locator('.dc-talk-msg').first().waitFor()
      await assertDraft(v, '', [])
      await close(v)
      await open(v, 'dcr-4')
      await assertDraft(v, 'Не дописано', ['Акт.pdf'])
      assert.deepEqual(v.dialogs, [])
    })
  })

  it('другой пользователь в той же вкладке его не видит', async () => {
    await run(DP, '', async (v) => {
      await draft(v)
      await leave(v)
      await v.page.evaluate(() => { window.__testRole.user = { id: 'user-2' } })
      await back(v)
      await open(v, 'dcr-4')
      await assertDraft(v, '', [])
      await close(v)
      await leave(v)
      await v.page.evaluate(() => { window.__testRole.user = { id: 'user-1' } })
      await back(v)
      await open(v, 'dcr-4')
      await assertDraft(v, 'Не дописано', ['Акт.pdf'])
      assert.deepEqual(v.dialogs, [])
    })
  })

  it('«×» и «Закрыть» спрашивают: отказ оставляет окно и черновик, согласие стирает его', async () => {
    await run(DP, '', async (v) => {
      await draft(v)
      v.answer = false
      await win(v).locator('.modal-close').click()
      await win(v).locator('.dc-detail-actions').getByRole('button', { name: 'Закрыть' }).click()
      assert.deepEqual(v.dialogs, [QUESTION, QUESTION])
      await assertDraft(v, 'Не дописано', ['Акт.pdf'])
      // На «Истории» поля не видно — спрашиваем тоже.
      await win(v).getByRole('tab', { name: 'История' }).click()
      await win(v).locator('.modal-close').click()
      assert.equal(v.dialogs.length, 3)
      assert.equal(await win(v).count(), 1)
      v.answer = true
      await close(v)
      await open(v, 'dcr-4')
      await assertDraft(v, '', [])
      await close(v)
      assert.equal(v.dialogs.length, 4, 'пустое поле — без вопроса')
    })
  })

  it('заявку удалили: окно закрывается без вопроса, после восстановления черновик на месте', async () => {
    await run(DP, '', async (v) => {
      await draft(v)
      await win(v).getByRole('button', { name: 'Удалить', exact: true }).click()
      await win(v).waitFor({ state: 'detached' })
      await v.page.getByRole('button', { name: /^Удалённые/ }).click()
      const row = v.page.locator('tr.dc-row').first()
      await row.click()
      await win(v).locator('.dc-talk-title').waitFor()
      assert.equal(await field(v).count(), 0)
      await close(v)
      await row.getByRole('button', { name: 'Восстановить' }).click()
      await v.page.getByRole('button', { name: /^Удалённые/ }).click()
      await open(v, 'dcr-4')
      await assertDraft(v, 'Не дописано', ['Акт.pdf'])
      assert.equal(v.dialogs.length, 1, 'спросили только об удалении')
      assert.match(v.dialogs[0], /^Удалить заявку/)
    })
  })

  it('переписка не загрузилась: окно закрывается без вопроса, черновик ждёт', async () => {
    await run(DP, '', async (v) => {
      await draft(v)
      await leave(v)
      await back(v)
      await v.page.evaluate(() => {
        window.__fakeHold = (q) => (q.table === 'doc_check_request_comments' && q.filters.some((f) => f.col === 'request_id')
          ? { error: { code: '57014', message: 'время вышло' } } : {})
      })
      await openCard(v, 'dcr-4')
      await win(v).getByText('Не удалось загрузить.').waitFor()
      await close(v)
      await v.page.evaluate(() => { window.__fakeHold = null })
      await open(v, 'dcr-4')
      await assertDraft(v, 'Не дописано', ['Акт.pdf'])
      assert.deepEqual(v.dialogs, [])
    })
  })

  it('отправка в пути: ушли и вернулись до конца — «Отправка…», второй раз не отправить', async () => {
    await run(DP, '', async (v) => {
      await open(v, 'dcr-4')
      await attach(v, 'Акт.pdf')
      await sendHeld(v, 'Первое')
      assert.deepEqual(await pendingNames(v), [])
      await leave(v)
      await back(v)
      await open(v, 'dcr-4')
      assert.equal(await sendButton(v).innerText(), 'Отправка…')
      assert.equal(await sendButton(v).isDisabled(), true)
      assert.equal(await win(v).getByRole('button', { name: 'Прикрепить файл' }).isDisabled(), true)
      assert.equal(await field(v).inputValue(), '')
      await field(v).fill('Второе')
      await field(v).press('Enter')
      await release(v)
      await assertSentOnce(v, 'dcr-4', ['Первое'])
      await assertIdle(v)
      await assertDraft(v, 'Второе', [])
      assert.equal(await win(v).locator('.dc-talk-msg .dc-talk-file').count(), 1)
      assert.deepEqual(await chatFiles(v, 'dcr-4'), ['Акт.pdf'])
      // Файл сообщения — и в «Документах» открытого заново окна.
      await win(v).locator('.rq-part[data-section="chat"]').getByText('Акт.pdf').waitFor()
      assert.deepEqual(v.dialogs, [])
    })
  })

  it('отправка в пути: ушли, она закончилась, вернулись — сообщение одно, поле пустое', async () => {
    await run(DP, '', async (v) => {
      await open(v, 'dcr-4')
      await sendHeld(v, 'Первое')
      await leave(v)
      await release(v)
      await waitStored(v, 'dcr-4', 1)
      await back(v)
      await open(v, 'dcr-4')
      await assertSentOnce(v, 'dcr-4', ['Первое'])
      await assertIdle(v)
      await assertDraft(v, '', [])
    })
  })

  it('набранное до конца отправки остаётся в поле', async () => {
    await run(DP, '', async (v) => {
      await open(v, 'dcr-4')
      await sendHeld(v, 'Первое')
      await field(v).fill('Новое')
      await release(v)
      await assertSentOnce(v, 'dcr-4', ['Первое'])
      await assertIdle(v)
      await assertDraft(v, 'Новое', [])
    })
  })

  it('отправка закончилась, пока открытая заново переписка грузится: не повисает, сообщение одно', async () => {
    await run(DP, '', async (v) => {
      await open(v, 'dcr-4')
      await sendHeld(v, 'Первое')
      await leave(v)
      await back(v)
      // Первое чтение нового окна отвечает списком без сообщения и только после конца отправки.
      await v.page.evaluate(() => {
        const gate = new Promise((resolve) => { window.__releaseRead = resolve })
        let held = false
        window.__fakeHold = (q) => {
          if (held || q.table !== 'doc_check_request_comments' || q.op !== 'select' || !q.filters.some((f) => f.col === 'request_id')) return {}
          held = true
          return { wait: gate, stale: true }
        }
      })
      await openCard(v, 'dcr-4')
      await win(v).locator('.dc-talk-list').getByText('Загрузка…').waitFor()
      await release(v)
      await waitMessages(v, 1)
      await v.page.evaluate(() => window.__releaseRead())
      await v.page.waitForTimeout(200)
      await assertSentOnce(v, 'dcr-4', ['Первое'])
    })
  })

  it('открытая заново переписка уже прочитала отправленное — в списке оно одно', async () => {
    await run(DP, '', async (v) => {
      await open(v, 'dcr-4')
      await sendHeld(v, 'Первое', { written: true })
      await waitStored(v, 'dcr-4', 1)
      await leave(v)
      await back(v)
      await open(v, 'dcr-4')
      await waitMessages(v, 1)
      assert.equal(await sendButton(v).innerText(), 'Отправка…')
      await release(v)
      await assertIdle(v)
      await assertSentOnce(v, 'dcr-4', ['Первое'])
    })
  })

  it('то же окно прочитало отправленное раньше ответа на отправку — в списке оно одно', async () => {
    await run(DP, '', async (v) => {
      await open(v, 'dcr-4')
      await sendHeld(v, 'Первое', { written: true })
      await waitStored(v, 'dcr-4', 1)
      // Вернулись на вкладку браузера: переписка перечитывается (не чаще раза в 30 с).
      await v.page.clock.fastForward(31000)
      await v.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      await waitMessages(v, 1)
      await release(v)
      await assertIdle(v)
      await assertSentOnce(v, 'dcr-4', ['Первое'])
    }, { clock: true })
  })

  it('заранее прочитанная переписка (нажали на карточку до конца отправки) не прячет отправленное', async () => {
    await run(DP, '', async (v) => {
      await open(v, 'dcr-4')
      await sendHeld(v, 'Первое')
      await close(v)
      assert.deepEqual(v.dialogs, [QUESTION], 'идущая отправка — тоже неотправленное')
      const box = await v.page.locator(DP.card('dcr-4')).first().boundingBox()
      await v.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await v.page.mouse.down()
      await v.page.waitForTimeout(200)
      await release(v)
      await waitStored(v, 'dcr-4', 1)
      await v.page.waitForTimeout(200)
      await v.page.mouse.up()
      await win(v).waitFor()
      await field(v).waitFor()
      await assertSentOnce(v, 'dcr-4', ['Первое'])
    })
  })

  it('не отправилось при открытом окне: текст и файлы — в поле перед набранным позже, повтор шлёт один раз', async () => {
    await run(DP, '', async (v) => {
      await open(v, 'dcr-4')
      await attach(v, 'Акт.pdf')
      await sendHeld(v, 'Первое', { error: DENIED })
      await field(v).fill('Второе')
      await release(v)
      await assertIdle(v)
      assert.deepEqual(v.dialogs, [FAILED])
      await assertDraft(v, 'Первое\nВторое', ['Акт.pdf'])
      await v.page.waitForFunction(() => !window.__fakeDb.s3_documents.some((d) => d.owner_id === 'dcr-4' && d.doc_category === 'doc_check_chat'))
      assert.deepEqual(await stored(v, 'dcr-4'), [])
      assert.deepEqual(await bodies(v), [])
      await sendButton(v).click()
      await assertSentOnce(v, 'dcr-4', ['Первое\nВторое'])
      await assertDraft(v, '', [])
      assert.deepEqual(await chatFiles(v, 'dcr-4'), ['Акт.pdf'])
    })
  })

  it('не отправилось при закрытом окне: сообщение об ошибке, текст и файлы ждут у заявки', async () => {
    await run(DP, '', async (v) => {
      await open(v, 'dcr-4')
      await attach(v, 'Акт.pdf')
      await sendHeld(v, 'Первое', { error: DENIED })
      await leave(v)
      await release(v)
      await v.page.waitForFunction(() => !window.__fakeDb.s3_documents.some((d) => d.owner_id === 'dcr-4' && d.doc_category === 'doc_check_chat'))
      await back(v)
      assert.deepEqual(v.dialogs, [FAILED])
      await open(v, 'dcr-4')
      await assertDraft(v, 'Первое', ['Акт.pdf'])
      assert.deepEqual(await stored(v, 'dcr-4'), [])
      await sendButton(v).click()
      await assertSentOnce(v, 'dcr-4', ['Первое'])
    })
  })

  it('согласие закрыть не отменяет начатую отправку: не ушла — её текст вернулся, набранное позже стёрто', async () => {
    await run(DP, '', async (v) => {
      await open(v, 'dcr-4')
      await sendHeld(v, 'Первое', { error: DENIED })
      await field(v).fill('Второе')
      await close(v)
      await release(v)
      await v.page.waitForFunction(() => window.__supabaseStats.active === 0)
      await v.page.waitForTimeout(200)
      assert.deepEqual(v.dialogs, [QUESTION, FAILED])
      await open(v, 'dcr-4')
      await assertDraft(v, 'Первое', [])
    })
  })

  it('после отказа текст длиннее предела не режется и не отправляется, причина — под полем', async () => {
    await run(DP, '', async (v) => {
      await open(v, 'dcr-4')
      await sendHeld(v, 'а'.repeat(3000), { error: DENIED })
      await field(v).fill('б'.repeat(2000))
      await release(v)
      await assertIdle(v)
      assert.equal((await field(v).inputValue()).length, 5001)
      assert.equal(await sendButton(v).isDisabled(), true)
      await win(v).getByText('Сообщение длиннее 4000 знаков — сократите его, чтобы отправить.').waitFor()
      await field(v).press('Enter')
      assert.deepEqual(await stored(v, 'dcr-4'), [])
      assert.equal((await field(v).inputValue()).length, 5001)
      await field(v).fill('коротко')
      await sendButton(v).click()
      await assertSentOnce(v, 'dcr-4', ['коротко'])
    })
  })
})

describe('Черновик сообщения: окно «Заявки на ДС»', { skip, timeout: 600000 }, () => {
  it('переживает уход со страницы; другой пользователь его не видит; согласие в вопросе стирает', async () => {
    await run(DS, '', async (v) => {
      await open(v, 'd3')
      await attach(v, 'Акт.pdf')
      await field(v).fill('Не дописано')
      await leave(v)
      await v.page.evaluate(() => { window.__testRole.user = { id: 'user-2' } })
      await back(v)
      await open(v, 'd3')
      await assertDraft(v, '', [])
      await close(v)
      await leave(v)
      await v.page.evaluate(() => { window.__testRole.user = { id: 'user-1' } })
      await back(v)
      await open(v, 'd3')
      await assertDraft(v, 'Не дописано', ['Акт.pdf'])
      v.answer = false
      await win(v).locator('.modal-close').click()
      await assertDraft(v, 'Не дописано', ['Акт.pdf'])
      v.answer = true
      await close(v)
      await open(v, 'd3')
      await assertDraft(v, '', [])
      assert.deepEqual(v.dialogs, [QUESTION, QUESTION])
    })
  })

  it('отправка в пути: ушли и вернулись до конца; сообщение одно', async () => {
    await run(DS, '', async (v) => {
      await open(v, 'd3')
      await sendHeld(v, 'Первое')
      await leave(v)
      await back(v)
      await open(v, 'd3')
      assert.equal(await sendButton(v).innerText(), 'Отправка…')
      await field(v).fill('Второе')
      await field(v).press('Enter')
      await release(v)
      await assertSentOnce(v, 'd3', ['Первое'])
      await assertIdle(v)
      await assertDraft(v, 'Второе', [])
    })
  })

  it('не отправилось, пока открыта другая вкладка окна: поле с вернувшимся текстом — по его высоте', async () => {
    await run(DS, '', async (v) => {
      await open(v, 'd3')
      const height = async () => (await field(v).boundingBox()).height
      const empty = await height()
      await sendHeld(v, 'Раз\nДва\nТри\nЧетыре', { error: DENIED })
      await win(v).getByRole('tab', { name: 'История' }).click()
      await release(v)
      // Текст вернулся в поле, пока оно спрятано.
      await v.page.waitForFunction(() => document.querySelector('.dcb-window .dc-inline-add textarea').value !== '')
      assert.deepEqual(v.dialogs, [FAILED])
      await win(v).getByRole('tab', { name: 'Общая' }).click()
      await assertDraft(v, 'Раз\nДва\nТри\nЧетыре', [])
      assert.ok(await height() > empty * 1.5, `высота поля ${await height()} при пустом ${empty}`)
    })
  })
})

describe('Щелчок мимо не закрывает окна с вводом', { skip, timeout: 600000 }, () => {
  const AS_BOSS = '&asRole=construction_manager&asUser=boss-1&asName=Строев%20Борис%20Иванович&scope=obj-1'
  const CREATOR = `&dcDpc=1&dpRecipient=0&noEdit=doc_check_requests,admin${AS_BOSS}`
  // Щелчок в углу экрана — по затемнению окна overlay, а не по чему-то поверх него.
  const clickOutside = async (page, overlay) => {
    assert.equal(await page.evaluate((sel) => document.elementFromPoint(5, 5)?.closest(sel) === document.elementFromPoint(5, 5), overlay), true)
    await page.mouse.click(5, 5)
    await page.waitForTimeout(100)
  }
  const formKeeps = async ({ page }) => {
    const form = page.locator('.dc-form-modal')
    await form.getByLabel('Примечание').fill('Не сохранено')
    await form.locator('[data-testid="dc-files"] input[type=file]').setInputFiles(PDF('Проект.pdf'))
    await clickOutside(page, '.modal-overlay')
    assert.equal(await form.count(), 1)
    assert.equal(await form.getByLabel('Примечание').inputValue(), 'Не сохранено')
    assert.equal(await form.locator('[data-testid="dc-files"]').getByText('Проект.pdf').count(), 1)
    return form
  }

  it('форма заявки на доске ДП/ДС: закрывают «×» и «Отмена»', async () => {
    await run(DP, CREATOR, async (v) => {
      await v.page.getByRole('button', { name: '+ Новая заявка' }).click()
      const form = await formKeeps(v)
      await form.locator('.modal-close').click()
      await form.waitFor({ state: 'detached' })
      await v.page.getByRole('button', { name: '+ Новая заявка' }).click()
      await form.getByRole('button', { name: 'Отмена' }).click()
      await form.waitFor({ state: 'detached' })
    })
  })

  it('форма у кнопки «+ Заявка на заключение ДП» реестра', async () => {
    const BUTTON = { route: '/stand/dp-create', extra: '&docCheck=1', board: '.cr-dp-add' }
    await run(BUTTON, CREATOR, async (v) => {
      await v.page.locator('.cr-dp-add').click()
      const form = await formKeeps(v)
      await form.locator('.modal-close').click()
      await form.waitFor({ state: 'detached' })
    })
  })

  it('«Результат проверки», ссылка на общую таблицу и загрузка файла «Заявок на ДС»', async () => {
    await run(DS, '', async (v) => {
      const { page } = v
      await page.getByRole('button', { name: 'Указать ссылку' }).click()
      const url = page.getByPlaceholder('https://docs.google.com/spreadsheets/…')
      await url.fill('https://example.invalid/table')
      await clickOutside(page, '.modal-overlay')
      assert.equal(await url.inputValue(), 'https://example.invalid/table')
      await page.locator('.modal-overlay').getByRole('button', { name: 'Отмена' }).click()
      await url.waitFor({ state: 'detached' })

      await open(v, 'd1')
      await win(v).getByRole('button', { name: '+ Итог проверки' }).click()
      const verdict = page.locator('.dcr-verdict-modal')
      await verdict.locator('.dcr-verdict-option').nth(1).click()
      await verdict.locator('#dcr-verdict-notes').fill('Расхождения в приложении 2')
      await clickOutside(page, '.modal-overlay')
      assert.equal(await verdict.locator('#dcr-verdict-notes').inputValue(), 'Расхождения в приложении 2')
      assert.equal(await verdict.locator('.dcr-verdict-option').nth(1).getAttribute('aria-pressed'), 'true')
      await verdict.locator('.modal-close').click()
      await verdict.waitFor({ state: 'detached' })

      const chooser = page.waitForEvent('filechooser')
      await win(v).getByRole('button', { name: 'Добавить файл: Рабочие документы' }).click()
      await (await chooser).setFiles(PDF('Расчёт.pdf'))
      const upload = page.locator('.dcr-doc-modal')
      await upload.getByPlaceholder('Кратко — что внутри файла').fill('Черновой расчёт')
      await clickOutside(page, '.modal-overlay')
      assert.equal(await upload.getByPlaceholder('Кратко — что внутри файла').inputValue(), 'Черновой расчёт')
      assert.equal(await upload.locator('.dcr-doc-modal-filename').innerText(), 'Расчёт.pdf')
      await upload.getByRole('button', { name: 'Отмена' }).click()
      await upload.waitFor({ state: 'detached' })
    })
  })
})
