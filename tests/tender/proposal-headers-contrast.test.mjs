// «Сводные КП»: текст шапок сводной матрицы и таблицы позиций читается в обеих темах — не ниже 4,5:1 (с учётом прозрачности текста и
// заливки поверх подложки). Шапки с ручным цветом компании — proposal-marks-ui.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
// Наименьший контраст у каждого вида текста шапки: { класс: отношение }.
const contrastOf = (page, table) => page.locator(`${table} thead`).first().evaluate((head) => {
  const parse = (s) => {
    let x = s.match(/^rgba?\(([^)]+)\)/)
    if (x) { const p = x[1].split(/[, /]+/).map(Number); return { c: p.slice(0, 3), a: p[3] ?? 1 } }
    x = s.match(/^color\(srgb ([^)]+)\)/)
    const p = x[1].split(/[ /]+/).map(Number)
    return { c: p.slice(0, 3).map((v) => v * 255), a: p[3] ?? 1 }
  }
  const over = (top, a, under) => top.map((v, i) => v * a + under[i] * (1 - a))
  const lum = (c) => {
    const [r, g, b] = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const backdrop = (el) => {
    const layers = []
    for (let n = el; n; n = n.parentElement) { const b = parse(getComputedStyle(n).backgroundColor); if (b.a > 0) layers.push(b); if (b.a === 1) break }
    return layers.reverse().reduce((under, b) => over(b.c, b.a, under), [255, 255, 255])
  }
  const out = {}
  for (const el of head.querySelectorAll('*')) {
    if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue
    if (el.closest('.psmt-th-cp-remove')) continue // крестик виден только при наведении
    let opacity = 1
    for (let n = el; n && n !== head; n = n.parentElement) opacity *= Number(getComputedStyle(n).opacity)
    const bg = backdrop(el)
    const fg = parse(getComputedStyle(el).color)
    const [a, b] = [lum(over(fg.c, fg.a * opacity, bg)), lum(bg)].sort((p, q) => q - p)
    const key = [...el.classList].join('.') || `${el.tagName.toLowerCase()} «${el.textContent.trim().slice(0, 20)}»`
    out[key] = Math.min(out[key] ?? 99, Math.round((a + 0.05) / (b + 0.05) * 100) / 100)
  }
  return out
})

describe('«Сводные КП»: контраст шапок таблиц', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 180000 }, () => {
  let stand
  let browser
  before(async () => { stand = await startStand(REPO); browser = await chromium.launch({ ...launch, headless: true }) })
  after(async () => { await browser?.close(); await stand?.server.close() })

  // canEdit=0 — без кнопок выбора цвета: даты в шапке тогда берут цвет из общих правил.
  for (const [name, query] of [['с правом правки', ''], ['только просмотр', '&canEdit=0']]) {
    it(`${name}: обе таблицы, обе темы — не ниже 4,5:1`, async () => {
      const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } })
      await page.goto(`${stand.url}?route=${encodeURIComponent('/tenders/tender-1?tab=kp')}&screen=1&items=30&cps=4&latency=0${query}`)
      await page.locator('.proposals-summary-matrix-table thead').first().waitFor({ timeout: 120000 })
      const low = []
      for (const table of ['.proposals-summary-matrix-table', '.proposals-table']) {
        if (table === '.proposals-table') {
          const part = page.locator('.doc-tree-child')
          if (await part.count()) await part.first().click()
          await page.locator('.proposals-table thead').first().waitFor({ timeout: 30000 })
        }
        for (const theme of ['light', 'dark']) {
          await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
          await page.waitForTimeout(250)
          const all = await contrastOf(page, table)
          assert.ok(Object.keys(all).length >= 3, `${table}: шапка прочитана`)
          for (const [k, v] of Object.entries(all)) if (v < 4.5) low.push(`${table.slice(1)}, ${theme}, ${k}: ${v}`)
        }
      }
      assert.deepEqual(low, [])
      await page.close()
    })
  }
})
