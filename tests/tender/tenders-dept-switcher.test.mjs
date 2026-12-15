// Направления тендеров переключателем в /tenders/construction (решение владельца 08.12.2026): в хабе /tenders нет
// карточек ГО, совместных и прочих — в шапке реестра «Все» и галочки ОС · ГО · Совместные · Прочее, любые сочетания,
// как в «Проверке КП». Выбор и фильтры переживают обновление страницы; при первом входе — только ОС. Старые адреса
// /tenders/warranty|joint|other (и ?edit=<id> из карточки) ведут в реестр с выбором этого направления. Статусы,
// чек-лист запуска, примечания руководителю строительства и столбцы этапов — по направлению строки.
// Помощники — без браузера; реестр — стенд tests/tender/ui (tendersDept=mixed: направления строк по кругу ОС, ГО,
// совместные, прочее — у tender-1 ОС, у tender-2 ГО, у tender-3 совместные, у tender-4 прочее; стенд добавляет и свои
// тендеры ГО — № 291 и 301, поэтому ожидания считаются по данным стенда).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import {
  DEPTS_STORAGE_KEY, allDeptsSelected, deptFromParam, deptsColumns, deptsQueryFilter, deptsStatuses, deptsTitle, legacyDeptTarget,
  loadDepts, normalizeDepts, readWithLegacy, statusesForDepts, tabForDepts, toggleDept,
} from '../../src/utils/tenderDeptSelection.js'
import { rowInRegistry } from '../../src/utils/tenderMove.js'

const launch = browserLaunchOptions()

const memoryStorage = (init = {}) => {
  const data = new Map(Object.entries(init))
  return { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)) }
}

describe('Выбор направлений реестра: правила без браузера', () => {
  it('пусто, битое, неизвестное — только ОС; порядок — как в справочнике, без повторов', () => {
    assert.deepEqual(normalizeDepts([]), ['construction'])
    assert.deepEqual(normalizeDepts(null), ['construction'])
    assert.deepEqual(normalizeDepts(['other', 'x', 'warranty', 'other']), ['warranty', 'other'])
    assert.deepEqual(loadDepts(memoryStorage()), ['construction'], 'первый вход — только ОС')
    assert.deepEqual(loadDepts(memoryStorage({ [DEPTS_STORAGE_KEY]: '{битое' })), ['construction'])
    assert.deepEqual(loadDepts(memoryStorage({ [DEPTS_STORAGE_KEY]: '["joint","construction"]' })), ['construction', 'joint'])
  })

  it('галочки: любые сочетания, повтор по единственному выбранному — все четыре', () => {
    assert.deepEqual(toggleDept(['construction'], 'warranty'), ['construction', 'warranty'])
    assert.deepEqual(toggleDept(['construction', 'warranty'], 'construction'), ['warranty'])
    assert.deepEqual(toggleDept(['warranty'], 'warranty'), ['construction', 'warranty', 'joint', 'other'])
    assert.equal(allDeptsSelected(['construction', 'warranty', 'joint', 'other']), true)
    assert.equal(allDeptsSelected(['construction', 'warranty', 'joint']), false)
  })

  it('заголовок, адрес старого раздела, ?dept=', () => {
    assert.equal(deptsTitle(['construction']), 'Тендеры — Основное строительство')
    assert.equal(deptsTitle(['other']), 'Тендеры — Прочее')
    assert.equal(deptsTitle(['construction', 'warranty']), 'Тендеры — ОС, ГО')
    assert.equal(deptsTitle(['construction', 'warranty', 'joint', 'other']), 'Тендеры — все направления')
    assert.equal(legacyDeptTarget('warranty', '?edit=t-5'), '/tenders/construction?edit=t-5&dept=warranty')
    assert.equal(legacyDeptTarget('joint'), '/tenders/construction?dept=joint')
    assert.deepEqual(deptFromParam('other'), ['other'])
    assert.equal(deptFromParam('materials'), null)
  })

  it('запрос: с ОС — пустое направление (старые записи) через .or() с eq/is, без ОС — .in()', () => {
    assert.deepEqual(deptsQueryFilter(['construction']), { or: 'department.is.null,department.eq.construction' })
    assert.deepEqual(deptsQueryFilter(['warranty', 'construction']),
      { or: 'department.is.null,department.eq.construction,department.eq.warranty' })
    assert.deepEqual(deptsQueryFilter(['joint', 'other']), { in: ['joint', 'other'] })
    // Онлайн-событие: строка в реестре, если её направление выбрано.
    assert.equal(rowInRegistry({ tender_type: 'main', department: 'joint' }, { tenderType: 'main', departments: ['construction', 'joint'] }), true)
    assert.equal(rowInRegistry({ tender_type: 'main', department: null }, { tenderType: 'main', departments: ['construction'] }), true)
    assert.equal(rowInRegistry({ tender_type: 'main', department: 'other' }, { tenderType: 'main', departments: ['construction'] }), false)
    assert.equal(rowInRegistry({ tender_type: 'main', department: 'warranty' }, { tenderType: 'main', department: 'warranty' }), true, 'прежний вызов')
  })

  it('статусы вкладок и фильтра — объединение; сохранённые приводятся к выбранным направлениям', () => {
    assert.ok(!deptsStatuses(['construction']).includes('Заявка на тендер'))
    assert.equal(deptsStatuses(['construction', 'warranty'])[0], 'Заявка на тендер')
    assert.equal(tabForDepts('Заявка на тендер', ['construction']), 'Подготовка ВОР')
    assert.equal(tabForDepts('Заявка на тендер', ['construction', 'other']), 'Заявка на тендер')
    assert.equal(tabForDepts('deleted', ['warranty']), 'deleted')
    assert.equal(tabForDepts('template', ['warranty']), 'template')
    assert.deepEqual(statusesForDepts(['Заявка на тендер', 'Подготовка ВОР', 'Завершен'], ['construction']), ['Подготовка ВОР', 'Завершен'])
    const same = ['Подготовка ВОР']
    assert.equal(statusesForDepts(same, ['warranty']), same, 'не изменился — тот же массив (без лишней перерисовки)')
  })

  it('столбцы и сохранённые фильтры: ключ реестра, при первом входе — прежний ключ ОС', () => {
    assert.deepEqual(deptsColumns(['warranty', 'other']), { vor: false, construction: false })
    assert.deepEqual(deptsColumns(['joint']), { vor: true, construction: false })
    assert.deepEqual(deptsColumns(['construction', 'other']), { vor: true, construction: true })
    const s = memoryStorage({ 'tenders-filters:main:construction': '{"searchQuery":"фасад"}' })
    assert.equal(readWithLegacy('tenders-filters:main:registry', 'tenders-filters:main:construction', s), '{"searchQuery":"фасад"}')
    s.setItem('tenders-filters:main:registry', '{"searchQuery":"кровля"}')
    assert.equal(readWithLegacy('tenders-filters:main:registry', 'tenders-filters:main:construction', s), '{"searchQuery":"кровля"}')
  })
})

describe('Тендеры: направления переключателем в реестре', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  const MIXED = 'tendersDept=mixed&tenders=12&items=20&cps=2&latency=0'
  const REG = `route=/tenders/construction&${MIXED}`

  async function open(query = REG, { wait = 'registry', viewport = { width: 1600, height: 1000 }, context: ctx = null } = {}) {
    const context = ctx || await browser.newContext({ locale: 'ru-RU', viewport })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', (d) => d.accept().catch(() => {}))
    await page.goto(`${stand.url}?${query}`)
    if (wait === 'registry') await page.locator('table.tenders-registry > tbody > tr').first().waitFor({ timeout: 120000 })
    return { page, context, errors, close: () => context.close().catch(() => {}) }
  }

  const chip = (page, key) => page.locator(`.tp-depts label.tp-dept-chip[data-dept="${key}"]`)
  const chipOn = async (page, key) => (await chip(page, key).getAttribute('class')).split(' ').includes('is-on')
  const selected = async (page) => {
    const out = []
    for (const key of ['construction', 'warranty', 'joint', 'other']) if (await chipOn(page, key)) out.push(key)
    return out
  }
  const title = (page) => page.locator('.page-header-tenders h2').innerText()
  const numbers = async (page) => (await page.locator('table.tenders-registry > tbody > tr .tp-num-value').allInnerTexts()).map(Number)
  // Живые основные тендеры стенда по направлениям: { construction: [№…], warranty: […], … }.
  const byDept = (page) => page.evaluate(() => {
    const out = { construction: [], warranty: [], joint: [], other: [] }
    for (const t of window.__fakeDb.tenders) {
      if ((t.tender_type || 'main') !== 'main' || t.deleted_at) continue
      out[t.department || 'construction']?.push(t.public_tender_number)
    }
    return out
  })
  const expected = async (page, keys) => {
    const all = await byDept(page)
    return keys.flatMap((k) => all[k]).sort((a, b) => a - b)
  }
  const sorted = (list) => [...list].sort((a, b) => a - b)
  // Дождаться, пока в таблице окажутся ровно тендеры этих направлений.
  const waitDepts = async (page, keys) => {
    const want = (await expected(page, keys)).join(',')
    await page.waitForFunction((w) => [...document.querySelectorAll('table.tenders-registry > tbody > tr .tp-num-value')]
      .map((el) => Number(el.textContent)).sort((a, b) => a - b).join(',') === w, want, { timeout: 20000 })
  }
  const heads = async (page) => (await page.locator('table.tenders-registry > thead th').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
  const rowOf = (page, n) => page.locator('table.tenders-registry > tbody > tr', { has: page.locator('.tp-num-value', { hasText: new RegExp(`^${n}$`) }) }).first()

  it('первый вход — только ОС; галочки сочетаются, «Все» — четыре; выбор и поиск переживают обновление', async () => {
    const { page, errors, close } = await open()
    try {
      assert.deepEqual(await selected(page), ['construction'], 'при первом входе — только ОС')
      assert.equal(await title(page), 'Тендеры — Основное строительство')
      assert.deepEqual(sorted(await numbers(page)), await expected(page, ['construction']), 'в списке только ОС')
      assert.equal(await page.locator('.tp-dept-badge').count(), 0, 'одно направление — без меток в строках')
      assert.equal(await page.locator('.tp-dept-all').getAttribute('aria-pressed'), 'false')
      // Счётчики галочек — живые тендеры направления (у невыбранных — запрос после загрузки), у «Все» — сумма.
      const all = await byDept(page)
      for (const key of ['construction', 'warranty', 'joint', 'other']) {
        await chip(page, key).locator('.tp-dept-chip-count', { hasText: new RegExp(`^${all[key].length}$`) }).waitFor({ timeout: 10000 })
      }
      const total = Object.values(all).reduce((a, l) => a + l.length, 0)
      await page.locator('.tp-dept-all .tp-dept-chip-count', { hasText: new RegExp(`^${total}$`) }).waitFor({ timeout: 10000 })

      await chip(page, 'warranty').click()
      await waitDepts(page, ['construction', 'warranty'])
      assert.deepEqual(await selected(page), ['construction', 'warranty'])
      assert.equal(await title(page), 'Тендеры — ОС, ГО')
      const both = (await expected(page, ['construction', 'warranty'])).length
      assert.equal(await page.locator('table.tenders-registry > tbody .tp-dept-badge').count(), both, 'несколько направлений — метка в каждой строке')
      assert.equal(await rowOf(page, 199).locator('.tp-dept-badge').innerText(), 'ГО')
      assert.equal(JSON.parse(await page.evaluate((k) => localStorage.getItem(k), DEPTS_STORAGE_KEY)).join(','), 'construction,warranty')

      // Повтор по единственному выбранному направлению (10.12.2026) — выбраны все.
      await chip(page, 'construction').click()
      await waitDepts(page, ['warranty'])
      await chip(page, 'warranty').click()
      await waitDepts(page, ['construction', 'warranty', 'joint', 'other'])
      assert.deepEqual(await selected(page), ['construction', 'warranty', 'joint', 'other'])
      assert.equal(await page.locator('.tp-dept-all').getAttribute('aria-pressed'), 'true')
      assert.equal(await title(page), 'Тендеры — все направления')

      // Повтор по «Все» снимает выбор: галочек нет, под шапкой пусто; галочка — только её направление.
      await page.locator('.tp-dept-all').click()
      await page.waitForTimeout(300)
      assert.deepEqual(await selected(page), [])
      assert.equal(await page.locator('.tp-dept-all').getAttribute('aria-pressed'), 'false')
      assert.equal(await page.locator('table.tenders-registry').count(), 0, 'реестр скрыт')
      await chip(page, 'joint').click()
      await waitDepts(page, ['joint'])
      await page.locator('.tp-dept-all').click()
      await waitDepts(page, ['construction', 'warranty', 'joint', 'other'])

      // Поиск и выбор — после обновления страницы те же.
      await chip(page, 'joint').click()
      await chip(page, 'other').click()
      await waitDepts(page, ['construction', 'warranty'])
      await page.locator('input.tp-search').fill('фасад')
      await page.waitForTimeout(300)
      const shown = await numbers(page)
      await page.reload()
      await page.locator('table.tenders-registry > tbody > tr').first().waitFor({ timeout: 120000 })
      assert.deepEqual(await selected(page), ['construction', 'warranty'])
      assert.equal(await page.locator('input.tp-search').inputValue(), 'фасад')
      assert.deepEqual(await numbers(page), shown)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('вкладка статуса и фильтры «Статус» / «Объект» при нескольких направлениях переживают обновление', async () => {
    const { page, errors, close } = await open()
    try {
      const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('tenders-filters:main:registry') || '{}'))
      const reload = async () => {
        await page.reload()
        await page.locator('table.tenders-registry > tbody > tr').first().waitFor({ timeout: 120000 })
      }
      await chip(page, 'warranty').click()
      await waitDepts(page, ['construction', 'warranty'])

      // Вкладка статуса, у которой есть тендеры.
      await page.locator('.tender-tab-status-toggle').click()
      const tab = page.locator('.tender-tab-status', { has: page.locator('.tender-tab-count') }).first()
      const status = (await tab.evaluate((el) => el.firstChild.textContent)).trim()
      await tab.click()
      await page.waitForFunction((s) => document.querySelector('.tender-tab-status.active')?.firstChild.textContent.trim() === s, status)
      const inTab = sorted(await numbers(page))
      assert.ok(inTab.length > 0, `во вкладке «${status}» есть тендеры`)
      await reload()
      assert.deepEqual(await selected(page), ['construction', 'warranty'], 'выбор направлений — прежний')
      assert.equal((await saved()).activeTab, status)
      assert.equal(await page.locator('.tender-tab-status-toggle.active').count(), 1, 'вкладка статуса осталась выбранной')
      assert.deepEqual(sorted(await numbers(page)), inTab)

      // «Все тендеры» + фильтр «Статус» (тот же статус) и «Объект» (объект тендера этой вкладки).
      const target = await page.evaluate((nums) => {
        const t = window.__fakeDb.tenders.find((x) => nums.includes(x.public_tender_number) && x.object_id && x.objects?.name)
        return { id: t.object_id, name: t.objects.name }
      }, inTab)
      const want = await page.evaluate(({ nums, id }) => window.__fakeDb.tenders
        .filter((x) => nums.includes(x.public_tender_number) && x.object_id === id)
        .map((x) => x.public_tender_number).sort((a, b) => a - b), { nums: inTab, id: target.id })
      await page.locator('.tender-tab', { hasText: 'Все тендеры' }).first().click()
      const pick = async (label, text) => {
        await page.locator('.tender-filter-item', { hasText: label }).locator('.fdrop-trigger').click()
        await page.locator('.fdrop-panel .fdrop-option-multi')
          .filter({ has: page.locator('.fdrop-option-text', { hasText: new RegExp(`^${esc(text)}( · .*)?$`) }) })
          .first().click()
        await page.keyboard.press('Escape')
      }
      await pick('Статус:', status)
      await pick('Объект:', target.name)
      await page.waitForFunction((w) => [...document.querySelectorAll('table.tenders-registry > tbody > tr .tp-num-value')]
        .map((el) => Number(el.textContent)).sort((a, b) => a - b).join(',') === w, want.join(','), { timeout: 10000 })
      await reload()
      assert.deepEqual(await selected(page), ['construction', 'warranty'])
      const after = await saved()
      assert.equal(after.activeTab, 'all')
      assert.deepEqual(after.statusFilter, [status], 'фильтр статусов не сброшен')
      assert.deepEqual(after.objectFilter, [target.id], 'фильтр объектов не сброшен')
      assert.equal(await page.locator('.tender-filter-item .fdrop.is-active').count(), 2, 'оба фильтра видны включёнными')
      assert.deepEqual(sorted(await numbers(page)), want)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('столбцы этапов — по выбранным направлениям, у строк без этапа «—»; рабочий стиль у ГО и совместных', async () => {
    const { page, errors, close } = await open()
    try {
      await chip(page, 'warranty').click()
      await waitDepts(page, ['construction', 'warranty'])
      let h = await heads(page)
      for (const col of ['ВОРы и РД', 'План затрат', 'Тендер на материалы']) assert.ok(h.some((x) => x.includes(col)), `${col}: ${h.join(' | ')}`)
      // ГО-строка: «—» в ВОР, плане затрат и тендере на материалы; проверки РД нет.
      const go = rowOf(page, 199)
      assert.equal(await go.locator('td .ui-empty[title$="нет у этого направления"]').count(), 3)
      assert.equal(await go.locator('.tender-rd-check').count(), 0)
      assert.equal(await rowOf(page, 200).locator('.tender-rd-check').count(), 1, 'у ОС — проверка РД')

      // Только ГО: без столбцов этапов, плотный рабочий стиль (раньше ГО был в прежнем виде).
      await chip(page, 'construction').click()
      await waitDepts(page, ['warranty'])
      h = await heads(page)
      for (const col of ['ВОРы и РД', 'План затрат', 'Тендер на материалы']) assert.ok(!h.some((x) => x.includes(col)), `${col}: ${h.join(' | ')}`)
      let root = (await page.locator('.tenders-page').getAttribute('class')).split(' ')
      for (const cls of ['ui-work', 'tp-dense', 'tp-dept-other']) assert.ok(root.includes(cls), `${cls} в «${root.join(' ')}»`)
      assert.equal(await title(page), 'Тендеры — Гарантийный отдел')

      // Только совместные: «ВОРы и РД» есть, плана затрат и материалов нет.
      await chip(page, 'joint').click()
      await chip(page, 'warranty').click()
      await waitDepts(page, ['joint'])
      h = await heads(page)
      assert.ok(h.some((x) => x.includes('ВОРы и РД')) && !h.some((x) => x.includes('План затрат')), h.join(' | '))
      root = (await page.locator('.tenders-page').getAttribute('class')).split(' ')
      assert.ok(root.includes('tp-dept-vor') && !root.includes('tp-dept-other'), root.join(' '))
      // Ширины столбцов (UI_GUIDELINES «Таблицы»): в окне 1280 реестр совместных без прокрутки.
      await page.setViewportSize({ width: 1280, height: 900 })
      await page.waitForTimeout(200)
      const fit = await page.locator('.table-container').evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }))
      assert.ok(fit.scroll <= fit.client + 1, `таблица шире окна: ${fit.scroll} > ${fit.client}`)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('статусы и чек-лист запуска — по направлению строки', async () => {
    const { page, errors, close } = await open()
    try {
      await chip(page, 'warranty').click()
      await waitDepts(page, ['construction', 'warranty'])
      const options = async (n) => {
        await rowOf(page, n).locator('.status-dropdown-trigger').first().click()
        const menu = page.locator('.status-dropdown-menu-portal')
        await menu.waitFor({ timeout: 5000 })
        const list = (await menu.getByRole('option').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
        return { list, menu }
      }
      let { list, menu } = await options(200)
      assert.ok(!list.includes('Заявка на тендер'), `ОС: ${list.join(' | ')}`)
      await page.keyboard.press('Escape')
      await menu.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
      ;({ list, menu } = await options(199))
      assert.ok(list.includes('Заявка на тендер'), `ГО: ${list.join(' | ')}`)
      // ГО: «Идет тендерная процедура» — сразу, без чек-листа.
      await menu.getByRole('option', { name: 'Идет тендерная процедура', exact: true }).click()
      await page.waitForFunction(() => window.__fakeDb.tenders.find((t) => t.id === 'tender-2').status === 'Идет тендерная процедура', null, { timeout: 10000 })
      assert.equal(await page.locator('.modal.tlc-modal').count(), 0, 'у ГО чек-листа нет')
      // ОС: то же — через чек-лист, статус прежний, пока окно открыто.
      ;({ menu } = await options(200))
      await menu.getByRole('option', { name: 'Идет тендерная процедура', exact: true }).click()
      await page.locator('.modal.tlc-modal').waitFor({ timeout: 10000 })
      assert.notEqual(await page.evaluate(() => window.__fakeDb.tenders.find((t) => t.id === 'tender-1').status), 'Идет тендерная процедура')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('старый адрес /tenders/warranty?edit=<id> — выбор только ГО и форма правки этого тендера', async () => {
    const { page, errors, close } = await open(`route=${encodeURIComponent('/tenders/warranty?edit=tender-6')}&${MIXED}`, { wait: 'none' })
    try {
      const form = page.locator('.modal form')
      await form.waitFor({ timeout: 120000 })
      assert.match(await form.locator('textarea[name="work_description"]').inputValue(), /\S/)
      assert.equal(await form.locator('select#tender-move-dept').inputValue(), 'warranty', 'раздел формы — ГО (по тендеру)')
      assert.ok((await form.locator('select[name="status"] option').allInnerTexts()).includes('Заявка на тендер'), 'статусы ГО')
      assert.deepEqual(await selected(page), ['warranty'])
      assert.equal(JSON.parse(await page.evaluate((k) => localStorage.getItem(k), DEPTS_STORAGE_KEY)).join(','), 'warranty', 'выбор сохранён')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('форма правки из карточки (?edit=) открывает тендер другого направления с его правилами; выбор не меняется', async () => {
    const { page, errors, close } = await open()
    try {
      await page.evaluate(() => window.__navigate('/tenders/construction?edit=tender-4'))
      const form = page.locator('.modal form')
      await form.waitFor({ timeout: 10000 })
      // «Прочее»: объект — вписанное название, а не список объектов ОС.
      assert.equal(await form.locator('input[name="object_name_input"]').count(), 1)
      assert.equal(await form.locator('select#tender-move-dept').inputValue(), 'other')
      assert.deepEqual(await selected(page), ['construction'], 'выбор в реестре прежний')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('новый тендер: поле «Направление» (по умолчанию ОС), от него объект и начальный статус', async () => {
    const { page, errors, close } = await open()
    try {
      await page.getByRole('button', { name: '+ Добавить тендер' }).click()
      const form = page.locator('.modal form')
      await form.waitFor({ timeout: 10000 })
      const dept = form.locator('select#tender-new-dept')
      assert.equal(await dept.inputValue(), 'construction')
      await dept.selectOption('other')
      await form.locator('input[name="object_name_input"]').fill('Склад, ремонт кровли')
      await form.locator('textarea[name="work_description"]').fill('Ремонт кровли склада')
      await form.locator('button[type="submit"]').click()
      await page.waitForFunction(() => window.__fakeDb.tenders.some((t) => t.work_description === 'Ремонт кровли склада'), null, { timeout: 10000 })
      const created = await page.evaluate(() => window.__fakeDb.tenders.find((t) => t.work_description === 'Ремонт кровли склада'))
      assert.equal(created.department, 'other')
      assert.equal(created.status, 'Заявка на тендер', 'начальный статус «Прочего»')
      assert.equal(created.custom_object_name, 'Склад, ремонт кровли')
      assert.ok(!(await page.evaluate(() => window.__fakeDb.tenders.some((t) => t.tender_type === 'materials' && t.work_description === 'Ремонт кровли склада'))),
        'тендер на материалы — только у ОС')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('руководитель строительства: примечания — только у строк ОС (для чтения), у совместных — нет', async () => {
    const CM = 'asRole=construction_manager&scope=obj-1&asName=Рукстроев Р. Р.'
    const { page, errors, close } = await open(`${REG}&${CM}`)
    try {
      await chip(page, 'joint').click()
      await page.locator('table.tenders-registry > tbody .tp-dept-badge--joint').first().waitFor({ timeout: 20000 })
      await rowOf(page, 200).locator('.expand-toggle').click()
      let expanded = page.locator('.expanded-cp-row')
      await expanded.waitFor({ timeout: 10000 })
      assert.match(await expanded.locator('.tender-notes-block').innerText(), /Примечание по тендеру/)
      assert.equal(await expanded.getByRole('button', { name: 'Редактировать примечание' }).count(), 0, 'только чтение')
      await rowOf(page, 198).locator('.expand-toggle').click()
      expanded = page.locator('.expanded-cp-row')
      await expanded.waitFor({ timeout: 10000 })
      await page.waitForTimeout(300)
      assert.equal(await expanded.locator('.tender-notes-block').count(), 0, 'совместные — примечаний не видно')
      assert.equal(await expanded.locator('th.tc-col-notes').count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('хаб /tenders — столбец слева: «Тендеры» сверху, под ним разделы одного размера; без цветов, кроме предупреждений; без ГО, совместных, прочих и описаний', async () => {
    const { page, errors, close } = await open(`route=/tenders&${MIXED}`, { wait: 'none' })
    try {
      const main = page.locator('.tenders-home .thm-main')
      await main.waitFor({ timeout: 120000 })
      assert.equal(await main.locator('.thm-main-title').innerText(), 'Тендеры')
      assert.equal(await main.getAttribute('href'), '/tenders/construction')
      assert.match(await main.getAttribute('title'), /переключателем/, 'где теперь ГО и прочие — в подсказке')
      assert.deepEqual(await page.locator('.tenders-home .thm-tile-title').allInnerTexts(),
        ['ВОРы и РД', 'Тендеры на материалы', 'Планы затрат', 'Проверка КП'])
      // 14.12.2026 (владелец): без цветов — ни тонов разделов, ни цветных значков; цвет только у предупреждений.
      const grey = (rgb) => { const [r, g, b] = rgb.match(/\d+/g).map(Number); return Math.max(r, g, b) - Math.min(r, g, b) <= 40 }
      assert.equal(await page.locator('.tenders-home [class*="thm-tone"]').count(), 0, 'тонов нет')
      const icons = await page.locator('.tenders-home .thm-tile-icon, .tenders-home .thm-main-icon').evaluateAll((els) => els.map((e) => {
        const cs = getComputedStyle(e)
        return `${cs.color}|${cs.backgroundColor}`
      }))
      assert.equal(icons.length, 5)
      assert.equal(new Set(icons).size, 1, `значки одного вида: ${[...new Set(icons)].join(' ; ')}`)
      assert.ok(icons[0].split('|').every(grey), `значки серые: ${icons[0]}`)
      // Плитки, «Тендеры» и кнопка «Перейти» — серые: фон и рамка без оттенка, одного вида; полосы тона сверху нет.
      const looks = await page.locator('.tenders-home .thm-tile, .tenders-home .thm-main').evaluateAll((els) => els.map((e) => {
        const cs = getComputedStyle(e)
        return { look: `${cs.backgroundColor}|${cs.borderTopColor}`, bg: cs.backgroundColor, image: cs.backgroundImage, border: cs.borderTopColor, shadow: cs.boxShadow }
      }))
      assert.equal(new Set(looks.map((l) => l.look)).size, 1, `плитки одного вида: ${[...new Set(looks.map((l) => l.look))].join(' ; ')}`)
      assert.ok(looks.every((l) => grey(l.bg) && grey(l.border)), `без цветной заливки и рамки: ${looks.map((l) => l.look).join(' ; ')}`)
      assert.ok(looks.every((l) => !/inset/.test(l.shadow)), 'без полосы тона сверху')
      assert.ok(looks.every((l) => l.image === 'none'), `без розовой подложки-градиента: ${looks.map((l) => l.image).join(' ; ')}`)
      const go = await main.locator('.thm-main-go').evaluate((e) => { const cs = getComputedStyle(e); return [cs.backgroundColor, cs.borderTopColor, cs.color] })
      assert.ok(go.every(grey), `«Перейти» — без цвета: ${go.join(' ; ')}`)
      // Цвета предупреждений («ожидание КП», «на проверке») — прежние, оранжевые (на стенде они нулевые — проверяем как ненулевые).
      const warn = await page.locator('.tenders-home .thm-count.is-warn').evaluateAll((els) => els.map((e) => {
        e.classList.remove('is-zero')
        return getComputedStyle(e).backgroundColor
      }))
      assert.equal(warn.length, 2)
      assert.ok(warn.every((c) => c === 'rgba(217, 119, 6, 0.12)'), `предупреждения — оранжевые: ${warn.join(' ; ')}`)
      assert.equal(await page.locator('.tenders-home p, .tenders-home small').count(), 0, 'без описаний')
      // Один столбец у левого края, не шире 30rem: сверху «Тендеры», под ними разделы друг под другом, одного размера.
      const box = (sel) => page.locator(sel).evaluate((e) => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, bottom: r.bottom, width: r.width, height: r.height } })
      const [hub, mainBox, grid] = await Promise.all(['.tenders-home', '.tenders-home .thm-main', '.tenders-home .thm-grid'].map(box))
      assert.ok(Math.abs(mainBox.left - hub.left) < 1 && Math.abs(grid.left - hub.left) < 1, 'столбец — у левого края')
      assert.ok(mainBox.bottom <= grid.top + 1, `«Тендеры» — над разделами: ${mainBox.bottom} / ${grid.top}`)
      assert.ok(Math.abs(mainBox.width - grid.width) < 1 && mainBox.width <= 30 * 16 + 1, `одна ширина, не больше 30rem: ${mainBox.width} / ${grid.width}`)
      assert.ok(mainBox.height < 240, `«Тендеры» — небольшая карточка: ${mainBox.width}×${mainBox.height}`)
      const tiles = await page.locator('.tenders-home .thm-tile').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { top: r.top, left: r.left, width: r.width, height: r.height } }))
      assert.ok(tiles.every((t, i) => i === 0 || t.top > tiles[i - 1].top), `разделы — друг под другом: ${tiles.map((t) => t.top).join(', ')}`)
      assert.equal(new Set(tiles.map((t) => `${Math.round(t.width)}×${Math.round(t.height)}`)).size, 1,
        `разделы одного размера: ${tiles.map((t) => `${t.width}×${t.height}`).join(', ')}`)
      for (const gone of ['warranty', 'joint', 'other']) {
        assert.equal(await page.locator(`.tenders-home a[href$="/tenders/${gone}"]`).count(), 0, `${gone} — ссылки-карточки нет`)
      }
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('телефон 390px: переключатель переносится, ничего не выходит за экран', async () => {
    const { page, errors, close } = await open(REG, { wait: 'none', viewport: { width: 390, height: 844 } })
    try {
      await page.locator('.tp-depts').waitFor({ timeout: 120000 })
      await page.locator('.tp-dept-all').click()
      await page.locator('.tp-mrow, .tp-mobile-list li').first().waitFor({ timeout: 20000 }).catch(() => {})
      const over = await page.evaluate(() => [...document.querySelectorAll('.tp-depts, .tp-depts *')]
        .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1).map((el) => el.className))
      assert.deepEqual(over, [])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })
})
