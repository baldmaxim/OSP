// «Сформировать все» (LiveVorBatch) и фоновый опрос сводки живых ВОР: кнопка блокируется только своим действием пользователя,
// повторный щелчок второго запуска не начинает, ответ опроса, начатого раньше действия, не затирает его результат, а опрос, начавшийся
// во время перечитывания после выпуска, не выдаётся за «не удалось перечитать». Стенд — настоящий экран сотрудника с поддельным
// сервером EstiMat (tests/tender/ui/fake-estimat.js).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const ROUTE = '/tenders/tender-1?tab=package'
const READ_ALERT = 'Не удалось перечитать состояние выпусков. Повторите чтение.'

describe('Живые ВОР: «Сформировать все» и фоновый опрос', { skip: !launch && 'Нет Chromium', timeout: 300000 }, () => {
  let stand, browser
  before(async () => { stand = await startStand(REPO); browser = await chromium.launch({ ...launch, headless: true }) })
  after(async () => { await browser?.close(); await stand?.server.close() })

  const open = async ({ clock = false } = {}) => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width: 1280, height: 900 } })
    const page = await context.newPage(), errors = []
    page.setDefaultTimeout(15000)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()) })
    if (clock) await page.clock.install()
    await page.goto(`${stand.url}?liveVor=1&items=18&cps=2&latency=0&route=${encodeURIComponent(ROUTE)}`, { timeout: 120000 }) // холодный стенд: первая загрузка компилирует модули
    await page.getByRole('button', { name: 'Сформировать все', exact: true }).and(page.locator(':enabled')).waitFor({ timeout: 120000 })
    return { page, errors, close: () => context.close() }
  }
  const all = (page) => page.getByRole('button', { name: 'Сформировать все', exact: true })
  const summaryGets = (page) => page.evaluate(() => window.__estimatState.calls.filter((c) => c.method === 'GET' && c.path.endsWith('/tender-1/live')).length)
  const releasePosts = (page) => page.evaluate(() => window.__estimatState.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/releases')).length)
  // Задержать ровно один следующий ответ сводки; отпускается вызовом window.__held().
  const holdSummary = (page) => page.evaluate(() => {
    const s = window.__estimatState
    window.__held = null
    let once = true
    s.delay = (c) => {
      if (once && c.method === 'GET' && c.path.endsWith('/tender-1/live')) { once = false; return new Promise((resolve) => { window.__held = resolve }) }
      return null
    }
  })
  const held = (page) => page.waitForFunction(() => !!window.__held)

  it('пока идёт фоновый опрос сводки, «Сформировать все» остаётся доступной; двойной щелчок запускает один пакет; ответ прежнего опроса результат не затирает', async () => {
    const { page, errors, close } = await open()
    try {
      await holdSummary(page)
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await held(page)
      assert.equal(await all(page).isEnabled(), true, 'фоновый опрос кнопку не гасит')

      // Два щелчка подряд — один пакет: по одному выпуску на каждую из двух связей.
      await page.evaluate(() => {
        const button = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Сформировать все')
        button.click()
        button.click()
      })
      await page.getByText('Корпус 1: Выпуск сформирован').waitFor()
      await page.getByText('Новая живая ВОР: Выпуск сформирован').waitFor()
      await all(page).and(page.locator(':enabled')).waitFor()
      assert.equal(await releasePosts(page), 2)
      const tree = page.locator('.doc-tree')
      await tree.getByText('Совпадает с выпуском №2', { exact: true }).waitFor()

      // Опрос, начатый до действия, отвечает позже — состоянием «до выпуска»: на экране остаётся результат действия.
      await page.evaluate(async () => {
        const link = window.__estimatState.summary.slots[0].links[0]
        const saved = { lastReleaseId: link.lastReleaseId, releasedToken: link.releasedToken, actuality: link.actuality }
        Object.assign(link, { lastReleaseId: window.__estimatState.releaseId, releasedToken: 'sha256:old', actuality: 'changed' })
        window.__held()
        await new Promise((r) => setTimeout(r, 100))
        Object.assign(link, saved)
      })
      await page.waitForTimeout(200)
      assert.equal(await tree.getByText('Совпадает с выпуском №2', { exact: true }).count(), 1)
      assert.equal(await tree.getByText('Есть изменения', { exact: true }).count(), 0)
      assert.equal(await page.getByRole('alert').filter({ hasText: READ_ALERT }).count(), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('фоновый опрос по расписанию во время перечитывания после выпуска не выдаётся за «не удалось перечитать»', async () => {
    const { page, errors, close } = await open({ clock: true })
    try {
      // Задерживаем перечитывание, которое делает само действие (первое чтение сводки после выпусков).
      await page.evaluate(() => {
        const s = window.__estimatState
        window.__held = null
        let once = true
        s.afterRelease = () => {
          s.delay = (c) => {
            if (once && c.method === 'GET' && c.path.endsWith('/tender-1/live')) { once = false; return new Promise((resolve) => { window.__held = resolve }) }
            return null
          }
        }
      })
      await all(page).click()
      await held(page)
      const before = await summaryGets(page)
      await page.clock.fastForward(61000)
      await page.waitForFunction((n) => window.__estimatState.calls.filter((c) => c.method === 'GET' && c.path.endsWith('/tender-1/live')).length > n, before)
      await page.evaluate(() => window.__held())
      await all(page).and(page.locator(':enabled')).waitFor()
      await page.getByText('Корпус 1: Выпуск сформирован').waitFor()
      assert.equal(await page.getByRole('alert').filter({ hasText: READ_ALERT }).count(), 0)
      assert.equal(await releasePosts(page), 2)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('перечитывание после выпуска не удалось — сообщение «не удалось перечитать» остаётся', async () => {
    const { page, close } = await open()
    try {
      await page.evaluate(() => {
        const s = window.__estimatState
        s.afterRelease = () => { s.fail = (c) => (c.method === 'GET' && c.path.endsWith('/tender-1/live') ? { status: 503, code: 'estimat_unavailable' } : null) }
      })
      await all(page).click()
      await page.getByRole('alert').filter({ hasText: READ_ALERT }).waitFor()
    } finally { await close() }
  })

  it('после неудачного опроса кнопка неактивна, и повторный опрос не открывает её раньше успешного ответа', async () => {
    const { page, errors, close } = await open()
    try {
      await page.evaluate(() => { window.__estimatState.fail = (c) => (c.method === 'GET' && c.path.endsWith('/tender-1/live') ? { status: 503, code: 'estimat_unavailable' } : null) })
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await page.getByRole('alert').filter({ hasText: 'EstiMat временно недоступен' }).first().waitFor()
      assert.equal(await all(page).isDisabled(), true)
      await page.evaluate(() => { window.__estimatState.fail = null })
      await holdSummary(page)
      await page.waitForTimeout(400) // пробуждение по фокусу не чаще раза в 250 мс
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await held(page)
      assert.equal(await all(page).isDisabled(), true, 'сводка ещё не подтверждена')
      await page.evaluate(() => window.__held())
      await all(page).and(page.locator(':enabled')).waitFor()
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
