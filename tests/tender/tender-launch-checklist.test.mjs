// Чек-лист запуска тендерной процедуры и примечания руководителю строительства (просьбы пользователя 04.12.2026).
// 1) Тендер ОС переходит в «Идет тендерная процедура» только через окно чек-листа (ВОР, РД, ТЗ + вендор-лист, ГПР,
//    БСМ — необязательно); пропустить нельзя, в истории — «Чек-лист … закрыт». Остальные направления — как раньше.
// 2) Руководитель строительства в ОС видит примечания тендера и участников только для чтения (реестр и карточка).
// Правила — без браузера, окно и примечания — стенд tests/tender/ui (route=/tenders/construction, карточка).
// Запрета в базе нет (решение владельца 04.12.2026): держит интерфейс.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import {
  LAUNCH_CHECKLIST_EVENT, LAUNCH_CHECKLIST_ITEMS, allLaunchChecked, launchChecklistApplies, launchChecklistLogEntry,
  launchChecklistMissing, launchChecklistRequired, toggleAllLaunch,
} from '../../src/utils/tenderLaunchChecklist.js'
import { tenderNotesAccess } from '../../src/utils/tenderNotesAccess.js'
import { moveProblem } from '../../src/utils/tenderMove.js'
import { TENDER_PROCEDURE_STATUS } from '../../src/utils/tenderStatuses.js'

const launch = browserLaunchOptions()
const ITP = TENDER_PROCEDURE_STATUS

describe('Правила чек-листа запуска', () => {
  it('только основной тендер ОС (пустое направление — старые записи ОС), при каждом входе в статус', () => {
    const os = { department: 'construction', tender_type: 'main', status: 'Подготовка ВОР' }
    assert.equal(launchChecklistApplies(os), true)
    assert.equal(launchChecklistApplies({ ...os, department: null }), true)
    for (const department of ['warranty', 'joint', 'other']) assert.equal(launchChecklistApplies({ ...os, department }), false, department)
    assert.equal(launchChecklistApplies({ ...os, tender_type: 'materials' }), false)
    assert.equal(launchChecklistApplies(null), false)

    assert.equal(launchChecklistRequired(os, ITP), true)
    assert.equal(launchChecklistRequired({ ...os, status: 'Приостановка тендера' }, ITP), true, 'после приостановки — снова')
    assert.equal(launchChecklistRequired({ ...os, status: ITP }, ITP), false, 'уже идёт — окна нет')
    assert.equal(launchChecklistRequired(os, 'Подведение итогов'), false)
    assert.equal(launchChecklistRequired({ ...os, department: 'warranty' }, ITP), false)
  })

  it('пункты по порядку; вендор-лист — подпункт ТЗ; необязателен только БСМ', () => {
    assert.deepEqual(LAUNCH_CHECKLIST_ITEMS.map(i => i.label), ['ВОР', 'РД', 'ТЗ', 'Вендор-лист', 'ГПР', 'БСМ'])
    assert.equal(LAUNCH_CHECKLIST_ITEMS.find(i => i.key === 'vendor_list').parent, 'tz')
    assert.deepEqual(LAUNCH_CHECKLIST_ITEMS.filter(i => i.optional).map(i => i.key), ['bsm'])
    assert.deepEqual(launchChecklistMissing({}), ['ВОР', 'РД', 'ТЗ', 'Вендор-лист', 'ГПР'])
    assert.deepEqual(launchChecklistMissing({ vor: true, rd: true, tz: true, gpr: true }), ['Вендор-лист'])
    assert.deepEqual(launchChecklistMissing({ vor: true, rd: true, tz: true, vendor_list: true, gpr: true }), [])
  })

  it('«Отметить все» отмечает все пункты вместе с БСМ, повторно — снимает', () => {
    const all = toggleAllLaunch({ vor: true })
    assert.equal(allLaunchChecked(all), true)
    assert.equal(all.bsm, true)
    assert.deepEqual(toggleAllLaunch(all), {})
  })

  it('запись истории: что согласовано, БСМ — отдельно; из какого статуса', () => {
    const base = { vor: true, rd: true, tz: true, vendor_list: true, gpr: true }
    const withoutBsm = launchChecklistLogEntry(base, { fromStatus: 'Подготовка ВОР' })
    assert.equal(withoutBsm.fieldName, LAUNCH_CHECKLIST_EVENT)
    assert.match(withoutBsm.description, /^Чек-лист запуска тендерной процедуры закрыт: ВОР, РД, ТЗ, Вендор-лист, ГПР — согласовано; БСМ — не отмечен/)
    assert.deepEqual(withoutBsm.newValue, { status: ITP, from_status: 'Подготовка ВОР', items: { ...base, bsm: false } })
    assert.match(launchChecklistLogEntry({ ...base, bsm: true }).description, /БСМ — согласовано$/)
  })

  it('перенос в ОС вместе с запуском процедуры — отказ; уже идущая процедура переезжает', () => {
    const objects = [{ id: 'os', name: 'ОС', status: 'main_construction' }]
    assert.match(moveProblem({ to: 'construction', objectId: 'os', objects, fromStatus: 'Заявка на тендер', toStatus: ITP }), /чек-лист/)
    assert.equal(moveProblem({ to: 'construction', objectId: 'os', objects, fromStatus: ITP, toStatus: ITP }), null)
    assert.equal(moveProblem({ to: 'other', objectId: null, objects, fromStatus: 'Заявка на тендер', toStatus: ITP }), null)
  })
})

describe('Кто видит и правит примечания', () => {
  const cm = 'construction_manager'
  it('руководитель строительства в ОС: видит, но не правит — даже с правом правки «Тендеров»', () => {
    assert.deepEqual(tenderNotesAccess({ role: cm, scoped: true, canEditTenders: true, construction: true }), { visible: true, editable: false })
    assert.deepEqual(tenderNotesAccess({ role: cm, scoped: false, canEditTenders: true, construction: true }), { visible: true, editable: false })
  })
  it('вне ОС и у других привязанных к объектам — как раньше', () => {
    assert.deepEqual(tenderNotesAccess({ role: cm, scoped: true, canEditTenders: true, construction: false }), { visible: false, editable: true })
    assert.deepEqual(tenderNotesAccess({ role: 'economist', scoped: true, canEditTenders: true, construction: true }), { visible: false, editable: true })
    assert.deepEqual(tenderNotesAccess({ role: 'engineer', scoped: false, canEditTenders: true, construction: true }), { visible: true, editable: true })
    assert.deepEqual(tenderNotesAccess({ role: 'engineer', scoped: false, canEditTenders: false, construction: true }), { visible: true, editable: false })
  })
})

describe('Окно чек-листа и примечания на стенде', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  const OS = 'route=/tenders/construction&tenders=10&items=20&cps=3&latency=0'
  // tender-2 — «Подготовка ВОР», № 199, объект obj-2; tender-1 — № 200, obj-1, участники tc-1…tc-3 (стенд, seed.js).
  const TENDER = 'tender-2'

  async function open(query = OS, { wait = 'registry' } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width: 1600, height: 1000 } })
    const page = await context.newPage()
    const errors = []
    const dialogs = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('dialog', (d) => { dialogs.push(d.message()); d.accept().catch(() => {}) })
    await page.goto(`${stand.url}?${query}`)
    if (wait === 'registry') await page.locator('table.tenders-registry > tbody > tr').first().waitFor({ timeout: 120000 })
    else await cardTab(page, 'part').waitFor({ timeout: 120000 })
    return { page, errors, dialogs, close: () => context.close().catch(() => {}) }
  }

  const dialog = (page) => page.locator('.modal.tlc-modal')
  // Карточка тендера: вкладки «Пакет» / «Анализ» / «КП» / «Участники»; история — окном по значку в шапке.
  const cardTab = (page, key) => page.locator(`.tsc-tab[data-tab="${key}"]`)
  const historyBtn = (page) => page.getByRole('button', { name: 'История', exact: true })
  const launchBtn = (page) => dialog(page).getByRole('button', { name: /Чек-лист закрыт/ })
  const fake = (page, table) => page.evaluate((t) => window.__fakeDb[t] || [], table)
  const tenderRow = async (page, id) => (await fake(page, 'tenders')).find((t) => t.id === id)
  const logOf = async (page, id) => (await fake(page, 'tender_audit_log')).filter((l) => l.tender_id === id)

  async function chooseStatus(page, status, id = TENDER) {
    const number = (await tenderRow(page, id)).public_tender_number
    const row = page.locator('table.tenders-registry > tbody > tr', { hasText: String(number) }).first()
    await row.locator('.status-dropdown-trigger').first().click()
    await page.locator('.status-dropdown-menu-portal').getByRole('option', { name: status, exact: true }).click()
  }

  it('реестр: окно вместо статуса; без обязательных пунктов не закрыть; «Отметить все» — статус и запись в истории', async () => {
    const { page, errors, close } = await open()
    try {
      const before = (await tenderRow(page, TENDER)).status
      await chooseStatus(page, ITP)
      await dialog(page).waitFor({ timeout: 10000 })
      assert.match(await dialog(page).locator('h3').innerText(), /Чек-лист: запуск тендерной процедуры/)
      assert.match(await dialog(page).locator('.tlc-sub').innerText(), /Тендер № 199/)
      const names = (await dialog(page).locator('.tlc-name').allInnerTexts()).map((s) => s.replace(/\s+/g, ' ').trim())
      assert.deepEqual(names, ['ВОР', 'РД', 'ТЗ', 'Вендор-лист', 'ГПР', 'БСМ необязательно'])
      assert.equal(await dialog(page).locator('.tlc-item.is-sub .tlc-name').innerText(), 'Вендор-лист')
      assert.equal((await tenderRow(page, TENDER)).status, before, 'пока окно открыто, статус прежний')
      assert.equal(await launchBtn(page).isDisabled(), true)
      assert.match(await dialog(page).locator('.tlc-blockers').innerText(), /ВОР, РД, ТЗ, Вендор-лист, ГПР/)

      // Щелчок мимо окна его не закрывает: пропустить нельзя.
      await page.mouse.click(8, 8)
      assert.equal(await dialog(page).count(), 1)

      // Отмечены четыре — не хватает вендор-листа; БСМ не обязателен.
      for (const label of ['ВОР', 'РД', 'ТЗ', 'ГПР']) await dialog(page).getByRole('checkbox', { name: `${label}: согласовано` }).check()
      assert.equal(await launchBtn(page).isDisabled(), true)
      assert.match(await dialog(page).locator('.tlc-blockers').innerText(), /отметьте: Вендор-лист\./)
      assert.equal(await dialog(page).getByRole('checkbox', { name: 'Отметить все' }).evaluate((el) => el.indeterminate), true)

      await dialog(page).getByRole('checkbox', { name: 'Отметить все' }).check()
      assert.equal(await dialog(page).locator('.tlc-item.is-checked').count(), LAUNCH_CHECKLIST_ITEMS.length)
      assert.equal(await launchBtn(page).isDisabled(), false)
      await launchBtn(page).click()
      await dialog(page).waitFor({ state: 'detached', timeout: 10000 })

      assert.equal((await tenderRow(page, TENDER)).status, ITP)
      const log = await logOf(page, TENDER)
      const kinds = log.map((l) => l.event_type)
      assert.deepEqual(kinds, [LAUNCH_CHECKLIST_EVENT, 'status_changed'], 'сначала чек-лист, затем статус')
      assert.match(log[0].description, /Чек-лист запуска тендерной процедуры закрыт: .* БСМ — согласовано$/)
      assert.deepEqual(log[0].new_value.items, { vor: true, rd: true, tz: true, vendor_list: true, gpr: true, bsm: true })
      assert.equal(log[0].new_value.from_status, before)
      assert.equal(log[1].new_value, ITP)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('отмена, × и Escape: статус прежний, в истории ничего', async () => {
    const { page, close } = await open()
    try {
      const before = (await tenderRow(page, TENDER)).status
      for (const how of ['cancel', 'x', 'escape']) {
        await chooseStatus(page, ITP)
        await dialog(page).waitFor({ timeout: 10000 })
        await dialog(page).getByRole('checkbox', { name: 'Отметить все' }).check()
        if (how === 'cancel') await dialog(page).getByRole('button', { name: /Отмена — статус не менять/ }).click()
        else if (how === 'x') await dialog(page).getByRole('button', { name: 'Отмена: статус не меняется' }).click()
        else await page.keyboard.press('Escape')
        await dialog(page).waitFor({ state: 'detached', timeout: 10000 })
        assert.equal((await tenderRow(page, TENDER)).status, before, how)
      }
      assert.deepEqual(await logOf(page, TENDER), [])
      // Следующее открытие — без прежних отметок.
      await chooseStatus(page, ITP)
      await dialog(page).waitFor({ timeout: 10000 })
      assert.equal(await dialog(page).locator('.tlc-item.is-checked').count(), 0)
    } finally {
      await close()
    }
  })

  it('история не записалась — статус не меняется, окно на месте и говорит почему', async () => {
    const { page, close } = await open()
    try {
      const before = (await tenderRow(page, TENDER)).status
      await page.evaluate((ev) => {
        window.__fakeHold = ({ table, op, payload }) => (table === 'tender_audit_log' && op === 'insert'
          && [].concat(payload).some((r) => r.event_type === ev) ? { error: { code: '42501', message: 'permission denied' } } : {})
      }, LAUNCH_CHECKLIST_EVENT)
      await chooseStatus(page, ITP)
      await dialog(page).waitFor({ timeout: 10000 })
      await dialog(page).getByRole('checkbox', { name: 'Отметить все' }).check()
      await launchBtn(page).click()
      await dialog(page).locator('.tlc-error').waitFor({ timeout: 10000 })
      assert.match(await dialog(page).locator('.tlc-error').innerText(), /чек-лист не записан в историю, статус не изменён/)
      assert.equal((await tenderRow(page, TENDER)).status, before)
      assert.deepEqual(await logOf(page, TENDER), [])

      // База снова пишет — повтор из того же окна проходит.
      await page.evaluate(() => { window.__fakeHold = null })
      await launchBtn(page).click()
      await dialog(page).waitFor({ state: 'detached', timeout: 10000 })
      assert.equal((await tenderRow(page, TENDER)).status, ITP)
    } finally {
      await close()
    }
  })

  it('форма из карточки: правка сохраняется, статус ждёт чек-листа; после — карточка, в «Истории» чек-лист закрыт', async () => {
    const { page, close } = await open()
    try {
      const before = (await tenderRow(page, TENDER)).status
      await page.evaluate((id) => window.__navigate(`/tenders/construction?edit=${id}`), TENDER)
      const form = page.locator('.modal form')
      await form.waitFor({ timeout: 10000 })
      await form.locator('select[name="status"]').selectOption(ITP)
      assert.match(await form.innerText(), /После сохранения откроется чек-лист запуска/)
      await form.locator('textarea[name="work_description"]').fill('Новое описание работ')
      await form.locator('button[type="submit"]').click()
      await dialog(page).waitFor({ timeout: 10000 })
      const row = await tenderRow(page, TENDER)
      assert.equal(row.status, before, 'статус ждёт чек-листа')
      assert.equal(row.work_description, 'Новое описание работ')
      assert.equal((await logOf(page, TENDER)).filter((l) => l.event_type === 'status_changed').length, 0)
      assert.equal(await page.locator('.tsc-tab').count(), 0, 'пока окно открыто, в карточку не уходим')
      assert.match(await dialog(page).locator('.tlc-sub').innerText(), /Новое описание работ/)

      await dialog(page).getByRole('checkbox', { name: 'Отметить все' }).check()
      await dialog(page).getByRole('checkbox', { name: 'БСМ: согласовано' }).uncheck()
      await launchBtn(page).click()
      await historyBtn(page).waitFor({ timeout: 10000 })
      assert.equal((await tenderRow(page, TENDER)).status, ITP)
      await historyBtn(page).click()
      const event = page.getByRole('dialog', { name: 'История изменений' }).locator(`.history-event-${LAUNCH_CHECKLIST_EVENT}`)
      await event.waitFor({ timeout: 10000 })
      assert.match(await event.innerText(), /Чек-лист запуска тендерной процедуры закрыт: .* БСМ — не отмечен \(необязательно\)/)
      assert.equal(await event.locator('svg.launch-checklist-icon').count(), 1)
    } finally {
      await close()
    }
  })

  it('«Прочее» и тендер, где процедура уже идёт: статус пишется без окна', async () => {
    const other = await open('route=/tenders/other&tendersDept=other&tenders=10&items=20&cps=3&latency=0')
    try {
      await chooseStatus(other.page, ITP)
      await other.page.waitForFunction((id) => window.__fakeDb.tenders.find((t) => t.id === id).status === 'Идет тендерная процедура', TENDER)
      assert.equal(await dialog(other.page).count(), 0)
    } finally {
      await other.close()
    }
    const { page, close } = await open()
    try {
      // tender-3 — «Идет тендерная процедура»: правка формы с тем же статусом окна не открывает.
      await page.evaluate(() => window.__navigate('/tenders/construction?edit=tender-3'))
      const form = page.locator('.modal form')
      await form.waitFor({ timeout: 10000 })
      assert.equal(await form.locator('select[name="status"]').inputValue(), ITP)
      await form.locator('textarea[name="work_description"]').fill('Правка идущего')
      await form.locator('button[type="submit"]').click()
      await cardTab(page, 'part').waitFor({ timeout: 10000 })
      assert.equal(await dialog(page).count(), 0)
      assert.equal((await tenderRow(page, 'tender-3')).work_description, 'Правка идущего')
    } finally {
      await close()
    }
  })

  // Руководитель строительства с правом правки «Тендеров» (по умолчанию у роли) и объектом obj-1.
  const CM = 'asRole=construction_manager&scope=obj-1&asName=Рукстроев Р. Р.'
  const setParticipantNote = (page) => page.evaluate(() => {
    const tc = window.__fakeDb.tender_counterparties.find((x) => x.id === 'tc-1')
    tc.notes = '01.12 отправили запрос'
    window.__fakeTouch?.('tender_counterparties')
  })

  it('руководитель строительства в реестре ОС: оба примечания видны, правки нет; в форме — только чтение', async () => {
    const { page, errors, close } = await open(`${OS}&${CM}`)
    try {
      await setParticipantNote(page)
      const row = page.locator('table.tenders-registry > tbody > tr', { hasText: '200' }).first()
      await row.locator('.expand-toggle').click()
      const expanded = page.locator('.expanded-cp-row')
      await expanded.waitFor({ timeout: 10000 })
      const tenderNote = expanded.locator('.tender-notes-block')
      assert.match(await tenderNote.innerText(), /Примечание по тендеру[\s\S]*Примечание к тендеру/)
      await expanded.locator('th.tc-col-notes').waitFor({ timeout: 10000 })
      await expanded.locator('.tc-notes-text', { hasText: '01.12 отправили запрос' }).waitFor({ timeout: 10000 })
      assert.equal(await expanded.getByRole('button', { name: 'Редактировать примечание' }).count(), 0, 'карандашей нет')
      assert.ok(await expanded.getByRole('button', { name: 'История изменений примечания' }).count() >= 2, 'история — для чтения')
      assert.equal(await expanded.getByRole('button', { name: 'Копировать email' }).count(), 0, 'прочее скрытое — как было')

      // Форма правки: поле примечания только для чтения, сохранение его не пишет и в историю не попадает.
      await page.evaluate(() => window.__navigate('/tenders/construction?edit=tender-1'))
      const form = page.locator('.modal form')
      await form.waitFor({ timeout: 10000 })
      assert.equal(await form.locator('textarea[name="notes"]').isDisabled(), true)
      assert.equal(await form.locator('textarea[name="notes"]').inputValue(), 'Примечание к тендеру')
      await page.evaluate(() => { window.__fakeDb.tenders.find((t) => t.id === 'tender-1').notes = 'Правка коллеги' })
      await form.locator('textarea[name="work_description"]').fill('Правка рукстроя')
      await form.locator('button[type="submit"]').click()
      await cardTab(page, 'part').waitFor({ timeout: 10000 })
      const saved = await tenderRow(page, 'tender-1')
      assert.equal(saved.work_description, 'Правка рукстроя')
      assert.equal(saved.notes, 'Правка коллеги', 'форма не вернула прежний текст поверх')
      assert.equal((await logOf(page, 'tender-1')).filter((l) => l.field_name === 'notes').length, 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('руководитель строительства в карточке ОС: примечание тендера и участников видно, поля только для чтения', async () => {
    const { page, close } = await open(`route=/tenders/tender-1&items=20&cps=3&latency=0&${CM}`, { wait: 'card' })
    try {
      assert.equal(await page.locator('textarea.tender-notes-textarea').isDisabled(), true)
      await setParticipantNote(page)
      await cardTab(page, 'part').click()
      await page.locator('th.tc-col-notes').waitFor({ timeout: 10000 })
      const areas = page.locator('textarea.tc-note-area')
      await areas.first().waitFor({ timeout: 10000 })
      for (const el of await areas.all()) assert.equal(await el.isDisabled(), true)
    } finally {
      await close()
    }
  })

  it('другой сотрудник, привязанный к объекту (экономист): примечаний, как и раньше, не видно', async () => {
    const { page, close } = await open(`${OS}&asRole=economist&scope=obj-1`)
    try {
      const row = page.locator('table.tenders-registry > tbody > tr', { hasText: '200' }).first()
      await row.locator('.expand-toggle').click()
      await page.locator('.expanded-cp-row').waitFor({ timeout: 10000 })
      assert.equal(await page.locator('.expanded-cp-row .tender-notes-block').count(), 0)
      assert.equal(await page.locator('.expanded-cp-row th.tc-col-notes').count(), 0)
    } finally {
      await close()
    }
  })
})
