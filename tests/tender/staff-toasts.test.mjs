// Плашки экрана тендера сотрудника (CopyToast.showToast, из прототипа r2): сохранение ссылки «Сводной КП», добавление файла в
// «Итоговый документ», выгрузка расценки работ. Плашка — только после удавшегося действия, одна на действие, поверх окошка, в обеих
// темах и на телефоне не выходит за экран; область для диктора (role="status", aria-live) стоит в странице раньше первого текста.
// Копирование (copyWithToast) проверяют participant-files.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const SUMMARY = 'Ссылка на сводную КП сохранена'
const FINAL = 'Файл добавлен в итоговый документ'
const FULL = 'Расценки работ выгружены в Excel'
const UNPRICED = 'Работы без цены выгружены в Excel'
const REGION = '#osp-copy-toast [role="status"][aria-live="polite"]'
const pdf = (name) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.4 ${name}`) })

describe('Плашки экрана тендера сотрудника', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 900000 }, () => {
  let stand
  let browser
  before(async () => { stand = await startStand(REPO); browser = await chromium.launch({ ...launch, headless: true }) })
  after(async () => { await browser?.close(); await stand?.server.close() })

  async function open(query, route, { width = 1280, height = 900, ready = '.tsc-head' } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Europe/Moscow', viewport: { width, height }, acceptDownloads: true })
    const page = await context.newPage()
    page.setDefaultTimeout(20000)
    // Все появившиеся плашки: сколько и с каким текстом.
    await page.addInitScript(() => {
      window.__toasts = []
      new MutationObserver((list) => {
        for (const m of list) {
          for (const n of m.addedNodes) {
            if (n.nodeType !== 1) continue
            for (const t of n.matches('.copy-toast') ? [n] : n.querySelectorAll('.copy-toast')) window.__toasts.push(t.textContent.trim())
          }
        }
      }).observe(document, { childList: true, subtree: true })
    })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('dialog', (d) => d.accept())
    await page.goto(`${stand.url}?route=${encodeURIComponent(route)}&screen=1&cps=6&latency=0&${query}`, { timeout: 120000 })
    await page.locator(ready).first().waitFor({ timeout: 120000 })
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  const toasts = (page) => page.evaluate(() => window.__toasts)
  const forget = async (page) => {
    await page.locator('.copy-toast').waitFor({ state: 'detached' })
    await page.evaluate(() => { window.__toasts = [] })
  }
  const toast = async (page, message) => {
    const el = page.locator(`${REGION} .copy-toast`, { hasText: message })
    await el.waitFor()
    return el
  }
  // Плашка целиком на экране, мышь проходит сквозь неё, лежит выше окошка.
  const fits = async (page, el) => {
    await page.waitForTimeout(200) // появление — 0,16 с
    const m = await el.evaluate((t) => {
      const r = t.getBoundingClientRect()
      const s = getComputedStyle(t)
      const pop = document.querySelector('.tsc-pop')
      return {
        left: r.left, right: r.right, top: r.top, bottom: r.bottom, w: window.innerWidth, h: window.innerHeight,
        pointer: s.pointerEvents, z: Number(s.zIndex), popZ: pop ? Number(getComputedStyle(pop).zIndex) : 0,
      }
    })
    assert.ok(m.left >= 0 && m.right <= m.w && m.top >= 0 && m.bottom <= m.h, `плашка на экране: ${JSON.stringify(m)}`)
    assert.equal(m.pointer, 'none')
    assert.ok(m.z > m.popZ, `плашка выше окошка: ${m.z} и ${m.popZ}`)
  }
  const kpToolbar = (page) => page.locator('.proposals-toolbar')

  it('«Сводная КП»: плашка после сохранения ссылки; без изменений и при отказе записи её нет; область для диктора стоит раньше текста', async () => {
    const { page, errors, close } = await open('items=90', '/tenders/tender-1?tab=kp')
    try {
      await kpToolbar(page).waitFor()
      // До первого действия область уже в странице и пуста.
      await page.locator(REGION).waitFor({ state: 'attached' })
      assert.equal(await page.locator(REGION).evaluate((el) => el.textContent), '')
      await page.locator(REGION).evaluate((el) => { el.dataset.before = '1' })

      const pop = page.getByRole('group', { name: 'Ссылка на сводную КП' })
      const save = async (value) => {
        await pop.getByRole('textbox').fill(value)
        await pop.getByRole('button', { name: 'Сохранить' }).click()
      }
      await kpToolbar(page).getByRole('button', { name: /^Сводная КП/ }).click()
      assert.deepEqual(await toasts(page), [], 'открытие окошка — не действие')
      await save('https://example.invalid/kp-1')
      await pop.waitFor({ state: 'detached' })
      const el = await toast(page, SUMMARY)
      assert.equal(await page.locator(`${REGION}[data-before="1"] .copy-toast`).count(), 1, 'текст появился в заранее стоявшей области')
      await fits(page, el)
      assert.deepEqual(await toasts(page), [SUMMARY])
      await forget(page)

      // Ничего не поменяли — записи нет и плашки нет.
      const edit = kpToolbar(page).getByRole('button', { name: 'Изменить ссылку на сводную КП' })
      await edit.click()
      await pop.getByRole('button', { name: 'Сохранить' }).click()
      await pop.waitFor({ state: 'detached' })
      await page.waitForTimeout(300)
      assert.deepEqual(await toasts(page), [])

      // Отказ записи — ошибка в окошке, плашки нет.
      await page.evaluate(() => { window.__fakeErrors = { ...(window.__fakeErrors || {}), tenders: { code: '42501', message: 'permission denied for table tenders' } } })
      await edit.click()
      await save('https://example.invalid/kp-2')
      await pop.getByRole('alert').waitFor()
      await page.waitForTimeout(300)
      assert.deepEqual(await toasts(page), [])

      // Повтор после восстановления — одна плашка.
      await page.evaluate(() => { window.__fakeErrors = { ...(window.__fakeErrors || {}), tenders: null } })
      await pop.getByRole('button', { name: 'Сохранить' }).click()
      await pop.waitFor({ state: 'detached' })
      await toast(page, SUMMARY)
      assert.deepEqual(await toasts(page), [SUMMARY])
      await forget(page)

      // Ссылку удалили (пустое поле): запись проходит, но «сохранена» не говорим (прототип r2).
      await edit.click()
      await save('')
      await pop.waitFor({ state: 'detached' })
      await kpToolbar(page).getByRole('button', { name: /^Сводная КП/ }).waitFor()
      assert.equal(await page.evaluate(() => window.__fakeDb.tenders.find((t) => t.id === 'tender-1').summary_proposal_link), null)
      await page.waitForTimeout(300)
      assert.deepEqual(await toasts(page), [])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Итоговый документ»: один тост на несколько файлов поверх окошка; при ошибке хотя бы одного файла тоста нет', async () => {
    const { page, errors, close } = await open('items=90&screenDone=1&screenFinal=1', '/tenders/tender-1?tab=kp')
    try {
      await kpToolbar(page).getByRole('button', { name: /^Итоговый документ/ }).click()
      const pop = page.getByRole('group', { name: 'Итоговый документ' })
      await pop.getByText('Протокол выбора подрядчика.pdf').waitFor()
      const input = pop.locator('input[type="file"]')
      await input.setInputFiles([pdf('один.pdf'), pdf('два.pdf')])
      const el = await toast(page, FINAL)
      await fits(page, el)
      await pop.getByText('два.pdf').waitFor()
      assert.deepEqual(await toasts(page), [FINAL])
      assert.equal(await pop.count(), 1, 'окошко остаётся открытым')
      await forget(page)

      // Файл не прошёл проверку.
      await input.setInputFiles([pdf('запуск.exe')])
      await pop.getByText('исполняемые файлы запрещены', { exact: false }).waitFor()
      await page.waitForTimeout(300)
      assert.deepEqual(await toasts(page), [])

      // Один из двух файлов хранилище не приняло.
      await page.evaluate(() => {
        const real = window.fetch
        window.fetch = (url, init) => (String(url).includes('bad.pdf') && init?.method === 'PUT'
          ? Promise.resolve(new Response(null, { status: 500 })) : real(url, init))
      })
      await input.setInputFiles([pdf('good.pdf'), pdf('bad.pdf')])
      await pop.getByText('bad.pdf — не удалось загрузить', { exact: false }).waitFor()
      await pop.getByText('good.pdf').first().waitFor()
      await page.waitForTimeout(300)
      assert.deepEqual(await toasts(page), [])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  const download = async (page, name) => {
    const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name }).click()])
    return file.suggestedFilename()
  }

  it('расценка работ: тосты полной выгрузки и «только без цены»; выгружать нечего — тоста нет', async () => {
    const { page, errors, close } = await open('works=1&items=30', '/tenders/tender-p?tab=anl&sub=works', { ready: '[data-wp-table]' })
    try {
      assert.match(await download(page, 'Скачать Excel'), /^Расценки работ_/)
      await fits(page, await toast(page, FULL))
      assert.deepEqual(await toasts(page), [FULL])
      await forget(page)

      assert.match(await download(page, 'Нерасценённые работы в Excel'), /^Работы без цены_/)
      await toast(page, UNPRICED)
      assert.deepEqual(await toasts(page), [UNPRICED])
      await forget(page)

      // Расцениваем все шесть работ.
      const fields = page.locator('[data-wp-table] tbody tr input[aria-label^="Цена за единицу:"]')
      assert.equal(await fields.count(), 6)
      for (let i = 0; i < 6; i += 1) {
        await fields.nth(i).focus()
        await page.waitForTimeout(60)
        await fields.nth(i).fill('10')
        await fields.nth(i).press('Enter')
        await page.waitForTimeout(150)
      }
      await page.getByRole('button', { name: 'Расценены (6)', exact: true }).waitFor()
      await page.getByRole('button', { name: 'Нерасценённые работы в Excel' }).click()
      await page.getByText('Все работы расценены — выгружать нечего.').waitFor()
      await page.waitForTimeout(300)
      assert.deepEqual(await toasts(page), [])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  for (const theme of ['light', 'dark']) {
    it(`телефон 390, тема ${theme}: самая длинная плашка выгрузки помещается на экране`, async () => {
      const { page, errors, close } = await open('works=1&items=30', '/tenders/tender-p?tab=anl&sub=works',
        { width: 390, height: 844, ready: '[data-wp-table]' })
      try {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await download(page, 'Нерасценённые работы в Excel')
        const el = await toast(page, UNPRICED)
        await fits(page, el)
        const box = await el.boundingBox()
        assert.ok(box.height < 40, `в одну строку: ${JSON.stringify(box)}`)
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    })
  }
})
