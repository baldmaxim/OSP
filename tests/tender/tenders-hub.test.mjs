// Хаб «Тендеры» (/tenders) по макету su10 «Список»: баннер «Реестр тендеров» и список разделов (src/pages/tenders-hub,
// общие примитивы — src/shared/ui). Стенд tests/tender/ui с оболочкой (shell=1&sidebar=1), Chromium.
// Данные: tendersDept=mixed&tenders=40&items=20&cps=2&latency=0&kpReview=1&matTenders=1 — у администратора ОС «в работе» 2,
// ГО 4, совместных 2, прочих 2, ВОРы «в работе» 10, КП «на проверке» 6 (ненулевое предупреждение), «ожидают КП» 0 (проверка
// приглушения нуля). При tenders=12 у ОС нет тендеров «в работе» — баннер «0 в работе».
// Роли — asRole=go_dept&noView=… как в tender-dept-rights.test.mjs. Числа читаются по data-counter (ключи
// fetchTenderHubCounters), а не по подписям. Сбои счётчиков — window.__fakeHold только для запросов хаба.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const REM = 16
const DATA = 'tendersDept=mixed&items=20&cps=2&kpReview=1&matTenders=1'
const hubQuery = ({ tenders = 40, latency = 0, role = '' } = {}) =>
  ['route=/tenders', DATA, `tenders=${tenders}`, `latency=${latency}`, 'shell=1', 'sidebar=1', role].filter(Boolean).join('&')
const HUB = hubQuery()
const ALL_DEPT_SECTIONS = ['tenders_dept_construction', 'tenders_dept_warranty', 'tenders_dept_joint', 'tenders_dept_other']
// Роль, которой отмечены только перечисленные направления; extra — какие из особых прав («ВОРы и РД», «Тендеры на материалы») оставить.
const only = (depts = [], extra = []) => `asRole=go_dept&noView=${[
  ...ALL_DEPT_SECTIONS.filter((s) => !depts.includes(s.replace('tenders_dept_', ''))),
  ...['vors', 'tenders_materials'].filter((s) => !extra.includes(s)),
].join(',')}`
const ROWS = [
  ['/vors', 'ВОРы и РД'],
  ['/tenders/materials', 'Тендеры на материалы'],
  ['/cost-plans', 'Планы затрат'],
  ['/kp-review', 'Проверка КП'],
]
const THEMES = ['light', 'dark']

describe('Хаб «Тендеры» /tenders: баннер и список разделов', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 1800000 }, () => {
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

  // Помощники страницы: разбор цвета (rgb(), color(srgb …)), наложение прозрачного слоя, фон элемента с учётом предков,
  // контраст по WCAG. Устанавливаются в страницу как window.__h.
  const helpers = () => {
    const parse = (css) => {
      let m = /^rgba?\(([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+%?))?\)$/.exec(css.trim())
      if (m) return [+m[1], +m[2], +m[3], m[4] == null ? 1 : (m[4].endsWith('%') ? parseFloat(m[4]) / 100 : +m[4])]
      m = /^color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)(?: \/ ([\d.e-]+%?))?\)$/.exec(css.trim())
      if (m) return [+m[1] * 255, +m[2] * 255, +m[3] * 255, m[4] == null ? 1 : (m[4].endsWith('%') ? parseFloat(m[4]) / 100 : +m[4])]
      m = /^#([\da-f]{6})$/i.exec(css.trim())
      if (m) return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16), 1]
      throw new Error(`цвет не разобран: ${css}`)
    }
    const over = (top, bottom) => {
      const a = top[3] + bottom[3] * (1 - top[3])
      return [0, 1, 2].map((i) => (top[i] * top[3] + bottom[i] * bottom[3] * (1 - top[3])) / a).concat(a)
    }
    const lum = ([r, g, b]) => {
      const f = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
    }
    const ratio = (fg, bg) => {
      const [hi, lo] = [lum(fg), lum(bg)].sort((x, y) => y - x)
      return (hi + 0.05) / (lo + 0.05)
    }
    // Фон элемента: его слой поверх слоёв предков до первого непрозрачного.
    const bgOf = (el) => {
      const layers = []
      for (let node = el; node; node = node.parentElement) {
        layers.push(parse(getComputedStyle(node).backgroundColor))
        if (layers[layers.length - 1][3] >= 1) break
      }
      return layers.reduceRight((acc, layer) => (acc ? over(layer, acc) : layer), null)
    }
    const contrast = (el, bg = bgOf(el)) => ratio(over(parse(getComputedStyle(el).color), bg), bg)
    // Фон баннера — градиент от --bg-secondary к смеси акцента (10%) с ним: возвращает оба края.
    const bannerEnds = () => {
      const root = getComputedStyle(document.documentElement)
      const secondary = parse(root.getPropertyValue('--bg-secondary'))
      const accent = parse(root.getPropertyValue('--sh-accent'))
      return [secondary, over([accent[0], accent[1], accent[2], 0.1], secondary)]
    }
    return { parse, over, ratio, bgOf, contrast, bannerEnds }
  }

  // Открыть хаб. theme — data-theme и localStorage.theme до загрузки; collapsed — свёрнутое меню; touch — телефон с касанием.
  // ready: false — не ждать загрузки счётчиков (состояния «загрузка», сбои).
  async function open(query = HUB, { viewport = { width: 1600, height: 1000 }, theme = 'light', collapsed = false, touch = false, init, ready = true } = {}) {
    const context = await browser.newContext({
      locale: 'ru-RU',
      viewport,
      ...(touch ? { hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : {}),
    })
    await context.addInitScript(`window.__h = (${helpers.toString()})()`)
    await context.addInitScript(({ t, c }) => {
      try {
        localStorage.setItem('theme', t)
        localStorage.setItem('sidebar:collapsed', c ? '1' : '0')
      } catch { /* хранилище закрыто */ }
      const apply = () => document.documentElement?.setAttribute('data-theme', t)
      apply()
      document.addEventListener('DOMContentLoaded', apply)
    }, { t: theme, c: collapsed })
    const page = await context.newPage()
    const errors = []
    const pageErrors = []
    page.on('pageerror', (e) => { errors.push(e.message); pageErrors.push(e.message) })
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    await page.addInitScript(() => {
      window.__queries = []
      window.__fakeHold = ({ table, op, cols, filters }) => { window.__queries.push({ table, op, cols, filters: JSON.parse(JSON.stringify(filters || [])) }); return {} }
    })
    if (init) await page.addInitScript(init)
    await page.goto(`${stand.url}?${query}`)
    if (ready) await hubReady(page)
    return { page, context, errors, pageErrors, close: () => context.close().catch(() => {}) }
  }
  // Хаб показан и счётчики загрузились: список без aria-busy, чипы с числами.
  const hubReady = async (page) => {
    await page.locator('.thp .sh-link-list').waitFor({ timeout: 120000 })
    await page.waitForFunction(() => document.querySelector('.thp .sh-link-list') && !document.querySelector('.thp [aria-busy="true"]')
      && document.querySelector('.thp .sh-count-chip__value') && document.querySelector('.thp [data-counter="bannerInWork"]'), null, { timeout: 60000 })
    await page.evaluate(() => document.fonts.ready)
  }
  const queries = (page) => page.evaluate(() => window.__queries)

  // Числа по data-counter: первое число в тексте элемента; «— подпись» без числа — null.
  const readCounters = (page) => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.thp [data-counter]')].map((el) => {
    const m = el.textContent.match(/\d+(?:[\s  ]\d{3})*/)
    return [el.dataset.counter, m ? parseInt(m[0].replace(/\D/g, ''), 10) : null]
  })))

  // Ожидаемые числа по данным стенда (те же условия, что у tenderCounters.js); allowed — направления роли.
  const expectedCounters = (page, allowed) => page.evaluate((depts) => {
    const db = window.__fakeDb
    const live = db.tenders.filter((t) => !t.deleted_at)
    const main = (d) => live.filter((t) => t.tender_type === 'main' && t.department === d)
    const construction = main('construction')
    const materials = live.filter((t) => t.tender_type === 'materials' && t.department === 'construction')
    const by = (rows, field, value) => rows.filter((t) => (value === null ? t[field] == null : t[field] === value)).length
    const out = {}
    const dept = (key, d) => { if (depts.includes(d)) out[key] = by(main(d), 'status', 'Идет тендерная процедура') }
    dept('constructionInProgress', 'construction')
    dept('warrantyInProgress', 'warranty')
    dept('jointInProgress', 'joint')
    dept('otherInProgress', 'other')
    // КП: тендер — во встроенной строке файла (у части КП стенда направления нет). Все четыре направления — без отбора.
    const everything = depts.length === 4
    out.kpPending = db.tender_proposal_files
      .filter((f) => f.file_kind === 'commercial_proposal' && f.review_required === true && f.review_status === 'pending'
        && (everything || depts.includes(f.tenders?.department))).length
    if (depts.includes('construction')) {
      out.vorNotStarted = construction.filter((t) => t.vor_status == null || t.vor_status === 'not_started').length
      out.vorInProgress = by(construction, 'vor_status', 'in_progress')
      out.costPlanNotStarted = construction.filter((t) => t.cost_plan_status == null || t.cost_plan_status === 'not_started').length
      out.costPlanInProgress = by(construction, 'cost_plan_status', 'in_progress')
      out.costPlanAwaitingKp = by(construction, 'cost_plan_status', 'awaiting_kp')
      out.materialsNotStarted = by(materials, 'status', 'Не начат')
      out.materialsInProgress = by(materials, 'status', 'В работе')
    }
    return out
  }, allowed)

  // Имена ссылок из дерева доступности (Chromium ставит пробел перед скрытой запятой — сводим к «Название, 5 в работе»).
  async function linkNames(page) {
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Accessibility.enable')
    const { nodes } = await cdp.send('Accessibility.getFullAXTree')
    return nodes.filter((n) => n.role?.value === 'link' && n.name?.value)
      .map((n) => n.name.value.replace(/\s+,/g, ',').replace(/\s+:/g, ':').replace(/[ \s]+/g, ' ').trim())
  }

  // Геометрия хаба: корень, область страницы (.main-content без отступов), баннер, карточка списка и строки.
  const measure = (page) => page.evaluate(() => {
    const r = (el) => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height } }
    const hub = document.querySelector('.thp')
    const main = document.querySelector('.main-content')
    const mcs = getComputedStyle(main)
    const area = {
      left: main.getBoundingClientRect().left + parseFloat(mcs.paddingLeft),
      right: main.getBoundingClientRect().left + main.clientWidth - parseFloat(mcs.paddingRight),
    }
    const card = document.querySelector('.thp .sh-link-list__items')
    const textClipped = [...hub.querySelectorAll('.sh-link-list__title, .sh-count-chip, .sh-link-banner__title, .sh-link-banner__cta, .thp-inwork')]
      .filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className)
    return {
      hub: r(hub),
      area,
      banner: r(document.querySelector('.thp .sh-link-banner')),
      card: r(card),
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      mainOverflow: main.scrollWidth - main.clientWidth,
      textClipped,
      rows: [...document.querySelectorAll('.thp .sh-link-list__item')].map((li) => {
        const chips = [...li.querySelectorAll('.sh-count-chip')]
        return {
          title: li.querySelector('.sh-link-list__title').textContent,
          row: r(li.querySelector('a')),
          titleBox: r(li.querySelector('.sh-link-list__title')),
          icon: r(li.querySelector('.sh-link-list__icon')),
          go: r(li.querySelector('.sh-link-list__go')),
          chips: chips.map(r),
        }
      }),
    }
  })

  // Чипы под названием (узко) или в одной строке с ним (широко) и не выходят за карточку.
  function assertChips(m, below, at) {
    for (const row of m.rows) {
      const where = `${at}: ${row.title}`
      assert.ok(row.chips.length > 0, `${where}: чипы есть`)
      for (const chip of row.chips) {
        assert.ok(chip.right <= m.card.right + 0.5 && chip.left >= m.card.left - 0.5, `${where}: чип внутри карточки`)
        if (below) assert.ok(chip.top >= row.titleBox.bottom - 1, `${where}: чипы под названием ${JSON.stringify({ chip, title: row.titleBox })}`)
        else assert.ok(chip.top < row.titleBox.bottom && chip.bottom > row.titleBox.top, `${where}: чипы в строке с названием ${JSON.stringify({ chip, title: row.titleBox })}`)
      }
      if (below) assert.ok(row.go.top < row.chips[0].top, `${where}: стрелка в первой строке`)
      else assert.ok(row.go.left >= row.chips[row.chips.length - 1].right - 1, `${where}: стрелка правее чипов`)
    }
  }

  // ── Состав и ссылки ─────────────────────────────────────────────────────────────────────────────────────────
  it('баннер — одна ссылка в реестр: «Реестр тендеров», «N в работе», «Открыть реестр»; без button, вложенных ссылок и названий направлений', async () => {
    const { page, errors, close } = await open()
    try {
      const banner = page.locator('.thp .sh-link-banner')
      assert.equal(await banner.evaluate((el) => el.tagName), 'A')
      assert.equal(await banner.getAttribute('href'), '/tenders/construction')
      assert.equal(await page.locator('.thp > a').count(), 1, 'баннер — единственная ссылка вне списка')
      assert.equal(await banner.locator('button, a, [role="button"]').count(), 0, 'нет button и вложенных ссылок')
      assert.equal(await banner.locator('.sh-link-banner__cta').evaluate((el) => el.tagName), 'SPAN', '«Открыть реестр» — span внутри ссылки')
      assert.equal(await banner.locator('.sh-link-banner__title').innerText(), 'Реестр тендеров')
      assert.equal((await banner.locator('.sh-link-banner__cta').textContent()).trim(), 'Открыть реестр')
      const text = await banner.evaluate((el) => el.textContent.replace(/\s+/g, ' '))
      assert.match(text, /(^|[\s,])2 в работе/, 'ОС «в работе» на данных стенда — 2')
      assert.doesNotMatch(text, /Основное строительство|\bОС\b|Гарантийный|Совместные|Прочее/, 'направления в баннере не называются')
      assert.deepEqual(await readCounters(page).then((c) => c.bannerInWork), 2)
      // Подсказки: у ссылки — куда делись остальные направления; у строки «в работе» — разбивка (прежний формат).
      assert.match(await banner.getAttribute('title'), /переключателем в шапке реестра/)
      assert.equal(await page.locator('.thp [data-counter="bannerInWork"]').getAttribute('title'),
        'В статусе «Идет тендерная процедура». По направлениям: ОС — 2, ГО — 4, Совместные — 2, Прочее — 2')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('разделы — четыре ссылки в порядке макета с нужными адресами; ссылок на ГО, совместные и прочие нет; заголовки h2 «Тендеры» и h3 «Разделы»', async () => {
    const { page, errors, close } = await open()
    try {
      const list = page.locator('.thp nav[aria-label="Разделы тендеров"]')
      assert.equal(await list.locator('ul > li').count(), 4)
      assert.equal(await list.locator('li > a').count(), 4)
      assert.equal(await list.locator('button, a a').count(), 0)
      const links = await list.locator('li > a').evaluateAll((els) => els.map((a) => [a.getAttribute('href'), a.querySelector('.sh-link-list__title').textContent]))
      assert.deepEqual(links, ROWS)
      for (const gone of ['warranty', 'joint', 'other']) {
        assert.equal(await page.locator(`.thp a[href$="/tenders/${gone}"]`).count(), 0, `${gone} — ссылки-карточки нет`)
      }
      assert.equal(await page.locator('.thp a').count(), 5, 'баннер и четыре раздела — других ссылок нет')
      assert.equal(await page.locator('.thp p, .thp small').count(), 0, 'без описаний и поясняющих плашек')
      assert.deepEqual(await page.locator('.thp h2').allInnerTexts(), ['Тендеры'])
      assert.deepEqual(await page.locator('.thp h3').allInnerTexts(), ['Разделы'])
      assert.equal(await page.locator('.thp [role="status"]').count(), 0, 'сообщений о сбое нет')
      // Значки разделов — плитки IconTile, четыре тона макета, скрыты от диктора.
      const tones = await list.locator('.ic-tile').evaluateAll((els) => els.map((el) => [el.className.match(/ic-tile--(\w+)/)[1], el.getAttribute('aria-hidden')]))
      assert.deepEqual(tones, [['sky', 'true'], ['violet', 'true'], ['teal', 'true'], ['amber', 'true']])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('доступные имена: баннер и строки читаются раздельно — название, затем чипы («ВОРы и РД, 10 в работе, 0 не начаты»)', async () => {
    const { page, errors, close } = await open()
    try {
      const names = await linkNames(page)
      for (const expected of [
        'Реестр тендеров, 2 в работе, Открыть реестр',
        'ВОРы и РД, 10 в работе, 0 не начаты',
        'Тендеры на материалы, 0 в работе, 10 не начаты',
        'Планы затрат, 0 в работе, 0 не начаты, 0 ожидают КП',
        'Проверка КП, 6 на проверке',
      ]) assert.ok(names.includes(expected), `нет имени «${expected}» среди ${JSON.stringify([...new Set(names)])}`)
      assert.equal(await page.locator('.thp .sh-link-list__icon[aria-hidden="true"], .thp .sh-link-list__go[aria-hidden="true"]').count(), 8, 'значки и стрелки скрыты от диктора')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('числа — по data-counter (ключи сервиса): все двенадцать у администратора совпадают с данными стенда, баннер = ОС «в работе»', async () => {
    const { page, errors, close } = await open()
    try {
      const counters = await readCounters(page)
      const expected = await expectedCounters(page, ['construction', 'warranty', 'joint', 'other'])
      assert.deepEqual(Object.keys(counters).sort(), [...Object.keys(expected).filter((k) => !/^(warranty|joint|other|construction)InProgress$/.test(k)), 'bannerInWork'].sort(),
        'на странице — чипы разделов и строка баннера; направления только в подсказке')
      for (const [key, value] of Object.entries(counters)) {
        if (key === 'bannerInWork') assert.equal(value, expected.constructionInProgress, 'баннер — тендеры ОС')
        else assert.equal(value, expected[key], key)
      }
      assert.ok(counters.kpPending > 0 && counters.vorInProgress > 0, 'на стенде есть ненулевые числа')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  // ── Ширина и раскладка ───────────────────────────────────────────────────────────────────────────────────
  for (const [width, height] of [[1920, 1080], [1366, 768]]) {
    for (const theme of THEMES) {
      it(`${width}×${height}, ${theme === 'light' ? 'светлая' : 'тёмная'} тема: хаб не шире 78rem и по центру области; баннер и список по краям; чипы в строке с названием; без прокрутки и обрезки`, async () => {
        const { page, errors, close } = await open(HUB, { viewport: { width, height }, theme })
        try {
          const m = await measure(page)
          const at = `${width}×${height} ${theme}`
          assert.ok(m.hub.width <= 78 * REM + 0.5, `${at}: ширина хаба ${m.hub.width}`)
          const free = m.area.right - m.area.left
          assert.ok(Math.abs(m.hub.width - Math.min(free, 78 * REM)) <= 1, `${at}: хаб занимает область, но не больше 78rem: ${m.hub.width} из ${free}`)
          assert.ok(Math.abs((m.hub.left - m.area.left) - (m.area.right - m.hub.right)) <= 1, `${at}: поля слева и справа равны: ${m.hub.left - m.area.left} / ${m.area.right - m.hub.right}`)
          if (free > 78 * REM + 2) assert.ok(m.hub.left - m.area.left > 1, `${at}: при свободном месте хаб по центру, а не у края`)
          for (const box of [m.banner, m.card]) {
            assert.ok(Math.abs(box.left - m.hub.left) <= 1 && Math.abs(box.right - m.hub.right) <= 1, `${at}: баннер и список по краям хаба`)
          }
          assertChips(m, false, at)
          assert.ok(m.docOverflow <= 0 && m.mainOverflow <= 0, `${at}: горизонтальная прокрутка ${m.docOverflow} / ${m.mainOverflow}`)
          assert.deepEqual(m.textClipped, [], `${at}: обрезанный текст`)
          assert.deepEqual(errors, [])
        } finally { await close() }
      })
    }
  }

  for (const theme of THEMES) {
    it(`телефон 390×844, ${theme === 'light' ? 'светлая' : 'тёмная'} тема: чипы под названием, стрелка в первой строке; без прокрутки; цели касания не ниже 44px`, async () => {
      const { page, errors, close } = await open(HUB, { viewport: { width: 390, height: 844 }, theme, touch: true })
      try {
        const m = await measure(page)
        assert.ok(m.hub.width <= 36 * REM, `хаб уже 36rem: ${m.hub.width}`)
        assertChips(m, true, `390 ${theme}`)
        assert.ok(m.docOverflow <= 0 && m.mainOverflow <= 0, `горизонтальная прокрутка ${m.docOverflow} / ${m.mainOverflow}`)
        assert.deepEqual(m.textClipped, [], 'обрезанный текст')
        for (const row of m.rows) assert.ok(row.row.height >= 44, `строка «${row.title}» ${row.row.height}px`)
        const cta = await page.locator('.thp .sh-link-banner__cta').evaluate((el) => el.getBoundingClientRect().height)
        assert.ok(cta >= 44, `«Открыть реестр» ${cta}px`)
        // Заголовок «Тендеры» под мобильной панелью портала, а не под ней.
        const title = await page.locator('.thp .thp-title').evaluate((el) => el.getBoundingClientRect().top)
        assert.ok(title >= 52, `заголовок ниже панели (52px): ${title}`)
        assert.deepEqual(errors, [])
      } finally { await close() }
    })
  }

  it('меню: 1024×768 с развёрнутым меню, 1366×768 со свёрнутым, 768×1024 (меню-ящик) — без прокрутки и обрезки; чипы по фактической ширине хаба', async () => {
    const cases = [
      { name: '1024×768, меню развёрнуто', viewport: { width: 1024, height: 768 } },
      { name: '1366×768, меню свёрнуто', viewport: { width: 1366, height: 768 }, collapsed: true },
      { name: '768×1024, меню-ящик', viewport: { width: 768, height: 1024 } },
    ]
    for (const item of cases) {
      const { page, errors, close } = await open(HUB, { viewport: item.viewport, collapsed: item.collapsed })
      try {
        const m = await measure(page)
        assert.ok(m.hub.width <= 78 * REM + 0.5, `${item.name}: ширина хаба ${m.hub.width}`)
        assert.ok(Math.abs((m.hub.left - m.area.left) - (m.area.right - m.hub.right)) <= 1, `${item.name}: поля равны`)
        assertChips(m, m.hub.width <= 36 * REM, `${item.name} (хаб ${Math.round(m.hub.width)}px)`)
        assert.ok(m.docOverflow <= 0 && m.mainOverflow <= 0, `${item.name}: горизонтальная прокрутка ${m.docOverflow} / ${m.mainOverflow}`)
        assert.deepEqual(m.textClipped, [], `${item.name}: обрезанный текст`)
        if (item.collapsed) assert.equal(await page.locator('.sidebar').evaluate((el) => Math.round(el.getBoundingClientRect().width)), 52, 'меню свёрнуто')
        assert.deepEqual(errors, [])
      } finally { await close() }
    }
  })

  // ── Декор и тема ──────────────────────────────────────────────────────────────────────────────────────────
  it('декор: встроенный рисунок (один svg), без img и url(); aria-hidden, pointer-events: none; текст баннера не перекрыт', async () => {
    const { page, errors, close } = await open()
    try {
      const result = await page.locator('.thp .sh-link-banner').evaluate((banner) => {
        const root = banner.querySelector('.sh-blueprint')
        const all = [root, ...root.querySelectorAll('*')]
        const urls = []
        for (const el of all) {
          for (const pseudo of [null, '::before', '::after']) {
            const cs = getComputedStyle(el, pseudo)
            for (const prop of ['backgroundImage', 'maskImage', 'webkitMaskImage', 'borderImageSource', 'listStyleImage', 'content']) {
              if (/url\(/i.test(cs[prop] || '')) urls.push(`${el.className} ${pseudo} ${prop}`)
            }
          }
        }
        const title = banner.querySelector('.sh-link-banner__title').getBoundingClientRect()
        const hit = document.elementFromPoint(title.left + title.width / 2, title.top + title.height / 2)
        return {
          media: banner.querySelectorAll('svg:not(.sh-link-banner__cta svg, .sh-blueprint svg), img, image, picture, canvas, object, embed, video').length,
          decorSvg: root.querySelectorAll('svg').length,
          decorMedia: root.querySelectorAll('img, image, picture, canvas, object, embed, video').length,
          html: /<img|<image|url\(|data:/i.test(root.outerHTML),
          urls,
          ariaHidden: root.getAttribute('aria-hidden'),
          pointerEvents: getComputedStyle(root).pointerEvents,
          textOnTop: !!hit && !!hit.closest('.sh-link-banner__text'),
          decorBehindText: all.every((el) => !el.contains(hit)),
        }
      })
      assert.equal(result.media, 0, 'в баннере нет картинок (кроме стрелки кнопки и рисунка декора)')
      assert.equal(result.decorSvg, 1, 'в декоре ровно один встроенный svg (рисунок заказчика)')
      assert.equal(result.decorMedia, 0, 'в декоре нет img, image, picture, canvas, object, embed, video')
      assert.equal(result.html, false, 'разметка декора без img, url(, data:')
      assert.deepEqual(result.urls, [], 'url() в стилях декора')
      assert.equal(result.ariaHidden, 'true')
      assert.equal(result.pointerEvents, 'none')
      assert.ok(result.textOnTop && result.decorBehindText, 'название баннера над декором')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('тема: линии декора и фон баннера в тёмной теме отличаются от светлой; заголовки и текст баннера — контраст не ниже 4,5:1 в обеих темах', async () => {
    const seen = {}
    for (const theme of THEMES) {
      const { page, errors, close } = await open(HUB, { theme })
      try {
        seen[theme] = await page.evaluate(() => {
          const { contrast, bannerEnds, bgOf } = window.__h
          const banner = document.querySelector('.thp .sh-link-banner')
          const decor = banner.querySelector('.sh-blueprint')
          const ends = bannerEnds()
          const onBanner = (el) => Math.min(...ends.map((bg) => contrast(el, bg)))
          return {
            lines: getComputedStyle(decor).color,
            bannerBg: getComputedStyle(banner).backgroundImage,
            title: onBanner(banner.querySelector('.sh-link-banner__title')),
            inWork: onBanner(banner.querySelector('.thp-inwork')),
            h2: contrast(document.querySelector('.thp .thp-title')),
            h3: contrast(document.querySelector('.thp .thp-sections-title')),
            rowTitles: [...document.querySelectorAll('.thp .sh-link-list__title')].map((el) => contrast(el)),
            cardBg: bgOf(document.querySelector('.thp .sh-link-list__items')).slice(0, 3).map(Math.round).join(','),
          }
        })
        assert.deepEqual(errors, [])
      } finally { await close() }
    }
    assert.notEqual(seen.light.lines, seen.dark.lines, 'цвет линий декора зависит от темы')
    assert.notEqual(seen.light.bannerBg, seen.dark.bannerBg, 'фон баннера зависит от темы')
    assert.notEqual(seen.light.cardBg, seen.dark.cardBg, 'карточка списка зависит от темы')
    for (const theme of THEMES) {
      const s = seen[theme]
      for (const [name, value] of Object.entries({ title: s.title, inWork: s.inWork, h2: s.h2, h3: s.h3, ...Object.fromEntries(s.rowTitles.map((v, i) => [`строка ${i + 1}`, v])) })) {
        assert.ok(value >= 4.5, `${theme}: контраст «${name}» ${value.toFixed(2)}`)
      }
    }
  })

  for (const theme of THEMES) {
    it(`контраст текста чипов всех тонов (число и подпись) не ниже 4,5:1, ${theme === 'light' ? 'светлая' : 'тёмная'} тема — в покое и при наведении строки`, async () => {
      const { page, errors, close } = await open(HUB, { theme })
      try {
        const measureRow = (index) => page.evaluate((i) => {
          const { contrast } = window.__h
          const li = document.querySelectorAll('.thp .sh-link-list__item')[i]
          return [...li.querySelectorAll('.sh-count-chip')].map((chip) => ({
            key: chip.dataset.counter,
            kind: chip.className.match(/sh-count-chip--(\w+)/)[1],
            label: contrast(chip.querySelector('.sh-count-chip__label')),
            value: contrast(chip.querySelector('.sh-count-chip__value')),
          }))
        }, index)
        const seenKinds = new Set()
        for (const hover of [false, true]) {
          for (let i = 0; i < ROWS.length; i += 1) {
            if (hover) {
              await page.locator('.thp .sh-link-list__item > a').nth(i).hover()
              await page.waitForTimeout(350) // переход фона строки 0.16s
            } else {
              await page.mouse.move(0, 0)
              await page.waitForTimeout(100)
            }
            for (const chip of await measureRow(i)) {
              seenKinds.add(chip.kind)
              assert.ok(chip.label >= 4.5 && chip.value >= 4.5,
                `${theme}${hover ? ', наведение' : ''}: «${chip.key}» (${chip.kind}) подпись ${chip.label.toFixed(2)}, число ${chip.value.toFixed(2)}`)
            }
          }
        }
        for (const kind of ['accent', 'neutral', 'warn', 'zero']) assert.ok(seenKinds.has(kind), `на стенде есть чип «${kind}»`)
        assert.deepEqual(errors, [])
      } finally { await close() }
    })
  }

  it('предупреждения на ненулевых данных: «на проверке» — светлая: фон rgba(217, 119, 6, 0.12), весь текст #92400e; тёмная: фон rgba(245, 158, 11, 0.16), подпись #fbbf24, число #fcd34d', async () => {
    const warn = async (theme) => {
      const { page, errors, close } = await open(HUB, { theme })
      try {
        const info = await page.locator('.thp [data-counter="kpPending"]').evaluate((chip) => ({
          value: chip.querySelector('.sh-count-chip__value').textContent,
          bg: getComputedStyle(chip).backgroundColor,
          label: getComputedStyle(chip.querySelector('.sh-count-chip__label')).color,
          number: getComputedStyle(chip.querySelector('.sh-count-chip__value')).color,
          kind: chip.className,
        }))
        assert.deepEqual(errors, [])
        return info
      } finally { await close() }
    }
    const light = await warn('light')
    assert.ok(Number(light.value) > 0 && /--warn\b/.test(light.kind), `ненулевое предупреждение: ${JSON.stringify(light)}`)
    assert.equal(light.bg, 'rgba(217, 119, 6, 0.12)')
    assert.equal(light.label, 'rgb(146, 64, 14)')
    assert.equal(light.number, 'rgb(146, 64, 14)')
    const dark = await warn('dark')
    assert.equal(dark.bg, 'rgba(245, 158, 11, 0.16)')
    assert.equal(dark.label, 'rgb(251, 191, 36)')
    assert.equal(dark.number, 'rgb(252, 211, 77)')
  })

  it('нули — приглушённо, без opacity; «0 в работе» на баннере (tenders=12: у ОС нет тендеров в работе) — цветом темы --text-secondary', async () => {
    for (const theme of THEMES) {
      const { page, errors, close } = await open(hubQuery({ tenders: 12 }), { theme })
      try {
        const info = await page.evaluate(() => {
          const { contrast, bannerEnds } = window.__h
          const opacities = (el) => { const out = []; for (let n = el; n && n.tagName !== 'BODY'; n = n.parentElement) out.push(getComputedStyle(n).opacity); return out }
          const zero = [...document.querySelectorAll('.thp .sh-count-chip--zero')].map((chip) => ({
            key: chip.dataset.counter,
            opacities: opacities(chip),
            label: contrast(chip.querySelector('.sh-count-chip__label')),
            value: contrast(chip.querySelector('.sh-count-chip__value')),
          }))
          const row = document.querySelector('.thp [data-counter="bannerInWork"]')
          return {
            zero,
            row: row.textContent.replace(/\s+/g, ' ').trim(),
            rowColor: getComputedStyle(row).color,
            textSecondary: getComputedStyle(document.documentElement).getPropertyValue('--text-secondary').trim(),
            rowOpacities: opacities(row),
            rowContrast: Math.min(...bannerEnds().map((bg) => contrast(row, bg))),
            title: row.getAttribute('title'),
          }
        })
        assert.ok(info.zero.length >= 2, `${theme}: на стенде есть нулевые чипы: ${info.zero.length}`)
        for (const chip of info.zero) {
          assert.ok(chip.opacities.every((o) => o === '1'), `${theme}: «${chip.key}» opacity ${chip.opacities}`)
          assert.ok(chip.label >= 4.5 && chip.value >= 4.5, `${theme}: «${chip.key}» контраст ${chip.label.toFixed(2)} / ${chip.value.toFixed(2)}`)
        }
        assert.match(info.row, /(^|[\s,])0 в работе/, `${theme}: «0 в работе» показан (не скрыт): «${info.row}»`)
        assert.ok(info.rowOpacities.every((o) => o === '1'), `${theme}: строка баннера без opacity`)
        const hex = info.textSecondary.replace('#', '')
        assert.equal(info.rowColor, `rgb(${[0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`, `${theme}: ноль — цвет --text-secondary`)
        assert.ok(info.rowContrast >= 4.5, `${theme}: контраст «0 в работе» ${info.rowContrast.toFixed(2)}`)
        assert.match(info.title, /ОС — 0/)
        assert.deepEqual(errors, [])
      } finally { await close() }
    }
  })

  // ── Фокус ─────────────────────────────────────────────────────────────────────────────────────────────────
  it('видимый фокус: Tab по баннеру и строкам — контур 2px; у баннера снаружи (offset 2px), у строк внутри карточки (offset < 0) и не обрезан', async () => {
    const { page, errors, close } = await open()
    try {
      const focused = () => page.evaluate(() => {
        const el = document.activeElement
        const cs = getComputedStyle(el)
        const rect = el.getBoundingClientRect()
        const main = document.querySelector('.main-content').getBoundingClientRect()
        return {
          cls: el.className,
          href: el.getAttribute('href'),
          visible: el.matches(':focus-visible'),
          outlineWidth: parseFloat(cs.outlineWidth),
          outlineStyle: cs.outlineStyle,
          outlineOffset: parseFloat(cs.outlineOffset),
          inMain: rect.left - Math.max(0, parseFloat(cs.outlineOffset)) - parseFloat(cs.outlineWidth) >= main.left,
        }
      })
      await page.locator('.thp').scrollIntoViewIfNeeded()
      // Первая вкладка с клавиатуры — на ссылки меню; идём Tab до баннера.
      let at
      for (let i = 0; i < 40; i += 1) {
        await page.keyboard.press('Tab')
        at = await focused()
        if (/sh-link-banner/.test(at.cls)) break
      }
      assert.match(at.cls, /sh-link-banner/, 'до баннера дошли по Tab')
      assert.equal(at.href, '/tenders/construction')
      assert.ok(at.visible && at.outlineStyle === 'solid' && at.outlineWidth >= 2, `баннер: ${JSON.stringify(at)}`)
      assert.equal(at.outlineOffset, 2, 'у баннера контур снаружи')
      assert.ok(at.inMain, 'контур баннера не выходит за область страницы')
      for (const [href] of ROWS) {
        await page.keyboard.press('Tab')
        at = await focused()
        assert.equal(at.href, href)
        assert.ok(at.visible && at.outlineStyle === 'solid' && at.outlineWidth >= 2, `строка ${href}: ${JSON.stringify(at)}`)
        assert.ok(at.outlineOffset < 0, `строка ${href}: контур внутри карточки (offset ${at.outlineOffset})`)
      }
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  // ── Состояния ─────────────────────────────────────────────────────────────────────────────────────────────
  it('загрузка (latency=3000): заглушки чипов и строки «в работе», aria-busy у списка; размеры баннера и строк после загрузки не меняются', async () => {
    const { page, errors, close } = await open(hubQuery({ latency: 3000 }), { ready: false })
    try {
      await page.locator('.thp .sh-link-list[aria-busy="true"]').waitFor({ timeout: 60000 })
      const state = () => page.evaluate(() => {
        const box = (el) => { const b = el.getBoundingClientRect(); return [Math.round(b.width * 10) / 10, Math.round(b.height * 10) / 10] }
        return {
          banner: box(document.querySelector('.thp .sh-link-banner')),
          meta: box(document.querySelector('.thp .sh-link-banner__meta')),
          rows: [...document.querySelectorAll('.thp .sh-link-list__item > a')].map(box),
          loadingChips: [...document.querySelectorAll('.thp .sh-count-chip--loading')].map((el) => [el.getAttribute('aria-hidden'), el.textContent, el.dataset.counter]),
          loadingInWork: [...document.querySelectorAll('.thp .thp-inwork--loading')].map((el) => el.getAttribute('aria-hidden')),
          inWork: document.querySelectorAll('.thp [data-counter="bannerInWork"]').length,
          values: document.querySelectorAll('.thp .sh-count-chip__value').length,
          busy: document.querySelector('.thp nav').getAttribute('aria-busy'),
        }
      })
      const before = await state()
      assert.equal(before.busy, 'true')
      assert.equal(before.loadingChips.length, 8, 'по чипу на каждый счётчик раздела: 2 + 2 + 3 + 1')
      assert.ok(before.loadingChips.every(([hidden, text]) => hidden === 'true' && text === ''), 'заглушки скрыты от диктора и пусты')
      assert.deepEqual(before.loadingChips.map((c) => c[2]), ['vorInProgress', 'vorNotStarted', 'materialsInProgress', 'materialsNotStarted',
        'costPlanInProgress', 'costPlanNotStarted', 'costPlanAwaitingKp', 'kpPending'])
      assert.deepEqual(before.loadingInWork, ['true'], 'на месте строки «в работе» — заглушка')
      assert.equal(before.inWork, 0)
      assert.equal(before.values, 0)
      await hubReady(page)
      const after = await state()
      assert.equal(after.busy, null)
      assert.equal(after.loadingChips.length, 0)
      assert.equal(after.inWork, 1)
      assert.deepEqual(after.banner, before.banner, 'баннер того же размера')
      assert.equal(after.meta[1], before.meta[1], 'строка «в работе» той же высоты, что заглушка')
      assert.deepEqual(after.rows, before.rows, 'строки списка того же размера')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('ошибка одного счётчика («на проверке»): чип «— на проверке» с подсказкой, остальные чипы с числами; ошибок страницы нет', async () => {
    const { page, pageErrors, close } = await open(HUB, {
      init: () => {
        const prior = window.__fakeHold
        window.__fakeHold = (q) => {
          const hub = q.op === 'select' && (q.table === 'tender_proposal_files' || (q.table === 'tenders' && q.cols === 'id'))
          if (hub && (q.filters || []).some((f) => f.op === 'eq' && f.col === 'review_status' && f.val === 'pending')) return { error: { message: 'сбой' } }
          return prior(q)
        }
      },
      ready: false,
    })
    try {
      await page.locator('.thp [data-counter="vorInProgress"] .sh-count-chip__value').waitFor({ timeout: 60000 })
      await page.waitForFunction(() => !document.querySelector('.thp [aria-busy="true"]'))
      const failed = page.locator('.thp [data-counter="kpPending"]')
      assert.equal(await failed.locator('[aria-hidden="true"]').textContent(), '—', 'вместо числа — тире')
      assert.equal(await failed.locator('.sh-count-chip__label').textContent(), 'на проверке')
      assert.equal(await failed.locator('.ui-sr-only').last().textContent(), ': не удалось загрузить', 'диктор слышит причину')
      assert.equal(await failed.getAttribute('title'), 'Не удалось загрузить')
      assert.match(await failed.getAttribute('class'), /sh-count-chip--failed/)
      const counters = await readCounters(page)
      assert.equal(counters.kpPending, null)
      for (const key of ['vorInProgress', 'vorNotStarted', 'materialsInProgress', 'materialsNotStarted', 'costPlanInProgress', 'costPlanNotStarted', 'costPlanAwaitingKp', 'bannerInWork']) {
        assert.equal(typeof counters[key], 'number', `${key}: число`)
      }
      assert.equal(counters.vorInProgress, 10)
      assert.equal(await page.locator('.thp [role="status"]').count(), 0, 'сбой одного счётчика — не общее сообщение')
      assert.deepEqual(pageErrors, [])
      // Ссылка строки при этом работает.
      assert.equal(await page.locator('.thp a[href="/kp-review"]').count(), 1)
    } finally { await close() }
  })

  it('ошибка всего вызова: чипов и строки «в работе» нет, под «Разделы» — «Счётчики не загрузились…», ссылки работают; ошибок страницы (pageerror) нет', async () => {
    const { page, pageErrors, close } = await open(HUB, {
      init: () => {
        const prior = window.__fakeHold
        window.__hubFail = true
        window.__fakeHold = (q) => {
          const hub = q.op === 'select' && (q.table === 'tender_proposal_files' || (q.table === 'tenders' && q.cols === 'id'))
          // Ленивое отклонение: стенд ждёт hold.wait только после задержки (Promise.reject заранее дал бы pageerror).
          if (window.__hubFail && hub) return { wait: { then: (_, reject) => reject(new Error('net')) } }
          return prior(q)
        }
      },
      ready: false,
    })
    try {
      const note = page.locator('.thp [role="status"]')
      await note.waitFor({ timeout: 60000 })
      assert.equal((await note.innerText()).trim(), 'Счётчики не загрузились — разделы открываются как обычно.')
      assert.equal(await page.locator('.thp .sh-link-list[aria-busy="true"]').count(), 0, 'загрузка закончилась')
      assert.equal(await page.locator('.thp .sh-count-chip').count(), 0, 'чипов нет')
      assert.equal(await page.locator('.thp .thp-inwork, .thp [data-counter]').count(), 0, 'строки «в работе» нет')
      // Сообщение — под заголовком «Разделы», выше списка.
      const order = await page.evaluate(() => {
        const y = (sel) => document.querySelector(sel).getBoundingClientRect().top
        return [y('.thp .thp-sections-title'), y('.thp [role="status"]'), y('.thp .sh-link-list')]
      })
      assert.ok(order[0] < order[1] && order[1] < order[2], `порядок «Разделы» → сообщение → список: ${order}`)
      assert.equal(await page.locator('.thp .sh-link-list__item > a').count(), 4, 'ссылки на месте')
      assert.equal(await page.locator('.thp .sh-link-banner').getAttribute('href'), '/tenders/construction')
      // Ссылки работают: переход в раздел. Сбой — только на хабе (дальше запросы идут как обычно).
      await page.evaluate(() => { window.__hubFail = false })
      await page.locator('.thp a[href="/vors"]').click()
      await page.waitForFunction(() => window.__location?.pathname === '/vors')
      assert.deepEqual(pageErrors, [])
    } finally { await close() }
  })

  // ── Права ─────────────────────────────────────────────────────────────────────────────────────────────────
  const DEPTS = ['construction', 'warranty', 'joint', 'other']
  const tenderSelects = async (page) => (await queries(page)).filter((q) => q.table === 'tenders' && q.op === 'select')
  const mentionsOnly = (list, allowedKeys) => list.every((q) => {
    const text = JSON.stringify(q.filters)
    return DEPTS.filter((k) => !allowedKeys.includes(k)).every((k) => !text.includes(k))
  })

  it('роль только с ГО: одна строка «Проверка КП»; баннер без названий чужих направлений; запросы тендеров и КП — только ГО', async () => {
    const { page, errors, close } = await open(hubQuery({ tenders: 12, role: only(['warranty']) }))
    try {
      assert.deepEqual(await page.locator('.thp .sh-link-list__title').allInnerTexts(), ['Проверка КП'])
      assert.equal(await page.locator('.thp .sh-link-banner').getAttribute('href'), '/tenders/construction')
      assert.equal(await page.locator('.thp .sh-link-banner').getAttribute('title'), 'Реестр тендеров', 'одно направление — без «переключателем»')
      const hint = await page.locator('.thp [data-counter="bannerInWork"]').getAttribute('title')
      assert.match(hint, /ГО — \d+/)
      assert.doesNotMatch(hint, /ОС|Совместные|Прочее/)
      const counters = await readCounters(page)
      assert.deepEqual(Object.keys(counters).sort(), ['bannerInWork', 'kpPending'])
      const expected = await expectedCounters(page, ['warranty'])
      assert.equal(counters.bannerInWork, expected.warrantyInProgress, 'баннер — сумма разрешённых направлений (одно — ГО)')
      assert.equal(counters.kpPending, expected.kpPending)
      const selects = await tenderSelects(page)
      assert.ok(selects.length > 0, 'счётчик ГО запрошен')
      assert.ok(mentionsOnly(selects, ['warranty']), `чужие направления не запрашивались: ${JSON.stringify(selects)}`)
      const kp = (await queries(page)).filter((q) => q.table === 'tender_proposal_files' && q.op === 'select')
      assert.ok(kp.length > 0 && mentionsOnly(kp, ['warranty']), 'КП — только по ГО')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('ГО с особыми правами «ВОРы и РД» и «Тендеры на материалы»: эти строки есть, планов затрат (ОС) нет; счётчики этих разделов запрошены', async () => {
    const { page, errors, close } = await open(hubQuery({ role: only(['warranty'], ['vors', 'tenders_materials']) }))
    try {
      assert.deepEqual(await page.locator('.thp .sh-link-list__title').allInnerTexts(), ['ВОРы и РД', 'Тендеры на материалы', 'Проверка КП'])
      const counters = await readCounters(page)
      assert.deepEqual(Object.keys(counters).sort(), ['bannerInWork', 'kpPending', 'materialsInProgress', 'materialsNotStarted', 'vorInProgress', 'vorNotStarted'])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('роль без направлений: заголовок «Тендеры» и прежнее сообщение; ни баннера, ни «Разделы», ни списка; тендеры не запрашиваются', async () => {
    const { page, errors, close } = await open(hubQuery({ role: only() }), { ready: false })
    try {
      const message = page.locator('.thp .thp-empty')
      await message.waitFor({ timeout: 60000 })
      assert.equal((await message.innerText()).trim(),
        'Вашей роли не открыто ни одно направление тендеров. Обратитесь к администратору: направления отмечаются в «Администрирование» → «Права доступа».')
      assert.equal(await message.getAttribute('role'), 'status')
      assert.deepEqual(await page.locator('.thp h2').allInnerTexts(), ['Тендеры'])
      assert.equal(await page.locator('.thp h3, .thp a, .thp nav, .thp .sh-count-chip').count(), 0)
      await page.waitForTimeout(500)
      assert.deepEqual((await queries(page)).filter((q) => q.table === 'tenders' || q.table === 'tender_proposal_files'), [], 'без направлений ничего не запрашивается')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})

// Сборка: правило .ui-sr-only (базовый слой workUi.css) в CSS-файлах dist/ — ровно одно (нет второй копии слоя).
// Проверка читает готовую сборку (npm run build), сама её не запускает: нет dist/ — пропуск.
describe('Сборка: базовый слой стилей не дублируется', () => {
  const assets = path.join(REPO, 'dist', 'assets')
  const files = fs.existsSync(assets) ? fs.readdirSync(assets).filter((f) => f.endsWith('.css')) : []
  it('правило .ui-sr-only{ встречается в CSS-файлах dist/ ровно один раз', { skip: files.length === 0 && 'нет dist/assets/*.css — выполните npm run build' }, () => {
    const found = files.flatMap((file) => {
      const css = fs.readFileSync(path.join(assets, file), 'utf8')
      return [...css.matchAll(/\.ui-sr-only\{/g)].map(() => file)
    })
    assert.equal(found.length, 1, `.ui-sr-only{ в файлах: ${JSON.stringify(found)}`)
  })
})
