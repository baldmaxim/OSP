// Окно контрагента реестра договоров (src/components/counterparty/CounterpartyInfoModal.jsx) и прямая ссылка /general/counterparties?cp=<id>:
//   • окно — карточка контрагента только для чтения: шапка (название, ИНН, статус, значки СБ и ДО с датами), вкладки «Общая
//     информация», «Документы» и «Контур.Фокус», кнопка «Открыть в «Контрагентах»» — только при праве просмотра «Контрагентов»; «Истории
//     участия» и «Изменений» в нём нет;
//   • «Контур.Фокус» — только чтение: без загрузки файла и кнопки обновления; отчёт читается при открытии вкладки, при смене контрагента
//     и закрытии окна забывается; без права на «Контрагентов» нет ни вкладки, ни запроса;
//   • права не расширяются: роль только с «Договорами» не получает ни кнопки, ни вкладки «Документы», ни значков СБ и ДО (строки
//     файлов контрагента база отдаёт только при «Контрагентах» — без них значки соврали бы «нет документа»), ни контактов, ни
//     аффилированных, ни ручных привязок договоров, и окно не запрашивает таблицы, которых шлюз ей не отдаёт (запросы окна
//     сверяются с настоящими правилами server/osp-api/src/data/db-sections.json через decideSections);
//   • Esc, крестик и подложка закрывают окно (и под StrictMode), фокус уходит внутрь и возвращается на имя, при переходе к
//     аффилированной — на название; на ширине 390 — на весь экран без прокрутки вбок; окно ниже плашки скачивания, просмотр файла — выше;
//   • ?cp=<id> открывает карточку контрагента на странице «Контрагенты» и убирает параметр из адреса (замена записи истории);
//     неизвестный и удалённый id — тихо остаётся список.
// Стенд окна — tests/tender/ui/counterparty-info-stand.html (общий main.jsx не правится); ?cp= — общий стенд страницы «Контрагенты».
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import { counterpartyInfoAccess } from '../../src/utils/counterpartyInfoAccess.js'

const SERVER = path.join(REPO, 'server', 'osp-api')
const { loadSectionMap, decideSections, SECTION_KEYS } = await import(path.join(SERVER, 'src', 'lib', 'dbSections.js'))
const MAP = loadSectionMap()
const ALL = [...SECTION_KEYS]
const MODES = { readReference: 'enforce', write: 'enforce' }

// Что шлюз скажет про запрос роли с этими разделами просмотра: список отказов (пустой — разрешено).
const rightsOf = (views) => ({ admin: false, employee: true, role: 'lawyer', roleLabel: '', can: (s, k) => k === 'view' && views.has(s) })
const deniedFor = (views, { table, cols = '*', filterCols = [] }) => decideSections(MAP, rightsOf(views), {
  kind: 'table', name: table, method: 'GET', actions: ['select'], select: cols,
  params: new URLSearchParams(filterCols.map((c) => [c, 'eq.x'])), modes: MODES,
}).denied

const noServerDeps = fs.existsSync(path.join(SERVER, 'node_modules', '@aws-sdk')) ? false : 'нет зависимостей: npm ci --prefix server/osp-api'

describe('Окно контрагента: права окна совпадают с правилами шлюза', { skip: noServerDeps }, () => {
  // Любое сочетание разделов, от которых зависят запросы окна: что окно считает разрешённым, то шлюз и разрешает, и наоборот.
  const RELEVANT = ['contracts', 'counterparties', 'tenders', 'tenders_materials', 'dc_requests', 'doc_check_requests', 'reports', 'reports_full']
  const DC_FIELDS = 'id, request_number, ds_number, works_description, status, amount_before, amount_after, vor_amount_before, vor_amount_after, created_at, object_id, objects(name), contract_id, amendment_id'

  it('контакты, аффилированные, привязки договоров, договоры и заявки — как у шлюза; «Документы» — как у выдачи ссылки на файл', async () => {
    const { READ_RULES } = await import(path.join(SERVER, 'src', 'routes', 's3Presign.js'))
    assert.deepEqual(READ_RULES.counterparties, [['counterparties', 'view']], 'скачивание файла контрагента — право просмотра «Контрагентов»')
    // Шлюз пускает к s3_documents любого сотрудника, но строки файлов контрагента база Яндекса отдаёт только при «Контрагентах»:
    // от этого правила зависят вкладка «Документы» и значки СБ и ДО (без права сводка пуста и значки врут «нет документа»).
    // Правило — ветка 'counterparty' в правиле чтения s3_documents.portal_employee_all: берём последнее по имени определение ветки
    // среди migration/yandex/*.sql; миграции после него, меняющие это правило, обязаны пересобирать его из текущего текста базы.
    const migrations = fs.readdirSync(path.join(REPO, 'migration', 'yandex')).filter((f) => f.endsWith('.sql') && !f.endsWith('.check.sql')).sort()
    const text = (f) => fs.readFileSync(path.join(REPO, 'migration', 'yandex', f), 'utf8')
    const BRANCH = /WHEN 'counterparty' THEN ([^\n]*)/
    const definedIn = migrations.filter((f) => BRANCH.test(text(f)))
    assert.ok(definedIn.length >= 1, 'ветка правила чтения файлов контрагента найдена в миграциях')
    const lastDef = definedIn[definedIn.length - 1]
    const branchRules = [...BRANCH.exec(text(lastDef))[1].matchAll(/osp_can\('([a-z_]+)', '(view|edit)'\)/g)].map((m) => [m[1], m[2]])
    assert.deepEqual(branchRules, [['counterparties', 'view'], ['counterparties', 'edit']], `${lastDef}: правило для владельца-контрагента`)
    for (const f of migrations.filter((m) => m > lastDef && /ALTER POLICY portal_employee_all ON public\.s3_documents/.test(text(m)))) {
      assert.match(text(f), /regexp_replace\(v_qual/, `${f} переписывает правило s3_documents, но не из текущего текста — ветка контрагента могла пропасть`)
    }
    assert.equal(deniedFor(new Set(['contracts']), { table: 's3_documents', cols: 'owner_id, doc_category, created_at' }).length, 0, 'шлюз сам пускает любого сотрудника')
    for (let mask = 0; mask < 1 << RELEVANT.length; mask += 1) {
      const views = new Set(RELEVANT.filter((_, i) => mask & (1 << i)))
      const access = counterpartyInfoAccess((s) => views.has(s))
      const open = (table, cols) => deniedFor(views, { table, cols }).length === 0
      const label = `[${[...views].join(', ') || 'ничего'}]`
      assert.equal(access.contacts, open('counterparty_contacts'), `контакты ${label}`)
      assert.equal(access.affiliates, open('counterparty_relations'), `аффилированные ${label}`)
      assert.equal(access.manualLinks, open('counterparty_contract_links'), `привязки договоров ${label}`)
      assert.equal(access.contracts, open('contracts'), `договоры ${label}`)
      assert.equal(access.dcRequests, open('dc_requests', DC_FIELDS), `заявки на ДС ${label}`)
      assert.equal(access.documents, READ_RULES.counterparties.some(([s, k]) => rightsOf(views).can(s, k)), `документы ${label}`)
      // «Документы» и значки СБ и ДО открыты окну только там, где роль проходит и правило строк базы, и выдачу ссылки на файл.
      if (access.documents) {
        assert.ok(branchRules.some(([s, k]) => rightsOf(views).can(s, k)), `правило базы по файлам контрагента не пустило бы роль ${label}`)
        assert.ok(READ_RULES.counterparties.some(([s, k]) => rightsOf(views).can(s, k)), `выдача ссылки на файл не пустила бы роль ${label}`)
      }
      assert.equal(access.openInCounterparties, views.has('counterparties'), `кнопка ${label}`)
      // Отчёт Фокуса сервер отдаёт по праву просмотра «Контрагентов» (server/osp-api/src/routes/counterpartyFocus.js).
      assert.equal(access.focus, views.has('counterparties'), `вкладка «Контур.Фокус» ${label}`)
      // Запись контрагента читает каждый, кому открыты «Договоры».
      if (views.has('contracts')) assert.equal(open('counterparties'), true, `запись контрагента ${label}`)
    }
  })
})

const launch = browserLaunchOptions()
// «Подрядчик 01» — с НДС, примечанием, аффилированным «Подрядчик 02», договорами (два ДС, вторая сторона, привязанный вручную «Л-3»),
// контактом; файлы СБ и ДО — cpInfoDocs=1.
const BASE = 'cps=6&cpContacts=1&cpCard=1&items=20&latency=0&cpInfoDocs=1'
const roleQuery = (views) => `asRole=lawyer&noView=${ALL.filter((s) => !views.has(s)).join(',')}`
const EVERYTHING = new Set(ALL)
const CONTRACTS_ONLY = new Set(['contracts'])
const CLOSED_TABLES = ['counterparty_contacts', 'counterparty_relations', 'counterparty_contract_links', 'counterparty_audit_log']

// Контраст текста окна: цвет поверх слоёв фона предков (canvas разбирает и rgb, и color-mix).
const CONTRAST = () => {
  const cv = document.createElement('canvas')
  cv.width = 1
  cv.height = 1
  const ctx = cv.getContext('2d', { willReadFrequently: true })
  const rgba = (c) => {
    ctx.clearRect(0, 0, 1, 1)
    ctx.fillStyle = '#000'
    ctx.fillStyle = c
    ctx.fillRect(0, 0, 1, 1)
    const d = ctx.getImageData(0, 0, 1, 1).data
    return [d[0], d[1], d[2], d[3] / 255]
  }
  const over = (top, bottom) => [0, 1, 2].map((i) => top[i] * top[3] + bottom[i] * (1 - top[3])).concat(1)
  const lum = ([r, g, b]) => [r, g, b].map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 })
    .reduce((acc, v, i) => acc + v * [0.2126, 0.7152, 0.0722][i], 0)
  const bgOf = (el) => {
    const layers = []
    for (let n = el; n; n = n.parentElement) {
      layers.push(rgba(getComputedStyle(n).backgroundColor))
      if (layers[layers.length - 1][3] >= 1) break
    }
    return layers.reduceRight((acc, layer) => (acc ? over(layer, acc) : layer), null)
  }
  const dimmed = (el) => { for (let n = el; n; n = n.parentElement) if (Number(getComputedStyle(n).opacity) < 1) return true; return false }
  return (root) => {
    const out = []
    for (const el of root.querySelectorAll('*')) {
      const own = [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim()).map((n) => n.textContent.trim()).join(' ')
      if (!own || !el.getClientRects().length || dimmed(el)) continue
      const bg = bgOf(el)
      const fg = over(rgba(getComputedStyle(el).color), bg)
      const [hi, lo] = [lum(fg), lum(bg)].sort((a, b) => b - a)
      out.push({ text: own.slice(0, 40), cls: String(el.className).slice(0, 60), own: /\bcpim-/.test(String(el.className)), ratio: (hi + 0.05) / (lo + 0.05) })
    }
    return out
  }
}

describe('Окно контрагента: реестр договоров', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 900000 }, () => {
  let stand
  let browser
  let standUrl

  before(async () => {
    stand = await startStand(REPO)
    standUrl = stand.url.replace('index.html', 'counterparty-info-stand.html')
    browser = await chromium.launch({ ...launch, headless: true })
    // Прогрев: первая загрузка компилирует модули dev-сервером.
    const page = await browser.newPage()
    await page.goto(`${standUrl}?${BASE}&open=1`)
    await page.locator('.cpim-modal').waitFor({ timeout: 120000 })
    await page.close()
  })
  after(async () => {
    await browser?.close()
    await stand?.server.close()
  })

  // flags — переменные window до загрузки страницы (например, __fakeFileDelay и __fakeRemoteFiles: медленное скачивание).
  async function openStand(query, { viewport = { width: 1440, height: 900 }, url = standUrl, flags = null } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Europe/Moscow', viewport })
    const page = await context.newPage()
    if (flags) await page.addInitScript((f) => Object.assign(window, f), flags)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', (d) => d.accept())
    await page.goto(`${url}?${query}`)
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  // Щелчок по имени в строке-заглушке реестра → окно.
  async function openWindow(page) {
    await page.locator('#cpim-opener').click()
    await page.locator('.cpim-modal').waitFor({ timeout: 60000 })
    // Загрузка: сначала «Загрузка…», затем вкладка.
    await page.locator('.cpim-body .cpg, .cpim-body .cpim-note:not([role="status"])').first().waitFor({ timeout: 60000 })
  }
  const queriesOf = (page) => page.evaluate(() => window.__cpInfoQueries)
  const tabsOf = (page) => page.locator('.cpim-tab').allInnerTexts()
  const tableOf = (q) => q.table
  const treeLoaded = (page) => page.locator('.cpg-contracts-table, .cpg-object-cards, .cpg-contracts .cpg-muted').first().waitFor({ timeout: 60000 })

  it('роль с «Контрагентами»: шапка, вкладки, контакты, аффилированные, дерево договоров и привязанный вручную договор; без правки', async () => {
    const { page, errors, close } = await openStand(`${BASE}&${roleQuery(EVERYTHING)}`)
    try {
      await openWindow(page)
      await treeLoaded(page)
      const dialog = page.locator('.cpim-modal')
      assert.equal(await dialog.getAttribute('role'), 'dialog')
      assert.equal(await dialog.getAttribute('aria-modal'), 'true')
      const titleId = await dialog.getAttribute('aria-labelledby')
      assert.equal(await page.evaluate((id) => document.getElementById(id)?.textContent, titleId), 'Подрядчик 01', 'aria-labelledby — на название')
      assert.equal(await page.evaluate(() => document.querySelector('.cpim-overlay').parentElement === document.body), true, 'окно — в <body>')

      assert.equal(await page.locator('.cpim-inn').innerText(), 'ИНН 123456789012')
      assert.equal(await page.locator('.cpim-status').innerText(), 'Активный')
      const badges = page.locator('.cpim-meta .cp-doc-badge')
      assert.equal(await badges.count(), 2)
      assert.equal(await page.locator('.cpim-meta .cp-doc-badge.is-on').count(), 2)
      assert.deepEqual(await page.locator('.cpim-meta .cp-doc-badge-text').allInnerTexts(), ['05.11.2026', '02.12.2026'], 'даты СБ и ДО')

      assert.deepEqual(await tabsOf(page), ['Общая информация', 'Документы', 'Контур.Фокус'], 'без «Истории участия» и «Изменений»')
      assert.equal(await page.evaluate(() => window.__focusStats.requests.length), 0, 'до открытия вкладки отчёт не читается')
      assert.equal(await page.locator('.cpim-tab.is-active').innerText(), 'Общая информация')

      // «Общая информация»: реквизиты, контакты, аффилированные — только чтение.
      assert.equal(await page.locator('.cpg-contact-name').first().innerText().then((t) => t.includes('Сапаров Ержан Болатович')), true)
      assert.deepEqual(await page.locator('.cpg-affiliate-name').allInnerTexts(), ['Подрядчик 02'])
      assert.equal(await page.locator('.cpg-notes-text').innerText(), 'Работает только по предоплате')
      assert.equal(await page.locator('textarea, select.cpg-vat-select, input.cpg-search, .cpg-icon-btn, .cpg-attach-btn').count(), 0, 'ничего не правится и не добавляется')
      assert.equal(await page.getByText('Прикрепить договор').count(), 0)
      const tree = await page.locator('.cpg-contracts-table').innerText()
      for (const doc of ['П-15/26', 'ДС-1', 'ДС-2', 'Т-7', 'Л-3']) assert.ok(tree.includes(doc), `в дереве нет «${doc}»: ${tree}`)
      assert.ok(!tree.includes('ЧУЖОЙ-1'), 'чужой договор не попал в дерево')

      // «Открыть в «Контрагентах»» — ссылка на раздел с ?cp=.
      const link = page.locator('a.cpim-open-link')
      assert.equal(await link.innerText(), 'Открыть в «Контрагентах»')
      assert.equal(await link.getAttribute('href'), '/general/counterparties?cp=cp-1')
      await link.click()
      await page.locator('[data-testid="stand-location"]').waitFor()
      assert.equal(await page.locator('[data-testid="stand-location"]').innerText(), '/general/counterparties?cp=cp-1')

      // Все запросы окна разрешены шлюзу этой роли; в базу ничего не пишется.
      const queries = await queriesOf(page)
      assert.ok(queries.every((q) => q.op === 'select'), 'окно только читает')
      for (const q of queries) assert.deepEqual(deniedFor(EVERYTHING, q), [], `${q.table} (${q.cols})`)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Документы»: «Согласование СБ» и «Должная осмотрительность» только для чтения; значок в шапке открывает вкладку', async () => {
    const { page, errors, close } = await openStand(`${BASE}&${roleQuery(EVERYTHING)}`)
    try {
      await openWindow(page)
      await page.locator('.cpim-meta button.cp-doc-badge').first().click()
      assert.equal(await page.locator('.cpim-tab.is-active').innerText(), 'Документы')
      await page.locator('.cpim-doc-section .s3-doc-table').first().waitFor({ timeout: 60000 })
      assert.deepEqual(await page.locator('.cpim-doc-section .s3-doc-title').allInnerTexts().then((t) => t.map((x) => x.replace(/\s*\(\d+\)\s*$/, '').trim())),
        ['Согласование СБ', 'Должная осмотрительность'])
      // «Должная осмотрительность» — папками по дню загрузки (dateFolders): новая раскрыта, прежняя — по щелчку.
      let names = await page.locator('.s3-doc-name').allInnerTexts()
      for (const n of ['Согласование СБ.pdf', 'Устав.pdf']) assert.ok(names.some((x) => x.includes(n)), `нет файла «${n}»: ${names.join(' | ')}`)
      assert.ok(!names.some((x) => x.includes('Выписка ЕГРЮЛ.pdf')), 'прежняя папка свёрнута')
      await page.locator('.s3-doc-folder-head', { hasText: '19.11.2026' }).click()
      names = await page.locator('.s3-doc-name').allInnerTexts()
      assert.ok(names.some((x) => x.includes('Выписка ЕГРЮЛ.pdf')), `нет файла «Выписка ЕГРЮЛ.pdf»: ${names.join(' | ')}`)
      // Только чтение: ни загрузки, ни удаления, ни переименования; скачать и просмотреть можно.
      assert.equal(await page.locator('.cpim-doc-section .s3-doc-btn-primary, .cpim-doc-section .s3-doc-btn-secondary').filter({ hasText: /Загрузить|в папку/ }).count(), 0)
      assert.equal(await page.locator('.cpim-doc-section button[aria-label="Удалить"]').count(), 0)
      assert.ok(await page.locator('.cpim-doc-section button[aria-label="Скачать"]').count() >= 3)
      assert.ok(await page.locator('.cpim-doc-section button[aria-label="Просмотр"]').count() >= 3)
      assert.ok(await page.getByRole('button', { name: /Скачать всё/ }).count() >= 1, 'архив «Должной осмотрительности» остаётся')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('роль только с «Договорами»: без кнопки, вкладки «Документы», контактов, аффилированных и привязанных вручную; закрытых таблиц не запрашивает, ошибок нет', async () => {
    const { page, errors, close } = await openStand(`${BASE}&${roleQuery(CONTRACTS_ONLY)}`)
    try {
      await openWindow(page)
      await treeLoaded(page)
      assert.equal(await page.locator('a.cpim-open-link').count(), 0, 'кнопки «Открыть в «Контрагентах»» нет')
      assert.deepEqual(await tabsOf(page), ['Общая информация'], 'вкладок «Документы» и «Контур.Фокус» нет')
      assert.equal(await page.locator('.cpim-title').innerText(), 'Подрядчик 01')
      assert.equal(await page.locator('.cpg-field-value', { hasText: '123456789012' }).count(), 1, 'реквизиты на месте')
      assert.equal(await page.locator('.cpg-contacts, .cpg-contact').count(), 0, 'контактных лиц нет, хотя у записи они есть')
      assert.equal(await page.getByText('Аффилированные компании').count(), 0, 'блока аффилированных нет')
      assert.equal(await page.getByText('Подрядчик 02').count(), 0)
      const tree = await page.locator('.cpg-contracts-table').innerText()
      for (const doc of ['П-15/26', 'ДС-1', 'ДС-2', 'Т-7']) assert.ok(tree.includes(doc), `в дереве нет «${doc}»`)
      assert.ok(!tree.includes('Л-3'), 'договор, прикреплённый вручную, без права на привязки не виден')
      // Значков СБ и ДО нет вовсе: строки файлов контрагента база отдаёт только при «Контрагентах», пустая сводка показала бы
      // ложное «нет документа» (стенд документы у «Подрядчика 01» держит — у роли без права их всё равно не показываем).
      assert.equal(await page.locator('.cpim-meta .cp-doc-badge, .cpim-meta .cp-doc-badges').count(), 0, 'значков СБ и ДО нет, в том числе серых')
      assert.equal(await page.locator('.cpf').count(), 0)
      assert.equal(await page.evaluate(() => window.__focusStats.requests.length), 0, 'отчёт Фокуса роль без «Контрагентов» не запрашивает')

      const queries = await queriesOf(page)
      assert.deepEqual(queries.filter((q) => String(q.cols).replace(/\s/g, '') === 'id,name,inn'), [], 'названия всех контрагентов для «Юрлиц» не читаются')
      const tables = [...new Set(queries.map(tableOf))].sort()
      assert.deepEqual(tables, ['contract_counterparties', 'contracts', 'counterparties'], `запрошены: ${tables.join(', ')}`)
      for (const q of queries) {
        assert.ok(!CLOSED_TABLES.includes(q.table), `запрос закрытой таблицы ${q.table}`)
        assert.ok(!/counterparty_(contacts|relations|contract_links|audit_log)/.test(String(q.cols)), `встраивание закрытой таблицы: ${q.cols}`)
        assert.deepEqual(deniedFor(CONTRACTS_ONLY, q), [], `шлюз отказал бы: ${q.table} (${q.cols})`)
      }
      // Проверка проверяющего: запрос контактов шлюз этой роли отклоняет.
      assert.notDeepEqual(deniedFor(CONTRACTS_ONLY, { table: 'counterparty_relations' }), [])
      assert.notDeepEqual(deniedFor(CONTRACTS_ONLY, { table: 'counterparties', cols: '*, counterparty_contacts (id, full_name)' }), [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Тендеры» без «Контрагентов»: контакты есть, аффилированных, привязок и документов нет; «Заявки на ДС» без «Договоров» — заявки, без договоров', async () => {
    const tenders = new Set(['contracts', 'tenders'])
    const first = await openStand(`${BASE}&${roleQuery(tenders)}`)
    try {
      await openWindow(first.page)
      await treeLoaded(first.page)
      assert.equal(await first.page.locator('.cpg-contact-name').first().innerText().then((t) => t.includes('Сапаров Ержан Болатович')), true, 'контакты — по праву «Тендеров»')
      assert.equal(await first.page.getByText('Аффилированные компании').count(), 0)
      assert.deepEqual(await tabsOf(first.page), ['Общая информация'])
      assert.equal(await first.page.locator('a.cpim-open-link').count(), 0)
      assert.equal(await first.page.locator('.cpim-meta .cp-doc-badges').count(), 0, 'без «Контрагентов» значков СБ и ДО нет')
      const queries = await queriesOf(first.page)
      assert.ok(!queries.some((q) => ['counterparty_relations', 'counterparty_contract_links', 's3_documents'].includes(q.table)))
      for (const q of queries) assert.deepEqual(deniedFor(tenders, q), [], `${q.table} (${q.cols})`)
      assert.deepEqual(first.errors, [])
    } finally { await first.close() }

    const requests = new Set(['dc_requests'])
    const second = await openStand(`${BASE}&${roleQuery(requests)}`)
    try {
      await openWindow(second.page)
      await second.page.locator('.cpg-contracts .cpg-muted, .cpg-contracts-bar').first().waitFor({ timeout: 60000 })
      assert.equal(await second.page.locator('.cpg-contact-name').first().innerText().then((t) => t.includes('Сапаров Ержан Болатович')), true, 'контакты — по праву «Заявок на ДС»')
      assert.equal(await second.page.locator('.cpim-meta .cp-doc-badges').count(), 0)
      const queries = await queriesOf(second.page)
      assert.ok(!queries.some((q) => q.table === 's3_documents'), 'строки файлов контрагента без «Контрагентов» не запрашиваются')
      assert.ok(!queries.some((q) => q.table === 'contracts' && q.filterCols.includes('counterparty_id')), 'договоры по сторонам не читаются без «Договоров»')
      for (const q of queries) assert.deepEqual(deniedFor(requests, q), [], `${q.table} (${q.cols})`)
      assert.deepEqual(second.errors, [])
    } finally { await second.close() }
  })

  it('«Контур.Фокус»: только чтение; отчёт читается при открытии вкладки и забывается при смене контрагента и закрытии окна', async () => {
    const { page, errors, close } = await openStand(`${BASE}&${roleQuery(EVERYTHING)}&focusReady=cp-1,cp-2&focusCompany=cp-1`)
    const requests = () => page.evaluate(() => window.__focusStats.card().map((r) => ({ id: r.id, version: r.version })))
    const openFocus = async () => {
      await page.locator('.cpim-tab', { hasText: 'Контур.Фокус' }).click()
      await page.locator('.cpim-body .cpf[data-focus-state="ready"]').waitFor({ timeout: 60000 })
    }
    try {
      await openWindow(page)
      assert.deepEqual(await requests(), [])
      await openFocus()
      assert.equal(await page.locator('.cpim-tab.is-active').innerText(), 'Контур.Фокус')
      assert.deepEqual(await requests(), [{ id: 'cp-1', version: null }])
      // Ни загрузки файла, ни кнопки обновления — даже у роли с правом правки.
      assert.equal(await page.locator('.cpim-modal [data-action="company-update"], .cpim-modal input[type="file"]').count(), 0)
      assert.equal(await page.locator('.cpim-modal').getByText('Обновить из файла Фокуса').count(), 0)
      assert.match(await page.locator('.cpf-status').innerText(), /вымышленный отчёт cp-1/)
      await page.locator('.cpf-tabs [role="tab"]', { hasText: 'Связи' }).click()
      assert.match(await page.locator('.cpf-panel').innerText(), /Иванов Иван Иванович/)

      // Другой контрагент в том же окне: прежний отчёт забыт, после «Назад» читается заново — без версии.
      await page.locator('.cpim-tab', { hasText: 'Общая информация' }).click()
      await page.locator('.cpg-affiliate-name', { hasText: 'Подрядчик 02' }).click()
      await page.locator('.cpim-title', { hasText: 'Подрядчик 02' }).waitFor()
      await openFocus()
      assert.match(await page.locator('.cpf-status').innerText(), /вымышленный отчёт cp-2/)
      await page.locator('.cpim-back').click()
      await page.locator('.cpim-body .cpf[data-focus-state="ready"]').filter({ hasText: 'вымышленный отчёт cp-1' }).waitFor({ timeout: 60000 })
      assert.deepEqual(await requests(), [{ id: 'cp-1', version: null }, { id: 'cp-2', version: null }, { id: 'cp-1', version: null }])

      // Закрыли и открыли окно: отчёт прежнего открытия не переживает.
      await page.locator('.cpim-x').click()
      await page.locator('.cpim-modal').waitFor({ state: 'detached' })
      await openWindow(page)
      await openFocus()
      assert.deepEqual((await requests()).at(-1), { id: 'cp-1', version: null })
      assert.equal((await requests()).length, 4)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Контур.Фокус» в окне: стрелки ряда вкладок в круг Tab не входят — фокус из окна не уходит', async () => {
    const { page, errors, close } = await openStand(`${BASE}&${roleQuery(EVERYTHING)}&focusReady=cp-1&focusCompany=cp-1`)
    try {
      await openWindow(page)
      // Отчёт реестра без расширенных сведений: все разделы — вкладками с числом.
      await page.evaluate(() => {
        const sections = ['Проверки', 'Лизингополучатель', 'Лицензии', 'Товарные знаки', 'Сертификаты и декларации', 'Сайты', 'Смена региона', 'Учрежденные юрлица', 'Залогодатель']
        window.__focusFake.setReport('cp-1', window.__focusFake.report('cp-1', { company: { otherInfo: sections.map((name) => `${name} [2]`).join('\n') } }))
      })
      await page.locator('.cpim-tab', { hasText: 'Контур.Фокус' }).click()
      await page.locator('.cpim-body .cpf[data-focus-state="ready"]').waitFor({ timeout: 60000 })
      // «Реквизиты»: в панели ничего, что берёт фокус, — за выбранной вкладкой в окне только стрелка.
      await page.locator('.cpf-tabs [role="tab"]', { hasText: 'Реквизиты' }).click()
      assert.equal(await page.locator('.cpim-body .cpf-panel :is(a[href], button, input, select, [tabindex])').count(), 0)
      const where = () => page.evaluate(() => {
        const el = document.activeElement
        return { inside: !!el?.closest('.cpim-modal'), arrow: !!el?.closest('.cpf-tabs-move') }
      })
      const loop = async (arrow) => {
        await page.locator(arrow).waitFor()
        for (const key of ['Tab', 'Shift+Tab']) {
          await page.locator('.cpim-x').focus()
          for (let i = 0; i < 16; i += 1) {
            await page.keyboard.press(key)
            assert.deepEqual(await where(), { inside: true, arrow: false }, `${arrow} ${key} №${i + 1}`)
          }
        }
      }
      await loop('.cpim-body .cpf-tabs-move.is-right')
      // Последняя вкладка («Залоги»): видна левая стрелка, в панели — ссылка в Фокус.
      await page.locator('.cpf-tabs [aria-selected="true"]').focus()
      await page.keyboard.press('End')
      await loop('.cpim-body .cpf-tabs-move.is-left')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('телефон 360: «Контур.Фокус» в окне — все подвкладки без прокрутки окна вбок', async () => {
    const { page, errors, close } = await openStand(`${BASE}&${roleQuery(EVERYTHING)}&focusReady=cp-1&focusCompany=cp-1`, { viewport: { width: 360, height: 780 } })
    try {
      await openWindow(page)
      await page.locator('.cpim-tab', { hasText: 'Контур.Фокус' }).click()
      await page.locator('.cpim-body .cpf[data-focus-state="ready"]').waitFor({ timeout: 60000 })
      const titles = await page.locator('.cpf-tabs [role="tab"]').evaluateAll((nodes) => nodes.map((n) => n.firstChild.textContent.trim()))
      assert.ok(titles.length >= 6, titles.join(', '))
      for (const title of titles) {
        await page.locator('.cpf-tabs [role="tab"]', { hasText: title }).click()
        const fit = await page.evaluate(() => {
          const body = document.querySelector('.cpim-body')
          const wide = [...document.querySelectorAll('.cpim-body .cpf, .cpim-body .cpf *')]
            .filter((el) => ['cpf-tabs', 'cpf-table-wrap'].every((name) => !el.closest(`.${name}`) || el.classList.contains(name)))
            .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > 360.5 || r.left < -0.5) })
            .map((el) => `${el.tagName}.${String(el.className).slice(0, 40)}`)
          return { doc: document.documentElement.scrollWidth - window.innerWidth, body: body.scrollWidth - body.clientWidth, wide }
        })
        assert.deepEqual(fit, { doc: 0, body: 0, wide: [] }, title)
      }
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Юрлица» в окне: названия контрагентов читаются при открытии вкладки, запрос — в правах шлюза; «Найти» — ссылка на «Контрагентов»', async () => {
    const { page, errors, close } = await openStand(`${BASE}&${roleQuery(EVERYTHING)}&focusReady=cp-1&focusCompany=cp-1`)
    try {
      await openWindow(page)
      await page.evaluate(() => {
        const details = window.__focusFake.details({ foundedCompanies: [{ name: 'Подрядчик 02' }, { name: 'Нет такой компании' }], sources: { foundedCompanies: 'registry' } })
        window.__focusFake.setReport('cp-1', window.__focusFake.companyReport('cp-1', { details }))
      })
      const names = async () => (await queriesOf(page)).filter((q) => q.table === 'counterparties' && String(q.cols).replace(/\s/g, '') === 'id,name,inn')
      await page.locator('.cpim-tab', { hasText: 'Контур.Фокус' }).click()
      await page.locator('.cpim-body .cpf[data-focus-state="ready"]').waitFor({ timeout: 60000 })
      assert.deepEqual(await names(), [], 'до открытия «Юрлиц» список не читается')
      await page.locator('.cpf-tabs [role="tab"]', { hasText: 'Юрлица' }).click()
      const cells = page.locator('.cpf-grid td[data-label="В портале"]')
      await cells.filter({ hasText: 'Нет' }).waitFor()
      const [query, ...more] = await names()
      assert.equal(more.length, 0)
      assert.deepEqual(query.filterCols, ['deleted_at'])
      // Вкладку видят роли с «Контрагентами»: шлюз отдаёт им этот запрос.
      for (const views of [EVERYTHING, new Set(['counterparties']), new Set(['contracts', 'counterparties'])]) assert.deepEqual(deniedFor(views, query), [], [...views].join(', '))
      const link = cells.locator('a')
      assert.equal(await link.count(), 1)
      assert.equal(await link.getAttribute('href'), `/general/counterparties?q=${encodeURIComponent('Подрядчик 02')}`)
      await link.click()
      await page.locator('[data-testid="stand-location"]').waitFor()
      assert.equal(await page.locator('[data-testid="stand-location"]').innerText(), `/general/counterparties?q=${encodeURIComponent('Подрядчик 02')}`)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('аффилированная компания открывается в том же окне, «Назад» возвращает; статус, «в корзине» и несуществующий контрагент', async () => {
    const { page, errors, close } = await openStand(`${BASE}&${roleQuery(EVERYTHING)}&cpInfoStatus=blacklist`)
    try {
      await openWindow(page)
      assert.equal(await page.locator('.cpim-status').innerText(), 'Чёрный список')
      assert.equal(await page.locator('.cpim-back').count(), 0)
      // Карточку новой компании держим «в пути»: сразу после перехода в шапке и в фокусе уже её имя, а не имя прежней.
      await page.evaluate(() => {
        // Что стояло в названии в миг, когда оно получило фокус (так его прочтёт чтец экрана).
        window.__focusLog = []
        document.addEventListener('focusin', (e) => {
          if (e.target.classList?.contains('cpim-title')) window.__focusLog.push(e.target.textContent)
        })
        const gate = new Promise((resolve) => { window.__release = resolve })
        window.__cpInfoHold = ({ table, filters }) => (table === 'counterparties' && filters.some((f) => f.col === 'id' && f.val === 'cp-2') ? { wait: gate } : {})
      })
      await page.locator('.cpg-affiliate-name', { hasText: 'Подрядчик 02' }).click()
      await page.locator('.cpim-note[role="status"]').waitFor({ timeout: 5000 })
      assert.deepEqual(await page.evaluate(() => ({ title: document.querySelector('.cpim-title').textContent, active: document.activeElement?.textContent, activeIsTitle: document.activeElement?.classList.contains('cpim-title') })),
        { title: 'Подрядчик 02', active: 'Подрядчик 02', activeIsTitle: true }, 'пока карточка грузится: имя новой компании в шапке, фокус на нём')
      assert.deepEqual(await page.evaluate(() => window.__focusLog), ['Подрядчик 02'], 'название получило фокус уже с именем новой компании')
      assert.equal(await page.locator('.cpim-inn').innerText(), 'ИНН 123456789012')
      await page.evaluate(() => window.__release())
      await page.waitForFunction(() => document.querySelector('.cpim-title')?.textContent === 'Подрядчик 02')
      await page.waitForFunction(() => document.activeElement?.classList.contains('cpim-title'), null, { timeout: 5000 })
      assert.equal(await page.locator('.cpim-overlay').count(), 1, 'окно одно')
      assert.equal(await page.locator('.cpim-status').innerText(), 'Активный')
      assert.deepEqual(await page.locator('.cpg-affiliate-name').allInnerTexts(), ['Подрядчик 01'], 'группа видна с обеих сторон')
      await page.locator('.cpim-back').click()
      await page.waitForFunction(() => document.querySelector('.cpim-title')?.textContent === 'Подрядчик 01')
      await page.waitForFunction(() => document.activeElement?.classList.contains('cpim-title'), null, { timeout: 5000 })
      assert.deepEqual(await page.evaluate(() => window.__focusLog), ['Подрядчик 02', 'Подрядчик 01'], '«Назад»: фокус на названии с именем прежней компании')
      assert.equal(await page.locator('.cpim-back').count(), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }

    const gone = await openStand(`${BASE}&${roleQuery(EVERYTHING)}&cp=cp-404&open=1`)
    try {
      await gone.page.locator('.cpim-modal').waitFor({ timeout: 60000 })
      await gone.page.getByText('Контрагент не найден').waitFor({ timeout: 60000 })
      assert.deepEqual(await tabsOf(gone.page), ['Общая информация', 'Документы', 'Контур.Фокус'])
      assert.deepEqual(gone.errors, [])
    } finally { await gone.close() }
  })

  it('известная запись — название в шапке сразу, пока остальное грузится', async () => {
    const { page, errors, close } = await openStand(`cps=6&cpContacts=1&cpCard=1&items=20&latency=400&${roleQuery(EVERYTHING)}&preview=1`)
    try {
      await page.locator('#cpim-opener').click()
      await page.locator('.cpim-title', { hasText: 'Подрядчик 01' }).waitFor({ timeout: 60000 })
      assert.equal(await page.locator('.cpim-note[role="status"]').count(), 1, 'тело ещё грузится')
      assert.equal(await page.locator('.cpim-inn').innerText(), 'ИНН 123456789012')
      await page.locator('.cpim-body .cpg').waitFor({ timeout: 60000 })
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('Esc, крестик и подложка закрывают; фокус — в окно и обратно на имя; клики внутри не доходят до строки; Tab не выходит из окна', async () => {
    const { page, errors, close } = await openStand(`${BASE}&${roleQuery(EVERYTHING)}`)
    try {
      const opener = page.locator('#cpim-opener')
      const focusIn = () => page.evaluate(() => document.querySelector('.cpim-modal').contains(document.activeElement))

      await opener.focus()
      await opener.press('Enter')
      await page.locator('.cpim-modal').waitFor({ timeout: 60000 })
      await page.locator('.cpg').waitFor({ timeout: 60000 })
      await page.waitForFunction(() => document.activeElement?.classList.contains('cpim-title'))
      await treeLoaded(page)

      // Щелчок внутри окна: окно открыто, строка заглушки (по дереву React — предок окна) его не получила.
      await page.locator('.cpim-title').click()
      await page.locator('.cpg-field-label').first().click()
      assert.equal(await page.locator('.cpim-modal').count(), 1)
      assert.equal(await page.evaluate(() => window.__rowClicks), 0, 'щелчок внутри окна дошёл до строки реестра')

      // Tab по кругу внутри окна — и вперёд, и назад.
      for (let i = 0; i < 40; i += 1) {
        await page.keyboard.press('Tab')
        assert.equal(await focusIn(), true, `Tab ${i + 1}: фокус вышел из окна`)
      }
      for (let i = 0; i < 12; i += 1) {
        await page.keyboard.press('Shift+Tab')
        assert.equal(await focusIn(), true, `Shift+Tab ${i + 1}: фокус вышел из окна`)
      }

      await page.keyboard.press('Escape')
      await page.locator('.cpim-modal').waitFor({ state: 'detached' })
      await page.waitForFunction(() => document.activeElement?.id === 'cpim-opener')
      assert.equal(await page.evaluate(() => document.body.classList.contains('cpim-open')), false, 'прокрутка страницы за окном снова включена')

      // Крестик.
      await opener.click()
      await page.locator('.cpim-modal').waitFor()
      await page.locator('.cpim-x').click()
      await page.locator('.cpim-modal').waitFor({ state: 'detached' })
      await page.waitForFunction(() => document.activeElement?.id === 'cpim-opener')

      // Подложка: щелчок мимо окна закрывает и не задевает строку под ним; нажатие внутри и отпускание снаружи — не закрывает.
      await opener.click()
      await page.locator('.cpim-modal').waitFor()
      const box = await page.locator('.cpim-modal').boundingBox()
      await page.mouse.move(box.x + 40, box.y + 20)
      await page.mouse.down()
      await page.mouse.move(3, 3)
      await page.mouse.up()
      assert.equal(await page.locator('.cpim-modal').count(), 1, 'выделение текста, закончившееся над подложкой, окно не закрывает')
      await page.mouse.click(5, 5)
      await page.locator('.cpim-modal').waitFor({ state: 'detached' })
      await page.waitForFunction(() => document.activeElement?.id === 'cpim-opener')
      assert.equal(await page.evaluate(() => window.__rowClicks), 0, 'закрытие подложкой не задело строку реестра')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('чужое модальное окно поверх (как DpRequestAlert): Tab и Shift+Tab ходят по его кнопкам, Esc окно контрагента не закрывает', async () => {
    const { page, errors, close } = await openStand(`${BASE}&${roleQuery(EVERYTHING)}`)
    try {
      await openWindow(page)
      await page.evaluate(() => window.__openOther())
      await page.waitForFunction(() => document.activeElement?.id === 'other-a')
      const activeId = () => page.evaluate(() => document.activeElement?.id)
      for (const [keys, expected] of [['Tab', 'other-b'], ['Tab', 'other-a'], ['Shift+Tab', 'other-b'], ['Shift+Tab', 'other-a'], ['Tab', 'other-b']]) {
        await page.keyboard.press(keys)
        assert.equal(await activeId(), expected, `${keys}: фокус ушёл из чужого окна под подложку окна контрагента`)
      }
      await page.keyboard.press('Escape')
      await page.waitForTimeout(200)
      assert.equal(await page.locator('.cpim-modal').count(), 1, 'Esc в чужом окне закрыл окно контрагента')
      assert.equal(await activeId(), 'other-b')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('Esc в просмотре файла закрывает только просмотр, окно остаётся', async () => {
    const { page, errors, close } = await openStand(`${BASE}&${roleQuery(EVERYTHING)}`)
    try {
      await openWindow(page)
      await page.locator('.cpim-tab', { hasText: 'Документы' }).click()
      await page.locator('.cpim-doc-section button[aria-label="Просмотр"]').first().waitFor({ timeout: 60000 })
      await page.locator('.cpim-doc-section button[aria-label="Просмотр"]').first().click()
      await page.locator('.s3-doc-preview-overlay').waitFor({ timeout: 60000 })
      // Tab держится внутри просмотра: у просмотра круга нет, окно контрагента не выпускает фокус на страницу и в окно под ним.
      const inPreview = () => page.evaluate(() => Boolean(document.activeElement?.closest('.s3-doc-preview-overlay')))
      for (let i = 0; i < 20; i += 1) {
        await page.keyboard.press('Tab')
        assert.equal(await inPreview(), true, `Tab ${i + 1}: фокус вышел из просмотра файла`)
      }
      for (let i = 0; i < 6; i += 1) {
        await page.keyboard.press('Shift+Tab')
        assert.equal(await inPreview(), true, `Shift+Tab ${i + 1}: фокус вышел из просмотра файла`)
      }
      await page.keyboard.press('Escape')
      await page.locator('.s3-doc-preview-overlay').waitFor({ state: 'detached' })
      assert.equal(await page.locator('.cpim-modal').count(), 1, 'окно контрагента не закрылось вместе с просмотром')
      await page.keyboard.press('Escape')
      await page.locator('.cpim-modal').waitFor({ state: 'detached' })
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('под StrictMode: фокус остаётся в окне, после Esc и крестика — на имени; Tab с фокуса за окном возвращается в окно', async () => {
    const { page, errors, close } = await openStand(`${BASE}&${roleQuery(EVERYTHING)}&strict=1`)
    try {
      const opener = page.locator('#cpim-opener')
      const focusIn = () => page.evaluate(() => document.querySelector('.cpim-modal').contains(document.activeElement))
      await opener.focus()
      await opener.press('Enter')
      await page.locator('.cpim-modal').waitFor({ timeout: 60000 })
      await page.locator('.cpg').waitFor({ timeout: 60000 })
      // Двойной запуск эффекта не должен увести фокус за подложку (возврат на имя — только при настоящем закрытии).
      await page.waitForTimeout(300)
      assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('cpim-title')), true, 'фокус на названии окна')

      for (const keys of ['Tab', 'Shift+Tab']) {
        await page.evaluate(() => document.getElementById('cpim-opener').focus())
        assert.equal(await focusIn(), false)
        await page.keyboard.press(keys)
        assert.equal(await focusIn(), true, `${keys} с фокуса за окном возвращает фокус в окно`)
      }

      await page.keyboard.press('Escape')
      await page.locator('.cpim-modal').waitFor({ state: 'detached' })
      await page.waitForFunction(() => document.activeElement?.id === 'cpim-opener')
      await opener.click()
      await page.locator('.cpim-modal').waitFor()
      await page.locator('.cpim-x').click()
      await page.locator('.cpim-modal').waitFor({ state: 'detached' })
      await page.waitForFunction(() => document.activeElement?.id === 'cpim-opener')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('аффилированные: пока грузятся — «Загрузка…», а не «Не указаны»; сбой — «Не удалось загрузить» и «Повторить»', async () => {
    const slow = await openStand(`${BASE}&${roleQuery(EVERYTHING)}`)
    try {
      await slow.page.evaluate(() => {
        // Группа собирается обходом пар — запросов несколько; ждут все один и тот же замок.
        const gate = new Promise((resolve) => { window.__release = resolve })
        window.__cpInfoHold = ({ table }) => (table === 'counterparty_relations' ? { wait: gate } : {})
      })
      await slow.page.locator('#cpim-opener').click()
      const section = slow.page.locator('.cpg-section', { hasText: 'Аффилированные компании' })
      await section.getByText('Загрузка…').waitFor({ timeout: 60000 })
      assert.equal(await section.getByText('Не указаны').count(), 0, 'пока группа грузится, «Не указаны» не пишем')
      await slow.page.evaluate(() => window.__release())
      await section.locator('.cpg-affiliate-name', { hasText: 'Подрядчик 02' }).waitFor({ timeout: 60000 })
      assert.equal(await section.getByText('Загрузка…').count(), 0)
      assert.deepEqual(slow.errors, [])
    } finally { await slow.close() }

    const broken = await openStand(`${BASE}&${roleQuery(EVERYTHING)}`)
    try {
      await broken.page.evaluate(() => { window.__fakeErrors = { counterparty_relations: { code: '500', message: 'сбой базы' } } })
      await broken.page.locator('#cpim-opener').click()
      const section = broken.page.locator('.cpg-section', { hasText: 'Аффилированные компании' })
      await section.getByText('Не удалось загрузить аффилированные компании').waitFor({ timeout: 60000 })
      assert.equal(await section.getByText('Не указаны').count(), 0, 'сбой — не «Не указаны»')
      await broken.page.evaluate(() => { delete window.__fakeErrors.counterparty_relations })
      await section.getByRole('button', { name: 'Повторить' }).click()
      await section.locator('.cpg-affiliate-name', { hasText: 'Подрядчик 02' }).waitFor({ timeout: 60000 })
      assert.equal(await section.getByText('Не удалось загрузить').count(), 0)
      assert.deepEqual(broken.errors, [], 'сбой — предупреждение в консоли, не ошибка')
    } finally { await broken.close() }
  })

  it('плашка скачивания — над окном, «Отменить» не закрывает окно; просмотр файла — над окном; и на компьютере, и на телефоне', async () => {
    for (const [where, viewport] of [['компьютер', { width: 1440, height: 900 }], ['телефон 390', { width: 390, height: 844 }]]) {
      const { page, errors, close } = await openStand(`${BASE}&${roleQuery(EVERYTHING)}`, { viewport, flags: { __fakeRemoteFiles: true, __fakeFileDelay: 6000 } })
      try {
        await openWindow(page)
        await page.locator('.cpim-tab', { hasText: 'Документы' }).click()
        await page.locator('.cpim-doc-section button[aria-label="Скачать"]').first().waitFor({ timeout: 60000 })
        // Предки точки в центре элемента: что в этой точке видно сверху.
        const topAt = (selector) => page.evaluate((sel) => {
          const r = document.querySelector(sel).getBoundingClientRect()
          const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
          return { found: Boolean(el), inside: Boolean(el?.closest(sel)), top: el ? `${el.tagName}.${String(el.className).slice(0, 40)}` : null }
        }, selector)

        await page.locator('.cpim-doc-section button[aria-label="Скачать"]').first().click()
        await page.locator('.fdl-toast').waitFor({ timeout: 10000 })
        const toast = await topAt('.fdl-toast')
        assert.equal(toast.inside, true, `${where}: плашка скачивания закрыта окном контрагента (сверху ${toast.top})`)
        await page.locator('.fdl-toast button').first().click({ timeout: 5000 })
        await page.locator('.fdl-toast').waitFor({ state: 'detached', timeout: 5000 })
        assert.equal(await page.locator('.cpim-modal').count(), 1, `${where}: «Отменить» на плашке закрыло окно`)

        // Просмотр файла лежит внутри окна и остаётся над ним (в точке центра просмотра — сам просмотр).
        await page.locator('.cpim-doc-section button[aria-label="Просмотр"]').first().click()
        await page.locator('.s3-doc-preview-overlay').waitFor({ timeout: 60000 })
        const preview = await topAt('.s3-doc-preview')
        assert.equal(preview.inside, true, `${where}: просмотр файла закрыт окном контрагента (сверху ${preview.top})`)
        assert.equal(await page.evaluate(() => {
          const overlay = document.querySelector('.s3-doc-preview-overlay')
          const el = document.elementFromPoint(4, 4)
          return Boolean(el && (el === overlay || overlay.contains(el)))
        }), true, `${where}: подложка просмотра не над окном контрагента`)
        assert.deepEqual(errors, [])
      } finally { await close() }
    }
  })

  it('телефон 390: окно на весь экран, без прокрутки вбок; договоры карточками; обе вкладки; кнопка раздела видна', async () => {
    const { page, errors, close } = await openStand(`${BASE}&${roleQuery(EVERYTHING)}`, { viewport: { width: 390, height: 844 } })
    try {
      await openWindow(page)
      await page.locator('.cpg-object-cards').waitFor({ timeout: 60000 })
      const check = async (where) => {
        const m = await page.evaluate(() => {
          const modal = document.querySelector('.cpim-modal').getBoundingClientRect()
          const body = document.querySelector('.cpim-body')
          const head = document.querySelector('.cpim-head')
          const link = document.querySelector('a.cpim-open-link')?.getBoundingClientRect()
          const x = document.querySelector('.cpim-x').getBoundingClientRect()
          const wide = [...document.querySelectorAll('.cpim-modal *')].filter((el) => {
            if (el.closest('.cpim-tabs')) return false
            const r = el.getBoundingClientRect()
            return r.width > 0 && r.right > 390.5
          }).map((el) => `${el.tagName}.${String(el.className).slice(0, 40)}`)
          return {
            modal: { x: modal.x, y: modal.y, w: modal.width, h: modal.height },
            docW: document.documentElement.scrollWidth,
            bodyScrollW: body.scrollWidth,
            bodyClientW: body.clientWidth,
            headFits: head.scrollWidth <= head.clientWidth + 1,
            link: link && { x: link.x, right: link.right, h: link.height },
            xBox: { x: x.x, right: x.right, w: x.width, h: x.height },
            wide,
          }
        })
        assert.deepEqual(m.modal, { x: 0, y: 0, w: 390, h: 844 }, `${where}: окно не на весь экран`)
        assert.ok(m.docW <= 390, `${where}: страница шире экрана (${m.docW})`)
        assert.ok(m.bodyScrollW <= m.bodyClientW + 1, `${where}: прокрутка вбок внутри окна (${m.bodyScrollW} > ${m.bodyClientW})`)
        assert.ok(m.headFits, `${where}: шапка шире окна`)
        assert.ok(m.link && m.link.x >= 0 && m.link.right <= 390 && m.link.h >= 40, `${where}: кнопка раздела: ${JSON.stringify(m.link)}`)
        assert.ok(m.xBox.right <= 390 && m.xBox.w >= 40 && m.xBox.h >= 40, `${where}: крестик: ${JSON.stringify(m.xBox)}`)
        assert.deepEqual(m.wide, [], `${where}: элементы за правым краем`)
      }
      await check('общая информация')
      assert.equal(await page.locator('table.cpg-contracts-table').count(), 0, 'на телефоне договоры карточками')
      await page.locator('.cpim-tab', { hasText: 'Документы' }).click()
      await page.locator('.cpim-doc-section .s3-doc-table').first().waitFor({ timeout: 60000 })
      await check('документы')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('светлая и тёмная тема: текст шапки не слабее 4,5:1, остальной — не слабее 3:1', async () => {
    const { page, errors, close } = await openStand(`${BASE}&${roleQuery(EVERYTHING)}&cpInfoStatus=inactive&focusReady=cp-1&focusCompany=cp-1`)
    try {
      await openWindow(page)
      await treeLoaded(page)
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        for (const tab of ['Общая информация', 'Документы', 'Контур.Фокус']) {
          await page.locator('.cpim-tab', { hasText: tab }).click()
          if (tab === 'Документы') await page.locator('.cpim-doc-section .s3-doc-table').first().waitFor({ timeout: 60000 })
          if (tab === 'Контур.Фокус') await page.locator('.cpim-body .cpf[data-focus-state="ready"]').waitFor({ timeout: 60000 })
          const rows = await page.evaluate(`(${CONTRAST.toString()})()(document.querySelector('.cpim-modal'))`)
          assert.ok(rows.length > 8, `${theme}/${tab}: найдено текстов ${rows.length}`)
          const weak = rows.filter((r) => r.ratio < (r.own ? 4.5 : 3))
          assert.deepEqual(weak.map((r) => `${r.text} [${r.cls}] ${r.ratio.toFixed(2)}`), [], `${theme}/${tab}: нечитаемые сочетания`)
        }
      }
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})

describe('Страница «Контрагенты»: прямая ссылка ?cp=<id>', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
  let stand
  let browser

  before(async () => {
    stand = await startStand(REPO)
    browser = await chromium.launch({ ...launch, headless: true })
    const page = await browser.newPage()
    await page.goto(`${stand.url}?route=/general/counterparties&cps=6&cpContacts=1&items=20&latency=0`)
    await page.locator('table.compact-table tbody tr.table-row').first().waitFor({ timeout: 120000 })
    await page.close()
  })
  after(async () => {
    await browser?.close()
    await stand?.server.close()
  })

  async function openRoute(route, extra = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', (d) => d.accept())
    const query = new URLSearchParams({ route, cps: '6', cpContacts: '1', cpCard: '1', items: '20', latency: '0', ...extra })
    await page.goto(`${stand.url}?${query}`)
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  const location = (page) => page.evaluate(() => window.__location)

  it('открывает карточку контрагента и убирает параметр из адреса без новой записи в истории; чужие параметры остаются', async () => {
    const { page, errors, close } = await openRoute('/general/counterparties?cp=cp-2&x=1')
    try {
      await page.locator('.cp-detail-modal').waitFor({ timeout: 60000 })
      assert.equal(await page.locator('.cp-detail-title h3').innerText(), 'Подрядчик 02')
      assert.match(await page.locator('.cp-detail-tab.active').innerText(), /Общая информация/)
      await page.waitForFunction(() => window.__location?.search === '?x=1')
      assert.equal(await page.evaluate(() => window.__historyIdx), 0, 'параметр заменён, а не добавлен записью истории')
      assert.equal((await location(page)).pathname, '/general/counterparties')
      // Карточка — та же, что по щелчку в списке: редактирование и документы на месте, «История участия» — тоже. Вкладка «Контур.Фокус» пришла из main.
      assert.deepEqual(await page.locator('.cp-detail-tab').allInnerTexts().then((t) => t.map((x) => x.replace(/\s*\(\d+\)$/, ''))), ['Общая информация', 'Документы', 'История участия', 'Изменения', 'Контур.Фокус'])
      assert.equal(await page.locator('.cp-detail-edit').count(), 1)
      await page.locator('.cp-detail-modal .modal-close').click()
      await page.locator('.cp-detail-modal').waitFor({ state: 'detached' })
      assert.equal((await location(page)).search, '?x=1', 'закрытая карточка параметр не возвращает')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('неизвестный id — тихо остаётся список, параметр убран, ошибок нет', async () => {
    const { page, errors, close } = await openRoute('/general/counterparties?cp=cp-404')
    try {
      await page.locator('table.compact-table tbody tr.table-row').first().waitFor({ timeout: 60000 })
      await page.waitForFunction(() => window.__location?.search === '')
      assert.equal(await page.locator('.cp-detail-modal').count(), 0)
      assert.equal(await page.locator('table.compact-table tbody tr.table-row').count(), 5, 'активные: шестой контрагент в чёрном списке — на своей вкладке')
      assert.equal(await page.evaluate(() => window.__historyIdx), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('удалённый контрагент — тоже список без карточки', async () => {
    const { page, errors, close } = await openRoute('/general/counterparties?cp=cp-8', { cpFilters: '1', cps: '8' })
    try {
      await page.locator('table.compact-table tbody tr.table-row').first().waitFor({ timeout: 60000 })
      await page.waitForFunction(() => window.__location?.search === '')
      assert.equal(await page.locator('.cp-detail-modal').count(), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  // ?q=<текст> — кнопка «Найти» у учреждённого юрлица на вкладке «Контур.Фокуса».
  const ROWS = 'table.compact-table tbody tr.table-row'
  const searchBox = (page) => page.locator('.search-container input')
  const activeTab = async (page) => (await page.locator('.cp-tab.active').innerText()).replace(/\s*\d+$/, '')
  const rowNames = async (page) => (await page.locator(`${ROWS} .company-name`).allInnerTexts()).map((n) => n.trim())
  // Список фильтруется по отложенному значению поиска — число в шапке и строк догоняет поле ввода.
  const listOf = (page, count) => page.waitForFunction(({ sel, n }) => document.querySelector('.counter-badge')?.innerText === String(n)
    && document.querySelectorAll(sel).length === n, { sel: ROWS, n: count }, { timeout: 30000 })
  const byQuery = (q) => `/general/counterparties?q=${encodeURIComponent(q)}`
  // Переход к ?q= на уже открытой странице (ссылка в карточке) → номер записи истории после перехода: замена параметра его не меняет.
  async function goQuery(page, q) {
    const before = await page.evaluate(() => window.__historyIdx)
    await page.evaluate((to) => window.__navigate(to), byQuery(q))
    await page.waitForFunction(() => window.__location?.search === '')
    assert.equal(await page.evaluate(() => window.__historyIdx), before + 1, 'запись — только от самого перехода, параметр убран заменой')
  }

  it('?q= — текст в поиске без пробелов по краям, параметр убран без новой записи истории, чужие остаются', async () => {
    const { page, errors, close } = await openRoute(`${byQuery('  Подрядчик 02 ')}&x=1`)
    try {
      await page.locator(ROWS).first().waitFor({ timeout: 60000 })
      await page.waitForFunction(() => window.__location?.search === '?x=1')
      assert.equal(await searchBox(page).inputValue(), 'Подрядчик 02')
      await listOf(page, 1)
      assert.deepEqual(await rowNames(page), ['Подрядчик 02'])
      assert.equal(await activeTab(page), 'Активные')
      assert.equal(await page.locator('.cp-detail-modal').count(), 0, 'карточка не открывается — компанию выбирает человек')
      assert.equal(await page.evaluate(() => window.__historyIdx), 0)
      assert.equal((await location(page)).pathname, '/general/counterparties')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('cp вместе с q — действует cp: карточка открыта, поиск пуст, убраны оба', async () => {
    const { page, errors, close } = await openRoute(`/general/counterparties?q=${encodeURIComponent('Подрядчик 01')}&cp=cp-2&x=1`)
    try {
      await page.locator('.cp-detail-modal').waitFor({ timeout: 60000 })
      assert.equal(await page.locator('.cp-detail-title h3').innerText(), 'Подрядчик 02')
      await page.waitForFunction(() => window.__location?.search === '?x=1')
      assert.equal(await searchBox(page).inputValue(), '')
      assert.equal(await page.evaluate(() => window.__historyIdx), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('открытая страница: вкладка лучшего совпадения среди всех неудалённых, нет совпадения — «Активные»', async () => {
    // Данные правятся до того, как страница контрагентов прочитает список: стенд открыт на пустом адресе.
    const { page, errors, close } = await openRoute('/stand/empty', { cps: '8', cpFilters: '1' })
    try {
      await page.waitForFunction(() => window.__navigate && window.__fakeDb)
      await page.evaluate(() => {
        const cps = window.__fakeDb.counterparties
        cps[0].name = 'Вектор Плюс Монтаж' // действующий: название только начинается с запроса
        cps[6].name = 'ООО «Вектор»' // чёрный список: название целиком
        cps[6].inn = '7700000077'
        cps[7].name = 'Гранит' // удалён
      })
      await goQuery(page, 'Вектор')
      await listOf(page, 1)
      assert.equal(await activeTab(page), 'Чёрный список', 'слабое совпадение в «Активных» не закрывает компанию из чёрного списка')
      assert.deepEqual(await rowNames(page), ['ООО «Вектор»'])
      assert.equal(await searchBox(page).inputValue(), 'Вектор')

      // Совпадения нет — «Активные» (не прежняя вкладка), текст в поиске.
      await goQuery(page, 'Нет такой компании')
      await listOf(page, 0)
      assert.equal(await activeTab(page), 'Активные')
      assert.equal(await searchBox(page).inputValue(), 'Нет такой компании')
      assert.match(await page.locator('.empty-title:visible').innerText(), /Ничего не найдено/)

      // По ИНН — тоже в чёрном списке.
      await goQuery(page, '7700000077')
      await listOf(page, 1)
      assert.equal(await activeTab(page), 'Чёрный список')

      // Удалённые в расчёт не входят.
      await goQuery(page, 'Гранит')
      await listOf(page, 0)
      assert.equal(await activeTab(page), 'Активные')
      assert.equal(await searchBox(page).inputValue(), 'Гранит')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('?q=<ИНН>: вкладку решает контрагент с этим ИНН, а не чужое упоминание его в примечаниях', async () => {
    const { page, errors, close } = await openRoute('/stand/empty', { cps: '8', cpFilters: '1' })
    try {
      await page.waitForFunction(() => window.__navigate && window.__fakeDb)
      await page.evaluate(() => {
        const cps = window.__fakeDb.counterparties
        cps[3].notes = 'Прежний подрядчик: ИНН 7700000077' // действующий
        cps[3].counterparty_number = 1 // и раньше по «№»: при равном совпадении первым был бы он
        cps[6].inn = '7700000077' // чёрный список
      })
      await goQuery(page, '7700000077')
      await listOf(page, 1)
      assert.equal(await activeTab(page), 'Чёрный список')
      assert.deepEqual(await rowNames(page), ['Подрядчик 07'])
      assert.equal(await searchBox(page).inputValue(), '7700000077')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('?q= на открытой странице: сбрасывает фильтры, уводит с «Видов работ», закрывает карточку; пустой q ничего не меняет', async () => {
    const { page, errors, close } = await openRoute('/general/counterparties', { cps: '8', cpFilters: '1' })
    try {
      await page.locator(ROWS).first().waitFor({ timeout: 60000 })
      const contractFilter = page.locator('button', { hasText: 'С договором' })
      await contractFilter.and(page.locator(':enabled')).click()
      await searchBox(page).fill('Подрядчик 04')
      await listOf(page, 1)
      await page.locator('.cp-tab-worktypes').click()
      await page.locator('.work-types-directory').waitFor()

      // Без сброса фильтра «С договором» компания без договора не нашлась бы.
      await goQuery(page, 'Подрядчик 05')
      await listOf(page, 1)
      assert.deepEqual(await rowNames(page), ['Подрядчик 05'])
      assert.equal(await activeTab(page), 'Активные')
      assert.equal(await contractFilter.getAttribute('aria-pressed'), 'false')

      await page.locator(`${ROWS} .company-name`).click()
      await page.locator('.cp-detail-modal').waitFor()
      await goQuery(page, '  ')
      assert.equal(await page.locator('.cp-detail-modal').count(), 1, 'пустой q только убирается из адреса')
      assert.equal(await searchBox(page).inputValue(), 'Подрядчик 05')

      await goQuery(page, 'Подрядчик 02')
      await page.locator('.cp-detail-modal').waitFor({ state: 'detached' })
      await listOf(page, 1)
      assert.deepEqual(await rowNames(page), ['Подрядчик 02'])
      assert.equal(await page.evaluate(() => document.body.classList.contains('modal-open')), false)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('без параметра ничего не открывается; обычный щелчок по строке работает как раньше', async () => {
    const { page, errors, close } = await openRoute('/general/counterparties')
    try {
      const row = page.locator('table.compact-table tbody tr.table-row', { hasText: 'Подрядчик 01' })
      await row.waitFor({ timeout: 60000 })
      assert.equal(await page.locator('.cp-detail-modal').count(), 0)
      await row.locator('.company-name').click()
      await page.locator('.cp-detail-modal').waitFor()
      assert.equal((await location(page)).search, '')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
