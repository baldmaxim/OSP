// Кого можно назначать ответственным — настройка /admin → «Ответственные» (миграция 20270313, решение владельца 08.12.2026) и три
// выбора /dc-requests: ответственный заявки (пользователь портала вместо «Сотрудников»), за статус ОКС, СТО. Расчёт списка —
// utils/responsiblePickers.js (тот же, что в базе: tests/tender/responsible-eligibility-db.test.mjs); вкладка и реестр — в
// Chromium, стенд tests/tender/ui (route=/admin, route=/dc-requests&dcStats=1…). Без настройки в базе (функции нет) выборы
// /dc-requests работают по прежним правилам — tests/tender/dc-request-submission-resp.test.mjs и стенд без функции.
// Люди вымышленные.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import {
  RESPONSIBLE_PICKERS, effectiveCandidates, isMissingResponsibleSchema, pickerSetting,
} from '../../src/utils/responsiblePickers.js'
import { NO_RESPONSIBLE, dcResponsibleOf, dcResponsibleResolver, hasResponsibleUserColumns } from '../../src/utils/dcRequestOptions.js'
import { computeDcStats, filterDcRequests } from '../../src/utils/dcRequestStats.js'
import { DC_VIEW_KEY } from '../../src/utils/dcRequestView.js'
import { startStand, browserLaunchOptions, REPO as ROOT } from './lib/stand.mjs'

const launch = browserLaunchOptions()

describe('Ответственные: расчёт списка и ответственный заявки', () => {
  const users = [
    { user_id: 'a', role: 'engineer', is_approved: true, counterparty_id: null, full_name: 'Яковлев Яков Яковлевич' },
    { user_id: 'b', role: 'otiz', is_approved: true, counterparty_id: null, full_name: 'Белова Белла Борисовна' },
    { user_id: 'c', role: 'otiz', is_approved: false, counterparty_id: null, full_name: 'Заблокированный Захар' },
    { user_id: 'd', role: 'otiz', is_approved: true, counterparty_id: 'cp', full_name: 'Подрядов Пётр' },
    { user_id: 'e', role: 'lawyer', is_approved: true, counterparty_id: null, full_name: 'Алексеева Алла' },
    { user_id: 'f', role: 'contractor', is_approved: true, counterparty_id: null, full_name: 'Контрактов Кирилл' },
  ]
  const rows = [
    { id: 1, picker_key: 'k', role: 'otiz', user_id: null, allow: true },
    { id: 2, picker_key: 'k', role: null, user_id: 'a', allow: true },
    { id: 3, picker_key: 'k', role: null, user_id: 'b', allow: false },
    { id: 4, picker_key: 'other', role: 'lawyer', user_id: null, allow: true },
  ]

  it('роль даёт всех её подтверждённых сотрудников, лично — добавляет, исключение сильнее роли; по алфавиту', () => {
    const setting = pickerSetting(rows, 'k')
    assert.deepEqual(setting, { roles: ['otiz'], added: ['a'], excluded: ['b'] })
    assert.deepEqual(effectiveCandidates(setting, users).map(u => u.user_id), ['a'])
    assert.deepEqual(effectiveCandidates({ roles: ['otiz', 'lawyer', 'contractor'], added: ['f'], excluded: [] }, users).map(u => u.user_id),
      ['e', 'b'], 'заблокированный, подрядчик и роль «Подрядчик» — нет')
    assert.deepEqual(effectiveCandidates(pickerSetting(rows, 'нет'), users), [])
  })

  it('каталог: три выбора заявки на ДС, ключи уникальны', () => {
    assert.deepEqual(RESPONSIBLE_PICKERS.map(p => p.key), ['dc_request_responsible', 'dc_request_submission_resp', 'dc_request_sto'])
  })

  it('«нет миграции» — нет функции или таблицы (шлюз и PostgREST), а не любая ошибка', () => {
    assert.equal(isMissingResponsibleSchema({ code: 'PGRST202', message: 'Could not find the function public.responsible_candidates' }), true)
    assert.equal(isMissingResponsibleSchema({ code: '42P01', message: 'relation "public.responsible_pickers" does not exist' }), true)
    assert.equal(isMissingResponsibleSchema({ code: '42501', message: 'permission denied for table responsible_eligibility' }), false)
    assert.equal(isMissingResponsibleSchema({ message: 'Failed to fetch' }), false)
  })

  it('ответственный заявки: пользователь, иначе прежний контакт по ФИО (один человек — один ключ), иначе «не назначен»', () => {
    assert.deepEqual(dcResponsibleOf({ responsible_user_id: 'u1', responsible_name: ' Иванов  Иван ', responsible_contact_id: 'c1',
      responsible: { full_name: 'Другой' } }), { key: 'u1', name: 'Иванов Иван', userId: 'u1', legacy: false })
    const a = dcResponsibleOf({ responsible_user_id: null, responsible_contact_id: 'c1', responsible: { full_name: 'Петров  Пётр' } })
    const b = dcResponsibleOf({ responsible_contact_id: 'c2', responsible: { full_name: 'петров пётр' } })
    assert.equal(a.key, b.key)
    assert.equal(a.name, 'Петров Пётр')
    assert.equal(a.legacy, true)
    assert.equal(dcResponsibleOf({ responsible_user_id: null, responsible_contact_id: null }).key, NO_RESPONSIBLE)
    assert.equal(hasResponsibleUserColumns([{ id: 1, responsible_contact_id: null }]), false)
    assert.equal(hasResponsibleUserColumns([{ id: 1, responsible_user_id: null }]), true)
  })

  it('отчёт «Заявки на ДС»: отбор по ответственному — тем же ключом', () => {
    const reqs = [
      { id: 1, responsible_user_id: 'u1', responsible_name: 'Иванов Иван' },
      { id: 2, responsible_user_id: null, responsible_contact_id: 'c1', responsible: { full_name: 'Петров Пётр' } },
      { id: 3, responsible_user_id: null, responsible_contact_id: null },
    ]
    assert.deepEqual(filterDcRequests(reqs, { respId: 'u1' }).map(r => r.id), [1])
    assert.deepEqual(filterDcRequests(reqs, { respId: dcResponsibleOf(reqs[1]).key }).map(r => r.id), [2])
    assert.deepEqual(filterDcRequests(reqs, { respId: NO_RESPONSIBLE }).map(r => r.id), [3])
  })

  it('пользователь «Имя Отчество Фамилия» и прежний контакт «Фамилия Имя Отчество» — один человек в фильтре; тёзки — нет', () => {
    const reqs = [
      { id: 1, responsible_user_id: 'u1', responsible_name: 'Пётр Ильич Семёнов' },
      { id: 2, responsible_user_id: null, responsible_contact_id: 'c1', responsible: { full_name: 'Семенов Петр  Ильич' } },
      { id: 3, responsible_user_id: null, responsible_contact_id: 'c2', responsible: { full_name: 'Семенов Иван Ильич' } },
      { id: 4 },
    ]
    const of = dcResponsibleResolver(reqs)
    assert.deepEqual(reqs.slice(0, 2).map(r => [of(r).key, of(r).name]), [['u1', 'Семенов Петр Ильич'], ['u1', 'Семенов Петр Ильич']])
    assert.equal(of(reqs[2]).key, dcResponsibleOf(reqs[2]).key)
    assert.equal(of(reqs[3]).key, NO_RESPONSIBLE)
    assert.deepEqual(filterDcRequests(reqs, { respId: 'u1' }).map(r => r.id), [1, 2])
    // Два пользователя с одним ФИО: чей прежний контакт — неизвестно, остаётся отдельно.
    const twins = [...reqs, { id: 5, responsible_user_id: 'u2', responsible_name: 'Семёнов Пётр Ильич' }]
    assert.equal(dcResponsibleResolver(twins)(twins[1]).key, dcResponsibleOf(twins[1]).key)
    // Заявок на пользователе ещё нет — связывает список выбора.
    assert.equal(dcResponsibleResolver([reqs[1]], [{ user_id: 'u1', display_name: 'Пётр Ильич Семёнов' }])(reqs[1]).key, 'u1')
    // Без ФИО («Сотрудник») — не объединяем.
    const blank = [{ responsible_user_id: 'u9', responsible_name: null }, { responsible_contact_id: 'c9', responsible: { full_name: ' ' } }]
    assert.notEqual(dcResponsibleResolver(blank)(blank[1]).key, 'u9')
    // Отчёт по части заявок: ключ и имя группы — те же, что в фильтре.
    const part = computeDcStats([reqs[1]], new Map(), new Date(), of).byResponsible
    assert.deepEqual(part.map(g => [g.id, g.name, g.total]), [['u1', 'Семенов Петр Ильич', 1]])
  })
})

// Списки, которые на стенде отдаёт «база» (responsible_candidates): в ОКС — только Анисимова (Удорожаев в отделе по справочнику,
// но не в настройке); ответственный заявки — инженер и сотрудник ОТИЗ; СТО — один человек.
const LISTS = {
  dc_request_responsible: [
    { user_id: 'u-eng', display_name: 'Инженерова Ирина Игоревна', role: 'engineer', role_label: 'Инженер ОСП' },
    { user_id: 'u-otiz', display_name: 'Отизов Олег Олегович', role: 'otiz', role_label: 'ОТИЗ' },
  ],
  dc_request_submission_resp: [
    { user_id: 'ud-2', display_name: 'Анисимова Мария Сергеевна', role: 'udorojanie', role_label: 'Отдел по удорожанию' },
  ],
  dc_request_sto: [
    { user_id: 'sto-1', display_name: 'Сметова Светлана Сергеевна', role: 'smetno', role_label: 'Сметно-технический отдел' },
  ],
}

describe('Ответственные на стенде: /admin и /dc-requests', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 300000 }, () => {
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

  async function open(query, { lists = LISTS, width = 1920, init = null } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width, height: 1000 } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('dialog', (d) => { errors.push(`окно: ${d.message()}`); d.dismiss() })
    // До сида и первого монтирования: список кэшируется на сессию страницы.
    await page.addInitScript((l) => {
      window.__respLists = l
      window.__fakeRpc = {
        ...(window.__fakeRpc || {}),
        responsible_candidates: async ({ p_picker }) => ({ data: window.__respLists ? (window.__respLists[p_picker] || []) : null, error: null }),
      }
    }, lists)
    if (init) await page.addInitScript(init.fn, init.arg)
    await page.goto(`${stand.url}?${query}&latency=10`)
    return { page, errors, close: () => context.close().catch(() => {}) }
  }

  // ── /admin → «Ответственные» ──────────────────────────────────────────────────────────────────────────
  const ADMIN_DATA = () => {
    const fdb = window.__fakeDb
    fdb.roles = [
      { key: 'admin', label: 'Администратор' }, { key: 'engineer', label: 'Инженер ОСП' }, { key: 'otiz', label: 'ОТИЗ' },
      { key: 'udorojanie', label: 'Отдел по удорожанию' }, { key: 'smetno', label: 'Сметно-технический отдел' },
      { key: 'contractor', label: 'Подрядчик' },
    ]
    const u = (user_id, role, full_name, over = {}) => ({ id: `r-${user_id}`, user_id, role, full_name, email: `${user_id}@example.invalid`,
      is_approved: true, is_blocked: false, counterparty_id: null, object_ids: [], created_at: '2026-11-01T00:00:00Z', ...over })
    fdb.user_roles = [
      u('u-eng', 'engineer', 'Инженерова Ирина Игоревна'), u('u-eng2', 'engineer', 'Новикова Нина Николаевна'),
      u('u-otiz', 'otiz', 'Отизов Олег Олегович'), u('u-otiz2', 'otiz', 'Бухова Бэлла Борисовна'),
      u('ud-1', 'udorojanie', 'Удорожаев Иван Петрович'), u('sto-1', 'smetno', 'Сметова Светлана Сергеевна'),
      u('u-blocked', 'otiz', 'Уволенова Ульяна', { is_approved: false, is_blocked: true }),
      u('u-cp', 'contractor', 'Подрядов Пётр', { counterparty_id: 'cp-1' }),
    ]
    fdb.responsible_pickers = [
      { key: 'dc_request_responsible', label: 'Ответственный заявки', section: 'Заявки на ДС', sort_order: 110 },
      { key: 'dc_request_submission_resp', label: 'Ответственный за статус ОКС', section: 'Заявки на ДС', sort_order: 120 },
      { key: 'dc_request_sto', label: 'Ответственный СТО', section: 'Заявки на ДС', sort_order: 130 },
    ]
    fdb.responsible_eligibility = [
      { id: 'e1', picker_key: 'dc_request_responsible', role: null, user_id: 'u-eng', allow: true, created_at: '2026-12-08T00:00:00Z' },
      { id: 'e2', picker_key: 'dc_request_submission_resp', role: 'udorojanie', user_id: null, allow: true, created_at: '2026-12-08T00:00:00Z' },
      { id: 'e3', picker_key: 'dc_request_sto', role: 'smetno', user_id: null, allow: true, created_at: '2026-12-08T00:00:00Z' },
    ]
    for (const t of ['roles', 'user_roles', 'responsible_pickers', 'responsible_eligibility']) window.__fakeTouch?.(t)
  }
  const tableRow = (page, label) => page.locator('.rsp-table tbody tr', { hasText: label })
  // Строки выборов из базы; первой в таблице стоит своя строка «Дежурный по тендерам» (24.12.2026).
  const PICKER_ROWS = '.rsp-table tbody tr:not(.rsp-duty-row)'

  it('/admin: вкладка «Ответственные» — строка на выбор, роли, добавленные лично, сколько в списке; не админу вкладки нет', async () => {
    const { page, errors, close } = await open('route=/admin')
    try {
      await page.locator('.admin-tab', { hasText: 'Пользователи' }).waitFor({ timeout: 120000 })
      await page.evaluate(ADMIN_DATA)
      await page.locator('.admin-tab', { hasText: 'Ответственные' }).click()
      await page.locator(PICKER_ROWS).first().waitFor()
      assert.deepEqual(await page.locator('.rsp-table tbody .rsp-picker').allInnerTexts(),
        ['Дежурный по тендерам', 'Ответственный заявки', 'Ответственный за статус ОКС', 'Ответственный СТО'])
      assert.equal(await page.locator(PICKER_ROWS).count(), 3)
      const resp = tableRow(page, 'Ответственный заявки')
      assert.match(await resp.innerText(), /Заявки на ДС · \/dc-requests/)
      assert.match(await resp.locator('td[data-label="Добавлены лично"]').innerText(), /Инженерова И\. И\./)
      assert.equal((await resp.locator('td[data-label="В списке"]').innerText()).trim(), '1')
      assert.match(await tableRow(page, 'Ответственный за статус ОКС').locator('td[data-label="Роли"]').innerText(), /Отдел по удорожанию/)
      assert.deepEqual(errors, [])
    } finally { await close() }

    const other = await open('route=/admin&asRole=engineer')
    try {
      await other.page.locator('.admin-denied').waitFor({ timeout: 120000 })
      assert.equal(await other.page.locator('.admin-tab', { hasText: 'Ответственные' }).count(), 0, 'не-админ вкладку не видит')
    } finally { await other.close() }
  })

  it('/admin: окно строки — роль ОТИЗ, человек лично, исключение; сохраняется только разница', async () => {
    const { page, errors, close } = await open('route=/admin')
    try {
      await page.locator('.admin-tab', { hasText: 'Пользователи' }).waitFor({ timeout: 120000 })
      await page.evaluate(ADMIN_DATA)
      await page.locator('.admin-tab', { hasText: 'Ответственные' }).click()
      await tableRow(page, 'Ответственный заявки').getByRole('button', { name: /Изменить: Ответственный заявки/ }).click()
      const drawer = page.getByRole('dialog', { name: /Ответственный заявки/ })
      await drawer.waitFor()
      // Роли — все, кроме «Подрядчика»; число — подтверждённых сотрудников роли.
      assert.deepEqual((await drawer.locator('.rsp-role-label').allTextContents()),
        ['Администратор', 'Инженер ОСП', 'ОТИЗ', 'Отдел по удорожанию', 'Сметно-технический отдел'])
      await drawer.locator('.rsp-role', { hasText: 'ОТИЗ' }).locator('input').check()
      const listed = () => drawer.locator('.rsp-list').first().locator('.rsp-item-name').allTextContents()
      assert.deepEqual(await listed(), ['Бухова Бэлла Борисовна', 'Инженерова Ирина Игоревна', 'Отизов Олег Олегович'],
        'заблокированный сотрудник ОТИЗ в список не попадает')
      // Исключить из роли; добавить лично человека из другой роли.
      await drawer.locator('.rsp-item', { hasText: 'Бухова' }).getByRole('button', { name: 'Исключить' }).click()
      await drawer.locator('.rsp-add-fdrop .fdrop-trigger').click()
      await page.locator('.fdrop-panel .fdrop-search').fill('новик')
      await page.locator('.fdrop-panel .fdrop-option', { hasText: 'Новикова' }).click()
      assert.deepEqual(await listed(), ['Инженерова Ирина Игоревна', 'Новикова Нина Николаевна', 'Отизов Олег Олегович'])
      assert.match(await drawer.locator('.rsp-item.is-excluded').innerText(), /Бухова Бэлла Борисовна/)
      await drawer.getByRole('button', { name: 'Сохранить' }).click()
      await drawer.waitFor({ state: 'detached' })

      const saved = await page.evaluate(() => window.__fakeDb.responsible_eligibility
        .filter(r => r.picker_key === 'dc_request_responsible')
        .map(r => `${r.role || r.user_id}:${r.allow}`).sort())
      assert.deepEqual(saved, ['otiz:true', 'u-eng:true', 'u-eng2:true', 'u-otiz2:false'].sort())
      const resp = tableRow(page, 'Ответственный заявки')
      await page.waitForFunction((sel) => /ОТИЗ/.test(document.querySelector(sel)?.textContent || ''), PICKER_ROWS)
      assert.match(await resp.locator('td[data-label="Исключены"]').innerText(), /Бухова Б\. Б\./)
      assert.equal((await resp.locator('td[data-label="В списке"]').innerText()).trim(), '3')
      // Записи в базу — без лишних: строку «u-eng» не трогали.
      const writes = await page.evaluate(() => window.__supabaseStats.requests
        .filter(r => r.table === 'responsible_eligibility' && r.op !== 'select').map(r => r.op))
      assert.deepEqual(writes, ['insert'])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  // ── /dc-requests ─────────────────────────────────────────────────────────────────────────────────────
  const rowOf = (page, ds) => page.locator('.dcr-table tbody tr', { hasText: `ДС-${ds}` })
  // Текст пункта без отметки выбранного («✓» — отдельный значок FilterDropdown).
  const pickerOptions = (page) => page.locator('.fdrop-panel .fdrop-option')
    .evaluateAll(els => els.map(el => { const c = el.cloneNode(true); c.querySelector('.fdrop-check')?.remove(); return c.textContent.trim() }))
  const visibleIds = (page) => page.locator('.dcr-table tbody tr').evaluateAll(rows => rows
    .map(r => (r.textContent.match(/ДС-(d\d)/) || [])[1]).filter(Boolean))
  // Колонки 20270313 у заявок: d1 — пользователь, d2, d4, d5 — прежний контакт, d3 — никого; страница монтируется заново.
  async function withResponsibleColumns(page, { sto = false, swapped = false } = {}) {
    await page.locator('.dcr-table td.ui-rownum').first().waitFor({ timeout: 120000 })
    await page.evaluate(([withSto, swappedName]) => {
      for (const r of window.__fakeDb.dc_requests) {
        Object.assign(r, { responsible_user_id: null, responsible_name: null })
        if (withSto) Object.assign(r, { sto_status: 'not_started', sto_user_id: null, sto_name: null })
      }
      Object.assign(window.__fakeDb.dc_requests.find(r => r.id === 'd1'), {
        responsible_user_id: 'u-eng', responsible_name: 'Инженерова Ирина Игоревна', responsible_contact_id: null, responsible: null })
      // swapped: d1 — на учётной записи «Имя Отчество Фамилия», d2, d4, d5 — на контакте того же человека с фамилии.
      if (swappedName) {
        for (const r of window.__fakeDb.dc_requests) {
          if (r.id === 'd1') Object.assign(r, { responsible_user_id: 'u-otiz', responsible_name: 'Олег Олегович Отизов' })
          else if (r.responsible_contact_id) r.responsible = { ...r.responsible, full_name: 'Отизов Олег Олегович' }
        }
      }
      window.__fakeTouch('dc_requests')
      window.__navigate('/stand/none')
    }, [sto, swapped])
    // Переход не мгновенный: пока прежняя таблица в документе, ожидание ниже нашло бы её, а не смонтированную заново.
    await page.locator('.dcr-table').waitFor({ state: 'detached', timeout: 60000 })
    await page.evaluate(() => window.__navigate('/dc-requests'))
    await page.locator('.dcr-table td.ui-rownum').first().waitFor({ timeout: 60000 })
  }

  it('/dc-requests: ответственный заявки — из настройки; прежний контакт — с пометкой; назначение пишет пользователя и ФИО', async () => {
    const { page, errors, close } = await open('route=/dc-requests&dcStats=1&shell=1')
    try {
      await withResponsibleColumns(page)
      assert.match(await rowOf(page, 'd1').locator('.dcr-resp-line').innerText(), /Инженерова И\.\s*И\./)
      const d2 = rowOf(page, 'd2')
      assert.match(await d2.locator('.dcr-resp-line').innerText(), /Юристов Ю\. Ю\./)
      await d2.locator('.dcr-req-resp-fdrop .fdrop-trigger').click()
      assert.deepEqual(await pickerOptions(page),
        ['Не назначен', 'Инженерова Ирина Игоревна', 'Отизов Олег Олегович', 'Юристов Ю. Ю. · из «Сотрудников»'])
      await page.locator('.fdrop-panel .fdrop-option', { hasText: 'Отизов' }).click()
      await page.waitForFunction(() => window.__fakeDb.dc_requests.find(x => x.id === 'd2').responsible_user_id === 'u-otiz')
      const saved = await page.evaluate(() => {
        const r = window.__fakeDb.dc_requests.find(x => x.id === 'd2')
        return [r.responsible_user_id, r.responsible_name, r.responsible_contact_id]
      })
      assert.deepEqual(saved, ['u-otiz', 'Отизов Олег Олегович', null], 'контакта с таким ФИО нет — прежний снят')
      assert.match(await d2.locator('.dcr-resp-line').innerText(), /Отизов О\.\s*О\./)
      const audit = await page.evaluate(() => window.__fakeDb.dc_request_audit_log
        .filter(e => e.dc_request_id === 'd2').map(e => e.description))
      assert.deepEqual(audit, ['Ответственный: Юристов Ю. Ю. → Отизов Олег Олегович'])

      // «Не назначен» снимает и пользователя, и контакт.
      await rowOf(page, 'd1').locator('.dcr-req-resp-fdrop .fdrop-trigger').click()
      await page.locator('.fdrop-panel .fdrop-option', { hasText: 'Не назначен' }).click()
      await page.waitForFunction(() => window.__fakeDb.dc_requests.find(x => x.id === 'd1').responsible_user_id === null)
      assert.deepEqual(await page.evaluate(() => {
        const r = window.__fakeDb.dc_requests.find(x => x.id === 'd1')
        return [r.responsible_name, r.responsible_contact_id]
      }), [null, null])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('/dc-requests: фильтр по ответственному — пользователи и прежние контакты; сохранённый выбор прежних id не прячет заявки', async () => {
    const { page, errors, close } = await open('route=/dc-requests&dcStats=1&shell=1', {
      init: {
        fn: (key) => { try { sessionStorage.setItem(key, JSON.stringify({ tab: 'all', responsibles: ['c-1'] })) } catch { /* нет */ } },
        arg: DC_VIEW_KEY,
      },
    })
    try {
      await page.locator('.dcr-table td.ui-rownum').first().waitFor({ timeout: 120000 })
      await withResponsibleColumns(page)
      assert.deepEqual((await visibleIds(page)).sort(), ['d1', 'd2', 'd3', 'd4', 'd5'], 'id контакта из прежнего вида не применяется')
      // Фильтр — в заголовке столбца «Объект» (24.12.2026), «Не назначен» — первым.
      await page.locator('.dcr-table thead th', { hasText: 'Объект' }).locator('.fdrop-trigger').click()
      assert.deepEqual((await page.locator('.fdrop-panel .fdrop-option').allTextContents()).map(s => s.trim()),
        ['Не назначен (1)', 'Инженерова Ирина Игоревна (1)', 'Юристов Ю. Ю. (3)'])
      await page.locator('.fdrop-panel .fdrop-option', { hasText: 'Инженерова' }).click()
      await page.keyboard.press('Escape')
      assert.deepEqual(await visibleIds(page), ['d1'])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('/dc-requests: порядок слов в ФИО учётной записи другой — человек один раз и в фильтре, и в выборе строки', async () => {
    const lists = { ...LISTS, dc_request_responsible: [LISTS.dc_request_responsible[0],
      { ...LISTS.dc_request_responsible[1], display_name: 'Олег Олегович Отизов' }] }
    const { page, errors, close } = await open('route=/dc-requests&dcStats=1&shell=1', { lists })
    try {
      await withResponsibleColumns(page, { swapped: true })
      await rowOf(page, 'd2').locator('.dcr-req-resp-fdrop .fdrop-trigger').click()
      assert.deepEqual(await pickerOptions(page), ['Не назначен', 'Инженерова Ирина Игоревна', 'Олег Олегович Отизов'])
      await page.keyboard.press('Escape')
      for (const id of ['d1', 'd2']) assert.match(await rowOf(page, id).locator('.dcr-resp-line').innerText(), /Отизов О\.\s*О\./)
      await page.locator('.dcr-table thead th', { hasText: 'Объект' }).locator('.fdrop-trigger').click()
      assert.deepEqual(await pickerOptions(page), ['Не назначен (1)', 'Отизов Олег Олегович (4)'])
      await page.locator('.fdrop-panel .fdrop-option', { hasText: 'Отизов' }).click()
      await page.keyboard.press('Escape')
      assert.deepEqual((await visibleIds(page)).sort(), ['d1', 'd2', 'd4', 'd5'])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('/dc-requests: ОКС и СТО — список из настройки, а не по роли; ушедший из списка виден с пометкой', async () => {
    const { page, errors, close } = await open('route=/dc-requests&dcStats=1&dcSubmission=1&dcSubResp=1&asRole=udorojanie&asUser=ud-1&shell=1')
    try {
      await page.locator('.dcr-table td.ui-rownum').first().waitFor({ timeout: 120000 })
      await rowOf(page, 'd1').locator('.dcr-resp-fdrop .fdrop-trigger').first().click()
      assert.deepEqual((await page.locator('.fdrop-panel .fdrop-option .dcr-resp-option').allTextContents()),
        ['Не назначен', 'Анисимова Мария Сергеевна'], 'Удорожаев в отделе, но не в настройке')
      await page.keyboard.press('Escape')
      await rowOf(page, 'd2').locator('.dcr-resp-fdrop .fdrop-trigger').first().click()
      assert.deepEqual((await page.locator('.fdrop-panel .fdrop-option .dcr-resp-option').allTextContents()),
        ['Не назначен', 'Анисимова Мария Сергеевна', 'Удорожаев Иван Петрович · не в отделе'])
      await page.keyboard.press('Escape')
      assert.deepEqual(errors, [])
    } finally { await close() }

    const sto = await open('route=/dc-requests&dcStats=1&shell=1')
    try {
      await withResponsibleColumns(sto.page, { sto: true })
      const cell = rowOf(sto.page, 'd1').locator('.dcr-sub-resp .dcr-resp-fdrop .fdrop-trigger')
      await cell.click()
      assert.deepEqual((await sto.page.locator('.fdrop-panel .fdrop-option .dcr-resp-option').allTextContents()),
        ['Не назначен', 'Сметова Светлана Сергеевна'])
      await sto.page.locator('.fdrop-panel .fdrop-option', { hasText: 'Сметова' }).click()
      await sto.page.waitForFunction(() => window.__fakeDb.dc_requests.find(x => x.id === 'd1').sto_user_id === 'sto-1')
      assert.deepEqual(sto.errors, [])
    } finally { await sto.close() }
  })

  it('/dc-requests: без функции в базе — прежнее правило (ответственный заявки — «Инженер ОСП» по ФИО среди пользователей)', async () => {
    const { page, errors, close } = await open('route=/dc-requests&dcStats=1&shell=1', { lists: null })
    try {
      await page.locator('.dcr-table td.ui-rownum').first().waitFor({ timeout: 120000 })
      await page.evaluate(() => {
        const fdb = window.__fakeDb
        fdb.contacts = [...(fdb.contacts || []), { id: 'c-eng', full_name: 'Инженерова  Ирина Игоревна', position: 'Инженер ОСП' },
          { id: 'c-other', full_name: 'Отизов Олег Олегович', position: 'Экономист' }]
        fdb.employee_directory.push(
          { user_id: 'u-eng', display_name: 'Инженерова Ирина Игоревна', full_name: 'Инженерова Ирина Игоревна', email: 'e@example.invalid', role: 'engineer' },
          { user_id: 'u-otiz', display_name: 'Отизов Олег Олегович', full_name: 'Отизов Олег Олегович', email: 'o@example.invalid', role: 'otiz' })
        window.__fakeTouch('contacts')
        window.__fakeTouch('employee_directory')
      })
      await withResponsibleColumns(page)
      await rowOf(page, 'd3').locator('.dcr-req-resp-fdrop .fdrop-trigger').click()
      assert.deepEqual(await pickerOptions(page), ['Не назначен', 'Инженерова Ирина Игоревна'])
      await page.locator('.fdrop-panel .fdrop-option', { hasText: 'Инженерова' }).click()
      await page.waitForFunction(() => window.__fakeDb.dc_requests.find(x => x.id === 'd3').responsible_user_id === 'u-eng')
      assert.equal(await page.evaluate(() => window.__fakeDb.dc_requests.find(x => x.id === 'd3').responsible_contact_id), 'c-eng',
        'контакт с тем же ФИО записан вместе с пользователем — для прежней страницы и отчётов')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})

