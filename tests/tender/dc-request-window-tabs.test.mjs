// «Заявки на ДС»: вкладки окна заявки («Общая», «ОКС», «История»), блок «Расчётная часть» и карточка без итога проверки. Само обсуждение —
// dc-request-talk.test.mjs, документы окна — dc-request-window-docs.test.mjs. Стенд tests/tender/ui (route=/dc-requests&dcStats=1&dcBoard=1;
// dcSto=1, dcSubmission=1, dcSubResp=1 — СТО и ОКС, dcTalk=1 — обсуждение). Люди вымышленные.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const PDF = (name) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') })
const FULL = '&dcSto=1&dcSubmission=1&dcSubResp=1'
const TALK = `${FULL}&dcTalk=1`
const LONG = 'Расценки на монтаж выше договорных, объёмы по автоматике не сходятся с ведомостью. '.repeat(30)

const launch = browserLaunchOptions()
describe('Окно «Заявки на ДС»: вкладки и «Расчётная часть»', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  const run = async (extra, { width = 1600, height = 1000, clock = false } = {}, body) => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width, height }, isMobile: width < 500, hasTouch: width < 500 })
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    page.setDefaultNavigationTimeout(120000)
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

  const card = (page, id) => page.locator(`.dcb-board .dc-card[data-id="${id}"]`)
  const win = page => page.locator('.dcb-window')
  const tab = (page, name) => win(page).getByRole('tab', { name, exact: true })
  const tabNames = page => win(page).getByRole('tab').allInnerTexts()
  const selected = page => win(page).locator('[role="tab"][aria-selected="true"]').innerText()
  const open = async (page, id) => {
    await card(page, id).locator('.dc-card-title').click()
    await win(page).waitFor()
    return win(page)
  }
  const openHistoryFromMenu = async (page, id) => {
    await card(page, id).locator('.dc-card-more').click()
    await page.getByRole('menuitem', { name: 'История', exact: true }).click()
    await win(page).waitFor()
    return win(page)
  }
  const close = async (page) => {
    await win(page).locator('.modal-close').click()
    await win(page).waitFor({ state: 'detached' })
  }
  const events = page => win(page).locator('.audit-item')
  const calc = page => win(page).locator('.dc-box').filter({ has: page.locator('.dc-box-head', { hasText: 'Расчётная часть' }) })
  const line = (scope, label) => scope.locator('.dc-row-kv').filter({ has: scope.page().locator('dt', { hasText: new RegExp(`^${label}$`) }) }).locator('dd')
  const field = modal => modal.getByRole('textbox', { name: 'Новое сообщение' })
  const patchDb = (page, id, patch) => page.evaluate(([rid, p]) => {
    Object.assign(window.__fakeDb.dc_requests.find(r => r.id === rid), p)
    window.__fakeTouch('dc_requests')
  }, [id, patch])
  const revisit = async (page) => {
    await page.evaluate(() => window.__navigate('/tasks'))
    await page.locator('.dcb-board').waitFor({ state: 'detached' })
    await page.evaluate(() => window.__navigate('/dc-requests'))
    await page.locator('.dcb-board .dc-card').first().waitFor()
  }
  // Вставка скриншота и бросок файла — событиями: true — кто-то взял файл себе.
  const paste = target => target.evaluate((el) => {
    const dt = new DataTransfer()
    dt.items.add(new File(['png'], 'image.png', { type: 'image/png' }))
    const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
    el.dispatchEvent(ev)
    return ev.defaultPrevented
  })
  const drop = target => target.evaluate((el) => {
    const dt = new DataTransfer()
    dt.items.add(new File(['%PDF-1.4'], 'Мимо.pdf', { type: 'application/pdf' }))
    for (const type of ['dragover', 'drop']) el.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }))
  })

  it('три вкладки, первой — «Общая»; кнопки «История» в шапке нет; без колонок ОКС нет и вкладки', async () => {
    await run(TALK, {}, async ({ page }) => {
      const modal = await open(page, 'd2')
      assert.deepEqual(await tabNames(page), ['Общая', 'ОКС', 'История'])
      assert.equal(await selected(page), 'Общая')
      assert.equal(await modal.getByRole('button', { name: 'История' }).count(), 0)
      assert.equal(await modal.getByRole('tabpanel').count(), 1)
      await tab(page, 'ОКС').click()
      assert.equal(await modal.getByRole('tabpanel').count(), 1)
      assert.equal(await modal.locator('.dc-info').isVisible(), false)
      assert.equal(await modal.locator('.dc-general-talk').isVisible(), false)
      await tab(page, 'Общая').click()
      assert.equal(await modal.locator('.dc-general-talk').isVisible(), true)
    })
    await run('&dcSto=1&dcTalk=1', {}, async ({ page }) => {
      await open(page, 'd2')
      assert.deepEqual(await tabNames(page), ['Общая', 'История'])
    })
  })

  it('набранное и выбранный файл переживают переход между вкладками; где его не видно, любое закрытие переспрашивает', async () => {
    await run(TALK, {}, async (view) => {
      const { page, dialogs } = view
      const modal = await open(page, 'd3')
      await modal.getByText('Сообщений пока нет.').waitFor()
      await field(modal).fill('Не дописано')
      await modal.getByLabel('Файлы к сообщению', { exact: true }).setInputFiles([PDF('Черновик.pdf')])
      view.answer = false
      const ways = [['щелчок мимо', () => page.mouse.click(5, 5)], ['Escape', () => page.keyboard.press('Escape')], ['«×»', () => modal.locator('.modal-close').click()]]
      // Сколько раз спросили после каждого способа закрыть; окно после «нет» остаётся.
      const asks = async (name) => {
        const counts = []
        for (const [how, act] of ways) {
          const before = dialogs.length
          await act()
          await page.waitForTimeout(100)
          counts.push(dialogs.length - before)
          assert.equal(await win(page).count(), 1, `${name}: ${how}`)
        }
        return counts
      }
      for (const name of ['ОКС', 'История']) {
        await tab(page, name).click()
        assert.deepEqual(await asks(name), [1, 1, 1], name)
      }
      await tab(page, 'Общая').click()
      assert.deepEqual(await asks('Общая'), [0, 0, 1], 'набранное на виду — щелчок мимо и Escape молчат')
      assert.deepEqual([...new Set(dialogs)], ['Сообщение в обсуждении не отправлено. Закрыть окно без него?'])
      assert.equal(await field(modal).inputValue(), 'Не дописано')
      assert.equal(await modal.locator('.dc-talk-pending-item').getByText('Черновик.pdf').count(), 1)
      // «Да» — окно закрывается и по Escape.
      view.answer = true
      await tab(page, 'ОКС').click()
      await page.keyboard.press('Escape')
      await win(page).waitFor({ state: 'detached' })
    })
  })

  it('щелчок мимо при раскрытом списке или меню закрывает только их — с неотправленным и без', async () => {
    const places = [
      // Список «Ответственный» на «ОКС»: его правит отдел по удорожанию.
      { name: 'ОКС', extra: `${TALK}&asRole=udorojanie&asUser=ud-2&noEdit=dc_requests`, over: '.fdrop-panel',
        show: async (page, modal) => {
          await tab(page, 'ОКС').click()
          await modal.locator('.dcb-oks .dcr-resp-fdrop .fdrop-trigger').click()
        } },
      // Меню «Перенести в…» блока «Документы» на «Общей».
      { name: 'Общая', extra: TALK, over: '.sh-action-menu', show: (page, modal) => modal.locator('.rq-doc-move').first().press('Enter') },
    ]
    for (const { name, extra, over, show } of places) {
      for (const draft of [true, false]) {
        const at = `${name}, ${draft ? 'с неотправленным' : 'без него'}`
        await run(extra, {}, async (view) => {
          const { page, dialogs } = view
          view.answer = false
          const modal = await open(page, 'd2')
          await modal.locator('.dc-talk-msg').first().waitFor()
          if (draft) await field(modal).fill('Не дописано')
          await show(page, modal)
          await page.locator(over).waitFor()
          await page.mouse.click(5, 5)
          await page.locator(over).waitFor({ state: 'detached' })
          await page.waitForTimeout(100)
          assert.deepEqual([await win(page).count(), dialogs.length], [1, 0], at)
          // Список закрыт — следующий щелчок мимо уже окну: без неотправленного закрывает, с ним переспрашивает, где его не видно.
          await page.mouse.click(5, 5)
          await page.waitForTimeout(100)
          assert.deepEqual([await win(page).count(), dialogs.length], draft ? [1, name === 'Общая' ? 0 : 1] : [0, 0], `${at}: второй щелчок`)
        })
      }
    }
  })

  it('пока открыта другая вкладка, вставка и брошенный файл в обсуждение не попадают', async () => {
    await run(TALK, {}, async ({ page }) => {
      const modal = await open(page, 'd3')
      await modal.getByText('Сообщений пока нет.').waitFor()
      for (const name of ['ОКС', 'История']) {
        await tab(page, name).click()
        assert.equal(await paste(modal.locator('.dc-detail-head')), false, name)
        await drop(modal.locator('.dc-detail-head'))
        await drop(modal.locator('.dc-detail-body:not([hidden])'))
      }
      await tab(page, 'Общая').click()
      assert.equal(await modal.locator('.dc-talk-pending-item').count(), 0)
      assert.equal(await paste(modal.locator('.dc-detail-head')), true, 'на «Общей» вставка снова в обсуждение')
      await modal.locator('.dc-talk-pending-item').waitFor()
    })
  })

  it('меню карточки «История» открывает окно на этой вкладке; прочитано — только после показа переписки', async () => {
    await run(TALK, {}, async ({ page }) => {
      await page.waitForFunction(() => document.querySelector('.dc-card[data-id="d2"] .dc-count--talk.is-unread'))
      const reads = () => page.evaluate(() => window.__fakeDb.dc_request_talk_reads?.['user-1']?.seen.d2 ?? null)
      const modal = await openHistoryFromMenu(page, 'd2')
      assert.equal(await selected(page), 'История')
      await page.waitForTimeout(300)
      assert.equal(await reads(), null, 'переписку не показывали')
      assert.equal(await card(page, 'd2').locator('.dc-count--talk.is-unread').count(), 1)
      assert.equal(await modal.locator('.dc-talk').count(), 0)
      await tab(page, 'Общая').click()
      await modal.locator('.dc-talk-msg.is-unread').waitFor()
      await page.waitForFunction(() => !document.querySelector('.dc-card[data-id="d2"] .dc-count--talk.is-unread'))
      assert.ok(await reads())
      await close(page)
      // Обычный щелчок по той же карточке — снова «Общая».
      await open(page, 'd2')
      assert.equal(await selected(page), 'Общая')
    })
  })

  it('окно исчезло без «Закрыть» (ушли в реестр): следующий щелчок по карточке открывает «Общую»', async () => {
    await run(TALK, {}, async ({ page }) => {
      await openHistoryFromMenu(page, 'd2')
      // Переключатель вида под окном — щелчок по нему из кода.
      const view = name => page.locator('.dc-view-switch[aria-label="Вид"] button', { hasText: name }).evaluate(el => el.click())
      await view('Реестр')
      await page.locator('.dcr-table td.ui-rownum').first().waitFor()
      await view('Доска')
      await card(page, 'd2').waitFor()
      assert.equal(await win(page).count(), 0)
      await open(page, 'd2')
      assert.equal(await selected(page), 'Общая')
    })
  })

  it('сообщение коллеги, пришедшее на другой вкладке, прочитано только после возвращения и видно в конце переписки', async () => {
    await run(`${TALK}&dcTalkMany=20`, { clock: true, height: 700 }, async ({ page }) => {
      const modal = await open(page, 'd1')
      await modal.locator('.dc-talk-msg').nth(19).waitFor()
      await page.waitForFunction(() => window.__fakeDb.dc_request_talk_reads?.['user-1']?.seen.d1)
      const before = await page.evaluate(() => window.__fakeDb.dc_request_talk_reads['user-1'].seen.d1)
      await tab(page, 'ОКС').click()
      await page.clock.fastForward(31000)
      await page.evaluate(() => {
        window.__fakeDb.dc_request_comments.push({ id: 'late', request_id: 'd1', author_user_id: 'user-3', author_name: 'Юристова Мария Андреевна',
          body: 'Пришло, пока смотрели ОКС', attachments: [], created_at: new Date().toISOString() })
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await modal.locator('.dc-talk-msg').nth(20).waitFor({ state: 'attached' })
      await page.waitForTimeout(200)
      assert.equal(await page.evaluate(() => window.__fakeDb.dc_request_talk_reads['user-1'].seen.d1), before)
      await tab(page, 'Общая').click()
      await page.waitForFunction(seen => window.__fakeDb.dc_request_talk_reads['user-1'].seen.d1 > seen, before)
      assert.equal(await modal.locator('.dc-talk-list').evaluate(el => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop)), 0)
    })
  })

  // Где относительно верха списка переписки начинается элемент; меньше нуля или ниже списка — не виден.
  const talkAt = (page, selector, index = 0) => win(page).locator('.dc-talk-list').evaluate((list, [css, at]) => {
    const top = Math.round(list.querySelectorAll(css)[at].getBoundingClientRect().top - list.getBoundingClientRect().top)
    return { top, height: list.clientHeight }
  }, [selector, index])

  it('ушли с «Общей» до загрузки переписки: по возвращении она открывается на черте новых', async () => {
    await run(`${TALK}&dcTalkMany=40`, { height: 700 }, async ({ page }) => {
      await page.evaluate(() => {
        const gate = new Promise((resolve) => { window.__release = resolve })
        window.__fakeHold = ({ table }) => (table === 'dc_request_comments' ? { wait: gate } : {})
      })
      const modal = await open(page, 'd1')
      await modal.locator('.dc-talk').getByText('Загрузка…').waitFor()
      await tab(page, 'ОКС').click()
      await page.evaluate(() => { window.__fakeHold = null; window.__release() })
      await modal.locator('.dc-talk-msg').nth(39).waitFor({ state: 'attached' })
      await tab(page, 'Общая').click()
      assert.ok(Math.abs((await talkAt(page, '.dc-talk-new-mark')).top - 8) <= 1, 'черта новых — у верха списка')
    })
  })

  it('пока смотрели другую вкладку, пришло больше экрана: по возвращении — первое из пришедших, черта новых над ним — вместе с ним', async () => {
    // Прежние не прочитаны — черта новых в начале переписки; прочитаны — прямо над первым из пришедших.
    for (const read of [false, true]) {
      await run(`${TALK}&dcTalkMany=20${read ? `&dcTalkSince=${Date.now()}` : ''}`, { clock: true, height: 700 }, async ({ page }) => {
        const modal = await open(page, 'd1')
        await modal.locator('.dc-talk-msg').nth(19).waitFor()
        assert.equal(await modal.locator('.dc-talk-new-mark').count(), read ? 0 : 1)
        await tab(page, 'ОКС').click()
        await page.clock.fastForward(31000)
        await page.evaluate(() => {
          for (let i = 1; i <= 15; i++) {
            window.__fakeDb.dc_request_comments.push({ id: `late-${i}`, request_id: 'd1', author_user_id: 'user-3', author_name: 'Юристова Мария Андреевна',
              body: `Пришло позже ${i}`, attachments: [], created_at: new Date(Date.now() + i).toISOString() })
          }
          document.dispatchEvent(new Event('visibilitychange'))
        })
        await modal.locator('.dc-talk-msg').nth(34).waitFor({ state: 'attached' })
        await tab(page, 'Общая').click()
        const first = modal.locator('.dc-talk-msg').nth(20)
        assert.match(await first.innerText(), /Пришло позже 1$/)
        assert.equal(await first.evaluate(el => el.previousElementSibling.classList.contains('dc-talk-new-mark')), read)
        const top = await talkAt(page, read ? '.dc-talk-new-mark' : '.dc-talk-msg', read ? 0 : 20)
        assert.ok(Math.abs(top.top - 8) <= 1, `${read ? 'черта новых над первым из пришедших' : 'первое из пришедших'} — у верха списка (${top.top})`)
        const shown = await talkAt(page, '.dc-talk-msg', 20)
        assert.ok(shown.top >= 0 && shown.top < shown.height, 'первое из пришедших видно')
        const last = await talkAt(page, '.dc-talk-msg', 34)
        assert.ok(last.top > last.height, 'пришедшее не помещается в один экран')
      })
    }
  })

  it('«История»: правка из окна видна на вкладке, и записанная уже после перехода на неё — тоже', async () => {
    await run(TALK, {}, async (view) => {
      const { page } = view
      const modal = await open(page, 'd1')
      await tab(page, 'История').click()
      await modal.getByText('Записей нет.').waitFor()
      await tab(page, 'Общая').click()
      const amount = modal.locator('.dca-input').first()
      // Сначала фокус: в нём поле показывает «сырое» число, и fill заменяет его целиком.
      const type = async (value) => { await amount.focus(); await amount.fill(value) }
      await type('150000')
      await amount.blur()
      await page.waitForFunction(() => window.__fakeDb.dc_requests.find(r => r.id === 'd1').amount_before === 150000)
      await tab(page, 'История').click()
      await events(page).filter({ hasText: '150 000,00' }).waitFor()
      // Ответ базы задержан: вкладку открыли раньше, чем появилась запись.
      await tab(page, 'Общая').click()
      await page.evaluate(() => {
        const gate = new Promise((resolve) => { window.__release = resolve })
        window.__fakeHold = ({ table, op }) => (table === 'dc_requests' && op === 'update' ? { wait: gate } : {})
      })
      await type('175000')
      await tab(page, 'История').click()
      await events(page).first().waitFor()
      assert.equal(await events(page).filter({ hasText: '175 000,00' }).count(), 0)
      await page.evaluate(() => { window.__fakeHold = null; window.__release() })
      await events(page).filter({ hasText: '175 000,00' }).waitFor()
      assert.equal(await events(page).count(), 2)

      // Повторное чтение после новой записи не удалось — прежний список остаётся на экране.
      await tab(page, 'Общая').click()
      await page.evaluate(() => {
        const gate = new Promise((resolve) => { window.__release = resolve })
        window.__fakeHold = ({ table, op }) => (table === 'dc_requests' && op === 'update' ? { wait: gate } : {})
      })
      await type('190000')
      await tab(page, 'История').click()
      await events(page).nth(1).waitFor()
      view.expected = /Ошибка загрузки истории заявки/
      const failed = page.waitForEvent('console', m => view.expected.test(m.text()))
      await page.evaluate(() => {
        window.__fakeHold = ({ table }) => (table === 'dc_request_audit_log' ? { error: { message: 'нет связи' } } : {})
        window.__release()
      })
      await failed
      await page.waitForTimeout(100)
      assert.equal(await events(page).count(), 2)
      assert.equal(await modal.getByText('Не удалось загрузить.').count(), 0)
    })
  })

  it('«История»: «Загрузка…», сбой первого чтения с «Повторить» — в окне заявки и в отдельном окне реестра', async () => {
    await run(FULL, {}, async (view) => {
      const { page } = view
      view.expected = /Ошибка загрузки истории заявки/
      await page.evaluate(() => {
        const gate = new Promise((resolve) => { window.__release = resolve })
        window.__fakeHold = ({ table }) => (table === 'dc_request_audit_log' ? { wait: gate } : {})
      })
      const modal = await openHistoryFromMenu(page, 'd4')
      await modal.getByText('Загрузка...').waitFor()
      await page.evaluate(() => { window.__fakeHold = null; window.__release() })
      await events(page).first().waitFor()
      const inWindow = await events(page).allInnerTexts()
      await close(page)

      await page.evaluate(() => { window.__fakeHold = ({ table }) => (table === 'dc_request_audit_log' ? { error: { message: 'нет связи' } } : {}) })
      // Сбой первого чтения — не «Записей нет»; «Повторить» читает заново.
      const retried = async (scope) => {
        await scope.getByText('Не удалось загрузить.').waitFor()
        assert.equal(await scope.getByText('Записей нет.').count(), 0)
        assert.equal(await scope.locator('.loading').count(), 0)
        // Кнопка — ссылкой, как в обсуждении, а не голой кнопкой браузера.
        const look = await scope.getByRole('button', { name: 'Повторить' }).evaluate((el) => {
          const s = getComputedStyle(el)
          return [s.borderTopStyle, s.textDecorationLine]
        })
        assert.deepEqual(look, ['none', 'underline'])
        await page.evaluate(() => { window.__fakeHold = null })
        await scope.getByRole('button', { name: 'Повторить' }).click()
        await scope.locator('.audit-item').first().waitFor()
        assert.deepEqual(await scope.locator('.audit-item').allInnerTexts(), inWindow)
      }
      await openHistoryFromMenu(page, 'd4')
      await retried(modal)
      await close(page)

      await page.locator('.dc-view-switch[aria-label="Вид"]').getByRole('button', { name: 'Реестр', exact: true }).click()
      await page.evaluate(() => { window.__fakeHold = ({ table }) => (table === 'dc_request_audit_log' ? { error: { message: 'нет связи' } } : {}) })
      await page.locator('.dcr-table tbody tr').filter({ hasText: 'ДС-d4' }).first().locator('.btn-history').click()
      const separate = page.locator('.dcr-history-modal')
      await retried(separate)
      assert.equal(await win(page).count(), 0, 'окна заявки в реестре нет')
    })
  })

  it('«ОКС»: отдел по удорожанию меняет статус, ответственного и комментарий, остальные читают', async () => {
    await run(`${FULL}&asRole=udorojanie&asUser=ud-2&noEdit=dc_requests`, {}, async ({ page }) => {
      const modal = await open(page, 'd2')
      await tab(page, 'ОКС').click()
      assert.match(await line(modal.locator('.dcb-oks'), 'Статус').innerText(), /Юристов Юрий Юрьевич · \d\d\.\d\d\.\d{4}/)
      assert.equal(await modal.locator('.dcb-oks .dcr-resp-fdrop').count(), 1)
      await modal.locator('select[aria-label="Статус ОКС"]').selectOption('accepted')
      await page.waitForFunction(() => window.__fakeDb.dc_requests.find(r => r.id === 'd2').submission_check === 'accepted')
      const comment = modal.locator('.dcr-sub-comment')
      await comment.fill('Срок подачи — 20.01')
      // Уход на другую вкладку записывает набранное.
      await tab(page, 'История').click()
      await page.waitForFunction(() => window.__fakeDb.dc_requests.find(r => r.id === 'd2').submission_comment === 'Срок подачи — 20.01')
      await events(page).filter({ hasText: 'Срок подачи — 20.01' }).waitFor()
      await tab(page, 'ОКС').click()
      assert.equal(await modal.locator('.dcr-sub-comment').inputValue(), 'Срок подачи — 20.01')
    })
    await run(`${FULL}&asRole=lawyer`, {}, async ({ page }) => {
      const modal = await open(page, 'd2')
      await tab(page, 'ОКС').click()
      const oks = modal.locator('.dcb-oks')
      assert.equal(await oks.locator('select, textarea, .fdrop-trigger').count(), 0)
      assert.match(await line(oks, 'Статус').innerText(), /Подано заказчику/)
      assert.match(await line(oks, 'Ответственный').innerText(), /Удорожаев/)
      assert.equal(await line(oks, 'Комментарий').innerText(), 'Письмо № 123')
    })
  })

  it('«Расчётная часть»: суммы, СТО и итог одним блоком; в «Заявке» — этап и реквизиты, срока и примечания нет', async () => {
    await run(`${FULL}&dcContracts=1&dcNotes=1`, {}, async ({ page }) => {
      await patchDb(page, 'd2', {
        check_result_notes: LONG, amount_contractor: 800000, amount_after: 700000, vor_amount_before: null, vor_amount_after: null, expected_approval_date: '2027-01-15',
      })
      await revisit(page)
      const modal = await open(page, 'd2')
      assert.equal(await modal.locator('.dc-box-head', { hasText: /^(СТО|ОКС)/ }).count(), 0)
      const block = calc(page)
      assert.equal(await block.locator('.dc-box-aside').innerText(), 'руб. с НДС 22%')
      assert.equal(await block.locator('.dca-input').count(), 5)
      assert.equal(await block.locator('.dca-delta').count() > 0, true)
      assert.equal(await line(block, 'Статус СТО').locator('select[aria-label="Статус СТО"]').count(), 1)
      assert.equal(await line(block, 'Ответственный СТО').count(), 1)
      assert.match(await line(block, 'Итог проверки').locator('.dcr-verdict-badge').innerText(), /С замечаниями\s+\d\d\.\d\d\.\d{4}/)
      const main = modal.locator('.dc-box').filter({ has: page.locator('.dc-box-head', { hasText: /^Заявка$/ }) })
      assert.deepEqual(await main.locator('dt').allInnerTexts(), ['Этап', 'Ответственный', 'Договор', 'Подразделение', 'Тип ДС'])
      assert.equal(await modal.getByText(/Срок согласования|Указать срок|Примечание/).count(), 0)
      assert.equal(await modal.locator('textarea:not([aria-label="Новое сообщение"])').count(), 0)

      // Длинное заключение: не больше четырёх строк, окно прежней высоты; щелчок открывает окно итога с файлами отчёта.
      const text = block.locator('.dcb-conclusion')
      assert.ok((await text.boundingBox()).height <= 82)
      assert.equal(await text.evaluate(el => el.scrollHeight > el.clientHeight), true)
      await text.click()
      const verdict = page.locator('.dcr-verdict-modal')
      assert.equal(await verdict.locator('#dcr-verdict-notes').inputValue(), LONG)
      await verdict.getByText('Отчёт.pdf').waitFor()
      await verdict.locator('.btn-secondary').click()
      await verdict.waitFor({ state: 'detached' })

      // Правка на месте: сумма и статус СТО.
      const agreed = block.getByRole('textbox', { name: 'Согласовано ДС ОСП' })
      await agreed.focus()
      await agreed.fill('650000')
      await agreed.blur()
      await block.locator('select[aria-label="Статус СТО"]').selectOption('in_progress')
      await page.waitForFunction(() => {
        const r = window.__fakeDb.dc_requests.find(x => x.id === 'd2')
        return r.amount_after === 650000 && r.sto_status === 'in_progress'
      })
    })
  })

  it('«Расчётная часть»: без итога — «+ Итог проверки»; права сумм, СТО и итога прежние', async () => {
    await run(FULL, {}, async ({ page }) => {
      await open(page, 'd1')
      await calc(page).getByRole('button', { name: '+ Итог проверки' }).click()
      await page.locator('.dcr-verdict-modal').waitFor()
    })
    await run(`${FULL}&canEdit=0`, {}, async ({ page }) => {
      await open(page, 'd1')
      const block = calc(page)
      assert.equal(await block.locator('input, select, .fdrop-trigger').count(), 0)
      assert.equal(await line(block, 'Итог проверки').innerText(), '—')
      await close(page)
      await open(page, 'd2')
      await calc(page).locator('.dcr-verdict-badge').click()
      assert.equal(await page.locator('.dcr-verdict-modal .btn-primary').count(), 0, 'только чтение')
    })
    await run(`${FULL}&asRole=sto&noEdit=dc_requests`, {}, async ({ page }) => {
      await open(page, 'd1')
      const block = calc(page)
      assert.equal(await block.locator('.dca-input').count(), 0)
      assert.equal(await block.locator('select[aria-label="Статус СТО"]').count(), 1)
      assert.equal(await block.getByRole('button', { name: '+ Итог проверки' }).count(), 0)
    })
    // Без колонок СТО в блоке — суммы и итог.
    await run('', {}, async ({ page }) => {
      await open(page, 'd2')
      assert.deepEqual(await calc(page).locator('dt').allInnerTexts(), ['Итог проверки'])
    })
  })

  // Заголовки разделов «Общей» по колонкам; left — край колонки, по нему видно, две их или одна.
  const columns = page => win(page).locator('.dc-info > .dc-info-col').evaluateAll(els => els.map(col => ({
    left: Math.round(col.getBoundingClientRect().left), boxes: [...col.querySelectorAll('.dc-box-head')].map(h => h.firstChild.textContent),
  })))
  // Строки сумм, не уместившиеся в одну линию или обрезанные.
  const broken = page => win(page).locator('.dca').evaluate((dca) => {
    const right = dca.getBoundingClientRect().right
    return [...dca.querySelectorAll('.dca-row, .dca-delta')].filter((row) => {
      const parts = [...row.querySelectorAll('.dca-label, .dca-value, .dca-delta-abs, .dca-delta-pct')]
      const boxes = parts.map(el => el.getBoundingClientRect())
      const label = row.querySelector('.dca-label')
      return Math.max(...boxes.map(r => r.top)) >= Math.min(...boxes.map(r => r.bottom))
        || label.getBoundingClientRect().height > parseFloat(getComputedStyle(label).lineHeight) * 1.5
        || parts.some(el => el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > right + 1)
    }).map(row => row.textContent)
  })

  it('«Общая»: слева описание и документы, справа «Заявка» и «Расчётная часть»; суммы — в одну строку; тесно — столбцом', async () => {
    const big = { amount_before: 987654321.09, amount_contractor: 912345678.9, amount_after: 123456789.01, vor_amount_before: 954321987.65, vor_amount_after: 111222333.44 }
    for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 800 }]) {
      await run(TALK, viewport, async ({ page }) => {
        await patchDb(page, 'd2', big)
        await revisit(page)
        await open(page, 'd2')
        const [first, second] = await columns(page)
        assert.deepEqual(first.boxes, ['Описание ДС', 'Документы'])
        assert.deepEqual(second.boxes, ['Заявка', 'Расчётная часть'])
        assert.ok(second.left > first.left, `${viewport.width}: две колонки`)
        assert.match(await calc(page).locator('.dca').innerText(), /−/, 'отрицательное отклонение')
        assert.deepEqual(await broken(page), [], String(viewport.width))
      })
    }
    for (const [extra, width] of [[TALK, 1100], [TALK, 390], [FULL, 900]]) {
      await run(extra, { width, height: 844 }, async ({ page }) => {
        await open(page, 'd2')
        const [first, second] = await columns(page)
        assert.deepEqual([...first.boxes, ...second.boxes], ['Описание ДС', 'Документы', 'Заявка', 'Расчётная часть'])
        const tops = await win(page).locator('.dc-info .dc-box').evaluateAll(els => els.map(e => [Math.round(e.getBoundingClientRect().left), e.getBoundingClientRect().top]))
        assert.equal(new Set(tops.map(([left]) => left)).size, 1, `${width}: столбцом`)
        assert.deepEqual(tops.map(([, top]) => top), tops.map(([, top]) => top).sort((a, b) => a - b), `${width}: порядок на экране — как в разметке`)
      })
    }
  })

  it('«ОКС» и «История» — во всю ширину окна, длинное переносится', async () => {
    await run(TALK, {}, async ({ page }) => {
      await patchDb(page, 'd2', { submission_comment: LONG })
      await page.evaluate((text) => {
        window.__fakeDb.dc_request_audit_log.push({ id: 'long', dc_request_id: 'd2', event_type: 'field_updated', description: `Путь: ${text}`, changed_at: new Date().toISOString() })
      }, 'безпробелов'.repeat(60))
      await revisit(page)
      const modal = await open(page, 'd2')
      for (const [name, content] of [['ОКС', '.dcb-oks'], ['История', '.audit-item']]) {
        await tab(page, name).click()
        await modal.locator(content).first().waitFor()
        const body = modal.locator('.dc-detail-body:not([hidden])')
        const gap = await body.evaluate((el, selector) => el.getBoundingClientRect().width - el.querySelector(selector).getBoundingClientRect().width, content)
        assert.ok(gap <= 60, `${name}: поля вкладки, а не половина окна (${gap})`)
        assert.equal(await body.evaluate(el => el.scrollWidth - el.clientWidth), 0, name)
      }
    })
  })

  it('карточка — без итога проверки; в реестре он остаётся', async () => {
    await run(FULL, {}, async ({ page }) => {
      await patchDb(page, 'd3', { check_status: 'not_matches', checked_at: new Date().toISOString() })
      await revisit(page)
      assert.equal(await page.locator('.dcb-board .dcb-verdict').count(), 0)
      assert.doesNotMatch(await page.locator('.dcb-board').innerText(), /С замечаниями|Не соответствует/)
      await page.locator('.dc-view-switch[aria-label="Вид"]').getByRole('button', { name: 'Реестр', exact: true }).click()
      await page.locator('.dcr-table .dcr-verdict-badge', { hasText: 'Не соответствует' }).first().waitFor()
    })
  })

  it('клавиатура: стрелки, Home и End переходят по вкладкам, Tab не уходит из окна, Escape закрывает с любой', async () => {
    await run(TALK, {}, async ({ page }) => {
      await open(page, 'd2')
      const focused = () => page.evaluate(() => [document.activeElement.textContent.trim(), !!document.activeElement.closest('.dcb-window')])
      await tab(page, 'Общая').focus()
      for (const [key, name] of [['ArrowRight', 'ОКС'], ['ArrowRight', 'История'], ['ArrowRight', 'Общая'], ['ArrowLeft', 'История'], ['Home', 'Общая'], ['End', 'История']]) {
        await page.keyboard.press(key)
        assert.deepEqual(await focused(), [name, true], key)
        assert.equal(await selected(page), name, key)
      }
      await events(page).first().waitFor({ state: 'attached' }).catch(() => {})
      for (const key of ['Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
        await page.keyboard.press(key)
        assert.equal((await focused())[1], true, key)
      }
      await page.keyboard.press('Escape')
      await win(page).waitFor({ state: 'detached' })
      assert.equal(await page.evaluate(() => document.activeElement.closest('.dc-card')?.dataset.id), 'd2')
    })
    // «ОКС» и «История»: Tab доходит до самой вкладки, длинную листают клавишами; рамка — внутрь и только у клавиатуры.
    await run(TALK, { height: 700 }, async ({ page }) => {
      await page.evaluate(() => {
        for (let i = 0; i < 60; i++) {
          window.__fakeDb.dc_request_audit_log.push({ id: `kb-${i}`, dc_request_id: 'd2', event_type: 'field_updated', description: `Правка ${i}`,
            changed_at: new Date(Date.now() - i * 1000).toISOString() })
        }
      })
      const modal = await open(page, 'd2')
      const body = modal.locator('.dc-detail-body:not([hidden])')
      const state = () => body.evaluate((el) => {
        const s = getComputedStyle(el)
        return { focused: document.activeElement === el, visible: el.matches(':focus-visible'), ring: s.outlineStyle, inset: parseFloat(s.outlineOffset) < 0 }
      })
      for (const name of ['ОКС', 'История']) {
        await tab(page, name).click()
        await body.click({ position: { x: 4, y: 4 } })
        assert.deepEqual(await state(), { focused: true, visible: false, ring: 'none', inset: false }, `${name}: щелчок мышью рамку не рисует`)
        // Панель — следующая под Tab за последней кнопкой вкладок.
        await tab(page, 'История').focus()
        await page.keyboard.press('Tab')
        assert.deepEqual(await state(), { focused: true, visible: true, ring: 'solid', inset: true }, name)
      }
      await events(page).nth(59).waitFor({ state: 'attached' })
      const top = () => body.evaluate(el => el.scrollTop)
      assert.equal(await top(), 0)
      await page.keyboard.press('PageDown')
      await page.waitForFunction(() => document.querySelector('.dcb-window .dc-detail-body:not([hidden])').scrollTop > 100)
      await page.keyboard.press('End')
      await page.waitForFunction(() => {
        const el = document.querySelector('.dcb-window .dc-detail-body:not([hidden])')
        return el.scrollHeight - el.clientHeight - el.scrollTop <= 1
      })
      await page.keyboard.press('Escape')
      await win(page).waitFor({ state: 'detached' })
    })
  })

  it('телефон (390 px): вкладки под пальцем, блок читается, прокрутки вбок нет', async () => {
    await run(TALK, { width: 390, height: 844 }, async ({ page }) => {
      await patchDb(page, 'd2', { check_result_notes: `${LONG} ${'безпробелов'.repeat(30)}`, amount_before: 123456789012, amount_contractor: 234567890123, amount_after: 198765432109 })
      await revisit(page)
      const modal = await open(page, 'd2')
      const sideways = () => modal.locator('.dc-detail-body:not([hidden])').evaluate((el) => {
        const edge = el.getBoundingClientRect().right
        const out = [...el.querySelectorAll('.dc-box, .dc-box *, .audit-item')].filter(n => n.offsetParent && n.getBoundingClientRect().right > edge + 1)
        return [el.scrollWidth - el.clientWidth, out.length]
      })
      for (const name of ['Общая', 'ОКС', 'История']) {
        assert.ok((await tab(page, name).boundingBox()).height >= 40, name)
        await tab(page, name).click()
        assert.deepEqual(await sideways(), [0, 0], name)
      }
    })
  })

  it('база без обсуждения: вкладки есть, окно прежней ширины и постоянной высоты', async () => {
    await run(FULL, {}, async ({ page }) => {
      const modal = await open(page, 'd2')
      assert.deepEqual(await tabNames(page), ['Общая', 'ОКС', 'История'])
      const size = async () => { const box = await modal.boundingBox(); return [Math.round(box.width), Math.round(box.height)] }
      const first = await size()
      assert.equal(first[0], 1056)
      await tab(page, 'История').click()
      await modal.getByText('Записей нет.').waitFor()
      assert.deepEqual(await size(), first)
      assert.equal(await modal.locator('.dc-talk').count(), 0)
    })
  })
})
