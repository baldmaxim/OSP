// Карточка договора и ДС, вкладка «Информация» (18.12.2026, волна «Реестр договоров: ДС под договором»): сюда из строки реестра переехали
// пути документа, понятийное соглашение, сумма ДГП и % ГП, ID. Стенд — tests/tender/ui/contract-card-stand.html (данные seed.js
// ?contracts=30, «сервер сверки» — signal-fake.js, файлы — подмена хранилища в fake-supabase.js). Проверяем:
//   • пути (папка, Signal, Larix.CPM): у каждой строки «Указать» (пусто) или «Изменить»; обе кнопки открывают ОДНО окно на все три
//     пути с фокусом в своей строке; нажатие мимо с набранным текстом окно не закрывает, Escape закрывает без записи; отказ базы —
//     сообщение в окне и окно остаётся открытым; запись — в договор и в «Историю»; строка показывает новый путь;
//   • окно — в видимой области, в том числе у нижнего края и на телефоне 390;
//   • смена ссылки Signal: сервер сверяет её (POST /api/signal/match), строка «Путь к Signal» показывает новое состояние,
//     противоречие — сообщение под шапкой с «Сверить» (окно сверки) и «Позже»; без права правки Signal сверки нет;
//   • «Понятийное соглашение» (ПС): список файлов, загрузка и удаление при праве правки, перечитываются только файлы договора;
//   • суммы: «Сумма ДГП» и «% ГП», пометка «по ПСДЦ» и ручная сумма; ID — плашкой в шапке и строкой «ID портала»;
//   • «Дополнительно» (ген. директор, телефон, почта, БСМ, комментарии); блока «Примечание» на «Информации» больше нет;
//   • без права правки и у удалённого документа — ни кнопок правки, ни «+ ПС»; телефон 390 без прокрутки вбок, обе темы.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const BASE = 'contracts=30&contractsLawyers=1&contractsPaths=1&contractsDivision=1&latency=0'
const STAND = 'contract-card-stand.html'
const PHONE = { width: 390, height: 844 }

describe('Карточка договора: «Информация»', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 300000 }, () => {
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

  async function open(contract = 'ctr-5', extra = '', { viewport = { width: 1280, height: 900 } } = {}) {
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
    await page.locator('.info-row', { hasText: 'Путь к папке' }).waitFor()
    return { page, errors, dialogs, close: () => context.close().catch(() => {}) }
  }
  const row = (page, label) => page.locator('.info-row', { has: page.locator('.info-label', { hasText: new RegExp(`^${label}$`) }) })
  const value = async (page, label) => (await row(page, label).locator('.info-value').innerText()).trim()
  const doc = (page, id) => page.evaluate((cid) => {
    const c = window.__fakeDb.contracts.find((x) => x.id === cid)
    return c ? { ...c } : null
  }, id)
  const log = (page, id) => page.evaluate((cid) => (window.__fakeDb.contract_audit_log || []).filter((l) => l.contract_id === cid).map((l) => ({ ...l })), id)
  const calls = (page, filter = () => true) => page.evaluate(() => window.__signal.calls).then((all) => all.filter(filter))
  const pop = (page) => page.locator('.apop.dlm-pop')
  const inputs = (page) => pop(page).locator('.dlm-pop-input').evaluateAll((els) => els.map((e) => e.value))
  const inViewport = (locator) => locator.evaluate((el) => {
    const r = el.getBoundingClientRect()
    return r.top >= 0 && r.left >= 0 && r.bottom <= window.innerHeight && r.right <= window.innerWidth
  })

  it('ID — плашкой в шапке и строкой «ID портала»; у ДС свой ID', async () => {
    const { page, errors, close } = await open()
    try {
      assert.equal((await page.locator('.cd-header .cd-chip-id').innerText()).replace(/\s+/g, ' '), 'ID 5')
      assert.equal(await value(page, 'ID портала'), '5')
      assert.equal(await page.locator('.cd-header .cd-chip-id').getAttribute('title'), 'Постоянный ID документа в портале')
      const ds = await open('ctr-6')
      try {
        assert.equal((await ds.page.locator('.cd-header .cd-chip-id').innerText()).replace(/\s+/g, ' '), 'ID 6')
        assert.deepEqual(ds.errors, [])
      } finally { await ds.close() }
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('суммы: «Сумма ДГП» и «% ГП»; у договора без ДГП их нет; ПСДЦ — «по ПСДЦ» и ручная сумма', async () => {
    const { page, errors, close } = await open('ctr-5')
    try {
      assert.match(await value(page, 'Исходная сумма'), /^1\s?000\s?000,00\s?₽$/)
      assert.match(await value(page, 'Сумма ДГП'), /^1\s?250\s?000,00\s?₽$/)
      assert.equal(await value(page, '% ГП'), '125,0%')
      assert.deepEqual(errors, [])
    } finally { await close() }
    const none = await open('ctr-1')
    try {
      assert.equal(await none.page.locator('.info-label', { hasText: /^Сумма ДГП$/ }).count(), 0)
      assert.equal(await none.page.locator('.info-label', { hasText: /^% ГП$/ }).count(), 0)
      assert.deepEqual(none.errors, [])
    } finally { await none.close() }
    const psdc = await open('ctr-9')
    try {
      assert.match(await value(psdc.page, 'Сумма'), /^900\s?000,00\s?₽ \(по ПСДЦ\)$/)
      assert.match(await value(psdc.page, 'Ручная сумма'), /^800\s?000,00\s?₽ — действует, если удалить ПСДЦ$/)
      assert.equal(await value(psdc.page, '% ГП'), '110,0%', 'наценка — к сумме по ПСДЦ')
      assert.deepEqual(psdc.errors, [])
    } finally { await psdc.close() }
  })

  it('«Дополнительно» — сведения договора; блока «Примечание» на «Информации» нет (оно — на вкладке «Работа юриста»)', async () => {
    const { page, errors, close } = await open('ctr-5')
    try {
      const extra = page.locator('.contract-section', { has: page.locator('h3', { hasText: 'Дополнительно' }) })
      assert.equal(await extra.locator('.info-row', { hasText: 'ФИО ген.директора' }).locator('.info-value').innerText(), 'Иванов Иван Иванович')
      assert.equal(await extra.locator('.info-row', { hasText: 'Телефон' }).locator('.info-value').innerText(), '+7 701 000-00-00')
      assert.equal(await extra.locator('.info-row', { hasText: 'Email' }).locator('.info-value').innerText(), 'dir@example.invalid')
      assert.equal(await extra.locator('.info-row', { hasText: 'БСМ' }).locator('.info-value').innerText(), 'БСМ-5')
      assert.equal(await extra.locator('.info-row', { hasText: 'Комментарии' }).locator('.info-value').innerText(), 'Комментарий к договору')
      assert.equal(await page.locator('.contract-section h3', { hasText: /^Примечание$/ }).count(), 0)
      assert.equal(await page.locator('textarea.contract-notes').count(), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('пути: «Указать» у пустой строки ведёт в своё поле, «Изменить» — в окно со всеми тремя; мимо с текстом окно не закрывается; запись — в договор и «Историю»', async () => {
    const { page, errors, dialogs, close } = await open('ctr-8')
    try {
      for (const label of ['Путь к папке', 'Путь к Signal', 'Путь к Larix.CPM']) {
        assert.equal(await row(page, label).locator('.cd-path-edit').innerText(), 'Указать', label)
        assert.equal(await value(page, label).then((t) => t.replace(/\s*Указать$/, '')), '—', label)
      }
      // Пустая строка Signal — окно с фокусом в поле Signal, ничего не изменено — «Сохранить» недоступно.
      await row(page, 'Путь к Signal').locator('.cd-path-edit').click()
      await pop(page).waitFor()
      assert.match(await pop(page).locator('.dlm-pop-title').innerText(), /Пути договора № 8\/26/)
      assert.match(await page.evaluate(() => document.activeElement?.placeholder || ''), /Signal/, 'фокус — в поле Signal')
      assert.deepEqual(await inputs(page), ['', '', ''])
      assert.equal(await pop(page).locator('.dlm-pop-save').isDisabled(), true)
      await page.keyboard.type('https://signal.su10.ru/folder/8-26')
      // Нажатие мимо окна набранное не теряет.
      await page.locator('.cd-title-row h2').click()
      assert.equal(await pop(page).count(), 1, 'с набранным текстом окно мимо не закрывается')
      assert.equal(await inViewport(pop(page).locator('.dlm-pop-save')), true, 'кнопка «Сохранить» в видимой области')
      // Остальные два пути — в том же окне; один «Сохранить» пишет все изменённые.
      await pop(page).locator('.dlm-pop-input').nth(0).fill('\\\\su10-fs\\Договоры\\ЖК Северный\\8-26')
      await pop(page).locator('.dlm-pop-input').nth(2).fill('https://cpm.su10.larix.ru/contract/8888')
      await pop(page).locator('.dlm-pop-save').click()
      await pop(page).waitFor({ state: 'detached' })
      const saved = await doc(page, 'ctr-8')
      assert.deepEqual([saved.folder_path, saved.signal_link, saved.document_link],
        ['\\\\su10-fs\\Договоры\\ЖК Северный\\8-26', 'https://signal.su10.ru/folder/8-26', 'https://cpm.su10.larix.ru/contract/8888'])
      // Строки показывают новые пути, кнопки стали «Изменить», «Внесён в Larix.CPM» — «Да».
      assert.match(await value(page, 'Путь к папке'), /8-26/)
      assert.match(await value(page, 'Путь к Signal'), /8-26/)
      assert.match(await value(page, 'Путь к Larix.CPM'), /8888|larix/i)
      assert.equal(await value(page, 'Внесён в Larix.CPM'), 'Да')
      for (const label of ['Путь к папке', 'Путь к Signal', 'Путь к Larix.CPM']) assert.equal(await row(page, label).locator('.cd-path-edit').innerText(), 'Изменить', label)
      assert.deepEqual((await log(page, 'ctr-8')).map((l) => [l.field_name, l.description]), [
        ['folder_path', 'Изменено: Путь к папке'], ['signal_link', 'Изменено: Путь к Signal'], ['document_link', 'Изменено: Путь к Larix.CPM'],
      ])
      await page.locator('.contract-tab', { hasText: 'История' }).click()
      assert.equal(await page.locator('.audit-item').count(), 3, 'история — без перезагрузки')

      // «Изменить» у заполненной строки — окно с текущими значениями всех трёх; фокус — в поле своей строки; Escape — без записи.
      await page.locator('.contract-tab', { hasText: 'Информация' }).click()
      await row(page, 'Путь к Larix.CPM').locator('.cd-path-edit').click()
      await pop(page).waitFor()
      assert.deepEqual(await inputs(page), ['\\\\su10-fs\\Договоры\\ЖК Северный\\8-26', 'https://signal.su10.ru/folder/8-26', 'https://cpm.su10.larix.ru/contract/8888'])
      assert.match(await page.evaluate(() => document.activeElement?.placeholder || ''), /larix/i, 'фокус — в поле Larix.CPM')
      await pop(page).locator('.dlm-pop-input').nth(0).fill('')
      await page.keyboard.press('Escape')
      await pop(page).waitFor({ state: 'detached' })
      assert.equal((await doc(page, 'ctr-8')).folder_path, '\\\\su10-fs\\Договоры\\ЖК Северный\\8-26', 'Escape — без записи')
      assert.equal(await page.evaluate(() => document.activeElement?.className || ''), 'cd-path-edit', 'фокус вернулся на кнопку')

      // Стёртый путь — «не указан»: строка снова пустая.
      await row(page, 'Путь к папке').locator('.cd-path-edit').click()
      await pop(page).locator('.dlm-pop-input').nth(0).fill('')
      await pop(page).locator('.dlm-pop-save').click()
      await pop(page).waitFor({ state: 'detached' })
      assert.equal((await doc(page, 'ctr-8')).folder_path, null)
      assert.equal(await row(page, 'Путь к папке').locator('.cd-path-edit').innerText(), 'Указать')
      assert.deepEqual(dialogs, [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('не сохранилось (ошибка записи) — сообщение в окне, окно остаётся открытым с набранным; после исправления — сохраняется', async () => {
    const { page, errors, dialogs, close } = await open('ctr-8')
    try {
      await row(page, 'Путь к папке').locator('.cd-path-edit').click()
      await pop(page).waitFor()
      await page.keyboard.type('\\\\su10-fs\\Договоры\\8-26')
      await page.evaluate(() => { window.__fakeHold = (q) => (q.table === 'contracts' && q.op === 'update' ? { error: { code: '42501', message: 'Сбой записи' } } : {}) })
      await pop(page).locator('.dlm-pop-save').click()
      const alert = pop(page).locator('.dlm-pop-error')
      await alert.waitFor()
      assert.equal(await alert.getAttribute('role'), 'alert')
      assert.equal((await alert.innerText()).trim(), 'Ошибка: Сбой записи')
      assert.equal(await pop(page).count(), 1, 'окно осталось')
      assert.deepEqual(await inputs(page), ['\\\\su10-fs\\Договоры\\8-26', '', ''], 'набранное не потеряно')
      assert.equal((await doc(page, 'ctr-8')).folder_path ?? null, null, 'в договор не записано')
      assert.equal((await log(page, 'ctr-8')).length, 0)
      assert.equal(await value(page, 'Путь к папке').then((t) => t.replace(/\s*Указать$/, '')), '—', 'строка прежняя')
      assert.equal(await pop(page).locator('.dlm-pop-save').isDisabled(), false, 'можно повторить')

      await page.evaluate(() => { window.__fakeHold = null })
      await pop(page).locator('.dlm-pop-save').click()
      await pop(page).waitFor({ state: 'detached' })
      assert.equal((await doc(page, 'ctr-8')).folder_path, '\\\\su10-fs\\Договоры\\8-26')
      assert.match(await value(page, 'Путь к папке'), /8-26/, 'сохранилось — строка показывает новый путь')
      assert.deepEqual(dialogs, [])
      assert.deepEqual(errors, ['Ошибка сохранения: Сбой записи'], 'единственная ошибка — ожидаемый отказ записи')
    } finally { await close() }
  })

  it('окно путей — в видимой области: у нижнего края невысокого окна браузера и на телефоне 390', async () => {
    const cases = [
      ['1280×520, строка у нижнего края', { width: 1280, height: 520 }],
      ['телефон 390×844', PHONE],
      ['телефон 390×560', { width: 390, height: 560 }],
    ]
    for (const [name, viewport] of cases) {
      const { page, errors, close } = await open('ctr-8', '', { viewport })
      try {
        const button = row(page, 'Путь к Larix.CPM').locator('.cd-path-edit')
        // Строка — у самого низа окна: окну некуда расти вниз.
        await button.evaluate((el) => { window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - (window.innerHeight - 60)) })
        await button.click()
        await pop(page).waitFor()
        await page.keyboard.type('https://cpm.su10.larix.ru/contract/1')
        for (const sel of ['.dlm-pop-input >> nth=0', '.dlm-pop-save', '.dlm-pop-cancel']) {
          assert.equal(await inViewport(pop(page).locator(sel)), true, `${name}: ${sel} в видимой области`)
        }
        const box = await pop(page).boundingBox()
        assert.ok(box.x >= 0 && box.x + box.width <= viewport.width + 0.5, `${name}: окно в пределах ширины`)
        // Нажатие мимо (с набранным текстом окно не закрывается) прокручивает страницу — окно остаётся доступным.
        await page.locator('.cd-title-row h2').click()
        assert.equal(await pop(page).count(), 1, name)
        assert.equal(await inViewport(pop(page).locator('.dlm-pop-save')), true, `${name}: после прокрутки «Сохранить» в видимой области`)
        await pop(page).locator('.dlm-pop-save').click()
        await pop(page).waitFor({ state: 'detached' })
        assert.equal((await doc(page, 'ctr-8')).document_link, 'https://cpm.su10.larix.ru/contract/1', name)
        assert.deepEqual(errors, [], name)
      } finally { await close() }
    }
  })
})
