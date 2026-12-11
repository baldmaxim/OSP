// Э2: версии КП на реальном экране тендера. Данные синтетические: одна текущая
// редакция, прежняя с тем же именем, и удалённый ВОР с сохранённым КП.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import * as XLSX from 'xlsx'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const REPLACED = '2026-12-10T10:00:00Z'

function currentKpFile(mixed = false) {
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['№ п/п', 'КОД', 'Наименование', 'Ед. изм.', 'Объём работ', 'Объём материалов', 'Цена материалов', 'Цена работ', 'ID (не изменять)'],
    [1, 'Р', 'Монтаж текущий', 'м', 7, null, null, 20, 'e2-new-work'],
    ...(mixed ? [[2, 'мат.', 'Труба прежняя', 'м', null, 150, 5, null, 'e2-old-mat']] : []),
  ]), 'КП')
  return { name: 'КП.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) }
}

function seedVersioned() {
  const db = window.__fakeDb
  const date = '2026-12-01T10:00:00Z'
  const replaced = '2026-12-10T10:00:00Z'
  const row = (id, name, code, vol, doc, v, old, n) => ({
    id, tender_id: 'tender-1', estimate_name: doc, version_id: v, superseded_at: old ? replaced : null,
    row_number: n, cost_name: name, code, unit: 'м', is_section: false,
    work_volume: code === 'Р' ? vol : null, material_consumption: code === 'Р' ? null : vol,
  })
  db.tender_estimate_items = [
    ...db.tender_estimate_items.filter(r => r.tender_id !== 'tender-1'),
    row('e2-new-work', 'Монтаж текущий', 'Р', 7, 'ОВ', 'e2-v2', false, 1),
    row('e2-new-mat', 'Труба текущая', 'мат.', 12, 'ОВ', 'e2-v2', false, 2),
    row('e2-old-work', 'Монтаж прежний', 'Р', 100, 'ОВ', 'e2-v1', true, 1),
    row('e2-old-mat', 'Труба прежняя', 'мат.', 150, 'ОВ', 'e2-v1', true, 2),
    row('e2-gone', 'Снятая работа', 'Р', 50, 'Снятый ВОР', 'e2-gone-v', true, 1),
  ]
  db.tender_estimate_versions = [
    { id: 'e2-v1', tender_id: 'tender-1', estimate_name: 'ОВ', seq: 1, rows_count: 2, created_at: date, superseded_at: replaced },
    { id: 'e2-v2', tender_id: 'tender-1', estimate_name: 'ОВ', seq: 2, rows_count: 2, created_at: replaced, superseded_at: null },
    { id: 'e2-gone-v', tender_id: 'tender-1', estimate_name: 'Снятый ВОР', seq: 3, rows_count: 1, created_at: date, superseded_at: replaced },
  ]
  const kp = (item, cp, work, mat) => ({
    id: 'p-' + item, tender_id: 'tender-1', estimate_item_id: item, counterparty_id: cp,
    unit_price_works: work ? 10 : 0, unit_price_materials: mat ? 25 : 0,
    total_works: work, total_materials: mat, total_cost: work + mat, proposal_date: '2026-12-02',
    created_at: date, covered_elsewhere: false,
  })
  db.tender_counterparty_proposals = [
    ...db.tender_counterparty_proposals.filter(r => r.tender_id !== 'tender-1'),
    kp('e2-new-work', 'cp-1', 140, 0), kp('e2-new-mat', 'cp-1', 0, 300),
    kp('e2-old-work', 'cp-1', 1000, 0), kp('e2-old-mat', 'cp-1', 0, 750),
    kp('e2-gone', 'cp-2', 500, 0),
  ]
  for(const table of ['tender_estimate_items','tender_estimate_versions','tender_counterparty_proposals']) window.__fakeTouch(table)
  window.__fakeRpc.tender_proposal_replace = (args) => {
    const current = db.tender_estimate_items.filter(r => r.tender_id === args.p_tender && !r.superseded_at &&
      (!args.p_estimate_name || r.estimate_name === args.p_estimate_name))
    const currentVersions = [...new Set(current.map(r => r.version_id))].sort()
    if (JSON.stringify(currentVersions) !== JSON.stringify([...args.p_expected_versions].sort())) {
      return { data: null, error: { code: '40001', message: 'ВОР уже изменили. Обновите страницу.' } }
    }
    const byId = new Map(current.map(r => [r.id, r]))
    if (args.p_rows.some(r => !byId.has(r.i))) return { data: null, error: { code: '22023', message: 'Неверные позиции КП' } }
    const group = crypto.randomUUID()
    db.tender_counterparty_proposals = db.tender_counterparty_proposals.filter(r =>
      r.tender_id !== args.p_tender || r.counterparty_id !== args.p_counterparty || !byId.has(r.estimate_item_id))
    for (const r of args.p_rows) {
      const item = byId.get(r.i)
      const tm = r.m * (item.material_consumption || 0), tw = r.w * (item.work_volume || 0)
      db.tender_counterparty_proposals.push({ id: crypto.randomUUID(), tender_id: args.p_tender, counterparty_id: args.p_counterparty,
        estimate_item_id: r.i, unit_price_materials: r.m, unit_price_works: r.w, total_unit_price: r.m + r.w,
        total_materials: tm, total_works: tw, total_cost: tm + tw, participant_note: r.n, proposal_date: args.p_proposal_date,
        proposal_group_id: group, created_at: date })
    }
    const participant = db.tender_counterparties.find(p => p.tender_id === args.p_tender && p.counterparty_id === args.p_counterparty)
    if (participant && (!args.p_clear || !db.tender_counterparty_proposals.some(r => r.tender_id === args.p_tender && r.counterparty_id === args.p_counterparty))) {
      participant.status = args.p_clear ? 'request_sent' : 'proposal_provided'
    }
    return { data: group, error: null }
  }
}

describe('Э2: сравнение и загрузка КП по версиям', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
  let stand, browser
  before(async () => { stand = await startStand(REPO); browser = await chromium.launch({ ...launch, headless: true }) })
  after(async () => { await browser?.close(); await stand?.server.close() })
  const settle = async (page) => {
    await page.waitForFunction(() => window.__supabaseStats.active === 0)
    await page.waitForTimeout(160)
    await page.waitForFunction(() => window.__supabaseStats.active === 0)
  }
  const open = async ({ width = 1280, readOnly = false } = {}) => {
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Europe/Moscow', viewport: { width, height: 850 } })
    const page = await context.newPage()
    const errors = [], dialogs = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('dialog', d => { dialogs.push(d.message()); d.accept() })
    await page.goto(`${stand.url}?route=/tenders/tender-1&screen=1&items=12&cps=3&latency=0${readOnly ? '&canEdit=0' : ''}`)
    await page.locator('.estimate-table').first().waitFor({ timeout: 120000 })
    await page.evaluate(seedVersioned)
    await page.evaluate(async () => {
      window.__navigate('/tenders/tender-2')
      await new Promise(r => setTimeout(r, 120))
      window.__navigate('/tenders/tender-1?tab=kp')
    })
    await page.locator('.proposals-version-bar select').waitFor({ timeout: 120000 })
    await settle(page)
    return { page, errors, dialogs, close: () => context.close() }
  }
  const select = page => page.getByRole('combobox', { name: 'Версия ВОР для сравнения КП' })
  const table = page => page.locator('.proposals-table')
  const total = page => page.locator('.proposals-summary-matrix-table .psmt-tf-total')
  const normalized = text => text.replace(/\s+/g, ' ').trim()

  it('текущий состав по умолчанию, отдельные исторические объёмы и подписи, в том числе удалённый ВОР', async () => {
    const { page, errors, close } = await open()
    try {
      assert.equal(await select(page).inputValue(), '')
      const text = await table(page).innerText()
      assert.match(text, /Монтаж текущий/)
      assert.doesNotMatch(text, /Монтаж прежний|Труба прежняя|Снятая работа/)
      assert.equal(normalized(await total(page).innerText()), '440')
      assert.equal(await page.locator('.proposals-section .doc-tree-parent .doc-tree-count').innerText(), '1')
      assert.match(await select(page).innerText(), /ОВ — версия 1 от 01\.12\.2026/)
      await select(page).selectOption('e2-v1')
      assert.match(await page.locator('.proposals-version-bar').innerText(), /КП на версию 1 от 01\.12\.2026/)
      assert.match(await table(page).innerText(), /Монтаж прежний/)
      assert.doesNotMatch(await table(page).innerText(), /Монтаж текущий/)
      assert.equal(normalized(await total(page).innerText()), '1 750')
      assert.equal(await page.getByRole('button', { name: /Загрузить КП/ }).count(), 0)
      assert.equal(await page.locator('.psmt-th-cp-remove').count(), 0)
      await page.locator('.proposals-subtabs').getByRole('button', { name: 'Работы' }).click()
      assert.match(await table(page).innerText(), /Монтаж прежний/)
      assert.doesNotMatch(await table(page).innerText(), /Монтаж текущий/)
      await select(page).selectOption('e2-gone-v')
      assert.match(await table(page).innerText(), /Снятая работа/)
      assert.match(await page.locator('.proposals-version-bar').innerText(), /КП на версию 3/)
      await select(page).selectOption('')
      assert.match(await table(page).innerText(), /Монтаж текущий/)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('загрузка предлагает только текущий ВОР; удаление объединённого текущего КП не удаляет историю и не сбрасывает статус участника', async () => {
    const { page, errors, close } = await open()
    try {
      await page.getByRole('button', { name: /Загрузить КП/ }).click()
      const modal = page.locator('.vor-import-modal')
      await modal.waitFor()
      const doc = modal.locator('.vor-import-field').filter({ has: page.locator('label', { hasText: /^ВОР \*/ }) }).locator('select')
      assert.equal(await doc.locator('option').count(), 1)
      assert.match(await doc.innerText(), /ОВ — версия 2 от 10\.12\.2026/)
      await modal.getByRole('button', { name: 'Отмена' }).click()
      await page.locator('.psmt-th-cp-remove').click()
      await settle(page)
      const got = await page.evaluate(() => ({
        items: window.__fakeDb.tender_counterparty_proposals.filter(r => r.tender_id === 'tender-1').map(r => r.estimate_item_id).sort(),
        status: window.__fakeDb.tender_counterparties.find(r => r.tender_id === 'tender-1' && r.counterparty_id === 'cp-1')?.status,
      }))
      assert.deepEqual(got.items, ['e2-gone', 'e2-old-mat', 'e2-old-work'])
      assert.equal(got.status, 'proposal_provided')
      const clear = await page.evaluate(() => window.__supabaseStats.requests.filter(r => r.table === 'rpc:tender_proposal_replace').at(-1)?.args)
      assert.equal(clear.p_clear, true)
      assert.deepEqual(clear.p_rows, [])
      await select(page).selectOption('e2-v1')
      assert.equal(normalized(await total(page).innerText()), '1 750')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('успешная загрузка КП меняет только выбранный текущий состав, прошлые цены и объёмы остаются', async () => {
    const { page, errors, dialogs, close } = await open()
    try {
      await page.getByRole('button', { name: /Загрузить КП/ }).click()
      const modal = page.locator('.vor-import-modal')
      await modal.locator('input[type=file]').setInputFiles(currentKpFile())
      await modal.getByRole('button', { name: 'Распознать', exact: true }).click()
      await modal.getByRole('button', { name: 'Сохранить КП', exact: true }).click()
      await modal.waitFor({ state: 'hidden', timeout: 20000 })
      await settle(page)
      assert.match(dialogs.at(-1), /КП сохранён: 1 позиций/)
      const got = await page.evaluate(() => window.__fakeDb.tender_counterparty_proposals
        .filter(r => r.tender_id === 'tender-1').map(r => [r.estimate_item_id, r.total_cost]).sort())
      assert.deepEqual(got, [['e2-gone', 500], ['e2-new-work', 140], ['e2-old-mat', 750], ['e2-old-work', 1000]])
      const group = await page.evaluate(() => window.__fakeDb.tender_counterparty_proposals.find(r => r.estimate_item_id === 'e2-new-work').proposal_group_id)
      assert.ok(group, 'атомарная замена вернула группу файла')
      await select(page).selectOption('e2-v1')
      assert.equal(normalized(await total(page).innerText()), '1 750')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('непрочитанный файл B сразу сбрасывает распознавание A, медленное старое чтение не возвращает превью', async () => {
    const { page, errors, dialogs, close } = await open()
    try {
      await page.getByRole('button', { name: /Загрузить КП/ }).click()
      const modal = page.locator('.vor-import-modal')
      const input = modal.locator('input[type=file]')
      const save = modal.getByRole('button', { name: 'Сохранить КП' })
      await input.setInputFiles(currentKpFile())
      await modal.getByRole('button', { name: 'Распознать', exact: true }).click()
      assert.equal(await save.isEnabled(), true)
      await page.evaluate(() => {
        const native = File.prototype.arrayBuffer
        File.prototype.arrayBuffer = function () {
          if (this.name === 'B.xlsx') return new Promise((resolve, reject) => setTimeout(() => reject(new Error('Ошибка тестового B')), 300))
          if (this.name === 'slow.xlsx') return new Promise((resolve, reject) => setTimeout(() => native.call(this).then(resolve, reject), 700))
          return native.call(this)
        }
      })
      await input.setInputFiles({ ...currentKpFile(), name: 'slow.xlsx' })
      await input.setInputFiles({ ...currentKpFile(), name: 'B.xlsx' })
      assert.equal(await save.isEnabled(), false)
      await page.waitForTimeout(900)
      assert.match(dialogs.at(-1), /Ошибка тестового B/)
      assert.equal(await save.isEnabled(), false)
      assert.equal(await modal.getByRole('button', { name: 'Распознать', exact: true }).isEnabled(), false)
      const got = await page.evaluate(() => ({
        rows: window.__fakeDb.tender_counterparty_proposals.filter(r => r.tender_id === 'tender-1').length,
        writes: window.__supabaseStats.requests.filter(r => r.table === 'rpc:tender_proposal_replace').length,
      }))
      assert.deepEqual(got, { rows: 5, writes: 0 })
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('во время RPC смена файла не подменяет оригинал группы КП', async () => {
    const { page, errors, close } = await open()
    try {
      await page.getByRole('button', { name: /Загрузить КП/ }).click()
      const modal = page.locator('.vor-import-modal')
      const input = modal.locator('input[type=file]')
      await input.setInputFiles({ ...currentKpFile(), name: 'A.xlsx' })
      await modal.getByRole('button', { name: 'Распознать', exact: true }).click()
      await page.evaluate(() => {
        const original = window.__fakeRpc.tender_proposal_replace
        window.__fakeRpc.tender_proposal_replace = async args => {
          window.__replacePending = true
          await new Promise(r => { window.__releaseReplace = r })
          return original(args)
        }
      })
      await modal.getByRole('button', { name: 'Сохранить КП' }).click()
      await page.waitForFunction(() => window.__replacePending)
      assert.equal(await input.isEnabled(), false)
      await page.evaluate(() => {
        const input = document.querySelector('.vor-import-modal input[type=file]')
        const transfer = new DataTransfer()
        transfer.items.add(new File(['B'], 'B.xlsx'))
        input.files = transfer.files
        input.dispatchEvent(new Event('change', { bubbles: true }))
        window.__releaseReplace()
      })
      await modal.waitFor({ state: 'hidden', timeout: 20000 })
      const result = await page.evaluate(() => {
        const db = window.__fakeDb
        const group = db.tender_counterparty_proposals.find(r => r.estimate_item_id === 'e2-new-work').proposal_group_id
        const file = db.tender_proposal_files.find(f => f.proposal_group_id === group)
        return { name: db.s3_documents.find(d => d.id === file?.s3_document_id)?.file_name, original: file?.import_source }
      })
      assert.deepEqual(result, { name: 'A.xlsx', original: true })
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('смешанный шаблон с якорями старой и новой редакции не стирает действующее КП', async () => {
    const { page, errors, close } = await open()
    try {
      await page.getByRole('button', { name: /Загрузить КП/ }).click()
      const modal = page.locator('.vor-import-modal')
      await modal.locator('input[type=file]').setInputFiles(currentKpFile(true))
      await modal.getByRole('button', { name: 'Распознать', exact: true }).click()
      assert.equal(await modal.getByRole('button', { name: 'Сохранить КП', exact: true }).isEnabled(), false)
      assert.match(await modal.innerText(), /КП не изменено/)
      const result = await page.evaluate(() => ({
        count: window.__fakeDb.tender_counterparty_proposals.filter(r => r.tender_id === 'tender-1').length,
        writes: window.__supabaseStats.requests.filter(r => r.table === 'rpc:tender_proposal_replace' ||
          (r.table === 'tender_counterparty_proposals' && r.op === 'delete')).length,
      }))
      assert.deepEqual(result, { count: 5, writes: 0 })
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('после удаления всех текущих ВОР исторические КП всё ещё доступны', async () => {
    const { page, errors, close } = await open()
    try {
      await page.evaluate(async () => {
        const db = window.__fakeDb
        for (const r of db.tender_estimate_items.filter(r => r.version_id === 'e2-v2')) r.superseded_at = '2026-12-11T10:00:00Z'
        db.tender_estimate_versions.find(v => v.id === 'e2-v2').superseded_at = '2026-12-11T10:00:00Z'
        window.__fakeTouch('tender_estimate_items');window.__fakeTouch('tender_estimate_versions')
        window.__navigate('/tenders/tender-2')
        await new Promise(r => setTimeout(r, 120))
        window.__navigate('/tenders/tender-1?tab=kp')
      })
      await select(page).waitFor()
      await settle(page)
      assert.match(await page.locator('.proposals-empty').innerText(), /Текущих ВОР нет/)
      assert.equal(await page.getByRole('button', { name: /Загрузить КП/ }).count(), 0)
      await select(page).selectOption('e2-v2')
      assert.equal(normalized(await total(page).innerText()), '440')
      assert.match(await page.locator('.proposals-version-bar').innerText(), /КП на версию 2/)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('устаревшее распознавание КП: смена состава до сохранения не удаляет уже имеющиеся предложения', async () => {
    const { page, errors, dialogs, close } = await open()
    try {
      await page.getByRole('button', { name: /Загрузить КП/ }).click()
      const modal = page.locator('.vor-import-modal')
      await modal.locator('input[type=file]').setInputFiles(currentKpFile())
      await modal.getByRole('button', { name: 'Распознать', exact: true }).click()
      await modal.getByRole('button', { name: 'Сохранить КП', exact: true }).waitFor()
      assert.equal(await modal.getByRole('button', { name: 'Сохранить КП', exact: true }).isEnabled(), true)
      // Имитируем замену в другой вкладке: локальный снимок модалки остался прежним.
      await page.evaluate(({ replaced }) => {
        const db = window.__fakeDb
        for (const r of db.tender_estimate_items.filter(r => r.version_id === 'e2-v2')) r.superseded_at = replaced
        db.tender_estimate_items.push({ ...db.tender_estimate_items.find(r => r.id === 'e2-new-work'),
          id: 'e2-v3-work', version_id: 'e2-v3', superseded_at: null, work_volume: 9 })
        db.tender_estimate_versions.find(v=>v.id==='e2-v2').superseded_at=replaced
        db.tender_estimate_versions.push({id:'e2-v3',tender_id:'tender-1',estimate_name:'ОВ',seq:3,rows_count:1,created_at:replaced,superseded_at:null})
        window.__fakeTouch('tender_estimate_items');window.__fakeTouch('tender_estimate_versions')
      }, { replaced: REPLACED })
      await modal.getByRole('button', { name: 'Сохранить КП', exact: true }).click()
      await settle(page)
      assert.match(dialogs.at(-1), /ВОР уже изменили/)
      const n = await page.evaluate(() => window.__fakeDb.tender_counterparty_proposals.filter(r => r.tender_id === 'tender-1').length)
      assert.equal(n, 5)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('снабжение только для чтения: после удаления ВОР цены остаются без позиции, объёмы исчезают без записи', async () => {
    const { page, errors, close } = await open({ readOnly: true })
    try {
      await page.evaluate(async () => {
        const db = window.__fakeDb
        for (const r of db.tender_estimate_items.filter(r => r.tender_id === 'tender-1')) r.superseded_at = '2026-12-11T10:00:00Z'
        for (const v of db.tender_estimate_versions.filter(v=>v.tender_id==='tender-1')) v.superseded_at='2026-12-11T10:00:00Z'
        window.__fakeTouch('tender_estimate_items');window.__fakeTouch('tender_estimate_versions')
        db.tender_supply_sources.push({
          id: 'e2-old-source', tender_id: 'tender-1', estimate_name: 'ОВ', source: 'vor_tab',
          source_version: 'vor2:2:2026-12-10', row_version: 1, positions_count: 1,
          positions: [{ name: 'Труба прежняя', k: 'труба прежняя', volume: 150, unit: 'м' }],
        })
        db.tender_vor_supply_rates.push({
          id: 'e2-old-rate', tender_id: 'tender-1', estimate_name: 'ОВ', material_name: 'Труба прежняя',
          material_key: 'труба прежняя', unit: 'м', supply_price: 100, row_version: 1,
        })
        window.__navigate('/tenders/tender-2')
        await new Promise(r => setTimeout(r, 120))
        window.__navigate('/tenders/tender-1?tab=anl&sub=mats')
      })
      await page.locator('.sp-panel').waitFor()
      await settle(page)
      assert.match(await page.locator('.sp-orphans summary').innerText(), /Цены без позиции в ВОР \(1\)/)
      for (const body of await page.locator('.sp-table tbody').allTextContents()) assert.doesNotMatch(body, /Труба прежняя/)
      const got = await page.evaluate(() => ({
        volume: window.__fakeDb.tender_supply_sources.find(s => s.id === 'e2-old-source').positions[0].volume,
        price: window.__fakeDb.tender_vor_supply_rates.find(s => s.id === 'e2-old-rate').supply_price,
      }))
      assert.deepEqual(got, { volume: 150, price: 100 }, 'readonly не записывает изменения')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('снабжение: сохранённый ВОР A с ценой и другим файлом B показывает только новую потребность (обычно и readonly)', async () => {
    for (const readOnly of [true, false]) {
      const { page, errors, close } = await open({ readOnly })
      try {
        await page.evaluate(async () => {
          const db = window.__fakeDb
          db.tender_supply_sources.push({
            id: 'e2-source-a', tender_id: 'tender-1', estimate_name: 'ОВ', source: 'vor_tab',
            source_version: 'vor2:1:old', row_version: 1, positions_count: 1,
            positions: [{ name: 'Труба текущая', k: 'труба текущая', volume: 90, unit: 'м' }],
          }, {
            id: 'e2-source-b', tender_id: 'tender-1', estimate_name: 'B', source: 'vor_file', s3_document_id: 'e2-file-b',
            file_name: 'B.xlsx', source_version: 'file:e2-file-b:2026-12-01T00:00:00Z', row_version: 1, positions_count: 1,
            positions: [{ name: 'Кран', k: 'кран', volume: 5, unit: 'шт' }],
          })
          db.s3_documents.push({ id: 'e2-file-b', owner_type: 'tender', owner_id: 'tender-1', doc_category: 'vor_statement',
            file_name: 'B.xlsx', s3_key: 'test/b.xlsx', created_at: '2026-12-01T00:00:00Z' })
          db.tender_vor_supply_rates.push({ id: 'e2-price-a', tender_id: 'tender-1', estimate_name: 'ОВ',
            material_name: 'Труба текущая', material_key: 'труба текущая', unit: 'м', supply_price: 100, row_version: 1 })
          window.__navigate('/tenders/tender-2')
          await new Promise(r => setTimeout(r, 120))
          window.__navigate('/tenders/tender-1?tab=anl&sub=mats')
        })
        const row = page.locator('.sp-table tbody tr', { hasText: 'Труба текущая' })
        await row.waitFor()
        await settle(page)
        assert.match(await row.innerText(), /12/)
        assert.doesNotMatch(await row.innerText(), /90/)
        if (!readOnly) await page.waitForFunction(() => window.__fakeDb.tender_supply_sources.find(s => s.id === 'e2-source-a')?.positions[0]?.volume === 12)
        const got = await page.evaluate(() => {
          const db = window.__fakeDb
          return [db.tender_supply_sources.find(s => s.id === 'e2-source-a').positions[0].volume,
            db.tender_supply_sources.find(s => s.id === 'e2-source-b').positions[0].volume,
            db.tender_vor_supply_rates.find(s => s.id === 'e2-price-a').supply_price]
        })
        assert.deepEqual(got, [readOnly ? 90 : 12, 5, 100])
        assert.deepEqual(errors, [])
      } finally { await close() }
    }
  })

  it('снабжение readonly: конфликт восстановления без файла и ожидающий файл видны одновременно', async () => {
    const { page, errors, close } = await open({ readOnly: true })
    try {
      await page.evaluate(async () => {
        const db = window.__fakeDb
        const h = '00000000-0000-4000-8000-000000000101'
        const proof = '00000000-0000-4000-8000-000000000102'
        db.tender_supply_sources.push({
          id: 'e8-conflict-a', tender_id: 'tender-1', estimate_name: 'ОВ', source: 'vor_tab',
          source_version: 'vor2-shadow:'+h+':'+proof, row_version: 1, positions_count: 0, positions: [],
        }, {
          id: h, tender_id: 'tender-1', estimate_name: 'Ранее разобранный файл', source: 'vor_file',
          s3_document_id: null, source_version: 'file:иной-файл:old', row_version: 1, positions_count: 1,
          positions: [{ name: 'Кран', k: 'кран', volume: 5, unit: 'шт' }],
        })
        db.s3_documents.push({ id: 'e8-waiting-file', owner_type: 'tender', owner_id: 'tender-1',
          doc_category: 'vor_statement', file_name: 'Ожидающий.xlsx', s3_key: 'test/waiting.xlsx', created_at: '2026-12-01T00:00:00Z' })
        window.__navigate('/tenders/tender-2')
        await new Promise(r => setTimeout(r, 120))
        window.__navigate('/tenders/tender-1?tab=anl&sub=mats')
      })
      await page.locator('.sp-panel').waitFor()
      await settle(page)
      assert.match(await page.locator('.sp-problem').first().innerText(), /Не удалось подтвердить прежнюю линию файла/)
      assert.match(await page.locator('.sp-banner[role=status]').filter({hasText:'Ожидающий.xlsx'}).innerText(), /Файлы ВОР ещё не загружены/)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('телефон и право только просмотра: история доступна, правки недоступны, переключатель не расширяет экран', async () => {
    const { page, errors, close } = await open({ width: 390, readOnly: true })
    try {
      assert.equal(await page.getByRole('button', { name: /Загрузить КП/ }).count(), 0)
      await select(page).selectOption('e2-v1')
      assert.match(await page.locator('.proposals-version-bar').innerText(), /КП на версию 1/)
      assert.equal(await page.locator('.psmt-th-cp-remove').count(), 0)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2))
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
