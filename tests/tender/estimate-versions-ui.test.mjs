// Версии вкладки «ВОР» на экране тендера в браузере (стенд tests/tender/ui, данные ?screen=1 — у tender-1 три ВОР по 30 строк;
// функция базы tender_estimate_replace подменена той же логикой: версия, которую видел пользователь, прежняя версия при КП).
// Проверяем: строки прежних версий на вкладке и в счётчиках не видны; загрузка из Excel и «Удалить все ВОРы» пишут только функцией
// (с ВОР, составом и видимой версией) — прямых удаления и вставки строк ВОР нет; итог с прежней версией при КП; «ВОР уже изменили» —
// понятный текст и перечитывание строк.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import * as XLSX from 'xlsx'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import { ESTIMATE_ROW_FIELDS } from '../../src/utils/tenderEstimateVersions.js'

const launch = browserLaunchOptions()
const BASE = 'screen=1&items=90&cps=6'

// Подмена функции замены: та же логика, что в базе (версия, прежняя версия при КП), без проверки прав.
function installFakeReplace() {
  window.__estimateCalls = []
  window.__estimateFail = null
  window.__estimateKp = {}
  let n = 0
  window.__fakeRpc = window.__fakeRpc || {}
  window.__fakeRpc.tender_estimate_replace = (args) => {
    window.__estimateCalls.push(JSON.parse(JSON.stringify(args)))
    if (window.__estimateFail) return { data: null, error: window.__estimateFail }
    const all = window.__fakeDb.tender_estimate_items
    const name = args.p_estimate_name
    const cur = all.filter((r) => r.tender_id === args.p_tender && (r.estimate_name || 'Основная смета') === name && !r.superseded_at)
    const meta=window.__fakeDb.tender_estimate_versions||[]
    const mv=meta.find(v=>v.tender_id===args.p_tender&&v.estimate_name===name&&v.superseded_at==null)
    const curV = mv?.id || null
    if (curV !== args.p_expected_version) {
      return { data: null, error: { code: '40001', hint: 'expected_version', message: `tender_estimate_stale: ВОР «${name}» уже изменили — обновите страницу и загрузите файл снова` } }
    }
    const kept = !!window.__estimateKp[curV]
    if (kept) for (const r of cur) r.superseded_at = '2026-12-10T12:00:00+03:00'
    else for (const r of cur) all.splice(all.indexOf(r), 1)
    if(mv){if(kept)mv.superseded_at='2026-12-10T12:00:00+03:00';else meta.splice(meta.indexOf(mv),1)}
    const v = args.p_rows.length ? `ver-${++n}` : null
    if(v)meta.push({id:v,tender_id:args.p_tender,estimate_name:name,seq:kept?2:1,rows_count:args.p_rows.length,created_at:'2026-12-10T12:00:00+03:00',superseded_at:null})
    window.__fakeTouch('tender_estimate_versions');window.__fakeTouch('tender_estimate_items')
    args.p_rows.forEach((r, i) => all.push({ ...r, id: `${v}-${i}`, tender_id: args.p_tender, estimate_name: name, version_id: v, superseded_at: null }))
    return { data: { version_id: v, seq: v ? (kept ? 2 : 1) : null, rows: args.p_rows.length, previous_version_id: curV, previous_seq: curV ? 1 : null,
      previous_kept: kept, kp_counterparties: kept ? 1 : 0 }, error: null }
  }
}

function workbook(names) {
  const aoa = [['№', 'Код', 'Наименование', 'Ед. изм.', 'Объём работ', 'Объём материалов'],
    ...names.map((n, i) => [i + 1, `К-${i + 1}`, n, 'м2', 10 + i, null])]
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'ВОР')
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
}

describe('Версии вкладки «ВОР» на экране тендера', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  const open = async () => {
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Europe/Moscow', viewport: { width: 1280, height: 900 } })
    const page = await context.newPage()
    const errors = []
    const dialogs = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', (d) => { dialogs.push(d.message()); d.accept() })
    await page.goto(`${stand.url}?route=${encodeURIComponent('/tenders/tender-1')}&${BASE}&latency=0`)
    await page.locator('.estimate-table').first().waitFor({ timeout: 120000 })
    await page.evaluate(installFakeReplace)
    return { page, errors, dialogs, close: () => context.close().catch(() => {}) }
  }
  const settle = async (page) => {
    await page.waitForFunction(() => window.__supabaseStats.active === 0)
    await page.waitForTimeout(200)
    await page.waitForFunction(() => window.__supabaseStats.active === 0)
  }
  const renav = async (page) => {
    await page.evaluate(async () => {
      window.__navigate('/tenders/tender-2')
      await new Promise((r) => setTimeout(r, 120))
      window.__navigate('/tenders/tender-1')
    })
    await page.waitForTimeout(150)
    await settle(page)
  }
  const vorCount = async (page) => (await page.locator('.tsc-seg [role="tab"]').first().innerText()).replace(/\s+/g, ' ').trim()
  const directWrites = (page) => page.evaluate(() => window.__supabaseStats.requests
    .filter((r) => r.table === 'tender_estimate_items' && r.op !== 'select').map((r) => r.op))
  const itemSelects = (page) => page.evaluate(() => window.__supabaseStats.requests.filter((r) => r.table === 'tender_estimate_items' && r.op === 'select').length)
  // Строки tender-1 получают версии (по ВОР), у «Корпуса 1» — ещё прежняя версия (5 строк с отметкой).
  const withVersions = async (page) => {
    await page.evaluate(() => {
      const all = window.__fakeDb.tender_estimate_items
      for (const r of all) if (r.tender_id === 'tender-1') Object.assign(r, { version_id: `v-${r.estimate_name}`, superseded_at: null })
      for (let i = 1; i <= 5; i++) {
        all.push({ id: `old-${i}`, tender_id: 'tender-1', estimate_name: 'Корпус 1', row_number: i, cost_name: `Прежняя позиция ${i}`, unit: 'м2',
          work_volume: 1, is_section: false, outline_level: 1, version_id: 'v-old', superseded_at: '2026-12-01T10:00:00+03:00' })
      }
      const groups=new Map()
      for(const r of all.filter(r=>r.tender_id==='tender-1')){if(!groups.has(r.version_id))groups.set(r.version_id,{id:r.version_id,tender_id:r.tender_id,estimate_name:r.estimate_name,seq:1,rows_count:0,superseded_at:r.superseded_at,created_at:'2026-12-01T10:00:00+03:00'});groups.get(r.version_id).rows_count++}
      window.__fakeDb.tender_estimate_versions=[...groups.values()];window.__fakeTouch('tender_estimate_versions');window.__fakeTouch('tender_estimate_items')
    })
    await renav(page)
  }
  const importFile = async (page, fileName, names) => {
    await page.locator('label', { hasText: '+ Добавить ВОР' }).locator('input[type="file"]').setInputFiles({
      name: fileName, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: workbook(names) })
    await page.getByRole('button', { name: 'Распознать' }).click()
    await page.getByRole('button', { name: 'Сохранить ВОР в тендер' }).click()
    await settle(page)
  }

  it('строки прежних версий не видны: счётчик, дерево и таблица — только текущие', async () => {
    const { page, errors, close } = await open()
    try {
      assert.equal(await vorCount(page), 'ВОР 90')
      await withVersions(page)
      assert.equal(await vorCount(page), 'ВОР 90', 'прежняя версия «Корпуса 1» в счётчик не входит')
      assert.equal(await page.locator('.doc-tree-tab').count(), 4)
      await page.getByRole('tab', { name: /^Корпус 1/ }).click()
      assert.equal(await page.locator('.estimate-table').getByText(/Прежняя позиция/).count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('загрузка из Excel: только функция замены — ВОР, состав (её поля) и видимая версия; при КП — итог с прежней версией', async () => {
    const { page, errors, dialogs, close } = await open()
    try {
      await withVersions(page)
      const before = (await directWrites(page)).length
      await page.locator('label', { hasText: '+ Добавить ВОР' }).locator('input[type="file"]').setInputFiles({
        name: 'Корпус 1.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: workbook(['Новая 1', 'Новая 2', 'Новая 3']) })
      assert.match(await page.locator('.vor-import-form').innerText(), /будет заменён\. Если на него есть КП, прежний состав сохранится версией вместе с КП/)
      await page.getByRole('button', { name: 'Распознать' }).click()
      await page.getByRole('button', { name: 'Сохранить ВОР в тендер' }).click()
      await settle(page)
      const calls = await page.evaluate(() => window.__estimateCalls)
      assert.equal(calls.length, 1)
      assert.deepEqual([calls[0].p_tender, calls[0].p_estimate_name, calls[0].p_expected_version], ['tender-1', 'Корпус 1', 'v-Корпус 1'])
      assert.deepEqual(calls[0].p_rows.map((r) => r.cost_name), ['Новая 1', 'Новая 2', 'Новая 3'])
      assert.deepEqual(Object.keys(calls[0].p_rows[0]), ESTIMATE_ROW_FIELDS)
      assert.equal((await directWrites(page)).length, before, 'ни удаления, ни вставки строк ВОР напрямую')
      assert.equal(dialogs.at(-1), 'ВОР «Корпус 1» сохранён: 3 позиций.')
      assert.equal(await vorCount(page), 'ВОР 63')

      // На «Корпус 2» есть КП — прежний состав остаётся версией, в счётчике — только новый.
      await page.evaluate(() => { window.__estimateKp['v-Корпус 2'] = true })
      await importFile(page, 'Корпус 2.xlsx', ['Другая 1', 'Другая 2'])
      const second = (await page.evaluate(() => window.__estimateCalls))[1]
      assert.deepEqual([second.p_estimate_name, second.p_expected_version], ['Корпус 2', 'v-Корпус 2'])
      assert.equal(dialogs.at(-1), 'ВОР «Корпус 2» сохранён: 2 позиций, версия 2. Версия 1 сохранена: на неё есть КП (организаций: 1).')
      assert.equal(await vorCount(page), 'ВОР 35')
      assert.equal((await directWrites(page)).length, before)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«ВОР уже изменили»: понятный текст, строки перечитаны, предпросмотр остаётся', async () => {
    const { page, errors, dialogs, close } = await open()
    try {
      await withVersions(page)
      await page.evaluate(() => {
        window.__estimateFail = { code: '40001', hint: 'expected_version', message: 'tender_estimate_stale: ВОР «Паркинг» уже изменили — обновите страницу и загрузите файл снова' }
      })
      const selectsBefore = await itemSelects(page)
      await importFile(page, 'Паркинг.xlsx', ['Позиция'])
      assert.equal(dialogs.at(-1), 'Ошибка сохранения ВОР: ВОР уже изменили, пока вы готовили загрузку: обновите страницу и повторите.')
      assert.ok(await itemSelects(page) > selectsBefore, 'строки ВОР перечитаны')
      assert.equal(await page.getByRole('button', { name: 'Сохранить ВОР в тендер' }).count(), 1, 'предпросмотр не потерян')
      // Отказ записи страница пишет и в консоль (как раньше) — других ошибок нет.
      assert.deepEqual(errors.filter((e) => !/^Ошибка сохранения ВОР: ВОР уже изменили/.test(e)), [])
    } finally {
      await close()
    }
  })

  it('«Удалить все ВОРы»: функция с пустым составом на каждый ВОР с его версией; ВОР с КП остаётся прежней версией — итог об этом', async () => {
    const { page, errors, dialogs, close } = await open()
    try {
      await withVersions(page)
      await page.evaluate(() => { window.__estimateKp['v-Паркинг'] = true })
      const before = (await directWrites(page)).length
      await page.getByRole('button', { name: 'Удалить все ВОРы' }).click()
      await settle(page)
      assert.match(dialogs.at(-2), /^Удалить ВСЕ ВОРы тендера\? .*Версии, на которые есть КП, сохранятся вместе с КП\.$/)
      const calls = await page.evaluate(() => window.__estimateCalls)
      assert.deepEqual(calls.map((c) => [c.p_estimate_name, c.p_expected_version, c.p_rows.length]),
        [['Корпус 1', 'v-Корпус 1', 0], ['Корпус 2', 'v-Корпус 2', 0], ['Паркинг', 'v-Паркинг', 0]])
      assert.equal(dialogs.at(-1), 'ВОР «Паркинг» удалён. Версия 1 сохранена: на неё есть КП (организаций: 1).')
      assert.equal((await directWrites(page)).length, before)
      assert.equal(await page.locator('.estimate-table').count(), 0, 'текущих строк нет')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })
})
