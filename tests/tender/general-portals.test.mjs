// «Общая информация» (/general): блок «Наши порталы» под карточками разделов.
//   • десять порталов в трёх группах по назначению — название и описание; карточка целиком — ссылка
//     в новой вкладке без доступа к окну портала;
//   • адрес на странице не показывается (ни текстом, ни подсказкой title);
//   • название крупнее и жирнее описания, без значка-стрелки; при наведении карточка выделяется —
//     рамка и цвет названия меняются;
//   • на телефоне — один столбец, без прокрутки страницы вбок.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const PORTALS = [
  ['FOT', 'https://fot.su10.ru/'],
  ['Signal', 'https://docs.sgnl.pro/'],
  ['Payhub', 'https://payhub.su10.ru/'],
  ['АВТО', 'https://auto.su10.ru/'],
  ['Larix', 'https://cpm.su10.larix.ru/'],
  ['BillHub', 'https://rp.su10.ru/'],
  ['Финансовый портал', 'https://fin.su10.ru/'],
  ['Estimat', 'https://estimat.su10.ru/'],
  ['Обработка РД (web)', 'https://vibe.cloud-ip.cc/'],
  ['Garanthub', 'https://garant.su10.ru/'],
]

const GROUPS = ['Сотрудникам и документообороту', 'Договоры и финансы', 'Сметы, документация и гарантия']
const launch = browserLaunchOptions()

describe('Общая информация: наши порталы', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 300000 }, () => {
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

  async function openGeneral(viewport) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(`${stand.url}?route=/general&latency=0&shell=1`)
    await page.locator('.portal-card').first().waitFor({ timeout: 120000 })
    return { page, errors, close: () => context.close().catch(() => {}) }
  }

  it('названия — ссылки в новой вкладке, адресов на странице нет, при наведении выделяются', async () => {
    const { page, errors, close } = await openGeneral({ width: 1400, height: 900 })
    try {
      const links = await page.locator('.portal-card').evaluateAll((list) => list.map((a) => ({
        text: a.querySelector('.portal-name').textContent.trim(), href: a.href, target: a.target, rel: a.rel, title: a.title,
      })))
      assert.deepEqual(links.map((l) => [l.text, l.href]), PORTALS)
      for (const l of links) {
        assert.equal(l.target, '_blank', l.text)
        assert.match(l.rel, /noopener/, l.text)
        assert.equal(l.title, '', `${l.text}: адрес не показывается и подсказкой`)
      }
      assert.deepEqual(await page.locator('.portal-group-title').allInnerTexts(), GROUPS)
      assert.equal(await page.locator('.portal-description').count(), PORTALS.length)
      const text = await page.locator('.portals').innerText()
      for (const [, url] of PORTALS) {
        assert.ok(!text.includes(new URL(url).host), `адрес ${url} не виден на странице`)
      }
      assert.ok(!text.includes('ravek'), 'старый адрес BillHub не используется')

      assert.equal(await page.locator('.portal-card svg').count(), 0, 'без стрелки у названия')
      const view = await page.locator('.portal-card').first().evaluate((a) => {
        const name = getComputedStyle(a.querySelector('.portal-name'))
        const desc = getComputedStyle(a.querySelector('.portal-description'))
        return {
          nameSize: parseFloat(name.fontSize), descSize: parseFloat(desc.fontSize),
          nameWeight: Number(name.fontWeight), descWeight: Number(desc.fontWeight),
        }
      })
      assert.ok(view.nameSize > view.descSize, `название крупнее описания: ${view.nameSize} / ${view.descSize}`)
      assert.ok(view.nameWeight > view.descWeight, 'название жирнее описания')

      const larix = page.locator('.portal-card', { hasText: 'Larix' })
      const look = () => larix.evaluate((a) => ({
        border: getComputedStyle(a).borderColor,
        color: getComputedStyle(a.querySelector('.portal-name')).color,
      }))
      const before = await look()
      await larix.hover()
      await page.waitForTimeout(250)
      const hovered = await look()
      assert.notEqual(hovered.color, before.color, 'цвет названия меняется')
      assert.notEqual(hovered.border, before.border, 'рамка карточки выделяется')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('телефон: порталы в один столбец, страница не прокручивается вбок', async () => {
    const { page, errors, close } = await openGeneral({ width: 360, height: 800 })
    try {
      const lefts = await page.locator('.portal-item').evaluateAll((list) => list.map((li) => Math.round(li.getBoundingClientRect().left)))
      assert.equal(new Set(lefts).size, 1, `один столбец: ${lefts}`)
      const side = await page.evaluate(() => {
        const main = document.querySelector('.main-content')
        return Math.max(document.documentElement.scrollWidth - window.innerWidth, main.scrollWidth - main.clientWidth)
      })
      assert.ok(side <= 0, `прокрутка вбок: ${side}px`)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })
})
