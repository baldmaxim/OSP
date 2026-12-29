// Раздел «Договоры» кабинета подрядчика в браузере (стенд tests/tender/ui/cabinet.html, договоры — cabinet-contracts-seed.js):
//   • доступ: настоящий подрядчик, учётка с регистрации на сайте (свой вход и просмотр от её имени) и сотрудник вне просмотра не
//     видят пункта, не открывают раздел по ссылке, не делают его запросов и не грузят его код; администратор в просмотре — видит;
//   • чтение с памятью (model/data.js, стенд ?page=contracts-data): состав договоров и ПДЦ, файлы, один запрос на всех, ПСДЦ не
//     больше чем по три, ошибка и «Повторить», ответ прежней организации в новый просмотр не попадает;
//   • черновики актов и заявок: стираются при конце просмотра (настоящий RoleContext) и при смене организации (страница кабинета).
// Правила без браузера — tests/admin/role-preview.test.mjs и tests/contracts/contractor-contracts-store.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import { markTourSeen } from './lib/tour-seen.mjs'
import { toKopecks } from '../../src/pages/contractor-contracts/model/money.js'

const launch = browserLaunchOptions()

describe('Раздел «Договоры»: доступ и чтение', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  async function open(query = '', { init = null } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width: 1500, height: 950 } })
    await markTourSeen(context)
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()) })
    // Загруженные модули видны в performance, а его буфер по умолчанию — 250 записей: стенд грузит почти столько же без раздела.
    await page.addInitScript(() => performance.setResourceTimingBufferSize(10000))
    if (init) await page.addInitScript(init)
    await page.goto(`${stand.url.replace('index.html', 'cabinet.html')}?latency=0${query}`)
    return { page, errors, close: () => context.close().catch(() => {}) }
  }

  // ── Доступ ────────────────────────────────────────────────────────────────
  const route = (path) => `&route=${encodeURIComponent(path)}`
  const DIRECT = ['/contractor', '/contractor?tab=contracts', '/contractor?tab=contracts&contract=c-mono', '/contractor?tab=contracts&object=co-1', '/contractor/negotiations']
  const menu = (page) => page.locator('aside.sidebar nav.sidebar-nav')
  const menuLabels = (page) => menu(page).locator('.nav-label').allTextContents()
  const current = (page) => menu(page).locator('a[aria-current="page"] .nav-label').allTextContents()
  const heading = (page) => page.getByRole('heading', { name: 'Договоры', exact: true })
  // Реестр договоров оформлен теми же стилями, что список тендеров, — отличает его класс раздела.
  const tenders = (page) => page.locator('table.tenders-registry:not(.ccn-grid)')
  // Запросы раздела: таблицы договоров и функции ПСДЦ.
  const sectionRequests = (page) => page.evaluate(() => window.__supabaseStats.requests.map((r) => r.table)
    .filter((t) => t === 'contracts' || t === 'contract_counterparties' || t.startsWith('rpc:psdc_')))
  const sectionCode = (page) => page.evaluate(() => performance.getEntriesByType('resource').map((r) => r.name)
    .filter((name) => /\/pages\/contractor-contracts\/|\/services\/contractorContracts\./.test(name)))

  // Подрядчик на этом адресе: тендеры, «Тендеры» подсвечены, ни пункта, ни раздела, ни его запросов и кода.
  async function assertNoSection(query) {
    const { page, errors, close } = await open(query)
    try {
      await tenders(page).waitFor({ timeout: 120000 })
      await page.waitForLoadState('networkidle')
      assert.deepEqual(await menuLabels(page), ['Тендеры'], query)
      assert.deepEqual(await current(page), ['Тендеры'], query)
      assert.equal(await heading(page).count(), 0, query)
      assert.deepEqual(await sectionRequests(page), [], query)
      assert.deepEqual(await sectionCode(page), [], query)
      assert.deepEqual(errors, [], query)
    } finally {
      await close()
    }
  }

  it('настоящий подрядчик: пункта нет, прямые ссылки открывают «Тендеры», раздел не читается и не загружается', async () => {
    for (const path of DIRECT) await assertNoSection(route(path))
  })

  it('учётка с регистрации на сайте: то же самое — и у неё самой, и в просмотре от её имени', async () => {
    for (const path of DIRECT) {
      await assertNoSection(`&selfReg=1${route(path)}`)
      await assertNoSection(`&preview=1&accounts=1&account=acc-alpha-site${route(path)}`)
    }
  })

  it('просмотр без признака (начат до раздела): страница судит по прочитанной учётке — раздела и запросов нет', async () => {
    const { page, errors, close } = await open(`&preview=1&accounts=1&account=acc-alpha-site&oldPreview=1${route('/contractor?tab=contracts')}`)
    try {
      await tenders(page).waitFor({ timeout: 120000 })
      await page.waitForLoadState('networkidle')
      assert.equal(await heading(page).count(), 0)
      assert.deepEqual(await sectionRequests(page), [])
      assert.deepEqual(await sectionCode(page), [])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('сотрудник вне просмотра: ни пункта, ни раздела, ни запросов', async () => {
    for (const path of DIRECT) {
      const { page, errors, close } = await open(`&employee=1${route(path)}`)
      try {
        await menu(page).waitFor({ timeout: 120000 })
        await page.waitForLoadState('networkidle')
        assert.deepEqual(await menuLabels(page), ['Тендеры'], path)
        assert.equal(await heading(page).count(), 0, path)
        assert.deepEqual(await sectionRequests(page), [], path)
        assert.deepEqual(await sectionCode(page), [], path)
        assert.deepEqual(errors, [], path)
      } finally {
        await close()
      }
    }
  })

  it('администратор в просмотре: пункт второй, раздел открывается и читает договоры; «Тендеры» и обратно', async () => {
    const { page, errors, close } = await open('&preview=1&accounts=1&account=acc-alpha-dept')
    try {
      await tenders(page).waitFor({ timeout: 120000 })
      assert.deepEqual(await menuLabels(page), ['Тендеры', 'Договоры'])
      assert.deepEqual(await current(page), ['Тендеры'])
      assert.deepEqual(await sectionRequests(page), [], 'пока раздел не открыт, его запросов нет')
      assert.deepEqual(await sectionCode(page), [])

      await menu(page).getByRole('link', { name: 'Договоры' }).click()
      await heading(page).waitFor({ timeout: 60000 })
      await page.locator('.ccn-registry[data-status="ready"]').waitFor()
      assert.deepEqual(await current(page), ['Договоры'])
      assert.equal(await tenders(page).count(), 0)
      assert.ok((await sectionRequests(page)).includes('contract_counterparties'))
      assert.ok((await sectionCode(page)).length > 0)

      await menu(page).getByRole('link', { name: 'Тендеры' }).click()
      await tenders(page).waitFor()
      assert.deepEqual(await current(page), ['Тендеры'])
      assert.equal(await heading(page).count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('прежний адрес /contractor/negotiations и выбор по организации: раздел открывается', async () => {
    const { page, errors, close } = await open(`&preview=1${route('/contractor/negotiations')}`)
    try {
      await heading(page).waitFor({ timeout: 120000 })
      assert.deepEqual(await current(page), ['Договоры'])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('раздел не ждёт список тендеров и не падает вместе с ним', async () => {
    const failed = await open(`&preview=1${route('/contractor?tab=contracts')}`, {
      init: () => { window.__fakeErrors = { tender_counterparties: { code: 'XX000', message: 'сбой списка тендеров' } } },
    })
    try {
      await failed.page.locator('.ccn-registry[data-status="ready"]').waitFor({ timeout: 120000 })
      // Список тендеров действительно не прочитался.
      await menu(failed.page).getByRole('link', { name: 'Тендеры' }).click()
      await failed.page.locator('.cab-state-error', { hasText: 'сбой списка тендеров' }).waitFor()
    } finally {
      await failed.close()
    }
    const hanging = await open(`&preview=1${route('/contractor?tab=contracts')}`, {
      init: () => { window.__fakeHold = ({ table }) => (table === 'tender_counterparties' ? { wait: new Promise(() => {}) } : null) },
    })
    try {
      await hanging.page.locator('.ccn-registry[data-status="ready"]').waitFor({ timeout: 120000 })
      assert.deepEqual(hanging.errors, [])
    } finally {
      await hanging.close()
    }
  })

  it('пока учётка просмотра читается — обычная загрузка; раздел запрашивается только после неё', async () => {
    const { page, errors, close } = await open(`&preview=1&accounts=1&account=acc-alpha-dept${route('/contractor?tab=contracts')}`, {
      init: () => {
        const wait = new Promise((resolve) => { window.__release = resolve })
        window.__fakeHold = ({ table }) => (table === 'user_roles' ? { wait } : null)
      },
    })
    try {
      await page.getByText('Загружаем записи…').waitFor({ timeout: 120000 })
      await page.waitForLoadState('networkidle')
      assert.equal(await heading(page).count(), 0)
      assert.deepEqual(await sectionRequests(page), [])
      await page.evaluate(() => window.__release())
      await heading(page).waitFor({ timeout: 60000 })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('выбранную учётку прочитать не удалось — только сообщение, раздела и его запросов нет', async () => {
    const { page, close } = await open(`&preview=1&accounts=1&account=acc-gone${route('/contractor?tab=contracts')}`)
    try {
      await page.locator('.cab-state-error', { hasText: 'Откройте просмотр заново' }).waitFor({ timeout: 120000 })
      await page.waitForLoadState('networkidle')
      assert.equal(await heading(page).count(), 0)
      assert.deepEqual(await sectionRequests(page), [])
    } finally {
      await close()
    }
  })

  // ── Конец просмотра и смена организации ──────────────────────────────────

  const source = (file) => `/@fs${REPO.replace(/\\/g, '/').replace(/^(?!\/)/, '/')}/src/${file}`
  const SANDBOX = source('services/cabinetPreview.js')
  // Черновик просмотра, как его видит приложение: организация и число актов и заявок по договорам; null — черновика нет.
  const sandbox = (page) => page.evaluate(async (url) => {
    const box = (await import(url)).cabinetSandbox()
    return box && { cp: box.cp, drafts: Object.fromEntries(Object.entries(box.contracts).map(([id, d]) => [id, [d.acts.length, d.requests.length]])) }
  }, SANDBOX)

  it('просмотр кончился или сменил роль — настоящий RoleContext стирает черновики актов и заявок', async () => {
    const { page, errors, close } = await open('&page=role-context')
    try {
      await page.waitForFunction(() => window.__roleContext?.canPreviewRoles, null, { timeout: 120000 })
      const preview = async (role, options) => {
        await page.evaluate(([key, value]) => window.__roleContext.startRolePreview(key, value), [role, options])
        await page.waitForFunction((key) => window.__roleContext.previewRole === key, role)
      }
      // То, что делают страница кабинета и раздел: включают черновик организации из контекста и заводят акт и заявку.
      const draft = () => page.evaluate(async ([sandboxUrl, storeUrl]) => {
        const { setCabinetPreview, cabinetSandbox } = await import(sandboxUrl)
        const store = await import(storeUrl)
        setCabinetPreview(window.__roleContext.contractorInfo.id)
        cabinetSandbox().contractsData.set(store.CONTRACTS_KEY, { status: 'ready', value: [{ id: 'c-mono' }] })
        store.createAct('c-mono')
        store.createRequest('c-mono')
      }, [SANDBOX, source('pages/contractor-contracts/model/store.js')])
      // Условие ожидания — без async: обещание само по себе «истинно», и ожидание не ждало бы ничего.
      await page.evaluate(async (url) => { window.__cabinetPreview = await import(url) }, SANDBOX)
      const erased = () => page.waitForFunction(() => window.__cabinetPreview.cabinetSandbox() === null, null, { timeout: 10000 })
      const alpha = { counterparty: { id: 'cp-alpha', name: 'ООО Альфа' } }

      for (const end of [() => page.evaluate(() => window.__roleContext.stopRolePreview()), () => preview('engineer', {})]) {
        await preview('contractor', alpha)
        await draft()
        assert.deepEqual(await sandbox(page), { cp: 'cp-alpha', drafts: { 'c-mono': [1, 1] } })
        await end()
        await erased()
      }
      // Организацию другого просмотра контекст отдаёт странице — дальше черновик меняет она (следующий тест).
      await preview('contractor', { counterparty: { id: 'cp-beta', name: 'ООО Бета' } })
      assert.equal(await page.evaluate(() => window.__roleContext.contractorInfo.id), 'cp-beta')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('сменили организацию просмотра — страница кабинета стирает черновики актов и заявок прежней', async () => {
    const { page, errors, close } = await open(`&preview=1${route('/contractor?tab=contracts&contract=c-mono&view=requests')}`)
    try {
      await page.getByRole('button', { name: 'Новая заявка' }).click({ timeout: 120000 })
      await page.locator('#tsc-tab-acts').click()
      await page.getByRole('button', { name: 'Новый акт' }).click()
      await page.locator('.ccn-dochead h2').waitFor()
      assert.deepEqual(await sandbox(page), { cp: 'cp-alpha', drafts: { 'c-mono': [1, 1] } })
      // Другая организация: переход по меню перерисовывает страницу.
      const change = async (id, link) => {
        await page.evaluate((cp) => { window.__testRole.contractorInfo = { id: cp, name: cp } }, id)
        await menu(page).getByRole('link', { name: link }).click()
      }
      await change('cp-beta', 'Тендеры')
      await tenders(page).waitFor()
      assert.deepEqual(await sandbox(page), { cp: 'cp-beta', drafts: {} })
      await change('cp-alpha', 'Договоры')
      await heading(page).waitFor()
      assert.deepEqual(await sandbox(page), { cp: 'cp-alpha', drafts: {} }, 'вернулись — черновики не восстановились')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('сменили организацию просмотра — поиск, сортировка и свёрнутые объекты реестра прежней не остаются', async () => {
    const { page, errors, close } = await open(`&preview=1${route('/contractor?tab=contracts')}`)
    try {
      const search = page.getByRole('searchbox', { name: /Поиск по номеру договора/ })
      const sorted = page.locator('.ccn-grid thead th[aria-sort="descending"]')
      const fold = page.locator('.ccn-grid tbody tr.ccn-object[data-object="co-1"]').getByRole('button')
      const mono = page.locator('.ccn-grid tbody tr[data-contract="c-mono"]')
      await mono.waitFor({ timeout: 120000 })
      await fold.click()
      const price = page.getByRole('button', { name: /Цена по ПДЦ/ })
      await price.click()
      await price.click()
      await search.fill('ДП-10')
      assert.equal(await sorted.count(), 1)
      // Раздел остаётся открытым: переход по тому же пункту меню под другой организацией и обратно.
      const change = async (id) => {
        await page.evaluate((cp) => { window.__testRole.contractorInfo = { id: cp, name: cp } }, id)
        await menu(page).getByRole('link', { name: 'Договоры' }).click()
      }
      await change('cp-beta')
      await mono.waitFor({ state: 'detached' })
      await change('cp-alpha')
      await mono.waitFor()
      assert.equal(await search.inputValue(), '')
      assert.equal(await sorted.count(), 0)
      assert.equal(await fold.getAttribute('aria-expanded'), 'true')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  // ── Чтение с памятью ──────────────────────────────────────────────────────
  // Стенд без экранов: два читателя одного и того же (readers[0] и [1]); cp — организация, пустая — вне просмотра.
  async function probe(cp = 'cp-alpha', options = {}) {
    const opened = await open(`&page=contracts-data&preview=1&cp=${cp}`, options)
    await opened.page.waitForFunction(() => window.__contracts?.readers.length === 2, null, { timeout: 120000 })
    return opened
  }
  const listReady = (page) => page.waitForFunction(() => window.__contracts.readers[0].list?.status === 'ready')
  const partsSettled = (page) => page.waitForFunction(() => {
    const { list, parts } = window.__contracts.readers[0]
    return list.status === 'ready' && [...parts.values()].every((p) => p.status !== 'loading')
  })
  const filesSettled = (page) => page.waitForFunction(() => {
    const { list } = window.__contracts.readers[0]
    return list.status === 'ready' && list.contracts.every((c) => window.__contracts.files[1]?.[c.id]?.status !== 'loading')
  })
  const contracts = (page) => page.evaluate(() => window.__contracts.readers[0].list.contracts)
  const ids = async (page) => (await contracts(page)).map((c) => c.id)
  const calls = (page, table) => page.evaluate((t) => window.__supabaseStats.requests.filter((r) => r.table === t).map((r) => r.args?.p_psdc_id ?? r.ids), table)
  const statuses = (page) => page.evaluate(() => Object.fromEntries([...window.__contracts.readers[0].parts].map(([id, p]) => [id, p.status])))

  it('договоры организации: видимые статусы, несколько контрагентов, удалённый и чужие не видны; инженер, объект, ДС и пометки', async () => {
    const { page, errors, close } = await probe()
    try {
      await listReady(page)
      const list = await contracts(page)
      assert.deepEqual(list.map((c) => [c.id, c.status]),
        [['c-mono', 'signed'], ['c-facade', 'signed'], ['c-roof', 'paused'], ['c-sign', 'signing'], ['c-bare', 'signed']])
      const [mono, facade, roof, , bare] = list
      assert.deepEqual(mono.engineer, { name: 'Инженерова Анна Петровна', phone: '+7 900 000-00-01' })
      assert.equal(facade.engineer, null, 'у тендера нет ответственного')
      assert.equal(roof.engineer, null, 'без тендера')
      assert.deepEqual(mono.object, { id: 'co-1', name: 'ЖК «Лесной квартал»', address: 'Москва, ул. Образцовая, 1' })
      assert.deepEqual([bare.number, bare.date, bare.object.id, bare.object.name, bare.amount], ['', '', null, 'Объект не указан', 50000000])
      assert.deepEqual(mono.pending, [{ number: '3', status: 'signing' }])
      assert.deepEqual(mono.docs.map((d) => d.id), ['c-mono', 'c-mono-ds1', 'c-mono-ds3', 'c-mono-ds2'])
      assert.deepEqual(facade.docs.map((d) => d.id), ['c-facade', 'c-facade-ds1'], 'ДС в работе не показывается')
      assert.deepEqual(facade.gaps, [{ number: '1', reason: 'price-changed' }])
      assert.deepEqual(roof.gaps, [{ number: '1', reason: 'no-pdc' }])
      assert.deepEqual(mono.refs.map((r) => [r.psdcId, r.label]), [
        ['p-mono-ds1', 'Основной договор, ПДЦ в редакции ДС № 1'], ['p-mono-ds2', 'ДС № 2, дополнительные работы'],
      ])
      // Один из двух контрагентов — другая сторона того же договора.
      await page.evaluate(() => window.__contracts.setCp('cp-beta'))
      await listReady(page)
      assert.deepEqual(await ids(page), ['c-facade', 'c-beta'])
      await page.evaluate(() => window.__contracts.setCp('cp-none'))
      await listReady(page)
      assert.deepEqual(await ids(page), [], 'нет договоров — готовый пустой список')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('ПДЦ и файлы: части по порядку с отметками изменений, файлы договора и видимых ДС без шаблона; два читателя — один запрос', async () => {
    const { page, errors, close } = await probe()
    try {
      await partsSettled(page)
      await filesSettled(page)
      const read = await page.evaluate(() => {
        const { list, parts } = window.__contracts.readers[0]
        return list.contracts.map((c) => {
          const view = parts.get(c.id)
          return {
            id: c.id, status: view.status,
            parts: view.parts.map((p) => ({ psdc: p.ref.psdcId, vat: p.vat, total: p.total, refTotal: p.ref.total, rows: p.rows.length,
              changed: p.rows.filter((r) => r.changed).map((r) => [r.name, r.changed]) })),
            files: window.__contracts.files[0][c.id].files.map((f) => f.fileName),
            sameForBoth: window.__contracts.readers[1].parts.get(c.id) === view,
            sameForSingle: c.id !== 'c-facade' || window.__contracts.readers[0].single.get(c.id) === view,
          }
        })
      })
      const by = Object.fromEntries(read.map((c) => [c.id, c]))
      assert.deepEqual(read.map((c) => [c.status, c.sameForBoth, c.sameForSingle]), read.map(() => ['ready', true, true]))
      assert.deepEqual(by['c-mono'].parts.map((p) => [p.psdc, p.rows]), [['p-mono-ds1', 5], ['p-mono-ds2', 1]])
      assert.deepEqual(by['c-mono'].parts[0].changed,
        [['Устройство фундаментной плиты', 'ДС № 1'], ['Устройство перемычек', 'ДС № 1']])
      assert.deepEqual(by['c-facade'].parts[0].vat, { rate: 22, included: false })
      assert.deepEqual(by['c-roof'].parts[0].vat, { rate: 0, included: true })
      assert.deepEqual(by['c-sign'].parts[0].vat, { rate: null, included: true })
      assert.deepEqual(by['c-bare'].parts, [])
      for (const c of read) for (const p of c.parts) assert.equal(p.total, p.refTotal, `${c.id}: итог ПСДЦ — сумма документа`)
      // Итог — сумма строк, посчитанных базой: 900 м2 × (1800 + 950) + 900 × (2400 + 1100) + 15000.
      assert.equal(by['c-facade'].parts[0].total, toKopecks('5640000.00'))
      assert.deepEqual(by['c-mono'].files, ['ДС № 1 к ДП-101.pdf', 'Договор подряда ДП-101.pdf'])
      assert.deepEqual(by['c-facade'].files, ['Договор подряда ДП-102.pdf'], 'файл ДС в работе не показывается')
      assert.deepEqual(by['c-bare'].files, [])

      assert.equal((await calls(page, 'contract_counterparties')).length, 1)
      assert.deepEqual((await calls(page, 'rpc:psdc_get_rows')).sort(), ['p-facade', 'p-mono-ds1', 'p-mono-ds2', 'p-roof', 'p-sign'])
      assert.equal((await calls(page, 'rpc:psdc_get')).length, 5)
      assert.deepEqual(await calls(page, 'rpc:psdc_compare'), ['p-mono-ds1'], 'сравнение — только у ПДЦ из ДС на изменение')
      assert.equal((await calls(page, 's3_documents')).length, 5, 'по запросу на договор')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('ПСДЦ читаются не больше чем по три сразу; организацию сменили — очередь прежней не читается', async () => {
    const { page, errors, close } = await probe('')
    try {
      await page.evaluate(() => {
        const real = window.__fakeRpc.psdc_get_rows
        window.__held = []
        window.__fakeRpc.psdc_get_rows = (args) => new Promise((resolve) => window.__held.push({ id: args.p_psdc_id, resolve: () => resolve(real(args)) }))
        window.__contracts.setCp('cp-alpha')
      })
      await page.waitForFunction(() => window.__held.length === 3)
      await page.waitForTimeout(300)
      assert.equal((await calls(page, 'rpc:psdc_get_rows')).length, 3)
      await page.evaluate(() => window.__held[0].resolve())
      await page.waitForFunction(() => window.__held.length === 4)

      await page.evaluate(() => window.__contracts.setCp('cp-beta'))
      // Три места заняты чтениями прежней организации: освобождаются — дальше очередь новой.
      await page.evaluate(() => window.__held.slice(1, 4).forEach((h) => h.resolve()))
      await page.waitForFunction(() => window.__held.length === 6)
      await page.evaluate(() => window.__held.slice(4).forEach((h) => h.resolve()))
      await partsSettled(page)
      const asked = await calls(page, 'rpc:psdc_get_rows')
      assert.ok(!asked.includes('p-sign'), `p-sign ждала в очереди прежней организации: ${asked}`)
      assert.deepEqual(asked.slice(4).sort(), ['p-beta', 'p-facade'])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('ответ, пришедший после смены организации, в новый просмотр не попадает; вернулись — читается заново', async () => {
    const { page, errors, close } = await probe('')
    try {
      await page.evaluate(() => {
        const wait = new Promise((resolve) => { window.__release = resolve })
        window.__fakeHold = ({ table, filters }) => (table === 'contracts' && filters.some((f) => f.val === 'cp-alpha') ? { wait } : null)
        window.__contracts.setCp('cp-alpha')
      })
      await page.waitForFunction(() => window.__supabaseStats.requests.some((r) => r.table === 'contracts'))
      await page.evaluate(() => window.__contracts.setCp('cp-beta'))
      await listReady(page)
      await page.evaluate(() => { window.__fakeHold = null; window.__release() })
      await page.waitForLoadState('networkidle')
      await page.waitForFunction(() => window.__supabaseStats.active === 0)
      // Любая перерисовка показала бы чужой ответ, если бы он попал в этот черновик.
      await page.evaluate(() => window.__contracts.store.createRequest('c-beta'))
      await page.waitForFunction(() => window.__contracts.readers[0].drafts['c-beta'])
      assert.deepEqual(await ids(page), ['c-facade', 'c-beta'])

      const before = (await calls(page, 'contract_counterparties')).length
      await page.evaluate(() => window.__contracts.setCp('cp-alpha'))
      await page.waitForFunction(() => window.__contracts.readers[0].list.contracts.some((c) => c.id === 'c-mono'))
      assert.equal((await calls(page, 'contract_counterparties')).length, before + 1)
      assert.deepEqual(await page.evaluate(() => window.__contracts.readers[0].drafts), {}, 'черновики прежней организации стёрты')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('ошибка не запоминается и не повторяется сама; «Повторить» читает заново — договоры, ПДЦ, файлы; без инженеров раздел цел', async () => {
    const { page, errors, close } = await probe('', {
      init: () => {
        window.__fakeErrors = {
          contracts: { code: 'XX000', message: 'сбой договоров' }, s3_documents: { code: 'XX000', message: 'сбой файлов' },
          tenders: { code: 'XX000', message: 'сбой тендеров' },
        }
      },
    })
    try {
      await page.evaluate(() => {
        const real = window.__fakeRpc.psdc_get_rows
        window.__failRows = true
        window.__fakeRpc.psdc_get_rows = (args) => (window.__failRows && args.p_psdc_id === 'p-facade'
          ? { data: null, error: { code: 'XX000', message: 'сбой строк' } } : real(args))
        window.__contracts.setCp('cp-alpha')
      })
      await page.waitForFunction(() => window.__contracts.readers[0].list?.status === 'error')
      assert.equal(await page.evaluate(() => window.__contracts.readers[0].list.error.message), 'сбой договоров')
      await page.evaluate(() => { delete window.__fakeErrors.contracts; window.__contracts.readers[0].list.retry() })
      await partsSettled(page)
      await filesSettled(page)
      assert.equal((await contracts(page))[0].engineer, null, 'инженеры не прочитались — раздел открыт без них')
      assert.deepEqual(await statuses(page), { 'c-mono': 'ready', 'c-facade': 'error', 'c-roof': 'ready', 'c-sign': 'ready', 'c-bare': 'ready' })
      assert.equal(await page.evaluate(() => window.__contracts.files[0]['c-mono'].status), 'error')
      await page.waitForTimeout(400)
      assert.equal((await calls(page, 'rpc:psdc_get_rows')).filter((id) => id === 'p-facade').length, 1, 'сама ошибка не перечитывает')

      await page.evaluate(() => {
        window.__failRows = false
        delete window.__fakeErrors.s3_documents
        window.__contracts.readers[0].parts.get('c-facade').retry()
        window.__contracts.files[0]['c-mono'].retry()
      })
      await page.waitForFunction(() => window.__contracts.readers[1].parts.get('c-facade').status === 'ready'
        && window.__contracts.files[1]['c-mono'].status === 'ready')
      assert.equal((await calls(page, 'rpc:psdc_get_rows')).filter((id) => id === 'p-facade').length, 2)
      assert.equal((await calls(page, 'rpc:psdc_get_rows')).filter((id) => id === 'p-roof').length, 1, 'прочитанное не перечитывается')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('снимки стабильны; акт нового черновика берёт договор из прочитанных', async () => {
    const { page, errors, close } = await probe()
    try {
      await partsSettled(page)
      await filesSettled(page)
      const result = await page.evaluate(async () => {
        const before = { ...window.__contracts.readers[0] }
        const files = window.__contracts.files[0]['c-mono']
        const number = window.__contracts.store.createAct('c-mono')
        await new Promise((r) => setTimeout(r, 100))
        const after = window.__contracts.readers[0]
        return {
          number,
          act: after.drafts['c-mono'].acts[0].periodFrom,
          list: after.list === before.list, parts: after.parts === before.parts, files: window.__contracts.files[0]['c-mono'] === files,
          drafts: after.drafts !== before.drafts,
        }
      })
      assert.equal(result.number, 1)
      assert.match(result.act, /^\d{4}-\d{2}-01$/)
      assert.deepEqual([result.list, result.parts, result.files, result.drafts], [true, true, true, true])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('вне просмотра: ничего не читается, черновиков нет, действия молчат', async () => {
    const { page, errors, close } = await probe('')
    try {
      await page.waitForLoadState('networkidle')
      const result = await page.evaluate(() => ({
        status: window.__contracts.readers[0].list.status,
        drafts: window.__contracts.readers[0].drafts,
        request: window.__contracts.store.createRequest('c-mono'),
      }))
      assert.deepEqual(result, { status: 'loading', drafts: {}, request: null })
      assert.deepEqual(await sectionRequests(page), [])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('стенд записывает каждое действие s3-presign, в том числе удаление', async () => {
    const { page, close } = await probe('')
    try {
      const actions = await page.evaluate(async () => {
        const { supabase } = await import('/fake-supabase.js')
        for (const action of ['download', 'delete']) await supabase.functions.invoke('s3-presign', { body: { action, s3_key: 'x' } })
        return window.__fakeS3Actions
      })
      assert.deepEqual(actions, [{ action: 'download', s3_key: 'x' }, { action: 'delete', s3_key: 'x' }])
    } finally {
      await close()
    }
  })
})
