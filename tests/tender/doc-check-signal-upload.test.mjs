// «Экспортировать в Signal» у файла заявки на проверку ДП/ДС: значок и окно загрузки в Chromium (стенд tests/tender/ui,
// route=/doc-check-requests&docCheck=1, у dcr-2 — два файла; сервер — signal-fake.js и signal-upload-fake.js). План загрузки, К-12:
//   • значок — во всех частях, только после успешного ответа контекста; контекст — один раз на окно заявки; иначе значка нет;
//   • окно: путь, дерево только папок, цепочка новых папок до пяти («✕» убирает последнюю), имя в Signal, «Сейчас: … будет заменена»;
//   • загрузка: тело запроса, ход «Загрузка в Signal…» (окно не закрывается), итог и ↗, противоречие, «Открыть в реестре»;
//   • отказ: шаг и причина, «Повторить» / «Проверить» с тем же ключом, «Данные изменились» — новый ключ, свободное имя «(2)»;
//   • телефон 390px: окно на весь экран, кнопки 40px. Окно сверки (общее дерево SignalTree) — tests/tender/contracts-signal.test.mjs.
// Сервер и база — tests/osp-api/signal-upload*.test.mjs. Люди и файлы вымышленные.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()

describe('Экспорт файла заявки в Signal в браузере', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 300000 }, () => {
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

  const openPage = async (extra = '', viewport = { width: 1500, height: 950 }) => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    await page.goto(`${stand.url}?route=/doc-check-requests&docCheck=1&latency=0${extra}`)
    await page.locator('.dc-board, .dc-error').first().waitFor({ timeout: 120000 })
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  const openCard = async (page, id) => {
    await page.locator(`.dc-column .dc-card[data-id="${id}"]`).first().click()
    const modal = page.locator('.dc-detail-modal')
    await modal.waitFor()
    await modal.locator('.dc-file').first().waitFor()
    return modal
  }
  const icons = (modal) => modal.locator('button[title="Экспортировать в Signal"]')
  const calls = (page, re) => page.evaluate((src) => window.__signal.calls.filter((c) => new RegExp(src).test(`${c.method} ${c.path}`)), re.source)
  const dialog = (page) => page.locator('.srd-up-modal')
  const DP_FILE = 'ДП СУ2-001.pdf'
  const CONCEPT_FILE = 'Понятийное соглашение СУ2.pdf'
  const iconFor = (modal, name) => modal.locator(`button[aria-label="Экспортировать в Signal: ${name}"]`)
  const openExport = async (page, modal, name = DP_FILE) => {
    await iconFor(modal, name).click()
    const d = dialog(page)
    await d.waitFor()
    return d
  }
  const pickFolder = async (d, names) => {
    for (const name of names.slice(0, -1)) await d.locator('.srd-tree-row', { hasText: name }).first().locator('button[aria-expanded]').click()
    const last = names.at(-1)
    await d.getByRole('button', { name: `Выбрать папку ${last}` }).click()
  }

  it('без загрузки на сервере и без контекста значка нет; ошибок на странице нет', async () => {
    for (const extra of ['', '&signal=1', '&signal=1&signalUpload=1&signalUploadOff=1']) {
      const { page, errors, close } = await openPage(extra)
      try {
        const modal = await openCard(page, 'dcr-2')
        await page.waitForTimeout(300)
        assert.equal(await icons(modal).count(), 0, extra)
        assert.deepEqual(errors, [], extra)
      } finally { await close() }
    }
  })

  it('значок у каждого файла после ответа контекста; контекст — один раз на окно заявки; подпись с именем файла', async () => {
    const { page, errors, close } = await openPage('&signal=1&signalUpload=1')
    try {
      const modal = await openCard(page, 'dcr-2')
      await icons(modal).first().waitFor()
      const files = await modal.locator('.dc-file').count()
      assert.equal(await icons(modal).count(), files)
      assert.equal(await iconFor(modal, DP_FILE).count(), 1)
      assert.equal(await modal.locator('.dc-files-part[data-part="files"] button[title="Экспортировать в Signal"]').count(), 1)
      assert.equal(await modal.locator('.dc-files-part[data-part="concept"] button[title="Экспортировать в Signal"]').count(), 1, 'и у понятийного соглашения')
      await modal.getByRole('tab', { name: /^История/ }).click()
      await modal.getByRole('tab', { name: /^Общая/ }).click()
      await icons(modal).first().waitFor()
      assert.equal((await calls(page, /^GET \/api\/signal\/requests\/[^/]+\/upload$/)).length, 1, 'контекст — один раз')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('окно: дерево только папок, путь с новыми папками, цепочка до пяти, имена проверяются сразу; загрузка — итог, ↗ и реестр', async () => {
    const { page, errors, close } = await openPage('&signal=1&signalUpload=1')
    try {
      const modal = await openCard(page, 'dcr-2')
      await icons(modal).first().waitFor()
      const d = await openExport(page, modal)
      assert.equal(await d.locator('.srd-title').textContent(), 'Экспорт в Signal')
      assert.match(await d.locator('.srd-up-file').textContent(), /ДП СУ2-001\.pdf.*договор ID 2080/)
      assert.equal(await d.locator('.srd-up-current').count(), 0, 'ссылки нет — строки «Сейчас» нет')
      assert.equal(await d.getByRole('button', { name: 'Загрузить файл' }).isDisabled(), true, 'без папки загрузить нельзя')
      assert.equal(await d.getByRole('button', { name: 'Новая папка' }).isDisabled(), true)
      await pickFolder(d, ['Альфа', 'Договоры'])
      assert.match(await d.locator('.srd-up-path').textContent(), /Альфа \/ Договоры/)
      assert.equal(await d.locator('.srd-tree-row.is-selected').count(), 1)
      // цепочка: «a/b» — ошибка сразу, «Добавить» недоступна; годное имя — звено «новая»; «✕» убирает последнее
      await d.getByRole('button', { name: 'Новая папка' }).click()
      const draft = d.getByLabel('Имя новой папки')
      await draft.fill('a/b')
      assert.match(await d.locator('.srd-up-err').first().textContent(), /«\/»/)
      assert.equal(await d.getByRole('button', { name: 'Добавить' }).isDisabled(), true)
      await draft.fill('2026')
      await d.getByRole('button', { name: 'Добавить' }).click()
      for (const n of ['3', '4', '5', '6']) {
        await d.getByRole('button', { name: 'Новая папка' }).click()
        await d.getByLabel('Имя новой папки').fill(`Папка ${n}`)
        await d.getByLabel('Имя новой папки').press('Enter')
      }
      assert.equal(await d.locator('.srd-up-link').count(), 5)
      assert.equal(await d.getByRole('button', { name: 'Новая папка' }).isDisabled(), true, 'шестое звено нельзя')
      assert.equal(await d.locator('.srd-up-path .srd-up-new').count(), 5)
      for (let i = 0; i < 4; i++) await d.locator('.srd-up-drop').click()
      assert.deepEqual(await d.locator('.srd-up-link .srd-path').allTextContents(), ['2026'])
      // имя в Signal: по умолчанию — имя файла; пустое — ошибка
      const name = d.getByLabel('Имя в Signal')
      assert.equal(await name.inputValue(), 'ДП СУ2-001.pdf')
      await name.fill('  ')
      assert.equal(await d.getByRole('button', { name: 'Загрузить файл' }).isDisabled(), true)
      await name.fill('Договор СУ2-001.pdf')
      await d.getByRole('button', { name: 'Загрузить файл' }).click()
      await d.locator('.srd-notice').waitFor()
      assert.match(await d.locator('.srd-notice').textContent(), /Файл загружен в Signal и привязан к договору ID 2080/)
      assert.match(await d.locator('.srd-up-out').getAttribute('href'), /^https:\/\/signal\.su10\.ru\//)
      assert.equal(await d.locator('.srd-up-out').getAttribute('target'), '_blank')
      assert.equal(await d.getByRole('link', { name: 'Открыть в реестре' }).getAttribute('href'), '/contracts/registry?id=2080')
      const [post] = await calls(page, /^POST \/api\/signal\/requests\/dcr-2\/upload$/)
      assert.deepEqual({ ...post.body, idempotencyKey: '•' }, {
        documentId: 'dcr-file-1', parentNodeId: '00000000-0000-4000-8000-000000000903', newPath: ['2026'], fileName: 'Договор СУ2-001.pdf',
        idempotencyKey: '•', expectedSignalLink: null, link: true,
      })
      assert.match(post.body.idempotencyKey, /^[0-9a-f-]{36}$/)
      const folderCalls = await calls(page, /^GET \/api\/signal\/requests\/dcr-2\/upload\/folders$/)
      assert.deepEqual(folderCalls.map((c) => c.query), ['', '?parentId=00000000-0000-4000-8000-000000000901'], 'дерево — по раскрытию')
      await d.getByRole('button', { name: 'Готово' }).click()
      await dialog(page).waitFor({ state: 'detached' })
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), `Экспортировать в Signal: ${DP_FILE}`, 'фокус — на значок')
      // следующая загрузка из того же окна заявки: ссылка уже есть — отметка «Привязать» снята; поставили — «Сейчас: … будет заменена»
      const d2 = await openExport(page, modal, CONCEPT_FILE)
      const choice = d2.getByRole('checkbox', { name: /Привязать к договору ID 2080/ })
      assert.equal(await choice.isChecked(), false)
      assert.equal(await d2.locator('.srd-up-current').count(), 0)
      assert.match(await d2.locator('.srd-up-nolink').textContent(), /Ссылка договора не изменится/)
      await choice.check()
      assert.match(await d2.locator('.srd-up-current').textContent(), /Сейчас: .*После загрузки ссылка будет заменена/)
      await pickFolder(d2, ['Альфа', 'Акты'])
      await d2.getByRole('button', { name: 'Загрузить файл' }).click()
      await d2.locator('.srd-notice').waitFor()
      const posts = await calls(page, /^POST \/api\/signal\/requests\/dcr-2\/upload$/)
      assert.match(posts[1].body.expectedSignalLink, /^https:\/\/signal\.su10\.ru\//)
      assert.equal(posts[1].body.link, true)
      assert.equal((await calls(page, /^GET \/api\/signal\/requests\/[^/]+\/upload$/)).length, 1)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('ход и отказы: окно не закрывается во время загрузки; «Повторить» и «Проверить» — тот же ключ; «Данные изменились» — новый; свободное имя', async () => {
    const { page, errors, close } = await openPage('&signal=1&signalUpload=1&signalUploadLink=1')
    try {
      const modal = await openCard(page, 'dcr-2')
      await icons(modal).first().waitFor()
      const d = await openExport(page, modal)
      await d.getByRole('checkbox', { name: /Привязать к договору/ }).check()
      assert.match(await d.locator('.srd-up-current').textContent(), /Сейчас: Альфа \/ Договоры \/ ДП СУ2-001\. После загрузки ссылка будет заменена/)
      await pickFolder(d, ['Альфа', 'Акты'])
      await page.evaluate(() => {
        window.__signalUpload.next.push(
          { status: 503, body: { error: 'Signal временно недоступен — повторите позже', code: 'signal_unavailable', step: 'upload' } },
          { status: 409, body: { error: 'Загрузка ещё идёт', code: 'upload_in_progress', step: null } },
          { status: 409, body: { error: 'В папке Signal уже есть файл с таким именем — выберите другое', code: 'name_taken', step: 'check', suggestedName: 'ДП СУ2-001 (2).pdf' } },
          { status: 409, body: { error: 'Данные изменились — откройте окно заново', code: 'stale' } },
        )
        window.__signalUpload.hold()
      })
      await d.getByRole('button', { name: 'Загрузить файл' }).click()
      await d.getByRole('status').filter({ hasText: 'Загрузка в Signal…' }).waitFor()
      assert.equal(await d.getByRole('button', { name: 'Закрыть' }).isDisabled(), true)
      await page.keyboard.press('Escape')
      await page.mouse.click(5, 5)
      assert.equal(await dialog(page).count(), 1, 'во время загрузки окно не закрывается')
      await page.evaluate(() => window.__signalUpload.release())
      await d.getByRole('alert').waitFor()
      assert.match(await d.getByRole('alert').textContent(), /Загрузка файла: Signal временно недоступен/)
      await d.getByRole('button', { name: 'Повторить' }).click()
      await d.getByRole('alert').filter({ hasText: 'Загрузка ещё идёт' }).waitFor()
      await d.getByRole('button', { name: 'Проверить' }).click()
      await d.getByRole('alert').filter({ hasText: 'уже есть файл' }).waitFor()
      let posts = await calls(page, /^POST \/api\/signal\/requests\/dcr-2\/upload$/)
      assert.equal(new Set(posts.map((p) => p.body.idempotencyKey)).size, 1, '«Повторить» и «Проверить» — тот же ключ')
      await d.getByRole('button', { name: 'Взять «ДП СУ2-001 (2).pdf»' }).click()
      assert.equal(await d.getByLabel('Имя в Signal').inputValue(), 'ДП СУ2-001 (2).pdf')
      await d.getByRole('button', { name: 'Загрузить файл' }).click()
      await d.getByRole('status').filter({ hasText: 'Данные договора обновлены' }).waitFor()
      await d.getByRole('button', { name: 'Загрузить файл' }).click()
      await d.locator('.srd-notice').filter({ hasText: 'Файл загружен' }).waitFor()
      posts = await calls(page, /^POST \/api\/signal\/requests\/dcr-2\/upload$/)
      assert.equal(posts.length, 5)
      assert.notEqual(posts[3].body.idempotencyKey, posts[0].body.idempotencyKey, 'другое имя — новый ключ')
      assert.notEqual(posts[4].body.idempotencyKey, posts[3].body.idempotencyKey, 'после «Данные изменились» — новый ключ')
      assert.equal((await calls(page, /^GET \/api\/signal\/requests\/[^/]+\/upload$/)).length, 2, 'контекст перечитан после stale')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('без привязки: отметка снята — тело link: false, итог «без привязки», ссылка в окне прежняя; без поддержки в базе отметки нет', async () => {
    const { page, errors, close } = await openPage('&signal=1&signalUpload=1&signalUploadLink=1')
    try {
      const modal = await openCard(page, 'dcr-2')
      await icons(modal).first().waitFor()
      const d = await openExport(page, modal, CONCEPT_FILE)
      assert.equal(await d.getByRole('checkbox', { name: /Привязать к договору ID 2080 — заменить ссылку Signal/ }).isChecked(), false)
      await pickFolder(d, ['Альфа', 'Акты'])
      await d.getByRole('button', { name: 'Загрузить файл' }).click()
      await d.locator('.srd-notice').waitFor()
      assert.match(await d.locator('.srd-notice').textContent(), /Файл загружен в Signal без привязки к договору — ссылка договора прежняя/)
      assert.doesNotMatch(await d.locator('.srd-notice').getAttribute('class'), /is-warn/)
      const [post] = await calls(page, /^POST \/api\/signal\/requests\/dcr-2\/upload$/)
      assert.equal(post.body.link, false)
      await d.getByRole('button', { name: 'Готово' }).click()
      // ссылка договора в окне заявки не сменилась: следующая загрузка ждёт прежнюю
      const d2 = await openExport(page, modal)
      await d2.getByRole('checkbox', { name: /Привязать к договору/ }).check()
      assert.match(await d2.locator('.srd-up-current').textContent(), /Альфа \/ Договоры \/ ДП СУ2-001/)
      assert.deepEqual(errors, [])
    } finally { await close() }
    const old = await openPage('&signal=1&signalUpload=1&signalUploadNoChoice=1')
    try {
      const modal = await openCard(old.page, 'dcr-2')
      await icons(modal).first().waitFor()
      const d = await openExport(old.page, modal)
      assert.equal(await d.getByRole('checkbox').count(), 0, 'база без 20270312 — отметки нет')
      await pickFolder(d, ['Альфа', 'Акты'])
      await d.getByRole('button', { name: 'Загрузить файл' }).click()
      await d.locator('.srd-notice').waitFor()
      const [post] = await calls(old.page, /^POST \/api\/signal\/requests\/dcr-2\/upload$/)
      assert.equal('link' in post.body, false)
    } finally { await old.close() }
  })

  it('противоречие (Р-9) и «загружен, но не привязан»: итог с предупреждением', async () => {
    const { page, close } = await openPage('&signal=1&signalUpload=1')
    try {
      const modal = await openCard(page, 'dcr-2')
      await icons(modal).first().waitFor()
      await page.evaluate(() => window.__signalUpload.next.push(
        { status: 200, body: { status: 'linked', itemId: 'i1', url: 'https://signal.su10.ru/x', contract: { id: 'k-dcr-2', displayId: 2080 },
          conflict: { reason: 'number_mismatch', text: 'номер в названии папки не совпал с номером договора' } } },
        { status: 200, body: { status: 'uploaded_not_linked', itemId: 'i2', url: 'https://signal.su10.ru/y', contract: { id: 'k-dcr-2', displayId: 2080 }, conflict: null } },
      ))
      let d = await openExport(page, modal)
      await pickFolder(d, ['Альфа', 'Акты'])
      await d.getByRole('button', { name: 'Загрузить файл' }).click()
      await d.locator('.srd-notice').waitFor()
      assert.match(await d.locator('.srd-notice').textContent(), /Связь записана, но Signal видит противоречие: номер в названии папки не совпал с номером договора/)
      assert.match(await d.locator('.srd-notice').getAttribute('class'), /is-warn/)
      await d.getByRole('button', { name: 'Готово' }).click()
      d = await openExport(page, modal)
      await pickFolder(d, ['Альфа', 'Акты'])
      await d.getByRole('button', { name: 'Загрузить файл' }).click()
      await d.locator('.srd-notice').waitFor()
      assert.match(await d.locator('.srd-notice').textContent(), /Файл загружен, но ссылка договора за это время изменилась — не привязан/)
    } finally { await close() }
  })

  it('телефон 390px: окно на весь экран, кнопки 40px, значок у файла — 40px', async () => {
    const { page, errors, close } = await openPage('&signal=1&signalUpload=1', { width: 390, height: 844 })
    try {
      const modal = await openCard(page, 'dcr-2')
      await icons(modal).first().waitFor()
      const icon = await icons(modal).first().boundingBox()
      assert.ok(icon.height >= 39 && icon.width >= 39, `значок ${icon.width}×${icon.height}`)
      const d = await openExport(page, modal)
      const box = await d.boundingBox()
      assert.ok(Math.abs(box.width - 390) <= 1 && box.height >= 840, `окно ${box.width}×${box.height}`)
      for (const name of ['Загрузить файл', 'Отмена']) {
        const b = await d.getByRole('button', { name }).boundingBox()
        assert.ok(b.height >= 39, `${name}: ${b.height}`)
      }
      const overlayZ = await page.evaluate(() => Number(getComputedStyle(document.querySelector('.srd-up-overlay')).zIndex))
      const modalZ = await page.evaluate(() => Number(getComputedStyle(document.querySelector('.modal-overlay') || document.body).zIndex) || 0)
      assert.ok(overlayZ > modalZ, `окно Signal выше окна заявки: ${overlayZ} > ${modalZ}`)
      await pickFolder(d, ['Альфа', 'Договоры', 'ДП СУ2-001'])
      await d.getByRole('button', { name: 'Загрузить файл' }).click()
      await d.locator('.srd-notice').waitFor()
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})
