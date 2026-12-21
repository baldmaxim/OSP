// Карточка договора и ДС, вкладка «Работа юриста» (18.12.2026, волна «Реестр договоров: ДС под договором»; раньше это была область раскрытой
// строки реестра). Стенд — tests/tender/ui/contract-card-stand.html (данные seed.js ?contracts=30, всё из памяти). Проверяем:
//   • вкладка — вторая после «Информации»; поля: статус, юрист, «Принят в работу», «План. подписания», «Примечание юриста»;
//   • «Просрочено»: плановая дата в прошлом и статус не «Завершено»; завершённый и будущая дата — без отметки;
//   • правка статуса, юриста, обеих дат, примечания: записывается в договор, в «Историю» (подписью, юрист — ФИО), шапка карточки
//     (статус, юрист, «План. подписания») меняется сразу, без перезагрузки страницы;
//   • без права правки — только чтение: список, даты и примечание недоступны; руководитель строительства примечаний не видит;
//   • у ДС (/contracts/<id ДС>) — своя работа юриста и свои приложения, договор их не получает;
//   • приложения (contract_appendices): добавить, подпункт, правка наименования, ответственный, согласования, сдвиг уровня,
//     перетаскивание, удаление строки, выбор строк и «Удалить выбранные»; без права правки — только чтение.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const BASE = 'contracts=30&contractsLawyers=1&contractsPaths=1&contractsDivision=1&latency=0'
const STAND = 'contract-card-stand.html'

describe('Карточка договора: «Работа юриста»', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 300000 }, () => {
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

  // Карточка договора contract; extra — параметры стенда и роли (canEdit=0, noEdit=contracts, scope=obj-1…).
  async function open(contract = 'ctr-5', extra = '', { viewport = { width: 1280, height: 900 }, tab = 'Работа юриста' } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Europe/Moscow', viewport })
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    const errors = []
    const dialogs = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', (d) => { dialogs.push(d.message()); d.accept() })
    await page.goto(`${stand.url.replace('index.html', STAND)}?${BASE}&contract=${contract}${extra ? `&${extra}` : ''}`)
    await page.locator('.contract-tabs').waitFor({ timeout: 120000 })
    if (tab) await page.locator('.contract-tab', { hasText: tab }).click()
    return { page, errors, dialogs, close: () => context.close().catch(() => {}) }
  }
  const row = (page, id) => page.evaluate((cid) => {
    const c = window.__fakeDb.contracts.find((x) => x.id === cid)
    return c ? { ...c } : null
  }, id)
  const log = (page, id) => page.evaluate((cid) => (window.__fakeDb.contract_audit_log || []).filter((l) => l.contract_id === cid).map((l) => ({ ...l })), id)
  const appendices = (page, id) => page.evaluate((cid) => (window.__fakeDb.contract_appendices || []).filter((a) => a.contract_id === cid).map((a) => ({ ...a })), id)
  const labels = (page) => page.locator('.ce2-fields .ce2-label').allInnerTexts()

  it('вкладка — вторая после «Информации»; поля: статус, юрист, даты, примечание юриста; приложения под ними', async () => {
    const { page, errors, close } = await open()
    try {
      assert.deepEqual(await page.locator('.contract-tab').allInnerTexts(),
        ['Информация', 'Работа юриста', 'ПСДЦ / ВОР', 'Авансирование', 'Согласование', 'Документы', 'История'])
      assert.equal(await page.locator('.contract-tab.active').innerText(), 'Работа юриста')
      assert.deepEqual(await labels(page), ['СТАТУС', 'ЮРИСТ', 'ПРИНЯТ В РАБОТУ', 'ПЛАН. ПОДПИСАНИЯ', 'ПРИМЕЧАНИЕ ЮРИСТА'])
      assert.match(await page.locator('.status-fdrop .status-badge').innerText(), /В работе/)
      assert.equal((await page.locator('.ce2-field-lawyer .fdrop-trigger').innerText()).trim().replace(/\s*[▾▼]$/, ''), 'Юристова Ю.Ю.')
      assert.equal(await page.locator('.ce2-field-accepted .inline-date-text').innerText(), '10.09.2026')
      assert.equal(await page.locator('.ce2-field-planned .inline-date-text').innerText(), '15.01.2020')
      assert.equal(await page.locator('textarea.ce-note').inputValue(), 'Ждём подпись подрядчика')
      assert.match(await page.locator('.cla-block .ce-block-title').innerText(), /Приложения к Договору/)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Просрочено»: плановая дата в прошлом и не «Завершено»; будущая дата и завершённый договор — без отметки', async () => {
    const overdue = await open('ctr-5')
    try {
      assert.equal(await overdue.page.locator('.ce2-field-planned .overdue-note').innerText(), 'Просрочено')
      assert.equal(await overdue.page.locator('.ce2-field-planned.is-overdue').count(), 1)
      assert.equal(await overdue.page.locator('.ce2-field-planned .inline-date.is-overdue').count(), 1, 'дата подсвечена')
      assert.deepEqual(overdue.errors, [])
    } finally { await overdue.close() }
    for (const [id, why] of [['ctr-6', 'плановая дата 31.12.2999'], ['ctr-7', 'статус «Завершено» при дате в прошлом'], ['ctr-8', 'даты нет']]) {
      const { page, errors, close } = await open(id)
      try {
        assert.equal(await page.locator('.ce2-field-planned .overdue-note').count(), 0, why)
        assert.equal(await page.locator('.ce2-field-planned.is-overdue').count(), 0, why)
        assert.deepEqual(errors, [], why)
      } finally { await close() }
    }
  })

  it('правка статуса, юриста и обеих дат: запись в договор и «Историю», шапка меняется сразу, страница не перезагружается', async () => {
    const { page, errors, dialogs, close } = await open()
    try {
      await page.evaluate(() => { window.__noReload = 'жив' })
      const header = page.locator('.cd-header')

      // Статус: «Завершено» — «Просрочено» исчезает (завершённый договор не просрочен), бейдж шапки и список ДС меняются.
      await page.locator('.ce2-field-status .fdrop-trigger').click()
      await page.locator('.fdrop-panel .fdrop-option', { hasText: 'Завершено' }).click()
      await page.waitForFunction(() => window.__fakeDb.contracts.find((c) => c.id === 'ctr-5').status === 'completed')
      await page.waitForFunction(() => /Завершено/.test(document.querySelector('.cd-title-row .cd-status')?.textContent || ''))
      assert.equal(await page.locator('.ce2-field-planned .overdue-note').count(), 0, 'завершён — не просрочен')
      assert.match(await page.locator('.ce2-field-status .status-badge').innerText(), /Завершено/)

      // Юрист — выбор из юристов ОСП; в шапке — ФИО, в «Истории» — «Было → Стало» ФИО.
      await page.locator('.ce2-field-lawyer .fdrop-trigger').click()
      const options = await page.locator('.fdrop-panel .fdrop-option-text').allTextContents()
      assert.deepEqual(options.filter((o) => !/^—$/.test(o.trim())).map((o) => o.trim()), ['Правова Анна Сергеевна', 'Юристова Юлия Юрьевна'], 'только юристы ОСП')
      await page.locator('.fdrop-panel .fdrop-option', { hasText: 'Правова Анна Сергеевна' }).click()
      await page.waitForFunction(() => window.__fakeDb.contracts.find((c) => c.id === 'ctr-5').responsible_user_id === 'law-2')
      await page.waitForFunction(() => /Правова Анна Сергеевна/.test(document.querySelector('.cd-chips')?.textContent || ''))
      assert.match(await header.innerText(), /Юрист\s+Правова Анна Сергеевна/)
      assert.equal((await page.locator('.ce2-field-lawyer .fdrop-trigger').innerText()).trim().replace(/\s*[▾▼]$/, ''), 'Правова А.С.')

      // Даты: «Принят в работу» и «План. подписания» (будущая — «Просрочено» нет; шапка показывает новую дату).
      await page.locator('.ce2-field-accepted input.inline-date-native').fill('2026-10-01')
      await page.waitForFunction(() => window.__fakeDb.contracts.find((c) => c.id === 'ctr-5').accepted_date === '2026-10-01')
      assert.equal(await page.locator('.ce2-field-accepted .inline-date-text').innerText(), '01.10.2026')
      await page.locator('.ce2-field-planned input.inline-date-native').fill('2999-01-01')
      await page.waitForFunction(() => window.__fakeDb.contracts.find((c) => c.id === 'ctr-5').signed_date === '2999-01-01')
      await page.waitForFunction(() => /2999/.test(document.querySelector('.cd-chips')?.textContent || ''))
      assert.equal(await page.locator('.ce2-field-planned .inline-date-text').innerText(), '01.01.2999')

      // История: подписи — как у реестра; во вкладке — без перезагрузки.
      const entries = await log(page, 'ctr-5')
      assert.deepEqual(entries.map((e) => [e.event_type, e.field_name, e.old_value, e.new_value, e.description]), [
        ['status_changed', 'status', 'in_work', 'completed', 'Статус изменён: В работе → Завершено'],
        ['field_updated', 'responsible_user_id', 'Юристова Юлия Юрьевна', 'Правова Анна Сергеевна', 'Ответственный юрист: Юристова Юлия Юрьевна → Правова Анна Сергеевна'],
        ['field_updated', 'accepted_date', '2026-09-10', '2026-10-01', 'Изменено: Дата принятия в работу ДП'],
        ['field_updated', 'signed_date', '2020-01-15', '2999-01-01', 'Изменено: Дата подписания'],
      ])
      assert.ok(entries.every((e) => e.changed_by_name === 'Тест'), 'автор — вошедший')
      await page.locator('.contract-tab', { hasText: 'История' }).click()
      const items = await page.locator('.audit-item .audit-desc').allInnerTexts()
      assert.equal(items.length, 4)
      assert.ok(items.some((t) => /Статус изменён: В работе → Завершено/.test(t)))
      assert.ok(items.some((t) => /Ответственный юрист: Юристова Юлия Юрьевна → Правова Анна Сергеевна/.test(t)))
      assert.equal(await page.locator('.contract-tab', { hasText: 'История' }).locator('.contract-tab-badge').innerText(), '4', 'число записей на вкладке')
      assert.equal(await page.evaluate(() => window.__noReload), 'жив', 'страница не перезагружалась')
      assert.deepEqual(dialogs, [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('примечание юриста: сохраняется по уходу фокуса и пишется в «Историю»; пустое — очищает поле; прежнее значение — без записи', async () => {
    const { page, errors, close } = await open()
    try {
      const note = page.locator('textarea.ce-note')
      await note.click()
      await page.keyboard.press('Tab')
      await page.waitForTimeout(100)
      assert.equal((await log(page, 'ctr-5')).length, 0, 'ничего не менялось — записи нет')

      // Пока запись идёт — отметка «Сохранение…» у подписи поля; после ответа базы она исчезает.
      await page.evaluate(() => { window.__fakeHold = (q) => (q.table === 'contracts' && q.op === 'update' ? { delay: 600 } : {}) })
      await note.fill('Договор согласован, ждём подпись')
      await note.blur()
      await page.locator('.ce2-field-note .ce-saving').waitFor()
      assert.equal(await page.locator('.ce2-field-note .ce-saving').innerText(), 'Сохранение…')
      await page.waitForFunction(() => window.__fakeDb.contracts.find((c) => c.id === 'ctr-5').notes === 'Договор согласован, ждём подпись')
      await page.locator('.ce2-field-note .ce-saving').waitFor({ state: 'detached' })
      await page.evaluate(() => { window.__fakeHold = null })
      assert.equal((await log(page, 'ctr-5')).at(-1).description, 'Изменено: Примечание')
      assert.equal((await row(page, 'ctr-6')).notes, 'Примечание ДС', 'ДС примечание не получило')

      await note.fill('')
      await note.blur()
      await page.waitForFunction(() => window.__fakeDb.contracts.find((c) => c.id === 'ctr-5').notes === null)
      assert.equal((await log(page, 'ctr-5')).length, 2)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('сбой записи в «Историю» правку не отменяет: поле сохранено, ошибок в консоли нет', async () => {
    const { page, errors, close } = await open('ctr-5', 'cardJournalDown=1')
    try {
      await page.locator('.ce2-field-accepted input.inline-date-native').fill('2026-10-02')
      await page.waitForFunction(() => window.__fakeDb.contracts.find((c) => c.id === 'ctr-5').accepted_date === '2026-10-02')
      assert.equal(await page.locator('.ce2-field-accepted .inline-date-text').innerText(), '02.10.2026')
      assert.equal((await log(page, 'ctr-5')).length, 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('без права правки — только чтение: список статуса, юрист, даты и примечание недоступны, приложения без кнопок', async () => {
    for (const extra of ['canEdit=0', 'noEdit=contracts']) {
      const { page, errors, close } = await open('ctr-5', extra)
      try {
        assert.equal(await page.locator('.ce2-field-status .fdrop-trigger').isDisabled(), true, extra)
        assert.equal(await page.locator('.ce2-field-lawyer .fdrop-trigger').isDisabled(), true, extra)
        assert.equal(await page.locator('.ce2-field-accepted .inline-date-btn').isDisabled(), true, extra)
        assert.equal(await page.locator('.ce2-field-planned .inline-date-btn').isDisabled(), true, extra)
        assert.equal(await page.locator('textarea.ce-note').count(), 0, extra)
        assert.equal(await page.locator('.ce-note-ro').innerText(), 'Ждём подпись подрядчика', extra)
        // Просрочено и значения — видны и без права правки.
        assert.equal(await page.locator('.ce2-field-planned .overdue-note').count(), 1, extra)
        assert.equal(await page.locator('.ce-add-appendix, .ce-del-selected, .ce-ap-pick, .ce-ap-drag, .ce-ap-actions').count(), 0, `${extra}: нет добавления, выбора, перетаскивания, сдвига и удаления`)
        assert.equal(await page.locator('.ce-appendix-table .ce-ap-input[readonly]').count(), 6, `${extra}: № и наименование — только чтение`)
        assert.equal(await page.locator('.ce-appendix-table .ce-ap-resp .fdrop-trigger').first().isDisabled(), true, extra)
        assert.equal(await page.locator('.ce-appendix-table .ce-ap-appr input[disabled]').count(), 6, extra)
        assert.equal((await appendices(page, 'ctr-5')).length, 3)
        assert.deepEqual(errors, [], extra)
      } finally { await close() }
    }
  })

  it('руководитель строительства примечаний не видит: ни примечания юриста, ни примечаний приложений', async () => {
    const { page, errors, close } = await open('ctr-5', 'noEdit=contracts&scope=obj-1')
    try {
      assert.deepEqual(await labels(page), ['СТАТУС', 'ЮРИСТ', 'ПРИНЯТ В РАБОТУ', 'ПЛАН. ПОДПИСАНИЯ'])
      assert.equal(await page.locator('.ce-note, .ce-note-ro').count(), 0)
      assert.ok(!(await page.locator('.ce-appendix-table thead th').allInnerTexts()).some((t) => /Примечание/i.test(t)))
      assert.equal(await page.locator('.ce-ap-notes').count(), 0)
      assert.ok(!(await page.locator('.cl-tab').innerText()).includes('Нужна правка сроков'), 'текст примечания приложения не выводится')
      assert.ok(!(await page.locator('.cl-tab').innerText()).includes('Ждём подпись подрядчика'))
      assert.deepEqual(errors, [])
    } finally { await close() }
    // С правом правки, но привязанный к объекту (рукстрой с правом) — примечаний тоже нет.
    const edit = await open('ctr-5', 'scope=obj-1')
    try {
      assert.equal(await edit.page.locator('.ce-note, .ce-note-ro, .ce-ap-notes').count(), 0)
      assert.deepEqual(edit.errors, [])
    } finally { await edit.close() }
  })

  it('ДС: своя работа юриста и свои приложения; договор правки ДС не получает', async () => {
    const { page, errors, close } = await open('ctr-6')
    try {
      assert.match(await page.locator('.cd-title-row h2').innerText(), /Договор № 6\/26/)
      assert.deepEqual(await labels(page), ['СТАТУС', 'ЮРИСТ', 'ПРИНЯТ В РАБОТУ', 'ПЛАН. ПОДПИСАНИЯ', 'ПРИМЕЧАНИЕ ЮРИСТА'])
      assert.equal(await page.locator('textarea.ce-note').inputValue(), 'Примечание ДС')
      assert.equal(await page.locator('textarea.ce-note').getAttribute('placeholder'), 'Добавьте примечание по ДС')
      assert.match(await page.locator('.cla-block .ce-block-title').innerText(), /Приложения к ДС/)
      assert.deepEqual(await page.locator('.ce-appendix-table .ce-ap-name').evaluateAll((els) => els.map((e) => e.value)), ['Дополнительная смета'])
      assert.equal(await page.locator('.ce2-field-planned .overdue-note').count(), 0, 'дата 2999 — не просрочено')

      // Статус ДС — свой.
      await page.locator('.ce2-field-status .fdrop-trigger').click()
      await page.locator('.fdrop-panel .fdrop-option', { hasText: 'Приостановка' }).click()
      await page.waitForFunction(() => window.__fakeDb.contracts.find((c) => c.id === 'ctr-6').status === 'paused')
      assert.equal((await row(page, 'ctr-5')).status, 'in_work', 'у договора статус прежний')
      assert.equal((await log(page, 'ctr-5')).length, 0)
      assert.equal((await log(page, 'ctr-6')).at(-1).description, 'Статус изменён: В работе → Приостановка')

      // Приложение ДС — добавляется к ДС.
      await page.locator('.ce-add-appendix').click()
      await page.waitForFunction(() => window.__fakeDb.contract_appendices.filter((a) => a.contract_id === 'ctr-6').length === 2)
      assert.equal((await appendices(page, 'ctr-5')).length, 3, 'у договора приложений не прибавилось')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  // ── Приложения к договору (contract_appendices) ───────────────────────────────────────────────────────────────────
  // ctr-5: 1 «Календарный план» (подпункт 1.1 «График платежей»), 2 «Ведомость объёмов» (ответственный «Сидоров С. С.» — вне справочника).
  const apRow = (page, id) => page.locator(`.ce-appendix-table tr[data-appendix-id="${id}"]`)
  const numbers = (page) => page.locator('.ce-appendix-table .ce-ap-num input').evaluateAll((els) => els.map((e) => e.value))
  const names = (page) => page.locator('.ce-appendix-table .ce-ap-name').evaluateAll((els) => els.map((e) => e.value))
  const apOf = async (page, id) => (await appendices(page, 'ctr-5')).find((a) => a.id === id)

  it('приложения: нумерация по уровням, «+ Добавить приложение», подпункт, наименование и ручной номер', async () => {
    const { page, errors, dialogs, close } = await open()
    try {
      assert.deepEqual(await numbers(page), ['1', '1.1', '2'])
      assert.deepEqual(await names(page), ['Календарный план', 'График платежей', 'Ведомость объёмов'])
      assert.match(await page.locator('.cla-block .ce-count').innerText(), /3 шт\./)
      assert.equal(await apRow(page, 'ap-1-1').getAttribute('class').then((c) => /ce-ap-child/.test(c)), true, 'подпункт — дочерняя строка')

      // Новая строка верхнего уровня — в конец (sort_order +10), номер считается сам.
      await page.locator('.ce-add-appendix').click()
      await page.waitForFunction(() => window.__fakeDb.contract_appendices.filter((a) => a.contract_id === 'ctr-5').length === 4)
      const added = (await appendices(page, 'ctr-5')).find((a) => !['ap-1', 'ap-1-1', 'ap-2'].includes(a.id))
      assert.deepEqual([added.parent_id, added.sort_order, added.name, added.number_manual], [null, 30, '', false])
      assert.deepEqual(await numbers(page), ['1', '1.1', '2', '3'])
      assert.match(await page.locator('.cla-block .ce-count').innerText(), /4 шт\./)

      // Наименование — по уходу фокуса.
      const name = apRow(page, added.id).locator('.ce-ap-name')
      await name.fill('Смета на отделку')
      await name.blur()
      await page.waitForFunction((id) => window.__fakeDb.contract_appendices.find((a) => a.id === id).name === 'Смета на отделку', added.id)

      // Подпункт: «+» у строки верхнего уровня; у подпункта «+» нет.
      assert.equal(await apRow(page, 'ap-1-1').locator('.ce-ap-hier[title="Добавить подпункт"]').count(), 0)
      await apRow(page, 'ap-2').locator('.ce-ap-hier[title="Добавить подпункт"]').click()
      await page.waitForFunction(() => window.__fakeDb.contract_appendices.some((a) => a.parent_id === 'ap-2'))
      const child = (await appendices(page, 'ctr-5')).find((a) => a.parent_id === 'ap-2')
      assert.equal(child.sort_order, 10)
      assert.deepEqual(await numbers(page), ['1', '1.1', '2', '2.1', '3'])

      // Ручной номер: непустое — «вручную», пустое — снова автоматический.
      const num = apRow(page, added.id).locator('.ce-ap-num input')
      await num.fill('А-7')
      await num.blur()
      await page.waitForFunction((id) => window.__fakeDb.contract_appendices.find((a) => a.id === id).appendix_number === 'А-7', added.id)
      assert.equal((await apOf(page, added.id)).number_manual, true)
      assert.deepEqual(await numbers(page), ['1', '1.1', '2', '2.1', 'А-7'])
      await num.fill('')
      await num.blur()
      await page.waitForFunction((id) => window.__fakeDb.contract_appendices.find((a) => a.id === id).number_manual === false, added.id)
      assert.equal((await apOf(page, added.id)).appendix_number, null)
      assert.deepEqual(await numbers(page), ['1', '1.1', '2', '2.1', '3'])
      // Те же значения — без записи (уход фокуса с неизменённым полем).
      const before = JSON.stringify(await apOf(page, 'ap-1'))
      await apRow(page, 'ap-1').locator('.ce-ap-name').click()
      await page.keyboard.press('Tab')
      assert.equal(JSON.stringify(await apOf(page, 'ap-1')), before)
      assert.equal((await log(page, 'ctr-5')).length, 0, 'приложения в «Историю» договора не пишутся — как в реестре')
      assert.deepEqual(dialogs, [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('приложения: ответственный (сотрудники без повторов, ФИО вне справочника — отдельным вариантом), согласования, примечание строки', async () => {
    // Повтор ФИО в справочнике (cardDupContact=1 кладёт его в стенд ДО первого показа страницы) не даёт двух вариантов.
    const { page, errors, close } = await open('ctr-5', 'cardDupContact=1')
    try {
      assert.equal(await page.evaluate(() => window.__fakeDb.contacts.length), 3, 'повтор в справочнике есть')
      await apRow(page, 'ap-2').locator('.ce-ap-resp .fdrop-trigger').click()
      assert.deepEqual((await page.locator('.fdrop-panel .fdrop-option-text').allTextContents()).map((t) => t.trim()),
        ['Не назначен', 'Архипов Антон Михайлович', 'Крюкова Юлия Денисовна', 'Сидоров С. С. (вне реестра)'])
      await page.locator('.fdrop-panel .fdrop-option', { hasText: 'Крюкова Юлия Денисовна' }).click()
      await page.waitForFunction(() => window.__fakeDb.contract_appendices.find((a) => a.id === 'ap-2').responsible === 'Крюкова Юлия Денисовна')
      assert.match(await apRow(page, 'ap-2').locator('.ce-ap-resp .fdrop-trigger').innerText(), /Крюкова Юлия Денисовна/)

      // Согласования: обе отметки — строка «согласована» (зелёная подсветка).
      const row = apRow(page, 'ap-1-1')
      await row.locator('input[title="Согласовано с объектом"]').check()
      await page.waitForFunction(() => window.__fakeDb.contract_appendices.find((a) => a.id === 'ap-1-1').approved_object === true)
      assert.equal(/ce-ap-approved/.test(await row.getAttribute('class')), false, 'одной отметки мало')
      await row.locator('input[title="Согласовано с контрагентом"]').check()
      await page.waitForFunction(() => window.__fakeDb.contract_appendices.find((a) => a.id === 'ap-1-1').approved_counterparty === true)
      assert.equal(/ce-ap-approved/.test(await row.getAttribute('class')), true)
      await row.locator('input[title="Согласовано с объектом"]').uncheck()
      await page.waitForFunction(() => window.__fakeDb.contract_appendices.find((a) => a.id === 'ap-1-1').approved_object === false)
      assert.equal(/ce-ap-approved/.test(await row.getAttribute('class')), false)

      // Примечание строки.
      const note = apRow(page, 'ap-1').locator('.ce-ap-notes textarea')
      assert.equal(await note.inputValue(), 'Нужна правка сроков')
      await note.fill('Сроки согласованы')
      await note.blur()
      await page.waitForFunction(() => window.__fakeDb.contract_appendices.find((a) => a.id === 'ap-1').notes === 'Сроки согласованы')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('приложения: сдвиг уровня (→ и ←) и перетаскивание внутри уровня', async () => {
    const { page, errors, close } = await open()
    try {
      // → у «2»: он становится подпунктом «1» (после «1.1»).
      await apRow(page, 'ap-2').locator('.ce-ap-hier[title^="Сделать подпунктом"]').click()
      await page.waitForFunction(() => window.__fakeDb.contract_appendices.find((a) => a.id === 'ap-2').parent_id === 'ap-1')
      assert.equal((await apOf(page, 'ap-2')).sort_order, 20)
      assert.deepEqual(await numbers(page), ['1', '1.1', '1.2'])
      // У строки с подпунктами и у первой «→» недоступна.
      assert.equal(await apRow(page, 'ap-1').locator('.ce-ap-hier[title^="Сделать подпунктом"]').isDisabled(), true)
      // ← у «1.1»: поднимается на верхний уровень сразу после родителя.
      await apRow(page, 'ap-1-1').locator('.ce-ap-hier[title="Поднять на верхний уровень"]').click()
      await page.waitForFunction(() => window.__fakeDb.contract_appendices.find((a) => a.id === 'ap-1-1').parent_id === null)
      // «1.1» стала верхней строкой «2»; «Ведомость» осталась подпунктом «1».
      assert.deepEqual(await numbers(page), ['1', '1.1', '2'])
      assert.deepEqual(await names(page), ['Календарный план', 'Ведомость объёмов', 'График платежей'])
      assert.equal((await apOf(page, 'ap-1-1')).parent_id, null)
      assert.equal(/ce-ap-child/.test(await apRow(page, 'ap-1-1').getAttribute('class')), false)

      // Перетаскивание: «Ведомость» (подпункт «1») нельзя перенести на верхний уровень — разные уровни, порядок не меняется.
      const orderBefore = JSON.stringify((await appendices(page, 'ctr-5')).map((a) => [a.id, a.sort_order]))
      await apRow(page, 'ap-2').locator('.ce-ap-handle').dragTo(apRow(page, 'ap-1-1'), { targetPosition: { x: 40, y: 3 } })
      await page.waitForTimeout(200)
      assert.equal(JSON.stringify((await appendices(page, 'ctr-5')).map((a) => [a.id, a.sort_order])), orderBefore)

      // Внутри уровня: «График платежей» (верхний уровень) — выше «Календарного плана».
      await apRow(page, 'ap-1-1').locator('.ce-ap-handle').dragTo(apRow(page, 'ap-1'), { targetPosition: { x: 40, y: 3 } })
      await page.waitForFunction(() => {
        const rows = window.__fakeDb.contract_appendices
        return rows.find((a) => a.id === 'ap-1-1').sort_order < rows.find((a) => a.id === 'ap-1').sort_order
      })
      assert.deepEqual(await names(page), ['График платежей', 'Календарный план', 'Ведомость объёмов'])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('приложения: отказ базы при сдвиге уровня и при перетаскивании — сообщение и возврат к сохранённому (адаптер базы отказ не бросает, а возвращает { error })', async () => {
    const { page, errors, dialogs, close } = await open()
    try {
      const saved = async () => JSON.stringify((await appendices(page, 'ctr-5')).map((a) => [a.id, a.parent_id, a.sort_order]))
      const startNumbers = await numbers(page)
      const startNames = await names(page)
      const startSaved = await saved()
      assert.deepEqual(startNumbers, ['1', '1.1', '2'])
      await page.evaluate(() => { window.__fakeHold = (q) => (q.table === 'contract_appendices' && q.op === 'update' ? { error: { message: 'База не ответила' } } : {}) })
      const shown = (re) => dialogs.some((d) => re.test(d))
      const waitDialog = async (re) => {
        for (let i = 0; i < 100 && !shown(re); i++) await page.waitForTimeout(100)
        assert.ok(shown(re), `сообщения нет: ${dialogs.join(' | ')}`)
      }

      // Сдвиг: «→» у «2» не сохранился — сообщение, строка «2» снова верхняя.
      await apRow(page, 'ap-2').locator('.ce-ap-hier[title^="Сделать подпунктом"]').click()
      await waitDialog(/^Не удалось изменить структуру приложений: База не ответила$/)
      await page.waitForFunction(() => document.querySelector('tr[data-appendix-id="ap-2"]') && !/ce-ap-child/.test(document.querySelector('tr[data-appendix-id="ap-2"]').className))
      assert.deepEqual(await numbers(page), startNumbers, 'экран вернулся к сохранённому порядку')
      assert.equal(await saved(), startSaved, 'в базе ничего не изменилось')

      // Перетаскивание: «График платежей» вверх не сохранился — сообщение, прежний порядок.
      await apRow(page, 'ap-2').locator('.ce-ap-handle').dragTo(apRow(page, 'ap-1'), { targetPosition: { x: 40, y: 3 } })
      await waitDialog(/^Не удалось сохранить порядок приложений: База не ответила$/)
      await page.waitForFunction((want) => JSON.stringify([...document.querySelectorAll('.ce-appendix-table .ce-ap-name')].map((e) => e.value)) === want, JSON.stringify(startNames))
      assert.equal(await saved(), startSaved)

      // Отказ прошёл — те же действия сохраняются без сообщений.
      await page.evaluate(() => { window.__fakeHold = null })
      const messages = dialogs.length
      await apRow(page, 'ap-2').locator('.ce-ap-hier[title^="Сделать подпунктом"]').click()
      await page.waitForFunction(() => window.__fakeDb.contract_appendices.find((a) => a.id === 'ap-2').parent_id === 'ap-1')
      assert.equal(dialogs.length, messages, 'без отказа сообщений нет')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('приложения: справочник «Сотрудники» длиннее потолка PostgREST (1000 строк) читается страницами — последний по алфавиту виден', async () => {
    const { page, errors, close } = await open('ctr-5', 'cardContacts=1100&maxRows=1000')
    try {
      assert.equal(await page.evaluate(() => window.__fakeDb.contacts.length), 1103, 'в справочнике больше тысячи записей')
      await page.waitForFunction(() => window.__supabaseStats.requests.filter((r) => r.table === 'contacts' && r.op === 'select').length >= 2)
      await apRow(page, 'ap-2').locator('.ce-ap-resp .fdrop-trigger').click()
      await page.locator('.fdrop-panel .fdrop-search').fill('Ярцев')
      await page.locator('.fdrop-panel .fdrop-option', { hasText: 'Ярцев Яков Яковлевич' }).click()
      await page.waitForFunction(() => window.__fakeDb.contract_appendices.find((a) => a.id === 'ap-2').responsible === 'Ярцев Яков Яковлевич')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('приложения: удаление строки с подтверждением (с подпунктами), выбор строк и «Удалить выбранные»', async () => {
    const first = await open()
    try {
      const { page, dialogs } = first
      // Удаление строки с подпунктом — в подтверждении число подпунктов; строка и подпункт уходят из таблицы.
      await apRow(page, 'ap-1').locator('.ce-ap-del').click()
      await page.waitForFunction(() => !window.__fakeDb.contract_appendices.some((a) => a.id === 'ap-1'))
      assert.deepEqual(dialogs.at(-1), 'Удалить приложение и его 1 подпункт(а)?')
      assert.deepEqual(await names(page), ['Ведомость объёмов'])
      assert.match(await page.locator('.cla-block .ce-count').innerText(), /1 шт\./)
      assert.deepEqual(first.errors, [])
    } finally { await first.close() }

    const sel = await open()
    try {
      const { page } = sel
      assert.equal(await page.locator('.ce-del-selected').count(), 0, 'пока ничего не выбрано — кнопки нет')
      // Выбраны подпункт и «2»: подпункт не пропадает с родителем.
      await apRow(page, 'ap-1-1').locator('.ce-ap-pick input').check()
      await apRow(page, 'ap-2').locator('.ce-ap-pick input').check()
      await page.locator('.ce-del-selected', { hasText: 'Удалить выбранные (2)' }).click()
      await page.waitForFunction(() => !window.__fakeDb.contract_appendices.some((a) => a.id === 'ap-2' || a.id === 'ap-1-1'))
      assert.equal(sel.dialogs.at(-1), 'Удалить выбранные приложения (2)?')
      assert.deepEqual(await names(page), ['Календарный план'])
      assert.equal(await page.locator('.ce-del-selected').count(), 0, 'выбор сброшен')
      assert.deepEqual(sel.errors, [])
    } finally { await sel.close() }

    const parent = await open()
    try {
      const { page } = parent
      // Выбран только родитель — подпункты уйдут вместе с ним (их число — в подтверждении).
      await apRow(page, 'ap-1').locator('.ce-ap-pick input').check()
      await page.locator('.ce-del-selected').click()
      await page.waitForFunction(() => !window.__fakeDb.contract_appendices.some((a) => a.id === 'ap-1'))
      assert.equal(parent.dialogs.at(-1), 'Удалить выбранные приложения (1) и их подпункты (1)?')
      assert.deepEqual(await names(page), ['Ведомость объёмов'])
      assert.deepEqual(parent.errors, [])
    } finally { await parent.close() }

    const all = await open()
    try {
      const { page } = all
      // «Выбрать все» — все строки документа; отказ в подтверждении ничего не удаляет.
      await page.locator('.ce-appendix-table thead .ce-ap-pick input').check()
      await page.locator('.ce-del-selected', { hasText: 'Удалить выбранные (3)' }).waitFor()
      await page.evaluate(() => { window.confirm = () => false })
      await page.locator('.ce-del-selected').click()
      await page.waitForTimeout(150)
      assert.equal((await appendices(page, 'ctr-5')).length, 3)
      await page.locator('.ce-appendix-table thead .ce-ap-pick input').uncheck()
      assert.equal(await page.locator('.ce-del-selected').count(), 0)
      assert.deepEqual(all.errors, [])
    } finally { await all.close() }
  })

  it('телефон 390: вкладка «Работа юриста» без прокрутки страницы вбок, таблица приложений — внутри своей обёртки; светлая и тёмная тема', async () => {
    for (const theme of ['light', 'dark']) {
      const { page, errors, close } = await open('ctr-5', '', { viewport: { width: 390, height: 844 } })
      try {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `${theme}: страница не шире экрана`)
        const wrap = await page.locator('.ce-appendix-wrap').evaluate((el) => ({ scrolls: el.scrollWidth > el.clientWidth, inside: el.getBoundingClientRect().right <= window.innerWidth + 1 }))
        assert.deepEqual(wrap, { scrolls: true, inside: true }, `${theme}: прокрутка — в обёртке таблицы`)
        // Поля — столбиком, список статуса и юриста помещаются в ширину экрана.
        const fits = await page.locator('.ce2-field, .ce-note').evaluateAll((els) => els.every((e) => e.getBoundingClientRect().right <= window.innerWidth + 1))
        assert.equal(fits, true, theme)
        assert.deepEqual(errors, [], theme)
      } finally { await close() }
    }
  })
})
