// Карточка договора: смена ссылки на Signal в окне путей (18.12.2026, волна «Реестр договоров: ДС под договором»; раньше сверку после смены
// ссылки запускал реестр). Стенд — tests/tender/ui/contract-card-stand.html, «сервер сверки» — signal-fake.js (signal=1; signalPending=1 —
// после смены ссылки состояние считается заново по новой ссылке: «conflict» в адресе — противоречие, иначе ссылка принята без номера).
//   • сервер сверяет новую ссылку (POST /api/signal/match по одному договору), сохранение его не ждёт; строка «Путь к Signal»
//     перечитывает данные и показывает новое состояние;
//   • противоречие или найденная папка — сообщение под шапкой «Сверить» / «Позже»: «Сверить» открывает окно сверки этого договора,
//     Escape возвращает фокус на «Сверить», «Позже» убирает сообщение; ссылка принята без замечаний — сообщения нет;
//   • подтверждение с мягким замечанием (корпус, очередь или секция не совпали) — и из окна по сообщению, и из строки «Путь к Signal» —
//     даёт сообщение «Папка в Signal подтверждена» с замечанием, как в реестре; решение в строке (в том числе «Отвязать») прежнее
//     сообщение о сверке снимает;
//   • без права правки Signal, при выключенном сервере сверки и при сбое сервера — сверки нет, сохранение проходит, ошибок нет.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const BASE = 'contracts=30&contractsLawyers=1&contractsPaths=1&contractsDivision=1&latency=0'
const STAND = 'contract-card-stand.html'
const SIGNAL = 'signal=1&signalPending=1'

describe('Карточка договора: сверка после смены ссылки Signal', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 300000 }, () => {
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

  async function open(contract, extra) {
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Europe/Moscow', viewport: { width: 1280, height: 900 } })
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', (d) => d.accept())
    await page.goto(`${stand.url.replace('index.html', STAND)}?${BASE}&contract=${contract}${extra ? `&${extra}` : ''}`)
    await page.locator('.info-row', { hasText: 'Путь к Signal' }).waitFor({ timeout: 120000 })
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  const signalRow = (page) => page.locator('.info-row', { has: page.locator('.info-label', { hasText: /^Путь к Signal$/ }) })
  const calls = (page, filter = () => true) => page.evaluate(() => window.__signal?.calls || []).then((all) => all.filter(filter))
  const matchCalls = (page) => calls(page, (c) => c.method === 'POST' && c.path === '/api/signal/match')
  const doc = (page, id) => page.evaluate((cid) => ({ ...window.__fakeDb.contracts.find((x) => x.id === cid) }), id)
  const setLink = async (page, link) => {
    await signalRow(page).locator('.cd-path-edit').click()
    const pop = page.locator('.apop.dlm-pop')
    await pop.waitFor()
    await pop.locator('.dlm-pop-input').nth(1).fill(link)
    await pop.locator('.dlm-pop-save').click()
    await pop.waitFor({ state: 'detached' })
  }

  it('противоречие: сервер сверил новую ссылку, строка Signal — «противоречие», сообщение с «Сверить» и «Позже»', async () => {
    const { page, errors, close } = await open('ctr-5', SIGNAL)
    try {
      await signalRow(page).locator('.spr-badge').waitFor()
      assert.equal(await signalRow(page).locator('.spr-badge').innerText(), 'сверено 23.11.2026')
      assert.equal(await page.locator('.srd-notice').count(), 0)

      await setLink(page, 'https://signal.su10.ru/folder/conflict-5')
      assert.equal((await doc(page, 'ctr-5')).signal_link, 'https://signal.su10.ru/folder/conflict-5')
      const notice = page.locator('.srd-notice')
      await notice.waitFor({ timeout: 5000 })
      assert.equal(await notice.getAttribute('role'), 'status')
      const text = await notice.innerText()
      assert.match(text, /Ссылка на Signal сохранена/)
      assert.match(text, /Signal: объект папки не совпадает с объектом договора — проверьте/)
      const matches = await matchCalls(page)
      assert.equal(matches.length, 1)
      assert.deepEqual(matches[0].body.contractIds, ['ctr-5'], 'сверяется один — этот — договор')
      // Строка «Путь к Signal» показывает состояние, пересчитанное сервером по новой ссылке.
      await page.waitForFunction(() => /^противоречие/.test(document.querySelector('.info-row .spr-badge')?.textContent || ''))

      // «Сверить» — окно сверки этого договора; Escape — фокус обратно на «Сверить».
      await notice.getByRole('button', { name: 'Сверить' }).click()
      const modal = page.locator('.srd-modal')
      await modal.waitFor()
      await modal.locator('.srd-grid').waitFor()
      assert.match(await modal.locator('.srd-col[aria-label="Договор"]').innerText(), /№ 5\/26/)
      await page.keyboard.press('Escape')
      await modal.waitFor({ state: 'detached' })
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Сверить')
      assert.equal(await notice.count(), 1, 'сообщение осталось')

      // «Позже» убирает сообщение; ссылка и состояние остаются.
      await notice.getByRole('button', { name: 'Позже' }).click()
      await notice.waitFor({ state: 'detached' })
      assert.equal((await doc(page, 'ctr-5')).signal_link, 'https://signal.su10.ru/folder/conflict-5')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('ссылка принята без замечаний — сообщения нет, строка показывает «ссылка принята»; ссылка стёрта — сверка по пустой ссылке, сообщения нет', async () => {
    const { page, errors, close } = await open('ctr-5', SIGNAL)
    try {
      await signalRow(page).locator('.spr-badge').waitFor()
      await setLink(page, 'https://signal.su10.ru/folder/5-27')
      await page.waitForFunction(() => /^ссылка принята, номер в папке не найден$/.test(document.querySelector('.info-row .spr-badge')?.textContent || ''))
      assert.equal(await page.locator('.srd-notice').count(), 0, 'нечего проверять — сообщения нет')
      assert.equal((await matchCalls(page)).length, 1)

      await setLink(page, '')
      await page.waitForFunction(() => window.__signal.calls.filter((c) => c.path === '/api/signal/match').length === 2)
      assert.equal((await doc(page, 'ctr-5')).signal_link, null)
      assert.equal(await page.locator('.srd-notice').count(), 0)
      assert.equal(await signalRow(page).locator('.cd-path-edit').innerText(), 'Указать')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('решение в окне сверки по сообщению: подтверждение обновляет ссылку и строку Signal, сообщение исчезает', async () => {
    // У ctr-8 сервер предлагает папку (сценарий signal-fake.js; без signalPending состояние не пересчитывается по ссылке): после смены
    // ссылки сверка находит её, и сообщение — «Найдена папка».
    const { page, errors, close } = await open('ctr-8', 'signal=1')
    try {
      await signalRow(page).locator('.spr-badge').waitFor()
      assert.match(await signalRow(page).locator('.spr-badge').innerText(), /^предложена папка /)
      await setLink(page, 'https://signal.su10.ru/folder/old-8')
      const notice = page.locator('.srd-notice')
      await notice.waitFor({ timeout: 5000 })
      assert.match(await notice.innerText(), /Найдена папка в Signal: Альфа \/ Северный квартал \/ корп\.6 \/ ДП 8-26/)
      await notice.getByRole('button', { name: 'Сверить' }).click()
      const modal = page.locator('.srd-modal')
      await modal.waitFor()
      await modal.getByRole('button', { name: /Подтвердить|Заменить на предложенную/ }).first().click()
      await modal.waitFor({ state: 'detached' })
      await notice.waitFor({ state: 'detached' })
      assert.match((await doc(page, 'ctr-8')).signal_link, /^https:\/\/signal\.su10\.ru\/folder\//)
      assert.notEqual((await doc(page, 'ctr-8')).signal_link, 'https://signal.su10.ru/folder/old-8', 'ссылка заменена папкой из сверки')
      await page.waitForFunction(() => /^сверено/.test(document.querySelector('.info-row .spr-badge')?.textContent || ''))
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('без права правки Signal, при выключенном сервере сверки и при его сбое: ссылка сохраняется, сверки и сообщения нет, ошибок нет', async () => {
    for (const [name, extra] of [['только просмотр Signal', `${SIGNAL}&signalEdit=0`], ['сервер сверки выключен', 'signal=off'], ['сервер сверки не отвечает', 'signal=down']]) {
      const { page, errors, close } = await open('ctr-8', extra)
      try {
        await setLink(page, 'https://signal.su10.ru/folder/conflict-8')
        assert.equal((await doc(page, 'ctr-8')).signal_link, 'https://signal.su10.ru/folder/conflict-8', name)
        await page.waitForTimeout(300)
        const matches = await matchCalls(page)
        // signal=down: сверка запрошена, сервер ответил 503 — без сообщения; остальные случаи — запроса вообще нет.
        assert.equal(matches.length, name === 'сервер сверки не отвечает' ? 1 : 0, name)
        assert.equal(await page.locator('.srd-notice').count(), 0, name)
        assert.deepEqual(errors, [], name)
      } finally { await close() }
    }
  })

  // ctr-3 — ДС ctr-2 (стенд): у сервера по нему предложена папка с флагом building_mismatch; подтверждение несёт warning.
  const WARN = /Папка в Signal подтверждена[\s\S]*Корпус, очередь или секция не совпали — проверьте/

  it('мягкое замечание корпуса после подтверждения в окне по сообщению: «Папка в Signal подтверждена» с замечанием, без «Сверить»', async () => {
    const { page, errors, close } = await open('ctr-3', 'signal=1')
    try {
      await signalRow(page).locator('.spr-badge').waitFor()
      await setLink(page, 'https://signal.su10.ru/folder/old-3')
      const notice = page.locator('.srd-notice')
      await notice.waitFor({ timeout: 5000 })
      assert.match(await notice.innerText(), /Найдена папка в Signal/)
      await notice.getByRole('button', { name: 'Сверить' }).click()
      const modal = page.locator('.srd-modal')
      await modal.waitFor()
      await modal.getByRole('button', { name: /Подтвердить|Заменить на предложенную/ }).first().click()
      await modal.waitFor({ state: 'detached' })
      const warn = page.locator('.srd-notice.is-warn')
      await warn.waitFor({ timeout: 5000 })
      assert.match(await warn.innerText(), WARN)
      assert.equal(await page.locator('.srd-notice').count(), 1, 'прежнее сообщение заменено, а не дополнено')
      assert.equal(await warn.getByRole('button', { name: 'Сверить' }).count(), 0, 'это уведомление, а не предложение сверить')
      await warn.getByRole('button', { name: 'Понятно' }).click()
      await warn.waitFor({ state: 'detached' })
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('мягкое замечание после подтверждения из строки «Путь к Signal» («Сверить…»): то же сообщение; прежнее сообщение о сверке снято', async () => {
    const { page, errors, close } = await open('ctr-3', 'signal=1')
    try {
      await signalRow(page).locator('.spr-badge').waitFor()
      // Сначала сообщение после смены ссылки — оно должно уйти, когда человек решит в строке.
      await setLink(page, 'https://signal.su10.ru/folder/old-3')
      await page.locator('.srd-notice').waitFor({ timeout: 5000 })
      assert.match(await page.locator('.srd-notice').innerText(), /Найдена папка в Signal/)

      await signalRow(page).locator('button', { hasText: 'Сверить…' }).click()
      const modal = page.locator('.srd-modal')
      await modal.waitFor()
      await modal.getByRole('button', { name: /Подтвердить|Заменить на предложенную/ }).first().click()
      await modal.waitFor({ state: 'detached' })
      const warn = page.locator('.srd-notice.is-warn')
      await warn.waitFor({ timeout: 5000 })
      assert.match(await warn.innerText(), WARN)
      assert.doesNotMatch(await warn.innerText(), /Найдена папка/)
      assert.equal(await page.locator('.srd-notice').count(), 1)
      assert.match((await doc(page, 'ctr-3')).signal_link, /^https:\/\/signal\.su10\.ru\/folder\//)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('решение в строке («Отвязать») снимает прежнее сообщение о сверке; без замечания нового сообщения нет', async () => {
    const { page, errors, close } = await open('ctr-5', SIGNAL)
    try {
      await signalRow(page).locator('.spr-badge').waitFor()
      await setLink(page, 'https://signal.su10.ru/folder/conflict-5')
      const notice = page.locator('.srd-notice')
      await notice.waitFor({ timeout: 5000 })
      await signalRow(page).locator('button', { hasText: 'Отвязать' }).click()
      await signalRow(page).locator('button', { hasText: 'Да, отвязать' }).click()
      await notice.waitFor({ state: 'detached' })
      await page.waitForFunction(() => window.__fakeDb.contracts.find((c) => c.id === 'ctr-5').signal_link === null)
      assert.equal(await signalRow(page).locator('.cd-path-edit').innerText(), 'Указать')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
