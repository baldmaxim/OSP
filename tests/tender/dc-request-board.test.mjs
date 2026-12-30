// «Заявки на ДС», вид «Доска»: колонки по этапу, статусу СТО и статусу ОКС, перенос мышью и из меню, что уходит в базу, отказы,
// права, окно заявки. Стенд tests/tender/ui (route=/dc-requests&dcStats=1&dcBoard=1; dcSto=1, dcSubmission=1 — наборы СТО и ОКС,
// dcOrder=1 — колонки места и триггер миграции 20270423, dcClock — часы «сервера», dcDone=N — завершённые). Модель — в
// dc-request-board-model.test.mjs, триггер базы — в dc-request-board-db.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO as ROOT } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const FULL = '&dcSto=1&dcSubmission=1&dcOrder=1'
const STALE = 'Заявку уже изменил другой сотрудник, данные обновлены'

const column = (page, value) => page.locator(`.dcb-board > .dc-column[data-status="${value}"]`)
const ids = (page, value) => column(page, value).locator('.dc-card-wrap:not([hidden]) > .dc-card').evaluateAll(els => els.map(e => e.dataset.id))
const card = (page, id) => page.locator(`.dcb-board .dc-card[data-id="${id}"]`)
const shownCount = async (page, value) => Number(await column(page, value).locator('.dc-column-count').innerText())
const row = (page, id) => page.evaluate(rid => window.__fakeDb.dc_requests.find(r => r.id === rid), id)
const writes = page => page.evaluate(() => window.__dcWrites.map(w => ({ patch: w.patch, filters: w.filters, select: w.select })))
const clearWrites = page => page.evaluate(() => { window.__dcWrites.length = 0 })
const history = (page, id) => page.evaluate(rid => window.__fakeDb.dc_request_audit_log.filter(e => e.dc_request_id === rid && e.id !== 'al-1'), id)
const settle = async (page) => {
  await page.waitForTimeout(80)
  await page.waitForFunction(() => !document.querySelector('.dcb-board.is-waiting'))
}
// eq с пустым значением настоящий сервер отвергает.
const noEqNull = list => assert.deepEqual(list.flatMap(w => w.filters.filter(([method, , value]) => method === 'eq' && value == null)), [])
const holdWrites = page => page.evaluate(() => {
  const gate = new Promise((resolve) => { window.__release = resolve })
  window.__fakeHold = ({ table, op }) => (table === 'dc_requests' && op === 'update' ? { wait: gate } : {})
})
const release = page => page.evaluate(() => { window.__fakeHold = null; window.__release() })
const OTHER = 'Заявку уже изменил другой сотрудник, данные обновлены'
const KEPT = `${OTHER}. Ваше заключение осталось в окне: проверьте и сохраните ещё раз.`
const DELETED = 'Заявку удалили: результат проверки не записан. Ваше заключение осталось в окне — его можно скопировать.'
const GONE = 'Заявка больше не доступна: окно результата проверки закрыто.'
const SILENT = 'Сервер не ответил. Ваше заключение осталось в окне: проверьте заявку и сохраните ещё раз.'
const EARLIER = 'Прежняя редакция заключения сохранена, а правки после неё — нет. Они остались в окне: проверьте и сохраните ещё раз.'
// Правка «чужими руками»: в базе стенда, мимо страницы.
const patchDb = (page, id, patch) => page.evaluate(([rid, p]) => {
  Object.assign(window.__fakeDb.dc_requests.find(r => r.id === rid), p)
  window.__fakeTouch('dc_requests')
}, [id, patch])
// Уйти из раздела и вернуться: страница перечитывает заявки, данные стенда живут.
async function revisit(page) {
  await page.evaluate(() => window.__navigate('/tasks'))
  await page.locator('.dcb-board').waitFor({ state: 'detached' })
  await page.evaluate(() => window.__navigate('/dc-requests'))
  await page.locator('.dcb-board .dc-card').first().waitFor()
}
// Что перерисовалось: у карточки и у кнопки порядка колонки новые обработчики после каждой отрисовки, свойства узла меняются.
const markRender = page => page.evaluate(() => {
  const props = el => el[Object.keys(el).find(k => k.startsWith('__reactProps$'))]
  window.__marks = [...document.querySelectorAll('.dcb-board .dc-card')].map(el => ['card', el.dataset.id, props(el)])
    .concat([...document.querySelectorAll('.dcb-board > .dc-column')].map(el => ['column', el.dataset.status, props(el.querySelector('.dc-sort-btn'))]))
})
const redrawn = page => page.evaluate(() => {
  const props = el => el[Object.keys(el).find(k => k.startsWith('__reactProps$'))]
  const before = new Map(window.__marks.map(([kind, id, value]) => [`${kind}:${id}`, value]))
  return {
    cards: [...document.querySelectorAll('.dcb-board .dc-card')].filter(el => before.get(`card:${el.dataset.id}`) !== props(el)).map(el => el.dataset.id),
    columns: [...document.querySelectorAll('.dcb-board > .dc-column')]
      .filter(el => before.get(`column:${el.dataset.status}`) !== props(el.querySelector('.dc-sort-btn'))).map(el => el.dataset.status),
  }
})
const focusedCard = page => page.evaluate(() => document.activeElement.closest('.dc-card')?.dataset.id
  ?? (document.activeElement.classList.contains('dcb-board') ? 'board' : document.activeElement.tagName))

// Нажать на карточку и донести до места. at — доля высоты цели: 0.25 — перед ней, 0.75 — после. Заглушка сдвигает карточки, пока
// мышь едет, — как человек, наводимся повторно.
async function drag(page, id, target, { at = 0.25, hold = null, drop = true } = {}) {
  await card(page, id).scrollIntoViewIfNeeded()
  const from = await card(page, id).locator('.dc-card-foot').boundingBox()
  await page.mouse.move(from.x + 40, from.y + 8)
  await page.mouse.down()
  await page.mouse.move(from.x + 60, from.y + 20, { steps: 4 })
  for (const steps of [8, 3, 2]) {
    const box = await target.boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height * at, { steps })
    await page.waitForTimeout(50)
  }
  if (hold) await hold()
  if (drop) await page.mouse.up()
}

describe('Доска «Заявок на ДС»', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 900000 }, () => {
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

  async function open(extra = '', { width = 1600, height = 1000, init = null, route = '/dc-requests', clock = false, wait = '.dc-card' } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width, height }, isMobile: width < 500, hasTouch: width < 500 })
    const page = await context.newPage()
    if (clock) await page.clock.install()
    if (init) await page.addInitScript(init)
    const errors = []
    const dialogs = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('dialog', (d) => {
      if (d.type() !== 'confirm') dialogs.push(d.message())
      d.accept().catch(() => {})
    })
    await page.goto(`${stand.url}?route=${encodeURIComponent(route)}&dcStats=1&dcBoard=1&latency=20&shell=1${extra}`)
    await page.locator(wait).first().waitFor({ timeout: 120000 })
    return { page, errors, dialogs, close: () => context.close().catch(() => {}) }
  }
  // Открыть, выполнить и закрыть; ошибок страницы не должно быть.
  const run = async (extra, options, body) => {
    const view = await open(extra, options)
    try {
      await body(view)
      assert.deepEqual(view.errors, [])
    } finally { await view.close() }
  }
  const viewButton = (page, name) => page.locator('.dc-view-switch[aria-label="Вид"]').getByRole('button', { name, exact: true })
  const setButton = (page, name) => page.locator('.dcb-by').getByRole('button', { name, exact: true })
  const win = page => page.locator('.dcb-window')
  const openWindow = async (page, id) => {
    await card(page, id).locator('.dc-card-title').click()
    await win(page).waitFor()
  }
  const closeWindow = async (page) => {
    await win(page).locator('.modal-close').click()
    await win(page).waitFor({ state: 'detached' })
  }
  const menuMove = async (page, id, label) => {
    await card(page, id).locator('.dc-card-more').click()
    await page.getByRole('menuitem', { name: label, exact: true }).click()
  }
  const saveVerdict = async (page) => {
    await page.locator('.dcr-verdict-modal .dcr-verdict-option').nth(1).click()
    await page.locator('.dcr-verdict-modal .btn-primary').click()
  }

  // ── Вид и наборы ──────────────────────────────────────────────────────────

  it('первой открывается доска; вид и набор колонок переживают обновление страницы', async () => {
    await run(FULL, {}, async ({ page }) => {
      assert.equal(await page.locator('.dcb-board').count(), 1)
      assert.equal(await page.locator('.dcr-table').count(), 0)
      await setButton(page, 'Статус СТО').click()
      await page.reload()
      await column(page, 'not_started').waitFor()
      await viewButton(page, 'Реестр').click()
      await page.locator('.dcr-table').waitFor()
      await page.reload()
      await page.locator('.dcr-table td.ui-rownum').first().waitFor()
      assert.equal(await page.locator('.dcb-board').count(), 0)
      await viewButton(page, 'Доска').click()
      await column(page, 'not_started').waitFor()
    })
  })

  it('три набора колонок; на карточке — статусы двух других', async () => {
    await run(FULL, {}, async ({ page }) => {
      const values = () => page.locator('.dcb-board > .dc-column').evaluateAll(els => els.map(e => e.dataset.status))
      assert.deepEqual(await values(), ['contract_check', 'check_result', 'in_work', 'completed'])
      assert.deepEqual(await card(page, 'd3').locator('.dcb-track > span').allInnerTexts(), ['СТО:', 'ОКС:'])
      await setButton(page, 'Статус СТО').click()
      assert.deepEqual(await values(), ['not_started', 'in_progress', 'completed', 'not_required'])
      assert.deepEqual(await card(page, 'd3').locator('.dcb-track > span').allInnerTexts(), ['Этап:', 'ОКС:'])
      await setButton(page, 'Статус ОКС').click()
      assert.deepEqual(await values(), ['not_checked', 'incomplete', 'accepted', 'submitted', 'not_submitted'])
      assert.deepEqual(await ids(page, 'submitted'), ['d2'])
      assert.equal(await page.getByText('Статус ОКС меняет отдел по удорожанию').count(), 1)
      assert.equal(await page.locator('.dcb-board .dc-card[data-movable]').count(), 0)
    })
  })

  it('без колонок СТО и ОКС их наборов нет: показывается «Этап», выбор в браузере не меняется', async () => {
    const init = () => { if (!localStorage.getItem('dcRequests:boardSet')) localStorage.setItem('dcRequests:boardSet', '"sto"') }
    await run('&dcOrder=1', { init }, async ({ page }) => {
      await column(page, 'contract_check').waitFor()
      assert.deepEqual(await page.locator('.dcb-by .dc-view-btn').allInnerTexts(), ['Этап'])
      assert.equal(await card(page, 'd3').locator('.dcb-track').count(), 0)
      assert.equal(await page.evaluate(() => localStorage.getItem('dcRequests:boardSet')), '"sto"')
    })
  })

  // ── Перенос ───────────────────────────────────────────────────────────────

  it('внутри колонки пишется только место, пока заявка в этой колонке', async () => {
    await run(`${FULL}&dcMany=4`, {}, async ({ page }) => {
      assert.deepEqual(await ids(page, 'in_work'), ['d3', 'm4', 'm3', 'm2', 'm1'])
      await drag(page, 'm1', card(page, 'm4'), { hold: async () => assert.equal(await page.locator('.dc-card-slot').count(), 1) })
      await settle(page)
      assert.deepEqual(await ids(page, 'in_work'), ['d3', 'm1', 'm4', 'm3', 'm2'])
      assert.equal(await win(page).count(), 0, 'щелчка после броска нет')
      const [write, ...rest] = await writes(page)
      assert.equal(rest.length, 0)
      assert.deepEqual(Object.keys(write.patch), ['board_order_stage'])
      assert.deepEqual(write.filters, [['eq', 'id', 'm1'], ['eq', 'status', 'in_work'], ['is', 'deleted_at', null]])
      assert.equal(write.select, 'id')
      const [above, below, moved] = await Promise.all(['d3', 'm4', 'm1'].map(id => row(page, id)))
      const seconds = r => new Date(r.created_at).getTime() / 1000
      assert.ok(moved.board_order_stage < seconds(above) && moved.board_order_stage > seconds(below), String(moved.board_order_stage))
      assert.equal(above.board_order_stage, null, 'соседи не переписаны')
      assert.deepEqual(await history(page, 'm1'), [])
    })
  })

  it('в другую колонку на выбранное место: статус и место одной условной записью, в «Историю» — смена статуса', async () => {
    await run(`${FULL}&dcMany=2`, {}, async ({ page }) => {
      await drag(page, 'm2', card(page, 'd2'))
      await settle(page)
      assert.deepEqual(await ids(page, 'check_result'), ['m2', 'd2'])
      assert.deepEqual([await shownCount(page, 'check_result'), await shownCount(page, 'in_work')], [2, 2])
      const [write, ...rest] = await writes(page)
      assert.equal(rest.length, 0)
      assert.deepEqual(Object.keys(write.patch).sort(), ['board_order_stage', 'status', 'updated_at'])
      assert.deepEqual(write.filters, [['eq', 'id', 'm2'], ['eq', 'status', 'in_work'], ['is', 'deleted_at', null]])
      assert.equal(write.select, 'id, board_order_stage')
      const target = await row(page, 'd2')
      assert.equal((await row(page, 'm2')).board_order_stage, new Date(target.created_at).getTime() / 1000 + 1)
      await page.waitForFunction(() => window.__fakeDb.dc_request_audit_log.some(e => e.dc_request_id === 'm2' && e.event_type === 'status_changed'))
    })
  })

  it('из меню карточки: место не посылается, наверх ставит база; СТО — так же своим набором', async () => {
    await run(`${FULL}&dcMany=2`, {}, async ({ page }) => {
      await menuMove(page, 'm1', 'Итог проверки')
      await settle(page)
      assert.deepEqual(await ids(page, 'check_result'), ['m1', 'd2'])
      let [write] = await writes(page)
      assert.deepEqual(Object.keys(write.patch).sort(), ['status', 'updated_at'])
      assert.ok((await row(page, 'm1')).board_order_stage > Date.now() / 1000 - 60)
      await clearWrites(page)
      await setButton(page, 'Статус СТО').click()
      const ordered = await ids(page, 'not_started')
      await drag(page, ordered[2], card(page, ordered[0]))
      await settle(page)
      ;[write] = await writes(page)
      assert.deepEqual(Object.keys(write.patch), ['board_order_sto'])
      assert.deepEqual(write.filters.slice(1), [['eq', 'sto_status', 'not_started'], ['is', 'deleted_at', null]])
      assert.equal((await ids(page, 'not_started'))[0], ordered[2])
    })
  })

  it('из «Проверки по договору» — через итог проверки: отмена оставляет карточку, сохранение ставит на место', async () => {
    await run(`${FULL}&dcMany=2`, {}, async ({ page }) => {
      await drag(page, 'd1', card(page, 'm2'))
      await page.locator('.dcr-verdict-modal').waitFor()
      assert.deepEqual(await writes(page), [])
      await page.locator('.dcr-verdict-modal .btn-secondary').click()
      assert.deepEqual(await ids(page, 'contract_check'), ['d1'])
      assert.deepEqual(await ids(page, 'in_work'), ['d3', 'm2', 'm1'])
      await drag(page, 'd1', card(page, 'm2'))
      await saveVerdict(page)
      await page.locator('.dcr-verdict-modal').waitFor({ state: 'detached' })
      await settle(page)
      assert.deepEqual(await ids(page, 'in_work'), ['d3', 'd1', 'm2', 'm1'])
      const list = await writes(page)
      assert.equal(list.length, 1)
      assert.deepEqual(Object.keys(list[0].patch).sort(), ['board_order_stage', 'check_result_notes', 'check_status', 'checked_at', 'checked_by_name', 'status', 'updated_at'])
      assert.deepEqual(list[0].filters, [['eq', 'id', 'd1'], ['eq', 'check_status', 'not_checked'], ['is', 'checked_at', null],
        ['eq', 'status', 'contract_check'], ['is', 'deleted_at', null]])
      assert.equal(list[0].select, 'id, board_order_stage')
      noEqNull(list)
      assert.equal((await row(page, 'd1')).check_status, 'matches_with_remarks')
    })
  })

  it('первый итог проверки из окна: ни одно условие не сравнивает с пустым значением', async () => {
    await run(FULL, {}, async ({ page }) => {
      await openWindow(page, 'd1')
      await win(page).getByRole('button', { name: '+ Итог проверки' }).click()
      await saveVerdict(page)
      await page.locator('.dcr-verdict-modal').waitFor({ state: 'detached' })
      const list = await writes(page)
      assert.deepEqual(list[0].filters, [['eq', 'id', 'd1'], ['eq', 'check_status', 'not_checked'], ['is', 'checked_at', null], ['is', 'deleted_at', null]])
      assert.deepEqual(Object.keys(list[0].patch).sort(), ['check_result_notes', 'check_status', 'checked_at', 'checked_by_name', 'updated_at'])
      noEqNull(list)
      assert.ok((await row(page, 'd1')).checked_at)
    })
  })

  it('отказ сервера: карточка возвращается, сообщение, «История» пуста; следующий перенос проходит', async () => {
    await run(`${FULL}&dcMany=2`, {}, async ({ page, dialogs }) => {
      await page.evaluate(() => { window.__fakeHold = ({ table, op }) => (table === 'dc_requests' && op === 'update' ? { error: { message: 'сбой сети' } } : {}) })
      await drag(page, 'm1', card(page, 'd2'))
      await settle(page)
      assert.deepEqual(await ids(page, 'check_result'), ['d2'])
      assert.deepEqual(await ids(page, 'in_work'), ['d3', 'm2', 'm1'])
      assert.match(dialogs.join('|'), /Ошибка смены статуса: сбой сети/)
      assert.deepEqual(await history(page, 'm1'), [])
      await page.evaluate(() => { window.__fakeHold = null })
      await drag(page, 'm1', card(page, 'd2'))
      await settle(page)
      assert.deepEqual(await ids(page, 'check_result'), ['m1', 'd2'])
    })
  })

  it('пока перенос без ответа, второй не начинается ни мышью, ни из меню; после ответа начинается', async () => {
    await run(`${FULL}&dcMany=3`, {}, async ({ page }) => {
      await holdWrites(page)
      await drag(page, 'm1', card(page, 'd2'))
      await page.locator('.dcb-board.is-waiting').waitFor()
      assert.deepEqual(await ids(page, 'check_result'), ['m1', 'd2'], 'перенос виден сразу')
      await drag(page, 'm2', card(page, 'd2'), { hold: async () => {
        assert.equal(await page.locator('.dc-card-slot, .dc-drag-ghost').count(), 0)
      } })
      await card(page, 'm2').locator('.dc-card-more').click()
      assert.equal(await page.getByRole('menuitem', { name: 'Итог проверки', exact: true }).isDisabled(), true)
      await page.keyboard.press('Escape')
      assert.equal((await writes(page)).length, 1)
      await release(page)
      await settle(page)
      await drag(page, 'm2', card(page, 'd2'))
      await settle(page)
      assert.deepEqual(await ids(page, 'check_result'), ['m1', 'm2', 'd2'])
    })
  })

  it('сервер молчит дольше предела: карточка возвращается, сообщение; запоздавший ответ не применяется', async () => {
    await run(`${FULL}&dcMany=2`, { clock: true }, async ({ page, dialogs }) => {
      await holdWrites(page)
      await drag(page, 'm1', card(page, 'd2'))
      await page.locator('.dcb-board.is-waiting').waitFor()
      await page.clock.fastForward(21000)
      await settle(page)
      assert.deepEqual(dialogs, ['Сервер не ответил, проверьте заявку'])
      assert.deepEqual(await ids(page, 'check_result'), ['d2'])
      await release(page)
      await page.waitForTimeout(400)
      assert.deepEqual(await history(page, 'm1'), [])
      assert.equal((await writes(page)).length, 1)
    })
  })

  for (const [mode, extra] of [['с колонками места', FULL], ['без колонок места', '&dcSto=1&dcSubmission=1']]) {
    it(`заявку изменил коллега (${mode}): строка и «История» не меняются, доска перечитывается`, async () => {
      await run(`${extra}&dcMany=2`, {}, async ({ page, dialogs }) => {
        await page.evaluate(() => {
          Object.assign(window.__fakeDb.dc_requests.find(r => r.id === 'm1'), { status: 'contract_check' })
          window.__fakeTouch('dc_requests')
        })
        await drag(page, 'm1', card(page, 'd2'))
        await settle(page)
        await column(page, 'contract_check').locator('.dc-card[data-id="m1"]').waitFor()
        assert.deepEqual(dialogs, [STALE])
        assert.equal((await row(page, 'm1')).status, 'contract_check')
        assert.deepEqual(await history(page, 'm1'), [])
        const [write] = await writes(page)
        assert.equal(write.select, mode === 'с колонками места' ? 'id, board_order_stage' : 'id')
      })
    })
  }

  it('без колонок места: перенос меняет только статус, внутри колонки ничего не пишет', async () => {
    await run('&dcSto=1&dcSubmission=1&dcMany=3', {}, async ({ page }) => {
      assert.doesNotMatch(await column(page, 'in_work').locator('.dc-sort-btn').getAttribute('title'), /мышью/)
      await drag(page, 'm1', card(page, 'm3'), { hold: async () => assert.equal(await page.locator('.dc-card-slot').count(), 0) })
      await settle(page)
      assert.deepEqual(await writes(page), [])
      await drag(page, 'm1', card(page, 'd2'), { at: 0.75, hold: async () => {
        assert.equal(await column(page, 'check_result').locator('.dc-column-body > :first-child.dc-card-slot').count(), 1, 'заглушка сверху')
      } })
      await settle(page)
      const list = await writes(page)
      assert.deepEqual(list.map(w => [Object.keys(w.patch).sort(), w.select]), [[['status', 'updated_at'], 'id']])
      // Доска стоит по времени создания: m1 старше d2.
      assert.deepEqual(await ids(page, 'check_result'), ['d2', 'm1'])
    })
  })

  for (const clock of [-3600, 3600]) {
    it(`меню, затем бросок рядом, уход и возврат: порядок тот же (часы сервера ${clock} с)`, async () => {
      await run(`${FULL}&dcMany=3&dcClock=${clock}`, {}, async ({ page }) => {
        await menuMove(page, 'm1', 'Итог проверки')
        await settle(page)
        await drag(page, 'm2', card(page, 'm1'))
        await settle(page)
        await drag(page, 'm3', card(page, 'm1'), { at: 0.75 })
        await settle(page)
        assert.deepEqual(await ids(page, 'check_result'), ['m2', 'm1', 'm3', 'd2'])
        await page.evaluate(() => window.__navigate('/tasks'))
        await page.locator('.dcb-board').waitFor({ state: 'detached' })
        await page.evaluate(() => window.__navigate('/dc-requests'))
        await card(page, 'm2').waitFor()
        assert.deepEqual(await ids(page, 'check_result'), ['m2', 'm1', 'm3', 'd2'])
      })
    })
  }

  const notes = page => page.locator('#dcr-verdict-notes')
  const saveButton = page => page.locator('.dcr-verdict-modal .btn-primary')
  const typeVerdict = async (page) => {
    await page.locator('.dcr-verdict-modal .dcr-verdict-option').nth(1).click()
    await notes(page).fill('Расхождения в приложении 2')
  }

  it('«Результат проверки» и правка коллеги: окно с набранным остаётся, второе сохранение проходит по свежей строке', async () => {
    await run(`${FULL}&dcMany=2`, {}, async ({ page, dialogs }) => {
      await drag(page, 'd1', card(page, 'm2'))
      await page.locator('.dcr-verdict-modal').waitFor()
      await typeVerdict(page)
      const current = page.locator('.dcr-verdict-current')
      assert.equal(await current.count(), 0)
      await patchDb(page, 'd1', {
        check_status: 'not_matches', check_result_notes: 'Нет приложения 3', checked_by_name: 'Коллега', checked_at: new Date().toISOString(),
      })
      await saveButton(page).click()
      await page.locator('.dcr-verdict-modal .btn-primary:not(:disabled)').waitFor()
      await settle(page)
      assert.deepEqual(dialogs, [KEPT])
      assert.match(await current.innerText(), /^Сейчас в заявке: Не соответствует.* — Нет приложения 3\s+Коллега · \d/)
      assert.equal(await notes(page).inputValue(), 'Расхождения в приложении 2')
      assert.deepEqual([(await row(page, 'd1')).status, (await row(page, 'd1')).check_status], ['contract_check', 'not_matches'])
      assert.deepEqual(await history(page, 'd1'), [])
      assert.deepEqual(await ids(page, 'contract_check'), ['d1'], 'карточка на месте')
      await saveButton(page).click()
      await page.locator('.dcr-verdict-modal').waitFor({ state: 'detached' })
      await settle(page)
      const saved = await row(page, 'd1')
      assert.deepEqual([saved.status, saved.check_status, saved.check_result_notes], ['in_work', 'matches_with_remarks', 'Расхождения в приложении 2'])
      assert.deepEqual(await ids(page, 'in_work'), ['d3', 'd1', 'm2', 'm1'], 'место броска тоже')
      assert.deepEqual((await writes(page)).at(-1).filters.slice(1, 3).map(f => f.slice(0, 2)), [['eq', 'check_status'], ['eq', 'checked_at']])
      assert.deepEqual(dialogs, [KEPT])
    })
  })

  it('«Результат проверки» и молчащий сервер: окно с набранным остаётся, повторное сохранение проходит', async () => {
    await run(`${FULL}&dcMany=2`, { clock: true }, async ({ page, dialogs }) => {
      await drag(page, 'd1', card(page, 'm2'))
      await page.locator('.dcr-verdict-modal').waitFor()
      await typeVerdict(page)
      await holdWrites(page)
      await saveButton(page).click()
      await page.locator('.dcb-board.is-waiting').waitFor()
      await page.clock.fastForward(21000)
      await page.locator('.dcr-verdict-modal .btn-primary:not(:disabled)').waitFor()
      assert.deepEqual(dialogs, ['Сервер не ответил. Ваше заключение осталось в окне: проверьте заявку и сохраните ещё раз.'])
      assert.equal(await notes(page).inputValue(), 'Расхождения в приложении 2')
      assert.deepEqual(await ids(page, 'contract_check'), ['d1'])
      await page.evaluate(() => { window.__fakeHold = null })
      await saveButton(page).click()
      await page.locator('.dcr-verdict-modal').waitFor({ state: 'detached' })
      assert.equal((await row(page, 'd1')).status, 'in_work')
    })
  })

  it('заявку увели с этапа сверки, пока окно открыто: перевода нет, сохраняется только результат', async () => {
    await run(`${FULL}&dcMany=2`, {}, async ({ page }) => {
      await drag(page, 'd1', card(page, 'm2'))
      await page.locator('.dcr-verdict-modal').waitFor()
      await typeVerdict(page)
      await patchDb(page, 'd1', { status: 'completed' })
      await saveButton(page).click()
      await page.locator('.dcr-verdict-modal .btn-primary:not(:disabled)').waitFor()
      assert.equal(await saveButton(page).innerText(), 'Сохранить')
      assert.equal(await page.locator('.dcr-verdict-current').count(), 0, 'результат тот же, что на открытии')
      assert.equal(await notes(page).inputValue(), 'Расхождения в приложении 2')
      await clearWrites(page)
      await saveButton(page).click()
      await page.locator('.dcr-verdict-modal').waitFor({ state: 'detached' })
      const [write] = await writes(page)
      assert.equal(write.patch.status, undefined)
      assert.equal(write.patch.board_order_stage, undefined)
      const saved = await row(page, 'd1')
      assert.deepEqual([saved.status, saved.check_status], ['completed', 'matches_with_remarks'])
    })
  })

  it('заявку удалили, пока окно открыто: результат не записывается, набранное видно, сохранить нельзя', async () => {
    await run(FULL, {}, async ({ page, dialogs }) => {
      await openWindow(page, 'd1')
      await win(page).getByRole('button', { name: '+ Итог проверки' }).click()
      await typeVerdict(page)
      await patchDb(page, 'd1', { deleted_at: new Date().toISOString() })
      await saveButton(page).click()
      await saveButton(page).waitFor({ state: 'detached' })
      assert.deepEqual(dialogs, [DELETED])
      assert.equal((await row(page, 'd1')).check_status, 'not_checked')
      assert.equal(await notes(page).inputValue(), 'Расхождения в приложении 2')
      assert.deepEqual([await notes(page).isDisabled(), await notes(page).isEditable()], [false, false], 'набранное можно выделить и скопировать')
      assert.deepEqual(await history(page, 'd1'), [])
    })
  })

  it('заявки не стало совсем: окно закрывается с сообщением, окна других заявок не выключены; сбой чтения — не повод', async () => {
    await run(FULL, {}, async ({ page, dialogs }) => {
      await openWindow(page, 'd1')
      await win(page).getByRole('button', { name: '+ Итог проверки' }).click()
      await typeVerdict(page)
      await page.evaluate(() => {
        window.__fakeDb.dc_requests.splice(window.__fakeDb.dc_requests.findIndex(r => r.id === 'd1'), 1)
        window.__fakeTouch('dc_requests')
        window.__fakeHold = ({ table, op }) => (table === 'dc_requests' && op === 'select' ? { error: { message: 'сбой чтения' } } : {})
      })
      await saveButton(page).click()
      await page.locator('.dcr-verdict-modal .btn-primary:not(:disabled)').waitFor()
      await page.waitForTimeout(150)
      assert.deepEqual(dialogs, [KEPT], 'перечитать не вышло: окно с набранным на месте')
      assert.equal(await notes(page).inputValue(), 'Расхождения в приложении 2')
      await page.evaluate(() => { window.__fakeHold = null })
      await saveButton(page).click()
      await page.locator('.dcr-verdict-modal').waitFor({ state: 'detached' })
      await win(page).waitFor({ state: 'detached' })
      assert.deepEqual(dialogs, [KEPT, GONE])
      await openWindow(page, 'd3')
      assert.equal(await page.locator('.dcb-window-host .modal-overlay[inert]').count(), 0)
      await page.keyboard.press('Escape')
      await win(page).waitFor({ state: 'detached' })
    })
  })

  it('ответ потерян, а запись дошла: «История» пишется как при обычном сохранении, окно закрыто', async () => {
    await run(`${FULL}&dcMany=2`, { clock: true }, async ({ page, dialogs }) => {
      await drag(page, 'd1', card(page, 'm2'))
      await page.locator('.dcr-verdict-modal').waitFor()
      await typeVerdict(page)
      await holdWrites(page)
      await saveButton(page).click()
      await page.locator('.dcb-board.is-waiting').waitFor()
      await page.waitForFunction(() => window.__dcWrites.length === 1)
      const [{ patch }] = await writes(page)
      // Сервер записал, но ответа нет; время отдаёт своим написанием.
      await patchDb(page, 'd1', { ...patch, checked_at: patch.checked_at.replace('Z', '+00:00') })
      await page.clock.fastForward(21000)
      await page.locator('.dcr-verdict-modal').waitFor({ state: 'detached' })
      await page.waitForFunction(() => window.__fakeDb.dc_request_audit_log.filter(e => e.dc_request_id === 'd1' && e.id !== 'al-1').length === 3)
      assert.deepEqual((await history(page, 'd1')).map(e => e.field_name).sort(), ['check_result_notes', 'check_status', 'status'])
      assert.deepEqual(dialogs, [])
      assert.ok((await ids(page, 'in_work')).includes('d1'))
      assert.equal((await writes(page)).length, 1)
    })
  })

  for (const [late, name] of [['colleague', 'чужой результат'], ['applied', 'наша запись'], ['edited', 'наша запись, а в окне уже другое'], ['deleted', 'заявку удалили']]) {
    it(`молчат и запись, и перечитывание: одно сообщение и кнопки; поздний ответ применяется (${name})`, async () => {
      await run(`${FULL}&dcMany=2`, { clock: true }, async ({ page, dialogs }) => {
        await drag(page, 'd1', card(page, 'm2'))
        await page.locator('.dcr-verdict-modal').waitFor()
        await typeVerdict(page)
        await page.evaluate(() => {
          const gate = new Promise((resolve) => { window.__releaseRead = resolve })
          window.__fakeHold = ({ table, op }) => {
            if (table !== 'dc_requests' || (op !== 'update' && op !== 'select')) return {}
            if (op === 'select') window.__reading = true
            return { wait: op === 'select' ? gate : new Promise(() => {}) }
          }
        })
        await saveButton(page).click()
        await page.locator('.dcb-board.is-waiting').waitFor()
        await page.waitForFunction(() => window.__dcWrites.length === 1)
        const [{ patch }] = await writes(page)
        await page.clock.fastForward(21000)
        await page.waitForFunction(() => window.__reading)
        assert.deepEqual(dialogs, [], 'ждём перечитывания')
        await page.clock.fastForward(21000)
        await page.locator('.dcr-verdict-modal .btn-primary:not(:disabled)').waitFor()
        assert.deepEqual(dialogs, [SILENT])
        assert.equal(await notes(page).inputValue(), 'Расхождения в приложении 2')
        if (late === 'edited') await notes(page).fill('Другая редакция')
        await patchDb(page, 'd1', {
          colleague: { check_status: 'not_matches', check_result_notes: 'Нет приложения 3', checked_at: new Date().toISOString() },
          applied: patch,
          edited: patch,
          deleted: { deleted_at: new Date().toISOString() },
        }[late])
        await page.evaluate(() => { window.__fakeHold = null; window.__releaseRead() })
        if (late === 'applied') {
          await page.locator('.dcr-verdict-modal').waitFor({ state: 'detached' })
          await page.waitForFunction(() => window.__fakeDb.dc_request_audit_log.filter(e => e.dc_request_id === 'd1' && e.id !== 'al-1').length === 3)
          assert.deepEqual(dialogs, [SILENT])
          return
        }
        if (late === 'edited') {
          await page.waitForFunction(() => window.__fakeDb.dc_request_audit_log.filter(e => e.dc_request_id === 'd1' && e.id !== 'al-1').length === 3)
          await page.waitForTimeout(150)
          assert.deepEqual(dialogs, [SILENT, EARLIER])
          assert.equal(await notes(page).inputValue(), 'Другая редакция')
          assert.equal(await saveButton(page).innerText(), 'Сохранить', 'заявка уже ушла со сверки')
          assert.equal(await page.locator('.dcr-verdict-current').count(), 0, 'сохранено своё')
          assert.equal((await history(page, 'd1')).find(e => e.field_name === 'check_result_notes').new_value, 'Расхождения в приложении 2')
          await saveButton(page).click()
          await page.locator('.dcr-verdict-modal').waitFor({ state: 'detached' })
          assert.equal((await row(page, 'd1')).check_result_notes, 'Другая редакция')
          return
        }
        if (late === 'colleague') await page.locator('.dcr-verdict-current').getByText('Нет приложения 3').waitFor()
        else await saveButton(page).waitFor({ state: 'detached' })
        await page.waitForTimeout(150)
        assert.deepEqual(dialogs, late === 'deleted' ? [SILENT, DELETED] : [SILENT])
        assert.equal(await notes(page).inputValue(), 'Расхождения в приложении 2')
        assert.deepEqual(await history(page, 'd1'), [])
      })
    })
  }

  it('окно закрыли до позднего ответа: сообщений больше нет, своя запись всё равно попадает в «Историю»', async () => {
    for (const late of ['applied', 'deleted', 'colleague']) {
      await run(`${FULL}&dcMany=2`, { clock: true }, async ({ page, dialogs }) => {
        await drag(page, 'd1', card(page, 'm2'))
        await page.locator('.dcr-verdict-modal').waitFor()
        await typeVerdict(page)
        await page.evaluate(() => {
          const gate = new Promise((resolve) => { window.__releaseRead = resolve })
          window.__fakeHold = ({ table, op }) => {
            if (table !== 'dc_requests' || (op !== 'update' && op !== 'select')) return {}
            if (op === 'select') window.__reading = true
            return { wait: op === 'select' ? gate : new Promise(() => {}) }
          }
        })
        await saveButton(page).click()
        await page.waitForFunction(() => window.__dcWrites.length === 1)
        const [{ patch }] = await writes(page)
        await page.clock.fastForward(21000)
        await page.waitForFunction(() => window.__reading)
        await page.clock.fastForward(21000)
        await page.locator('.dcr-verdict-modal .btn-secondary:not(:disabled)').click()
        await page.locator('.dcr-verdict-modal').waitFor({ state: 'detached' })
        await patchDb(page, 'd1', {
          applied: patch,
          deleted: { deleted_at: new Date().toISOString() },
          colleague: { check_status: 'not_matches', checked_at: new Date().toISOString() },
        }[late])
        await page.evaluate(() => { window.__fakeHold = null; window.__releaseRead() })
        if (late === 'applied') {
          await page.waitForFunction(() => window.__fakeDb.dc_request_audit_log.filter(e => e.dc_request_id === 'd1' && e.id !== 'al-1').length === 3)
        } else if (late === 'deleted') await card(page, 'd1').waitFor({ state: 'detached' })
        else {
          // На карточке итога нет: перечитанное видно в окне заявки.
          await openWindow(page, 'd1')
          await win(page).locator('.dcr-verdict-badge', { hasText: 'Не соответствует' }).waitFor()
          await closeWindow(page)
        }
        await page.waitForTimeout(200)
        assert.deepEqual(dialogs, [SILENT], late)
        assert.equal(await page.locator('.dcr-verdict-modal').count(), 0)
        assert.equal((await history(page, 'd1')).length, late === 'applied' ? 3 : 0)
      })
    }
  })

  // Перенос из «Проверки по договору» с итогом: запись уходит, а что с ней стало, страница не знает.
  const sendVerdict = async (page, hook) => {
    await drag(page, 'd1', card(page, 'm2'))
    await page.locator('.dcr-verdict-modal').waitFor()
    await typeVerdict(page)
    await page.evaluate(hook)
    await saveButton(page).click()
    await page.waitForFunction(() => window.__dcWrites.length === 1)
    const [{ patch }] = await writes(page)
    return patch
  }
  const savedOnce = async (page, dialogs, message) => {
    await page.evaluate(() => { window.__fakeHold = null })
    await saveButton(page).click()
    await page.locator('.dcr-verdict-modal').waitFor({ state: 'detached' })
    await page.waitForFunction(() => window.__fakeDb.dc_request_audit_log.filter(e => e.dc_request_id === 'd1' && e.id !== 'al-1').length === 3)
    await page.waitForTimeout(150)
    assert.deepEqual((await history(page, 'd1')).map(e => e.field_name).sort(), ['check_result_notes', 'check_status', 'status'])
    assert.deepEqual(dialogs, [message], 'своя запись — не «другой сотрудник»')
    assert.ok((await ids(page, 'in_work')).includes('d1'))
  }

  for (const [name, error] of [
    ['связь оборвалась', { message: 'TypeError: Failed to fetch', code: '' }],
    // 503 самого шлюза: код есть, а записала ли база — неизвестно.
    ['шлюз ответил PGRST000', { message: 'Сервис данных временно недоступен, повторите запрос', code: 'PGRST000' }],
  ]) {
    it(`запись дошла, а ${name}: повторное «Сохранить» узнаёт свою запись и пишет «Историю»`, async () => {
      await run(`${FULL}&dcMany=2`, {}, async ({ page, dialogs }) => {
        const patch = await sendVerdict(page, `{
          const gate = new Promise((resolve) => { window.__release = resolve })
          window.__fakeHold = ({ table, op }) => (table === 'dc_requests' && op === 'update'
            ? { wait: gate, error: ${JSON.stringify(error)} } : {})
        }`)
        await patchDb(page, 'd1', patch)
        await page.evaluate(() => window.__release())
        await page.locator('.dcr-verdict-modal .btn-primary:not(:disabled)').waitFor()
        const failed = `Ошибка сохранения результата проверки: ${error.message}`
        assert.deepEqual(dialogs, [failed])
        await savedOnce(page, dialogs, failed)
      })
    })
  }

  for (const [name, other] of [['исход', { check_status: 'not_matches' }], ['заключение', { check_result_notes: 'Нет приложения 3' }]]) {
    it(`чужая запись с тем же временем проверки (отличается ${name}) не принимается за свою`, async () => {
      await run(`${FULL}&dcMany=2`, {}, async ({ page, dialogs }) => {
        const patch = await sendVerdict(page, () => {
          const gate = new Promise((resolve) => { window.__release = resolve })
          window.__fakeHold = ({ table, op }) => (table === 'dc_requests' && op === 'update'
            ? { wait: gate, error: { message: 'TypeError: Failed to fetch', code: '' } } : {})
        })
        const { check_status, check_result_notes, checked_at } = patch
        await patchDb(page, 'd1', { check_status, check_result_notes, checked_at, checked_by_name: 'Коллега', ...other })
        await page.evaluate(() => window.__release())
        await page.locator('.dcr-verdict-modal .btn-primary:not(:disabled)').waitFor()
        await page.evaluate(() => { window.__fakeHold = null })
        await saveButton(page).click()
        await page.locator('.dcr-verdict-current').waitFor()
        await page.waitForTimeout(150)
        assert.deepEqual(dialogs, ['Ошибка сохранения результата проверки: TypeError: Failed to fetch', KEPT])
        assert.equal(await notes(page).inputValue(), 'Расхождения в приложении 2')
        assert.deepEqual(await history(page, 'd1'), [])
      })
    })
  }

  for (const [name, failRead] of [['отдаёт прежнюю строку', false], ['падает', true]]) {
    it(`предел ожидания, перечитывание ${name}, запись доходит позже: следующее «Сохранить» узнаёт её`, async () => {
      await run(`${FULL}&dcMany=2`, { clock: true }, async ({ page, dialogs }) => {
        const patch = await sendVerdict(page, `window.__fakeHold = ({ table, op }) => {
          if (table !== 'dc_requests') return {}
          if (op === 'update') return { wait: new Promise(() => {}) }
          return ${failRead} && op === 'select' ? { error: { message: 'сбой чтения', code: '' } } : {}
        }`)
        await page.locator('.dcb-board.is-waiting').waitFor()
        await page.clock.fastForward(21000)
        await page.locator('.dcr-verdict-modal .btn-primary:not(:disabled)').waitFor()
        assert.deepEqual(dialogs, [SILENT])
        await patchDb(page, 'd1', patch)
        await savedOnce(page, dialogs, SILENT)
      })
    })
  }

  it('чужой результат виден у кнопок и при сорока файлах отчёта с прокруткой вниз', async () => {
    await run(FULL, { height: 700 }, async ({ page }) => {
      await page.evaluate(() => {
        for (let i = 0; i < 40; i++) {
          ;(window.__fakeDb.s3_documents ||= []).push({
            id: `rep-${i}`, owner_type: 'dc_request', owner_id: 'd1', doc_category: 'check_report', file_name: `Отчёт ${i}.pdf`,
            s3_key: `dc/${i}`, created_at: new Date().toISOString(),
          })
        }
        window.__fakeTouch('s3_documents')
      })
      await revisit(page)
      await openWindow(page, 'd1')
      await win(page).getByRole('button', { name: '+ Итог проверки' }).click()
      await typeVerdict(page)
      await patchDb(page, 'd1', {
        check_status: 'not_matches', check_result_notes: 'Замечание\n'.repeat(80), checked_by_name: 'Коллега', checked_at: new Date().toISOString(),
      })
      await saveButton(page).click()
      await page.locator('.dcr-verdict-current').waitFor()
      await page.locator('.dcr-verdict-body').evaluate((el) => { el.scrollTop = el.scrollHeight })
      const seen = await page.evaluate(() => {
        const box = selector => document.querySelector(selector).getBoundingClientRect()
        const block = box('.dcr-verdict-current')
        const button = box('.dcr-verdict-modal .btn-primary')
        const hit = (x, y, selector) => !!document.elementFromPoint(x, y)?.closest(selector)
        return {
          files: document.querySelectorAll('.dcr-verdict-body .dcr-doc-chips > *').length,
          block: hit(block.left + 20, block.top + 8, '.dcr-verdict-current') && hit(block.left + 20, block.bottom - 8, '.dcr-verdict-current'),
          button: hit(button.left + button.width / 2, button.top + button.height / 2, '.btn-primary'),
          order: block.bottom <= button.top, height: block.height <= window.innerHeight * 0.3 + 1,
        }
      })
      assert.deepEqual(seen, { files: 40, block: true, button: true, order: true, height: true })
    })
  })

  it('медленное перечитывание после правки в форме не затирает перенос', async () => {
    await run(`${FULL}&dcMany=2`, {}, async ({ page }) => {
      await openWindow(page, 'm2')
      await page.evaluate(() => {
        window.__fakeHold = ({ table, op }) => {
          if (table !== 'dc_requests' || op !== 'select' || window.__held) return {}
          window.__held = true
          return { delay: 2500, stale: true }
        }
      })
      const reads = () => page.evaluate(() => window.__supabaseStats.requests.filter(r => r.table === 'dc_requests' && r.op === 'select').length)
      const before = await reads()
      await win(page).getByRole('button', { name: 'Изменить' }).click()
      const description = page.locator('.modal .form-group').filter({ hasText: 'Описание ДС' }).locator('textarea')
      await description.fill('Правка из формы')
      await page.locator('.modal button[type="submit"]').click()
      await page.waitForFunction(() => window.__held)
      await closeWindow(page)
      await drag(page, 'm1', card(page, 'd2'))
      await settle(page)
      await page.waitForFunction(n => window.__supabaseStats.requests.filter(r => r.table === 'dc_requests' && r.op === 'select').length >= n + 2,
        before, { timeout: 15000 })
      await page.waitForTimeout(400)
      assert.deepEqual(await ids(page, 'check_result'), ['m1', 'd2'])
      assert.match(await card(page, 'm2').locator('.dc-card-title').innerText(), /Правка из формы/, 'правка на месте')
    })
  })

  // ── Права ─────────────────────────────────────────────────────────────────

  it('юрист переводит из «Проверки по договору»; правка без роли юриста — нет', async () => {
    await run(`${FULL}&asRole=lawyer`, {}, async ({ page }) => {
      await drag(page, 'd1', card(page, 'd3'))
      await page.locator('.dcr-verdict-modal').waitFor()
    })
    await run(`${FULL}&asRole=engineer&dcMany=1`, {}, async ({ page, dialogs }) => {
      await drag(page, 'd1', card(page, 'd3'))
      await settle(page)
      assert.match(dialogs.join('|'), /только юрист/)
      assert.deepEqual(await ids(page, 'contract_check'), ['d1'])
      assert.deepEqual(await writes(page), [])
      await card(page, 'd1').locator('.dc-card-more').click()
      assert.match(await page.locator('.sh-action-menu__note').innerText(), /юрист ОСП или администратор/)
      await page.keyboard.press('Escape')
      await drag(page, 'd3', card(page, 'd2'))
      await settle(page)
      assert.deepEqual(await ids(page, 'check_result'), ['d3', 'd2'])
    })
  })

  it('СТО: статус своего набора меняется переносом без колонок места; этап не двигается', async () => {
    await run(`${FULL}&asRole=sto&noEdit=dc_requests&dcMany=2`, {}, async ({ page }) => {
      assert.equal(await page.locator('.dcb-board .dc-card[data-movable]').count(), 0)
      assert.equal(await page.locator('.dc-new-btn').count(), 0)
      await setButton(page, 'Статус СТО').click()
      const list = await ids(page, 'not_started')
      await drag(page, list[1], card(page, list[3]), { hold: async () => assert.equal(await page.locator('.dc-card-slot').count(), 0) })
      await settle(page)
      assert.deepEqual(await writes(page), [], 'внутри колонки расставлять нельзя')
      await drag(page, list[1], column(page, 'in_progress').locator('.dc-column-body'), { at: 0.8 })
      await settle(page)
      const [write] = await writes(page)
      assert.deepEqual(Object.keys(write.patch).sort(), ['sto_status', 'updated_at'])
      assert.deepEqual(write.filters.slice(1), [['eq', 'sto_status', 'not_started'], ['is', 'deleted_at', null]])
      assert.deepEqual(await ids(page, 'in_progress'), [list[1]])
      assert.ok((await row(page, list[1])).board_order_sto > 0, 'наверх поставила база')
    })
  })

  it('отдел по удорожанию: статус ОКС — переносом, без колонок места, он же ответственный', async () => {
    await run(`${FULL}&dcSubResp=1&asRole=udorojanie&asUser=ud-2&noEdit=dc_requests&dcMany=2`, {}, async ({ page }) => {
      assert.equal(await page.locator('.dcb-board .dc-card[data-movable]').count(), 0)
      await setButton(page, 'Статус ОКС').click()
      await drag(page, 'm1', column(page, 'accepted').locator('.dc-column-body'))
      await settle(page)
      const [write] = await writes(page)
      assert.deepEqual(Object.keys(write.patch).sort(), ['submission_check', 'submission_resp_name', 'submission_resp_user_id', 'updated_at'])
      assert.deepEqual(write.filters.slice(1), [['eq', 'submission_check', 'not_checked'], ['is', 'deleted_at', null]])
      assert.doesNotMatch(write.select, /board_order_stage|board_order_sto/)
      assert.deepEqual(await ids(page, 'accepted'), ['m1'])
      await openWindow(page, 'm1')
      await win(page).getByRole('tab', { name: 'ОКС' }).click()
      assert.match(await win(page).innerText(), /Анисимова/)
      assert.equal(await win(page).locator('select[aria-label="Этап"]').count(), 0)
      assert.equal(await win(page).getByRole('button', { name: 'Изменить', exact: true }).count(), 0)
    })
  })

  it('только просмотр: карточки не берутся, в меню нет переносов, окно — без правки', async () => {
    await run(`${FULL}&canEdit=0`, {}, async ({ page }) => {
      assert.equal(await page.locator('.dcb-board .dc-card[data-movable]').count(), 0)
      await card(page, 'd3').locator('.dc-card-more').click()
      assert.equal(await page.getByRole('menuitem', { name: 'Итог проверки', exact: true }).count(), 0)
      assert.equal(await page.getByRole('menuitem', { name: 'Изменить' }).count(), 0)
      await page.keyboard.press('Escape')
      await openWindow(page, 'd2')
      assert.equal(await win(page).locator('select, textarea, .dcr-doc-add, .dcr-doc-chip-del').count(), 0)
    })
  })

  // ── Окно заявки ───────────────────────────────────────────────────────────

  it('окно: правка полей, этап и СТО подряд, Escape и фокус на карточке', async () => {
    await run(`${FULL}&dcMany=2`, {}, async ({ page }) => {
      await openWindow(page, 'm2')
      await holdWrites(page)
      await win(page).locator('select[aria-label="Этап"]').selectOption('completed')
      assert.equal(await win(page).locator('select[aria-label="Этап"]').isDisabled(), true)
      assert.equal(await win(page).locator('select[aria-label="Статус СТО"]').isDisabled(), false, 'СТО этапу не мешает')
      await win(page).locator('select[aria-label="Статус СТО"]').selectOption('in_progress')
      await release(page)
      await page.waitForFunction(() => {
        const r = window.__fakeDb.dc_requests.find(x => x.id === 'm2')
        return r.status === 'completed' && r.sto_status === 'in_progress'
      })
      await win(page).locator('select[aria-label="Этап"]:not(:disabled)').waitFor()
      const list = await writes(page)
      assert.deepEqual(list.map(w => Object.keys(w.patch).sort()), [['status', 'updated_at'], ['sto_status', 'updated_at']])
      // Из поля суммы Escape окно не закрывает, с закрытого списка — закрывает.
      await win(page).locator('.dca-input').first().focus()
      await page.keyboard.press('Escape')
      await page.waitForTimeout(100)
      assert.equal(await win(page).count(), 1)
      await win(page).locator('select[aria-label="Этап"]').focus()
      await page.keyboard.press('Escape')
      await win(page).waitFor({ state: 'detached' })
      assert.equal(await page.evaluate(() => document.activeElement.closest('.dc-card')?.dataset.id), 'm2')
      assert.equal(await column(page, 'completed').locator('.dc-card[data-id="m2"]').count(), 1)
    })
  })

  it('окно из меню и щелчком по телу карточки возвращает фокус на неё', async () => {
    await run(FULL, {}, async ({ page }) => {
      const focused = () => page.evaluate(() => document.activeElement.closest('.dc-card')?.dataset.id ?? document.activeElement.className)
      await menuMove(page, 'd3', 'Открыть заявку')
      await win(page).waitFor()
      await closeWindow(page)
      assert.equal(await focused(), 'd3')
      await card(page, 'd2').locator('.dc-card-foot').click()
      await win(page).waitFor()
      await closeWindow(page)
      assert.equal(await focused(), 'd2')
    })
  })

  it('сумма, сохранённая во время неудачного переноса, остаётся; карточка возвращается', async () => {
    await run(`${FULL}&dcMany=2`, {}, async ({ page, dialogs }) => {
      await page.evaluate(() => {
        window.__fakeHold = ({ table, op, patch }) => (table === 'dc_requests' && op === 'update' && patch.status
          ? { delay: 2500, error: { message: 'сбой' } } : {})
      })
      await drag(page, 'm1', card(page, 'd2'))
      await page.locator('.dcb-board.is-waiting').waitFor()
      await openWindow(page, 'm1')
      const amount = win(page).locator('.dca-input').first()
      await amount.fill('150000')
      await amount.blur()
      await page.waitForFunction(() => window.__fakeDb.dc_requests.find(r => r.id === 'm1').amount_before === 150000)
      await settle(page)
      await closeWindow(page)
      assert.match(dialogs.join('|'), /Ошибка смены статуса/)
      assert.deepEqual(await ids(page, 'in_work'), ['d3', 'm2', 'm1'])
      assert.match((await card(page, 'm1').locator('.dcb-sum').innerText()).replace(/\s/g, ''), /150000₽/)
    })
  })

  it('запоздавший ответ ОКС не стирает комментарий, сохранённый после смены статуса', async () => {
    await run(`${FULL}&asRole=udorojanie&asUser=ud-2&dcSubResp=1`, {}, async ({ page }) => {
      await openWindow(page, 'd3')
      await win(page).getByRole('tab', { name: 'ОКС' }).click()
      await page.evaluate(() => {
        const gate = new Promise((resolve) => { window.__release = resolve })
        window.__fakeHold = ({ table, op, patch }) => (table === 'dc_requests' && op === 'update' && patch.submission_check ? { wait: gate } : {})
      })
      await win(page).locator('select[aria-label="Статус ОКС"]').selectOption('incomplete')
      const comment = win(page).locator('.dcr-sub-comment')
      await comment.fill('Срок подачи — 20.01')
      await comment.blur()
      await page.waitForFunction(() => window.__fakeDb.dc_requests.find(r => r.id === 'd3').submission_comment === 'Срок подачи — 20.01')
      // Ответ на смену статуса несёт комментарий, каким он был в базе до правки.
      await page.evaluate(() => { window.__fakeDb.dc_requests.find(r => r.id === 'd3').submission_comment = 'из старого ответа' })
      await release(page)
      await win(page).locator('select[aria-label="Статус ОКС"]:not(:disabled)').waitFor()
      await page.waitForTimeout(200)
      assert.equal(await comment.inputValue(), 'Срок подачи — 20.01')
      assert.equal(await win(page).locator('select[aria-label="Статус ОКС"]').inputValue(), 'incomplete')
    })
  })

  // ── Завершённые, «Удалённые», длинные списки ──────────────────────────────

  it('«Завершено»: первые 20, «Показать ещё», «Скрыть «Завершено»» запоминается', async () => {
    await run(`${FULL}&dcDone=25`, {}, async ({ page }) => {
      assert.equal((await ids(page, 'completed')).length, 20)
      assert.equal(await shownCount(page, 'completed'), 27)
      await column(page, 'completed').locator('.dcb-more').click()
      assert.equal((await ids(page, 'completed')).length, 27)
      await page.getByRole('button', { name: /^Скрыть «Завершено» \(27\)/ }).click()
      assert.equal(await column(page, 'completed').count(), 0)
      await page.reload()
      await card(page, 'd3').waitFor()
      assert.equal(await column(page, 'completed').count(), 0)
    })
  })

  it('под последнюю показанную: перед первой непоказанной — внутри колонки и из другой', async () => {
    await run(`${FULL}&dcDone=19`, { height: 3600 }, async ({ page }) => {
      const all = ['d4', ...Array.from({ length: 19 }, (_, i) => `done${i + 1}`), 'd5']
      assert.deepEqual(await ids(page, 'completed'), all.slice(0, 20))
      await drag(page, 'd4', card(page, 'done19'), { at: 0.75 })
      await settle(page)
      assert.deepEqual(await ids(page, 'completed'), [...all.slice(1, 20), 'd4'])
      const seconds = r => r.board_order_stage ?? new Date(r.created_at).getTime() / 1000
      let [moved, above, below] = await Promise.all(['d4', 'done19', 'd5'].map(id => row(page, id)))
      assert.ok(seconds(moved) < seconds(above) && seconds(moved) > seconds(below))
      await drag(page, 'd3', card(page, 'd4'), { at: 0.75 })
      await settle(page)
      assert.deepEqual(await ids(page, 'completed'), [...all.slice(1, 20), 'd4'])
      ;[moved, above, below] = await Promise.all(['d3', 'd4', 'd5'].map(id => row(page, id)))
      assert.equal(moved.status, 'completed')
      assert.ok(seconds(moved) < seconds(above) && seconds(moved) > seconds(below), 'ниже d4, выше непоказанной d5')
    })
  })

  it('«Удалённые» — своё состояние доски: вкладка реестра не читается и не меняется', async () => {
    const init = () => {
      if (!sessionStorage.getItem('dcRequests:view:v1')) sessionStorage.setItem('dcRequests:view:v1', JSON.stringify({ tab: 'deleted' }))
    }
    await run(FULL, { init }, async ({ page }) => {
      const tab = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('dcRequests:view:v1')).tab)
      assert.equal(await page.locator('.dcb-board').count(), 1, 'открыта доска, а не «Удалённые»')
      await page.getByRole('button', { name: /^Удалённые \(1\)/ }).click()
      await page.locator('.dcr-table').waitFor()
      await page.locator('.btn-restore').first().click()
      await page.getByRole('button', { name: /^Удалённые \(0\)/ }).waitFor()
      await page.getByRole('button', { name: 'К доске' }).click()
      await card(page, 'd6').waitFor()
      assert.equal(await tab(), 'deleted')
      await viewButton(page, 'Реестр').click()
      assert.match(await page.locator('.status-tab.active').innerText(), /Удал/)
    })
  })

  it('на телефоне (390 px): без горизонтальной прокрутки, перенос из меню', async () => {
    await run(`${FULL}&dcMany=2`, { width: 390, height: 844 }, async ({ page }) => {
      const wide = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
      assert.ok(await wide())
      await menuMove(page, 'm1', 'Итог проверки')
      await settle(page)
      assert.deepEqual(await ids(page, 'check_result'), ['m1', 'd2'])
      await page.locator('.dc-filters-btn').click()
      assert.ok(await wide())
      await openWindow(page, 'm1')
      assert.ok(await wide())
    })
  })

  it('800 заявок: доска открывается и карточка переносится; перерисовываются только задетые колонки и сама карточка', async () => {
    await run(`${FULL}&dcMany=800`, {}, async ({ page }) => {
      assert.equal(await shownCount(page, 'in_work'), 801)
      const list = await ids(page, 'in_work')
      const touched = (seen, allowed) => assert.deepEqual(seen.filter(c => !allowed.includes(c)), [])
      await markRender(page)
      await drag(page, list[2], card(page, 'd2'), { hold: async () => {
        const seen = await redrawn(page)
        assert.deepEqual(seen.cards, [], 'пока несут карточку, остальные не перерисовываются')
        touched(seen.columns, ['in_work', 'check_result'])
        await holdWrites(page)
        await markRender(page)
      } })
      await page.locator('.dcb-board.is-waiting').waitFor()
      let seen = await redrawn(page)
      assert.deepEqual(seen.cards, [list[2]], 'начало переноса')
      touched(seen.columns, ['in_work', 'check_result'])
      await markRender(page)
      await release(page)
      await settle(page)
      seen = await redrawn(page)
      assert.deepEqual(seen.cards, [list[2]], 'конец переноса')
      touched(seen.columns, ['in_work', 'check_result'])
      await markRender(page)
      await column(page, 'check_result').locator('.dc-sort-btn').click()
      seen = await redrawn(page)
      assert.deepEqual(seen.columns, ['check_result'])
      touched(seen.cards, [list[2], 'd2'])
      const next = await ids(page, 'in_work')
      await drag(page, next[2], card(page, next[0]))
      await settle(page)
      assert.equal((await ids(page, 'in_work'))[0], next[2])
    })
  })

  it('1100 заявок при потолке 1000 строк на запрос — все на доске', async () => {
    await run(`${FULL}&dcMany=1100&maxRows=1000`, {}, async ({ page }) => {
      await page.waitForFunction(() => document.querySelector('.dc-column[data-status="in_work"] .dc-column-count')?.textContent === '1101')
      const ranges = await page.evaluate(() => window.__supabaseStats.requests.filter(r => r.table === 'dc_requests' && r.op === 'select').map(r => r.range))
      assert.deepEqual(ranges, [[0, 999], [1000, 1999]])
    })
  })

  it('ссылка из карточки контрагента: вид тот же, «Завершено» показано, выбор не переписан', async () => {
    const init = () => { if (!localStorage.getItem('dcRequests:boardHideDone')) localStorage.setItem('dcRequests:boardHideDone', 'true') }
    await run(`${FULL}&dcMany=8`, { route: '/dc-requests?counterparty=cp-2', init }, async ({ page }) => {
      await column(page, 'completed').waitFor()
      assert.equal(await page.locator('.dcb-board .dc-card').count(), 2, 'только «Подрядчик 02»')
      assert.equal(await page.evaluate(() => localStorage.getItem('dcRequests:boardHideDone')), 'true')
      assert.equal(await page.evaluate(() => localStorage.getItem('dcRequests:view')), null)
    })
  })

  it('прокрутка реестра переживает переход на доску и обновление страницы на ней', async () => {
    await run(`${FULL}&dcMany=60`, {}, async ({ page }) => {
      const box = () => page.evaluate(() => document.querySelector('.dc-requests-page .table-container').scrollTop)
      await viewButton(page, 'Реестр').click()
      await page.locator('.dcr-table td.ui-rownum').first().waitFor()
      await page.mouse.move(800, 600)
      await page.mouse.wheel(0, 1500)
      await page.waitForFunction(() => document.querySelector('.dc-requests-page .table-container').scrollTop > 900)
      await page.waitForTimeout(400)
      const top = await box()
      const restored = () => page.waitForFunction(t => Math.abs((document.querySelector('.dc-requests-page .table-container')?.scrollTop ?? -1) - t) <= 2, top, { timeout: 15000 })
      await viewButton(page, 'Доска').click()
      await card(page, 'd3').waitFor()
      await page.waitForTimeout(300)
      await viewButton(page, 'Реестр').click()
      await restored()
      await viewButton(page, 'Доска').click()
      await page.reload()
      await card(page, 'd3').waitFor()
      await page.waitForTimeout(300)
      await viewButton(page, 'Реестр').click()
      await restored()
    })
  })

  it('на доске заявки коллег видны после возврата на вкладку браузера, не чаще раза в минуту', async () => {
    await run(FULL, { clock: true }, async ({ page }) => {
      const back = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      await page.evaluate(() => {
        Object.assign(window.__fakeDb.dc_requests.find(r => r.id === 'd3'), { status: 'completed' })
        window.__fakeTouch('dc_requests')
      })
      await back()
      await page.waitForTimeout(400)
      assert.deepEqual(await ids(page, 'in_work'), ['d3'])
      await page.clock.fastForward(61000)
      await back()
      await column(page, 'completed').locator('.dc-card[data-id="d3"]').waitFor()
    })
  })
  // ── Соседи при раздвижке, отказы и чужие правки ───────────────────────────

  // m3, m2, m1 — с одним местом: между ними числа нет, соседей выше приходится раздвигать. Порядок: d3, m3, m2, m1.
  async function tied(page) {
    for (const id of ['m3', 'm2', 'm1']) await patchDb(page, id, { board_order_stage: 1000 })
    await revisit(page)
    assert.deepEqual(await ids(page, 'in_work'), ['d3', 'm3', 'm2', 'm1'])
  }
  const own = (id, place, column = 'in_work') => ({
    patch: { board_order_stage: place }, filters: [['eq', 'id', id], ['eq', 'status', column], ['is', 'deleted_at', null]], select: 'id',
  })

  it('соседи с тем же местом: сначала их, сверху вниз и с условиями, потом карточка; порядок переживает перечитывание', async () => {
    await run(`${FULL}&dcMany=3`, {}, async ({ page, dialogs }) => {
      await tied(page)
      await drag(page, 'd3', card(page, 'm1'))
      await settle(page)
      assert.deepEqual(await writes(page), [own('m3', 1003), own('m2', 1002), own('d3', 1001)])
      assert.deepEqual(await ids(page, 'in_work'), ['m3', 'm2', 'd3', 'm1'])
      await revisit(page)
      assert.deepEqual(await ids(page, 'in_work'), ['m3', 'm2', 'd3', 'm1'])
      assert.deepEqual(dialogs, [])
    })
  })

  it('соседа тем временем увёл коллега: его место не пишется, перенос проходит', async () => {
    await run(`${FULL}&dcMany=3`, {}, async ({ page, dialogs }) => {
      await tied(page)
      await patchDb(page, 'm2', { status: 'completed' })
      await drag(page, 'd3', card(page, 'm1'))
      await settle(page)
      assert.deepEqual(await writes(page), [own('m3', 1003), own('m2', 1002), own('d3', 1001)])
      assert.equal((await row(page, 'm2')).board_order_stage, 1000)
      assert.equal((await row(page, 'd3')).board_order_stage, 1001)
      assert.deepEqual(dialogs, [])
    })
  })

  it('ошибка на соседе: сама карточка не пишется, сообщение, карточка возвращается', async () => {
    await run(`${FULL}&dcMany=3`, {}, async ({ page, dialogs }) => {
      await tied(page)
      await page.evaluate(() => {
        window.__fakeHold = ({ table, op }) => (table === 'dc_requests' && op === 'update' ? { error: { message: 'сбой соседа' } } : {})
      })
      await drag(page, 'd3', card(page, 'm1'))
      await settle(page)
      assert.deepEqual(await writes(page), [own('m3', 1003)])
      assert.deepEqual(dialogs, ['Не удалось переместить заявку: сбой соседа'])
      assert.deepEqual(await ids(page, 'in_work'), ['d3', 'm3', 'm2', 'm1'])
      assert.equal((await row(page, 'd3')).board_order_stage, null)
    })
  })

  it('пока пишется первый сосед, второму сменили этап из окна: место, поставленное базой в новой колонке, не затирается', async () => {
    await run(`${FULL}&dcMany=3`, {}, async ({ page }) => {
      await tied(page)
      await page.evaluate(() => {
        const gate = new Promise((resolve) => { window.__release = resolve })
        let held = false
        window.__fakeHold = ({ table, op, patch }) => {
          if (held || table !== 'dc_requests' || op !== 'update' || patch.board_order_stage === undefined) return {}
          held = true
          return { wait: gate }
        }
      })
      await drag(page, 'd3', card(page, 'm1'))
      await page.locator('.dcb-board.is-waiting').waitFor()
      await openWindow(page, 'm2')
      await win(page).locator('select[aria-label="Этап"]').selectOption('completed')
      await page.waitForFunction(() => window.__fakeDb.dc_requests.find(r => r.id === 'm2').status === 'completed')
      await win(page).locator('select[aria-label="Этап"]:not(:disabled)').waitFor()
      const placed = (await row(page, 'm2')).board_order_stage
      assert.ok(placed > 1e8, String(placed))
      await release(page)
      await settle(page)
      assert.equal((await row(page, 'm2')).board_order_stage, placed)
      assert.equal((await row(page, 'd3')).board_order_stage, 1001)
    })
  })

  it('ответ на место соседа пришёл после его ухода в другую колонку: его новое место на экране не меняется', async () => {
    await run(`${FULL}&dcMany=3`, {}, async ({ page }) => {
      await tied(page)
      await page.evaluate(() => {
        const gate = new Promise((resolve) => { window.__release = resolve })
        window.__fakeHold = ({ table, op, patch }) => {
          if (window.__held || table !== 'dc_requests' || op !== 'update' || patch.board_order_stage !== 1002) return {}
          window.__held = true
          return { wait: gate }
        }
      })
      await drag(page, 'd3', card(page, 'm1'))
      await page.waitForFunction(() => window.__held)
      await openWindow(page, 'm2')
      await win(page).locator('select[aria-label="Этап"]').selectOption('completed')
      await win(page).locator('select[aria-label="Этап"]:not(:disabled)').waitFor()
      await closeWindow(page)
      assert.equal((await ids(page, 'completed'))[0], 'm2')
      // Стенд применяет запись после ожидания, сервер же записал место до переноса: условие записи снова выполняется.
      await page.evaluate(() => { window.__fakeDb.dc_requests.find(r => r.id === 'm2').status = 'in_work' })
      await release(page)
      await settle(page)
      assert.equal((await ids(page, 'completed'))[0], 'm2', 'с прежним местом соседа карточка ушла бы вниз')
    })
  })

  for (const [name, setName, extra, field, value, target] of [
    ['СТО', 'Статус СТО', '', 'sto_status', 'completed', 'in_progress'],
    ['ОКС', 'Статус ОКС', '&dcSubResp=1&asRole=udorojanie&asUser=ud-2', 'submission_check', 'not_submitted', 'accepted'],
  ]) {
    it(`${name}: заявку изменил коллега — сообщение, строка и «История» остаются за ним`, async () => {
      await run(`${FULL}&dcMany=2${extra}`, {}, async ({ page, dialogs }) => {
        await setButton(page, setName).click()
        await patchDb(page, 'm1', { [field]: value })
        await drag(page, 'm1', column(page, target).locator('.dc-column-body'), { at: 0.8 })
        await settle(page)
        await column(page, value).locator('.dc-card[data-id="m1"]').waitFor()
        assert.deepEqual(dialogs, [OTHER])
        assert.equal((await row(page, 'm1'))[field], value)
        assert.deepEqual(await history(page, 'm1'), [])
        assert.equal((await writes(page)).length, 1)
      })
    })
  }

  it('перенос внутри колонки, а заявку увёл коллега: сообщение, место не пишется', async () => {
    await run(`${FULL}&dcMany=3`, {}, async ({ page, dialogs }) => {
      await patchDb(page, 'm1', { status: 'completed' })
      await drag(page, 'm1', card(page, 'm3'))
      await settle(page)
      await column(page, 'completed').locator('.dc-card[data-id="m1"]').waitFor()
      assert.deepEqual(dialogs, [OTHER])
      const saved = await row(page, 'm1')
      assert.deepEqual([saved.status, saved.board_order_stage], ['completed', null])
      assert.deepEqual(await history(page, 'm1'), [])
    })
  })

  it('предыдущая смена этого статуса ещё сохраняется: перенос не начинается, о чём сказано', async () => {
    await run(`${FULL}&dcMany=2`, {}, async ({ page, dialogs }) => {
      await openWindow(page, 'm2')
      await holdWrites(page)
      await win(page).locator('select[aria-label="Этап"]').selectOption('completed')
      await closeWindow(page)
      await menuMove(page, 'm2', 'Итог проверки')
      await page.waitForTimeout(100)
      assert.deepEqual(dialogs, ['Предыдущая смена статуса ещё сохраняется'])
      assert.equal((await writes(page)).length, 1)
      await release(page)
    })
  })

  it('две смены одного поля подряд при медленной «Истории»: выбор выключен, пока пишется вторая', async () => {
    await run(`${FULL}&dcMany=2&dcSubResp=1&asRole=udorojanie&asUser=ud-2`, {}, async ({ page }) => {
      await openWindow(page, 'm2')
      for (const [label, first, second] of [['Этап', 'completed', 'in_work'], ['Статус СТО', 'in_progress', 'completed'], ['Статус ОКС', 'incomplete', 'accepted']]) {
        await win(page).getByRole('tab', { name: label === 'Статус ОКС' ? 'ОКС' : 'Общая' }).click()
        const select = win(page).locator(`select[aria-label="${label}"]`)
        await page.evaluate(() => {
          const audit = new Promise((resolve) => { window.__audit = resolve })
          const update = new Promise((resolve) => { window.__release = resolve })
          window.__holdUpdate = false
          window.__fakeHold = ({ table, op }) => {
            if (table === 'dc_request_audit_log' && op === 'insert') return { wait: audit }
            return table === 'dc_requests' && op === 'update' && window.__holdUpdate ? { wait: update } : {}
          }
        })
        await select.selectOption(first)
        await page.waitForFunction(() => !document.querySelector('.dcb-window select:disabled'))
        await page.evaluate(() => { window.__holdUpdate = true })
        await select.selectOption(second)
        await page.evaluate(() => window.__audit())
        await page.waitForTimeout(200)
        assert.equal(await select.isDisabled(), true, label)
        await release(page)
        await page.waitForFunction(() => !document.querySelector('.dcb-window select:disabled'))
      }
    })
  })

  // ── Точные поля ответа у СТО и ОКС ────────────────────────────────────────

  const RESP = 'id, submission_check, submission_comment, submission_by_name, submission_at, submission_resp_user_id, submission_resp_name'
  for (const [mode, extra, order] of [['с колонками места', '&dcOrder=1', ['m1', 'd2']], ['без колонок места', '', ['d2', 'm1']]]) {
    it(`${mode}: из ответа берутся поля своего набора; место из ответа ставит карточку СТО и ОКС наверх`, async () => {
      const withPlace = extra !== ''
      await run(`&dcSto=1&dcSubmission=1&dcSubResp=1${extra}&dcMany=2&asRole=udorojanie&asUser=ud-2`, {}, async ({ page }) => {
        await patchDb(page, 'd2', { sto_status: 'in_progress' })
        await revisit(page)
        await setButton(page, 'Статус СТО').click()
        await menuMove(page, 'm1', 'В работе')
        await settle(page)
        assert.equal((await writes(page)).at(-1).select, withPlace ? 'id, board_order_sto' : 'id')
        assert.deepEqual(await ids(page, 'in_progress'), order)
        await setButton(page, 'Статус ОКС').click()
        await menuMove(page, 'm1', 'Подано заказчику')
        await settle(page)
        assert.equal((await writes(page)).at(-1).select, withPlace ? `${RESP}, board_order_oks` : RESP)
        assert.deepEqual(await ids(page, 'submitted'), order)
      })
    })
  }

  // ── Фокус, клавиатура, другие окна ────────────────────────────────────────

  it('Escape во время переноса: ничего не пишется, карточка на месте', async () => {
    await run(`${FULL}&dcMany=2`, {}, async ({ page }) => {
      await drag(page, 'm1', card(page, 'd2'), { drop: false })
      assert.equal(await page.locator('.dc-card-slot').count(), 1)
      await page.keyboard.press('Escape')
      await page.mouse.up()
      await page.waitForTimeout(150)
      assert.equal(await page.locator('.dc-card-slot, .dc-drag-ghost').count(), 0)
      assert.deepEqual(await writes(page), [])
      assert.deepEqual(await ids(page, 'in_work'), ['d3', 'm2', 'm1'])
      assert.equal(await win(page).count(), 0)
    })
  })

  it('после «Переместить» и «Удалить» из меню фокус на карточке, а если её нет — на доске', async () => {
    await run(`${FULL}&dcMany=3`, {}, async ({ page }) => {
      await menuMove(page, 'm1', 'Итог проверки')
      await settle(page)
      assert.equal(await focusedCard(page), 'm1')
      await page.evaluate(() => { window.__fakeHold = ({ table, op }) => (table === 'dc_requests' && op === 'update' ? { delay: 300, error: { message: 'сбой' } } : {}) })
      await menuMove(page, 'm2', 'Итог проверки')
      await settle(page)
      assert.deepEqual(await ids(page, 'in_work'), ['d3', 'm3', 'm2'])
      assert.equal(await focusedCard(page), 'm2', 'вернулась после отказа')
      await page.evaluate(() => { window.__fakeHold = null; window.__confirm = window.confirm; window.confirm = () => false })
      await menuMove(page, 'm2', 'Удалить')
      await page.waitForTimeout(100)
      assert.equal(await focusedCard(page), 'm2', 'удаление отменили')
      await page.evaluate(() => { window.confirm = window.__confirm })
      await menuMove(page, 'm2', 'Удалить')
      await card(page, 'm2').waitFor({ state: 'detached' })
      await page.waitForTimeout(100)
      assert.equal(await focusedCard(page), 'board')
    })
  })

  const inWindow = page => page.evaluate(() => !!document.activeElement.closest('.dcb-window'))
  const keyMove = async (page, id, label) => {
    await card(page, id).locator('.dc-card-more').focus()
    await page.keyboard.press('Enter')
    await page.getByRole('menuitem', { name: label, exact: true }).focus()
    await page.keyboard.press('Enter')
  }

  it('с клавиатуры: перенос из меню, открытие окна и смена «Этапа» — фокус остаётся в окне', async () => {
    await run(`${FULL}&dcMany=3`, {}, async ({ page }) => {
      await keyMove(page, 'm1', 'Итог проверки')
      await settle(page)
      assert.equal(await focusedCard(page), 'm1')
      await page.keyboard.press('Enter')
      await win(page).waitFor()
      await win(page).locator('select[aria-label="Этап"]').focus()
      await win(page).locator('select[aria-label="Этап"]').selectOption('completed')
      await page.waitForFunction(() => window.__fakeDb.dc_requests.find(r => r.id === 'm1').status === 'completed')
      await win(page).locator('select[aria-label="Этап"]:not(:disabled)').waitFor()
      await page.waitForTimeout(150)
      assert.equal(await inWindow(page), true)
      await page.keyboard.press('Tab')
      assert.equal(await inWindow(page), true)
    })
  })

  it('перенос из меню открыл «Результат проверки»: фокус в нём, после закрытия — на карточке', async () => {
    await run(`${FULL}&dcMany=2`, {}, async ({ page }) => {
      const inVerdict = () => page.evaluate(() => !!document.activeElement.closest('.dcr-verdict-modal'))
      await keyMove(page, 'd1', 'В работе')
      await page.locator('.dcr-verdict-modal').waitFor()
      await page.waitForTimeout(100)
      assert.equal(await inVerdict(), true)
      await page.locator('.dcr-verdict-modal .btn-secondary').focus()
      await page.keyboard.press('Enter')
      await page.locator('.dcr-verdict-modal').waitFor({ state: 'detached' })
      await page.waitForTimeout(100)
      assert.equal(await focusedCard(page), 'd1')
    })
  })

  it('«История» из меню карточки: окно заявки на своей вкладке, клавиши и фокус — в нём, отдельного окна нет', async () => {
    await run(FULL, {}, async ({ page }) => {
      await keyMove(page, 'd3', 'История')
      await win(page).waitFor()
      assert.equal(await win(page).getByRole('tab', { name: 'История' }).getAttribute('aria-selected'), 'true')
      assert.equal(await page.locator('.dcr-history-modal').count(), 0)
      await page.waitForTimeout(100)
      assert.equal(await inWindow(page), true)
      for (const key of ['Shift+Tab', 'Shift+Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Tab']) {
        await page.keyboard.press(key)
        assert.equal(await inWindow(page), true, key)
      }
      await page.keyboard.press('Escape')
      await win(page).waitFor({ state: 'detached' })
      assert.equal(await focusedCard(page), 'd3')
    })
  })

  // ── «Удалённые», порядок по дате, ссылки ──────────────────────────────────

  const savedView = view => `if (!sessionStorage.getItem('dcRequests:view:v1')) sessionStorage.setItem('dcRequests:view:v1', '${JSON.stringify(view)}')`
  const openDeleted = async (page) => {
    if (await page.locator('.dc-filters-btn').count()) await page.locator('.dc-filters-btn').click()
    await page.getByRole('button', { name: /^Удалённые \(/ }).click()
    await page.locator('.dc-mode-banner').waitFor()
    await page.waitForTimeout(150)
  }
  const deletedRows = page => page.locator('.dc-requests-page').getByText('ДС-d6').count()

  for (const [filter, view] of [['статусу', { subChecks: ['submitted'] }], ['ответственному', { subResps: ['нет-такого'] }]]) {
    it(`«Удалённые»: фильтр по ${filter} ОКС из заголовка таблицы действует`, async () => {
      await run(`${FULL}&dcSubResp=1`, { init: savedView(view) }, async ({ page }) => {
        assert.equal(await card(page, 'd3').count(), 1, 'на колонках этапа фильтр не виден и не действует')
        await openDeleted(page)
        assert.equal(await deletedRows(page), 0)
      })
    })
  }

  it('«Удалённые» на телефоне: фильтров «Статуса ОКС» на экране нет — они не действуют', async () => {
    const init = `${savedView({ subChecks: ['submitted'], subResps: ['нет-такого'] })}; if (!localStorage.getItem('dcRequests:boardSet')) localStorage.setItem('dcRequests:boardSet', '"oks"')`
    await run(`${FULL}&dcSubResp=1`, { init, width: 390, height: 844, wait: '.dcb-board' }, async ({ page }) => {
      await openDeleted(page)
      assert.equal(await deletedRows(page), 1)
    })
  })

  it('«Удалённые»: прокручивается только таблица; подсказка Excel говорит о фильтрах', async () => {
    await run(`${FULL}&dcMany=40`, { height: 700 }, async ({ page }) => {
      assert.equal(await page.getByRole('button', { name: 'Excel' }).getAttribute('title'), 'Выгрузить заявки по фильтрам в Excel')
      await page.evaluate(() => {
        for (const r of window.__fakeDb.dc_requests) if (r.id.startsWith('m')) r.deleted_at = new Date().toISOString()
        window.__fakeTouch('dc_requests')
      })
      await revisit(page)
      await openDeleted(page)
      const sizes = await page.evaluate(() => {
        const over = el => el.scrollHeight - el.clientHeight
        return [over(document.querySelector('.main-content')), over(document.querySelector('.dc-requests-page > .table-container'))]
      })
      assert.ok(sizes[0] <= 1 && sizes[1] > 100, sizes.join(' '))
    })
  })

  it('ссылка из карточки контрагента на доске не трогает вкладку реестра; в реестре — сбрасывает', async () => {
    const tab = page => page.evaluate(() => JSON.parse(sessionStorage.getItem('dcRequests:view:v1')).tab)
    const options = { route: '/dc-requests?counterparty=cp-2', init: savedView({ tab: 'completed' }) }
    await run(`${FULL}&dcMany=8`, options, async ({ page }) => {
      await column(page, 'completed').waitFor()
      await page.waitForTimeout(200)
      assert.equal(await tab(page), 'completed')
    })
    const inList = { ...options, init: `${options.init}; localStorage.setItem('dcRequests:view', '"list"')`, wait: '.dcr-table' }
    await run(`${FULL}&dcMany=8`, inList, async ({ page }) => {
      await page.waitForTimeout(300)
      assert.equal(await tab(page), 'all')
    })
  })

  it('порядок колонки по дате: бросок в неё меняет только статус, внутри — ничего; выбор переживает F5', async () => {
    await run(`${FULL}&dcMany=3`, {}, async ({ page }) => {
      const sortButton = value => column(page, value).locator('.dc-sort-btn')
      for (let i = 0; i < 2; i += 1) await sortButton('in_work').click()
      await sortButton('check_result').click()
      assert.deepEqual([await sortButton('in_work').getAttribute('data-sort'), await sortButton('check_result').getAttribute('data-sort')], ['oldest', 'newest'])
      assert.deepEqual(await ids(page, 'in_work'), ['m1', 'm2', 'm3', 'd3'])
      await drag(page, 'm3', card(page, 'm1'))
      await settle(page)
      assert.deepEqual(await writes(page), [])
      await drag(page, 'm1', card(page, 'd2'))
      await settle(page)
      assert.deepEqual((await writes(page)).map(w => Object.keys(w.patch).sort()), [['status', 'updated_at']])
      // d2 создана позже m1: «новые сверху».
      assert.deepEqual(await ids(page, 'check_result'), ['d2', 'm1'])
      await page.reload()
      await card(page, 'd3').waitFor()
      assert.deepEqual([await sortButton('in_work').getAttribute('data-sort'), await sortButton('check_result').getAttribute('data-sort')], ['oldest', 'newest'])
      assert.deepEqual(await ids(page, 'in_work'), ['m1', 'm2', 'm3', 'd3'])
    })
  })

  it('прежние записи о сроке: «по сроку» — свой порядок, фильтр по сроку карточек не прячет; срока на доске нет', async () => {
    const init = `localStorage.setItem('dcRequests:boardSorts', JSON.stringify({ 'stage:in_work': 'due' }))
      sessionStorage.setItem('dcRequests:view:v1', JSON.stringify({ tab: 'all', deadlines: ['overdue'] }))`
    await run(FULL, { init }, async ({ page }) => {
      assert.equal(await column(page, 'in_work').locator('.dc-sort-btn').getAttribute('data-sort'), 'manual')
      for (const id of ['d1', 'd2', 'd3', 'd4', 'd5']) await card(page, id).waitFor()
      // У d2 срок прошёл (стенд): карточка об этом не говорит, и фильтра в шапке нет.
      assert.equal(await page.locator('.dc-card.is-overdue, .dc-due').count(), 0)
      assert.doesNotMatch(await page.locator('.doc-check-page.is-board').innerText(), /Любой срок|Ближайший срок|Просроч/)
    })
  })

  it('ссылка на файл (?file=) на доске открывает его; после закрытия — доска', async () => {
    await run(FULL, { route: '/dc-requests?file=dcf-1' }, async ({ page }) => {
      const modal = page.locator('.s3-doc-modal')
      await modal.waitFor({ timeout: 10000 })
      assert.equal(await modal.locator('.s3-doc-modal-title').textContent(), 'Было-стало.pdf')
      assert.equal(await page.locator('.dcb-board').count(), 1)
      await modal.getByRole('button', { name: 'Закрыть' }).click()
      await modal.waitFor({ state: 'detached' })
      assert.equal(await page.locator('.dcb-board').count(), 1)
    })
  })

  it('прокрутка реестра не теряется, если уйти на доску сразу, не дожидаясь отложенной записи', async () => {
    await run(`${FULL}&dcMany=60`, {}, async ({ page }) => {
      await viewButton(page, 'Реестр').click()
      await page.locator('.dcr-table td.ui-rownum').first().waitFor()
      await page.waitForTimeout(300)
      await page.evaluate(() => {
        document.querySelector('.dc-requests-page .table-container').scrollTop = 1200
        ;[...document.querySelectorAll('.dc-view-switch[aria-label="Вид"] button')].find(b => b.textContent === 'Доска').click()
      })
      await card(page, 'd3').waitFor()
      await viewButton(page, 'Реестр').click()
      await page.waitForFunction(() => Math.abs((document.querySelector('.dc-requests-page .table-container')?.scrollTop ?? -1) - 1200) <= 2,
        null, { timeout: 8000 })
    })
  })
})
