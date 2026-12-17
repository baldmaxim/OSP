// Права по направлениям тендеров (хотфикс 17.12.2026): в «Правах доступа» — четыре галочки «Просмотр» (tenders_dept_*),
// роль видит только отмеченные направления. Правила без браузера: ключи разделов, разрешённые направления, выбор в реестре и
// ?dept= по разрешённым, запрос по разрешённым, отбор строк смежных экранов. Реестр, хаб, карточка и «Права доступа» — стенд
// tests/tender/ui (ниже, этап интерфейса).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import {
  NO_EDIT_SECTIONS, ROLES, SECTIONS, TENDER_DEPT_SECTIONS, VIEW_ONLY_SECTIONS, hasSectionPermission,
} from '../../src/contexts/roleConstants.js'
import {
  DEPTS_STORAGE_KEY, allDeptsSelected, allowedTenderDepts, defaultDepts, deptFromParam, deptsQueryFilter, deptsTitle,
  keepTenderDeptItems, loadDepts, materialsTendersAllowed, mergeSavedDepts, normalizeDepts, saveDepts, tenderInDepts, tenderOpenAllowed,
  toggleDept, withDeptsFilter,
} from '../../src/utils/tenderDeptSelection.js'
import { DEPARTMENT_KEYS } from '../../src/utils/tenderMove.js'

const memoryStorage = (init = {}) => {
  const data = new Map(Object.entries(init))
  return { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), data }
}
// canView роли: просмотр только перечисленных разделов.
const viewer = (...sections) => (section) => sections.includes(section)
const GO = ['warranty']
const ALL = [...DEPARTMENT_KEYS]

describe('Разделы прав направлений тендеров', () => {
  it('четыре ключа сразу после «Тендеров», с понятными подписями; правки у них нет, но предпросмотр роли их показывает', () => {
    const keys = Object.keys(SECTIONS)
    const at = keys.indexOf('tenders')
    assert.deepEqual(keys.slice(at + 1, at + 5),
      ['tenders_dept_construction', 'tenders_dept_warranty', 'tenders_dept_joint', 'tenders_dept_other'])
    assert.equal(SECTIONS.tenders_dept_construction, 'Тендеры: ОС (основное строительство)')
    assert.equal(SECTIONS.tenders_dept_warranty, 'Тендеры: ГО (гарантийный отдел)')
    assert.equal(SECTIONS.tenders_dept_joint, 'Тендеры: совместные')
    assert.equal(SECTIONS.tenders_dept_other, 'Тендеры: прочее')
    assert.deepEqual(Object.keys(TENDER_DEPT_SECTIONS), DEPARTMENT_KEYS)
    assert.deepEqual([...NO_EDIT_SECTIONS].sort(), Object.values(TENDER_DEPT_SECTIONS).sort())
    // Не VIEW_ONLY_SECTIONS: тот скрывает раздел в «Просмотре от имени роли».
    for (const s of NO_EDIT_SECTIONS) assert.ok(!VIEW_ONLY_SECTIONS.has(s), s)
  })

  it('hasSectionPermission: администратор видит все, роль — по галочкам, предпросмотр показывает то же, что роль', () => {
    const perms = { tenders: { can_view: true, can_edit: false }, tenders_dept_warranty: { can_view: true, can_edit: false } }
    const role = { role: 'go_dept', permissions: perms, isSuperAdmin: false, previewActive: false }
    const preview = { ...role, previewActive: true }
    for (const ctx of [role, preview]) {
      assert.equal(hasSectionPermission(ctx, 'tenders_dept_warranty', 'view'), true)
      assert.equal(hasSectionPermission(ctx, 'tenders_dept_construction', 'view'), false)
    }
    const admin = { role: ROLES.ADMIN, permissions: {}, isSuperAdmin: false, previewActive: false }
    for (const key of Object.values(TENDER_DEPT_SECTIONS)) assert.equal(hasSectionPermission(admin, key, 'view'), true, key)
  })
})

describe('Разрешённые направления', () => {
  it('по галочкам роли, в порядке справочника; администратор — все; нет галочек — пусто', () => {
    assert.deepEqual(allowedTenderDepts(() => true), ALL)
    assert.deepEqual(allowedTenderDepts(viewer('tenders_dept_warranty')), GO)
    assert.deepEqual(allowedTenderDepts(viewer('tenders_dept_other', 'tenders_dept_construction')), ['construction', 'other'])
    assert.deepEqual(allowedTenderDepts(viewer('tenders', 'tenders_materials')), [], 'право «Тендеры» без направлений — ничего не открывает')
  })
})

describe('Выбор направлений по разрешённым', () => {
  it('нормализация: запрещённые отбрасываются; пусто — ОС, если она разрешена, иначе все разрешённые; без разрешённых — пусто', () => {
    assert.deepEqual(normalizeDepts(['construction', 'warranty'], GO), ['warranty'])
    assert.deepEqual(normalizeDepts(['construction'], GO), GO, 'сохранён только запрещённый ОС — берём разрешённое')
    assert.deepEqual(normalizeDepts([], GO), GO)
    assert.deepEqual(normalizeDepts(['warranty'], ['construction', 'joint']), ['construction'], 'ОС разрешена — по умолчанию она')
    assert.deepEqual(normalizeDepts(['x'], ['warranty', 'joint']), ['warranty', 'joint'], 'без ОС — все разрешённые')
    assert.deepEqual(normalizeDepts(['construction'], []), [])
    assert.deepEqual(defaultDepts([]), [])
    assert.deepEqual(defaultDepts(ALL), ['construction'])
    // Без второго параметра — как прежде.
    assert.deepEqual(normalizeDepts([]), ['construction'])
    assert.deepEqual(normalizeDepts(['other', 'x', 'warranty']), ['warranty', 'other'])
  })

  it('сохранённый выбор сужается до разрешённых, запрещённые не сохраняются', () => {
    const storage = memoryStorage({ [DEPTS_STORAGE_KEY]: '["construction","warranty","other"]' })
    assert.deepEqual(loadDepts(storage, GO), GO)
    assert.deepEqual(loadDepts(storage, ['warranty', 'other']), ['warranty', 'other'])
    assert.deepEqual(loadDepts(storage, ALL), ['construction', 'warranty', 'other'])
    assert.deepEqual(loadDepts(memoryStorage({ [DEPTS_STORAGE_KEY]: '{битое' }), GO), GO)
    assert.deepEqual(loadDepts(memoryStorage(), GO), GO, 'первый вход роли без ОС')
    saveDepts(['construction', 'warranty', 'joint'], storage, ['warranty', 'joint'])
    assert.equal(storage.getItem(DEPTS_STORAGE_KEY), '["warranty","joint"]')
    saveDepts(['construction'], storage, [])
    assert.equal(storage.getItem(DEPTS_STORAGE_KEY), '["warranty","joint"]', 'без разрешённых направлений выбор не перезаписывается')
  })

  it('галочки в пределах разрешённых: чужое не выбирается; повтор по единственному — все разрешённые', () => {
    const two = ['warranty', 'joint']
    assert.deepEqual(toggleDept(['warranty'], 'construction', two), ['warranty'], 'запрещённое направление не выбирается')
    assert.deepEqual(toggleDept(['warranty'], 'joint', two), ['warranty', 'joint'])
    assert.deepEqual(toggleDept(['warranty', 'joint'], 'warranty', two), ['joint'])
    assert.deepEqual(toggleDept(['warranty'], 'warranty', two), ['warranty', 'joint'], 'все разрешённые, не все четыре')
    assert.deepEqual(toggleDept(['warranty'], 'warranty', GO), GO)
    assert.deepEqual(toggleDept(['construction'], 'warranty'), ['construction', 'warranty'], 'без ограничения — как прежде')
    assert.equal(allDeptsSelected(['warranty', 'joint'], two), true)
    assert.equal(allDeptsSelected(['warranty'], two), false)
    assert.equal(allDeptsSelected(['warranty'], []), false, 'нет разрешённых — «все» не выбраны')
    assert.equal(allDeptsSelected(['construction', 'warranty', 'joint', 'other']), true)
  })

  it('?dept=: запрещённое направление отбрасывается — реестр берёт сохранённый выбор', () => {
    assert.deepEqual(deptFromParam('warranty', GO), ['warranty'])
    assert.equal(deptFromParam('construction', GO), null)
    assert.equal(deptFromParam('materials', GO), null)
    assert.deepEqual(deptFromParam('other'), ['other'], 'без ограничения — как прежде')
  })

  it('заголовок: одно разрешённое направление — прежний заголовок его страницы', () => {
    assert.equal(deptsTitle(loadDepts(memoryStorage(), GO)), 'Тендеры — Гарантийный отдел')
    assert.equal(deptsTitle(['warranty', 'joint']), 'Тендеры — ГО, Совместные', 'два разрешённых из четырёх — не «все направления»')
  })

  it('запрос: только разрешённые; с ОС — пустое направление (старые записи), без ОС — eq-список', () => {
    assert.deepEqual(deptsQueryFilter(['construction', 'warranty'], GO), { in: ['warranty'] }, 'запрещённая ОС в запрос не попадает')
    assert.deepEqual(deptsQueryFilter(['warranty'], GO), { in: ['warranty'] })
    assert.deepEqual(deptsQueryFilter(['construction', 'joint'], ['construction', 'joint']),
      { or: 'department.is.null,department.eq.construction,department.eq.joint' })
    assert.deepEqual(deptsQueryFilter(['construction'], []), { in: [] }, 'нет разрешённых — пустой отбор, страница тендеры не запрашивает')
  })

  it('строки: направление пустое — ОС; в разрешённых или нет', () => {
    assert.equal(tenderInDepts({ department: 'warranty' }, GO), true)
    assert.equal(tenderInDepts({ department: 'joint' }, GO), false)
    assert.equal(tenderInDepts({ department: null }, GO), false, 'пустое направление — ОС, роли ГО она не видна')
    assert.equal(tenderInDepts({ department: '' }, ['construction']), true)
  })

  it('выбор в браузере при сохранении: скрытые от роли направления остаются в сохранённом наборе «Проверки КП»', () => {
    assert.deepEqual(mergeSavedDepts(['construction', 'warranty'], ['warranty', 'joint'], ['warranty', 'joint']), ['construction', 'warranty', 'joint'])
    assert.deepEqual(mergeSavedDepts(null, ['joint'], ['warranty', 'joint']), ['joint'])
    assert.deepEqual(mergeSavedDepts(['x', 'other'], [], ['warranty', 'joint']), ['other'], 'неизвестные ключи не сохраняются')
    assert.deepEqual(mergeSavedDepts(['construction', 'warranty'], ['warranty'], ALL), ['warranty'], 'все видимы — как прежде')
  })

  it('живые ВОР EstiMat в колокольчике: пункты тендеров неразрешённых направлений отбрасываются, ошибка и неизвестный тендер — тоже', async () => {
    const items = [{ tenderId: 't-go' }, { tenderId: 't-os' }, { tenderId: 't-null' }, { tenderId: 't-gone' }, { tenderId: 't-go', slot: 2 }]
    const rows = [{ id: 't-go', department: 'warranty' }, { id: 't-os', department: 'construction' }, { id: 't-null', department: null }]
    const seen = []
    const load = async (ids) => { seen.push(ids); return rows }
    assert.deepEqual((await keepTenderDeptItems(items, GO, load)).map((i) => i.tenderId), ['t-go', 't-go'])
    assert.deepEqual((await keepTenderDeptItems(items, ['construction'], load)).map((i) => i.tenderId), ['t-os', 't-null'], 'пустое направление — ОС')
    assert.deepEqual(seen[0], ['t-go', 't-os', 't-null', 't-gone'], 'один запрос по уникальным тендерам')
    assert.deepEqual(await keepTenderDeptItems(items, [], load), [], 'нет разрешённых — не запрашиваем')
    assert.equal(seen.length, 2)
    assert.deepEqual(await keepTenderDeptItems(items, GO, async () => { throw new Error('сеть') }), [], 'ошибка — пунктов нет')
    assert.deepEqual(await keepTenderDeptItems([], GO, load), [])
  })

  it('карточка и тендеры на материалы: основной — по направлению; на материалы — право «Тендеры на материалы» или ОС', () => {
    assert.equal(tenderOpenAllowed({ department: 'warranty', tender_type: 'main' }, viewer(), GO), true)
    assert.equal(tenderOpenAllowed({ department: 'construction', tender_type: 'main' }, viewer(), GO), false)
    assert.equal(tenderOpenAllowed({ department: null }, viewer(), ['construction']), true, 'пустое направление — ОС')
    assert.equal(tenderOpenAllowed({ department: 'construction', tender_type: 'materials' }, viewer(), GO), false)
    assert.equal(tenderOpenAllowed({ department: 'construction', tender_type: 'materials' }, viewer('tenders_materials'), GO), true)
    assert.equal(tenderOpenAllowed({ department: 'construction', tender_type: 'materials' }, viewer(), ['construction']), true)
    assert.equal(materialsTendersAllowed(viewer(), GO), false)
    assert.equal(materialsTendersAllowed(viewer('tenders_materials'), []), true)
  })

  it('запрос к tenders у смежных экранов и уведомлений: открыты все четыре — без отбора; иначе только разрешённые', () => {
    const calls = []
    const query = { or: (v) => { calls.push(['or', v]); return query }, in: (c, v) => { calls.push(['in', c, v]); return query } }
    assert.equal(withDeptsFilter(query, ALL), query)
    assert.deepEqual(calls, [])
    withDeptsFilter(query, GO)
    withDeptsFilter(query, ['construction', 'joint'])
    assert.deepEqual(calls, [
      ['in', 'department', ['warranty']],
      ['or', 'department.is.null,department.eq.construction,department.eq.joint'],
    ])
  })
})

// ── Интерфейс: стенд tests/tender/ui, роль без администратора (?asRole=…&noView=…) ───────────────────────────────────────
// tendersDept=mixed: направления строк по кругу ОС, ГО, совместные, прочее (tender-1 — ОС, tender-2 — ГО, tender-3 — совместные,
// tender-4 — прочее; стенд добавляет и свои тендеры ГО — № 291 и 301, поэтому ожидания считаются по данным стенда).
const launch = browserLaunchOptions()
const MIXED = 'tendersDept=mixed&tenders=12&items=20&cps=2&latency=0'
const ALL_DEPT_SECTIONS = ['tenders_dept_construction', 'tenders_dept_warranty', 'tenders_dept_joint', 'tenders_dept_other']
// Роль, которой отмечены только перечисленные направления; без особых прав «ВОРы и РД» и «Тендеры на материалы» (extra — какие оставить).
const only = (depts = [], extra = []) => `asRole=go_dept&noView=${[
  ...ALL_DEPT_SECTIONS.filter((s) => !depts.includes(s.replace('tenders_dept_', ''))),
  ...['vors', 'tenders_materials'].filter((s) => !extra.includes(s)),
].join(',')}`

describe('Права по направлениям: реестр, хаб и карточка', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 900000 }, () => {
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

  // Запросы стенда пишутся до загрузки страницы: что именно ушло на «сервер» (таблица, действие, условия).
  async function open(query, { init, viewport = { width: 1600, height: 1000 } } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', (d) => d.accept().catch(() => {}))
    await page.addInitScript(() => {
      window.__queries = []
      window.__fakeHold = ({ table, op, cols, filters }) => { window.__queries.push({ table, op, cols, filters: JSON.parse(JSON.stringify(filters || [])) }); return {} }
    })
    if (init) await page.addInitScript(init)
    await page.goto(`${stand.url}?${query}`)
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  const queries = (page) => page.evaluate(() => window.__queries)
  // «Проверка КП»: вкладка «Все» — КП всех этапов (на «Новых» тендеров других направлений могло бы просто не быть).
  const openAllStages = async (page) => {
    await page.locator('.kprv-stage[data-stage="all"]').click()
    await page.locator('.kprv-stage[data-stage="all"][aria-selected="true"]').waitFor()
  }
  const tenderSelects = async (page) => (await queries(page)).filter((q) => q.table === 'tenders' && q.op === 'select')
  const waitRows = (page) => page.locator('table.tenders-registry > tbody > tr').first().waitFor({ timeout: 120000 })
  const numbers = async (page) => (await page.locator('table.tenders-registry > tbody > tr .tp-num-value').allInnerTexts()).map(Number)
  const numbersOf = (page, depts) => page.evaluate((keys) => window.__fakeDb.tenders
    .filter((t) => (t.tender_type || 'main') === 'main' && !t.deleted_at && keys.includes(t.department || 'construction'))
    .map((t) => t.public_tender_number).sort((a, b) => a - b), depts)
  const title = (page) => page.locator('.page-header-tenders h2').innerText()
  const mentionsOnly = (list, allowedKeys) => list.every((q) => {
    const text = JSON.stringify(q.filters)
    return ['construction', 'warranty', 'joint', 'other'].filter((k) => !allowedKeys.includes(k)).every((k) => !text.includes(k))
  })

  it('роль только с ГО: в реестре строки ГО, переключателя и меток нет, заголовок прежнего раздела; запрос и счётчики — только ГО', async () => {
    // В браузере остался выбор прежнего входа — с запрещёнными направлениями.
    const { page, errors, close } = await open(`route=/tenders/construction&${MIXED}&${only(['warranty'])}`, {
      init: () => localStorage.setItem('tenders:depts', JSON.stringify(['construction', 'joint'])),
    })
    try {
      await waitRows(page)
      assert.equal(await title(page), 'Тендеры — Гарантийный отдел')
      assert.deepEqual([...await numbers(page)].sort((a, b) => a - b), await numbersOf(page, ['warranty']))
      assert.equal(await page.locator('.tp-depts').count(), 0, 'одно направление — переключателя нет')
      assert.equal(await page.locator('.tp-dept-badge').count(), 0)
      await page.waitForTimeout(500)
      const selects = await tenderSelects(page)
      assert.ok(selects.length > 0)
      assert.ok(mentionsOnly(selects, ['warranty']), `в запросах тендеров только ГО: ${JSON.stringify(selects)}`)
      assert.ok(!JSON.stringify(selects).includes('is.null'), 'пустое направление (ОС) не запрашивается')
      // Переключателя нет — выбор не запоминается: прежний выбор в этом браузере (например, администратора) не затирается.
      assert.deepEqual(JSON.parse(await page.evaluate(() => localStorage.getItem('tenders:depts'))), ['construction', 'joint'], 'сохранённый выбор не перезаписан')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('форма нового тендера у роли с одним направлением: поля «Направление» нет; создаётся тендер ГО', async () => {
    const { page, errors, close } = await open(`route=/tenders/construction&${MIXED}&${only(['warranty'])}`)
    try {
      await waitRows(page)
      await page.getByRole('button', { name: '+ Добавить тендер' }).click()
      await page.locator('form').first().waitFor()
      assert.equal(await page.locator('select[name="new_department"]').count(), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('старый адрес /tenders/joint у роли без совместных: запрещённое направление отбрасывается, виден только ГО', async () => {
    const { page, errors, close } = await open(`route=/tenders/joint&${MIXED}&${only(['warranty'])}`)
    try {
      await waitRows(page)
      assert.equal(await title(page), 'Тендеры — Гарантийный отдел')
      assert.deepEqual([...await numbers(page)].sort((a, b) => a - b), await numbersOf(page, ['warranty']))
      assert.ok(mentionsOnly(await tenderSelects(page), ['warranty']))
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('два разрешённых направления: галочки и «Все» только по ним, счётчики запрашиваются только по ним; в форме два направления', async () => {
    const { page, errors, close } = await open(`route=/tenders/construction&${MIXED}&${only(['warranty', 'joint'])}`)
    try {
      await waitRows(page)
      const chips = await page.locator('.tp-depts label.tp-dept-chip').evaluateAll((els) => els.map((e) => e.dataset.dept))
      assert.deepEqual(chips, ['warranty', 'joint'])
      assert.equal(await page.locator('.tp-dept-all').count(), 1)
      // Первый вход роли без ОС — все её направления.
      assert.deepEqual([...await numbers(page)].sort((a, b) => a - b), await numbersOf(page, ['warranty', 'joint']))
      assert.equal(await title(page), 'Тендеры — ГО, Совместные')
      await page.locator('.tp-dept-chip[data-dept="joint"]').click()
      await page.waitForFunction(() => document.querySelectorAll('.tp-dept-badge').length === 0)
      assert.equal(await title(page), 'Тендеры — Гарантийный отдел')
      await page.waitForTimeout(500)
      assert.ok(mentionsOnly(await tenderSelects(page), ['warranty', 'joint']))
      await page.getByRole('button', { name: '+ Добавить тендер' }).click()
      const options = await page.locator('select[name="new_department"] option').allInnerTexts()
      assert.deepEqual(options, ['Гарантийный отдел', 'Совместные тендеры'])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('роль без отмеченных направлений: сообщение вместо реестра, тендеры не запрашиваются', async () => {
    const { page, errors, close } = await open(`route=/tenders/construction&${MIXED}&${only()}`)
    try {
      await page.getByText('Нет доступа к тендерам', { exact: true }).waitFor({ timeout: 60000 })
      assert.equal(await page.locator('table.tenders-registry').count(), 0)
      assert.match(await page.locator('body').innerText(), /не открыто ни одно направление тендеров/)
      await page.waitForTimeout(500)
      assert.deepEqual((await queries(page)).filter((q) => q.table === 'tenders'), [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('хаб: у роли только с ГО счётчики и строки разделов без чужих направлений; запросы тендеров — только ГО', async () => {
    const { page, errors, close } = await open(`route=/tenders&${MIXED}&${only(['warranty'])}`)
    try {
      await page.locator('.thp .sh-link-banner').waitFor({ timeout: 60000 })
      await page.waitForFunction(() => document.querySelector('.thp [data-counter="bannerInWork"]'), null, { timeout: 30000 }).catch(() => {})
      await page.waitForTimeout(800)
      const rows = await page.locator('.thp .sh-link-list__title').allInnerTexts()
      assert.deepEqual(rows, ['Проверка КП'], 'у роли без ОС нет планов затрат, ВОРов и материалов')
      const hint = await page.locator('.thp [data-counter="bannerInWork"]').getAttribute('title').catch(() => null)
      if (hint) assert.doesNotMatch(hint, /ОС|Совместные|Прочее/)
      const selects = await tenderSelects(page)
      assert.ok(selects.length > 0, 'счётчик ГО запрошен')
      assert.ok(mentionsOnly(selects, ['warranty']), `чужие направления не запрашивались: ${JSON.stringify(selects)}`)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('карточка: тендер ОС у роли только с ГО — отказ без запросов данных; тендер ГО открывается', async () => {
    const denied = await open(`route=/tenders/tender-1&deptGate=1&${MIXED}&${only(['warranty'])}`)
    try {
      await denied.page.getByText('Нет доступа к тендерам этого направления').waitFor({ timeout: 60000 })
      await denied.page.waitForTimeout(500)
      const tables = [...new Set((await queries(denied.page)).map((q) => q.table))]
      assert.deepEqual(tables.filter((t) => t !== 'tenders'), [], `карточка не запрашивала данные: ${tables}`)
      assert.equal(await denied.page.locator('.tender-detail-page').count(), 0)
      assert.deepEqual(denied.errors, [])
    } finally { await denied.close() }
    const ok = await open(`route=/tenders/tender-2&deptGate=1&${MIXED}&${only(['warranty'])}`)
    try {
      await ok.page.locator('.tender-detail-page').first().waitFor({ timeout: 120000 })
      assert.equal(await ok.page.getByText('Нет доступа к тендерам этого направления').count(), 0)
      assert.deepEqual(ok.errors, [])
    } finally { await ok.close() }
  })

  it('хаб: ГО с особыми правами «ВОРы и РД» и «Тендеры на материалы» — строки этих разделов есть, планов затрат (ОС) нет', async () => {
    const { page, errors, close } = await open(`route=/tenders&${MIXED}&${only(['warranty'], ['vors', 'tenders_materials'])}`)
    try {
      await page.locator('.thp .sh-link-banner').waitFor({ timeout: 60000 })
      await page.waitForTimeout(800)
      assert.deepEqual(await page.locator('.thp .sh-link-list__title').allInnerTexts(), ['ВОРы и РД', 'Тендеры на материалы', 'Проверка КП'])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('карточка тендера ОС у роли с ГО и правом «ВОРы и РД»: сокращённая страница ВОР и РД, полной карточки нет', async () => {
    const { page, errors, close } = await open(`route=/tenders/tender-1&deptGate=1&${MIXED}&${only(['warranty'], ['vors'])}`)
    try {
      await page.getByText('Полная карточка тендера недоступна вашей роли').waitFor({ timeout: 60000 })
      assert.equal(await page.locator('.tender-detail-page').count(), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Проверка КП»: у роли только с ГО — КП тендеров ГО, галочек направлений нет, запрос отбирает направление на сервере', async () => {
    const { page, errors, close } = await open(`route=/kp-review&kpReview=1&latency=10&${only(['warranty'])}`)
    try {
      await page.locator('.kprv-table, .kprv-empty').first().waitFor({ timeout: 60000 })
      await page.waitForFunction(() => !document.querySelector('.kprv-stage-count.is-wait'))
      await openAllStages(page)
      const groups = await page.locator('.kprv-table tbody tr[data-tender]').evaluateAll((trs) => trs.map((tr) => tr.dataset.tender))
      assert.deepEqual(groups, ['kt-2'], 'остался единственный тендер ГО')
      assert.equal(await page.locator('.kprv-depts').count(), 0, 'одно направление — без галочек')
      const requests = (await queries(page)).filter((q) => q.table === 'tender_proposal_files' && q.op === 'select')
      assert.ok(requests.length > 0)
      for (const q of requests) {
        assert.ok(q.filters.some((f) => f.col === 'tenders.department' && f.op === 'in' && f.val.join() === 'warranty'), JSON.stringify(q.filters))
      }
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Проверка КП»: у роли с ГО и совместными — галочки только этих направлений; без направлений — сообщение, запросов нет', async () => {
    const two = await open(`route=/kp-review&kpReview=1&latency=10&${only(['warranty', 'joint'])}`)
    try {
      await two.page.locator('.kprv-table').waitFor({ timeout: 60000 })
      await two.page.waitForFunction(() => !document.querySelector('.kprv-stage-count.is-wait'))
      assert.deepEqual(await two.page.locator('.kprv-dept-chip').evaluateAll((els) => els.map((e) => e.title)), ['Гарантийный отдел', 'Совместные тендеры'])
      await openAllStages(two.page)
      const groups = await two.page.locator('.kprv-table tbody tr[data-tender]').evaluateAll((trs) => trs.map((tr) => tr.dataset.tender).sort())
      assert.deepEqual(groups, ['kt-2', 'kt-3'])
      assert.deepEqual(two.errors, [])
    } finally { await two.close() }
    const none = await open(`route=/kp-review&kpReview=1&latency=10&${only()}`)
    try {
      await none.page.getByText('Нет доступа к тендерам', { exact: true }).waitFor({ timeout: 60000 })
      await none.page.waitForTimeout(500)
      assert.deepEqual((await queries(none.page)).filter((q) => q.table === 'tender_proposal_files' || q.table === 'tenders'), [])
      assert.deepEqual(none.errors, [])
    } finally { await none.close() }
  })

  it('«Планы затрат» без ОС: сообщение вместо таблицы, тендеры не запрашиваются', async () => {
    const { page, errors, close } = await open(`route=/cost-plans&${MIXED}&${only(['warranty', 'joint'])}`)
    try {
      await page.getByText('Нет доступа к планам затрат', { exact: true }).waitFor({ timeout: 60000 })
      await page.waitForTimeout(500)
      assert.deepEqual((await queries(page)).filter((q) => q.table === 'tenders'), [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«ВОРы и РД»: без права «ВОРы и РД» — только открытые направления (ОС / совместные); с правом — оба, как раньше', async () => {
    const joint = await open(`route=/vors&${MIXED}&${only(['joint', 'warranty'])}`)
    try {
      await joint.page.locator('.page-header-vors').waitFor({ timeout: 60000 })
      await joint.page.waitForTimeout(800)
      assert.equal(await joint.page.locator('.vor-scope-switch').count(), 0, 'видно одно направление — переключателя нет')
      const filters = JSON.stringify((await tenderSelects(joint.page)).map((q) => q.filters))
      assert.ok(filters.includes('joint') && !filters.includes('construction') && !filters.includes('is.null'), filters)
      assert.deepEqual(joint.errors, [])
    } finally { await joint.close() }
    const withRight = await open(`route=/vors&${MIXED}&${only(['warranty'], ['vors'])}`)
    try {
      await withRight.page.locator('.vor-scope-switch').waitFor({ timeout: 60000 })
      assert.deepEqual(await withRight.page.locator('.vor-scope-btn').allInnerTexts(), ['Основное строительство', 'Совместные тендеры'])
      assert.deepEqual(withRight.errors, [])
    } finally { await withRight.close() }
    const none = await open(`route=/vors&${MIXED}&${only(['warranty'])}`)
    try {
      await none.page.getByText('Нет доступа к ВОРам и РД', { exact: true }).waitFor({ timeout: 60000 })
      assert.deepEqual((await queries(none.page)).filter((q) => q.table === 'tenders'), [])
      assert.deepEqual(none.errors, [])
    } finally { await none.close() }
  })

  it('колокольчик: уведомления о тендерах и проверке КП запрашиваются только по направлениям роли; без направлений — не запрашиваются', async () => {
    const go = await open(`route=/notifications&latency=0&${only(['warranty'])}`)
    try {
      await go.page.waitForFunction(() => window.__queries.some((q) => q.table === 'tenders'), null, { timeout: 60000 })
      await go.page.waitForTimeout(500)
      const tendersQ = await tenderSelects(go.page)
      assert.ok(tendersQ.length > 0 && tendersQ.every((q) => q.filters.some((f) => f.col === 'department' && f.op === 'in' && f.val.join() === 'warranty')), JSON.stringify(tendersQ))
      const kpQ = (await queries(go.page)).filter((q) => q.table === 'tender_proposal_files')
      assert.ok(kpQ.every((q) => q.filters.some((f) => f.col === 'tenders.department' && f.op === 'in' && f.val.join() === 'warranty')), JSON.stringify(kpQ))
      assert.deepEqual(go.errors, [])
    } finally { await go.close() }
    const none = await open(`route=/notifications&latency=0&${only()}`)
    try {
      await none.page.waitForTimeout(2500)
      assert.deepEqual((await queries(none.page)).filter((q) => q.table === 'tenders' || q.table === 'tender_proposal_files'), [])
      assert.deepEqual(none.errors, [])
    } finally { await none.close() }
  })

  it('выбор в браузере не затирается суженным: «Просмотр от имени роли» и роль с одним направлением ничего не пишут; при галочках — скрытые ключи остаются', async () => {
    // Реестр: предпросмотр роли с двумя направлениями.
    const preview = await open(`route=/tenders/construction&${MIXED}&${only(['warranty', 'joint'])}&rolePreview=1`, {
      init: () => localStorage.setItem('tenders:depts', JSON.stringify(['construction', 'other'])),
    })
    try {
      await waitRows(preview.page)
      await preview.page.locator('.tp-dept-chip[data-dept="joint"]').click()
      // Первый вход роли без ОС — оба направления (метки в строках); снятие совместных оставляет одно — меток нет.
      await preview.page.waitForFunction(() => document.querySelectorAll('.tp-dept-badge').length === 0)
      assert.deepEqual(JSON.parse(await preview.page.evaluate(() => localStorage.getItem('tenders:depts'))), ['construction', 'other'])
      assert.deepEqual(preview.errors, [])
    } finally { await preview.close() }
    // «Проверка КП»: при галочках запрещённый ключ остаётся в сохранённом наборе; в предпросмотре набор не меняется.
    const kp = await open(`route=/kp-review&kpReview=1&latency=10&${only(['warranty', 'joint'])}`, {
      init: () => localStorage.setItem('kpReview:depts', JSON.stringify(['construction', 'warranty'])),
    })
    try {
      await kp.page.locator('.kprv-table').waitFor({ timeout: 60000 })
      await kp.page.locator('.kprv-dept-chip[title="Совместные тендеры"]').click()
      await kp.page.waitForFunction(() => JSON.parse(localStorage.getItem('kpReview:depts')).includes('joint'))
      assert.deepEqual(JSON.parse(await kp.page.evaluate(() => localStorage.getItem('kpReview:depts'))).sort(), ['construction', 'joint', 'warranty'])
      assert.deepEqual(kp.errors, [])
    } finally { await kp.close() }
    const kpPreview = await open(`route=/kp-review&kpReview=1&latency=10&${only(['warranty', 'joint'])}&rolePreview=1`, {
      init: () => localStorage.setItem('kpReview:depts', JSON.stringify(['construction', 'warranty'])),
    })
    try {
      await kpPreview.page.locator('.kprv-table').waitFor({ timeout: 60000 })
      await kpPreview.page.locator('.kprv-dept-chip[title="Совместные тендеры"]').click()
      await kpPreview.page.waitForTimeout(400)
      assert.deepEqual(JSON.parse(await kpPreview.page.evaluate(() => localStorage.getItem('kpReview:depts'))), ['construction', 'warranty'])
    } finally { await kpPreview.close() }
    // «ВОРы и РД»: переключатель с правом «ВОРы и РД» — пишет вне предпросмотра, в предпросмотре — нет.
    for (const [extra, expected] of [['', 'joint'], ['&rolePreview=1', 'construction']]) {
      const vors = await open(`route=/vors&${MIXED}&${only(['warranty'], ['vors'])}${extra}`, {
        init: () => localStorage.setItem('vors:scope', 'construction'),
      })
      try {
        await vors.page.locator('.vor-scope-switch').waitFor({ timeout: 60000 })
        await vors.page.getByRole('tab', { name: 'Совместные тендеры' }).click()
        await vors.page.waitForTimeout(400)
        assert.equal(await vors.page.evaluate(() => localStorage.getItem('vors:scope')), expected, extra || 'без предпросмотра')
        assert.deepEqual(vors.errors, [])
      } finally { await vors.close() }
    }
  })

  it('форма правки чужого тендера (?edit=): сначала только направление и тип, полные данные тендера не читаются', async () => {
    const { page, errors, close } = await open(`route=/tenders/construction&${MIXED}&${only(['warranty'])}&deptGate=1`)
    try {
      await waitRows(page)
      await page.evaluate(() => { window.__queries.length = 0 })
      await page.evaluate(() => window.__navigate('/tenders/construction?edit=tender-1'))
      await page.getByText('Нет доступа к тендерам этого направления').waitFor({ timeout: 60000 })
      const byId = (await queries(page)).filter((q) => q.table === 'tenders' && q.op === 'select'
        && q.filters.some((f) => f.col === 'id' && f.op === 'eq' && f.val === 'tender-1'))
      assert.ok(byId.length > 0)
      // Полный select реестра (со связями объекта, победителей и ответственных) для чужого тендера не выполнялся.
      assert.ok(byId.every((q) => q.cols === 'id, department, tender_type'), JSON.stringify(byId.map((q) => q.cols)))
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('форма правки чужого тендера (?edit=) не открывается: переход в карточку, где отказ', async () => {
    const { page, errors, close } = await open(`route=/tenders/construction&${MIXED}&${only(['warranty'])}&deptGate=1`)
    try {
      await waitRows(page)
      await page.evaluate(() => window.__navigate('/tenders/construction?edit=tender-1'))
      await page.getByText('Нет доступа к тендерам этого направления').waitFor({ timeout: 60000 })
      assert.equal(await page.locator('.modal-content, .tender-form').count(), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
