// Одноимённые компании и связь договора с заявками (25.12.2026): правила — tests/contracts/counterparty-identity.test.mjs.
//   • «Заявки на ДС»: в фильтре и в строке у одноимённых — ИНН, выбранная в форме компания подписана ИНН;
//   • карточка контрагента: одноимённая без ИНН не заводится, с другим ИНН — по вопросу;
//   • договор: контрагента сменили — ДС и заявки с прежним меняются вместе с ним по вопросу, отказались — остаются.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()

describe('Одноимённые компании и контрагент договора', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  // prepare(db) — правка «базы» стенда до первого чтения страницей: страница открывается переходом внутри приложения.
  const open = async (query, ready, prepare = null) => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width: 1600, height: 1000 } })
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    const errors = []
    const dialogs = []
    let accept = true
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('dialog', (d) => { dialogs.push(d.message()); (accept ? d.accept() : d.dismiss()).catch(() => {}) })
    await page.goto(`${stand.url}?${query}&latency=0`, { timeout: 200000 })
    await page.locator(ready).first().waitFor({ timeout: 200000 })
    if (prepare) {
      await page.evaluate(prepare)
      const route = new URLSearchParams(query).get('route')
      await page.evaluate(() => window.__navigate('/'))
      await page.evaluate((r) => window.__navigate(r), route)
      await page.locator(ready).first().waitFor({ timeout: 30000 })
    }
    return { page, errors, dialogs, answer: (v) => { accept = v }, close: () => context.close().catch(() => {}) }
  }
  const rowsOf = (page, table) => page.evaluate((t) => window.__fakeDb[t] || [], table)

  it('«Заявки на ДС»: одноимённые в фильтре, в строках и в форме — с ИНН', async () => {
    const { page, errors, close } = await open('route=/dc-requests&dcStats=1&dcHeads=1', '.dcr-table td.ui-rownum', () => {
      const db = window.__fakeDb
      const [a, b] = db.dc_requests
      const link = (r, id) => { r.counterparty_id = id; r.counterparties = db.counterparties.find((c) => c.id === id) }
      link(a, 'cp-m1')
      link(b, 'cp-m2')
    })
    try {
      const filter = page.locator('.dcr-filter-drop', { hasText: 'Все контрагенты' })
      await filter.locator('.fdrop-trigger').click()
      const options = (await page.locator('.fdrop-panel .fdrop-option').allInnerTexts()).filter((t) => /Мастер/i.test(t))
      assert.equal(options.length, 2, options.join(' | '))
      assert.equal(new Set(options).size, 2, 'подписи разные')
      for (const text of options) assert.match(text, /· ИНН \d{10}/)
      await page.keyboard.press('Escape')
      assert.ok(await page.locator('.dcr-table tbody td', { hasText: /Мастер.* · ИНН \d{10}/ }).count() >= 2)

      await page.getByRole('button', { name: '+ Добавить заявку' }).click()
      await page.locator('.modal .cp-search-input').fill('мастер')
      const inn = (await rowsOf(page, 'counterparties')).find((c) => c.id === 'cp-m1').inn
      const item = page.locator('.cp-search-dropdown .cp-search-item', { hasText: inn })
      await item.dispatchEvent('mousedown')
      await page.locator('.cp-search-dropdown').waitFor({ state: 'detached' })
      assert.match(await page.locator('.modal .cp-search-meta').innerText(), new RegExp(`ИНН: ${inn}`))
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Заявки на ДС»: карточка находится по прежнему названию — в форме, в фильтре и в поиске по заявкам', async () => {
    const { page, errors, close } = await open('route=/dc-requests&dcStats=1&dcHeads=1', '.dcr-table td.ui-rownum', () => {
      const db = window.__fakeDb
      const cp = db.counterparties.find((c) => c.id === 'cp-m1')
      cp.name = 'ИП Примеров Пётр Петрович'
      cp.notes = 'Окна\nПрежнее наименование: ООО «Высотник-Тест»'
      for (const r of db.dc_requests) if (r.counterparty_id === 'cp-m1') r.counterparties = cp
      const [a] = db.dc_requests
      a.counterparty_id = 'cp-m1'
      a.counterparties = cp
      window.__fakeTouch('counterparties')
    })
    try {
      const filter = page.locator('.dcr-filter-drop', { hasText: 'Все контрагенты' })
      await filter.locator('.fdrop-trigger').click()
      const search = page.getByPlaceholder('Поиск контрагента…')
      await search.fill('высотник')
      const option = page.locator('.fdrop-panel .fdrop-option', { hasText: 'Примеров' })
      await option.waitFor()
      await page.keyboard.press('Escape')

      await page.getByRole('button', { name: '+ Добавить заявку' }).click()
      await page.locator('.modal .cp-search-input').fill('высотник')
      const item = page.locator('.cp-search-dropdown .cp-search-item')
      await item.first().waitFor()
      assert.equal(await item.count(), 1)
      assert.match(await item.innerText(), /ИП Примеров Пётр Петрович[\s\S]*ранее ООО «Высотник-Тест»/)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('карточка: одноимённая без ИНН не заводится, с другим ИНН — по вопросу', async () => {
    const { page, dialogs, answer, close } = await open('route=/general/counterparties&cps=8', 'table.compact-table tbody tr.table-row')
    try {
      const count = async () => (await rowsOf(page, 'counterparties')).length
      const first = (await rowsOf(page, 'counterparties'))[0]
      const was = await count()
      await page.locator('.btn-add', { hasText: /^\+ Добавить$/ }).first().click()
      const form = page.locator('.modal form').first()
      const field = (label) => form.locator('.form-group', { has: page.locator('label', { hasText: new RegExp(`^${label}`) }) }).locator('input').first()
      await field('Наименование организации').fill(` ${first.name.toUpperCase()}  `)
      await field('ИНН').fill('')
      const save = form.locator('button[type="submit"]').first()
      await save.click()
      await page.waitForTimeout(200)
      assert.match(dialogs.at(-1), /уже есть в реестре.*укажите её ИНН/s)
      assert.equal(await count(), was)

      await field('ИНН').fill(' 7700000777 ')
      answer(false)
      await save.click()
      await page.waitForTimeout(200)
      assert.match(dialogs.at(-1), /Похожее название уже есть/)
      assert.equal(await count(), was, 'отказались — не записано')
      answer(true)
      await save.click()
      await page.waitForFunction((n) => window.__fakeDb.counterparties.length === n + 1, was, { timeout: 10000 })
      assert.equal((await rowsOf(page, 'counterparties')).at(-1).inn, '7700000777', 'ИНН — без пробелов')
    } finally { await close() }
  })

  it('удаление карточки: перечень связанного; безвозвратно со связями — нельзя, без связей — можно', async () => {
    const { page, dialogs, answer, close } = await open('route=/general/counterparties&cps=8', 'table.compact-table tbody tr.table-row')
    try {
      const cps = await rowsOf(page, 'counterparties')
      const [linked, free] = cps
      await page.evaluate(({ a, b }) => {
        const db = window.__fakeDb
        for (const t of ['contracts', 'doc_check_requests', 'dc_requests', 'tender_counterparties', 'tender_counterparty_proposals']) {
          db[t] = (db[t] || []).filter((r) => r.counterparty_id !== a && r.counterparty_id !== b)
        }
        db.contracts.push({ id: 'k-1', counterparty_id: a, deleted_at: null }, { id: 'k-2', counterparty_id: a, deleted_at: '2026-01-01' })
      }, { a: linked.id, b: free.id })
      const row = (cp) => page.locator('table.compact-table tbody tr.table-row', { has: page.locator('.company-name', { hasText: cp.name }) }).first()
      answer(false)
      await row(linked).locator('.btn-action.delete').click()
      await page.waitForFunction(() => true)
      await page.waitForTimeout(400)
      assert.match(dialogs.at(-1), /С карточкой связаны:\n• договоры и ДС: 1\n/)
      assert.equal((await rowsOf(page, 'counterparties')).find((c) => c.id === linked.id).deleted_at ?? null, null, 'отказались — на месте')

      answer(true)
      for (const cp of [linked, free]) {
        await row(cp).locator('.btn-action.delete').click()
        await page.waitForFunction((id) => window.__fakeDb.counterparties.find((c) => c.id === id).deleted_at, cp.id)
        await row(cp).waitFor({ state: 'detached' })
      }
      assert.doesNotMatch(dialogs.at(-1), /связаны|Не удалось/, 'без связей — без предупреждения')
      await page.getByText('Удалённые', { exact: false }).first().click()
      await row(linked).locator('.btn-action.delete').click()
      await page.waitForTimeout(400)
      assert.match(dialogs.at(-1), /нельзя удалить безвозвратно[\s\S]*договоры и ДС: 2/)
      await row(free).locator('.btn-action.delete').click()
      await page.waitForFunction((id) => !window.__fakeDb.counterparties.some((c) => c.id === id), free.id)
      assert.ok((await rowsOf(page, 'counterparties')).some((c) => c.id === linked.id), 'карточка со связями осталась')
    } finally { await close() }
  })

  for (const agree of [true, false]) {
    it(`договор: контрагента сменили — ДС и заявка на ДС ${agree ? 'вслед за ним' : 'по отказу остаются'}`, async () => {
      const { page, dialogs, answer, close } = await open('route=/contracts/registry&contracts=24&contractsDept=1', '.contracts-table tbody tr.contract-row')
      try {
        const ids = await page.evaluate(() => {
          const db = window.__fakeDb
          const ds = db.contracts.find((c) => c.record_type !== 'dp' && !c.deleted_at)
          const root = db.contracts.find((c) => c.id === ds.root_contract_id)
          ds.counterparty_id = root.counterparty_id
          db.dc_requests = [...(db.dc_requests || []), { id: 'follow-1', contract_id: root.id, counterparty_id: root.counterparty_id, deleted_at: null }]
          const other = db.counterparties.find((c) => c.id !== root.counterparty_id && !c.deleted_at && c.name)
          return { root: root.id, number: root.contract_number, ds: ds.id, before: root.counterparty_id, after: other.id, name: other.name }
        })
        const row = page.locator('.contracts-table tbody tr.contract-row', { hasText: new RegExp(`(?<!\\d)${ids.number}(?!\\d)`) }).first()
        await row.locator('.btn-edit').first().click()
        const modal = page.locator('.modal').last()
        await modal.locator('.cp-chip-remove').first().click()
        await modal.locator('.cp-search-input').fill(ids.name)
        await page.locator('.cp-search-dropdown .cp-search-item').first().dispatchEvent('mousedown')
        answer(agree)
        await modal.locator('button[type="submit"]').click()
        await modal.waitFor({ state: 'detached', timeout: 15000 })
        const ask = dialogs.find((d) => /С прежним контрагентом остались/.test(d))
        assert.match(ask || dialogs.join('\n'), /ДС: \d[\s\S]*заявки на ДС: 1/)
        const party = async (table, id) => (await rowsOf(page, table)).find((r) => r.id === id).counterparty_id
        assert.equal(await party('contracts', ids.root), ids.after)
        assert.equal(await party('contracts', ids.ds), agree ? ids.after : ids.before)
        assert.equal(await party('dc_requests', 'follow-1'), agree ? ids.after : ids.before)
        if (agree) {
          const sides = (await rowsOf(page, 'contract_counterparties')).filter((p) => p.contract_id === ids.ds).map((p) => p.counterparty_id)
          assert.deepEqual(sides, [ids.after], 'сторона ДС — новая, прежней нет')
        }
      } finally { await close() }
    })
  }
})
