// Экран тендера сотрудника в браузере на стенде (tests/tender/ui, данные ?screen=1 — тендер № 200 как в прототипе r2):
// путь, таблица сведений и отсчёт до окончания тендера, «Победитель», значок карты, вкладки-карточки со сводкой и клавиатурой,
// вкладка и подвкладка в адресе, архив, окно истории (ленивая загрузка, фокус), права (canEdit=0, scope), телефон 390, тёмная тема.
// Содержимое вкладок (этап (в)): xlsx у каждого ВОР, «Файлы ВОР ▾», РД без номеров шагов, ТЗ / График / БСМ (раздел документа,
// без столбца раздела в базе), архив с окнами «Документы (N)», итоговая карточка в «Прочих», участники.
// Общие части без страницы (недоступные вкладки-карточки, окошко под кнопкой, дерево документов) — стенд /stand/tab-cards.
// Модель без браузера — tender-screen-model.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as XLSX from 'xlsx'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const BASE = 'screen=1&items=90&cps=6'

describe('Экран тендера сотрудника', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  // route — адрес внутри стенда (MemoryRouter: адрес браузера не меняется, поэтому «F5» — это открытие с тем же route).
  // init — скрипт, который выполняется в странице до загрузки приложения (подмена ответов базы с самого начала).
  const open = async (query = '', route = '/tenders/tender-1', { width = 1280, height = 900, ready = '.tsc-head', init = null, ...ctxOpts } = {}) => {
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Europe/Moscow', viewport: { width, height }, ...ctxOpts })
    const page = await context.newPage()
    if (init) await page.addInitScript(init)
    const errors = []
    const dialogs = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', (d) => { dialogs.push(d.message()); d.accept() })
    const latency = /(^|&)latency=/.test(query) ? '' : '&latency=0'
    await page.goto(`${stand.url}?route=${encodeURIComponent(route)}&${BASE}${latency}${query ? `&${query}` : ''}`)
    await page.locator(ready).first().waitFor({ timeout: 120000 })
    return { page, errors, dialogs, close: () => context.close().catch(() => {}) }
  }
  const card = (page, title) => page.getByRole('tab', { name: new RegExp(`^${title}`) })
  const requests = (page, table) => page.evaluate((t) => window.__supabaseStats.requests.filter((r) => r.table === t), table)
  const selects = async (page, table) => (await requests(page, table)).filter((r) => r.op === 'select')
  const settle = async (page) => {
    await page.waitForFunction(() => window.__supabaseStats.active === 0)
    await page.waitForTimeout(200)
    await page.waitForFunction(() => window.__supabaseStats.active === 0)
  }
  // Перезагрузка тендера на странице: уйти на другой и вернуться (между переходами — пауза, иначе роутер их сольёт в один).
  const renav = async (page, id = 'tender-1', via = 'tender-2') => {
    await page.evaluate(async ([to, away]) => {
      window.__navigate(`/tenders/${away}`)
      await new Promise((r) => setTimeout(r, 120))
      window.__navigate(`/tenders/${to}`)
    }, [id, via])
    await page.waitForTimeout(150)
    await settle(page)
  }
  const fakeRows = (page, table) => page.evaluate((t) => window.__fakeDb[t], table)
  // Сведение шапки по ключу (значение, без подписи).
  const fact = (page, key) => page.locator(`.tsc-facts-line [data-col="${key}"] dd`)
  const text = (s) => s.replace(/\s+/g, ' ').trim()
  // Текст, который видит человек: без дубля для экранного диктора (.ui-sr-only у «Фамилия И. О.»).
  const seen = (locator) => locator.evaluate((el) => {
    const copy = el.cloneNode(true)
    copy.querySelectorAll('.ui-sr-only').forEach((n) => n.remove())
    copy.querySelectorAll('td, th, a, button').forEach((n) => n.after(' '))
    return copy.textContent.replace(/\s+/g, ' ').trim()
  })

  // Геометрия дерева документов (DocTree): «Объединённый» и части, сдвиг частей, рамка и цвет выбранной плашки.
  const treeShape = (page, sel) => page.locator(sel).first().evaluate((tree) => {
    const r = (el) => { const b = el.getBoundingClientRect(); return { x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height) } }
    const inner = tree.getBoundingClientRect()
    const cs = getComputedStyle(tree)
    const parent = tree.querySelector('.doc-tree-row.is-parent > .doc-tree-plate')
    const children = [...tree.querySelectorAll('.doc-tree-child')]
    const active = tree.querySelector('.doc-tree-tab.active')
    return {
      parent: r(parent),
      treeInner: Math.round(inner.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth)),
      children: children.map(r),
      indent: children.length ? Math.round(children[0].getBoundingClientRect().left - parent.getBoundingClientRect().left) : null,
      parentLabel: tree.querySelector('.doc-tree-parent .doc-tree-label').textContent,
      childLabels: children.map((el) => el.querySelector('.doc-tree-label').textContent),
      activeBg: active ? getComputedStyle(active).backgroundColor : null,
      border: `${cs.borderTopWidth} ${cs.borderTopStyle}`,
    }
  })
  const assertTreeColumn = (shape, name) => {
    assert.ok(shape.children.length >= 3, `${name}: частей ${shape.children.length}`)
    assert.ok(Math.abs(shape.parent.w - shape.treeInner) <= 1, `${name}: «Объединённый» на всю ширину (${shape.parent.w} из ${shape.treeInner})`)
    let above = shape.parent
    for (const child of shape.children) {
      assert.ok(child.y >= above.y + above.h, `${name}: часть под предыдущей: ${JSON.stringify({ above, child })}`)
      above = child
    }
    assert.equal(new Set(shape.children.map((c) => c.x)).size, 1, `${name}: части по одной вертикали`)
    assert.ok(shape.indent > 0, `${name}: части со сдвигом вправо от «Объединённого»`)
  }

  it('путь «Тендеры / Основное строительство / № 200»: ссылки на разделы, последний — текущая страница; создан, заголовок, статус', async () => {
    const { page, errors, close } = await open()
    try {
      const crumbs = page.getByRole('navigation', { name: 'Путь' })
      assert.deepEqual((await crumbs.locator('a').allInnerTexts()), ['Тендеры', 'Основное строительство'])
      assert.equal(await crumbs.locator('a').first().getAttribute('href'), '/tenders')
      assert.equal(await crumbs.locator('a').nth(1).getAttribute('href'), '/tenders/construction')
      const current = crumbs.locator('[aria-current="page"]')
      assert.equal(await current.innerText(), '№ 200')
      assert.equal(await current.evaluate((el) => el.tagName), 'SPAN', 'текущая страница — не ссылка')
      assert.equal(text(await page.locator('.tsc-created').innerText()), 'Создан 01.08.2026')
      const h1 = page.locator('h1')
      assert.equal(await h1.innerText(), 'ЖК «Северный квартал»')
      assert.equal(await page.locator('.tender-number-badge').count(), 0, 'номер — в пути, а не бейджем в заголовке')
      assert.equal(await page.locator('.tsc-title .status-badge').innerText(), 'Идет тендерная процедура')
      assert.equal(await h1.getByRole('link').count(), 0, 'название — не ссылка')
      // Корень сохраняет прежний класс (на нём стоят тесты телефона) и подключает рабочий слой.
      assert.equal(await page.locator('.tender-detail-page.tsc.ui-work').count(), 1)
      assert.equal(await page.evaluate(() => document.body.classList.contains('ui-work-portal')), true)
      // Путь ведёт в реестр направления.
      await crumbs.locator('a').nth(1).click()
      await page.locator('table.tenders-registry > tbody > tr').first().waitFor({ timeout: 60000 })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('путь по направлениям: гарантия, прочее без объекта, тендер на материалы', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-p')
    try {
      const crumbs = page.getByRole('navigation', { name: 'Путь' })
      assert.deepEqual(await crumbs.locator('a').allInnerTexts(), ['Тендеры', 'Гарантийный отдел'])
      assert.equal(await crumbs.locator('a').nth(1).getAttribute('href'), '/tenders/warranty')
      assert.equal(await crumbs.locator('[aria-current="page"]').innerText(), '№ 291')
      await page.evaluate(() => window.__navigate('/tenders/mat-p'))
      await page.getByRole('navigation', { name: 'Путь' }).locator('[aria-current="page"]', { hasText: '№ 292' }).waitFor()
      const mat = page.getByRole('navigation', { name: 'Путь' })
      assert.deepEqual(await mat.locator('a').allInnerTexts(), ['Тендеры', 'Тендеры на материалы'])
      assert.equal(await mat.locator('a').nth(1).getAttribute('href'), '/tenders/materials')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('шапка: «Выполняемые работы» строкой под названием; сведения строкой — окончание тендера с отсчётом, работы, ответственный ФИО целиком с телефоном и почтой, «Создан»', async () => {
    const { page, errors, close } = await open()
    try {
      // «Выполняемые работы» — своя строка между названием и сведениями: подпись — для диктора и в подсказке, на экране — значок.
      const works = page.locator('.tsc-head .tsc-works')
      assert.equal(await works.getAttribute('title'), 'Выполняемые работы')
      assert.equal(text(await works.locator('.ui-sr-only').innerText()), 'Выполняемые работы:')
      assert.match(await seen(works), /^Устройство вентилируемого фасада с облицовкой керамогранитом, секции 1.4$/)
      const order = await page.evaluate(() => {
        const w = document.querySelector('.tsc-works').getBoundingClientRect()
        const f = document.querySelector('.tsc-facts-line').getBoundingClientRect()
        const t = document.querySelector('.tsc-title').getBoundingClientRect()
        return { belowTitle: w.top >= t.bottom, aboveFacts: w.bottom <= f.top }
      })
      assert.deepEqual(order, { belowTitle: true, aboveFacts: true }, 'строка работ — между названием и сведениями')
      const facts = page.locator('.tsc-facts-line')
      assert.deepEqual((await facts.locator('dt').allInnerTexts()).map(text), ['Окончание тендера', 'Сроки проведения работ', 'Ответственный', 'Создан'])
      assert.equal(await page.locator('.tsc-head table').count(), 0, 'таблицы сведений в шапке больше нет')
      assert.equal(text(await fact(page, 'period').innerText()), '10.01.2026 – 20.12.2026')
      const day = await page.evaluate(() => window.__moscowDay(2))
      const [y, m, d] = day.split('-')
      assert.equal(text(await fact(page, 'tenderEnd').innerText()), `${d}.${m}.${y} через 2 дн.`)
      const who = fact(page, 'responsible')
      assert.equal(await seen(who), 'Архипов Антон Михайлович +7 701 000-00-01 tender.osp@su10.ru')
      assert.equal(await who.locator('.tsc-person').innerText(), 'Архипов Антон Михайлович', 'ФИО — целиком, без инициалов')
      assert.equal(await who.locator('.tsc-person').getAttribute('title'), 'Инженер ОСП', 'в подсказке — только должность')
      assert.equal(await who.locator('a.tsc-phone').getAttribute('href'), 'tel:+77010000001')
      assert.equal(await who.locator('a.tsc-mail').getAttribute('href'), 'mailto:tender.osp@su10.ru')
      assert.equal(await facts.locator('[data-col="winners"]').count(), 0, 'без победителя сведения «Победитель» нет')
      assert.equal(await page.locator('.tsc-title h1').evaluate((el) => getComputedStyle(el).color), await facts.locator('dd').first().evaluate((el) => getComputedStyle(el).color))
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('шапка: сведения одной строкой, вкладки — корешками у нижнего края шапки, панель примыкает к ним', async () => {
    const { page, errors, close } = await open('shell=1&sidebar=1', '/tenders/tender-1', { width: 1920, height: 1080 })
    try {
      const m = await page.evaluate(() => {
        const box = (q) => document.querySelector(q).getBoundingClientRect()
        const color = (q) => getComputedStyle(document.querySelector(q)).backgroundColor
        return {
          factRows: new Set([...document.querySelectorAll('.tsc-facts-line dt')].map((el) => Math.round(el.getBoundingClientRect().top))).size,
          gap: box('.tsc-panel').top - box('.tsc-tab.active').bottom,
          joined: box('.tsc-panel').top - box('.tsc-head').bottom,
          sameColor: color('.tsc-tab.active') === color('.tsc-panel'),
          tabRows: new Set([...document.querySelectorAll('.tsc-tab')].map((el) => Math.round(el.getBoundingClientRect().top))).size,
        }
      })
      assert.equal(m.factRows, 1, 'сведения — одной строкой')
      assert.ok(Math.abs(m.gap) <= 1 && Math.abs(m.joined) <= 1, `выбранная вкладка стоит на панели: ${JSON.stringify(m)}`)
      assert.equal(m.sameColor, true, 'и одного с ней цвета')
      assert.equal(m.tabRows, 1)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('отсчёт до окончания тендера: сегодня, через N, 30 дней, дальше и прошедшая дата — ничего; по московской дате в любом поясе', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-1', { timezoneId: 'Pacific/Kiritimati' })
    try {
      const left = async (shift) => {
        await page.evaluate((n) => { window.__fakeDb.tenders.find((x) => x.id === 'tender-1').tender_end_date = window.__moscowDay(n) }, shift)
        await renav(page)
        const cell = fact(page, 'tenderEnd')
        await cell.waitFor()
        return text(await cell.innerText())
      }
      const date = async (shift) => {
        const [y, m, d] = (await page.evaluate((s) => window.__moscowDay(s), shift)).split('-')
        return `${d}.${m}.${y}`
      }
      assert.equal(await left(0), `${await date(0)} сегодня`)
      assert.equal(await left(1), `${await date(1)} через 1 дн.`)
      assert.equal(await left(30), `${await date(30)} через 30 дн.`)
      assert.equal(await left(31), await date(31), 'дальше 30 дней — только дата')
      assert.equal(await left(-1), await date(-1), 'прошедшая — только дата')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('завершённый тендер: в сведениях «Победитель» с объёмом и без отсчёта; сводка — «сводная есть»', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-5')
    try {
      const winners = fact(page, 'winners')
      await winners.waitFor()
      assert.equal(text(await page.locator('.tsc-facts-line [data-col="winners"] dt').innerText()), 'Победитель')
      assert.equal(text(await winners.innerText()), 'Подрядчик 01 — Корпус 1')
      assert.equal(await page.locator('.tsc-title .status-badge').innerText(), 'Завершен')
      assert.equal(await page.locator('.tsc-soon').count(), 0, 'у завершённого тендера отсчёта нет')
      assert.match(await card(page, 'Сводные КП').innerText(), /сводная есть/)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('победитель из чёрного списка — с отметкой «ЧС»', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-5')
    try {
      await page.evaluate(() => {
        const t = window.__fakeDb.tenders.find((x) => x.id === 'tender-5')
        t.tender_winners = [{ counterparty_id: 'cp-2', scope_note: '', counterparties: { id: 'cp-2', name: 'Подрядчик 02', status: 'blacklist' } }]
      })
      await renav(page, 'tender-5', 'tender-1')
      const winners = fact(page, 'winners')
      await winners.locator('.bl-mark').waitFor()
      assert.equal(text(await winners.innerText()), 'Подрядчик 02ЧС')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('два победителя — «Победители», через точку с запятой', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-5')
    try {
      await page.evaluate(() => {
        const t = window.__fakeDb.tenders.find((x) => x.id === 'tender-5')
        t.tender_winners = [
          { counterparty_id: 'cp-1', scope_note: 'Корпус 1', counterparties: { id: 'cp-1', name: 'Подрядчик 01', status: 'active' } },
          { counterparty_id: 'cp-3', scope_note: 'Корпус 2', counterparties: { id: 'cp-3', name: 'Подрядчик 03', status: 'active' } },
        ]
      })
      await renav(page, 'tender-5', 'tender-1')
      await page.locator('.tsc-facts-line dt', { hasText: 'Победители' }).waitFor()
      assert.equal(await fact(page, 'winners').locator('.tsc-winner').count(), 2)
      assert.equal(text(await fact(page, 'winners').innerText()), 'Подрядчик 01 — Корпус 1; Подрядчик 03 — Корпус 2')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('адрес со значком карты — только при ссылке на карту; без адреса и карты строки нет', async () => {
    const withMap = await open()
    try {
      const pin = withMap.page.locator('.tsc-addr a')
      assert.match(await pin.getAttribute('href'), /^https:\/\/yandex\.ru\/maps\//)
      assert.equal(await pin.getAttribute('target'), '_blank')
      assert.match(await pin.getAttribute('rel'), /noopener/)
      assert.equal(await pin.getAttribute('aria-label'), 'Месторасположение на карте')
      assert.equal(await pin.locator('svg').count(), 1)
      assert.equal(text(await withMap.page.locator('.tsc-addr').innerText()), 'г. Алматы, ул. Сейфуллина, 512')
      assert.equal(await withMap.page.getByText('Месторасположение', { exact: true }).count(), 0, 'прежней подписи «Месторасположение» нет')
      assert.deepEqual(withMap.errors, [])
    } finally {
      await withMap.close()
    }
    const noMap = await open('screenNoMap=1')
    try {
      assert.equal(await noMap.page.locator('.tsc-addr a').count(), 0)
      assert.equal(text(await noMap.page.locator('.tsc-addr').innerText()), 'г. Алматы, ул. Сейфуллина, 512')
    } finally {
      await noMap.close()
    }
    const bare = await open('screenNoMap=1&screenNoAddr=1')
    try {
      assert.equal(await bare.page.locator('.tsc-addr').count(), 0)
      assert.deepEqual(bare.errors, [])
    } finally {
      await bare.close()
    }
  })

  it('четыре вкладки-карточки со сводками', async () => {
    const { page, errors, close } = await open()
    try {
      const tabs = page.getByRole('tablist', { name: 'Разделы тендера' }).getByRole('tab')
      assert.equal(await tabs.count(), 4)
      await tabs.filter({ hasText: '1 отказ' }).waitFor()
      await tabs.filter({ hasText: 'РД 2' }).waitFor()
      await tabs.filter({ hasText: 'КП 6' }).waitFor()
      assert.deepEqual((await tabs.allInnerTexts()).map(text), [
        'Тендерный пакет ВОР: файлов 1 · позиций 90 · РД 2 · ТЗ · График',
        'Анализ расценок и ПЗ ПЗ: ожидание КП',
        'Сводные КП КП 6 · сводной нет',
        'Участники 6 всего · 1 отказ',
      ])
      assert.equal(await tabs.nth(0).getAttribute('aria-selected'), 'true')
      assert.equal(await page.locator('#tsc-panel-pkg[role="tabpanel"]').count(), 1)
      assert.equal(await page.locator('.tsc-tab[aria-disabled]').count(), 0, 'у сотрудника недоступных вкладок нет')
      assert.equal(await page.locator('.tsc-tab[title]').count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('при открытии — одна выборка карточек документов тендера, окно истории и цены не грузятся', async () => {
    const { page, errors, close } = await open()
    try {
      await card(page, 'Участники').waitFor()
      await settle(page)
      assert.equal((await selects(page, 'tender_docs')).length, 1, 'карточки документов: одна выборка')
      assert.equal((await selects(page, 'tender_audit_log')).length, 0, 'история — только окном')
      assert.equal((await selects(page, 'tender_vor_supply_rates')).length, 0, 'цены снабжения — только в «Материалах»')
      for (const table of ['tender_work_rates', 'tender_work_position_notes', 'tender_work_rate_log']) {
        assert.equal((await selects(page, table)).length, 0, `${table}: цены работ — только в «Работах»`)
      }
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('вкладка и подвкладка из адреса; неизвестное значение — «Тендерный пакет» / «ВОР»; у вкладок без подвкладок sub не нужен', async () => {
    const cases = [
      ['/tenders/tender-1', 'pkg', 'vor'],
      ['/tenders/tender-1?tab=part', 'part', null],
      ['/tenders/tender-1?tab=kp', 'kp', null],
      ['/tenders/tender-1?tab=anl', 'anl', 'pz'],
      ['/tenders/tender-1?tab=anl&sub=mats', 'anl', 'mats'],
      ['/tenders/tender-1?tab=anl&sub=works', 'anl', 'works'],
      ['/tenders/tender-1?tab=pkg&sub=rd', 'pkg', 'rd'],
      ['/tenders/tender-1?tab=pkg&sub=tz', 'pkg', 'tz'],
      ['/tenders/tender-1?tab=pkg&sub=graph', 'pkg', 'graph'],
      ['/tenders/tender-1?tab=pkg&sub=bsm', 'pkg', 'bsm'],
      ['/tenders/tender-1?tab=pkg&sub=schedule', 'pkg', 'vor'],
      ['/tenders/tender-1?tab=мусор', 'pkg', 'vor'],
      ['/tenders/tender-1?tab=anl&sub=мусор', 'anl', 'pz'],
      ['/tenders/tender-1?tab=pkg&sub=works', 'pkg', 'vor'],
      ['/tenders/tender-1?tab=part&sub=rd', 'part', null],
    ]
    for (const [route, tab, sub] of cases) {
      const { page, errors, close } = await open('', route)
      try {
        assert.equal(await page.locator('.tsc-tab.active').getAttribute('data-tab'), tab, route)
        assert.equal(await page.locator('.tsc-panel').getAttribute('data-panel'), tab, route)
        if (sub) assert.equal(await page.locator('.tsc-seg .btn-view-toggle.active').getAttribute('data-sub'), sub, route)
        else assert.equal(await page.locator('.tsc-seg').count(), 0, route)
        // «F5»: перезагрузка с тем же адресом открывает то же место.
        await page.reload()
        await page.locator('.tsc-head').waitFor({ timeout: 120000 })
        assert.equal(await page.locator('.tsc-tab.active').getAttribute('data-tab'), tab, `${route} после F5`)
        assert.deepEqual(errors, [], route)
      } finally {
        await close()
      }
    }
  })

  it('переключение вкладок и подвкладок пишет вкладку в адрес без новой записи истории; чужие параметры остаются; открытие с этим адресом (F5) — то же место; подвкладка помнится', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-1?foo=1')
    try {
      const where = () => page.evaluate(() => ({ search: window.__location.search, idx: window.__historyIdx, params: Object.fromEntries(new URLSearchParams(window.__location.search)) }))
      const start = await where()
      assert.deepEqual(start.params, { foo: '1' })
      // «Участники»: tab=part в адресе, foo=1 на месте, индекс истории тот же (REPLACE, а не PUSH).
      await card(page, 'Участники').click()
      await page.locator('.participants-section').waitFor()
      let now = await where()
      assert.deepEqual(now.params, { foo: '1', tab: 'part' })
      assert.equal(now.idx, start.idx, 'новой записи в истории нет')
      // Подвкладка: sub= появляется после щелчка и тоже не добавляет запись.
      await card(page, 'Анализ расценок').click()
      now = await where()
      assert.deepEqual(now.params, { foo: '1', tab: 'anl', sub: 'pz' })
      await page.getByRole('tab', { name: /^Материалы/ }).click()
      await page.locator('.sp-panel').waitFor({ timeout: 60000 })
      now = await where()
      assert.deepEqual(now.params, { foo: '1', tab: 'anl', sub: 'mats' })
      assert.equal(now.idx, start.idx)
      // Подвкладка вкладки помнится: на «Участники» и обратно. Переключение вкладки — переход роутера: после щелчка ждём
      // результат, а не читаем сразу.
      const waitSub = (sub) => page.waitForFunction((s) => document.querySelector('.tsc-seg .btn-view-toggle.active')?.getAttribute('data-sub') === s, sub)
      await card(page, 'Участники').click()
      await page.locator('.tsc-seg').waitFor({ state: 'detached' })
      assert.equal(await page.locator('.tsc-seg').count(), 0)
      await card(page, 'Анализ расценок').click()
      await waitSub('mats')
      assert.equal(await page.locator('.tsc-seg .btn-view-toggle.active').getAttribute('data-sub'), 'mats', 'возврат — на ту же подвкладку')
      assert.deepEqual((await where()).params, { foo: '1', tab: 'anl', sub: 'mats' })
      await card(page, 'Тендерный пакет').click()
      await waitSub('vor')
      assert.equal(await page.locator('.tsc-seg .btn-view-toggle.active').getAttribute('data-sub'), 'vor')
      await page.getByRole('tab', { name: /^РД/ }).click()
      await page.locator('.tvr-panel, .tvr-section').first().waitFor({ timeout: 60000 })
      now = await where()
      assert.deepEqual(now.params, { foo: '1', tab: 'pkg', sub: 'rd' })
      assert.equal(now.idx, start.idx, 'за всё время — ни одной новой записи истории')
      assert.deepEqual(errors, [])

      // F5: тот же адрес (путь и строка запроса) в новом открытии стенда — выбрана та же вкладка и подвкладка.
      await card(page, 'Анализ расценок').click()
      await page.getByRole('tab', { name: /^Материалы/ }).click()
      const address = await page.evaluate(() => window.__location.pathname + window.__location.search)
      assert.equal(address, '/tenders/tender-1?foo=1&tab=anl&sub=mats')
      const again = await open('', address)
      try {
        assert.equal(await again.page.locator('.tsc-tab.active').getAttribute('data-tab'), 'anl')
        assert.equal(await again.page.locator('.tsc-seg .btn-view-toggle.active').getAttribute('data-sub'), 'mats')
        assert.deepEqual(await again.page.evaluate(() => Object.fromEntries(new URLSearchParams(window.__location.search))), { foo: '1', tab: 'anl', sub: 'mats' })
        assert.deepEqual(again.errors, [])
      } finally {
        await again.close()
      }
    } finally {
      await close()
    }
  })

  it('ARIA: у подвкладок aria-controls на панель, у панели id, role="tabpanel" и aria-labelledby; у вкладок без подвкладок вложенной панели нет', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-1?tab=pkg&sub=rd')
    try {
      const ids = await page.evaluate(() => {
        const sub = document.querySelector('.tsc-seg [role="tab"][aria-selected="true"]')
        const pane = document.getElementById(sub.getAttribute('aria-controls'))
        return {
          subId: sub.id,
          controls: sub.getAttribute('aria-controls'),
          paneRole: pane?.getAttribute('role'),
          paneLabel: pane?.getAttribute('aria-labelledby'),
          paneClass: pane?.className,
          others: [...document.querySelectorAll('.tsc-seg [role="tab"][aria-selected="false"]')].map((b) => b.getAttribute('aria-controls')),
        }
      })
      assert.equal(ids.controls, 'tsc-pane-pkg-rd')
      assert.equal(ids.paneRole, 'tabpanel')
      assert.equal(ids.paneLabel, ids.subId)
      assert.match(ids.paneClass, /tsc-pane/)
      assert.deepEqual(ids.others, [null, null, null, null], 'у невыбранных подвкладок (их четыре) панели нет — нет и aria-controls')
      // Подвкладка «Материалы» (остаётся смонтированной скрытой): после открытия панель на месте и связана.
      await card(page, 'Анализ расценок').click()
      await page.getByRole('tab', { name: /^Материалы/ }).click()
      await page.locator('.sp-panel').waitFor({ timeout: 60000 })
      const mats = await page.evaluate(() => {
        const pane = document.getElementById('tsc-pane-anl-mats')
        return { role: pane?.getAttribute('role'), label: pane?.getAttribute('aria-labelledby'), hidden: pane?.hidden }
      })
      assert.deepEqual(mats, { role: 'tabpanel', label: 'tsc-sub-anl-mats', hidden: false })
      // Вкладки без подвкладок: одна панель — сама вкладка-карточка.
      await card(page, 'Участники').click()
      await page.locator('#tsc-panel-part').waitFor() // переключение вкладки — переход роутера: ждём его, а не читаем сразу
      assert.equal(await page.locator('.tsc-panel [role="tabpanel"]:not([hidden])').count(), 0, 'вложенной панели нет')
      assert.equal(await page.locator('#tsc-panel-part[role="tabpanel"]').count(), 1)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('сводка «КП n» не мигает нулём при открытии «Сводных КП»: пока КП грузятся, прежнее число остаётся', async () => {
    const { page, errors, close } = await open('latency=60')
    try {
      await card(page, 'Сводные КП').filter({ hasText: 'КП 6' }).waitFor({ timeout: 60000 })
      await page.evaluate(() => {
        window.__kpSeen = []
        const card = document.querySelector('.tsc-tab[data-tab="kp"]')
        const note = () => window.__kpSeen.push(card.textContent.replace(/\s+/g, ' ').trim())
        new MutationObserver(note).observe(card, { childList: true, subtree: true, characterData: true })
      })
      await card(page, 'Сводные КП').click()
      await page.locator('.proposals-table tbody tr').first().waitFor({ timeout: 60000 })
      await settle(page)
      const seenTexts = await page.evaluate(() => window.__kpSeen)
      assert.deepEqual(seenTexts.filter((t) => /КП 0\b/.test(t)), [], `сводка не показывала «КП 0»: ${JSON.stringify(seenTexts)}`)
      assert.match(text(await card(page, 'Сводные КП').innerText()), /КП 6 · сводной нет/)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('клавиатура: ← → по кругу, Home и End; фокус идёт за выбранной карточкой', async () => {
    const { page, errors, close } = await open()
    try {
      // Выбор уходит через роутер асинхронно: ждём выбранную карточку, потом сверяем фокус.
      const goes = async (key) => {
        await page.locator(`.tsc-tab.active[data-tab="${key}"]`).waitFor({ timeout: 5000 })
        assert.equal(await page.evaluate(() => document.activeElement?.dataset?.tab), key, `фокус на «${key}»`)
      }
      await card(page, 'Тендерный пакет').focus()
      assert.equal(await page.locator('.tsc-tab[tabindex="0"]').count(), 1, 'в порядке Tab — одна карточка')
      await page.keyboard.press('ArrowRight')
      await goes('anl')
      await page.keyboard.press('ArrowRight')
      await goes('kp')
      await page.keyboard.press('ArrowRight')
      await goes('part')
      await page.keyboard.press('ArrowRight')
      await goes('pkg') // после последней — первая
      await page.keyboard.press('ArrowLeft')
      await goes('part') // перед первой — последняя
      await page.keyboard.press('Home')
      await goes('pkg')
      await page.keyboard.press('End')
      await goes('part')
      assert.equal(await page.locator('.tsc-panel').getAttribute('data-panel'), 'part')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('подвкладки переключаются стрелками', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-1?tab=anl&sub=pz')
    try {
      await page.getByRole('tab', { name: /^План затрат/ }).focus()
      await page.keyboard.press('ArrowRight')
      await page.locator('.tsc-seg .btn-view-toggle.active[data-sub="works"]').waitFor({ timeout: 5000 })
      await page.keyboard.press('ArrowRight')
      await page.locator('.tsc-seg .btn-view-toggle.active[data-sub="mats"]').waitFor({ timeout: 5000 })
      await page.keyboard.press('ArrowRight')
      await page.locator('.tsc-seg .btn-view-toggle.active[data-sub="docs"]').waitFor({ timeout: 5000 })
      await page.keyboard.press('Home')
      await page.locator('.tsc-seg .btn-view-toggle.active[data-sub="pz"]').waitFor({ timeout: 5000 })
      await page.keyboard.press('End')
      await page.locator('.tsc-seg .btn-view-toggle.active[data-sub="docs"]').waitFor({ timeout: 5000 })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  // Скачанный xlsx: листы и позиции (строки с якорем — ID позиции в последнем столбце «Исходного ВОР»).
  const readBook = (path) => {
    const wb = XLSX.read(fs.readFileSync(path), { type: 'buffer' })
    const rows = (name) => XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '' })
    return { sheets: wb.SheetNames, rows }
  }
  const downloadOf = async (page, click) => {
    const [download] = await Promise.all([page.waitForEvent('download'), click()])
    return { name: download.suggestedFilename(), book: readBook(await download.path()) }
  }
  const TENDER_WORKS = 'Устройство вентилируемого фасада с облицовкой керамогранитом, секции 1–4'
  // Имена файлов в списках окна: у списка с версиями имя — в .s3-ver-file, у простого — сама ячейка.
  const FILE_NAMES = '.s3-ver-file, td.s3-doc-name:not(:has(.s3-ver-name))'

  it('«ВОР»: счётчики подвкладок; дерево ВОР столбиком (общий вид с «Материалами» и «Сводными КП»), у «Объединённого» и у каждого ВОР — значок xlsx; строка инструментов; старого переключателя и «Скачать Excel» нет', async () => {
    const { page, errors, close } = await open()
    try {
      assert.deepEqual((await page.locator('.tsc-seg [role="tab"]').allInnerTexts()).map(text), ['ВОР 90', 'РД 2', 'ТЗ 1', 'График 1', 'БСМ'])
      await page.locator('.vor-table').waitFor()
      assert.equal(await page.locator('.doc-tree-tab').count(), 4, 'Объединённый + три документа')
      assert.deepEqual(await page.locator('.tsc-xlsx').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label'))), [
        'Скачать ВОР «Объединённый ВОР», xlsx', 'Скачать ВОР «Корпус 1», xlsx', 'Скачать ВОР «Корпус 2», xlsx', 'Скачать ВОР «Паркинг», xlsx',
      ])
      assert.equal(await page.locator('.tsc-xlsx').first().getAttribute('title'), 'Скачать ВОР «Объединённый ВОР» (xlsx)')
      // Столбиком: «Объединённый» на всю ширину дерева, ВОРы под ним друг под другом (решение владельца 2026-12-10).
      const shape = await treeShape(page, '.tsc-pane .doc-tree')
      assertTreeColumn(shape, 'ВОР')
      // Строка инструментов: «Свернуть всё», «Развернуть всё», «Файлы ВОР», справа «Удалить все ВОРы» и «+ Добавить ВОР».
      const tools = page.locator('.tsc-tools-row')
      assert.deepEqual((await tools.locator('button, label').allInnerTexts()).map(text), ['Свернуть всё', 'Развернуть всё', 'Файлы ВОР 1', 'Удалить все ВОРы', '+ Добавить ВОР'])
      assert.equal(await page.getByRole('button', { name: 'Скачать Excel' }).count(), 0, 'прежней «Скачать Excel» нет')
      for (const gone of ['Исходный ВОР', 'Материалы', 'Работы']) {
        assert.equal(await page.locator('.estimate-subtab').filter({ hasText: gone }).count(), 0, `переключателя «${gone}» нет`)
      }
      assert.equal(await page.getByRole('button', { name: 'Исходный ВОР', exact: true }).count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('ARIA дерева ВОР: в списке вкладок только вкладки (role="tab"), значки xlsx лежат рядом с плашками и в него не входят', async () => {
    const { page, errors, close } = await open()
    try {
      await page.locator('.vor-table').waitFor()
      const tree = await page.evaluate(() => {
        const list = document.querySelector('.doc-tree [role="tablist"]')
        const owned = list.getAttribute('aria-owns').split(' ').map((id) => document.getElementById(id))
        return {
          label: list.getAttribute('aria-label'),
          children: list.children.length,
          ownedRoles: owned.map((el) => el?.getAttribute('role')),
          ownedSelected: owned.map((el) => el?.getAttribute('aria-selected')),
          ownedNames: owned.map((el) => el?.querySelector('.doc-tree-label')?.textContent),
          // Значок xlsx — следующий сосед своей плашки и ни у одной плашки/значка нет предка tablist.
          xlsxAfterTab: owned.map((el) => el?.nextElementSibling?.className),
          xlsxInList: document.querySelectorAll('[role="tablist"] .tsc-xlsx').length,
          buttonsInList: list.querySelectorAll('button').length,
        }
      })
      assert.equal(tree.label, 'Документы ВОР')
      assert.equal(tree.children, 0, 'список вкладок пуст в разметке и владеет плашками через aria-owns')
      assert.deepEqual(tree.ownedRoles, ['tab', 'tab', 'tab', 'tab'])
      assert.deepEqual(tree.ownedSelected, ['true', 'false', 'false', 'false'])
      assert.deepEqual(tree.ownedNames, ['Объединённый ВОР', 'Корпус 1', 'Корпус 2', 'Паркинг'])
      assert.deepEqual(tree.xlsxAfterTab, Array(4).fill('doc-tree-addon tsc-xlsx'))
      assert.equal(tree.xlsxInList, 0)
      assert.equal(tree.buttonsInList, 0)
      // Для читалок и тестов вкладки по-прежнему вкладки: выбор переключает документ.
      assert.equal(await page.getByRole('tablist', { name: 'Документы ВОР' }).count(), 1)
      await page.getByRole('tab', { name: /^Корпус 2/ }).click()
      assert.equal(await page.getByRole('tab', { name: /^Корпус 2/ }).getAttribute('aria-selected'), 'true')
      assert.equal(await page.getByRole('tab', { name: /^Объединённый ВОР/ }).getAttribute('aria-selected'), 'false')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('xlsx у ВОР выгружает свой документ: 3 листа, имя файла, позиции только этого ВОР; у «Объединённого» — все', async () => {
    const { page, errors, close } = await open()
    try {
      await page.locator('.vor-table').waitFor()
      const items = (await fakeRows(page, 'tender_estimate_items')).filter((it) => it.tender_id === 'tender-1')
      const own = (doc) => items.filter((it) => it.estimate_name === doc && !it.is_section)
      const label = TENDER_WORKS.slice(0, 30)
      const anchors = (book) => book.rows('Исходный ВОР').slice(1).map((r) => r[r.length - 1]).filter(Boolean)

      // Корпус 2: свой файл, три листа, только его позиции — без разделителей других ВОР.
      const c2 = await downloadOf(page, () => page.getByRole('button', { name: 'Скачать ВОР «Корпус 2», xlsx' }).click())
      assert.equal(c2.name, `ВОР_Корпус 2_${label}.xlsx`)
      assert.deepEqual(c2.book.sheets, ['Исходный ВОР', 'Материалы', 'Работы'])
      assert.deepEqual(anchors(c2.book).sort(), own('Корпус 2').map((it) => it.id).sort(), 'позиции только «Корпуса 2»')
      assert.equal(c2.book.rows('Исходный ВОР').filter((r) => String(r[0]).startsWith('===')).length, 0, 'разделителей других ВОР нет')
      assert.ok(c2.book.rows('Материалы').slice(1, -1).every((r) => /^Материал 1-/.test(r[1])), 'материалы только «Корпуса 2»')
      assert.ok(c2.book.rows('Работы').slice(1, -1).every((r) => /^Работа 1-/.test(r[1])), 'работы только «Корпуса 2»')
      // Лист «Работы» — объёмы без цен работ (решение владельца): пять столбцов, как раньше.
      assert.deepEqual(c2.book.rows('Работы')[0], ['№', 'Наименование', 'Ед. изм.', 'Объём (сумма)', 'Кол-во позиций'])
      // Стоимости материалов от снабжения (внутренняя цена) в файле нет: он уходит подрядчику (решение владельца 25.12.2026).
      assert.deepEqual(c2.book.rows('Исходный ВОР')[0], ['№ п/п', 'КОД', 'Наименование затрат', 'Ед. изм.', 'Объём работ', 'Объём материалов', 'Цена материалов, ₽', 'Цена работ, ₽', 'ID (не изменять)'])

      // Паркинг — не выбранный в таблице ВОР: значок выгружает именно его, а не «Объединённый».
      assert.equal(await page.locator('.doc-tree-tab.active .doc-tree-label').innerText(), 'Объединённый ВОР')
      const park = await downloadOf(page, () => page.getByRole('button', { name: 'Скачать ВОР «Паркинг», xlsx' }).click())
      assert.equal(park.name, `ВОР_Паркинг_${label}.xlsx`)
      assert.deepEqual(anchors(park.book).sort(), own('Паркинг').map((it) => it.id).sort())

      // Объединённый: имя прежнее, позиции всех трёх ВОР, разделители документов.
      const all = await downloadOf(page, () => page.getByRole('button', { name: 'Скачать ВОР «Объединённый ВОР», xlsx' }).click())
      assert.equal(all.name, `ВОР_Объединённый_${label}.xlsx`)
      assert.deepEqual(all.book.sheets, ['Исходный ВОР', 'Материалы', 'Работы'])
      assert.deepEqual(anchors(all.book).sort(), items.filter((it) => !it.is_section).map((it) => it.id).sort())
      assert.deepEqual(all.book.rows('Исходный ВОР').filter((r) => String(r[0]).startsWith('===')).map((r) => r[0]),
        ['=== ВОР: Корпус 1 (30 позиций) ===', '=== ВОР: Корпус 2 (30 позиций) ===', '=== ВОР: Паркинг (30 позиций) ==='])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('xlsx: цена снабжения в файл не попадает и при выгрузке не запрашивается; в «Работах» цен работ нет', async () => {
    const { page, errors, close } = await open()
    try {
      await page.locator('.vor-table').waitFor()
      // Расход 7 × цена 123,45 = 864,15: ни цены, ни стоимости в книге быть не должно.
      await page.evaluate(() => {
        window.__fakeDb.tender_vor_supply_rates.push({ id: 'rate-x', tender_id: 'tender-1', estimate_name: 'Корпус 2', material_name: 'Материал 1-2', unit: 'шт', supply_price: 123.45 })
      })
      const c2 = await downloadOf(page, () => page.getByRole('button', { name: 'Скачать ВОР «Корпус 2», xlsx' }).click())
      assert.equal((await selects(page, 'tender_vor_supply_rates')).length, 0, 'цены снабжения для файла не нужны')
      const source = c2.book.rows('Исходный ВОР')
      const row = source.find((r) => r[2] === 'Материал 1-2')
      assert.equal(row[5], 7, 'объём материала на месте')
      assert.deepEqual([row[6], row[7]].map((v) => v ?? ''), ['', ''], 'цены заполняет подрядчик')
      const mats = c2.book.rows('Материалы')
      assert.deepEqual(mats[0], ['№', 'Наименование', 'Ед. изм.', 'Объём (сумма)', 'Кол-во позиций'])
      const cells = c2.book.sheets.flatMap((name) => c2.book.rows(name).flat()).map(String)
      assert.ok(!cells.some((v) => /снабжени/i.test(v) || v === '123.45' || v === '864.15'), 'внутренней цены нет ни на одном листе')
      assert.equal(c2.book.rows('Работы')[0].length, 5, 'у работ нет столбца цен')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Файлы ВОР ▾»: свёрнуты и не грузятся, пока не раскрыли; раскрываются списком файлов ВОР (РД здесь нет); прежние файлы — «Загружены ранее»', async () => {
    const { page, errors, close } = await open()
    try {
      await page.locator('.vor-table').waitFor()
      await settle(page)
      const btn = page.locator('.tsc-files-btn')
      assert.equal(text(await btn.innerText()), 'Файлы ВОР 1')
      assert.equal(await btn.getAttribute('aria-expanded'), 'false')
      assert.equal(await page.locator('.tsc-files').count(), 0, 'до раскрытия панели нет')
      const before = (await selects(page, 's3_documents')).length
      await btn.click()
      assert.equal(await btn.getAttribute('aria-expanded'), 'true')
      const panel = page.locator('.tsc-files')
      await panel.getByText('ВОР Корпус 1.xlsx').waitFor()
      assert.equal(await btn.getAttribute('aria-controls'), await panel.getAttribute('id'))
      assert.equal(await panel.locator('.tvr-title').innerText(), 'Ведомость объёмов работ')
      assert.equal(await panel.getByText('2026-200-АР.pdf').count(), 0, 'файлы РД — в подвкладке «РД»')
      assert.equal(await panel.getByText('Загружены ранее').count(), 0)
      assert.ok((await selects(page, 's3_documents')).length > before)
      // Свернуть и раскрыть: панель остаётся смонтированной, повторной загрузки нет.
      await btn.click()
      assert.equal(await panel.isHidden(), true)
      const loaded = (await selects(page, 's3_documents')).length
      await btn.click()
      assert.equal(await panel.isVisible(), true)
      await settle(page)
      assert.equal((await selects(page, 's3_documents')).length, loaded)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
    // Прежние файлы (до разделения на РД и ВОР) — в том же блоке, и в числе на кнопке.
    const legacy = await open()
    try {
      await legacy.page.evaluate(() => {
        window.__fakeDb.s3_documents.push({ id: 'doc-old-1', owner_type: 'tender', owner_id: 'tender-1', doc_category: 'vor', file_name: 'Старый ВОР.xlsx',
          s3_key: 'tenders/tender-1/old.xlsx', created_at: '2026-07-01T09:00:00Z', uploaded_by_name: 'Архипов А. М.', size_bytes: 9000 })
        window.__fakeTouch('s3_documents')
      })
      await renav(legacy.page)
      assert.equal(text(await legacy.page.locator('.tsc-files-btn').innerText()), 'Файлы ВОР 2')
      await legacy.page.locator('.tsc-files-btn').click()
      const section = legacy.page.locator('.tsc-files .tvr-section--legacy')
      await section.waitFor()
      assert.match(text(await section.innerText()), /Загружены ранее/)
      await section.getByText('Старый ВОР.xlsx').waitFor()
      assert.deepEqual(legacy.errors, [])
    } finally {
      await legacy.close()
    }
  })

  it('подвкладка «РД»: «Рабочая документация» без номеров шагов, «Шифр РД» под ней; файлов ВОР здесь нет', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-1?tab=pkg&sub=rd')
    try {
      await page.locator('.tvr-panel').waitFor({ timeout: 60000 })
      await page.getByText('2026-200-АР.pdf').first().waitFor()
      await page.locator('.tsc-rd-codes').waitFor()
      assert.equal(await page.locator('.tvr-step').count(), 0, 'номеров шагов нет')
      assert.deepEqual(await page.locator('.tvr-title').allInnerTexts(), ['Рабочая документация'])
      assert.equal(await page.locator('.tvr-section').count(), 1)
      assert.equal(await page.getByText('Ведомость объёмов работ').count(), 0)
      const heading = page.locator('.tsc-rd-codes .trd-title')
      assert.equal(await heading.innerText(), 'Шифр РД')
      const panel = await page.locator('.tvr-panel').boundingBox()
      const codes = await page.locator('.tsc-rd-codes').boundingBox()
      assert.ok(codes.y > panel.y + panel.height - 1, '«Шифр РД» ниже файлов')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('ТЗ, График и БСМ: таблицы документов своего раздела, у каждой — своя кнопка добавления; пустой БСМ — «Документов нет»', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-1?tab=pkg&sub=tz')
    try {
      const rows = () => page.locator('.tender-docs-tab tbody tr')
      await rows().first().waitFor()
      assert.deepEqual((await rows().locator('.gd-title-text').allInnerTexts()), ['Техническое задание'], 'в ТЗ — только карточка ТЗ')
      const materials = text(await rows().first().locator('.gd-col-materials').innerText())
      assert.ok(/Папка ТЗ/.test(materials) && /ТЗ фасад\.pdf 117 КБ/.test(materials), materials)
      assert.equal(await page.getByRole('button', { name: '+ Добавить ТЗ' }).count(), 1)
      assert.equal(await page.getByRole('button', { name: '+ Добавить документ' }).count(), 0)
      await page.getByRole('tab', { name: /^График/ }).click()
      await page.locator('.tender-docs-tab .gd-title-text', { hasText: 'График выполнения работ' }).waitFor()
      assert.deepEqual((await rows().locator('.gd-title-text').allInnerTexts()), ['График выполнения работ'])
      assert.equal(await page.getByRole('button', { name: '+ Добавить график' }).count(), 1)
      await page.getByRole('tab', { name: /^БСМ/ }).click()
      await page.locator('.tender-docs-tab .tsc-empty').waitFor()
      assert.equal(text(await page.locator('.tender-docs-tab .tsc-empty').innerText()), 'Документов нет')
      assert.equal(await rows().count(), 0)
      assert.equal(await page.getByRole('button', { name: '+ Добавить БСМ' }).count(), 1)
      assert.equal(await page.locator('.tsc-seg [data-sub="bsm"] .tender-tab-count').count(), 0, 'у пустого раздела счётчика нет')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  // Форма карточки документа: наименование, ссылка; раздел — выпадающий список «Раздел».
  const fillDocForm = async (page, title, url = 'https://example.invalid/doc') => {
    const form = page.locator('.gd-modal')
    await form.waitFor()
    await form.getByLabel('Наименование документа').fill(title)
    await form.getByRole('button', { name: '+ Добавить ссылку' }).click()
    await form.getByPlaceholder('https://...').fill(url)
    return form
  }

  it('новая карточка создаётся в разделе подвкладки; поле «Раздел» в форме; сводка и счётчики подвкладок пересчитываются', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-1?tab=pkg&sub=bsm')
    try {
      await page.getByRole('button', { name: '+ Добавить БСМ' }).click()
      const form = await fillDocForm(page, 'Бюджет строительных материалов')
      const field = form.getByLabel('Раздел')
      assert.equal(await field.inputValue(), 'bsm', 'раздел — подвкладки')
      assert.deepEqual(await field.locator('optgroup').evaluateAll((els) => els.map((g) => [g.label, [...g.querySelectorAll('option')].map((o) => o.textContent)])), [
        ['Тендерный пакет', ['ТЗ', 'График', 'БСМ']],
        ['Анализ расценок и ПЗ', ['Прочие документы']],
        ['Сводные КП', ['Прочие документы тендера']],
      ])
      await form.getByRole('button', { name: 'Сохранить' }).click()
      await form.waitFor({ state: 'detached' })
      await page.locator('.tender-docs-tab .gd-title-text', { hasText: 'Бюджет строительных материалов' }).waitFor()
      const saved = (await fakeRows(page, 'tender_docs')).find((d) => d.title === 'Бюджет строительных материалов')
      assert.equal(saved.section, 'bsm')
      assert.equal(saved.tender_id, 'tender-1')
      assert.equal(saved.is_final, false)
      assert.equal(text(await page.locator('.tsc-seg [data-sub="bsm"]').innerText()), 'БСМ 1')
      await page.getByRole('tab', { name: /^Тендерный пакет ВОР: файлов 1 · позиций 90 · РД 2 · ТЗ · График · БСМ$/ }).waitFor()
      // «Прочие» новой карточки не получили.
      await card(page, 'Сводные КП').click()
      assert.equal(text(await page.locator('details.tsc-other summary').innerText()), 'Прочие документы тендера 1')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('смена раздела в форме: карточка уходит из «Прочих» в ТЗ и обратно; у итоговой карточки поля «Раздел» нет', async () => {
    const { page, errors, close } = await open('screenFinal=1', '/tenders/tender-1?tab=kp')
    try {
      const other = page.locator('details.tsc-other')
      await other.locator('summary').click()
      const rows = other.locator('.tender-docs-tab tbody tr')
      await rows.first().waitFor()
      assert.deepEqual(await other.locator('.gd-title-text').allInnerTexts(), ['Итоговый документ (решение о выборе подрядчика)', 'Сводка по тендеру'])
      // Итоговая карточка: раздел не меняется (CHECK в базе), поля в форме нет.
      await rows.filter({ hasText: 'Итоговый документ' }).getByRole('button', { name: 'Редактировать документ' }).click()
      await page.locator('.gd-modal').waitFor()
      assert.equal(await page.locator('.gd-modal').getByLabel('Раздел').count(), 0)
      await page.locator('.gd-modal').getByRole('button', { name: 'Отмена' }).click()
      await page.locator('.gd-modal').waitFor({ state: 'detached' })
      // Обычная — в раздел «ТЗ».
      await rows.filter({ hasText: 'Сводка по тендеру' }).getByRole('button', { name: 'Редактировать документ' }).click()
      const form = page.locator('.gd-modal')
      await form.waitFor()
      assert.equal(await form.getByLabel('Раздел').inputValue(), '', 'у прежней карточки — «Прочие»')
      await form.getByLabel('Раздел').selectOption('tz')
      await form.getByRole('button', { name: 'Сохранить' }).click()
      await form.waitFor({ state: 'detached' })
      await page.waitForFunction(() => document.querySelectorAll('details.tsc-other .gd-title-text').length === 1)
      assert.deepEqual(await other.locator('.gd-title-text').allInnerTexts(), ['Итоговый документ (решение о выборе подрядчика)'], 'из «Прочих» ушла')
      assert.equal((await fakeRows(page, 'tender_docs')).find((d) => d.id === 'td-1').section, 'tz')
      assert.equal(text(await other.locator('summary').innerText()), 'Прочие документы тендера 1')
      await page.getByRole('tab', { name: /^Тендерный пакет ВОР: файлов 1 · позиций 90 · РД 2 · ТЗ · График$/ }).waitFor()
      // В ТЗ — теперь две карточки; вернуть в «Прочие» из ТЗ.
      await card(page, 'Тендерный пакет').click()
      await page.getByRole('tab', { name: /^ТЗ/ }).click()
      await page.locator('.tender-docs-tab tbody tr').nth(1).waitFor()
      assert.deepEqual(await page.locator('.tender-docs-tab .gd-title-text').allInnerTexts().then((t) => t.sort()), ['Сводка по тендеру', 'Техническое задание'])
      assert.equal(text(await page.locator('.tsc-seg [data-sub="tz"]').innerText()), 'ТЗ 2')
      await page.locator('.tender-docs-tab tbody tr', { hasText: 'Сводка по тендеру' }).getByRole('button', { name: 'Редактировать документ' }).click()
      await page.locator('.gd-modal').getByLabel('Раздел').selectOption('')
      await page.locator('.gd-modal').getByRole('button', { name: 'Сохранить' }).click()
      await page.locator('.gd-modal').waitFor({ state: 'detached' })
      await page.waitForFunction(() => document.querySelectorAll('.tender-docs-tab .gd-title-text').length === 1)
      assert.equal((await fakeRows(page, 'tender_docs')).find((d) => d.id === 'td-1').section, null)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('прямая ссылка на «ТЗ»: ответ сводки «раздел есть» таблицу не перечитывает; карточки раздела читаются один раз', async () => {
    // Ответ лёгкой выборки сводки приходит позже таблицы: страница узнаёт «раздел есть» после первой загрузки таблицы.
    const { page, errors, close } = await open('', '/tenders/tender-1?tab=pkg&sub=tz', {
      init: () => { window.__fakeHold = ({ table, op, filters }) => (table === 'tender_docs' && op === 'select' && filters.length === 1 ? { delay: 1200 } : {}) },
    })
    try {
      await page.locator('.tender-docs-tab tbody tr').first().waitFor()
      await page.getByRole('tab', { name: /^Тендерный пакет ВОР: файлов 1 · позиций 90 · РД 2 · ТЗ · График$/ }).waitFor({ timeout: 10000 })
      await settle(page)
      await page.waitForTimeout(400)
      const docs = await selects(page, 'tender_docs')
      assert.equal(docs.length, 2, 'сводка и таблица раздела — по одной выборке, без повторной')
      assert.deepEqual(docs.map((r) => r.missing || null), [null, null])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  // База отвечает PGRST204 на запись раздела (миграция применена, а кэш схемы PostgREST ещё старый), чтение проходит.
  const writeRefused = () => {
    window.__fakeHold = ({ table, op }) => (table === 'tender_docs' && (op === 'insert' || op === 'update')
      ? { error: { code: 'PGRST204', message: "Could not find the 'section' column of 'tender_docs' in the schema cache" } }
      : {})
  }
  const SECTION_REFUSED = 'Разделы документов появятся после обновления базы — документ не сохранён.'

  it('запись раздела отвечена PGRST204 (кэш схемы старый): понятный текст в форме, карточка не создаётся и не уходит в «Прочие», повтора без раздела нет', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-1?tab=pkg&sub=bsm', { init: writeRefused })
    try {
      await page.getByRole('button', { name: '+ Добавить БСМ' }).click()
      const form = await fillDocForm(page, 'Бюджет строительных материалов')
      await form.getByRole('button', { name: 'Сохранить' }).click()
      await form.getByText(SECTION_REFUSED).waitFor()
      assert.equal(await form.getByText(/Не удалось сохранить документ/).count(), 0, 'сырой ошибки нет')
      assert.equal((await fakeRows(page, 'tender_docs')).some((d) => d.title === 'Бюджет строительных материалов'), false, 'карточка не создана')
      // Раздел признан недоступным: за формой — подсказка, поля «Раздел» нет.
      await page.locator('.tender-docs-tab > .tsc-empty', { hasText: 'Разделы документов появятся после обновления базы' }).waitFor()
      assert.equal(await form.getByLabel('Раздел').count(), 0)
      // Ещё одно нажатие «Сохранить» не кладёт карточку в «Прочие» молча.
      const writes = async () => (await requests(page, 'tender_docs')).filter((r) => r.op === 'insert').length
      const before = await writes()
      await form.getByRole('button', { name: 'Сохранить' }).click()
      await form.getByText(SECTION_REFUSED).waitFor()
      assert.equal(await writes(), before, 'повторной записи без раздела не было')
      assert.equal((await fakeRows(page, 'tender_docs')).some((d) => d.title === 'Бюджет строительных материалов'), false)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('смена раздела при ответе PGRST204: карточка остаётся на месте, форма говорит почему', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-1?tab=kp', { init: writeRefused })
    try {
      const other = page.locator('details.tsc-other')
      await other.locator('summary').click()
      const row = other.locator('.tender-docs-tab tbody tr', { hasText: 'Сводка по тендеру' })
      await row.getByRole('button', { name: 'Редактировать документ' }).click()
      const form = page.locator('.gd-modal')
      await form.getByLabel('Раздел').selectOption('tz')
      await form.getByRole('button', { name: 'Сохранить' }).click()
      await form.getByText(SECTION_REFUSED).waitFor()
      assert.equal((await fakeRows(page, 'tender_docs')).find((d) => d.id === 'td-1').section, null, 'раздел не менялся')
      await form.getByRole('button', { name: 'Отмена' }).click()
      await form.waitFor({ state: 'detached' })
      assert.equal(await other.locator('.gd-title-text', { hasText: 'Сводка по тендеру' }).count(), 1, 'карточка на месте')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Анализ расценок и ПЗ» → «Прочие документы»: карточки раздела analysis — добавить со ссылкой и файлом, изменить, удалить; сводка пакета и «Прочие документы тендера» не меняются', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-1?tab=anl&sub=docs')
    try {
      const subs = async () => (await page.locator('.tsc-seg [role="tab"]').allInnerTexts()).map(text)
      await page.locator('.tender-docs-tab .tsc-empty').waitFor()
      assert.deepEqual((await subs()).map((s) => s.replace(/ \d+$/, '')), ['План затрат', 'Работы', 'Материалы', 'Прочие документы'])
      assert.equal((await subs()).at(-1), 'Прочие документы', 'у пустого раздела счётчика нет')
      assert.equal(await page.locator('.tsc-seg .btn-view-toggle.active').getAttribute('data-sub'), 'docs', 'прямая ссылка')
      assert.equal(text(await page.locator('.tender-docs-tab .tsc-empty').innerText()), 'Документов нет')

      await page.getByRole('button', { name: '+ Добавить документ' }).click()
      const form = await fillDocForm(page, 'Промежуточный расчёт')
      assert.equal(await form.getByLabel('Раздел').inputValue(), 'analysis', 'раздел — подвкладки')
      await form.locator('input[type="file"]').setInputFiles({ name: 'Расчёт.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') })
      await form.getByRole('button', { name: 'Сохранить' }).click()
      await form.waitFor({ state: 'detached' })
      const row = page.locator('.tender-docs-tab tbody tr', { hasText: 'Промежуточный расчёт' })
      await row.waitFor()
      await row.locator('button.gd-material-file', { hasText: 'Расчёт.pdf' }).waitFor()
      const saved = (await fakeRows(page, 'tender_docs')).find((d) => d.title === 'Промежуточный расчёт')
      assert.equal(saved.section, 'analysis')
      assert.equal(saved.tender_id, 'tender-1')
      await page.waitForFunction(() => document.querySelector('.tsc-seg [data-sub="docs"]').textContent.includes('1'))
      assert.equal((await subs()).at(-1), 'Прочие документы 1')
      await page.getByRole('tab', { name: /^Тендерный пакет ВОР: файлов 1 · позиций 90 · РД 2 · ТЗ · График$/ }).waitFor()

      await row.getByRole('button', { name: 'Редактировать документ' }).click()
      const edit = page.locator('.gd-modal')
      await edit.getByLabel('Наименование документа').fill('Расчёт монолита')
      await edit.getByRole('button', { name: 'Сохранить' }).click()
      await edit.waitFor({ state: 'detached' })
      const renamed = page.locator('.tender-docs-tab tbody tr', { hasText: 'Расчёт монолита' })
      await renamed.waitFor()

      await card(page, 'Сводные КП').click()
      assert.equal(text(await page.locator('details.tsc-other summary').innerText()), 'Прочие документы тендера 1', 'карточка анализа туда не попала')
      await card(page, 'Анализ расценок').click()
      await page.getByRole('tab', { name: /^Прочие документы/ }).click()
      await renamed.getByRole('button', { name: 'Удалить' }).click()
      await page.locator('.tender-docs-tab .tsc-empty', { hasText: 'Документов нет' }).waitFor()
      assert.equal((await fakeRows(page, 'tender_docs')).some((d) => d.section === 'analysis'), false)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  // База без 20270412 (прежний портал): столбец есть, значения analysis нет — запись отвечает нарушением CHECK.
  const sectionValueRefused = () => {
    window.__fakeHold = ({ table, op }) => (table === 'tender_docs' && (op === 'insert' || op === 'update')
      ? { error: { code: '23514', message: 'new row for relation "tender_docs" violates check constraint "tender_docs_section_check"' } }
      : {})
  }
  const ANALYSIS_REFUSED = 'Раздел «Прочие документы» появится после обновления базы — документ не сохранён.'

  it('без 20270412 (23514): в форме понятный текст, карточка не создаётся, подвкладка переходит в подсказку без кнопки; перенос из «Сводных КП» — тот же текст, карточка на месте', async () => {
    {
      const { page, errors, close } = await open('', '/tenders/tender-1?tab=anl&sub=docs', { init: sectionValueRefused })
      try {
        await page.getByRole('button', { name: '+ Добавить документ' }).click()
        const form = await fillDocForm(page, 'Промежуточный расчёт')
        await form.getByRole('button', { name: 'Сохранить' }).click()
        await form.getByText(ANALYSIS_REFUSED).waitFor()
        assert.equal(await form.getByText(/Не удалось сохранить документ/).count(), 0, 'сырой ошибки нет')
        assert.equal((await fakeRows(page, 'tender_docs')).some((d) => d.title === 'Промежуточный расчёт'), false, 'карточка не создана')
        await page.locator('.tender-docs-tab > .tsc-empty', { hasText: 'Разделы документов появятся после обновления базы' }).waitFor()
        assert.equal(await page.getByRole('button', { name: '+ Добавить документ' }).count(), 0)
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    }
    const { page, errors, close } = await open('', '/tenders/tender-1?tab=kp', { init: sectionValueRefused })
    try {
      const other = page.locator('details.tsc-other')
      await other.locator('summary').click()
      const row = other.locator('.tender-docs-tab tbody tr', { hasText: 'Сводка по тендеру' })
      await row.getByRole('button', { name: 'Редактировать документ' }).click()
      const form = page.locator('.gd-modal')
      await form.getByLabel('Раздел').selectOption('analysis')
      await form.getByRole('button', { name: 'Сохранить' }).click()
      await form.getByText(ANALYSIS_REFUSED).waitFor()
      assert.equal((await fakeRows(page, 'tender_docs')).find((d) => d.id === 'td-1').section, null, 'раздел не менялся')
      await form.getByRole('button', { name: 'Отмена' }).click()
      await form.waitFor({ state: 'detached' })
      assert.equal(await other.locator('.gd-title-text', { hasText: 'Сводка по тендеру' }).count(), 1, 'карточка на месте')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('без столбца раздела (миграция не применена): подвкладки ТЗ / График / БСМ — подсказка без кнопок, «Прочие» — все карточки, сводка без слов, ошибок нет', async () => {
    const { page, errors, close } = await open('screenNoSection=1', '/tenders/tender-1?tab=pkg&sub=tz')
    try {
      await settle(page)
      assert.match(text(await card(page, 'Тендерный пакет').innerText()), /^Тендерный пакет ВОР: файлов 1 · позиций 90 · РД 2$/, 'слов разделов нет')
      assert.deepEqual((await page.locator('.tsc-seg [role="tab"]').allInnerTexts()).map(text), ['ВОР 90', 'РД 2', 'ТЗ', 'График', 'БСМ'], 'счётчиков разделов нет')
      for (const [sub, label] of [['tz', 'ТЗ'], ['graph', 'График'], ['bsm', 'БСМ']]) {
        await page.getByRole('tab', { name: new RegExp(`^${label}`) }).click()
        await page.locator('.tender-docs-tab .tsc-empty').waitFor()
        assert.equal(text(await page.locator('.tender-docs-tab').innerText()), 'Разделы документов появятся после обновления базы', sub)
        assert.equal(await page.locator('.tender-docs-tab button').count(), 0, `${sub}: кнопок добавления нет`)
        assert.equal(await page.locator('.tender-docs-tab table').count(), 0)
      }
      // «Прочие документы» анализа — та же подсказка без кнопок.
      await card(page, 'Анализ расценок').click()
      await page.getByRole('tab', { name: /^Прочие документы/ }).click()
      await page.locator('.tender-docs-tab .tsc-empty').waitFor()
      assert.equal(text(await page.locator('.tender-docs-tab').innerText()), 'Разделы документов появятся после обновления базы', 'docs')
      assert.equal(await page.locator('.tender-docs-tab button').count(), 0)
      // Одна лёгкая выборка при открытии (с откатом на прежние столбцы); раздельных запросов с разделом не было.
      const docsSelects = await selects(page, 'tender_docs')
      assert.deepEqual(docsSelects.map((r) => Boolean(r.missing)), [true, false], 'выборка с разделом отвечена 42703, затем прежняя')
      // «Прочие»: все карточки, форма без поля «Раздел», новая карточка пишется без раздела.
      await card(page, 'Сводные КП').click()
      const other = page.locator('details.tsc-other')
      assert.equal(text(await other.locator('summary').innerText()), 'Прочие документы тендера 3')
      await other.locator('summary').click()
      await other.locator('.tender-docs-tab tbody tr').nth(2).waitFor()
      assert.deepEqual((await other.locator('.gd-title-text').allInnerTexts()).sort(), ['График выполнения работ', 'Сводка по тендеру', 'Техническое задание'])
      await other.getByRole('button', { name: '+ Добавить документ' }).click()
      const form = await fillDocForm(page, 'Новая карточка без раздела')
      assert.equal(await form.getByLabel('Раздел').count(), 0, 'поля «Раздел» нет')
      await form.getByRole('button', { name: 'Сохранить' }).click()
      await form.waitFor({ state: 'detached' })
      await other.locator('.gd-title-text', { hasText: 'Новая карточка без раздела' }).waitFor()
      const created = (await fakeRows(page, 'tender_docs')).find((d) => d.title === 'Новая карточка без раздела')
      assert.equal('section' in created, false, 'без столбца раздел в запись не попадает')
      // Правка существующей карточки тоже не пишет раздел.
      await other.locator('tbody tr', { hasText: 'Сводка по тендеру' }).getByRole('button', { name: 'Редактировать документ' }).click()
      await page.locator('.gd-modal').getByLabel('Описание / примечание').fill('Правка без раздела')
      await page.locator('.gd-modal').getByRole('button', { name: 'Сохранить' }).click()
      await page.locator('.gd-modal').waitFor({ state: 'detached' })
      assert.equal((await fakeRows(page, 'tender_docs')).find((d) => d.id === 'td-1').description, 'Правка без раздела')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Архив» вкладки пакета: «Тендерный пакет» и «ВОРы и РД» из прежней шапки; «Документы (N)» — окна со списками файлов', async () => {
    const { page, errors, close } = await open()
    try {
      const btn = page.locator('.tsc-arch-btn')
      assert.equal(text(await btn.innerText()), 'Архив 2')
      assert.equal(await btn.getAttribute('aria-expanded'), 'false')
      assert.equal(await page.locator('.tsc-arch').count(), 0)
      await btn.click()
      assert.equal(await btn.getAttribute('aria-expanded'), 'true')
      const pkg = page.locator('.tsc-arch tr[data-archive="package"]')
      assert.equal(await pkg.locator('a').getAttribute('href'), 'https://example.invalid/package-200')
      const vor = page.locator('.tsc-arch tr[data-archive="vorrd"]')
      assert.equal(await seen(vor), 'ВОРы и РД В работе 01.08.2026 — 25.08.2026 Сметова Е. А. Документы (3)')
      // «Документы (N)» тендерного пакета — окно файлов пакета (одна категория).
      await pkg.getByRole('button', { name: /Документы/ }).click()
      await page.locator('.s3-doc-modal-title', { hasText: 'Документы тендерного пакета' }).waitFor()
      await page.getByText('Тендерный пакет № 200.pdf').waitFor()
      await page.locator('.s3-doc-modal-close').click()
      await page.locator('.s3-doc-modal-overlay').waitFor({ state: 'detached' })
      // «Документы (N)» у «ВОРов и РД» — окно со списками РД и ВОР (по списку на категорию), подвкладка не меняется.
      await vor.getByRole('button', { name: /Документы/ }).click()
      const modal = page.locator('.s3-doc-modal')
      await page.locator('.s3-doc-modal-title', { hasText: 'Документы ВОР и РД' }).waitFor()
      assert.equal(await page.locator('.tsc-seg .btn-view-toggle.active').getAttribute('data-sub'), 'vor')
      await modal.getByText('2026-200-АР.pdf').waitFor()
      await modal.getByText('ВОР Корпус 1.xlsx').waitFor()
      assert.deepEqual(await modal.locator('.s3-doc-title').allInnerTexts(), ['Рабочая документация (РД)', 'Ведомости объёмов работ (ВОР)'], 'по списку на категорию')
      assert.equal(await modal.getByText('Загружены ранее').count(), 0, 'прежних файлов нет — списка нет')
      assert.deepEqual(await modal.locator(FILE_NAMES).allInnerTexts().then((t) => t.map(text).sort()), ['2026-200-АР.pdf', '2026-200-КЖ.pdf', 'ВОР Корпус 1.xlsx'], 'текущие файлы; прежняя версия ведомости свёрнута')
      // В таком окне только смотрят, скачивают и удаляют: РД грузят в подвкладке (с шифрами), ВОР — в «Файлы ВОР».
      assert.equal(await modal.getByRole('button', { name: /Загрузить/ }).count(), 0)
      assert.ok((await modal.locator('.s3-doc-btn-danger').count()) >= 3, 'удаление — у редактора')
      await page.locator('.s3-doc-modal-close').click()
      await page.locator('.s3-doc-modal-overlay').waitFor({ state: 'detached' })
      await btn.click()
      assert.equal(await page.locator('.tsc-arch').count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('окно «Документы (N)»: версии ведомости — один файл с отметкой «Версия 2», прежняя под «Все версии»; N архива равно числу файлов окна', async () => {
    const { page, errors, close } = await open()
    try {
      await page.locator('.tsc-arch-btn').click()
      const vor = page.locator('.tsc-arch tr[data-archive="vorrd"]')
      assert.match(await seen(vor), /Документы \(3\)$/, '2 РД + одна ведомость (две версии одного файла)')
      await vor.getByRole('button', { name: /Документы/ }).click()
      const modal = page.locator('.s3-doc-modal')
      await modal.getByText('ВОР Корпус 1.xlsx').waitFor()
      // Список ведомостей — с версиями: одна строка с отметкой, прежняя версия не показана.
      const vorList = modal.locator('.s3-doc-list', { has: page.locator('.s3-doc-title', { hasText: 'Ведомости' }) })
      assert.equal(await vorList.locator('tbody tr').count(), 1)
      assert.equal(text(await vorList.locator('.s3-ver-chip').innerText()), 'Версия 2')
      assert.equal(await modal.getByText('ВОР Корпус 1 до правок.xlsx').count(), 0)
      // N архива — число файлов в окне (версии одного файла считаются один раз).
      assert.equal(await modal.locator(FILE_NAMES).count(), 3)
      // Прежняя версия — под подписью версий, как в панели «Файлы ВОР».
      await vorList.getByRole('button', { name: /Все 2 версии/ }).click()
      await vorList.getByText('ВОР Корпус 1 до правок.xlsx').waitFor()
      assert.deepEqual(await vorList.locator('.s3-ver-chip').allInnerTexts().then((t) => t.map(text)), ['Версия 2', 'Версия 1'])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('удаление файла в окне «Документы (N)»: смонтированные панели «Файлы ВОР» и «РД» не остаются со старым списком', async () => {
    const vorTab = await open()
    try {
      await vorTab.page.locator('.vor-table').waitFor()
      await vorTab.page.locator('.tsc-files-btn').click()
      const panel = vorTab.page.locator('.tsc-files')
      await panel.getByText('ВОР Корпус 1.xlsx').waitFor()
      // Панель скрыта (но смонтирована), окно удаляет текущую версию ведомости.
      await vorTab.page.locator('.tsc-files-btn').click()
      await vorTab.page.locator('.tsc-arch-btn').click()
      await vorTab.page.locator('.tsc-arch tr[data-archive="vorrd"]').getByRole('button', { name: /Документы/ }).click()
      const modal = vorTab.page.locator('.s3-doc-modal')
      await modal.getByText('ВОР Корпус 1.xlsx').waitFor()
      await modal.locator('tr', { hasText: 'ВОР Корпус 1.xlsx' }).locator('.s3-doc-btn-danger').click()
      await modal.getByText('ВОР Корпус 1.xlsx').waitFor({ state: 'detached' })
      await vorTab.page.locator('.s3-doc-modal-close').click()
      await vorTab.page.locator('.tsc-files-btn').click()
      await panel.getByText('ВОР Корпус 1 до правок.xlsx').waitFor()
      assert.equal(await panel.getByText('ВОР Корпус 1.xlsx').count(), 0, 'удалённого файла в панели нет')
      assert.equal(text(await vorTab.page.locator('.tsc-files-btn').innerText()), 'Файлы ВОР 1')
      assert.deepEqual(vorTab.errors, [])
    } finally {
      await vorTab.close()
    }
    const rdTab = await open('', '/tenders/tender-1?tab=pkg&sub=rd')
    try {
      await rdTab.page.locator('.tvr-table').getByText('2026-200-АР.pdf').waitFor()
      await rdTab.page.locator('.tsc-arch-btn').click()
      await rdTab.page.locator('.tsc-arch tr[data-archive="vorrd"]').getByRole('button', { name: /Документы/ }).click()
      const modal = rdTab.page.locator('.s3-doc-modal')
      await modal.getByText('2026-200-АР.pdf').waitFor()
      await modal.locator('tr', { hasText: '2026-200-АР.pdf' }).locator('.s3-doc-btn-danger').click()
      await modal.getByText('2026-200-АР.pdf').waitFor({ state: 'detached' })
      await rdTab.page.locator('.s3-doc-modal-close').click()
      await rdTab.page.locator('.tvr-table').getByText('2026-200-КЖ.pdf').waitFor()
      assert.equal(await rdTab.page.locator('.tvr-table').getByText('2026-200-АР.pdf').count(), 0, 'удалённого файла РД в панели нет')
      await rdTab.page.getByRole('tab', { name: /^Тендерный пакет/ }).waitFor()
      assert.match(text(await rdTab.page.locator('.tsc-arch tr[data-archive="vorrd"]').innerText()), /Документы \(2\)$/)
      assert.deepEqual(rdTab.errors, [])
    } finally {
      await rdTab.close()
    }
  })

  it('окно «Документы (N)» у «ВОРов и РД»: прежние файлы — отдельным списком; без права правки — без загрузки и удаления', async () => {
    const { page, errors, close } = await open('canEdit=0')
    try {
      await page.evaluate(() => {
        window.__fakeDb.s3_documents.push({ id: 'doc-old-2', owner_type: 'tender', owner_id: 'tender-1', doc_category: 'vor', file_name: 'Старый ВОР.xlsx',
          s3_key: 'tenders/tender-1/old.xlsx', created_at: '2026-07-01T09:00:00Z', uploaded_by_name: 'Архипов А. М.', size_bytes: 9000 })
        window.__fakeTouch('s3_documents')
      })
      await renav(page)
      await page.locator('.tsc-arch-btn').click()
      const vor = page.locator('.tsc-arch tr[data-archive="vorrd"]')
      assert.match(await seen(vor), /Документы \(4\)$/)
      await vor.getByRole('button', { name: /Документы/ }).click()
      const modal = page.locator('.s3-doc-modal')
      await modal.getByText('Старый ВОР.xlsx').waitFor()
      assert.deepEqual(await modal.locator('.s3-doc-title').allInnerTexts(), ['Рабочая документация (РД)', 'Ведомости объёмов работ (ВОР)', 'Загружены ранее'])
      assert.deepEqual(await modal.locator(FILE_NAMES).allInnerTexts().then((t) => t.map(text).sort()), ['2026-200-АР.pdf', '2026-200-КЖ.pdf', 'ВОР Корпус 1.xlsx', 'Старый ВОР.xlsx'])
      assert.equal(await modal.getByRole('button', { name: /Загрузить/ }).count(), 0)
      assert.equal(await modal.locator('.s3-doc-btn-danger').count(), 0, 'без права правки удалять нельзя')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  // Тендер без данных для архива: без ссылки и файлов пакета, без этапа ВОР, без тендера на материалы, план затрат не начат.
  const emptyTender = (page, id = 'tender-2', extra = {}) => page.evaluate(([tid, more]) => {
    const t = window.__fakeDb.tenders.find((x) => x.id === tid)
    Object.assign(t, { vor_status: 'not_started', tender_package_link: null, materials_tender: null, cost_plan_status: 'not_started', ...more })
    window.__navigate(`/tenders/${tid}`)
  }, [id, extra])

  it('без права правки: без данных нет строк архива и нет кнопки «Архив»; план затрат — «не заполнен»', async () => {
    const { page, errors, close } = await open('canEdit=0')
    try {
      await emptyTender(page)
      await page.locator('.tsc-crumb-cur', { hasText: '№ 199' }).waitFor()
      await settle(page)
      assert.equal(await page.locator('.tsc-arch-btn').count(), 0)
      await card(page, 'Анализ расценок').click()
      await page.locator('.tsc-pz').waitFor()
      assert.equal(await page.locator('.tsc-arch-btn').count(), 0)
      assert.equal(text(await page.locator('.tsc-pz').innerText()), 'План затрат не заполнен')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('у редактора «Тендерный пакет» в архиве есть всегда: «Документы (0)» открывают окно с загрузкой файлов пакета', async () => {
    const { page, errors, close } = await open()
    try {
      await emptyTender(page)
      await page.locator('.tsc-crumb-cur', { hasText: '№ 199' }).waitFor()
      await settle(page)
      const btn = page.locator('.tsc-arch-btn')
      assert.equal(text(await btn.innerText()), 'Архив 1')
      await btn.click()
      const row = page.locator('.tsc-arch tr[data-archive="package"]')
      assert.equal(await page.locator('.tsc-arch tbody tr').count(), 1, 'только пакет: «ВОРы и РД» без данных строки не получает')
      assert.equal(await seen(row), 'Тендерный пакет — — — Документы (0)')
      await row.getByRole('button', { name: /Документы/ }).click()
      await page.locator('.s3-doc-modal-title', { hasText: 'Документы тендерного пакета' }).waitFor()
      assert.equal(await page.locator('.s3-doc-modal').getByRole('button', { name: /Загрузить/ }).count() >= 1, true, 'загрузка файлов пакета доступна')
      await page.locator('.s3-doc-modal-close').click()
      // Вкладка анализа без данных — архива нет и у редактора.
      await card(page, 'Анализ расценок').click()
      await page.locator('.tsc-pz').waitFor()
      assert.equal(await page.locator('.tsc-arch-btn').count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('удалённый тендер у редактора без данных — архива нет (как без права правки)', async () => {
    const { page, errors, close } = await open()
    try {
      await emptyTender(page, 'tender-3', { deleted_at: '2026-11-01T00:00:00Z' })
      await page.locator('.tsc-crumb-cur', { hasText: '№ 198' }).waitFor()
      await settle(page)
      assert.equal(await page.locator('.tsc-arch-btn').count(), 0)
      assert.equal(await page.getByRole('button', { name: 'Редактировать' }).count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Анализ расценок и ПЗ»: карточка плана затрат из cost_plan_*, архив «Тендер на материалы»', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-1?tab=anl&sub=pz')
    try {
      const pz = page.locator('.tsc-pz')
      // Своего заголовка «План затрат» у карточки нет (это подпись подвкладки): статус — первым столбцом полосы.
      assert.equal(await pz.locator('h3').count(), 0)
      assert.deepEqual((await pz.locator('th').allInnerTexts()).map(text), ['Статус', 'Срок', 'Ответственный', 'Документ'])
      assert.equal(text(await pz.locator('td[data-col="status"]').innerText()), 'Ожидание КП')
      assert.equal(await pz.locator('td[data-col="status"] .phase-awaiting').count(), 1)
      assert.equal(text(await pz.locator('td[data-col="term"]').innerText()), '01.09.2026 — 25.10.2026')
      assert.equal(await seen(pz.locator('td[data-col="who"]')), 'Экономова И. П.')
      assert.equal(text(await pz.locator('td[data-col="doc"]').innerText()), 'Нет ссылки')
      await page.locator('.tsc-arch-btn').click()
      assert.equal(await seen(page.locator('.tsc-arch tr[data-archive="materials"]')),
        'Тендер на материалы В работе срок КП 30.10.2026 Снабженцев С. С. Открыть КП')
      assert.equal(await page.locator('.tsc-arch tr[data-archive="materials"] a').getAttribute('href'), 'https://example.invalid/kp-materials')
      // Ссылка на документ плана затрат — плашкой «ПЗ ↗» (как в «Проверке КП»), без текста «Открыть документ».
      await page.evaluate(() => { window.__fakeDb.tenders.find((x) => x.id === 'tender-1').cost_plan_link = 'https://example.invalid/pz-200' })
      await renav(page)
      await card(page, 'Анализ расценок').click()
      const pzLink = page.locator('.tsc-pz a.tsc-doclink[data-doc="pz"]')
      await pzLink.waitFor()
      assert.equal(await pzLink.getAttribute('href'), 'https://example.invalid/pz-200')
      assert.equal(await pzLink.getAttribute('target'), '_blank')
      assert.equal(text(await pzLink.innerText()), 'ПЗ')
      assert.equal(await page.locator('.tsc-pz', { hasText: 'Открыть документ' }).count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('шапка: плашки «ПЗ» и «Сводная КП» — без ссылки пунктиром, со ссылкой открываются в новой вкладке, путь — подписью с подсказкой', async () => {
    const { page, errors, close } = await open()
    try {
      const chip = (kind) => page.locator(`.tsc-head .tsc-links .tsc-doclink[data-doc="${kind}"]`)
      await chip('pz').waitFor()
      // Без ссылок: место видно, ссылок нет.
      for (const kind of ['pz', 'summary']) {
        assert.equal(await chip(kind).evaluate((el) => el.tagName), 'SPAN', kind)
        assert.match(await chip(kind).getAttribute('class'), /is-none/, kind)
      }
      assert.equal(await chip('pz').getAttribute('title'), 'ПЗ: ссылки пока нет')
      assert.equal(await seen(chip('summary')), 'Сводная КП')
      // Плашки стоят перед значками ✎ ⟲ в той же строке, что и название.
      const order = await page.evaluate(() => {
        const names = (q) => [...document.querySelector(q).children].map((el) => el.className.split(' ')[0] || el.tagName)
        return { last: names('.tsc-title').at(-1), side: names('.tsc-side') }
      })
      assert.deepEqual(order, { last: 'tsc-side', side: ['tsc-links', 'tsc-tools'] })
      // Обе ссылки: открываются в новой вкладке, адрес — в подсказке.
      await page.evaluate(() => {
        const t = window.__fakeDb.tenders.find((x) => x.id === 'tender-1')
        t.cost_plan_link = 'https://example.invalid/pz-200'
        t.summary_proposal_link = 'https://example.invalid/summary-200'
      })
      await renav(page)
      await page.locator('.tsc-head a.tsc-doclink[data-doc="pz"]').waitFor()
      const pz = page.getByRole('link', { name: 'ПЗ — открыть план затрат' })
      assert.equal(await pz.getAttribute('href'), 'https://example.invalid/pz-200')
      assert.equal(await pz.getAttribute('target'), '_blank')
      assert.equal(await pz.getAttribute('rel'), 'noopener noreferrer')
      assert.equal(await pz.getAttribute('title'), 'Открыть план затрат в новой вкладке\nhttps://example.invalid/pz-200')
      assert.equal(text(await pz.innerText()), 'ПЗ')
      const summary = page.getByRole('link', { name: 'Сводная КП — открыть сводную КП' })
      assert.equal(await summary.getAttribute('href'), 'https://example.invalid/summary-200')
      assert.equal(await summary.locator('svg').count(), 2, 'значок документа и стрелка ↗')
      // Прежнее значение-путь в адрес не подставляется: подпись, значение — в подсказке и для диктора.
      await page.evaluate(() => { window.__fakeDb.tenders.find((x) => x.id === 'tender-1').cost_plan_link = '\\\\srv\\pz\\200.xlsx' })
      await renav(page)
      await page.locator('.tsc-head .tsc-doclink.is-text[data-doc="pz"]').waitFor()
      assert.equal(await chip('pz').evaluate((el) => el.tagName), 'SPAN')
      assert.equal(await chip('pz').getAttribute('title'), 'ПЗ: \\\\srv\\pz\\200.xlsx')
      assert.equal(await chip('pz').locator('.ui-sr-only').innerText(), ': \\\\srv\\pz\\200.xlsx')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Материалы»: до открытия нет выборок цен; после открытия таблица остаётся смонтированной; счётчик подвкладки', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-p')
    try {
      await card(page, 'Анализ расценок').click()
      await settle(page)
      assert.equal((await selects(page, 'tender_vor_supply_rates')).length, 0, 'до «Материалов» цен не грузим')
      assert.equal(await page.locator('.sp-panel').count(), 0)
      await page.getByRole('tab', { name: /^Материалы/ }).click()
      await page.locator('.sp-table').waitFor({ timeout: 120000 })
      await settle(page)
      assert.match(text(await page.getByRole('tab', { name: /^Материалы/ }).innerText()), /^Материалы \d+$/)
      const loaded = (await selects(page, 'tender_vor_supply_rates')).length
      assert.ok(loaded >= 1)
      await card(page, 'Участники').click()
      assert.equal(await page.locator('.sp-panel').count(), 1, 'таблица цен осталась смонтированной')
      assert.equal(await page.locator('.sp-panel').isVisible(), false)
      await card(page, 'Анализ расценок').click()
      assert.equal(await page.locator('.sp-panel').isVisible(), true)
      await settle(page)
      assert.equal((await selects(page, 'tender_vor_supply_rates')).length, loaded, 'возврат не грузит заново')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Сводные КП»: прочие документы тендера свёрнуты со счётчиком, ниже — сравнение КП; в его строке «Сводная КП», итогового документа до «Завершен» нет', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-1?tab=kp')
    try {
      const other = page.locator('details.tsc-other')
      assert.equal(await other.evaluate((el) => el.open), false, 'свёрнуто')
      assert.equal(text(await other.locator('summary').innerText()), 'Прочие документы тендера 1')
      await other.locator('summary').click()
      await other.locator('.tender-docs-tab tbody tr', { hasText: 'Сводка по тендеру' }).waitFor()
      await page.locator('.proposals-toolbar').waitFor({ timeout: 60000 })
      const toolbar = page.locator('.proposals-toolbar')
      assert.equal(text(await toolbar.locator('.proposals-title').innerText()), 'Сравнение КП')
      assert.equal(text(await toolbar.getByRole('button', { name: /^Сводная КП/ }).innerText()), 'Сводная КП нет ссылки')
      assert.equal(await toolbar.getByRole('button', { name: /^Итоговый документ/ }).count(), 0, 'итоговый документ — только при «Завершен»')
      assert.equal(await page.locator('.tender-final-doc').count(), 0)
      assert.equal(await page.locator('.tsc-sumlink').count(), 0, 'строки «Сводная КП» под блоком нет — кнопка в строке сравнения')
      assert.equal(text(await toolbar.locator('.btn-primary').innerText()), '+ Загрузить КП')
      // Порядок слева направо: заголовок, «Сводная КП», «+ Загрузить КП».
      const xs = await toolbar.evaluate((el) => ['.proposals-title', '.tsc-kpd-btn', '.btn-primary'].map((q) => el.querySelector(q).getBoundingClientRect().left))
      assert.ok(xs[0] < xs[1] && xs[1] < xs[2], `порядок кнопок: ${xs}`)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
    const done = await open('', '/tenders/tender-5?tab=kp')
    try {
      const toolbar = done.page.locator('.proposals-toolbar')
      await toolbar.waitFor({ timeout: 60000 })
      const link = toolbar.getByRole('link', { name: 'Сводная КП' })
      assert.equal(await link.getAttribute('href'), 'https://example.invalid/summary-196')
      assert.equal(await link.getAttribute('target'), '_blank')
      assert.match(await link.getAttribute('rel'), /noopener/)
      assert.match(await link.getAttribute('rel'), /noreferrer/)
      assert.equal(await toolbar.getByRole('button', { name: /^Итоговый документ/ }).count(), 1, 'при «Завершен» кнопка есть')
      assert.deepEqual(done.errors, [])
    } finally {
      await done.close()
    }
  })

  it('«Прочие документы тендера»: таблица грузится при первом раскрытии и дальше остаётся смонтированной; число — из лёгкой выборки', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-1?tab=kp')
    try {
      const other = page.locator('details.tsc-other')
      await page.locator('.proposals-toolbar').waitFor({ timeout: 60000 })
      await settle(page)
      assert.equal(text(await other.locator('summary').innerText()), 'Прочие документы тендера 1', 'число видно и в свёрнутом блоке')
      assert.equal(await page.locator('.tender-docs-tab').count(), 0, 'пока блок свёрнут, таблица не смонтирована')
      assert.equal((await selects(page, 'tender_docs')).length, 1, 'только лёгкая выборка (id, section, is_final)')
      await other.locator('summary').click()
      await other.locator('.tender-docs-tab tbody tr', { hasText: 'Сводка по тендеру' }).waitFor()
      await settle(page)
      assert.equal((await selects(page, 'tender_docs')).length, 2, 'при раскрытии — выборка таблицы')
      // Свернуть и раскрыть, уйти на другую вкладку и вернуться: блок остаётся раскрытым, новых выборок нет.
      await other.locator('summary').click()
      assert.equal(await other.evaluate((el) => el.open), false)
      assert.equal(await page.locator('.tender-docs-tab').count(), 1, 'после сворачивания таблица остаётся смонтированной')
      await other.locator('summary').click()
      assert.equal((await selects(page, 'tender_docs')).length, 2, 'повторное раскрытие не грузит')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('итоговая карточка: до «Завершен» — строкой в «Прочих» с отметкой; после — только в окошке «Итоговый документ», в «Прочих» её нет', async () => {
    const before = await open('screenFinal=1', '/tenders/tender-1?tab=kp')
    try {
      const other = before.page.locator('details.tsc-other')
      assert.equal(text(await other.locator('summary').innerText()), 'Прочие документы тендера 2', 'итоговая считается в «Прочих»')
      await other.locator('summary').click()
      const rows = other.locator('.tender-docs-tab tbody tr')
      await rows.nth(1).waitFor()
      assert.equal(await rows.first().getAttribute('class'), 'tdoc-final-row', 'итоговая — первой')
      assert.equal(text(await rows.first().locator('.tdoc-final-badge').innerText()), 'Итоговый документ')
      assert.match(text(await rows.first().innerText()), /Протокол выбора подрядчика\.pdf/)
      assert.equal(await before.page.locator('.tender-final-doc').count(), 0, 'отдельного блока до «Завершен» нет')
      assert.equal(await before.page.getByRole('button', { name: /^Итоговый документ/ }).count(), 0, 'и кнопки нет')
      assert.deepEqual(before.errors, [])
    } finally {
      await before.close()
    }
    // Тот же тендер со статусом «Завершен» и итоговой карточкой с файлом: в «Прочих» её нет, число — без неё, файл — в окошке.
    const done = await open('screenFinal=1&screenDone=1', '/tenders/tender-1?tab=kp')
    try {
      const other = done.page.locator('details.tsc-other')
      const button = done.page.locator('.proposals-toolbar').getByRole('button', { name: /^Итоговый документ/ })
      await button.waitFor({ timeout: 60000 })
      assert.equal(text(await other.locator('summary').innerText()), 'Прочие документы тендера 1', 'после «Завершен» итоговая в «Прочих» не считается')
      await other.locator('summary').click()
      await other.locator('.tender-docs-tab tbody tr', { hasText: 'Сводка по тендеру' }).waitFor()
      assert.equal(await other.locator('.tdoc-final-row').count(), 0)
      assert.equal(await other.locator('.tender-docs-tab tbody tr').count(), 1, 'в «Прочих» только «Сводка по тендеру»')
      await button.click()
      const pop = done.page.getByRole('group', { name: 'Итоговый документ' })
      await pop.getByText('Протокол выбора подрядчика.pdf').waitFor()
      assert.deepEqual(done.errors, [])
    } finally {
      await done.close()
    }
    const bare = await open('', '/tenders/tender-5?tab=kp')
    try {
      const other = bare.page.locator('details.tsc-other')
      await bare.page.locator('.proposals-toolbar').waitFor({ timeout: 60000 })
      assert.equal(text(await other.locator('summary').innerText()), 'Прочие документы тендера 0', 'у завершённого итоговая карточка (без файлов) в «Прочих» не считается')
      await other.locator('summary').click()
      await other.locator('.tender-docs-tab .tsc-empty').waitFor()
      assert.equal(await other.locator('.tdoc-final-row').count(), 0)
      assert.equal(text(await other.locator('.tsc-empty').innerText()), 'Документов нет')
      assert.deepEqual(bare.errors, [])
    } finally {
      await bare.close()
    }
  })

  // ── 2.3 «Сравнение КП»: «Сводная КП» и «Итоговый документ» кнопками в строке инструментов (этап (д)) ───────────────────────────
  const kpToolbar = (page) => page.locator('.proposals-toolbar')
  const summaryBtn = (page) => kpToolbar(page).getByRole('button', { name: /^Сводная КП/ })
  const finalBtn = (page) => kpToolbar(page).getByRole('button', { name: /^Итоговый документ/ })
  const summaryPop = (page) => page.getByRole('group', { name: 'Ссылка на сводную КП' })
  const finalPop = (page) => page.getByRole('group', { name: 'Итоговый документ' })
  const tenderRow = (page, id = 'tender-1') => page.evaluate((i) => window.__fakeDb.tenders.find((t) => t.id === i), id)
  const writes = async (page, table, op) => (await requests(page, table)).filter((r) => r.op === op)
  const activeLabel = (page) => page.evaluate(() => (document.activeElement?.getAttribute('aria-label') || document.activeElement?.innerText || '').replace(/\s+/g, ' ').trim())
  // Кадр анимации наступает раньше, чем React отрисует ответ записи (так бывает на медленной машине): фокус, поставленный «в следующем
  // кадре», достался бы прежней кнопке и пропал вместе с ней. Кадры подменяются микрозадачей до вызова window.__realFrames().
  const framesBeforeRender = (page) => page.evaluate(() => {
    const real = window.requestAnimationFrame
    window.requestAnimationFrame = (cb) => { queueMicrotask(() => cb(performance.now())); return 0 }
    window.__realFrames = () => { window.requestAnimationFrame = real }
  })
  // Число на кнопке «Итоговый документ»: n = 0 — без числа.
  const waitFinalCount = (page, n) => page.waitForFunction((k) => {
    const b = document.querySelector('[aria-controls="tsc-pop-final"]')
    return !!b && b.innerText.replace(/\s+/g, ' ').trim() === (k ? `Итоговый документ ${k}` : 'Итоговый документ')
  }, n)

  it('«Сводная КП»: нет ссылки → окошко → сохранение: запись tenders.summary_proposal_link, запись в историю, сводка «сводная есть», ссылка ↗ и ✎, история перечитывается', async () => {
    const { page, errors, dialogs, close } = await open('', '/tenders/tender-1?tab=kp')
    try {
      await kpToolbar(page).waitFor({ timeout: 60000 })
      assert.match(await card(page, 'Сводные КП').innerText(), /сводной нет/)
      // Окно истории уже открывали: после записи оно перечитывается.
      await page.getByRole('button', { name: 'История' }).click()
      await page.getByRole('dialog').locator('.tender-history-timeline').waitFor()
      await page.getByRole('dialog').getByRole('button', { name: 'Закрыть' }).click()
      assert.equal((await selects(page, 'tender_audit_log')).length, 1)

      const btn = summaryBtn(page)
      assert.equal(await btn.getAttribute('aria-expanded'), 'false')
      assert.equal(await summaryPop(page).count(), 0, 'окошко закрыто')
      await btn.click()
      const pop = summaryPop(page)
      await pop.waitFor()
      assert.equal(await btn.getAttribute('aria-expanded'), 'true')
      assert.equal(await btn.getAttribute('aria-controls'), await pop.getAttribute('id'))
      const input = pop.getByRole('textbox', { name: 'Ссылка на сводную КП' })
      assert.equal(await input.inputValue(), '')
      assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'INPUT', 'фокус — в поле')
      // Адрес без схемы получает https://.
      await input.fill('disk.example.com/kp-200')
      await framesBeforeRender(page)
      await pop.getByRole('button', { name: 'Сохранить' }).click()
      await pop.waitFor({ state: 'detached' })
      await page.evaluate(() => window.__realFrames())
      assert.equal((await tenderRow(page)).summary_proposal_link, 'https://disk.example.com/kp-200')
      const log = (await fakeRows(page, 'tender_audit_log')).filter((r) => r.tender_id === 'tender-1' && r.field_name === 'summary_proposal_link')
      assert.equal(log.length, 1, 'одна запись истории')
      assert.deepEqual(
        { type: log[0].event_type, old: log[0].old_value, next: log[0].new_value, desc: log[0].description },
        { type: 'field_updated', old: null, next: 'https://disk.example.com/kp-200', desc: 'Изменено: Ссылка на сводную КП' },
      )
      assert.equal(log[0].changed_by_name, 'Тест', 'кто изменил — как у остальных записей истории')
      assert.ok('changed_by_role' in log[0])
      // Сводка карточки и плашка в шапке — без перезагрузки страницы.
      assert.match(await card(page, 'Сводные КП').innerText(), /сводная есть/)
      assert.equal(await page.locator('.tsc-head a.tsc-doclink[data-doc="summary"]').getAttribute('href'), 'https://disk.example.com/kp-200')
      const link = kpToolbar(page).getByRole('link', { name: 'Сводная КП' })
      assert.equal(await link.getAttribute('href'), 'https://disk.example.com/kp-200')
      assert.equal(await link.getAttribute('target'), '_blank')
      assert.match(await link.getAttribute('rel'), /noopener/)
      const edit = kpToolbar(page).getByRole('button', { name: 'Изменить ссылку на сводную КП' })
      await edit.waitFor()
      assert.equal(await activeLabel(page), 'Изменить ссылку на сводную КП', 'фокус — на ✎, появившемся вместо кнопки')
      // История перечитана (окно открывали) и показывает событие.
      await page.waitForFunction(() => window.__supabaseStats.requests.filter((r) => r.table === 'tender_audit_log' && r.op === 'select').length === 2)
      await page.getByRole('button', { name: 'История' }).click()
      await page.getByRole('dialog').getByText('Ссылка на сводную КП').first().waitFor()
      assert.deepEqual(dialogs, [])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Сводная КП»: ✎ открывает окошко с текущим значением; новое значение пишется со старым в истории; пустое поле стирает ссылку; без изменений ничего не пишется', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-5?tab=kp')
    try {
      await kpToolbar(page).waitFor({ timeout: 60000 })
      const edit = kpToolbar(page).getByRole('button', { name: 'Изменить ссылку на сводную КП' })
      await edit.click()
      const pop = summaryPop(page)
      const input = pop.getByRole('textbox')
      assert.equal(await input.inputValue(), 'https://example.invalid/summary-196')
      // Без изменений — окошко закрывается, в базу не пишем.
      await pop.getByRole('button', { name: 'Сохранить' }).click()
      await pop.waitFor({ state: 'detached' })
      assert.equal((await writes(page, 'tenders', 'update')).length, 0)
      assert.equal(await activeLabel(page), 'Изменить ссылку на сводную КП')
      // Новое значение.
      await edit.click()
      await input.fill('  https://example.invalid/summary-196-v2  ')
      await pop.getByRole('button', { name: 'Сохранить' }).click()
      await pop.waitFor({ state: 'detached' })
      assert.equal((await tenderRow(page, 'tender-5')).summary_proposal_link, 'https://example.invalid/summary-196-v2')
      let log = (await fakeRows(page, 'tender_audit_log')).filter((r) => r.field_name === 'summary_proposal_link')
      assert.equal(log.length, 1)
      assert.equal(log[0].old_value, 'https://example.invalid/summary-196')
      assert.equal(log[0].new_value, 'https://example.invalid/summary-196-v2')
      assert.equal(log[0].tender_id, 'tender-5')
      assert.equal(await kpToolbar(page).getByRole('link', { name: 'Сводная КП' }).getAttribute('href'), 'https://example.invalid/summary-196-v2')
      // «Отмена» закрывает без записи.
      await edit.click()
      await input.fill('https://example.invalid/cancel')
      await pop.getByRole('button', { name: 'Отмена' }).click()
      await pop.waitFor({ state: 'detached' })
      assert.equal((await writes(page, 'tenders', 'update')).length, 1)
      // Пустое поле стирает ссылку: кнопка «нет ссылки», сводка «сводной нет», в истории новое значение пусто.
      await edit.click()
      assert.equal(await input.inputValue(), 'https://example.invalid/summary-196-v2', 'отмена не оставила набранное')
      await input.fill('   ')
      await framesBeforeRender(page)
      await pop.getByRole('button', { name: 'Сохранить' }).click()
      await pop.waitFor({ state: 'detached' })
      await page.evaluate(() => window.__realFrames())
      assert.equal((await tenderRow(page, 'tender-5')).summary_proposal_link, null)
      log = (await fakeRows(page, 'tender_audit_log')).filter((r) => r.field_name === 'summary_proposal_link')
      assert.equal(log.length, 2)
      assert.equal(log[1].old_value, 'https://example.invalid/summary-196-v2')
      assert.equal(log[1].new_value, null)
      assert.equal(text(await summaryBtn(page).innerText()), 'Сводная КП нет ссылки')
      assert.equal(await kpToolbar(page).getByRole('button', { name: 'Изменить ссылку на сводную КП' }).count(), 0)
      assert.match(await card(page, 'Сводные КП').innerText(), /сводной нет/)
      assert.equal(await activeLabel(page), 'Сводная КП нет ссылки', 'фокус — на кнопке «Сводная КП»')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Сводная КП»: неверный адрес — ошибка в окошке, запись не уходит; ноль строк в ответе, отказ сервера и истёкшая сессия — сообщение, окошко остаётся открытым; повтор проходит', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-1?tab=kp')
    try {
      await kpToolbar(page).waitFor({ timeout: 60000 })
      await summaryBtn(page).click()
      const pop = summaryPop(page)
      const input = pop.getByRole('textbox')
      const save = pop.getByRole('button', { name: 'Сохранить' })
      for (const bad of ['не ссылка', 'javascript:alert(1)', 'https://', '\\\\server\\folder']) {
        await input.fill(bad)
        await save.click()
        const alert = pop.getByRole('alert')
        await alert.waitFor()
        assert.match(text(await alert.innerText()), /Укажите корректную ссылку/, bad)
        assert.equal(await input.getAttribute('aria-invalid'), 'true')
        assert.equal(await pop.count(), 1, 'окошко открыто')
      }
      assert.equal((await writes(page, 'tenders', 'update')).length, 0, 'неверный адрес в базу не уходит')
      // Правка поля убирает ошибку.
      await input.fill('https://example.invalid/ok')
      assert.equal(await pop.getByRole('alert').count(), 0)

      // Ноль строк: тендера «для сессии» нет (RLS молча отсекает строку).
      const row = await tenderRow(page)
      await page.evaluate(() => { window.__fakeDb.tenders = window.__fakeDb.tenders.filter((t) => t.id !== 'tender-1'); window.__fakeTouch?.('tenders') })
      await save.click()
      await pop.getByRole('alert').waitFor()
      assert.match(text(await pop.getByRole('alert').innerText()), /Ссылка не сохранена: сессия истекла или нет права/)
      assert.equal(await pop.count(), 1)
      assert.equal(text(await summaryBtn(page).innerText()), 'Сводная КП нет ссылки', 'ссылка на экране не появилась')
      assert.equal((await fakeRows(page, 'tender_audit_log')).filter((r) => r.field_name === 'summary_proposal_link').length, 0, 'истории нет')
      await page.evaluate((r) => { window.__fakeDb.tenders.push(r); window.__fakeTouch?.('tenders') }, row)

      // Истёкшая сессия.
      await page.evaluate(() => { window.__fakeErrors = { ...(window.__fakeErrors || {}), tenders: { code: 'PGRST301', message: 'JWT expired' } } })
      await save.click()
      await page.waitForFunction(() => /Сессия истекла/.test(document.querySelector('.tsc-pop .tsc-kpd-error')?.textContent || ''))
      assert.equal(await pop.count(), 1)
      // Отказ сервера.
      await page.evaluate(() => { window.__fakeErrors = { ...(window.__fakeErrors || {}), tenders: { code: '42501', message: 'permission denied for table tenders' } } })
      await save.click()
      await page.waitForFunction(() => /Не удалось сохранить ссылку: permission denied/.test(document.querySelector('.tsc-pop .tsc-kpd-error')?.textContent || ''))
      assert.match(text(await pop.getByRole('alert').innerText()), /код 42501/)
      assert.equal(await pop.count(), 1)
      // Повтор после восстановления: проходит из того же окошка.
      await page.evaluate(() => { window.__fakeErrors = { ...(window.__fakeErrors || {}), tenders: null } })
      await save.click()
      await pop.waitFor({ state: 'detached' })
      assert.equal((await tenderRow(page)).summary_proposal_link, 'https://example.invalid/ok')
      assert.equal((await fakeRows(page, 'tender_audit_log')).filter((r) => r.field_name === 'summary_proposal_link').length, 1)
      assert.deepEqual(errors.filter((e) => !/Ошибка сохранения ссылки на сводную КП/.test(e)), [])
    } finally {
      await close()
    }
  })

  it('«Сводная КП»: ошибка записи истории ссылку не отменяет — пишется только в консоль', async () => {
    const { page, errors, dialogs, close } = await open('', '/tenders/tender-1?tab=kp')
    try {
      await kpToolbar(page).waitFor({ timeout: 60000 })
      await page.evaluate(() => { window.__fakeErrors = { ...(window.__fakeErrors || {}), tender_audit_log: { code: '42P01', message: 'relation "tender_audit_log" does not exist' } } })
      await summaryBtn(page).click()
      await summaryPop(page).getByRole('textbox').fill('https://example.invalid/no-log')
      await summaryPop(page).getByRole('button', { name: 'Сохранить' }).click()
      await summaryPop(page).waitFor({ state: 'detached' })
      assert.equal((await tenderRow(page)).summary_proposal_link, 'https://example.invalid/no-log')
      assert.match(await card(page, 'Сводные КП').innerText(), /сводная есть/)
      assert.deepEqual(dialogs, [], 'пользователя ошибка истории не тревожит')
      assert.equal(errors.length, 1)
      assert.match(errors[0], /Не удалось записать историю ссылки на сводную КП/)
    } finally {
      await close()
    }
  })

  it('«Сводная КП»: прежнее значение, не http(s), показывается текстом без ссылки; ✎ открывает его в поле; сохранить можно только http(s) или пусто', async () => {
    const legacy = '\\\\fileserver\\Тендеры\\200\\Сводная КП.xlsx'
    const { page, errors, close } = await open(`screenSummary=${encodeURIComponent(legacy)}`, '/tenders/tender-1?tab=kp')
    try {
      await kpToolbar(page).waitFor({ timeout: 60000 })
      const shown = kpToolbar(page).locator('.tsc-kpd-text')
      assert.equal(await shown.getAttribute('title'), legacy, 'полное значение — в подсказке')
      assert.match(text(await shown.innerText()), /Сводная КП:/)
      assert.equal(await kpToolbar(page).locator('a[href]').count(), 0, 'открыть путь нельзя — это не ссылка')
      assert.match(await card(page, 'Сводные КП').innerText(), /сводная есть/, 'сводка — как раньше')
      await kpToolbar(page).getByRole('button', { name: 'Изменить ссылку на сводную КП' }).click()
      const pop = summaryPop(page)
      const input = pop.getByRole('textbox')
      assert.equal(await input.inputValue(), legacy)
      // Сохранить прежний путь как есть нельзя (он не ссылка), записи нет.
      await pop.getByRole('button', { name: 'Сохранить' }).click()
      await pop.getByRole('alert').waitFor()
      assert.equal((await writes(page, 'tenders', 'update')).length, 0)
      await input.fill('https://example.invalid/new-summary')
      await pop.getByRole('button', { name: 'Сохранить' }).click()
      await pop.waitFor({ state: 'detached' })
      const log = (await fakeRows(page, 'tender_audit_log')).filter((r) => r.field_name === 'summary_proposal_link')
      assert.equal(log.length, 1)
      assert.equal(log[0].old_value, legacy, 'в истории — прежнее значение как было')
      assert.equal(log[0].new_value, 'https://example.invalid/new-summary')
      assert.equal(await kpToolbar(page).getByRole('link', { name: 'Сводная КП' }).getAttribute('href'), 'https://example.invalid/new-summary')
      assert.equal(await kpToolbar(page).locator('.tsc-kpd-text').count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
    // Без права правки — тот же текст, но без ✎.
    const ro = await open(`canEdit=0&screenSummary=${encodeURIComponent(legacy)}`, '/tenders/tender-1?tab=kp')
    try {
      await kpToolbar(ro.page).waitFor({ timeout: 60000 })
      assert.equal(await kpToolbar(ro.page).locator('.tsc-kpd-text').getAttribute('title'), legacy)
      assert.equal(await kpToolbar(ro.page).getByRole('button', { name: /Изменить ссылку/ }).count(), 0)
      assert.deepEqual(ro.errors, [])
    } finally {
      await ro.close()
    }
  })

  it('«Итоговый документ»: только при «Завершен»; число и янтарный цвет при файлах; окошко с файлами, «Добавить файл», × у файла; без поясняющей строки', async () => {
    const { page, errors, dialogs, close } = await open('screenFinal=2&screenDone=1', '/tenders/tender-1?tab=kp')
    try {
      await finalBtn(page).waitFor({ timeout: 60000 })
      await waitFinalCount(page, 2)
      assert.equal(text(await finalBtn(page).innerText()), 'Итоговый документ 2')
      assert.match(await finalBtn(page).getAttribute('class'), /has-files/, 'янтарная при файлах')
      assert.equal(await finalBtn(page).getAttribute('aria-expanded'), 'false')
      assert.equal(await page.locator('.tender-final-doc').count(), 0, 'окошко закрыто — блока нет')
      assert.equal(await page.getByRole('link', { name: /Протокол/ }).count(), 0)
      await finalBtn(page).click()
      const pop = finalPop(page)
      await pop.waitFor()
      assert.equal(await finalBtn(page).getAttribute('aria-expanded'), 'true')
      assert.equal(await finalBtn(page).getAttribute('aria-controls'), await pop.getAttribute('id'))
      const block = pop.locator('.tender-final-doc')
      await block.getByText('Протокол № 2.pdf').waitFor()
      assert.equal(text(await block.locator('.tfd-title').innerText()).toLowerCase(), 'итоговый документ о выборе подрядчика')
      assert.equal(await block.locator('.tfd-subtitle').count(), 0, 'без подзаголовка')
      assert.deepEqual((await block.locator('.tfd-mat-name').allInnerTexts()).map(text), ['Протокол выбора подрядчика.pdf', 'Протокол № 2.pdf'])
      assert.equal(await block.locator('.tfd-material .tfd-mat-size').first().innerText(), '238 КБ')
      assert.equal(await block.getByRole('button', { name: 'Удалить файл' }).count(), 2)
      assert.equal(await block.getByRole('button', { name: 'Добавить файл' }).count(), 1)
      assert.equal(await block.getByText('Итоговый документ ещё не прикреплён.').count(), 0)

      // Добавить файл: запись s3_documents у итоговой карточки, число растёт, окошко остаётся открытым.
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), block.getByRole('button', { name: 'Добавить файл' }).click()])
      await chooser.setFiles({ name: 'Приложение к протоколу.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 final') })
      await block.getByText('Приложение к протоколу.pdf').waitFor()
      const added = (await fakeRows(page, 's3_documents')).find((r) => r.file_name === 'Приложение к протоколу.pdf')
      assert.equal(added.owner_type, 'tender')
      assert.equal(added.owner_id, 'td-final-1', 'файл — у итоговой карточки')
      await waitFinalCount(page, 3)
      assert.equal(await pop.count(), 1)

      // Удалить файл: confirm → запись удалена, число уменьшается; в «Прочих» итоговой карточки по-прежнему нет.
      await block.locator('.tfd-material', { hasText: 'Протокол № 2.pdf' }).getByRole('button', { name: 'Удалить файл' }).click()
      await block.getByText('Протокол № 2.pdf').waitFor({ state: 'detached' })
      assert.deepEqual(dialogs, ['Удалить файл «Протокол № 2.pdf»?'])
      assert.equal((await fakeRows(page, 's3_documents')).some((r) => r.file_name === 'Протокол № 2.pdf'), false)
      await waitFinalCount(page, 2)
      const other = page.locator('details.tsc-other')
      assert.equal(text(await other.locator('summary').innerText()), 'Прочие документы тендера 1')
      await other.locator('summary').click()
      await other.locator('.tender-docs-tab tbody tr', { hasText: 'Сводка по тендеру' }).waitFor()
      assert.equal(await other.locator('.tdoc-final-row').count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Итоговый документ»: пустое состояние, загрузка первого файла и удаление последнего (карточка уходит) у завершённого тендера без ВОР', async () => {
    const { page, errors, dialogs, close } = await open('', '/tenders/tender-5?tab=kp')
    try {
      await finalBtn(page).waitFor({ timeout: 60000 })
      await settle(page)
      assert.equal(text(await finalBtn(page).innerText()), 'Итоговый документ', 'без файлов числа нет')
      assert.doesNotMatch(await finalBtn(page).getAttribute('class'), /has-files/, 'и янтарного цвета нет')
      await finalBtn(page).click()
      const block = finalPop(page).locator('.tender-final-doc')
      await block.getByText('Итоговый документ ещё не прикреплён.').waitFor()
      assert.equal(await block.getByRole('button', { name: 'Добавить файл' }).count(), 0, 'пока файлов нет — подпись «Загрузить итоговый документ»')
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), block.getByRole('button', { name: 'Загрузить итоговый документ' }).click()])
      await chooser.setFiles({ name: 'Решение.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 решение') })
      await block.getByText('Решение.pdf').waitFor()
      assert.equal((await fakeRows(page, 's3_documents')).find((r) => r.file_name === 'Решение.pdf').owner_id, 'td-final-5', 'в существующую итоговую карточку')
      assert.equal((await fakeRows(page, 'tender_docs')).filter((r) => r.is_final && r.tender_id === 'tender-5').length, 1, 'карточка одна')
      await waitFinalCount(page, 1)
      assert.match(await finalBtn(page).getAttribute('class'), /has-files/)
      // Последний файл удалён — карточка уходит, блок возвращается к «ещё не прикреплён».
      await block.getByRole('button', { name: 'Удалить файл' }).click()
      await block.getByText('Итоговый документ ещё не прикреплён.').waitFor()
      assert.equal(dialogs.length, 1)
      assert.equal((await fakeRows(page, 'tender_docs')).some((r) => r.is_final && r.tender_id === 'tender-5'), false)
      await waitFinalCount(page, 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('окошки строки «Сравнение КП»: одно за раз, Esc и щелчок мимо закрывают, щелчок по кнопке — переключатель, фокус возвращается на кнопку', async () => {
    const { page, errors, close } = await open('screenFinal=1&screenDone=1', '/tenders/tender-1?tab=kp')
    try {
      await finalBtn(page).waitFor({ timeout: 60000 })
      const pops = page.locator('.tsc-pop')
      assert.equal(await pops.count(), 0)
      await summaryBtn(page).click()
      await summaryPop(page).waitFor()
      assert.equal(await pops.count(), 1)
      // Второе окошко открывается — первое закрывается.
      await finalBtn(page).click()
      await finalPop(page).waitFor()
      await summaryPop(page).waitFor({ state: 'detached' })
      assert.equal(await pops.count(), 1)
      assert.equal(await summaryBtn(page).getAttribute('aria-expanded'), 'false')
      assert.equal(await finalBtn(page).getAttribute('aria-expanded'), 'true')
      await summaryBtn(page).click()
      await summaryPop(page).waitFor()
      await finalPop(page).waitFor({ state: 'detached' })
      assert.equal(await pops.count(), 1)
      // Esc из поля: закрывает и возвращает фокус на кнопку.
      await page.keyboard.press('Escape')
      await summaryPop(page).waitFor({ state: 'detached' })
      assert.equal(await activeLabel(page), 'Сводная КП нет ссылки')
      // Esc из окошка итогового документа.
      await finalBtn(page).click()
      await finalPop(page).waitFor()
      await finalPop(page).getByRole('button', { name: /Добавить файл/ }).focus()
      await page.keyboard.press('Escape')
      await finalPop(page).waitFor({ state: 'detached' })
      assert.equal(await activeLabel(page), 'Итоговый документ 1')
      // Щелчок мимо закрывает без возврата фокуса.
      await summaryBtn(page).click()
      await summaryPop(page).waitFor()
      await summaryPop(page).getByRole('textbox').click()
      assert.equal(await pops.count(), 1, 'щелчок внутри не закрывает')
      await page.locator('.proposals-title').click()
      await summaryPop(page).waitFor({ state: 'detached' })
      assert.notEqual(await activeLabel(page), 'Сводная КП нет ссылки', 'фокус остался там, куда щёлкнули')
      // Щелчок по той же кнопке — переключатель.
      await finalBtn(page).click()
      await finalPop(page).waitFor()
      await finalBtn(page).click()
      await finalPop(page).waitFor({ state: 'detached' })
      assert.equal(await finalBtn(page).getAttribute('aria-expanded'), 'false')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  // Ответ фейковой базы задерживается до команды теста: window.__release() отпускает запрос, error — ответ отказом.
  const holdRequest = (page, table, op, error = null) => page.evaluate(([t, o, err]) => {
    const gate = new Promise((resolve) => { window.__release = resolve })
    window.__fakeHold = (q) => (q.table === t && q.op === o ? { wait: gate, ...(err ? { error: err } : {}) } : {})
  }, [table, op, error])
  const release = (page) => page.evaluate(() => { window.__release(); window.__fakeHold = null })
  const focusIsAnchor = (page, controls) => page.evaluate((c) => document.activeElement?.getAttribute('aria-controls') === c, controls)

  it('«Сводная КП»: пока идёт запись, окошко не закрывается ни щелчком по кнопке, по «Итоговому документу» и мимо, ни Esc; ошибка и результат остаются на виду, фокус возвращается в поле', async () => {
    const { page, errors, close } = await open('screenFinal=1&screenDone=1', '/tenders/tender-1?tab=kp')
    try {
      await finalBtn(page).waitFor({ timeout: 60000 })
      await summaryBtn(page).click()
      const pop = summaryPop(page)
      const input = pop.getByRole('textbox')
      await input.fill('https://example.invalid/slow')
      await holdRequest(page, 'tenders', 'update', { code: '42501', message: 'permission denied for table tenders' })
      await pop.getByRole('button', { name: 'Сохранить' }).click()
      await pop.getByRole('button', { name: 'Сохранение…' }).waitFor()
      const stays = async (what) => {
        assert.equal(await page.locator('.tsc-pop').count(), 1, `${what}: окошко одно и на месте`)
        assert.equal(await summaryPop(page).count(), 1, what)
        assert.equal(await finalPop(page).count(), 0, `${what}: окошко итогового документа не открылось`)
        assert.equal(await page.locator('.proposals-toolbar button[aria-controls="tsc-pop-summary"]').getAttribute('aria-expanded'), 'true', what)
      }
      // Во время записи: якорь, «Итоговый документ», щелчок мимо, Esc.
      await page.locator('.proposals-toolbar button[aria-controls="tsc-pop-summary"]').click()
      await stays('щелчок по кнопке «Сводная КП»')
      await finalBtn(page).click()
      await stays('щелчок по «Итоговому документу»')
      await page.locator('.proposals-title').click()
      await stays('щелчок мимо')
      await page.keyboard.press('Escape')
      await stays('Esc')
      assert.equal(await focusIsAnchor(page, 'tsc-pop-summary'), false, 'Esc не перенёс фокус на кнопку при открытом окошке')
      assert.equal((await writes(page, 'tenders', 'update')).length, 1, 'щелчки запись не повторили')
      // Отказ сервера: сообщение видно, окошко открыто, фокус — в поле, повтор возможен.
      await release(page)
      await pop.getByRole('alert').waitFor()
      assert.match(text(await pop.getByRole('alert').innerText()), /permission denied for table tenders.*код 42501/)
      await stays('после отказа сервера')
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'tsc-summary-url', 'после неудачи фокус — в поле')
      assert.equal(await input.inputValue(), 'https://example.invalid/slow', 'набранное осталось')
      assert.equal(await input.isDisabled(), false)
      // Повтор: на этот раз запись проходит, но ответ задержан — и снова окошко не закрывается раньше результата.
      await holdRequest(page, 'tenders', 'update')
      await pop.getByRole('button', { name: 'Сохранить' }).click()
      await pop.getByRole('button', { name: 'Сохранение…' }).waitFor()
      await page.locator('.proposals-toolbar button[aria-controls="tsc-pop-summary"]').click()
      await finalBtn(page).click()
      await stays('второй раз, до ответа')
      await release(page)
      await pop.waitFor({ state: 'detached' })
      assert.equal((await tenderRow(page)).summary_proposal_link, 'https://example.invalid/slow')
      assert.equal(await finalPop(page).count(), 0, 'окошко итогового документа само не открылось')
      assert.match(await card(page, 'Сводные КП').innerText(), /сводная есть/)
      assert.equal(await focusIsAnchor(page, 'tsc-pop-final'), true, 'фокус, уведённый за время записи на другую кнопку, не перехвачен')
      // Запись закончилась — окошки снова переключаются.
      await finalBtn(page).click()
      await finalPop(page).waitFor()
      assert.deepEqual(errors.filter((e) => !/Ошибка сохранения ссылки на сводную КП/.test(e)), [])
    } finally {
      await close()
    }
  })

  it('«Итоговый документ»: пока идёт загрузка файла, окошко не закрывается и не переключается, ошибки загрузки остаются на виду, вторую загрузку не начать', async () => {
    const { page, errors, close } = await open('screenFinal=1&screenDone=1', '/tenders/tender-1?tab=kp')
    try {
      await finalBtn(page).waitFor({ timeout: 60000 })
      await finalBtn(page).click()
      const block = finalPop(page).locator('.tender-final-doc')
      await block.getByText('Протокол выбора подрядчика.pdf').waitFor()
      // Запись загруженного файла в базу задержана и закончится отказом; вторым файлом — запрещённый тип (не дойдёт до загрузки).
      await holdRequest(page, 's3_documents', 'insert', { code: '42501', message: 'permission denied for table s3_documents' })
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), block.getByRole('button', { name: 'Добавить файл' }).click()])
      await chooser.setFiles([
        { name: 'Приложение.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 app') },
        { name: 'вредонос.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('MZ') },
      ])
      await block.getByRole('button', { name: 'Загрузка…' }).waitFor()
      const stays = async (what) => {
        assert.equal(await page.locator('.tsc-pop').count(), 1, `${what}: окошко одно и на месте`)
        assert.equal(await finalPop(page).count(), 1, what)
        assert.equal(await summaryPop(page).count(), 0, `${what}: окошко сводной КП не открылось`)
        assert.equal(await finalBtn(page).getAttribute('aria-expanded'), 'true', what)
        assert.equal(await block.getByRole('button', { name: 'Загрузка…' }).isDisabled(), true, `${what}: загрузка идёт, кнопка занята`)
      }
      await finalBtn(page).click()
      await stays('щелчок по «Итоговому документу»')
      await summaryBtn(page).click()
      await stays('щелчок по «Сводной КП»')
      await page.locator('.proposals-title').click()
      await stays('щелчок мимо')
      await page.keyboard.press('Escape')
      await stays('Esc')
      assert.equal(await focusIsAnchor(page, 'tsc-pop-final'), false, 'Esc не перенёс фокус на кнопку при открытом окошке')
      await release(page)
      // Ошибки загрузки — на месте (окошко не размонтировалось), кнопка снова доступна.
      const err = block.locator('.tfd-error')
      await err.waitFor()
      assert.match(text(await err.innerText()), /вредонос\.exe — исполняемые файлы запрещены/)
      assert.match(text(await err.innerText()), /Приложение\.pdf — не удалось загрузить/)
      assert.equal(await block.getByRole('button', { name: 'Добавить файл' }).isEnabled(), true)
      assert.equal(await finalPop(page).count(), 1)
      assert.equal((await fakeRows(page, 's3_documents')).filter((r) => r.owner_id === 'td-final-1').length, 1, 'новой записи нет, вторая загрузка не стартовала')
      // Загрузка закончилась: Esc закрывает окошко и возвращает фокус на кнопку.
      await page.keyboard.press('Escape')
      await finalPop(page).waitFor({ state: 'detached' })
      assert.equal(await focusIsAnchor(page, 'tsc-pop-final'), true, 'фокус вернулся на кнопку')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('без ВОР строка «Сравнение КП» с кнопками есть; «+ Загрузить КП» без ВОР нет; у незавершённого тендера — только «Сводная КП»', async () => {
    const done = await open('', '/tenders/tender-5?tab=kp')
    try {
      await kpToolbar(done.page).waitFor({ timeout: 60000 })
      assert.equal(text(await kpToolbar(done.page).locator('.proposals-title').innerText()), 'Сравнение КП')
      assert.equal(await kpToolbar(done.page).getByRole('link', { name: 'Сводная КП' }).count(), 1)
      assert.equal(await finalBtn(done.page).count(), 1)
      assert.equal(await kpToolbar(done.page).getByRole('button', { name: /Загрузить КП/ }).count(), 0)
      assert.match(text(await done.page.locator('.proposals-empty').innerText()), /В тендере нет ни одного ВОРа/)
      // Кнопки в пустом состоянии работают: окошко открывается под строкой.
      await finalBtn(done.page).click()
      const box = await finalPop(done.page).boundingBox()
      const bar = await kpToolbar(done.page).boundingBox()
      assert.ok(box.y >= bar.y + bar.height - 1, 'окошко — под строкой')
      assert.deepEqual(done.errors, [])
    } finally {
      await done.close()
    }
    const running = await open('', '/tenders/tender-2?tab=kp')
    try {
      await kpToolbar(running.page).waitFor({ timeout: 60000 })
      assert.equal(text(await summaryBtn(running.page).innerText()), 'Сводная КП нет ссылки')
      assert.equal(await finalBtn(running.page).count(), 0)
      assert.equal(await running.page.locator('.proposals-empty').count(), 1)
      assert.deepEqual(running.errors, [])
    } finally {
      await running.close()
    }
  })

  it('одно дерево документов в трёх вкладках: «ВОР», «Материалы» и «Сводные КП» — «Объединённый» на всю ширину, ВОРы столбиком (З-3, решение 2026-12-10)', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-1?tab=kp')
    try {
      const shapes = {}
      await page.locator('.proposals-section .doc-tree').waitFor({ timeout: 60000 })
      shapes.kp = await treeShape(page, '.proposals-section .doc-tree')
      await card(page, 'Анализ расценок').click()
      await page.getByRole('tab', { name: /^Материалы/ }).click()
      await page.locator('.sp-vor-tree.doc-tree').waitFor({ timeout: 60000 })
      shapes.mats = await treeShape(page, '.sp-vor-tree.doc-tree')
      await card(page, 'Тендерный пакет').click()
      await page.locator('.vor-table').waitFor()
      shapes.vor = await treeShape(page, '.tsc-pane:not([hidden]) .doc-tree')
      for (const [name, shape] of Object.entries(shapes)) assertTreeColumn(shape, name)
      assert.deepEqual(Object.values(shapes).map((s) => s.parentLabel), ['Объединённый КП', 'Объединённый ВОР', 'Объединённый ВОР'])
      assert.deepEqual(Object.values(shapes).map((s) => s.childLabels), Array(3).fill(['Корпус 1', 'Корпус 2', 'Паркинг']))
      // Вид один: те же отступ части от «Объединённого», рамка и цвет выбранной плашки.
      assert.equal(new Set(Object.values(shapes).map((s) => s.indent)).size, 1, `сдвиг ВОР одинаков: ${JSON.stringify(Object.values(shapes).map((s) => s.indent))}`)
      assert.equal(new Set(Object.values(shapes).map((s) => s.activeBg)).size, 1, 'выбранная плашка одного цвета')
      assert.deepEqual([...new Set(Object.values(shapes).map((s) => s.border))], ['0px none'], 'плотное дерево — без рамки (решение владельца 25.12.2026)')
      // У каждого дерева — свой список вкладок для читалок, выбор работает.
      assert.deepEqual(await page.getByRole('tablist', { name: 'Документы ВОР' }).count(), 1)
      await card(page, 'Сводные КП').click()
      const kpList = page.getByRole('tablist', { name: 'ВОРы сравнения КП' })
      await kpList.waitFor({ state: 'attached' })
      await page.getByRole('tab', { name: /^Паркинг/ }).click()
      assert.equal(await page.getByRole('tab', { name: /^Паркинг/ }).getAttribute('aria-selected'), 'true')
      assert.equal(await page.getByRole('tab', { name: /^Объединённый КП/ }).getAttribute('aria-selected'), 'false')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('canEdit=0: у «Сводной КП» нет ✎ и окошка (без ссылки — неактивная подпись), у итогового документа нет «Добавить файл» и ×, «+ Загрузить КП» нет', async () => {
    const empty = await open('canEdit=0&screenFinal=2&screenDone=1', '/tenders/tender-1?tab=kp')
    try {
      await finalBtn(empty.page).waitFor({ timeout: 60000 })
      assert.equal(await summaryBtn(empty.page).count(), 0, 'без ссылки кнопки нет')
      assert.equal(text(await kpToolbar(empty.page).locator('.tsc-kpd-note').innerText()), 'Сводная КП: нет ссылки')
      assert.equal(await kpToolbar(empty.page).getByRole('button', { name: /Загрузить КП/ }).count(), 0)
      await finalBtn(empty.page).click()
      const block = finalPop(empty.page).locator('.tender-final-doc')
      await block.getByText('Протокол № 2.pdf').waitFor()
      assert.equal(await block.getByRole('button', { name: /Добавить|Загрузить|Удалить/ }).count(), 0)
      assert.equal(await block.locator('input[type="file"]').count(), 0)
      assert.deepEqual(empty.errors, [])
    } finally {
      await empty.close()
    }
    const linked = await open('canEdit=0', '/tenders/tender-5?tab=kp')
    try {
      await kpToolbar(linked.page).waitFor({ timeout: 60000 })
      assert.equal(await kpToolbar(linked.page).getByRole('link', { name: 'Сводная КП' }).getAttribute('href'), 'https://example.invalid/summary-196')
      assert.equal(await kpToolbar(linked.page).getByRole('button', { name: /Изменить ссылку/ }).count(), 0)
      await finalBtn(linked.page).click()
      await finalPop(linked.page).getByText('Итоговый документ ещё не прикреплён.').waitFor()
      assert.equal(await finalPop(linked.page).getByRole('button').count(), 0, 'пустой итоговый документ без права правки — без кнопок')
      assert.equal((await writes(linked.page, 'tenders', 'update')).length, 0)
      assert.deepEqual(linked.errors, [])
    } finally {
      await linked.close()
    }
  })

  it('удалённый тендер у редактора: ссылку и итоговый документ можно смотреть, править нельзя', async () => {
    const { page, errors, close } = await open('screenFinal=2&screenDone=1&screenSummary=https%3A%2F%2Fexample.invalid%2Fdeleted', '/tenders/tender-1?tab=kp')
    try {
      await finalBtn(page).waitFor({ timeout: 60000 })
      assert.equal(await kpToolbar(page).getByRole('button', { name: 'Изменить ссылку на сводную КП' }).count(), 1, 'у неудалённого ✎ есть')
      // Тендер удаляют «в другом окне»: помечаем строку и открываем его заново.
      await page.evaluate(async () => {
        window.__fakeDb.tenders.find((t) => t.id === 'tender-1').deleted_at = '2026-12-01T10:00:00Z'
        window.__fakeTouch?.('tenders')
        window.__navigate('/tenders/tender-2?tab=kp')
        await new Promise((r) => setTimeout(r, 150))
        window.__navigate('/tenders/tender-1?tab=kp')
      })
      await page.waitForFunction(() => !document.querySelector('[aria-label="Изменить ссылку на сводную КП"]') && document.querySelector('.proposals-toolbar a[href="https://example.invalid/deleted"]'))
      assert.equal(await kpToolbar(page).getByRole('button', { name: /Изменить ссылку/ }).count(), 0)
      await finalBtn(page).click()
      const block = finalPop(page).locator('.tender-final-doc')
      await block.getByText('Протокол № 2.pdf').waitFor()
      assert.equal(await block.getByRole('button', { name: /Добавить|Загрузить|Удалить/ }).count(), 0, 'без «Добавить файл» и ×')
      assert.equal(await block.locator('input[type="file"]').count(), 0)
      assert.equal(await block.getByRole('button').count(), 2, 'файлы можно скачать')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('телефон 390: кнопки строки «Сравнение КП» во всю ширину, окошки в пределах экрана, лишней ширины нет (в том числе с длинным прежним значением ссылки)', async () => {
    const legacy = '\\\\fileserver-with-a-very-long-name\\Тендеры\\Основное строительство\\ЖК Северный квартал\\200\\Сводная КП итоговая версия 3 (подписано).xlsx'
    const { page, errors, close } = await open(`shell=1&screenFinal=2&screenDone=1&screenSummary=${encodeURIComponent(legacy)}`, '/tenders/tender-1?tab=kp', { width: 390, height: 844 })
    try {
      await finalBtn(page).waitFor({ timeout: 60000 })
      const overflow = () => page.evaluate(() => ({
        doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        main: (() => { const m = document.querySelector('.main-content'); return m ? m.scrollWidth - m.clientWidth : 0 })(),
      }))
      assert.deepEqual(await overflow(), { doc: 0, main: 0 }, 'без окошек')
      const geo = await page.evaluate(() => {
        const bar = document.querySelector('.proposals-toolbar').getBoundingClientRect()
        const w = (el) => Math.round(el.getBoundingClientRect().width)
        const items = [...document.querySelectorAll('.proposals-actions > .tsc-kpd-sum, .proposals-actions > button')]
        return { bar: Math.round(bar.width), items: items.map((el) => ({ cls: el.className.split(' ')[0], w: w(el), left: Math.round(el.getBoundingClientRect().left - bar.left) })) }
      })
      assert.equal(geo.items.length, 3, JSON.stringify(geo))
      for (const it of geo.items) assert.ok(Math.abs(it.w - geo.bar) <= 2 && it.left === 0, `кнопка во всю ширину строки: ${JSON.stringify({ it, bar: geo.bar })}`)
      for (const name of ['summary', 'final']) {
        if (name === 'summary') await kpToolbar(page).getByRole('button', { name: 'Изменить ссылку на сводную КП' }).click()
        else await finalBtn(page).click()
        const pop = page.locator('.tsc-pop')
        await pop.waitFor()
        const box = await pop.boundingBox()
        assert.ok(box.x >= 0 && box.x + box.width <= 390 + 0.5, `окошко «${name}» в пределах экрана: ${JSON.stringify(box)}`)
        assert.ok(box.width <= geo.bar + 1, 'окошко не шире строки')
        assert.deepEqual(await overflow(), { doc: 0, main: 0 }, `окошко «${name}»`)
        await page.keyboard.press('Escape')
        await pop.waitFor({ state: 'detached' })
      }
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('тёмная тема: кнопки строки «Сравнение КП» и окошки читаются, янтарная кнопка — тёмная подложка, ошибок нет', async () => {
    const { page, errors, close } = await open('shell=1&sidebar=1&screenFinal=1&screenDone=1', '/tenders/tender-1?tab=kp')
    try {
      await page.locator('.theme-toggle').first().click()
      await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'dark')
      await finalBtn(page).waitFor({ timeout: 60000 })
      await waitFinalCount(page, 1)
      const lum = (css) => { const [r, g, b] = css.match(/[\d.]+/g).slice(0, 3).map(Number); return (r + g + b) / 3 }
      const colors = await page.evaluate(() => {
        const cs = (el) => getComputedStyle(el)
        const sum = document.querySelector('.proposals-toolbar .tsc-kpd-btn')
        const fin = [...document.querySelectorAll('.proposals-toolbar button')].find((b) => /Итоговый документ/.test(b.textContent))
        return { sumBg: cs(sum).backgroundColor, sumText: cs(sum).color, finText: cs(fin).color, finIcon: cs(fin.querySelector('svg')).color }
      })
      assert.ok(lum(colors.sumBg) < 90, `подложка «Сводной КП» тёмная: ${colors.sumBg}`)
      assert.ok(lum(colors.sumText) > 150, `текст «Сводной КП» светлый: ${colors.sumText}`)
      assert.ok(lum(colors.finText) > 150, `текст «Итогового документа» светлый: ${colors.finText}`)
      assert.equal(colors.finIcon, 'rgb(224, 176, 99)', 'значок янтарной кнопки — янтарный тёмной темы')
      await finalBtn(page).click()
      const popBg = await finalPop(page).evaluate((el) => getComputedStyle(el).backgroundColor)
      assert.ok(lum(popBg) < 90, `окошко тёмное: ${popBg}`)
      const nameColor = await finalPop(page).locator('.tfd-mat-name').first().evaluate((el) => getComputedStyle(el).color)
      assert.ok(lum(nameColor) > 150, `имя файла светлое: ${nameColor}`)
      await summaryBtn(page).click()
      await summaryPop(page).getByRole('textbox').fill('не ссылка')
      await summaryPop(page).getByRole('button', { name: 'Сохранить' }).click()
      const err = await summaryPop(page).getByRole('alert').evaluate((el) => getComputedStyle(el).color)
      assert.ok(lum(err) > 150, `ошибка читается на тёмном: ${err}`)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('canEdit=0: в ТЗ, Графике, БСМ, «Прочих» и «Прочих документах» анализа нет кнопок добавления, редактирования и удаления; карточки и «Документов нет» видны', async () => {
    const { page, errors, close } = await open('canEdit=0&screenFinal=1&screenAnlDocs=1', '/tenders/tender-1?tab=pkg&sub=tz')
    try {
      await page.locator('.tender-docs-tab tbody tr').first().waitFor()
      assert.equal(await page.getByRole('button', { name: /Добавить/ }).count(), 0, 'нет «Добавить ТЗ»')
      assert.equal(await page.locator('.tender-docs-tab').getByRole('button', { name: /Редактировать|Удалить/ }).count(), 0)
      await page.getByRole('tab', { name: /^График/ }).click()
      await page.locator('.tender-docs-tab tbody tr').first().waitFor()
      assert.equal(await page.getByRole('button', { name: /Добавить/ }).count(), 0, 'нет «Добавить график»')
      await page.getByRole('tab', { name: /^БСМ/ }).click()
      await page.locator('.tender-docs-tab .tsc-empty').waitFor()
      assert.equal(await page.getByRole('button', { name: /Добавить/ }).count(), 0, 'нет «Добавить БСМ»')
      await card(page, 'Сводные КП').click()
      const other = page.locator('details.tsc-other')
      await other.locator('summary').click()
      await other.locator('.tender-docs-tab tbody tr').first().waitFor()
      assert.equal(await other.getByRole('button', { name: /Добавить|Редактировать|Удалить/ }).count(), 0)
      assert.equal(await page.locator('.tender-docs-tab select, .gd-modal').count(), 0)
      await card(page, 'Анализ расценок').click()
      await page.getByRole('tab', { name: /^Прочие документы/ }).click()
      await page.locator('.tender-docs-tab tbody tr', { hasText: 'Промежуточный расчёт монолита' }).waitFor()
      assert.equal(await page.locator('.tender-docs-tab').getByRole('button', { name: /Добавить|Редактировать|Удалить/ }).count(), 0)
      await card(page, 'Тендерный пакет').click()
      await page.getByRole('tab', { name: /^ВОР/ }).click()
      await page.locator('.vor-table').waitFor()
      assert.equal(await page.getByText('+ Добавить ВОР').count(), 0)
      assert.equal(await page.getByRole('button', { name: /^Удалить/ }).count(), 0)
      // Выгрузка и просмотр файлов ВОР остаются.
      assert.equal(await page.locator('.tsc-xlsx').count(), 4)
      assert.equal(await page.locator('.tsc-files-btn').count(), 1)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('телефон 390: ВОР с xlsx, «Файлы ВОР», РД, ТЗ, архив и окно «Документы (N)» — без лишней ширины', async () => {
    const { page, errors, close } = await open('shell=1', '/tenders/tender-1', { width: 390, height: 844 })
    try {
      const overflow = () => page.evaluate(() => ({
        doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        main: (() => { const m = document.querySelector('.main-content'); return m ? m.scrollWidth - m.clientWidth : 0 })(),
      }))
      await page.locator('.vor-table').waitFor()
      assert.deepEqual(await overflow(), { doc: 0, main: 0 }, 'ВОР')
      const xlsx = await page.locator('.tsc-xlsx').evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= window.innerWidth && r.width > 0 }))
      assert.deepEqual(xlsx, [true, true, true, true], 'значки xlsx в пределах экрана')
      await page.locator('.tsc-files-btn').click()
      await page.locator('.tsc-files').getByText('ВОР Корпус 1.xlsx').waitFor()
      assert.deepEqual(await overflow(), { doc: 0, main: 0 }, 'Файлы ВОР')
      await page.getByRole('tab', { name: /^РД/ }).click()
      await page.locator('.tsc-rd-codes').waitFor()
      assert.deepEqual(await overflow(), { doc: 0, main: 0 }, 'РД')
      await page.getByRole('tab', { name: /^ТЗ/ }).click()
      await page.locator('.tender-docs-tab tbody tr').first().waitFor()
      assert.deepEqual(await overflow(), { doc: 0, main: 0 }, 'ТЗ')
      await page.getByRole('tab', { name: /^БСМ/ }).click()
      await page.locator('.tender-docs-tab .tsc-empty').waitFor()
      assert.deepEqual(await overflow(), { doc: 0, main: 0 }, 'БСМ')
      await page.locator('.tsc-arch-btn').click()
      await page.locator('.tsc-arch tr[data-archive="vorrd"]').getByRole('button', { name: /Документы/ }).click()
      const modal = page.locator('.s3-doc-modal')
      await modal.getByText('ВОР Корпус 1.xlsx').waitFor()
      const box = await modal.boundingBox()
      assert.ok(box.x >= 0 && box.x + box.width <= 390, 'окно в пределах экрана')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('тёмная тема: значок xlsx, «Файлы ВОР», ТЗ и окно «Документы (N)» читаются, ошибок нет', async () => {
    const { page, errors, close } = await open('shell=1&sidebar=1', '/tenders/tender-1')
    try {
      await page.locator('.theme-toggle').first().click()
      await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'dark')
      await page.locator('.vor-table').waitFor()
      const xlsx = await page.locator('.tsc-xlsx').first().evaluate((el) => getComputedStyle(el).color)
      assert.equal(xlsx, 'rgb(74, 222, 128)', 'значок xlsx — светло-зелёный на тёмном фоне')
      await page.locator('.tsc-files-btn').click()
      await page.locator('.tsc-files').getByText('ВОР Корпус 1.xlsx').waitFor()
      const contrast = await page.evaluate(() => {
        const bg = (el) => getComputedStyle(el).backgroundColor
        const t = document.querySelector('.tsc-files .s3-doc-table')
        return { table: bg(t.closest('.s3-doc-list') || t), panel: bg(document.querySelector('.tsc-panel')) }
      })
      assert.notEqual(contrast.panel, 'rgb(255, 255, 255)', 'панель не белая')
      await page.getByRole('tab', { name: /^ТЗ/ }).click()
      await page.locator('.tender-docs-tab tbody tr').first().waitFor()
      const row = await page.locator('.tender-docs-tab .gd-title-text').first().evaluate((el) => {
        const [r, g, b] = getComputedStyle(el).color.match(/\d+/g).map(Number)
        return (r + g + b) / 3
      })
      assert.ok(row > 150, `заголовок карточки светлый на тёмном: ${row}`)
      await page.locator('.tsc-arch-btn').click()
      await page.locator('.tsc-arch tr[data-archive="vorrd"]').getByRole('button', { name: /Документы/ }).click()
      await page.locator('.s3-doc-modal').getByText('ВОР Корпус 1.xlsx').waitFor()
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('смена статуса участника на «Отказ» пересчитывает сводку карточки', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-1?tab=part')
    try {
      const summary = async () => text(await page.getByRole('tab', { name: /^Участники/ }).innerText())
      assert.equal(await summary(), 'Участники 6 всего · 1 отказ')
      const row = page.locator('.participants-section tbody tr').filter({ hasText: 'Подрядчик 03' })
      await row.locator('.tc-status-fdrop button').first().click()
      await page.locator('.fdrop-panel .fdrop-option', { hasText: 'Отказ' }).click()
      await page.getByRole('tab', { name: /2 отказа/ }).waitFor()
      assert.equal(await summary(), 'Участники 6 всего · 2 отказа')
      assert.equal((await fakeRows(page, 'tender_counterparties')).find((tc) => tc.id === 'tc-3').status, 'declined')
      // Обратно — и «1 отказ».
      await row.locator('.tc-status-fdrop button').first().click()
      await page.locator('.fdrop-panel .fdrop-option', { hasText: 'КП предоставлено' }).click()
      await page.getByRole('tab', { name: /6 всего · 1 отказ/ }).waitFor()
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('без отказов и без участников — своими словами', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-1')
    try {
      await page.evaluate(() => {
        for (const tc of window.__fakeDb.tender_counterparties) if (tc.tender_id === 'tender-1' && tc.status === 'declined') tc.status = 'proposal_provided'
        window.__fakeTouch('tender_counterparties')
      })
      await renav(page)
      await page.getByRole('tab', { name: /^Участники 6 всего · без отказов/ }).waitFor()
      await page.evaluate(() => {
        const rows = window.__fakeDb.tender_counterparties
        for (let i = rows.length - 1; i >= 0; i--) if (rows[i].tender_id === 'tender-1') rows.splice(i, 1)
        window.__fakeTouch('tender_counterparties')
      })
      await renav(page)
      await page.getByRole('tab', { name: /^Участники нет участников/ }).waitFor()
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('история — окном: значок «История», загрузка при первом открытии, Esc, подложка, «Закрыть», возврат фокуса, Tab по кругу', async () => {
    const { page, errors, close } = await open()
    try {
      const icon = page.getByRole('button', { name: 'История' })
      await settle(page)
      assert.equal((await selects(page, 'tender_audit_log')).length, 0, 'до открытия окна история не грузится')
      assert.equal(await page.getByRole('dialog').count(), 0)
      await icon.click()
      const dialog = page.getByRole('dialog', { name: 'История изменений' })
      await dialog.waitFor()
      assert.equal(await dialog.getAttribute('aria-modal'), 'true')
      await dialog.locator('.tender-history-timeline').waitFor()
      assert.equal(await dialog.locator('.history-event').count(), 3)
      assert.match(text(await dialog.innerText()), /Изменено поле Дата окончания: 2026-11-30 → 2026-12-20/)
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Закрыть', 'фокус — на «Закрыть»')
      assert.equal((await selects(page, 'tender_audit_log')).length, 1)
      // Tab ходит по кругу внутри окна.
      for (let i = 0; i < 4; i++) {
        await page.keyboard.press('Tab')
        assert.equal(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')), true, `Tab ${i + 1}: фокус в окне`)
      }
      await page.keyboard.press('Shift+Tab')
      assert.equal(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')), true)
      // Esc.
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'История', 'фокус вернулся на значок')
      // Повторное открытие — без новой загрузки; подложка и «Закрыть» закрывают.
      await icon.click()
      await dialog.waitFor()
      await page.locator('.modal-overlay').click({ position: { x: 5, y: 5 } })
      await dialog.waitFor({ state: 'detached' })
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'История')
      await icon.click()
      await dialog.getByRole('button', { name: 'Закрыть' }).click()
      await dialog.waitFor({ state: 'detached' })
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'История')
      assert.equal((await selects(page, 'tender_audit_log')).length, 1, 'история грузится один раз')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('история перечитывается после действий страницы, только если окно уже открывалось', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-1?tab=part')
    try {
      const row = page.locator('.participants-section tbody tr').filter({ hasText: 'Подрядчик 03' })
      const setStatus = async (label) => {
        await row.locator('.tc-status-fdrop button').first().click()
        await page.locator('.fdrop-panel .fdrop-option', { hasText: label }).click()
      }
      // Окно не открывали: правка участника историю не читает.
      await setStatus('Отказ')
      await page.getByRole('tab', { name: /2 отказа/ }).waitFor()
      await settle(page)
      assert.equal((await selects(page, 'tender_audit_log')).length, 0)
      // Открыли — загрузилась; следующая правка перечитывает.
      await page.getByRole('button', { name: 'История' }).click()
      await page.getByRole('dialog').locator('.tender-history-timeline').waitFor()
      await page.getByRole('dialog').getByRole('button', { name: 'Закрыть' }).click()
      assert.equal((await selects(page, 'tender_audit_log')).length, 1)
      await setStatus('КП предоставлено')
      await page.getByRole('tab', { name: /6 всего · 1 отказ/ }).waitFor()
      await page.waitForFunction(() => window.__supabaseStats.requests.filter((r) => r.table === 'tender_audit_log' && r.op === 'select').length === 2)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('история: пустая и недоступная — прежние сообщения', async () => {
    const empty = await open('', '/tenders/tender-2')
    try {
      await empty.page.getByRole('button', { name: 'История' }).click()
      await empty.page.getByRole('dialog').getByText('Записей пока нет').waitFor()
      assert.deepEqual(empty.errors, [])
    } finally {
      await empty.close()
    }
    const broken = await open('', '/tenders/tender-1')
    try {
      await broken.page.evaluate(() => { window.__fakeErrors = { ...(window.__fakeErrors || {}), tender_audit_log: { code: '42P01', message: 'relation "tender_audit_log" does not exist' } } })
      await broken.page.getByRole('button', { name: 'История' }).click()
      await broken.page.getByRole('dialog').getByText('Не удалось загрузить историю').waitFor()
      assert.match(await broken.page.getByRole('dialog').innerText(), /tender_audit_log/)
    } finally {
      await broken.close()
    }
  })

  // Примечание (решение владельца 25.12.2026): заполнено — раскрыто, пустое — одной строкой.
  const noteBox = (page) => page.getByRole('textbox', { name: 'Примечание' }).evaluate((el) => {
    const cs = getComputedStyle(el)
    return { h: el.getBoundingClientRect().height, lh: parseFloat(cs.lineHeight), scroll: el.scrollHeight > el.clientHeight + 1, border: cs.borderTopColor }
  })
  const setNote = async (page, notes) => {
    await page.evaluate((value) => { window.__fakeDb.tenders.find((x) => x.id === 'tender-1').notes = value }, notes)
    await renav(page)
  }
  const lines = (n) => Array.from({ length: n }, (_, i) => `Строка ${i + 1}`).join('\n')

  it('примечание: поле правки от 4 строк, растёт по тексту до 10 строк, дальше прокрутка', async () => {
    const { page, errors, close } = await open()
    try {
      const area = page.getByRole('textbox', { name: 'Примечание' })
      await area.focus()
      const short = await noteBox(page)
      assert.ok(short.h >= short.lh * 4, `короткое примечание — не меньше 4 строк (${short.h} при строке ${short.lh})`)
      assert.ok(short.h < short.lh * 6, `и не больше 6 строк (${short.h})`)
      await area.fill(lines(7))
      const grown = await noteBox(page)
      assert.ok(grown.h > short.h && grown.h >= grown.lh * 7, `7 строк видно целиком (${grown.h})`)
      assert.equal(grown.scroll, false)
      await area.fill(lines(30))
      const long = await noteBox(page)
      assert.ok(long.h <= long.lh * 10 + 24, `длинное — не выше 10 строк (${long.h})`)
      assert.equal(long.scroll, true, 'дальше — прокрутка')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('примечание: заполнено — раскрыто по тексту, пустое — одной строкой; уголок сворачивает и раскрывает; уход из поля его не сворачивает', async () => {
    const { page, errors, close } = await open()
    try {
      const area = page.getByRole('textbox', { name: 'Примечание' })
      const toggle = page.locator('.tsc-notes-toggle')
      // Короткое — одна строка, но раскрыто; пять строк видны целиком; тридцать — до десяти с прокруткой.
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true', 'заполненное раскрыто')
      assert.ok((await noteBox(page)).h < 32, 'короткое — одной строкой')
      await setNote(page, lines(5))
      const five = await noteBox(page)
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
      assert.ok(five.h >= five.lh * 5 && !five.scroll, `пять строк видны без правки: ${JSON.stringify(five)}`)
      await setNote(page, lines(30))
      const long = await noteBox(page)
      assert.ok(long.h <= long.lh * 10 + 24 && long.scroll, `больше десяти строк — с прокруткой: ${JSON.stringify(long)}`)

      // Уголок: свернуть до строки и обратно.
      await toggle.click()
      assert.equal(await toggle.getAttribute('aria-label'), 'Развернуть примечание')
      assert.ok((await noteBox(page)).h < 32, 'свёрнуто до строки')
      await toggle.click()
      assert.equal((await noteBox(page)).h, long.h, 'и раскрыто снова')

      // Пустое — одной строкой с подсказкой; фокус открывает поле; уход из поля не сдвигает страницу под щелчком.
      await setNote(page, '')
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false', 'пустое — свёрнуто')
      assert.ok((await noteBox(page)).h < 32, 'пустое — одной строкой')
      await area.focus()
      const edit = await noteBox(page)
      assert.ok(edit.h >= edit.lh * 4, 'правка — поле целиком')
      await area.blur()
      assert.equal((await noteBox(page)).h, edit.h, 'после ухода из поля высота та же')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('примечание: «Сохранено», запись в базе; без права правки — только чтение', async () => {
    const { page, errors, close } = await open()
    try {
      const area = page.getByRole('textbox', { name: 'Примечание' })
      await area.fill('Новый текст примечания')
      await area.blur()
      await page.locator('.tender-notes-status.saved', { hasText: 'Сохранено' }).waitFor({ timeout: 10000 })
      assert.equal((await fakeRows(page, 'tenders')).find((t) => t.id === 'tender-1').notes, 'Новый текст примечания')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
    const ro = await open('canEdit=0')
    try {
      const area = ro.page.getByRole('textbox', { name: 'Примечание' })
      assert.equal(await area.isDisabled(), true)
      assert.equal(await area.getAttribute('readonly') !== null, true)
      assert.equal(await area.inputValue(), 'Примечание к тендеру')
      // Текст читается целиком и без права правки, уголок работает.
      await setNote(ro.page, lines(5))
      const five = await noteBox(ro.page)
      assert.ok(five.h >= five.lh * 5 && !five.scroll, `видно целиком: ${JSON.stringify(five)}`)
      await ro.page.locator('.tsc-notes-toggle').click()
      assert.ok((await noteBox(ro.page)).h < 32, 'свёрнуто до строки')
      await setNote(ro.page, '')
      assert.equal(await area.getAttribute('placeholder'), 'Примечание не заполнено')
      assert.ok((await noteBox(ro.page)).h < 32, 'пустое — одной строкой')
      assert.deepEqual(ro.errors, [])
    } finally {
      await ro.close()
    }
  })

  it('«Редактировать» — значок с подписью, ведёт в форму реестра; без права правки и у удалённого тендера его нет', async () => {
    const { page, errors, close } = await open()
    try {
      const edit = page.getByRole('button', { name: 'Редактировать' })
      assert.equal(await edit.count(), 1)
      assert.equal(await edit.getAttribute('title'), 'Редактировать все данные тендера')
      await edit.click()
      await page.locator('.modal form').waitFor({ timeout: 60000 })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
    const deleted = await open('', '/tenders/tender-2')
    try {
      await deleted.page.evaluate(() => {
        window.__fakeDb.tenders.find((t) => t.id === 'tender-3').deleted_at = '2026-11-01T00:00:00Z'
        window.__navigate('/tenders/tender-3')
      })
      await deleted.page.locator('.tsc-crumb-cur', { hasText: '№ 198' }).waitFor()
      assert.equal(await deleted.page.getByRole('button', { name: 'Редактировать' }).count(), 0)
      assert.equal(await deleted.page.getByRole('button', { name: 'История' }).count(), 1)
    } finally {
      await deleted.close()
    }
  })

  it('canEdit=0: нет ✎, «+ Добавить ВОР», «Удалить», «+ Пригласить», перетаскивания; просмотр и история на месте', async () => {
    const { page, errors, close } = await open('canEdit=0')
    try {
      await page.locator('.vor-table').waitFor()
      assert.equal(await page.getByRole('button', { name: 'Редактировать' }).count(), 0)
      assert.equal(await page.getByRole('button', { name: 'История' }).count(), 1)
      assert.equal(await page.getByText('+ Добавить ВОР').count(), 0)
      assert.equal(await page.getByRole('button', { name: /^Удалить/ }).count(), 0)
      await card(page, 'Участники').click()
      await page.locator('.participants-section tbody tr').first().waitFor()
      assert.equal(await page.getByRole('button', { name: /Пригласить/ }).count(), 0)
      assert.equal(await page.locator('.tc-drag-handle').count(), 0)
      assert.equal(await page.locator('.tc-status-fdrop.is-disabled, .tc-status-fdrop button:disabled, .tc-status-fdrop [aria-disabled="true"]').count() >= 1, true, 'статусы — без правки')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('руководитель строительства (scope): примечания участников скрыты; чужой объект — «Тендер недоступен»', async () => {
    const own = await open('scope=obj-1', '/tenders/tender-1?tab=part')
    try {
      await own.page.locator('.participants-section tbody tr').first().waitFor()
      assert.deepEqual((await own.page.locator('.participants-section thead th').allInnerTexts()).map(text).filter((t) => /Примечание/.test(t)), [])
      assert.equal(await own.page.locator('.tc-note-area').count(), 0)
      assert.deepEqual(own.errors, [])
    } finally {
      await own.close()
    }
    // Чужой объект: шапки нет — окно «Тендер недоступен».
    const other = await open('scope=obj-2', '/tenders/tender-1', { ready: 'text=Тендер недоступен' })
    try {
      assert.equal(await other.page.locator('.tsc-head').count(), 0)
      assert.equal(await other.page.locator('.participants-section').count(), 0)
    } finally {
      await other.close()
    }
  })

  it('телефон 390: четыре подвкладки «Анализа» в одну строку, «Прочие документы» видны после прокрутки, без лишней ширины', async () => {
    const { page, errors, close } = await open('shell=1&screenAnlDocs=1', '/tenders/tender-1?tab=anl&sub=docs', { width: 390, height: 844 })
    try {
      await page.locator('.tender-docs-tab tbody tr').first().waitFor()
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 390))
      const tabs = page.locator('.tsc-seg [role="tab"]')
      assert.equal(await tabs.count(), 4)
      assert.equal(new Set(await tabs.evaluateAll((els) => els.map((el) => el.offsetTop))).size, 1, 'одна строка')
      await tabs.last().scrollIntoViewIfNeeded()
      const box = await tabs.last().boundingBox()
      assert.ok(box.x >= 0 && box.x + box.width <= 390 + 0.5, JSON.stringify(box))
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('телефон 390: нет лишней ширины, вкладки прокручиваются вбок, сведения — строками с подписями без значков и «Создан», значки у названия', async () => {
    const { page, errors, close } = await open('shell=1', '/tenders/tender-1', { width: 390, height: 844 })
    try {
      const noSideScroll = () => page.evaluate(() => ({
        doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        main: (() => { const m = document.querySelector('.main-content'); return m ? m.scrollWidth - m.clientWidth : 0 })(),
      }))
      assert.deepEqual(await noSideScroll(), { doc: 0, main: 0 })
      const m = await page.evaluate(() => {
        const tabs = document.querySelector('.tsc-tabs')
        const facts = document.querySelector('.tsc-facts-line')
        const tools = document.querySelector('.tsc-tools').getBoundingClientRect()
        const title = document.querySelector('.tsc-title h1').getBoundingClientRect()
        const shown = (el) => el.getClientRects().length > 0
        return {
          scrolls: tabs.scrollWidth > tabs.clientWidth,
          labels: [...facts.querySelectorAll('dt')].filter(shown).map((el) => el.textContent),
          icons: [...facts.querySelectorAll('.tsc-fi')].filter(shown).length,
          works: document.querySelector('.tsc-works .ui-sr-only').textContent,
          createdHidden: !shown(document.querySelector('.tsc-created')),
          toolsInside: tools.right <= window.innerWidth && tools.left >= 0,
          toolsByTitle: tools.top < title.bottom && tools.left >= title.right,
        }
      })
      assert.equal(m.scrolls, true, 'вкладки прокручиваются')
      assert.deepEqual(m.labels, ['Окончание тендера', 'Сроки проведения работ', 'Ответственный'])
      assert.equal(m.icons, 0)
      assert.equal(m.works, 'Выполняемые работы: ', 'работы — своей строкой и на телефоне')
      assert.equal(m.toolsByTitle, true, 'значки ✎ ⟲ — справа от названия')
      assert.equal(m.createdHidden, true)
      assert.equal(m.toolsInside, true)
      for (const tab of ['Анализ расценок', 'Сводные КП', 'Участники', 'Тендерный пакет']) {
        await card(page, tab).click()
        await page.waitForTimeout(200)
        assert.deepEqual(await noSideScroll(), { doc: 0, main: 0 }, tab)
        const visible = await page.evaluate(() => {
          const t = document.querySelector('.tsc-tab.active').getBoundingClientRect()
          const b = document.querySelector('.tsc-tabs').getBoundingClientRect()
          return t.left >= b.left - 1 && t.right <= b.right + 1
        })
        assert.equal(visible, true, `выбранная карточка «${tab}» видна в полосе`)
      }
      await page.getByRole('button', { name: 'История' }).click()
      await page.getByRole('dialog').waitFor()
      const box = await page.getByRole('dialog').boundingBox()
      assert.ok(box.x >= 0 && box.x + box.width <= 390, 'окно истории в пределах экрана')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('телефон 390: «Архив» раскрывается таблицей-карточками без прокрутки вбок', async () => {
    const { page, errors, close } = await open('shell=1', '/tenders/tender-1', { width: 390, height: 844 })
    try {
      await page.locator('.tsc-arch-btn').click()
      await page.locator('.tsc-arch').waitFor()
      assert.deepEqual(await page.evaluate(() => ({ doc: document.documentElement.scrollWidth - document.documentElement.clientWidth })), { doc: 0 })
      assert.equal(await page.locator('.tsc-arch-t thead').evaluate((el) => getComputedStyle(el).display), 'none')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('тёмная тема: заголовок и сведения читаются, окно истории и вкладки — без ошибок', async () => {
    const { page, errors, close } = await open('shell=1&sidebar=1', '/tenders/tender-1')
    try {
      await page.locator('.theme-toggle').first().click()
      await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'dark')
      const colors = await page.evaluate(() => {
        const rgb = (el) => getComputedStyle(el).color
        return { h1: rgb(document.querySelector('.tsc-title h1')), cell: rgb(document.querySelector('.tsc-facts-line [data-col="period"] dd')), works: rgb(document.querySelector('.tsc-works .ui-clamp')), primary: (() => { const s = document.createElement('span'); s.style.color = 'var(--text-primary)'; document.body.append(s); const c = getComputedStyle(s).color; s.remove(); return c })() }
      })
      assert.equal(colors.h1, colors.primary)
      assert.equal(colors.cell, colors.primary)
      assert.equal(colors.works, colors.primary, 'строка работ читается в тёмной теме')
      const luminance = (c) => { const [r, g, b] = c.match(/\d+/g).map(Number); return (0.299 * r + 0.587 * g + 0.114 * b) / 255 }
      assert.ok(luminance(colors.h1) > 0.6, `заголовок светлый на тёмном фоне (${colors.h1})`)
      for (const tab of ['Анализ расценок', 'Сводные КП', 'Участники', 'Тендерный пакет']) await card(page, tab).click()
      await page.getByRole('button', { name: 'История' }).click()
      await page.getByRole('dialog').locator('.tender-history-timeline').waitFor()
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('перезапуск: отметка рядом со статусом (тендер № 200 заменяет № 197)', async () => {
    const { page, errors, close } = await open('restartLink=1&restartPair=1')
    try {
      const mark = page.locator('.tsc-head .trs-marks--header .trs-mark--from')
      await mark.waitFor()
      assert.equal(text(await mark.innerText()), 'перезапуск № 197')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Участники»: разметка прежняя — таблица, «+ Пригласить участников», «Свернуть всё»', async () => {
    const { page, errors, close } = await open('', '/tenders/tender-1?tab=part')
    try {
      await page.locator('.participants-section tbody tr').nth(5).waitFor()
      assert.equal(await page.locator('.participants-section tbody tr').count(), 6)
      assert.equal(await page.getByRole('button', { name: '+ Пригласить участников' }).count(), 1)
      assert.equal(await page.locator('.tc-status-fdrop.tc-st-declined').count(), 1)
      await page.getByRole('button', { name: '+ Пригласить участников' }).click()
      await page.locator('.modal-overlay .modal', { hasText: 'Выбрать контрагентов для приглашения' }).waitFor()
      await page.locator('.modal-close').click()
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })
})

// Общие части без страницы: недоступные вкладки-карточки и окошко под кнопкой (стенд /stand/tab-cards).
describe('Вкладки-карточки: недоступные вкладки и окошко под кнопкой', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 300000 }, () => {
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
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width: 1200, height: 800 } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    await page.goto(`${stand.url}?route=${encodeURIComponent('/stand/tab-cards')}&latency=0`)
    await page.locator('#mixed .tsc-tab').first().waitFor({ timeout: 120000 })
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  const log = (page) => page.evaluate(() => window.__tabLog || [])
  const active = (page, scope = '#mixed') => page.locator(`${scope} .tsc-tab.active`).getAttribute('data-tab')
  const focused = (page) => page.evaluate(() => document.activeElement?.dataset?.tab || document.activeElement?.id || null)

  it('недоступная вкладка видна и серая: aria-disabled, подсказка с причиной, не выбрана и не в порядке Tab', async () => {
    const { page, errors, close } = await open()
    try {
      const bid = page.locator('#mixed [data-tab="bid"]')
      assert.equal(await bid.getAttribute('aria-disabled'), 'true')
      assert.equal(await bid.getAttribute('aria-selected'), 'false')
      assert.equal(await bid.getAttribute('tabindex'), '-1')
      assert.equal(await bid.getAttribute('title'), 'Откроется после заявки на участие')
      assert.equal(await page.locator('#mixed [data-tab="kp"]').getAttribute('title'), 'Закрыто: отдел не включил вас в участники')
      assert.equal(await bid.isVisible(), true)
      const style = await bid.evaluate((el) => ({ cursor: getComputedStyle(el).cursor, b: getComputedStyle(el.querySelector('b')).color, small: getComputedStyle(el.querySelector('small')).color }))
      assert.equal(style.cursor, 'not-allowed')
      const open = await page.locator('#mixed [data-tab="pkg"] b').evaluate((el) => getComputedStyle(el).color)
      assert.notEqual(style.b, open, 'заголовок недоступной вкладки светлее')
      // Доступные вкладки — без лишних атрибутов.
      for (const key of ['pkg', 'part']) {
        const tab = page.locator(`#mixed [data-tab="${key}"]`)
        assert.equal(await tab.getAttribute('aria-disabled'), null)
        assert.equal(await tab.getAttribute('title'), null)
      }
      for (const key of ['a', 'b', 'c']) {
        const tab = page.locator(`#plain [data-tab="${key}"]`)
        assert.equal(await tab.getAttribute('aria-disabled'), null, 'без disabled разметка прежняя')
        assert.equal(await tab.getAttribute('title'), null)
      }
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('щелчок по недоступной вкладке её не выбирает: вызывается onDisabledSelect', async () => {
    const { page, errors, close } = await open()
    try {
      await page.locator('#mixed [data-tab="bid"]').click({ force: true })
      await page.locator('#mixed [data-tab="kp"]').click({ force: true })
      assert.deepEqual(await log(page), [{ disabled: 'bid' }, { disabled: 'kp' }])
      assert.equal(await active(page), 'pkg')
      assert.equal(await page.locator('#mixed [data-tab="bid"]').getAttribute('aria-selected'), 'false')
      await page.locator('#mixed [data-tab="part"]').click()
      assert.equal(await active(page), 'part')
      assert.deepEqual((await log(page)).at(-1), { select: 'part' })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('←/→ по кругу и Home/End перебирают только доступные вкладки', async () => {
    const { page, errors, close } = await open()
    try {
      await page.locator('#mixed [data-tab="pkg"]').focus()
      await page.keyboard.press('ArrowRight')
      assert.deepEqual([await active(page), await focused(page)], ['part', 'part'], '→ перескакивает две недоступные')
      await page.keyboard.press('ArrowRight')
      assert.deepEqual([await active(page), await focused(page)], ['pkg', 'pkg'], 'по кругу')
      await page.keyboard.press('ArrowLeft')
      assert.equal(await active(page), 'part')
      await page.keyboard.press('Home')
      assert.equal(await active(page), 'pkg')
      await page.keyboard.press('End')
      assert.equal(await active(page), 'part', 'End — последняя доступная')
      // Фокус на недоступной (после щелчка): стрелка идёт к ближайшей доступной в своём направлении.
      await page.locator('#mixed [data-tab="bid"]').click({ force: true })
      await page.locator('#mixed [data-tab="bid"]').focus()
      await page.keyboard.press('ArrowRight')
      assert.equal(await active(page), 'part')
      await page.locator('#mixed [data-tab="kp"]').focus()
      await page.keyboard.press('ArrowLeft')
      assert.equal(await active(page), 'pkg')
      const selected = (await log(page)).filter((e) => e.select).map((e) => e.select)
      assert.ok(!selected.includes('bid') && !selected.includes('kp'), 'недоступные не выбирались')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('дерево документов: dense — без рамки, действия одной колонкой справа; single — без вкладок; обычное — без колонки действий', async () => {
    const { page, errors, close } = await open()
    try {
      const plain = page.locator('#tree-plain .doc-tree')
      const dense = page.locator('#tree-dense .doc-tree')
      const single = page.locator('#tree-single .doc-tree')
      assert.equal(await plain.locator('.doc-tree-action').count(), 0, 'без действий колонки нет')
      assert.equal(await plain.evaluate((el) => getComputedStyle(el).borderTopWidth), '1px')
      assert.equal(await dense.evaluate((el) => getComputedStyle(el).borderTopWidth), '0px', 'плотное — без рамки')
      const height = (tree) => tree.evaluate((el) => el.getBoundingClientRect().height)
      assert.ok(await height(dense) < await height(plain), 'плотное ниже обычного')

      // Действие есть не у всех строк, а место держат все: сведения не съезжают.
      assert.equal(await dense.locator('.doc-tree-action').count(), 3)
      const right = await dense.locator('.doc-tree-action').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)))
      assert.equal(new Set(right).size, 1, `колонка действий ровная: ${right}`)

      // Выбор плашкой и стрелками; действие строку не выбирает.
      await dense.getByRole('tab', { name: 'Ведомость 1' }).click()
      await dense.getByRole('button', { name: 'Скачать 1' }).click()
      await dense.getByRole('tab', { name: 'Ведомость 1' }).press('ArrowDown')
      assert.deepEqual(await log(page), [{ tree: 'dense', key: 'd1' }, { act: 'Скачать 1' }, { tree: 'dense', key: 'd2' }])

      assert.equal(await single.getByRole('tab').count(), 0, 'один документ — выбирать не из чего')
      assert.equal(await single.getAttribute('role'), 'group')
      assert.equal(await single.getAttribute('aria-label'), 'Документы single')
      assert.match(await single.innerText(), /Ведомость 1[\s\S]*сводка[\s\S]*Подтвердить одну[\s\S]*что изменилось/)

      // Телефон: действия — своей строкой под плашкой, пустые места не держат.
      await page.setViewportSize({ width: 390, height: 844 })
      const rows = await dense.locator('.doc-tree-row').evaluateAll((els) => els.map((el) => {
        const box = (q) => el.querySelector(q).getBoundingClientRect()
        return { below: box('.doc-tree-action').top >= box('.doc-tree-plate').bottom, height: box('.doc-tree-action').height }
      }))
      assert.deepEqual(rows.map((r) => r.height > 0), [true, true, false])
      assert.ok(rows[0].below && rows[1].below, 'действие под плашкой')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('без disabled стрелки и Home/End ходят по всем вкладкам, как раньше', async () => {
    const { page, errors, close } = await open()
    try {
      await page.locator('#plain [data-tab="a"]').focus()
      await page.keyboard.press('ArrowRight')
      assert.equal(await active(page, '#plain'), 'b')
      await page.keyboard.press('End')
      assert.equal(await active(page, '#plain'), 'c')
      await page.keyboard.press('ArrowRight')
      assert.equal(await active(page, '#plain'), 'a')
      assert.equal(await page.locator('#plain [role="tab"][tabindex="0"]').count(), 1)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('окошко под кнопкой: Esc закрывает и возвращает фокус, щелчок мимо закрывает без возврата, щелчок по якорю — переключатель', async () => {
    const { page, errors, close } = await open()
    try {
      const anchor = page.locator('#pop-anchor')
      const box = page.locator('#pop-box')
      assert.equal(await box.count(), 0)
      await anchor.click()
      await box.waitFor()
      assert.equal(await anchor.getAttribute('aria-expanded'), 'true')
      await page.locator('#pop-input').focus()
      await page.keyboard.press('Escape')
      await box.waitFor({ state: 'detached' })
      assert.equal(await focused(page), 'pop-anchor', 'фокус вернулся на кнопку')
      await anchor.click()
      await box.waitFor()
      await page.locator('#pop-input').click()
      assert.equal(await box.count(), 1, 'щелчок внутри не закрывает')
      await page.locator('#pop-other').click()
      await box.waitFor({ state: 'detached' })
      assert.equal(await focused(page), 'pop-other', 'фокус остался там, куда щёлкнули')
      await anchor.click()
      await box.waitFor()
      await anchor.click()
      await box.waitFor({ state: 'detached' })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })
  it('окошко, которому onClose отказал (вернул false): Esc и щелчок мимо его не закрывают, фокус на кнопку не переносится; после снятия отказа закрывается как обычно', async () => {
    const { page, errors, close } = await open()
    try {
      const anchor = page.locator('#pop-anchor')
      const box = page.locator('#pop-box')
      await anchor.click()
      await box.waitFor()
      await page.locator('#pop-busy').check() // «идёт запись»
      await page.locator('#pop-input').focus()
      await page.keyboard.press('Escape')
      assert.equal(await box.count(), 1, 'Esc окошко не закрыл')
      assert.equal(await focused(page), 'pop-input', 'и фокус с поля не унёс')
      await page.locator('#pop-other').click()
      assert.equal(await box.count(), 1, 'щелчок мимо окошко не закрыл')
      assert.deepEqual(await page.evaluate(() => window.__tabLog.filter((e) => e.refused)), [{ refused: { returnFocus: true } }, { refused: { returnFocus: false } }])
      assert.equal(await page.evaluate(() => window.__tabLog.some((e) => e.close)), false, 'закрытия не было')
      // Отказ снят — окошко закрывается как раньше, Esc возвращает фокус на кнопку.
      await page.locator('#pop-busy').uncheck()
      await page.locator('#pop-input').focus()
      await page.keyboard.press('Escape')
      await box.waitFor({ state: 'detached' })
      assert.equal(await focused(page), 'pop-anchor')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })
})

describe('Экран тендера сотрудника: путь крупнее', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  const open = async (width, route = '/tenders/tender-1') => {
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Europe/Moscow', viewport: { width, height: 800 } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    await page.goto(`${stand.url}?route=${encodeURIComponent(route)}&${BASE}&latency=0&shell=1`)
    await page.locator('.tsc-head').waitFor({ timeout: 120000 })
    return { page, errors, close: () => context.close().catch(() => {}) }
  }

  const measure = (page) => page.evaluate(() => {
    const font = (el) => { const cs = getComputedStyle(el); return `${cs.fontSize}/${cs.lineHeight}` }
    const rect = (el) => el.getBoundingClientRect()
    const nav = document.querySelector('.tsc-crumbs')
    const tail = nav.querySelector('.tsc-crumb-tail')
    const cur = tail.querySelector('.tsc-crumb-cur')
    const dept = tail.querySelector('a')
    const main = document.querySelector('.main-content')
    return {
      nav: font(nav),
      link: font(nav.querySelector('a')),
      cur: font(cur),
      h1: font(document.querySelector('.tsc-head h1')),
      tail: tail.textContent,
      // Номер в одной строке с разделом: вертикальные отрезки пересекаются, номер правее раздела.
      sameLine: rect(cur).top < rect(dept).bottom && rect(cur).bottom > rect(dept).top && rect(cur).left >= rect(dept).right,
      inside: rect(cur).right <= rect(document.querySelector('.tsc-head')).right,
      overflow: {
        doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        main: main ? main.scrollWidth - main.clientWidth : 0,
        nav: nav.scrollWidth - nav.clientWidth,
      },
    }
  })

  it('путь 16/22 и номер 18/24 при прежнем h1 20/28; на 1280, 390 и 320 номер в одной строке с разделом, без прокрутки вбок, обе темы', async () => {
    for (const width of [1280, 390, 320]) {
      const { page, errors, close } = await open(width)
      try {
        for (const theme of ['light', 'dark']) {
          await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
          const m = await measure(page)
          const name = `${width}, ${theme}: ${JSON.stringify(m)}`
          assert.equal(m.nav, '16px/22px', name)
          assert.equal(m.link, '16px/22px', name)
          assert.equal(m.cur, '18px/24px', name)
          assert.equal(m.h1, '20px/28px', name)
          assert.equal(m.tail, 'Основное строительство/№ 200', name)
          assert.equal(m.sameLine, true, name)
          assert.equal(m.inside, true, name)
          assert.deepEqual(m.overflow, { doc: 0, main: 0, nav: 0 }, name)
        }
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    }
  })
})

// «Шаблон договора подряда» (24.12.2026) у сотрудника: строка в окне «Документы тендерного пакета» тендера на работы. Общий файл
// администратора не входит в число документов тендера и в выгрузку реестра.
describe('Шаблон договора подряда в пакете у сотрудника', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 300000 }, () => {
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

  // До загрузки приложения: администратор прикрепил шаблон, у № 199 нет ни ссылки на пакет, ни файлов.
  const WITH_TEMPLATE = () => {
    let db
    Object.defineProperty(window, '__fakeDb', {
      configurable: true,
      get: () => db,
      set: (value) => {
        db = value
        db.section_templates = [{ id: 'tpl-contract', code: 'tenders_contract_works', title: 'Шаблон договора подряда' }]
        db.s3_documents.push({ id: 'tpl-file', owner_type: 'general', owner_id: 'tpl-contract', doc_category: 'section_template',
          file_name: 'Шаблон договора подряда.docx', s3_key: 'general/tpl.docx', size_bytes: 245000, created_at: '2026-12-20T10:00:00Z' })
      },
    })
  }
  const open = async (route, ready, query = '', init = WITH_TEMPLATE) => {
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Europe/Moscow', viewport: { width: 1600, height: 1000 }, acceptDownloads: true })
    const page = await context.newPage()
    await page.addInitScript(init)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    await page.goto(`${stand.url}?route=${encodeURIComponent(route)}&screen=1&items=90&cps=6&latency=0${query}`)
    await page.locator(ready).first().waitFor({ timeout: 120000 })
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  const emptyTender = async (page, extra = {}) => {
    await page.evaluate((more) => {
      const t = window.__fakeDb.tenders.find((x) => x.id === 'tender-2')
      Object.assign(t, { vor_status: 'not_started', tender_package_link: null, materials_tender: null, cost_plan_status: 'not_started', ...more })
      window.__navigate('/tenders/tender-2')
    }, extra)
    await page.waitForFunction(() => !document.querySelector('.tsc-crumb-cur')?.textContent.includes('№ 200'))
    await page.waitForFunction(() => window.__supabaseStats.active === 0)
  }
  const templateRow = (page) => page.locator('.s3-doc-modal [data-contract-template]')
  const openPackageWindow = async (page) => {
    await page.locator('.tsc-arch-btn').click()
    await page.locator('.tsc-arch tr[data-archive="package"]').getByRole('button', { name: /Документы/ }).click()
    await page.locator('.s3-doc-modal-title', { hasText: 'Документы тендерного пакета' }).waitFor()
  }

  it('без права правки и с пустым пакетом: архив есть, в окне — строка шаблона со «Скачать», число «Документы (0)»', async () => {
    const { page, errors, close } = await open('/tenders/tender-1', '.tsc-head', '&canEdit=0')
    try {
      await emptyTender(page)
      await page.locator('.tsc-arch-btn').waitFor()
      await page.locator('.tsc-arch-btn').click()
      const row = page.locator('.tsc-arch tr[data-archive="package"]')
      assert.equal((await row.innerText()).replace(/\s+/g, ' ').trim(), 'Тендерный пакет — — — Документы (0)')
      await row.getByRole('button', { name: /Документы/ }).click()
      await templateRow(page).waitFor()
      assert.match((await templateRow(page).innerText()).replace(/\s+/g, ' '), /Шаблон договора подряда\.docx.*общий шаблон, прикрепляет администратор/)
      await page.evaluate(() => { window.__fakeFiles = { ...(window.__fakeFiles || {}), 'general/tpl.docx': 'data:application/octet-stream;base64,UEsDBA==' } })
      const [saved] = await Promise.all([page.waitForEvent('download'),
        page.getByRole('button', { name: 'Скачать «Шаблон договора подряда.docx»' }).click()])
      assert.equal(saved.suggestedFilename(), 'Шаблон договора подряда.docx')
      assert.equal(await page.locator('.s3-doc-modal').getByRole('button', { name: /Загрузить/ }).count(), 0, 'окно ради шаблона — без загрузки')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('у редактора: на тендере на работы строка шаблона есть, на тендере на материалы — нет', async () => {
    const works = await open('/tenders/tender-1', '.tsc-head')
    try {
      await emptyTender(works.page)
      await openPackageWindow(works.page)
      await templateRow(works.page).waitFor()
      assert.deepEqual(works.errors, [])
    } finally { await works.close() }

    const materials = await open('/tenders/tender-1', '.tsc-head')
    try {
      await emptyTender(materials.page, { tender_type: 'materials' })
      await openPackageWindow(materials.page)
      await materials.page.waitForFunction(() => window.__supabaseStats.active === 0)
      assert.equal(await templateRow(materials.page).count(), 0)
      assert.deepEqual(materials.errors, [])
    } finally { await materials.close() }
  })

  it('реестр без права правки: окно пакета открывается ради шаблона, числа у скрепки и выгрузка в Excel не меняются', async () => {
    const snapshot = async (init) => {
      const { page, errors, close } = await open('/tenders/construction', 'table.tenders-registry > tbody > tr', '&canEdit=0', init)
      try {
        await page.waitForFunction(() => window.__supabaseStats.active === 0)
        const buttons = page.locator('.tp-docs-btn[aria-label^="Документы тендерного пакета"]')
        const labels = () => buttons.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))
        if (init === WITH_TEMPLATE) await buttons.nth(1).waitFor()
        const found = await labels()
        const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Excel' }).click()])
        const wb = XLSX.read(fs.readFileSync(await download.path()), { type: 'buffer' })
        const sheets = wb.SheetNames.map((name) => [name, XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '' })])
        assert.deepEqual(errors, [])
        return { found, sheets }
      } finally { await close() }
    }
    const without = await snapshot(() => {})
    const withTemplate = await snapshot(WITH_TEMPLATE)
    assert.ok(withTemplate.found.length > without.found.length, 'кнопка окна появилась у тендеров без файлов')
    const numbered = (list) => list.filter((label) => /: \d+$/.test(label)).sort()
    assert.deepEqual(numbered(withTemplate.found), numbered(without.found), 'общий шаблон в число документов не входит')
    assert.deepEqual(withTemplate.sheets, without.sheets)
  })
})
