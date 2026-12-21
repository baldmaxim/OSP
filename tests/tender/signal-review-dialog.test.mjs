// Окно «Сверка с Signal» (src/components/SignalReviewDialog.jsx) — вход из карточки договора: «Путь к Signal» → «Сверить…»
// (src/components/SignalPathRow.jsx). Сценарии окна прежде проходили из реестра договоров (значок Signal в строке); значок и фильтр
// «Сверка Signal» из реестра ушли, окно осталось — здесь оно проверено через карточку.
// Стенд — tests/tender/ui/signal-stand.html (page=card, seed.js ?contracts=30), «сервер сверки» — signal-fake.js, состояния текущих
// ссылок — signal-card-fake.js, два договора окна — signal-review-fake.js (?sigReview=1); всё из памяти страницы, состояние —
// window.__signal (журнал запросов, версия, ключ последнего решения). Договоры стенда:
//   ctr-2  — ДП: предложены две папки (корп.2 / ДП 2-26 и Архив / 2-26), ссылки нет; ctr-3 — его ДС (папка с флагом корпуса);
//   ctr-4  — ДП: есть ссылка (папка не видна) и предложена другая; ctr-8 — ДП: одно предложение, ссылки нет;
//   ctr-14 — ссылка с предупреждением корпуса; ctr-21 (ДС) — папка допсоглашения; ctr-18 (ДС) — файл не виден; ctr-19, ctr-30 (ДС) —
//   противоречие номера; ctr-17 — противоречие и предложенная папка, которую сервер отклоняет (hard_conflict); ctr-24 (ДС) — ссылки
//   нет, предложена папка допсоглашения.
// Проверяем: окно (договор и папка рядом, причины плашками, фокус после закрытия — на «Сверить…»), решения и ключи идемпотентности,
// отказы сервера (409 «устарело» и hard_conflict), поиск и дерево, мягкие предупреждения, «ДС: N», отсутствие права правки, телефон
// 390 px; после решения строка «Путь к Signal» в карточке показывает новое состояние и ссылку.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const BASE = 'page=card&contracts=30&latency=0&signal=1&sigReview=1'
const PHONE = { width: 390, height: 800 }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const node = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const link = (n) => `https://signal.su10.ru/folder/${node(n)}`
const ROOT = 'Альфа / Северный квартал'

describe('Окно сверки Signal: вход из карточки договора («Сверить…»)', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 900000 }, () => {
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

  // Карточка договора contract в стенде signal-stand.html; extra — дополнительные параметры стенда (переопределяют основу).
  async function open(contract, extra = '', { viewport = { width: 1280, height: 900 } } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Europe/Moscow', viewport })
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    const query = new URLSearchParams(`${BASE}&contract=${contract}`)
    for (const [k, v] of new URLSearchParams(extra)) query.set(k, v)
    await page.goto(`${stand.url.replace('index.html', 'signal-stand.html')}?${query}`)
    await page.locator('.info-row', { hasText: 'Путь к Signal' }).waitFor({ timeout: 120000 })
    await page.waitForFunction(() => !document.querySelector('.info-row .info-value')?.textContent?.includes('Загрузка'))
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  const rowOf = (page) => page.locator('.info-row', { hasText: 'Путь к Signal' })
  const spr = (page) => rowOf(page).locator('.spr')
  const reviewButton = (page) => spr(page).locator('button', { hasText: 'Сверить…' })
  const badge = (page) => spr(page).locator('.spr-badge')
  const calls = (page, filter = () => true) => page.evaluate(() => window.__signal.calls).then((all) => all.filter(filter))
  const posts = (page, tail) => calls(page, (c) => c.method === 'POST' && c.path.endsWith(tail))
  const dbContract = (page, id) => page.evaluate((i) => ({ ...window.__fakeDb.contracts.find((c) => c.id === i) }), id)
  const serverEntry = (page, id) => page.evaluate((i) => {
    const e = window.__signal.state.get(i)
    return { stateVersion: e.stateVersion, state: e.state, lastResult: e.lastResult || null }
  }, id)
  const noScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
  const btn = (scope, name) => scope.getByRole('button', { name, exact: true })
  // Окно сверки: самостоятельное окно в <body>, содержимое — после загрузки данных сервера.
  const dialogOf = (page) => page.locator('.srd-modal')
  const openReview = async (page) => {
    await reviewButton(page).click()
    const dialog = dialogOf(page)
    await dialog.waitFor()
    await dialog.locator('.srd-grid').waitFor()
    return dialog
  }
  const chipsOf = (dialog) => dialog.locator('.srd-chip').allInnerTexts()
  const folderColumn = (dialog) => dialog.locator('.srd-col[aria-label="Папка в Signal"]')
  const closed = (dialog) => dialog.waitFor({ state: 'detached' })
  const focusedText = (page) => page.evaluate(() => (document.activeElement?.closest('.spr') ? document.activeElement.textContent : null))

  it('окно: договор и папка рядом, причины плашками; «Подтвердить» пишет решение, карточка показывает новое состояние; Escape возвращает фокус на «Сверить…»', async () => {
    const { page, errors, close } = await open('ctr-2')
    try {
      assert.match(await badge(page).textContent(), /^предложена папка .*корп\.2 \/ ДП 2-26$/, 'до решения — предложение')
      const dialog = await openReview(page)
      assert.equal(await dialog.getAttribute('role'), 'dialog')
      assert.equal(await dialog.getAttribute('aria-modal'), 'true')
      assert.equal(await page.locator('.apop').count(), 0, 'из карточки окно — самостоятельное, не у значка')
      const left = await dialog.locator('.srd-col[aria-label="Договор"]').innerText()
      assert.match(left, /№ 2\/26 от 01\.09\.2026/)
      assert.match(left, /ДП · ДС: 1(?!\d)/, 'у договора один ДС (ctr-3); сам ДП в «ДС: N» не входит (С-7)')
      assert.match(await folderColumn(dialog).innerText(), /корп\.2 \/ ДП 2-26/)
      assert.deepEqual(await chipsOf(dialog), ['номер совпал', 'корпус, очередь или секция совпали'])
      assert.equal(await dialog.locator('.srd-cand').count(), 2, 'две предложенные папки — выбор')
      for (const name of ['Подтвердить', 'Другая папка…', 'Отклонить', 'Позже']) assert.equal(await btn(dialog, name).count(), 1, name)
      assert.equal(await dialog.locator('.srd-foot').innerText(), 'Данные Signal на 23.11.2026 14:00')

      // Escape закрывает без записи, фокус — на «Сверить…».
      await page.keyboard.press('Escape')
      await closed(dialog)
      await page.waitForFunction(() => document.activeElement?.closest('.spr') && document.activeElement.textContent === 'Сверить…')
      assert.equal((await calls(page, (c) => c.method === 'POST')).length, 0, 'без решения ничего не записано')
      assert.match(await badge(page).textContent(), /^предложена папка /, 'карточка прежняя')

      await openReview(page)
      await btn(dialog, 'Подтвердить').click()
      await closed(dialog)
      const [confirm] = await posts(page, '/confirm')
      assert.equal(confirm.path, '/api/signal/contracts/ctr-2/confirm')
      assert.deepEqual({ ...confirm.body, idempotencyKey: UUID.test(confirm.body.idempotencyKey) }, {
        nodeId: node(2), replace: false, expectedSignalLink: null, expectedStateVersion: 1, expectedRevision: 7, idempotencyKey: true,
      })
      // Карточка: новое состояние и ссылка.
      await page.waitForFunction(() => document.querySelector('.spr .spr-badge')?.textContent === 'сверено 23.11.2026')
      const path = spr(page).locator('a.spr-path')
      assert.equal(await path.textContent(), `${ROOT} / корп.2 / ДП 2-26`)
      assert.equal(await path.getAttribute('href'), link(2))
      assert.equal((await dbContract(page, 'ctr-2')).signal_link, link(2), 'ссылка договора записана сервером')
      await page.waitForFunction(() => document.activeElement?.closest('.spr') && document.activeElement.textContent === 'Сверить…')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('ссылка уже есть и другая: «Сейчас / Предложено», «Заменить на предложенную»; «Оставить текущую» ничего не пишет', async () => {
    const { page, errors, close } = await open('ctr-4')
    try {
      assert.equal(await badge(page).textContent(), 'папка не видна в Signal')
      let dialog = await openReview(page)
      const replace = dialog.locator('.srd-replace')
      assert.match(await replace.innerText(), /Сейчас\s+https:\/\/signal\.su10\.ru\/folder\/4-26\s+Альфа \/ Северный квартал \/ корп\.3 \/ ДП 4-26/)
      assert.match(await replace.innerText(), /Предложено\s+Альфа \/ Северный квартал \/ корп\.3 \/ ДП 4-26 \(новая\)/)
      assert.equal(await btn(dialog, 'Подтвердить').count(), 0, 'вместо «Подтвердить» — замена')

      await btn(dialog, 'Оставить текущую').click()
      assert.equal(await dialog.locator('.srd-replace').count(), 0)
      assert.deepEqual(await chipsOf(dialog), ['папка не видна в Signal'])
      assert.equal((await calls(page, (c) => c.method === 'POST')).length, 0, 'оставить текущую — не решение')
      await page.keyboard.press('Escape')
      await closed(dialog)
      assert.equal(await badge(page).textContent(), 'папка не видна в Signal', 'карточка прежняя')

      dialog = await openReview(page)
      await btn(dialog, 'Заменить на предложенную').click()
      await closed(dialog)
      const [confirm] = await posts(page, '/confirm')
      assert.deepEqual({ nodeId: confirm.body.nodeId, replace: confirm.body.replace, expectedSignalLink: confirm.body.expectedSignalLink },
        { nodeId: node(44), replace: true, expectedSignalLink: 'https://signal.su10.ru/folder/4-26' })
      await page.waitForFunction(() => document.querySelector('.spr .spr-badge')?.textContent === 'сверено 23.11.2026')
      const path = spr(page).locator('a.spr-path')
      assert.equal(await path.textContent(), `${ROOT} / корп.3 / ДП 4-26 (новая)`)
      assert.equal(await path.getAttribute('href'), link(44), 'в карточке — новая ссылка')
      assert.equal((await dbContract(page, 'ctr-4')).signal_link, link(44))
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Отклонить» с причиной: пара отклонена, в карточке ссылки нет; осталось второе предложение — окно показывает его, ключ новый', async () => {
    let session = await open('ctr-8')
    try {
      const { page, errors } = session
      const dialog = await openReview(page)
      await btn(dialog, 'Отклонить').click()
      await dialog.getByLabel('Причина (необязательно)').fill('Не та папка')
      await btn(dialog, 'Отклонить предложение').click()
      await closed(dialog)
      const [reject] = await posts(page, '/reject')
      assert.deepEqual({ ...reject.body, idempotencyKey: UUID.test(reject.body.idempotencyKey) },
        { nodeId: node(8), note: 'Не та папка', expectedStateVersion: 1, idempotencyKey: true })
      await page.waitForFunction(() => !document.querySelector('.spr .spr-badge'))
      assert.equal((await rowOf(page).locator('.info-value').textContent()).trim(), '—', 'предложений не осталось — как без Signal')
      assert.equal(await reviewButton(page).count(), 0, '«Сверить…» нет: сверять нечего')
      assert.deepEqual(errors, [])
    } finally { await session.close() }

    // Два предложения: отклонили первое — осталось второе, подтверждается уже с новым ключом.
    session = await open('ctr-2')
    try {
      const { page, errors } = session
      const dialog = await openReview(page)
      await btn(dialog, 'Отклонить').click()
      await btn(dialog, 'Отклонить предложение').click()
      await dialog.locator('.srd-msg.is-ok', { hasText: 'Предложение отклонено — осталось другое' }).waitFor()
      assert.match(await folderColumn(dialog).innerText(), /корп\.2 \/ Архив \/ 2-26/)
      await page.waitForFunction(() => /^предложена папка .*Архив \/ 2-26$/.test(document.querySelector('.spr .spr-badge')?.textContent || ''))
      await btn(dialog, 'Подтвердить').click()
      await closed(dialog)
      const [reject] = await posts(page, '/reject')
      const [confirm] = await posts(page, '/confirm')
      assert.equal(confirm.body.nodeId, node(22))
      assert.equal(confirm.body.expectedStateVersion, 2, 'версия после отклонения')
      assert.notEqual(confirm.body.idempotencyKey, reject.body.idempotencyKey)
      await page.waitForFunction(() => document.querySelector('.spr .spr-badge')?.textContent === 'сверено 23.11.2026')
      assert.equal(await spr(page).locator('a.spr-path').getAttribute('href'), link(22))
      assert.deepEqual(errors, [])
    } finally { await session.close() }
  })

  it('«Другая папка…»: поиск по папкам объекта, выбранная подставляется вместо предложенной и подтверждается; «Отклонить» для неё нет', async () => {
    const { page, errors, close } = await open('ctr-8')
    try {
      const dialog = await openReview(page)
      await btn(dialog, 'Другая папка…').click()
      assert.equal(await btn(dialog, 'Поиск').getAttribute('aria-pressed'), 'true')
      await btn(dialog, 'Дерево').click()
      await dialog.getByRole('status').filter({ hasText: 'Для дерева папок и файлов требуется обновление интеграции Signal в ОСП.' }).waitFor()
      await btn(dialog, 'Поиск').click()
      const input = dialog.getByLabel('Поиск папки объекта договора')
      await input.waitFor()
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('placeholder')), 'Название или путь папки', 'фокус — в поле поиска')
      await dialog.locator('.srd-folder').first().waitFor()
      assert.ok(await dialog.locator('.srd-folder').count() > 2, 'пустой запрос — все папки объекта')
      await input.fill('входящие')
      await page.waitForFunction(() => document.querySelectorAll('.srd-folder').length === 2)
      assert.deepEqual((await calls(page, (c) => c.method === 'GET' && c.path === '/api/signal/folders')).map((c) => new URLSearchParams(c.query).get('contractId')).filter(Boolean).slice(-1), ['ctr-8'])
      await dialog.locator('.srd-folder', { hasText: 'корп.2 / Входящие' }).click()
      assert.equal(await dialog.locator('.srd-folder').count(), 0, 'поиск закрылся')
      assert.match(await folderColumn(dialog).innerText(), /корп\.2 \/ Входящие\s+Выбрана вручную/)
      assert.equal(await btn(dialog, 'Отклонить').count(), 0, 'найденную поиском папку не отклоняют')
      await btn(dialog, 'Подтвердить').click()
      await closed(dialog)
      const [confirm] = await posts(page, '/confirm')
      assert.equal(confirm.body.nodeId, node(92))
      await page.waitForFunction(() => document.querySelector('.spr .spr-badge')?.textContent === 'сверено 23.11.2026')
      const path = spr(page).locator('a.spr-path')
      assert.equal(await path.textContent(), `${ROOT} / корп.2 / Входящие`)
      assert.equal(await path.getAttribute('href'), link(92))
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('выбор файла в дереве раскрывает ветки ДП и ДС и отправляет ID файла на подтверждение', async () => {
    const { page, errors, close } = await open('ctr-8')
    const [root, contract, main, ds1, ds2, file] = [401, 402, 403, 404, 405, 406].map(node)
    const fileUrl = `https://signal.example.test/projects/${node(400)}/folders/${main}/items/${file}`
    try {
      await page.evaluate(({ root, contract, main, ds1, ds2, file, fileUrl }) => {
        const api = window.__signal
        const details = api.routes.find((r) => r.method === 'GET' && r.re.test('/api/signal/contracts/ctr-8'))
        const original = details.run
        details.run = async (args) => {
          const res = await original(args)
          const data = await res.json()
          return Response.json({ ...data, targetPicker: true, fileConfirmAvailable: true })
        }
        const asFolder = (nodeId, name, hasChildren, selectable = false) => ({ nodeId, name, path: name, kind: 'folder', hasChildren, selectable })
        const branches = {
          '': [asFolder(root, 'Договоры подряда', true)],
          [root]: [asFolder(contract, 'Договор № 1', true)],
          [contract]: [asFolder(main, 'Осн. договор', true, true), asFolder(ds1, 'ДС 1', false), asFolder(ds2, 'ДС 2', false)],
          [main]: [{ nodeId: file, name: 'Подписанный.pdf', kind: 'item', path: 'Осн. договор / Подписанный.pdf', selectable: true }],
        }
        api.routes.unshift(
          { method: 'GET', re: /^\/api\/signal\/folders$/, run: ({ query }) => Response.json({ items: branches[query.get('parentId') || ''] }) },
          { method: 'POST', re: /^\/api\/signal\/contracts\/ctr-8\/confirm$/, run: ({ body }) => Response.json({ state: 'verified', stateVersion: body.expectedStateVersion + 1, signalLink: fileUrl }) },
        )
      }, { root, contract, main, ds1, ds2, file, fileUrl })

      const dialog = await openReview(page)
      await btn(dialog, 'Выбрать в Signal…').click()
      assert.equal(await btn(dialog, 'Дерево').getAttribute('aria-pressed'), 'true')
      const tree = dialog.getByRole('region', { name: 'Дерево папок и файлов' })
      await btn(tree, 'Договоры подряда').click()
      await btn(tree, 'Договор № 1').click()
      await tree.getByText('ДС 1', { exact: true }).waitFor()
      await tree.getByText('ДС 2', { exact: true }).waitFor()
      assert.equal(await btn(tree, 'Выбрать папку Договор № 1').count(), 0, 'папка договора без права выбора')
      await btn(tree, 'Осн. договор').click()
      assert.equal(await btn(tree, 'Выбрать папку Осн. договор').count(), 1)
      await btn(tree, 'Подписанный.pdf').click()
      await dialog.getByText('Файл выбран вручную').waitFor()
      await btn(dialog, 'Подтвердить').click()
      await closed(dialog)
      const [call] = await posts(page, '/confirm')
      assert.equal(call.body.nodeId, file)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('окно устарело (другой человек изменил состояние): 409 — «Данные изменились — откройте сверку заново», данные перечитаны, повтор проходит', async () => {
    const { page, errors, close } = await open('ctr-2')
    try {
      const dialog = await openReview(page)
      const reads = () => calls(page, (c) => c.method === 'GET' && c.path === '/api/signal/contracts/ctr-2').then((r) => r.length)
      const before = await reads()
      await page.evaluate(() => window.__signal.bump('ctr-2'))
      await btn(dialog, 'Подтвердить').click()
      const msg = dialog.locator('.srd-msg.is-error')
      await msg.waitFor()
      assert.equal((await msg.innerText()).trim(), 'Данные изменились — откройте сверку заново')
      await page.waitForFunction((n) => window.__signal.calls.filter((c) => c.path === '/api/signal/contracts/ctr-2' && c.method === 'GET').length === n, before + 1)
      assert.equal(await dialog.count(), 1, 'окно осталось')
      await btn(dialog, 'Подтвердить').click()
      await closed(dialog)
      const [first, second] = await posts(page, '/confirm')
      assert.deepEqual([first.body.expectedStateVersion, second.body.expectedStateVersion], [1, 2])
      assert.equal(first.body.idempotencyKey, second.body.idempotencyKey, 'то же действие с той же папкой — тот же ключ')
      assert.equal((await dbContract(page, 'ctr-2')).signal_link, link(2))
      await page.waitForFunction(() => document.querySelector('.spr .spr-badge')?.textContent === 'сверено 23.11.2026')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('ключ идемпотентности — на попытку «действие + папка»: повтор после потерянного ответа с тем же ключом, другое действие или папка — с новым', async () => {
    // Потерянный ответ: сервер решение выполнил, до страницы оно не дошло (сеть оборвалась) — окно открыто, кнопки доступны.
    const lostConfirm = async (page, dialog) => {
      await page.evaluate(() => window.__signal.lose('POST .*/confirm$'))
      await btn(dialog, 'Подтвердить').click()
      await dialog.locator('.srd-msg.is-error').waitFor()
      assert.equal(await dialog.count(), 1, 'окно осталось')
    }
    const keyOf = (c) => ({ key: c.body.idempotencyKey, node: c.body.nodeId, version: c.body.expectedStateVersion })

    // Тот же confirm по той же папке — тот же ключ, сервер отдаёт сохранённый результат, решение одно.
    let session = await open('ctr-2')
    try {
      const { page, errors } = session
      const dialog = await openReview(page)
      await lostConfirm(page, dialog)
      await btn(dialog, 'Подтвердить').click()
      await closed(dialog)
      const [first, second] = (await posts(page, '/confirm')).map(keyOf)
      assert.ok(UUID.test(first.key))
      assert.deepEqual(second, first, 'повтор той же попытки: тот же ключ, папка и версия')
      assert.equal((await serverEntry(page, 'ctr-2')).stateVersion, 2, 'решение принято один раз')
      assert.equal((await dbContract(page, 'ctr-2')).signal_link, link(2))
      await page.waitForFunction(() => document.querySelector('.spr .spr-badge')?.textContent === 'сверено 23.11.2026')
      assert.deepEqual(errors.filter((e) => !/Failed to fetch/.test(e)), [])
    } finally { await session.close() }

    // Другая папка: confirm(A) потерян, затем confirm(B) — новый ключ (сервер не вернёт чужой сохранённый ответ).
    session = await open('ctr-2')
    try {
      const { page } = session
      const dialog = await openReview(page)
      await lostConfirm(page, dialog)
      await dialog.locator('.srd-cand', { hasText: 'Архив' }).locator('input').check()
      await btn(dialog, 'Подтвердить').click()
      await page.waitForFunction(() => window.__signal.calls.filter((c) => c.method === 'POST' && /\/confirm$/.test(c.path)).length === 2)
      const [a, b] = (await posts(page, '/confirm')).map(keyOf)
      assert.deepEqual([a.node, b.node], [node(2), node(22)])
      assert.ok(UUID.test(b.key))
      assert.notEqual(b.key, a.key, 'другая папка — новый ключ')
    } finally { await session.close() }

    // Другое действие: confirm(A) потерян, затем reject(A) — новый ключ.
    session = await open('ctr-2')
    try {
      const { page } = session
      const dialog = await openReview(page)
      await lostConfirm(page, dialog)
      await btn(dialog, 'Отклонить').click()
      await btn(dialog, 'Отклонить предложение').click()
      await page.waitForFunction(() => window.__signal.calls.some((c) => c.method === 'POST' && /\/reject$/.test(c.path)))
      const [confirm] = (await posts(page, '/confirm')).map(keyOf)
      const [reject] = (await posts(page, '/reject')).map(keyOf)
      assert.equal(reject.node, confirm.node)
      assert.ok(UUID.test(reject.key))
      assert.notEqual(reject.key, confirm.key, 'другое действие — новый ключ')
    } finally { await session.close() }
  })

  it('мягкое предупреждение корпуса (В-11) у ДС: плашка «Корпус, очередь или секция не совпали — проверьте», подтвердить можно, ответ несёт warning', async () => {
    const { page, errors, close } = await open('ctr-3')
    try {
      const dialog = await openReview(page)
      assert.deepEqual(await chipsOf(dialog), ['номер ДС совпал', 'Корпус, очередь или секция не совпали — проверьте'])
      assert.equal(await dialog.locator('.srd-chip.is-warn').count(), 1, 'предупреждение — жёлтая плашка, не отказ')
      assert.equal(await btn(dialog, 'Подтвердить').count(), 1, 'подтвердить можно')
      for (const name of ['Другая папка…', 'Отклонить', 'Позже']) assert.equal(await btn(dialog, name).count(), 1, name)
      await btn(dialog, 'Подтвердить').click()
      await closed(dialog)
      const [confirm] = await posts(page, '/confirm')
      assert.equal(confirm.path, '/api/signal/contracts/ctr-3/confirm')
      assert.equal(confirm.body.nodeId, node(3))
      assert.equal((await serverEntry(page, 'ctr-3')).lastResult.warning, 'building_mismatch', 'ответ сервера несёт warning')
      await page.waitForFunction(() => document.querySelector('.spr .spr-badge')?.textContent === 'сверено 23.11.2026')
      assert.equal(await spr(page).locator('a.spr-path').getAttribute('href'), link(3))
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('409 hard_conflict: понятный текст, окно остаётся, «Заменить» для этой папки пропадает, остальное доступно; данные не перечитываются', async () => {
    const { page, errors, close } = await open('ctr-17')
    try {
      const before17 = await dbContract(page, 'ctr-17')
      const dialog = await openReview(page)
      assert.deepEqual(await chipsOf(dialog), ['номер совпал'], 'у предложенной папки — только свои признаки')
      const reads = () => calls(page, (c) => c.method === 'GET' && c.path === '/api/signal/contracts/ctr-17').then((r) => r.length)
      const readsBefore = await reads()
      await btn(dialog, 'Заменить на предложенную').click()
      const msg = dialog.locator('.srd-msg.is-error')
      await msg.waitFor()
      assert.match((await msg.innerText()).trim(), /^Папка противоречит данным договора \(номер, вид документа или организация в названии\) — подтвердить её нельзя\. Выберите другую папку\.$/)
      assert.equal(await dialog.count(), 1, 'окно осталось')
      assert.equal(await btn(dialog, 'Заменить на предложенную').count(), 0, 'заменять на эту папку больше нельзя')
      assert.equal(await btn(dialog, 'Оставить текущую').count(), 1)
      assert.ok((await dialog.locator('.srd-chip.is-bad').allInnerTexts()).some((t) => /противоречит данным договора/.test(t)))
      for (const name of ['Другая папка…', 'Отклонить', 'Позже']) assert.equal(await btn(dialog, name).count(), 1, name)
      const [attempt] = await posts(page, '/confirm')
      assert.deepEqual([attempt.path, attempt.body.nodeId, attempt.body.replace, attempt.body.expectedRevision], ['/api/signal/contracts/ctr-17/confirm', node(3117), true, 7])
      assert.equal(await reads(), readsBefore, 'это не «окно устарело» — данные не перечитываются')
      assert.equal((await dbContract(page, 'ctr-17')).signal_link, before17.signal_link, 'ссылка не тронута')
      assert.match(await badge(page).textContent(), /^противоречие: номер в папке не совпадает с номером договора$/, 'карточка прежняя')
      assert.deepEqual(errors.filter((e) => !/409/.test(e)), [])
    } finally { await close() }
  })

  it('подтверждение совпадения сохраняет связь без предложения запомнить название объекта', async () => {
    const { page, errors, close } = await open('ctr-2')
    try {
      const dialog = await openReview(page)
      assert.equal(await dialog.getByRole('checkbox', { name: /как название объекта/ }).count(), 0)
      await btn(dialog, 'Подтвердить').click()
      await closed(dialog)
      const [confirm] = await posts(page, '/confirm')
      assert.ok(confirm.body.nodeId)
      assert.equal(Object.hasOwn(confirm.body, 'rememberAlias'), false)
      assert.deepEqual(await page.evaluate(() => window.__signal.aliases), [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('текущая папка с мягким предупреждением (корпус, допсоглашение) подтверждается без выбора; «файл не виден» и противоречия подтвердить нельзя (текст — по причине)', async () => {
    // Корпус: ссылка есть, предложений нет — подтверждается текущая папка.
    let session = await open('ctr-14')
    try {
      const { page, errors } = session
      assert.equal(await badge(page).textContent(), 'корпус, очередь или секция не совпали — проверьте')
      const dialog = await openReview(page)
      assert.deepEqual(await chipsOf(dialog), ['Корпус, очередь или секция не совпали — проверьте'])
      assert.match(await folderColumn(dialog).innerText(), /корп\.9 \/ ДП 14-26/)
      await btn(dialog, 'Подтвердить').click()
      await closed(dialog)
      const [confirm] = await posts(page, '/confirm')
      assert.deepEqual({ nodeId: confirm.body.nodeId, replace: confirm.body.replace, expectedSignalLink: confirm.body.expectedSignalLink, rev: confirm.body.expectedRevision },
        { nodeId: node(3014), replace: false, expectedSignalLink: link(3014), rev: 7 })
      assert.equal((await dbContract(page, 'ctr-14')).signal_link, link(3014), 'ссылка та же: подтверждена текущая папка')
      assert.equal((await serverEntry(page, 'ctr-14')).lastResult.warning, 'building_mismatch')
      await page.waitForFunction(() => document.querySelector('.spr .spr-badge')?.textContent === 'сверено 23.11.2026')
      assert.deepEqual(errors, [])
    } finally { await session.close() }

    // С-41: папка допсоглашения у ДС — тоже мягкое предупреждение; подтвердить можно, ответ несёт причину.
    session = await open('ctr-21')
    try {
      const { page, errors } = session
      const dialog = await openReview(page)
      assert.deepEqual(await chipsOf(dialog), ['Папка относится к допсоглашению — проверьте'])
      assert.equal(await dialog.locator('.srd-chip.is-warn').count(), 1)
      await btn(dialog, 'Подтвердить').click()
      await closed(dialog)
      assert.equal((await serverEntry(page, 'ctr-21')).lastResult.warning, 'kind_mismatch')
      await page.waitForFunction(() => document.querySelector('.spr .spr-badge')?.textContent === 'сверено 23.11.2026')
      assert.deepEqual(errors, [])
    } finally { await session.close() }

    // Подтвердить нельзя: противоречия (текст — по причине), файл или папка не видны, противоречие у договора с предложением («Заменить»).
    const blocked = [
      ['ctr-19', ['номер в папке не совпадает с номером договора']],
      ['ctr-30', ['номер ДС не совпал с номером в названии папки']],
      ['ctr-18', ['файл не виден в Signal']],
      ['ctr-20', ['папка не видна в Signal']],
    ]
    for (const [id, chips] of blocked) {
      session = await open(id)
      try {
        const { page, errors } = session
        const dialog = await openReview(page)
        assert.deepEqual(await chipsOf(dialog), chips, id)
        assert.equal(await btn(dialog, 'Подтвердить').count(), 0, `${id}: подтвердить нельзя`)
        assert.equal(await btn(dialog, 'Заменить на предложенную').count(), 0, `${id}: предложений нет`)
        for (const name of ['Другая папка…', 'Позже']) assert.equal(await btn(dialog, name).count(), 1, `${id}: ${name}`)
        await page.keyboard.press('Escape')
        await closed(dialog)
        assert.equal((await calls(page, (c) => c.method === 'POST')).length, 0, id)
        assert.deepEqual(errors, [], id)
      } finally { await session.close() }
    }
    session = await open('ctr-17')
    try {
      const dialog = await openReview(session.page)
      assert.equal(await btn(dialog, 'Подтвердить').count(), 0, 'у договора с противоречием — «Заменить», не «Подтвердить»')
      assert.equal(await btn(dialog, 'Заменить на предложенную').count(), 1)
      assert.deepEqual(session.errors, [])
    } finally { await session.close() }
  })

  it('кандидат-папка допсоглашения у договора (флаг kind_mismatch): плашка «Папка допсоглашения, а не договора — проверьте», подтвердить можно, ответ несёт warning', async () => {
    const { page, errors, close } = await open('ctr-24')
    try {
      const dialog = await openReview(page)
      assert.deepEqual(await chipsOf(dialog), ['номер ДС совпал', 'Папка допсоглашения, а не договора — проверьте'])
      assert.equal(await dialog.locator('.srd-chip.is-warn').count(), 1)
      await btn(dialog, 'Подтвердить').click()
      await closed(dialog)
      const [confirm] = await posts(page, '/confirm')
      assert.equal(confirm.body.nodeId, node(3124))
      assert.equal((await serverEntry(page, 'ctr-24')).lastResult.warning, 'kind_mismatch')
      await page.waitForFunction(() => document.querySelector('.spr .spr-badge')?.textContent === 'сверено 23.11.2026')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('окно: «ДС: N» не считает сам ДП (С-7): без ДС — просто «ДП», с тремя — «ДС: 3» (в базе у ДП root_contract_id = id)', async () => {
    const { page, errors, close } = await open('ctr-4', '&contractsDivision=1')
    try {
      assert.equal(await page.evaluate(() => window.__fakeDb.contracts.find((c) => c.id === 'ctr-4').root_contract_id), 'ctr-4', 'сид — как в базе')
      const dialog = await openReview(page)
      const left = dialog.locator('.srd-col[aria-label="Договор"]')
      assert.match(await left.innerText(), /ДП · ID 4(?!\d)/, 'у ДП без ДС числа нет')
      assert.doesNotMatch(await left.innerText(), /ДС:/)
      await page.keyboard.press('Escape')
      await closed(dialog)
    } finally { await close() }
    const other = await open('ctr-2', '&contractsDivision=1')
    try {
      const dialog = await openReview(other.page)
      await other.page.waitForFunction(() => /ДС: \d/.test(document.querySelector('.srd-col[aria-label="Договор"]')?.textContent || ''))
      assert.match(await dialog.locator('.srd-col[aria-label="Договор"]').innerText(), /ДП · ДС: 3 · ID 2/, 'ctr-3, ДР-1 и 2: три ДС')
      assert.deepEqual([...errors, ...other.errors], [])
    } finally { await other.close() }
  })

  it('без права правки «Договоров» — «Сверить…» и окна нет, состояние и переход по ссылке остаются', async () => {
    // Право правки раздела (роль) и право правки сервера сверки: у карточки нет ни кнопок, ни предложения.
    for (const extra of ['&noEdit=contracts', '&canEdit=0', '&signalEdit=0']) {
      const view = await open('ctr-4', extra)
      try {
        const { page, errors } = view
        assert.equal(await badge(page).textContent(), 'папка не видна в Signal', extra)
        const path = spr(page).locator('a.spr-path')
        assert.equal(await path.getAttribute('href'), 'https://signal.su10.ru/folder/4-26', `${extra}: переход по ссылке остаётся`)
        assert.equal(await path.getAttribute('target'), '_blank', extra)
        assert.equal(await reviewButton(page).count(), 0, `${extra}: «Сверить…» нет`)
        assert.equal(await spr(page).locator('button', { hasText: 'Отвязать' }).count(), 0, extra)
        assert.equal(await page.locator('.srd-modal, .srd-overlay').count(), 0, `${extra}: окна нет`)
        assert.equal((await calls(page, (c) => c.method === 'POST' || c.path === '/api/signal/folders')).length, 0, extra)
        assert.deepEqual(errors, [], extra)
      } finally { await view.close() }

      // Предложение без права правки не показывается: как без Signal.
      const suggest = await open('ctr-2', extra)
      try {
        assert.equal((await rowOf(suggest.page).locator('.info-value').textContent()).trim(), '—', extra)
        assert.equal(await suggest.page.locator('.spr-badge, .srd-modal').count(), 0, extra)
        assert.deepEqual(suggest.errors, [], extra)
      } finally { await suggest.close() }
    }
  })

  it('телефон 390 px: окно на весь экран, договор и папка один под другим, без прокрутки вбок; фокус возвращается на «Сверить…»', async () => {
    const { page, errors, close } = await open('ctr-2', '', { viewport: PHONE })
    try {
      assert.equal(await noScroll(page), true)
      const trigger = await reviewButton(page).boundingBox()
      assert.ok(trigger.x >= 0 && trigger.x + trigger.width <= PHONE.width, '«Сверить…» на экране')
      assert.ok(trigger.height >= 28, 'палец попадает')
      const dialog = await openReview(page)
      assert.equal(await page.locator('.apop').count(), 0, 'на телефоне — самостоятельное окно, не у значка')
      const geo = await page.evaluate(() => {
        const r = document.querySelector('.srd-modal').getBoundingClientRect()
        const [a, b] = [...document.querySelectorAll('.srd-col')].map((c) => c.getBoundingClientRect())
        return { x: r.x, y: r.y, w: r.width, h: r.height, vw: window.innerWidth, vh: window.innerHeight, stacked: b.top >= a.bottom - 1 && Math.abs(a.left - b.left) < 2 }
      })
      assert.deepEqual([geo.x, geo.y, geo.w, geo.h], [0, 0, geo.vw, geo.vh], 'на весь экран')
      assert.equal(geo.stacked, true, 'договор и папка — один под другим')
      assert.equal(await noScroll(page), true, 'с окном — тоже без прокрутки вбок')
      const buttons = await dialog.locator('.srd-actions .srd-btn').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))
      assert.ok(buttons.length >= 4 && buttons.every((h) => h >= 40), `кнопки под палец: ${buttons}`)

      await page.keyboard.press('Escape')
      await closed(dialog)
      await page.waitForFunction(() => document.activeElement?.closest('.spr') && document.activeElement.textContent === 'Сверить…')
      assert.equal(await focusedText(page), 'Сверить…', 'фокус вернулся на кнопку карточки')
      assert.equal(await page.locator('.info-row', { hasText: 'Путь к Signal' }).count(), 1, 'остались в карточке договора')
      assert.equal(await noScroll(page), true)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
