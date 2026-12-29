// «Экспортировать в Signal» у файла заявки на проверку ДП/ДС: значок и окно загрузки «как проводник» в Chromium (стенд tests/tender/ui,
// route=/doc-check-requests&docCheck=1, у dcr-2 — два файла; сервер — signal-fake.js и signal-upload-fake.js). План загрузки, К-12; B3:
//   • значок — во всех частях, только после успешного ответа контекста; контекст — один раз на окно заявки; иначе значка нет;
//   • окно: крошки и «Вверх», дерево папок слева, содержимое справа (подпапки «1, 2, 10, 11», затем файлы со значком расширения; файл выбрать
//     нельзя), цепочка новых папок до пяти («✕» убирает последнюю), «Имя в Signal», «Сейчас: … будет заменена»;
//   • совпадение имени: подсветка файла и «Взять «… (2)»» до загрузки; 409 name_taken + suggestedName (имя заняли после снимка);
//   • загрузка: тело запроса, ход «Загрузка в Signal…» (окно не закрывается), итог и ↗, противоречие, «Открыть в реестре»;
//   • отказ: шаг и причина, «Повторить» / «Проверить» с тем же ключом, смена папки и «Данные изменились» — новый ключ;
//   • старая база и сбой чтения: «Список файлов недоступен» без ошибок консоли; курсор прежнего вида — список читается с начала;
//   • телефон 390px — одна панель, обе темы. Окно сверки (общее дерево SignalTree) — tests/tender/contracts-signal.test.mjs.
// Сервер и база — tests/osp-api/signal-upload*.test.mjs. Люди и файлы вымышлены.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()

// Цвет в виде [r, g, b, a] (0–255): rgb(), rgba() и color(srgb …) — так Chromium отдаёт результат color-mix().
const rgbaOf = (css) => {
  const s = String(css).trim()
  let m = /^rgba?\(([^)]+)\)$/.exec(s)
  if (m) { const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] ?? 1] }
  m = /^color\(srgb ([^)]+)\)$/.exec(s)
  if (m) { const p = m[1].split(/[\s/]+/).filter(Boolean).map(Number); return [p[0] * 255, p[1] * 255, p[2] * 255, p[3] ?? 1] }
  throw new Error(`цвет не разобран: ${css}`)
}
const lum = ([r, g, b]) => { const f = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b) }
const contrast = (fg, bg) => { const [hi, lo] = [lum(rgbaOf(fg)), lum(rgbaOf(bg))].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05) }

describe('Экспорт файла заявки в Signal в браузере', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  const openPage = async (extra = '', viewport = { width: 1500, height: 950 }, theme = null) => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    await page.goto(`${stand.url}?route=/doc-check-requests&docCheck=1&latency=0${extra}`)
    await page.locator('.dc-board, .dc-error').first().waitFor({ timeout: 120000 })
    // Стенд не подключает ThemeProvider: тему ставим на <html> после загрузки (addInitScript выполнился бы, когда documentElement ещё null).
    if (theme) await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  const openCard = async (page, id) => {
    await page.locator(`.dc-column .dc-card[data-id="${id}"]`).first().click()
    const modal = page.locator('.dc-detail-modal')
    await modal.waitFor()
    await modal.locator('.dcr-doc-chip').first().waitFor()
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
  const list = (d) => d.getByRole('region', { name: 'Содержимое папки' })
  const tree = (d) => d.getByRole('region', { name: 'Папки Signal' })
  const crumbs = (d) => d.getByRole('navigation', { name: 'Путь в Signal' })
  const dest = (d) => d.locator('.sgx-dest')
  // Список справа прочитан: ни «Загрузка…», ни «Загрузка списка файлов…» (строки role="status") больше нет.
  const settle = (d) => d.page().waitForFunction(() => !document.querySelector('.sgx-list [role="status"]'))
  // Заходим в папки по списку справа: «Альфа» → «Акты» (как проводником).
  const pickFolder = async (d, names) => {
    for (const name of names) {
      await list(d).getByRole('button', { name, exact: true }).click()
      await crumbs(d).getByRole('button', { name, exact: true }).waitFor()
      await settle(d)
    }
  }
  const rowNames = async (d) => { await settle(d); return list(d).locator('tbody tr .sgx-name > span:last-of-type').allTextContents() }
  const sendBody = async (page, n = 0) => (await calls(page, /^POST \/api\/signal\/requests\/dcr-2\/upload$/))[n].body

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
      const files = await modal.locator('.dcr-doc-chip').count()
      assert.equal(await icons(modal).count(), files)
      assert.equal(await iconFor(modal, DP_FILE).count(), 1)
      assert.equal(await modal.locator('.rq-part[data-section="files"] button[title="Экспортировать в Signal"]').count(), 1)
      assert.equal(await modal.locator('.rq-part[data-section="concept"] button[title="Экспортировать в Signal"]').count(), 1, 'и у понятийного соглашения')
      await modal.getByRole('tab', { name: /^История/ }).click()
      await modal.getByRole('tab', { name: /^Общая/ }).click()
      await icons(modal).first().waitFor()
      assert.equal((await calls(page, /^GET \/api\/signal\/requests\/[^/]+\/upload$/)).length, 1, 'контекст — один раз')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('проводник: папка не выбрана заранее; подпапки «1, 2, 10, 11» по порядку сервера, затем файлы со значком расширения; файл выбрать нельзя; «Вверх» и крошки', async () => {
    const { page, errors, close } = await openPage('&signal=1&signalUpload=1')
    try {
      const modal = await openCard(page, 'dcr-2')
      await icons(modal).first().waitFor()
      const d = await openExport(page, modal)
      assert.equal(await d.locator('.srd-title').textContent(), 'Экспорт в Signal')
      assert.match(await d.locator('.srd-up-file').textContent(), /ДП СУ2-001\.pdf.*договор ID 2080/)
      assert.equal(await d.locator('.srd-up-current').count(), 0, 'ссылки нет — строки «Сейчас» нет')
      // Предвыбора нет: загрузить и добавить папку нельзя, путь — подсказка; слева дерево, справа верхний уровень объекта.
      assert.equal(await d.getByRole('button', { name: 'Загрузить файл' }).isDisabled(), true)
      assert.equal(await d.getByRole('button', { name: 'Новая папка' }).isDisabled(), true)
      assert.equal(await d.getByRole('button', { name: 'На уровень вверх' }).isDisabled(), true)
      assert.match(await crumbs(d).textContent(), /Выберите папку/)
      assert.match(await dest(d).textContent(), /Выберите папку в Signal/)
      await list(d).getByRole('button', { name: 'Альфа', exact: true }).waitFor()
      assert.deepEqual(await rowNames(d), ['Альфа'])
      assert.equal(await tree(d).getByRole('button', { name: 'Альфа', exact: true }).count(), 1)
      // Вошли в «Альфа»: папка назначения — она; подпапки идут как отдал сервер («1, 2, 10, 11», затем «Акты»…).
      await list(d).getByRole('button', { name: 'Альфа', exact: true }).click()
      await list(d).getByRole('button', { name: 'Договоры', exact: true }).waitFor()
      assert.deepEqual(await rowNames(d), ['1', '2', '10', '11', 'Акты', 'Договоры', 'Много папок'])
      assert.match(await dest(d).textContent(), /Загрузить в: Альфа/)
      assert.equal(await d.getByRole('button', { name: 'Загрузить файл' }).isEnabled(), true)
      assert.equal(await d.getByRole('button', { name: 'Новая папка' }).isEnabled(), true)
      assert.equal(await crumbs(d).getByRole('button', { name: 'Альфа' }).getAttribute('aria-current'), 'location')
      // «Акты»: подпапок нет; файлы — по порядку «Акт 1, 2, 10», значок расширения и тип; у строки файла нет действий.
      await pickFolder(d, ['Акты'])
      assert.deepEqual(await rowNames(d), ['Акт 1.pdf', 'Акт 2.pdf', 'Акт 10.pdf', 'Схема узла.dwg', 'Смета.xlsx', 'Пояснительная записка'])
      assert.deepEqual(await list(d).locator('tbody tr .sgx-ext').allTextContents(), ['PDF', 'PDF', 'PDF', 'DWG', 'XLSX', '—'])
      assert.deepEqual(await list(d).locator('tbody tr td:nth-child(2)').allTextContents(), ['Файл PDF', 'Файл PDF', 'Файл PDF', 'Файл DWG', 'Файл XLSX', 'Файл'])
      const fileRow = list(d).locator('tr.sgx-row-file').first()
      assert.equal(await fileRow.getAttribute('aria-disabled'), 'true')
      assert.equal(await list(d).locator('tr.sgx-row-file button, tr.sgx-row-file a, tr.sgx-row-file input, tr.sgx-row-file [tabindex]').count(), 0, 'у файла нет ни кнопки, ни ссылки')
      const before = { dest: await dest(d).textContent(), crumbs: await crumbs(d).textContent(), rows: await rowNames(d) }
      await fileRow.click({ force: true })
      await fileRow.dblclick({ force: true })
      await page.keyboard.press('Enter')
      assert.deepEqual({ dest: await dest(d).textContent(), crumbs: await crumbs(d).textContent(), rows: await rowNames(d) }, before, 'файл не выбирается и не открывается')
      assert.equal(await d.getByRole('button', { name: 'Загрузить файл' }).isEnabled(), true)
      // «Вверх» — в «Альфа», затем до верхнего уровня; в дереве текущая папка подсвечена.
      assert.equal(await tree(d).locator('.sgx-tree-btn.is-current').textContent(), 'Акты')
      await d.getByRole('button', { name: 'На уровень вверх' }).click()
      assert.match(await dest(d).textContent(), /Загрузить в: Альфа/)
      await d.getByRole('button', { name: 'На уровень вверх' }).click()
      assert.deepEqual(await rowNames(d), ['Альфа'])
      assert.equal(await d.getByRole('button', { name: 'На уровень вверх' }).isDisabled(), true)
      // Дерево: раскрыть «Договоры» стрелкой, открыть «ДП СУ2-001» из дерева — папка справа и в крошках.
      assert.equal(await tree(d).getByRole('button', { name: 'Свернуть «Альфа»' }).count(), 1, 'в «Альфа» входили — ветка раскрыта')
      await tree(d).getByRole('button', { name: 'Развернуть «Договоры»' }).click()
      await tree(d).getByRole('button', { name: 'ДП СУ2-001', exact: true }).click()
      assert.deepEqual(await crumbs(d).locator('.sgx-crumb').allTextContents(), ['Альфа', 'Договоры', 'ДП СУ2-001'])
      assert.match(await dest(d).textContent(), /Загрузить в: Альфа \/ Договоры \/ ДП СУ2-001/)
      // Список папок читается по раскрытию и входу, файлы — по входу в папку; файлов в ответе папок нет.
      const folderCalls = (await calls(page, /^GET \/api\/signal\/requests\/dcr-2\/upload\/folders$/)).map((c) => c.query)
      assert.deepEqual(folderCalls.slice(0, 2), ['', '?parentId=00000000-0000-4000-8000-000000000901'])
      const fileCalls = (await calls(page, /^GET \/api\/signal\/requests\/dcr-2\/upload\/files$/)).map((c) => c.query)
      assert.ok(fileCalls.includes('?parent=00000000-0000-4000-8000-000000000902'))
      assert.equal(fileCalls.length, new Set(fileCalls).size, 'файлы папки читаются один раз')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('совпадение имени: файл с тем же именем подсвечен, «Взять «… (2)»» — до загрузки; после принятия подсказки нет', async () => {
    const { page, errors, close } = await openPage('&signal=1&signalUpload=1')
    try {
      const modal = await openCard(page, 'dcr-2')
      await icons(modal).first().waitFor()
      const d = await openExport(page, modal)
      await pickFolder(d, ['Альфа', 'Акты'])
      assert.equal(await d.locator('.sgx-hint').count(), 0, 'в «Актах» файла с таким именем нет')
      await d.getByRole('button', { name: 'На уровень вверх' }).click()
      await pickFolder(d, ['Договоры'])
      const hint = d.locator('.sgx-hint')
      await hint.waitFor()
      assert.match(await hint.textContent(), /В этой папке уже есть «ДП СУ2-001\.pdf»/)
      assert.equal(await list(d).locator('tr.sgx-row-file.is-same').count(), 1)
      assert.match(await list(d).locator('tr.sgx-row-file.is-same').textContent(), /ДП СУ2-001\.pdf.*то же имя/)
      assert.equal(await list(d).locator('tr.sgx-row-file:not(.is-same)').count(), 1)
      // Регистр и пробелы по краям не важны — так же сравнивает сервер.
      await d.getByLabel('Имя в Signal').fill('  дп су2-001.PDF ')
      assert.equal(await hint.count(), 1)
      await d.getByLabel('Имя в Signal').fill('ДП СУ2-001.pdf')
      await hint.getByRole('button', { name: 'Взять «ДП СУ2-001 (2).pdf»' }).click()
      assert.equal(await d.getByLabel('Имя в Signal').inputValue(), 'ДП СУ2-001 (2).pdf')
      assert.equal(await d.locator('.sgx-hint').count(), 0)
      assert.equal(await list(d).locator('tr.sgx-row-file.is-same').count(), 0)
      // Другое имя — подсказки нет; в новой папке (цепочка) совпадений быть не может.
      await d.getByLabel('Имя в Signal').fill('ДП СУ2-001.pdf')
      assert.equal(await d.locator('.sgx-hint').count(), 1)
      await d.getByRole('button', { name: 'Новая папка' }).click()
      await d.getByLabel('Имя новой папки').fill('2026')
      await d.getByRole('button', { name: 'Добавить' }).click()
      assert.equal(await d.locator('.sgx-hint').count(), 0, 'в новой папке файлов нет')
      assert.match(await list(d).textContent(), /Новая папка «2026» пуста\. Она будет создана при загрузке\./)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('цепочка новых папок до пяти, имена проверяются сразу; загрузка — тело запроса, итог, ↗ и реестр', async () => {
    const { page, errors, close } = await openPage('&signal=1&signalUpload=1')
    try {
      const modal = await openCard(page, 'dcr-2')
      await icons(modal).first().waitFor()
      const d = await openExport(page, modal)
      await pickFolder(d, ['Альфа', 'Договоры'])
      assert.match(await dest(d).textContent(), /Загрузить в: Альфа \/ Договоры/)
      // цепочка: «a/b» — ошибка сразу, «Добавить» недоступна; имя существующей подпапки — «откройте её»; годное имя — звено «новая»
      await d.getByRole('button', { name: 'Новая папка' }).click()
      const draft = d.getByLabel('Имя новой папки')
      await draft.fill('a/b')
      assert.match(await d.locator('.srd-up-err').first().textContent(), /«\/»/)
      assert.equal(await d.getByRole('button', { name: 'Добавить' }).isDisabled(), true)
      await draft.fill('дп су2-001')
      assert.match(await d.locator('.srd-up-err').first().textContent(), /«дп су2-001» уже есть в этой папке — откройте её/)
      assert.equal(await d.getByRole('button', { name: 'Добавить' }).isDisabled(), true)
      await draft.press('Enter')
      assert.equal(await crumbs(d).locator('.srd-up-new').count(), 0, 'Enter не добавляет звено с ошибкой')
      await draft.fill('2026')
      await d.getByRole('button', { name: 'Добавить' }).click()
      for (const n of ['3', '4', '5', '6']) {
        await d.getByRole('button', { name: 'Новая папка' }).click()
        await d.getByLabel('Имя новой папки').fill(`Папка ${n}`)
        await d.getByLabel('Имя новой папки').press('Enter')
      }
      assert.equal(await crumbs(d).locator('.srd-up-new').count(), 5)
      assert.equal(await d.getByRole('button', { name: 'Новая папка' }).isDisabled(), true, 'шестое звено нельзя')
      assert.match(await d.locator('.srd-muted', { hasText: 'Не больше 5 новых папок' }).textContent(), /Не больше 5/)
      // «✕» убирает последнее звено; «Вверх» — тоже (пока цепочка не пуста), затем выходит из папки
      for (let i = 0; i < 3; i++) await d.locator('.sgx-crumb-drop').click()
      assert.deepEqual(await crumbs(d).locator('.sgx-crumb-new .sgx-crumb').allTextContents(), ['2026', 'Папка 3'])
      await d.getByRole('button', { name: 'На уровень вверх' }).click()
      await d.getByRole('button', { name: 'На уровень вверх' }).click()
      assert.equal(await crumbs(d).locator('.srd-up-new').count(), 0)
      assert.match(await dest(d).textContent(), /Загрузить в: Альфа \/ Договоры$/)
      await d.getByRole('button', { name: 'Новая папка' }).click()
      await d.getByLabel('Имя новой папки').fill('2026')
      await d.getByLabel('Имя новой папки').press('Enter')
      assert.match(await dest(d).textContent(), /Загрузить в: Альфа \/ Договоры \/ 2026 \(новые папки: 1\)/)
      // «Отмена» и Escape закрывают поле, не окно
      await d.getByRole('button', { name: 'Новая папка' }).click()
      await d.getByLabel('Имя новой папки').fill('черновик')
      await page.keyboard.press('Escape')
      assert.equal(await d.getByLabel('Имя новой папки').count(), 0)
      assert.equal(await dialog(page).count(), 1)
      // имя в Signal: по умолчанию — имя файла; пустое — ошибка
      const name = d.getByLabel('Имя в Signal')
      assert.equal(await name.inputValue(), 'ДП СУ2-001.pdf')
      await name.fill('  ')
      assert.equal(await d.getByRole('button', { name: 'Загрузить файл' }).isDisabled(), true)
      await name.fill('Договор СУ2-001.pdf')
      await d.getByRole('button', { name: 'Загрузить файл' }).click()
      await d.locator('.srd-notice').waitFor()
      assert.match(await d.locator('.srd-notice').textContent(), /Файл загружен в Signal и привязан к договору ID 2080/)
      assert.match(await d.locator('.srd-notice').textContent(), /Альфа \/ Договоры \/ 2026 \/ Договор СУ2-001\.pdf/)
      assert.match(await d.locator('.srd-up-out').getAttribute('href'), /^https:\/\/signal\.su10\.ru\//)
      assert.equal(await d.locator('.srd-up-out').getAttribute('target'), '_blank')
      assert.equal(await d.getByRole('link', { name: 'Открыть в реестре' }).getAttribute('href'), '/contracts/registry?id=2080')
      assert.equal(await d.locator('.sgx-panes').count(), 0, 'после загрузки проводника нет')
      assert.deepEqual({ ...(await sendBody(page)), idempotencyKey: '•' }, {
        documentId: 'dcr-file-1', parentNodeId: '00000000-0000-4000-8000-000000000903', newPath: ['2026'], fileName: 'Договор СУ2-001.pdf',
        idempotencyKey: '•', expectedSignalLink: null, link: true,
      })
      assert.match((await sendBody(page)).idempotencyKey, /^[0-9a-f-]{36}$/)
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

  it('ход и отказы: окно не закрывается во время загрузки; «Повторить» и «Проверить» — тот же ключ; имя заняли после снимка — 409 и «Взять»; смена папки и «Данные изменились» — новый ключ', async () => {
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
      assert.equal(await d.getByRole('button', { name: 'Новая папка' }).isDisabled(), true, 'во время загрузки папку не меняют')
      assert.equal(await tree(d).getByRole('button', { name: 'Акты', exact: true }).isDisabled(), true)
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
      // Имя заняли после снимка: у портала «Акт» в снимке нет, сервер по живой папке отказал и предложил свободное имя.
      assert.equal(await d.locator('.sgx-hint').count(), 0, 'снимок не знает об этом файле — подсказки до загрузки не было')
      await d.locator('.srd-up-fail').getByRole('button', { name: 'Взять «ДП СУ2-001 (2).pdf»' }).click()
      assert.equal(await d.getByLabel('Имя в Signal').inputValue(), 'ДП СУ2-001 (2).pdf')
      await d.getByRole('button', { name: 'Загрузить файл' }).click()
      await d.getByRole('status').filter({ hasText: 'Данные договора обновлены' }).waitFor()
      // «Данные изменились»: контекст и списки перечитаны, выбранная папка осталась, ключ новый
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

  it('ключ попытки: другая папка — новый ключ, повтор той же попытки — прежний', async () => {
    const { page, errors, close } = await openPage('&signal=1&signalUpload=1')
    try {
      const modal = await openCard(page, 'dcr-2')
      await icons(modal).first().waitFor()
      const d = await openExport(page, modal)
      await pickFolder(d, ['Альфа', 'Акты'])
      await page.evaluate(() => window.__signalUpload.next.push(
        { status: 503, body: { error: 'Signal временно недоступен — повторите позже', code: 'signal_unavailable', step: 'upload' } },
        { status: 503, body: { error: 'Signal временно недоступен — повторите позже', code: 'signal_unavailable', step: 'upload' } },
        { status: 503, body: { error: 'Signal временно недоступен — повторите позже', code: 'signal_unavailable', step: 'upload' } },
      ))
      await d.getByRole('button', { name: 'Загрузить файл' }).click()
      await d.getByRole('alert').waitFor()
      await d.getByRole('button', { name: 'Повторить' }).click()
      await d.getByRole('alert').filter({ hasText: 'Signal временно недоступен' }).waitFor()
      // другая папка: «Вверх» → «Договоры» (ошибка сбрасывается, ключ — новый)
      await d.getByRole('button', { name: 'На уровень вверх' }).click()
      await pickFolder(d, ['Договоры'])
      assert.equal(await d.getByRole('alert').count(), 0, 'смена папки сбрасывает прежний отказ')
      await d.getByLabel('Имя в Signal').fill('Другое имя.pdf')
      await d.getByRole('button', { name: 'Загрузить файл' }).click()
      await d.getByRole('alert').waitFor()
      await d.getByRole('button', { name: 'Повторить' }).click()
      await d.locator('.srd-notice').waitFor()
      const posts = await calls(page, /^POST \/api\/signal\/requests\/dcr-2\/upload$/)
      assert.equal(posts.length, 4)
      const keys = posts.map((p) => p.body.idempotencyKey)
      assert.equal(keys[0], keys[1], 'повтор — прежний ключ')
      assert.notEqual(keys[2], keys[0], 'другая папка — новый ключ')
      assert.equal(keys[2], keys[3], 'повтор в другой папке — тот же новый ключ')
      assert.deepEqual(posts.map((p) => p.body.parentNodeId.slice(-3)), ['902', '902', '903', '903'])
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

  it('старая база и сбой чтения: «Список файлов недоступен», папки и загрузка работают, обращений за файлами нет (старая база), ошибок консоли нет', async () => {
    // Папок посетили две («Альфа» и «Договоры») — при сбое чтения файлов спросили у каждой по разу.
    for (const [extra, asks] of [['&signalUploadNoFiles=1', 0], ['&signalUploadFilesFail=1', 2]]) {
      const { page, errors, close } = await openPage(`&signal=1&signalUpload=1${extra}`)
      try {
        const modal = await openCard(page, 'dcr-2')
        await icons(modal).first().waitFor()
        const d = await openExport(page, modal)
        await pickFolder(d, ['Альфа', 'Договоры'])
        await list(d).getByText('Список файлов недоступен').waitFor()
        assert.deepEqual(await rowNames(d), ['ДП СУ2-001'], extra)
        assert.equal(await list(d).locator('tr.sgx-row-file').count(), 0, extra)
        assert.equal(await d.locator('.sgx-hint').count(), 0, extra)
        assert.equal((await calls(page, /^GET \/api\/signal\/requests\/dcr-2\/upload\/files$/)).length, asks, extra)
        // загрузка в такую папку работает: совпадение имени проверит сервер
        await d.getByRole('button', { name: 'Загрузить файл' }).click()
        await d.locator('.srd-notice').waitFor()
        assert.match(await d.locator('.srd-notice').textContent(), /Файл загружен в Signal/)
        assert.deepEqual(errors, [], extra)
      } finally { await close() }
    }
  })

  it('много папок: вторая страница по «Показать ещё папки»; курсор прежнего вида (400) — список читается с начала, без ошибки', async () => {
    const { page, errors, close } = await openPage('&signal=1&signalUpload=1')
    try {
      const modal = await openCard(page, 'dcr-2')
      await icons(modal).first().waitFor()
      const d = await openExport(page, modal)
      await pickFolder(d, ['Альфа', 'Много папок'])
      assert.equal(await list(d).locator('tr.sgx-row-folder').count(), 100)
      await list(d).getByRole('button', { name: 'Показать ещё папки' }).waitFor()
      // курсор после обновления базы устарел: сервер отвечает 400 — окно читает список с начала
      await page.evaluate(() => window.__signalUpload.foldersNext.push({ status: 400, body: { error: 'Неверный запрос', code: 'invalid' } }))
      await list(d).getByRole('button', { name: 'Показать ещё папки' }).click()
      await list(d).getByRole('button', { name: 'Показать ещё папки' }).waitFor()
      assert.equal(await list(d).locator('tr.sgx-row-folder').count(), 100, 'начало списка прочитано заново, без повторов')
      assert.equal(await list(d).getByRole('alert').count(), 0)
      const queries = (await calls(page, /^GET \/api\/signal\/requests\/dcr-2\/upload\/folders$/)).map((c) => decodeURIComponent(c.query))
      assert.equal(queries.filter((q) => q.includes('parentId=00000000-0000-4000-8000-000000000909')).length, 3, 'первая страница, отказанная вторая, перечитанная первая')
      assert.ok(queries.at(-1).endsWith('000000000909') && !queries.at(-1).includes('after='))
      await list(d).getByRole('button', { name: 'Показать ещё папки' }).click()
      await list(d).locator('tr.sgx-row-folder').nth(104).waitFor()
      assert.equal(await list(d).locator('tr.sgx-row-folder').count(), 105)
      assert.deepEqual((await rowNames(d)).slice(-2), ['Раздел 104', 'Раздел 105'])
      assert.equal(await list(d).getByRole('button', { name: 'Показать ещё папки' }).count(), 0)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('телефон 390px: одна панель (дерева нет), «Вверх» и крошки, кнопки и строки списка не ниже 40px, без горизонтальной прокрутки; значок у файла — 40px', async () => {
    const { page, errors, close } = await openPage('&signal=1&signalUpload=1', { width: 390, height: 844 })
    try {
      const modal = await openCard(page, 'dcr-2')
      await icons(modal).first().waitFor()
      const icon = await icons(modal).first().boundingBox()
      assert.ok(icon.height >= 39 && icon.width >= 39, `значок ${icon.width}×${icon.height}`)
      const d = await openExport(page, modal)
      const box = await d.boundingBox()
      assert.ok(Math.abs(box.width - 390) <= 1 && box.height >= 840, `окно ${box.width}×${box.height}`)
      assert.equal(await tree(d).isVisible(), false, 'на телефоне дерева нет: одна панель')
      assert.equal(await list(d).isVisible(), true)
      for (const name of ['Загрузить файл', 'Отмена', 'Новая папка', 'На уровень вверх']) {
        const b = await d.getByRole('button', { name }).boundingBox()
        assert.ok(b.height >= 39, `${name}: ${b.height}`)
      }
      const overlayZ = await page.evaluate(() => Number(getComputedStyle(document.querySelector('.srd-up-overlay')).zIndex))
      const modalZ = await page.evaluate(() => Number(getComputedStyle(document.querySelector('.modal-overlay') || document.body).zIndex) || 0)
      assert.ok(overlayZ > modalZ, `окно Signal выше окна заявки: ${overlayZ} > ${modalZ}`)
      await pickFolder(d, ['Альфа', 'Акты'])
      const rowBox = await list(d).locator('tr.sgx-row-file').first().boundingBox()
      assert.ok(rowBox.height >= 39, `строка файла: ${rowBox.height}`)
      assert.equal(await list(d).locator('tbody tr:first-child td:nth-child(2)').isVisible(), false, 'столбец «Тип» на телефоне скрыт')
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      assert.ok(over <= 0, `горизонтальная прокрутка: ${over}`)
      await d.getByRole('button', { name: 'На уровень вверх' }).click()
      await crumbs(d).getByRole('button', { name: 'Альфа' }).waitFor()
      await pickFolder(d, ['Договоры', 'ДП СУ2-001'])
      assert.match(await dest(d).textContent(), /Альфа \/ Договоры \/ ДП СУ2-001/)
      await d.getByRole('button', { name: 'Загрузить файл' }).click()
      await d.locator('.srd-notice').waitFor()
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('обе темы: светлая и тёмная — проводник читается (контраст текста не ниже 4,5:1), метки расширений и «то же имя» различимы, ошибок нет', async () => {
    for (const theme of ['light', 'dark']) {
      const { page, errors, close } = await openPage('&signal=1&signalUpload=1', { width: 1280, height: 900 }, theme)
      try {
        const modal = await openCard(page, 'dcr-2')
        await icons(modal).first().waitFor()
        const d = await openExport(page, modal)
        assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme') === 'dark'), theme === 'dark', 'тема применена')
        await pickFolder(d, ['Альфа', 'Договоры'])
        await d.locator('.sgx-hint').waitFor()
        const paint = (locator) => locator.evaluate((el) => {
          const own = getComputedStyle(el)
          let bg = own.backgroundColor
          for (let n = el; n && /^rgba\(.*, 0\)$|^color\(srgb [^)]*\/ 0\)$|transparent/.test(bg); n = n.parentElement) bg = getComputedStyle(n).backgroundColor
          return { color: own.color, bg }
        })
        const checks = {
          'имя папки в дереве': tree(d).locator('.sgx-tree-btn').first(),
          'крошка': crumbs(d).locator('.sgx-crumb').last(),
          'файл в списке': list(d).locator('tr.sgx-row-file .sgx-name > span:nth-of-type(2)').first(),
          'файл с тем же именем': list(d).locator('tr.sgx-row-file.is-same .sgx-name > span:nth-of-type(2)'),
          'метка «то же имя»': list(d).locator('.sgx-same'),
          'метка расширения': list(d).locator('.sgx-ext').first(),
          'столбец «Тип»': list(d).locator('tbody tr.sgx-row-file td:nth-child(2)').first(),
          'подсказка о совпадении': d.locator('.sgx-hint > span').first(),
          'папка назначения': d.locator('.sgx-dest'),
        }
        for (const [title, locator] of Object.entries(checks)) {
          const { color, bg } = await paint(locator)
          const c = contrast(color, bg)
          assert.ok(c >= 4.5, `${theme}: ${title} — ${color} на ${bg}: ${c.toFixed(2)}:1`)
        }
        assert.deepEqual(errors, [], theme)
      } finally { await close() }
    }
  })
})
