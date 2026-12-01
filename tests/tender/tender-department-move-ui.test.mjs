// Перенос тендера между разделами в окне «Редактировать тендер» (решение пользователя 01.12.2026) — стенд tests/tender/ui.
// Поле «Раздел» — только у администратора; объект и статусы — по разделу назначения; № не меняется; тендер на материалы
// переезжает следом, при возврате в ОС второй не создаётся; перенос с завершением — по очереди.
// Правила без браузера — tender-department-move.test.mjs, запрет в базе — tender-department-move-db.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const WARRANTY_OBJECT = { id: 'obj-w', name: 'ЖК «Гарантийный»', status: 'warranty_service', address: 'г. Алматы' }

describe('Перенос тендера между разделами — окно правки', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 300000 }, () => {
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

  const open = async (query) => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width: 1600, height: 1000 } })
    const page = await context.newPage()
    const errors = []
    const dialogs = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', (d) => { dialogs.push(d.message()); d.accept() })
    await page.goto(`${stand.url}?latency=0&${query}`)
    await page.locator('table.tenders-registry > tbody > tr').first().waitFor({ timeout: 120000 })
    // Объект гарантийного отдела; номера новых тендеров — как у базы: сквозной счётчик и уникальный индекс.
    await page.evaluate((obj) => {
      window.__fakeDb.objects.push(obj)
      window.__fakeTouch?.('objects')
      let seq = Math.max(...window.__fakeDb.tenders.map((t) => t.public_tender_number || 0))
      window.__fakeTriggers = { ...(window.__fakeTriggers || {}),
        tenders: (row, old) => { if (!old && row.public_tender_number == null) row.public_tender_number = ++seq } }
      window.__fakeUnique = { ...(window.__fakeUnique || {}), tenders: ['public_tender_number'] }
      window.__fakeDb.tender_audit_log = window.__fakeDb.tender_audit_log || []
    }, WARRANTY_OBJECT)
    return { page, errors, dialogs, close: () => context.close().catch(() => {}) }
  }
  const registryRow = (page, num) => page.locator('table.tenders-registry > tbody > tr', { has: page.locator('td.tp-num', { hasText: new RegExp(`^${num}(?!\\d)`) }) })
  const form = (page) => page.locator('.modal form')
  const fake = (page, id) => page.evaluate((x) => {
    const r = window.__fakeDb.tenders.find((t) => t.id === x)
    return { department: r.department, object_id: r.object_id, number: r.public_tender_number, status: r.status, custom: r.custom_object_name ?? null }
  }, id)
  const kids = (page, parentId) => page.evaluate((p) => window.__fakeDb.tenders
    .filter((t) => t.parent_tender_id === p && t.tender_type === 'materials')
    .map((t) => ({ id: t.id, department: t.department, object_id: t.object_id })), parentId)
  const log = (page, id) => page.evaluate((x) => window.__fakeDb.tender_audit_log
    .filter((l) => l.tender_id === x && l.event_type === 'field_updated' && /Раздел/.test(l.description || '')).map((l) => l.description), id)
  const editFromCard = async (page, id, route) => {
    await page.evaluate(([x, r]) => window.__navigate(`${r}?edit=${x}`), [id, route])
    await form(page).locator('select[name="department"]').waitFor()
  }

  it('ОС → ГО: поле «Раздел» у администратора, объект — только ГО, № прежний, тендер на материалы — следом', async () => {
    const { page, errors, dialogs, close } = await open('route=/tenders/construction&tenders=6&matTenders=1&items=4&cps=2')
    try {
      await registryRow(page, 200).getByRole('button', { name: 'Редактировать тендер' }).click()
      const f = form(page)
      const dept = f.locator('select[name="department"]')
      await dept.waitFor()
      assert.equal(await dept.inputValue(), 'construction')
      assert.deepEqual(await dept.locator('option').allInnerTexts(),
        ['Основное строительство', 'Гарантийный отдел', 'Совместные тендеры', 'Тендеры (прочее)'])
      assert.equal(await f.locator('.tender-move-note').count(), 0, 'без переноса — без подсказки')

      await dept.selectOption('warranty')
      const objectSelect = f.locator('select[name="object_id"]')
      await page.waitForFunction(() => document.querySelectorAll('.modal form select[name="object_id"] option').length === 2)
      assert.deepEqual(await objectSelect.locator('option').allInnerTexts(), ['Выберите объект', 'ЖК «Гарантийный»'])
      assert.equal(await objectSelect.inputValue(), '', 'объект ОС в ГО не подходит')
      assert.match(await f.innerText(), /Объект «ЖК «Северный квартал»» не относится к разделу «Гарантийный отдел»/)
      const notes = (await f.locator('.tender-move-note').allInnerTexts()).join(' ')
      assert.match(notes, /№ тендера, участники, документы и история не меняются/)
      assert.match(notes, /уйдёт из «ВОРов и РД» и «Планов затрат»/)
      // У ГО есть «Заявка на тендер» — статусы раздела назначения.
      assert.ok((await f.locator('select[name="status"] option').allInnerTexts()).includes('Заявка на тендер'))

      await objectSelect.selectOption('obj-w')
      await f.locator('button[type="submit"]').click()
      await f.waitFor({ state: 'detached' })
      await page.waitForFunction(() => window.__fakeDb.tenders.find((t) => t.id === 'tender-1').department === 'warranty')
      assert.deepEqual(await fake(page, 'tender-1'), { department: 'warranty', object_id: 'obj-w', number: 200, status: 'Подготовка ВОР', custom: null })
      await page.waitForFunction(() => window.__fakeDb.tenders.find((t) => t.id === 'mat-1').department === 'warranty')
      assert.deepEqual(await kids(page, 'tender-1'), [{ id: 'mat-1', department: 'warranty', object_id: 'obj-w' }])
      assert.deepEqual(await log(page, 'tender-1'), ['Раздел: ОС → ГО'])
      assert.deepEqual(await log(page, 'mat-1'), ['Раздел: ОС → ГО (вместе с основным тендером)'])
      assert.match(dialogs.join(' | '), /Тендер № 200 перенесён в раздел «Гарантийный отдел»\. Тендер на материалы перенесён вместе с ним\./)
      // Из реестра ОС тендер ушёл.
      await registryRow(page, 200).waitFor({ state: 'detached' })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('ОС → Прочее → ОС: объект не теряется, второй тендер на материалы не создаётся, № не задваиваются', async () => {
    const { page, errors, dialogs, close } = await open('route=/tenders/construction&tenders=6&matTenders=1&items=4&cps=2')
    try {
      await registryRow(page, 199).getByRole('button', { name: 'Редактировать тендер' }).click()
      const f = form(page)
      await f.locator('select[name="department"]').selectOption('other')
      // У «Прочего» объект — поле с названием; выбранный объект подставлен.
      const nameInput = f.locator('input[name="object_name_input"]')
      assert.equal(await nameInput.inputValue(), 'Бизнес-центр «Нурлы»')
      await page.waitForFunction(() => /Совпало с объектом из реестра/.test(document.querySelector('.modal form')?.innerText || ''))
      await f.locator('button[type="submit"]').click()
      await f.waitFor({ state: 'detached' })
      await page.waitForFunction(() => window.__fakeDb.tenders.find((t) => t.id === 'mat-2').department === 'other')
      assert.deepEqual(await fake(page, 'tender-2'), { department: 'other', object_id: 'obj-2', number: 199, status: 'Подготовка ВОР', custom: null })

      await editFromCard(page, 'tender-2', '/tenders/other')
      const f2 = form(page)
      assert.equal(await f2.locator('select[name="department"]').inputValue(), 'other')
      await f2.locator('select[name="department"]').selectOption('construction')
      await page.waitForFunction(() => document.querySelector('.modal form select[name="object_id"]')?.value === 'obj-2')
      await f2.locator('button[type="submit"]').click()
      await f2.waitFor({ state: 'detached' })
      await page.waitForFunction(() => window.__fakeDb.tenders.find((t) => t.id === 'mat-2').department === 'construction')
      assert.deepEqual(await fake(page, 'tender-2'), { department: 'construction', object_id: 'obj-2', number: 199, status: 'Подготовка ВОР', custom: null })
      assert.deepEqual(await kids(page, 'tender-2'), [{ id: 'mat-2', department: 'construction', object_id: 'obj-2' }])
      assert.deepEqual(await log(page, 'tender-2'), ['Раздел: ОС → Прочее', 'Раздел: Прочее → ОС'])
      const numbers = await page.evaluate(() => window.__fakeDb.tenders.map((t) => t.public_tender_number))
      assert.equal(new Set(numbers).size, numbers.length, 'номера не задвоились')
      assert.ok(!dialogs.some((d) => /не перенесён|остался в прежнем/.test(d)), dialogs.join(' | '))
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('Прочее без тендера на материалы → ОС: создаётся один, с новым номером; повторный возврат второго не создаёт', async () => {
    const { page, errors, dialogs, close } = await open('route=/tenders/construction&tenders=6&items=4&cps=2')
    try {
      await page.evaluate(() => window.__fakeDb.tenders.push({
        id: 'tender-x', tender_type: 'main', department: 'other', public_tender_number: 150, status: 'Заявка на тендер',
        work_description: 'Обслуживание временных подъемников', object_id: null, objects: null, custom_object_name: 'Склад',
        deleted_at: null, parent_tender_id: null, tender_winners: [], materials_tender: [],
      }))
      await page.evaluate(() => window.__fakeTouch?.('tenders'))
      await editFromCard(page, 'tender-x', '/tenders/other')
      const f = form(page)
      await f.locator('select[name="department"]').selectOption('construction')
      // Вписанное название с реестром не совпало — объект ОС выбрать обязательно; «Заявка на тендер» в ОС — «Подготовка ВОР».
      const objectSelect = f.locator('select[name="object_id"]')
      await page.waitForFunction(() => document.querySelectorAll('.modal form select[name="object_id"] option').length === 3)
      assert.equal(await objectSelect.inputValue(), '')
      assert.equal(await f.locator('select[name="status"]').inputValue(), 'Подготовка ВОР')
      assert.match((await f.locator('.tender-move-note').allInnerTexts()).join(' '), /будет создан, если его не было/)
      await objectSelect.selectOption('obj-1')
      await f.locator('button[type="submit"]').click()
      await f.waitFor({ state: 'detached' })
      await page.waitForFunction(() => window.__fakeDb.tenders.some((t) => t.parent_tender_id === 'tender-x'))
      assert.deepEqual(await fake(page, 'tender-x'), { department: 'construction', object_id: 'obj-1', number: 150, status: 'Подготовка ВОР', custom: null })
      const [kid] = await kids(page, 'tender-x')
      assert.deepEqual({ ...kid, id: undefined }, { id: undefined, department: 'construction', object_id: 'obj-1' })
      const kidNumber = await page.evaluate((id) => window.__fakeDb.tenders.find((t) => t.id === id).public_tender_number, kid.id)
      assert.ok(kidNumber > 200, `новый номер из счётчика: ${kidNumber}`)
      assert.match(dialogs.join(' | '), /Создан тендер на материалы/)

      // Туда и обратно ещё раз — дочерний тот же.
      for (const [route, to] of [['/tenders/construction', 'joint'], ['/tenders/construction', 'construction']]) {
        await editFromCard(page, 'tender-x', route)
        await form(page).locator('select[name="department"]').selectOption(to)
        await form(page).locator('button[type="submit"]').click()
        await form(page).waitFor({ state: 'detached' })
        await page.waitForFunction(([id, d]) => window.__fakeDb.tenders.find((t) => t.id === id).department === d, ['tender-x', to])
      }
      assert.deepEqual((await kids(page, 'tender-x')).map((k) => k.id), [kid.id], 'второго тендера на материалы нет')
      const numbers = await page.evaluate(() => window.__fakeDb.tenders.map((t) => t.public_tender_number))
      assert.equal(new Set(numbers).size, numbers.length, 'номера не задвоились')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('перенос и завершение в одном сохранении — отказ с причиной, ничего не записано', async () => {
    const { page, errors, dialogs, close } = await open('route=/tenders/construction&tenders=6&items=4&cps=2')
    try {
      await registryRow(page, 197).getByRole('button', { name: 'Редактировать тендер' }).click()
      const f = form(page)
      const before = await fake(page, 'tender-4')
      await f.locator('select[name="department"]').selectOption('joint')
      await f.locator('select[name="status"]').selectOption('Завершен')
      await page.waitForFunction(() => document.querySelectorAll('.modal form select[name="object_id"] option').length > 1)
      await f.locator('button[type="submit"]').click()
      for (let i = 0; i < 100 && !dialogs.length; i++) await page.waitForTimeout(50)
      await f.waitFor()
      assert.match(dialogs.join(' | '), /Перенос и завершение — по очереди/)
      assert.deepEqual(await fake(page, 'tender-4'), before)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('смена описания вместе с переносом: «осиротевший» тендер на материалы объекта не подхватывается и не уезжает', async () => {
    const { page, errors, close } = await open('route=/tenders/construction&tenders=6&items=4&cps=2')
    try {
      await page.evaluate(() => window.__fakeDb.tenders.push({
        id: 'mat-orphan', tender_type: 'materials', department: 'construction', public_tender_number: 500, status: 'В работе',
        work_description: 'Старое описание', object_id: 'obj-1', objects: null, deleted_at: null, parent_tender_id: null,
      }))
      await registryRow(page, 200).getByRole('button', { name: 'Редактировать тендер' }).click()
      const f = form(page)
      await f.locator('textarea[name="work_description"]').fill('Новое описание работ')
      await f.locator('select[name="department"]').selectOption('other')
      await page.waitForFunction(() => /Совпало с объектом из реестра/.test(document.querySelector('.modal form')?.innerText || ''))
      await f.locator('button[type="submit"]').click()
      await f.waitFor({ state: 'detached' })
      await page.waitForFunction(() => window.__fakeDb.tenders.find((t) => t.id === 'tender-1').department === 'other')
      const orphan = await page.evaluate(() => {
        const r = window.__fakeDb.tenders.find((t) => t.id === 'mat-orphan')
        return { department: r.department, parent: r.parent_tender_id, description: r.work_description }
      })
      assert.deepEqual(orphan, { department: 'construction', parent: null, description: 'Старое описание' })
      assert.equal((await fake(page, 'tender-1')).object_id, 'obj-1')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('онлайн: перенесённый коллегой тендер уходит из реестра, въехавший — появляется, обычная правка строку не убирает', async () => {
    const { page, errors, close } = await open('route=/tenders/construction&tenders=6&items=4&cps=2')
    try {
      await page.waitForFunction(() => window.__realtime.subscriptions().includes('tenders'))
      const emitWith = (id, patch) => page.evaluate(([x, p]) => {
        const row = { ...window.__fakeDb.tenders.find((t) => t.id === x), ...p }
        Object.assign(window.__fakeDb.tenders.find((t) => t.id === x), p)
        window.__fakeTouch('tenders')
        const { objects, ...flat } = row
        window.__realtime.emit('tenders', { eventType: 'UPDATE', new: flat, old: { id: x } })
      }, [id, patch])

      await emitWith('tender-2', { notes: 'Правка коллеги' })
      await emitWith('tender-3', { department: 'warranty' })
      await registryRow(page, 198).waitFor({ state: 'detached' })
      assert.equal(await registryRow(page, 199).count(), 1, 'обычная правка — строка на месте')

      await page.evaluate(() => {
        window.__fakeDb.tenders.push({
          ...window.__fakeDb.tenders.find((t) => t.id === 'tender-2'),
          id: 'tender-in', department: 'other', public_tender_number: 250, work_description: 'Въехавший тендер',
        })
      })
      await emitWith('tender-in', { department: 'construction' })
      await registryRow(page, 250).waitFor({ timeout: 10000 })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('не администратор: поля «Раздел» нет', async () => {
    const { page, errors, close } = await open('route=/tenders/construction&tenders=6&items=4&cps=2&asRole=engineer')
    try {
      await registryRow(page, 200).waitFor()
      await page.evaluate(() => window.__navigate('/tenders/construction?edit=tender-1'))
      await form(page).locator('select[name="status"]').waitFor()
      assert.equal(await form(page).locator('select[name="department"]').count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })
})
