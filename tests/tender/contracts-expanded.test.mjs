// «Реестр по договорам» (/contracts/registry): раскрытый договор — только список его ДС (18.12.2026, решение владельца; прежние решения
// 29.10 и 11.11.2026 о двух областях и разгрузке строки заменены).
//   • щелчок по строке или «ДС: N» раскрывает под договором список ДС (область ce2-area-ds); работы юриста, приложений, сведений
//     договора, значков путей и «ПС» в раскрытой строке нет — они в карточке договора (/contracts/:id; tests/tender/contract-card-*);
//   • договор без ДС не раскрывается: ни стрелки, ни щелчка по строке; номер договора — ссылка в карточку, щелчок по ячейке с ней строку
//     не раскрывает;
//   • ДС — одна строка без своего раскрытия: №, дата, тип, «к ДС №…», статус, «просрочено», предмет, сумма (собственная сумма
//     документа); справа «Открыть» (карточка ДС) и действия значками: «Создать ДС к этому соглашению», «Редактировать ДС», «Удалить
//     ДС»; у удалённого — «Восстановить» и «Удалить безвозвратно» (только администратор); без права правки действий нет;
//   • «Открыть в реестре» (?id=) на ДС: договор раскрыт, строка ДС подсвечена и видна — и у удалённого ДС, и у ДС без договора (его
//     строка — своя, не раскрывается);
//   • приложения договора, понятийные соглашения и «Сотрудники» реестр не читает; засев приложений при создании договора и
//     удаление понятийных соглашений при безвозвратном удалении договора остались;
//   • подразделение договора, как у тендеров (contracts.division, миграция 20261112): плашка под «Работами», фильтр в заголовке колонки;
//     у ДС — подразделение договора, только показ. Колонки ещё нет — ни плашки, ни фильтра, и форма не шлёт division (иначе PostgREST
//     отказал бы во всей записи).
//   • «Компактный вид» включён по умолчанию (нет «Статуса», «Юриста», «Принят в работу»), поэтому проверки, которым нужны эти столбцы
//     строки, идут с выключенным видом.
// Стенд: contracts=30 (у каждого третьего — ДС), contractsDivision=1 — колонка есть, у договора ctr-2 три ДС (ctr-3, ctr-x1, ctr-x2).
// Данные, которых нет в стенде (удалённое ДС, ДС без договора), задаёт тест: стенд открывается на хабе «Договоры и ДС», база в памяти
// правится, затем — переход в реестр (он читает уже правленые данные).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const launch = browserLaunchOptions()
const DATA = 'contracts=30&latency=0'
const ROWS = '.contracts-table tbody tr.contract-row'
const norm = (t) => t.replace(/\s+/g, ' ').trim()

describe('Договоры и ДС: раскрытый договор — список ДС, подразделение', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  // route — начальный адрес стенда (с ?id= — закодированный), wait — что ждать на странице.
  const open = async (extra = '', { viewport = { width: 1600, height: 1000 }, route = '/contracts/registry', wait = ROWS, compact = false } = {}) => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport })
    const page = await context.newPage()
    const errors = []
    const dialogs = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource|счётчики номеров/.test(msg.text())) errors.push(msg.text()) })
    page.on('dialog', (d) => { dialogs.push(d.message()); d.accept() })
    // Столбцы «Статус», «Юрист» и «Принят в работу» есть только без компактного вида (по умолчанию он включён).
    if (!compact) await page.addInitScript(() => { try { localStorage.setItem('contracts-compact', '0') } catch { /* нет */ } })
    await page.goto(`${stand.url}?route=${encodeURIComponent(route)}&${DATA}${extra}`)
    // Сервер разработки перезагружает страницу, когда рядом правят исходники или находит новую зависимость: одна повторная загрузка —
    // не ошибка теста (так же — в contracts-signal.test.mjs).
    try { await page.locator(wait).first().waitFor({ timeout: 40000 }) } catch {
      await page.reload()
      await page.locator(wait).first().waitFor({ timeout: 80000 })
    }
    return { page, errors, dialogs, close: () => context.close().catch(() => {}) }
  }
  // Реестр с правленой базой: хаб → правка данных в памяти → переход в реестр (path) — он читает базу заново.
  const openMutated = async (extra, mutate, path, { viewport, wait = ROWS } = {}) => {
    const o = await open(extra, { route: '/contracts', wait: '.contracts-hub', viewport })
    await o.page.evaluate(mutate)
    await o.page.evaluate(() => { window.__supabaseStats.requests.length = 0 })
    await o.page.evaluate((p) => window.__navigate(p), path)
    await o.page.locator(wait).first().waitFor({ timeout: 120000 })
    return o
  }
  const row = (page, id) => page.locator(`${ROWS}`, { has: page.locator(`a.contract-ds-link[href="/contracts/${id}"]`) })
  const contract = (page, id) => page.evaluate((cid) => {
    const c = window.__fakeDb.contracts.find((x) => x.id === cid)
    return c ? { ...c } : null
  }, id)
  const tablesRequested = (page) => page.evaluate(() => [...new Set(window.__supabaseStats.requests.map((r) => r.table))])
  const labelsOf = (loc) => loc.evaluateAll((els) => els.map((b) => b.getAttribute('aria-label')))

  it('«ДС: N» раскрывает только список ДС: по строке на ДС, без работы юриста, приложений, сведений, значков путей и ID', async () => {
    // У ДС в базе пути и понятийное соглашение — реестр их не показывает и не читает.
    const { page, errors, close } = await openMutated('&contractsDivision=1', () => {
      const db = window.__fakeDb
      for (const id of ['ctr-3', 'ctr-x1']) {
        Object.assign(db.contracts.find((c) => c.id === id), {
          folder_path: '\\\\su10-fs\\Договоры\\ЖК Северный\\ДС', signal_link: 'https://signal.su10.ru/folder/ds', document_link: 'https://cpm.su10.larix.ru/contract/4521',
        })
      }
      db.s3_documents.push({ id: 'ca-ctr-3', owner_type: 'contract', owner_id: 'ctr-3', doc_category: 'concept_agreement', file_name: 'ПС.pdf', s3_key: 'contracts/ctr-3/ps.pdf', created_at: '2026-09-02T10:00:00Z' })
    }, '/contracts/registry')
    try {
      const rows = await page.locator(ROWS).count()
      await row(page, 'ctr-2').locator('.ds-toggle', { hasText: 'ДС: 3' }).click()
      const expanded = page.locator('.contracts-table tbody tr.contract-expanded-row')
      await expanded.waitFor()
      assert.equal(await page.locator(ROWS).count(), rows, 'ДС — не строки таблицы')

      // Одна область — список ДС; работы юриста, приложений и сведений нет ни в разметке, ни в тексте.
      assert.deepEqual(await expanded.locator('.ce2-wrap > section').evaluateAll((els) => els.map((e) => e.className)), ['ce2-area ce2-area-ds'])
      assert.equal(await expanded.locator('.ce2-area-lawyer, .ce2-fields, .ce2-field, .ce2-label, .ce-block, .ce-appendix-table, .ce-note, .ce2-info').count(), 0)
      const text = await expanded.innerText()
      assert.doesNotMatch(text, /Работа юриста|Приложени|Примечание юриста|Ген\.директор|Сведения|Комментарии|План\. подписания/)
      assert.equal(norm(await expanded.locator('.ce2-area-title').innerText()), 'Дополнительные соглашения')
      assert.equal(norm(await expanded.locator('.ce2-area-count').innerText()), '3')

      // Три ДС: изменение ВОР, доп. работы и ДС к ДС (с пометкой, к какому); у второго плановая дата в прошлом — «просрочено».
      const items = expanded.locator('.ce2-ds')
      assert.equal(await items.count(), 3)
      assert.deepEqual(await expanded.locator('.ce2-ds-num').allInnerTexts(), ['№ 3/26', '№ ДР-1', '№ 2'])
      assert.deepEqual((await expanded.locator('.ce2-ds-amount').allInnerTexts()).map(norm), ['1 000 002,00 ₽', '80 000,00 ₽', '1 050 000,00 ₽'],
        'сумма — собственная сумма документа одним числом')
      assert.match(await items.nth(2).locator('.ds-parent-note').innerText(), /к ДС № 3\/26/)
      assert.equal(await items.nth(0).locator('.ce2-ds-overdue').count(), 0)
      assert.match(await items.nth(1).locator('.ce2-ds-overdue').innerText(), /просрочено/)
      assert.equal(await items.nth(1).locator('.status-badge').count(), 1)

      // Строка ДС — одна: высота меньше двух строк текста, ничего не вылезает за рамку, область — во всю ширину таблицы.
      const geo = await expanded.evaluate((tr) => {
        const wrap = tr.querySelector('.ce2-wrap').getBoundingClientRect()
        const area = tr.querySelector('.ce2-area-ds').getBoundingClientRect()
        const lines = [...tr.querySelectorAll('.ce2-ds-line')]
        const line = parseFloat(getComputedStyle(tr.querySelector('.ce2-ds-num')).lineHeight) || 20
        return {
          full: Math.abs(area.width - wrap.width) < 2,
          oneLine: lines.every((l) => l.getBoundingClientRect().height < line * 2),
          overflow: [...tr.querySelectorAll('.ce2-ds')].filter((e) => e.scrollWidth > e.clientWidth + 1).length,
        }
      })
      assert.deepEqual(geo, { full: true, oneLine: true, overflow: 0 })

      // Значков путей, «ПС» и ID в строках ДС нет, хотя у ДС в базе пути и понятийное соглашение есть.
      assert.equal(await expanded.locator('.cmarks, .dlm, .dlm-group, .ca-mark, .cds-id, .ce2-ds-id, .estimat-chip').count(), 0)
      assert.doesNotMatch(text, /\bID\s*\d/)

      // Своего раскрытия у ДС нет: ни стрелки, ни тела; щелчок по строке ничего не меняет и договор не сворачивает.
      assert.equal(await expanded.locator('.ce2-ds-toggle, .ce2-ds-chev, .ce2-ds-body, [aria-expanded]').count(), 0)
      await items.nth(1).locator('.ce2-ds-line').click()
      assert.equal(await expanded.locator('.ce2-ds-body').count(), 0)
      assert.equal(await page.locator('.contracts-table tbody tr.contract-expanded-row').count(), 1)
      assert.equal(await items.count(), 3)

      // «Открыть» — в карточку ДС; действия — значками (без текста), подпись в aria-label.
      assert.deepEqual(await items.locator('a.ce2-ds-open').evaluateAll((els) => els.map((a) => [a.textContent.trim(), a.getAttribute('href')])),
        [['Открыть', '/contracts/ctr-3'], ['Открыть', '/contracts/ctr-x1'], ['Открыть', '/contracts/ctr-x2']])
      for (let i = 0; i < 3; i++) {
        const buttons = items.nth(i).locator('.ce2-ds-actions button')
        assert.deepEqual(await labelsOf(buttons), ['Создать ДС к этому соглашению', 'Редактировать ДС', 'Удалить ДС'])
        assert.deepEqual(await buttons.evaluateAll((els) => els.map((b) => [b.textContent.trim(), b.querySelectorAll('svg').length, b.getAttribute('title')])),
          [['', 1, 'Создать ДС к этому соглашению'], ['', 1, 'Редактировать ДС'], ['', 1, 'Удалить ДС']])
      }

      // Раскрытых договоров может быть несколько; второй щелчок по «ДС: 3» сворачивает.
      await row(page, 'ctr-5').locator('td.cell-work .work-text').click()
      await page.waitForFunction(() => document.querySelectorAll('.contracts-table tbody tr.contract-expanded-row').length === 2)
      await row(page, 'ctr-2').locator('.ds-toggle').click()
      await page.waitForFunction(() => document.querySelectorAll('.contracts-table tbody tr.contract-expanded-row').length === 1)

      // Реестр не читает приложения договоров, понятийные соглашения и «Сотрудников» (они — в карточке договора).
      const tables = await tablesRequested(page)
      for (const t of ['contract_appendices', 's3_documents', 'contacts']) assert.equal(tables.includes(t), false, `запрос к ${t}`)
      assert.ok(tables.includes('contracts'))

      // «Открыть» ведёт в карточку ДС (на стенде — адрес, куда увела ссылка).
      await row(page, 'ctr-5').locator('.ds-toggle').click()
      await row(page, 'ctr-2').locator('.ds-toggle').click()
      await page.locator('.ce2-ds').first().locator('a.ce2-ds-open').click()
      await page.getByTestId('stand-location').waitFor()
      assert.equal(await page.getByTestId('stand-location').innerText(), '/contracts/ctr-3')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«к ДС …» у ДС, изменяющего ДС без номера, — дата или «без номера»; ID — только в подсказке, в строке его нет', async () => {
    for (const [name, mutate, want] of [
      ['номера нет, дата есть', () => { window.__fakeDb.contracts.find((c) => c.id === 'ctr-3').contract_number = null }, 'к ДС от 01.09.2026'],
      ['нет ни номера, ни даты', () => { Object.assign(window.__fakeDb.contracts.find((c) => c.id === 'ctr-3'), { contract_number: null, contract_date: null }) }, 'к ДС без номера'],
    ]) {
      const { page, errors, close } = await openMutated('&contractsDivision=1', mutate, '/contracts/registry')
      try {
        await row(page, 'ctr-2').locator('.ds-toggle').click()
        const lines = page.locator('.contracts-table tbody tr.contract-expanded-row .ce2-ds-line')
        await lines.nth(2).waitFor()
        // Изменяемый ДС — ctr-3 (ID 2.б/н: номера нет); у ДС к нему (ctr-x2, «№ 2») пометка — по номеру, дате или «без номера».
        const note = page.locator('.ce2-ds', { hasText: '№ 2' }).locator('.ds-parent-note')
        assert.equal(norm(await note.innerText()), want, name)
        assert.match(await note.getAttribute('title'), /Изменяемый документ \(ID 2\.б\/н\)/, `${name}: ID — только в подсказке`)
        for (const text of await lines.allInnerTexts()) assert.doesNotMatch(text, /ID\s*\d/, `${name}: в строке ДС нет ID`)
        assert.deepEqual(errors, [], name)
      } finally { await close() }
    }
  })

  it('договор без ДС не раскрывается: ни стрелки, ни щелчка по строке; номер — ссылка в карточку и строку не раскрывает', async () => {
    for (const [name, viewport] of [['полная таблица', { width: 1600, height: 1000 }], ['узкая, стрелка в «Объекте»', { width: 1100, height: 900 }]]) {
      const { page, errors, close } = await open('&contractsDivision=1', { viewport })
      try {
        const chev = (r) => r.locator('.expand-chev')
        const visibility = (loc) => loc.evaluate((el) => getComputedStyle(el).visibility)
        const cursor = (loc) => loc.evaluate((el) => getComputedStyle(el).cursor)
        const expandedCount = () => page.locator('.contracts-table tbody tr.contract-expanded-row').count()

        // ctr-1 — без ДС.
        const plain = row(page, 'ctr-1')
        assert.equal(await plain.locator('.ds-toggle, .ds-count-badge').count(), 0, `${name}: «ДС: N» нет`)
        assert.doesNotMatch(await plain.getAttribute('class'), /is-expandable|is-expanded/, name)
        assert.equal(await plain.getAttribute('title'), null, `${name}: подсказки «нажмите, чтобы раскрыть» нет`)
        assert.equal(await chev(plain).count(), 1, name)
        assert.match(await chev(plain).getAttribute('class'), /\bis-none\b/, name)
        assert.equal(await visibility(chev(plain)), 'hidden', `${name}: стрелки не видно (место занято — строки стоят ровно)`)
        assert.equal(await cursor(plain), 'default', name)
        await plain.locator('td.cell-work .work-text').click()
        await plain.locator('td.cell-object').click()
        // Имя контрагента — кнопка (окно контрагента, Р-в), поэтому по ячейке — в её поле, мимо имени.
        await plain.locator('td.cell-counterparty').click({ position: { x: 2, y: 2 } })
        assert.equal(await expandedCount(), 0, `${name}: щелчок по строке без ДС ничего не раскрывает`)
        assert.doesNotMatch(await plain.getAttribute('class'), /is-expanded/, name)

        // ctr-5 — с ДС (ctr-6): стрелка видна, курсор — рука, щелчок раскрывает.
        const withDs = row(page, 'ctr-5')
        assert.match(await withDs.getAttribute('class'), /\bis-expandable\b/, name)
        assert.match(await withDs.getAttribute('title'), /дополнительные соглашения/, name)
        assert.doesNotMatch(await chev(withDs).getAttribute('class'), /is-none/, name)
        assert.equal(await visibility(chev(withDs)), 'visible', name)
        assert.equal(await cursor(withDs), 'pointer', name)

        // Номер — ссылка в карточку; щелчок по ней и по ячейке вокруг неё строку не раскрывает (переход гасим: проверяем раскрытие).
        await page.evaluate(() => document.addEventListener('click', (e) => { if (e.target.closest?.('a.contract-ds-link')) e.preventDefault() }, true))
        assert.equal(await withDs.locator('a.contract-ds-link').getAttribute('href'), '/contracts/ctr-5', name)
        await withDs.locator('a.contract-ds-link').click()
        await withDs.locator('td.cell-contract-num').click({ position: { x: 2, y: 2 } })
        assert.equal(await expandedCount(), 0, `${name}: ссылка и её ячейка строку не раскрывают`)

        await withDs.locator('td.cell-object').click()
        await page.locator('.contracts-table tbody tr.contract-expanded-row').waitFor()
        assert.match(await withDs.getAttribute('class'), /\bis-expanded\b/, name)
        assert.match(await chev(withDs).getAttribute('class'), /\bopen\b/, name)
        assert.equal(await page.locator('.contracts-table tbody tr.contract-expanded-row .ce2-ds').count(), 1)
        await withDs.locator('td.cell-work .work-text').click()
        await page.waitForFunction(() => document.querySelectorAll('.contracts-table tbody tr.contract-expanded-row').length === 0)

        // С клавиатуры — кнопкой «ДС: N».
        await withDs.locator('.ds-toggle').focus()
        await page.keyboard.press('Enter')
        await page.locator('.contracts-table tbody tr.contract-expanded-row').waitFor()
        assert.equal(await withDs.locator('.ds-toggle').getAttribute('aria-expanded'), 'true', name)
        assert.deepEqual(errors, [], name)
      } finally { await close() }
    }
  })

  it('действия над ДС значками: создать ДС к соглашению, редактировать (форма), удалить в «Удалённые»', async () => {
    const { page, errors, dialogs, close } = await open('&contractsDivision=1')
    try {
      await row(page, 'ctr-2').locator('.ds-toggle').click()
      const items = page.locator('.ce2-ds')
      await items.nth(2).waitFor()
      const modal = page.locator('.modal').last()

      // ДС на дополнительные работы (ДР-1): новое ДС создаётся к нему — форма «Создать».
      await items.nth(1).getByRole('button', { name: 'Создать ДС к этому соглашению' }).click()
      await modal.waitFor()
      assert.match(await modal.locator('h3').innerText(), /^Создать: /)
      await modal.locator('.modal-close').click()
      await modal.waitFor({ state: 'detached' })

      await items.nth(0).getByRole('button', { name: 'Редактировать ДС' }).click()
      await modal.waitFor()
      assert.match(await modal.locator('h3').innerText(), /^Редактировать: /)
      assert.equal(await modal.locator('#contract-form-number').inputValue(), '3/26')
      await modal.locator('.modal-close').click()
      await modal.waitFor({ state: 'detached' })

      await items.nth(1).getByRole('button', { name: 'Удалить ДС' }).click()
      await page.waitForFunction(() => window.__fakeDb.contracts.find((c) => c.id === 'ctr-x1')?.deleted_at)
      assert.match(dialogs.at(-1), /ДР-1.*«Удалённые»/)
      await page.waitForFunction(() => document.querySelectorAll('.contracts-table .ce2-ds').length === 2)
      assert.equal(await page.locator('.contracts-table tbody tr.contract-expanded-row').count(), 1, 'договор остался раскрыт')
      assert.equal(norm(await page.locator('.ce2-area-count').innerText()), '2')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('удалённое ДС: «Восстановить» и «Удалить безвозвратно» (админ); не админ — только «Восстановить»; без права правки — только «Открыть»', async () => {
    const delX1 = () => { window.__fakeDb.contracts.find((c) => c.id === 'ctr-x1').deleted_at = '2026-12-01T10:00:00Z' }
    const showDeleted = async (page) => {
      await page.locator('.cr-status-chip[data-tab="deleted"]').click()
      // Договор — в другом статусе, показан ради удалённого ДС: раскрыт сразу.
      await page.locator('.contracts-table tbody tr.contract-expanded-row .ce2-ds').first().waitFor()
      return page.locator('.contracts-table .ce2-ds')
    }

    const admin = await openMutated('&contractsDivision=1', delX1, '/contracts/registry')
    try {
      const { page } = admin
      assert.equal(await page.locator('.ds-toggle', { hasText: 'ДС: 2' }).count(), 1, 'в обычном виде удалённое ДС в списке не показано')
      const items = await showDeleted(page)
      assert.equal(await items.count(), 1)
      assert.match(await items.first().getAttribute('class'), /\bis-deleted\b/)
      assert.equal(norm(await items.first().locator('.status-badge').innerText()), 'Удалён')
      assert.deepEqual(await labelsOf(items.first().locator('.ce2-ds-actions button')), ['Восстановить', 'Удалить безвозвратно'])
      assert.equal(await items.first().locator('a.ce2-ds-open').count(), 1)
      await items.first().getByRole('button', { name: 'Восстановить' }).click()
      await admin.page.waitForFunction(() => window.__fakeDb.contracts.find((c) => c.id === 'ctr-x1').deleted_at == null)
      assert.deepEqual(admin.errors, [])
    } finally { await admin.close() }

    // Безвозвратно: ДС исчезает из базы; confirm — один.
    const hard = await openMutated('&contractsDivision=1', delX1, '/contracts/registry')
    try {
      const items = await showDeleted(hard.page)
      await items.first().getByRole('button', { name: 'Удалить безвозвратно' }).click()
      await hard.page.waitForFunction(() => !window.__fakeDb.contracts.some((c) => c.id === 'ctr-x1'))
      assert.match(hard.dialogs.at(-1), /Безвозвратно удалить договор № ДР-1\?/)
      assert.deepEqual(hard.errors, [])
    } finally { await hard.close() }

    const lawyer = await openMutated('&contractsDivision=1&asRole=lawyer', delX1, '/contracts/registry')
    try {
      const items = await showDeleted(lawyer.page)
      assert.deepEqual(await labelsOf(items.first().locator('.ce2-ds-actions button')), ['Восстановить'], 'безвозвратно — только администратор')
      assert.deepEqual(lawyer.errors, [])
    } finally { await lawyer.close() }

    const viewer = await openMutated('&contractsDivision=1&canEdit=0', delX1, '/contracts/registry')
    try {
      const items = await showDeleted(viewer.page)
      assert.equal(await items.first().locator('.ce2-ds-actions button').count(), 0, 'без права правки действий нет')
      assert.equal(await items.first().locator('a.ce2-ds-open').count(), 1, '«Открыть» остаётся')
      await viewer.page.locator('.cr-status-chip[data-tab="deleted"]').click()
      await viewer.page.locator('.contracts-table tbody tr.contract-row').first().waitFor()
      assert.deepEqual(viewer.errors, [])
    } finally { await viewer.close() }
  })

  it('безвозвратное удаление договора сносит его понятийное соглашение, хотя реестр их не грузит', async () => {
    // ctr-1 — без ДС, у него в стенде понятийное соглашение (ca-ctr-1); удалён в «Удалённые».
    const { page, errors, dialogs, close } = await openMutated('', () => {
      window.__fakeDb.contracts.find((c) => c.id === 'ctr-1').deleted_at = '2026-12-01T10:00:00Z'
    }, '/contracts/registry')
    try {
      await page.locator('.cr-status-chip[data-tab="deleted"]').click()
      const r = row(page, 'ctr-1')
      await r.waitFor()
      assert.equal(await page.evaluate(() => window.__fakeDb.s3_documents.some((d) => d.id === 'ca-ctr-1')), true)
      assert.equal((await tablesRequested(page)).includes('s3_documents'), false, 'до удаления файлы не читаются')

      // Файлы не прочитались (отказ базы) — договор НЕ удаляется: иначе файлы остались бы в хранилище без договора. Сообщение — и
      // повторить удаление можно.
      await page.evaluate(() => { window.__fakeHold = ({ table, op }) => (table === 's3_documents' && op === 'select' ? { error: { message: 'Хранилище не ответило' } } : {}) })
      await r.getByRole('button', { name: 'Удалить безвозвратно' }).click()
      const refusal = /^Не удалось проверить файлы понятийного соглашения — договор не удалён\. Повторите удаление\.$/
      for (let i = 0; i < 100 && !dialogs.some((d) => refusal.test(d)); i++) await page.waitForTimeout(100)
      assert.ok(dialogs.some((d) => refusal.test(d)), `сообщение об отказе не показано: ${dialogs.join(' | ')}`)
      assert.equal(await page.evaluate(() => window.__fakeDb.contracts.some((c) => c.id === 'ctr-1')), true, 'договор на месте')
      assert.equal(await page.evaluate(() => window.__fakeDb.s3_documents.some((d) => d.id === 'ca-ctr-1')), true, 'файл на месте')
      assert.equal(await r.count(), 1, 'строка в «Удалённых» осталась')

      // Отказ прошёл — повтор удаляет договор и файл.
      await page.evaluate(() => { window.__fakeHold = null })
      await r.getByRole('button', { name: 'Удалить безвозвратно' }).click()
      await page.waitForFunction(() => !window.__fakeDb.contracts.some((c) => c.id === 'ctr-1'))
      await page.waitForFunction(() => !window.__fakeDb.s3_documents.some((d) => d.id === 'ca-ctr-1'))
      assert.match(dialogs.at(-1), /Безвозвратно удалить договор № 1\/26\?/)
      assert.equal((await tablesRequested(page)).includes('s3_documents'), true, 'файлы читаются при удалении, по этому договору')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Открыть в реестре» (?id=) на ДС: договор раскрыт, строка ДС подсвечена и видна; удалённое ДС и ДС без договора — тоже', async () => {
    const idRoute = (id) => `/contracts/registry?id=${id}`
    const chipText = (page) => page.locator('.cr-toolbar .cr-focus-chip').innerText().then((t) => t.replace('×', '').trim())

    // ДС договора: ДР-1 (ID 901) — под ctr-2; низкое окно — строка должна оказаться в видимой части.
    const live = await open('&contractsDivision=1', { route: idRoute(901), viewport: { width: 1600, height: 520 }, wait: '.contracts-table .ce2-ds' })
    try {
      const { page } = live
      assert.equal(await chipText(page), 'ДС ID 2.ДР-1')
      assert.equal(await page.locator(ROWS).count(), 1, 'строка — договор этого ДС')
      assert.match(await row(page, 'ctr-2').getAttribute('class'), /\bis-expanded\b/)
      assert.equal(await page.locator('.ce2-ds').count(), 3, 'виден весь список ДС договора')
      const hit = page.locator('.ce2-ds.is-hit')
      assert.equal(await hit.count(), 1)
      assert.equal(await hit.locator('.ce2-ds-num').innerText(), '№ ДР-1')
      const box = await hit.boundingBox()
      assert.ok(box && box.y >= 0 && box.y + box.height <= 520, `строка ДС в видимой части окна: ${JSON.stringify(box)}`)
      // Плашка снимает отбор — подсветки больше нет.
      await page.locator('.cr-toolbar .cr-focus-chip').click()
      assert.equal(await page.locator('.ce2-ds.is-hit').count(), 0)
      assert.deepEqual(live.errors, [])
    } finally { await live.close() }

    // Удалённое ДС: вкладка «Удаленные», договор показан ради него и раскрыт, ДС подсвечено.
    const deleted = await openMutated('&contractsDivision=1', () => {
      window.__fakeDb.contracts.find((c) => c.id === 'ctr-x1').deleted_at = '2026-12-01T10:00:00Z'
    }, idRoute(901), { wait: '.contracts-table .ce2-ds' })
    try {
      const { page } = deleted
      assert.equal(await chipText(page), 'ДС ID 2.ДР-1')
      assert.equal(await page.locator('.cr-status-chip[data-tab="deleted"]').getAttribute('aria-pressed'), 'true')
      assert.match(await row(page, 'ctr-2').getAttribute('class'), /\bis-expanded\b/)
      const hit = page.locator('.ce2-ds.is-hit.is-deleted')
      assert.equal(await hit.count(), 1)
      assert.equal(await hit.locator('.ce2-ds-num').innerText(), '№ ДР-1')
      assert.deepEqual(await labelsOf(hit.locator('.ce2-ds-actions button')), ['Восстановить', 'Удалить безвозвратно'])
      assert.deepEqual(deleted.errors, [])
    } finally { await deleted.close() }

    // ДС без договора (договора в реестре нет) — своя строка; раскрывать у неё нечего, подсвечена она сама строкой фильтра.
    const orphan = await openMutated('&contractsDivision=1', () => {
      Object.assign(window.__fakeDb.contracts.find((c) => c.id === 'ctr-3'), { parent_contract_id: 'нет-договора', root_contract_id: 'нет-договора' })
    }, idRoute(3))
    try {
      const { page } = orphan
      await page.locator('.cr-toolbar .cr-focus-chip').waitFor()
      assert.equal(await chipText(page), 'ДС ID 3')
      assert.equal(await page.locator(ROWS).count(), 1)
      const r = row(page, 'ctr-3')
      assert.equal(await r.count(), 1)
      assert.doesNotMatch(await r.getAttribute('class'), /is-expandable|is-expanded/)
      assert.equal(await page.locator('.contracts-table tbody tr.contract-expanded-row').count(), 0)
      assert.equal(await r.locator('.cnum-side .ds-type-badge').count(), 1, 'строка — ДС, не договор')
      assert.deepEqual(orphan.errors, [])
    } finally { await orphan.close() }

    // Договор: с ДС — раскрыт, ни одно ДС не подсвечено; без ДС — строка есть, раскрывать нечего.
    const contractWithDs = await open('&contractsDivision=1', { route: idRoute(2) })
    try {
      const { page } = contractWithDs
      assert.equal(await chipText(page), 'Договор ID 2')
      assert.match(await row(page, 'ctr-2').getAttribute('class'), /\bis-expanded\b/)
      assert.equal(await page.locator('.ce2-ds').count(), 3)
      assert.equal(await page.locator('.ce2-ds.is-hit').count(), 0)
      assert.deepEqual(contractWithDs.errors, [])
    } finally { await contractWithDs.close() }
    const contractNoDs = await open('&contractsDivision=1', { route: idRoute(1) })
    try {
      const { page } = contractNoDs
      assert.equal(await chipText(page), 'Договор ID 1')
      assert.equal(await page.locator(ROWS).count(), 1)
      assert.doesNotMatch(await row(page, 'ctr-1').getAttribute('class'), /is-expanded/)
      assert.equal(await page.locator('.contracts-table tbody tr.contract-expanded-row').count(), 0)
      assert.deepEqual(contractNoDs.errors, [])
    } finally { await contractNoDs.close() }
  })

  it('поиск по № или предмету ДС раскрывает договор и подсвечивает ДС', async () => {
    const { page, errors, close } = await open('&contractsDivision=1')
    try {
      await page.locator('.cr-search').fill('ДР-1')
      await page.locator('.contracts-table tbody tr.contract-expanded-row .ce2-ds').first().waitFor()
      assert.equal(await page.locator(ROWS).count(), 1)
      assert.equal(await page.locator('.ce2-ds').count(), 3)
      assert.deepEqual(await page.locator('.ce2-ds.is-hit .ce2-ds-num').allInnerTexts(), ['№ ДР-1'])
      await page.locator('.cr-search').fill('замена утеплителя')
      await page.waitForFunction(() => document.querySelectorAll('.ce2-ds.is-hit').length === 1 && /№ 2/.test(document.querySelector('.ce2-ds.is-hit .ce2-ds-num')?.textContent || ''))
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('засев приложений при создании договора остался: отмеченные приложения объекта становятся строками «Приложений к Договору»', async () => {
    const { page, errors, dialogs, close } = await open()
    try {
      await page.evaluate(() => {
        window.__fakeDb.object_contract_attachments = [
          { id: 'oa-1', object_id: 'obj-1', parent_id: null, name: 'График производства работ', sort_order: 1 },
          { id: 'oa-2', object_id: 'obj-1', parent_id: null, name: 'Ведомость объёмов', sort_order: 2 },
        ]
      })
      await page.locator('.cr-header-actions button', { hasText: '+ Добавить договор' }).click()
      await page.locator('#contract-form-number').waitFor()
      await page.locator('.contract-object-picker .fdrop-trigger').click()
      await page.locator('.fdrop-panel .fdrop-option', { hasText: 'Северный квартал' }).first().click()
      await page.locator('#contract-form-number').fill('ПРИЛ-1')
      await page.locator('.cp-search-input').click()
      await page.locator('.cp-search-item').first().dispatchEvent('mousedown')
      await page.locator('.modal form button[type="submit"]').click()
      await page.waitForFunction(() => window.__fakeDb.contracts.some((c) => c.contract_number === 'ПРИЛ-1'))
      await page.waitForFunction(() => window.__fakeDb.contract_appendices.length === 2)
      const { id } = await page.evaluate(() => window.__fakeDb.contracts.find((c) => c.contract_number === 'ПРИЛ-1'))
      const rows = await page.evaluate(() => window.__fakeDb.contract_appendices.map((a) => ({ contract_id: a.contract_id, name: a.name, parent_id: a.parent_id, sort_order: a.sort_order })))
      assert.deepEqual(rows, [
        { contract_id: id, name: 'График производства работ', parent_id: null, sort_order: 10 },
        { contract_id: id, name: 'Ведомость объёмов', parent_id: null, sort_order: 20 },
      ])
      assert.deepEqual(dialogs, [])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('телефон 390: карточка договора — ссылка целиком; ДС — числом, не списком; «просрочено» — по общему правилу', async () => {
    const { page, errors, close } = await openMutated('&contractsDivision=1', () => {
      const set = (id, patch) => Object.assign(window.__fakeDb.contracts.find((c) => c.id === id), patch)
      set('ctr-1', { signed_date: '2026-01-10' })
      set('ctr-4', { signed_date: '2026-01-10', status: 'completed' })
    }, '/contracts/registry', { viewport: { width: 390, height: 800 }, wait: '.mcard' })
    try {
      const card = (id) => page.locator(`.mcard[data-doc-row="${id}"]`)
      assert.equal(await page.locator('.contracts-table, .ds-toggle, .ce2-wrap, .ce2-ds').count(), 0, 'на телефоне — карточки, таблицы и списка ДС нет')
      assert.equal(await card('ctr-2').getAttribute('href'), '/contracts/ctr-2')
      assert.deepEqual(await card('ctr-2').locator('.mcard-chip').allInnerTexts().then((l) => l.map(norm)), ['от 01.09.2026', 'ДС: 3'])
      assert.equal(await card('ctr-1').locator('.mcard-chip', { hasText: 'ДС:' }).count(), 0, 'у договора без ДС числа нет')
      // Просрочено — плановая дата в прошлом и документ не «Завершено» (utils/contractOverdue.js).
      assert.match(await card('ctr-1').getAttribute('class'), /\bmcard-overdue\b/)
      assert.match(await card('ctr-1').innerText(), /просрочено/)
      assert.doesNotMatch(await card('ctr-4').getAttribute('class'), /mcard-overdue/)
      assert.doesNotMatch(await card('ctr-4').innerText(), /просрочено/)
      assert.equal(await card('ctr-2').locator('.cmarks, .dlm-card, .mcard-id, .cp-doc-badges').count(), 0)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
      await card('ctr-2').click()
      await page.getByTestId('stand-location').waitFor()
      assert.equal(await page.getByTestId('stand-location').innerText(), '/contracts/ctr-2')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('подразделение: плашка под работами у договора, правка пишет «Историю»; фильтр в заголовке', async () => {
    const { page, errors, close } = await open('&contractsDivision=1')
    try {
      const r = row(page, 'ctr-2')
      await r.locator('.cdiv .fdrop-trigger').click()
      await page.locator('.fdrop-panel .fdrop-option', { hasText: 'Отделка' }).click()
      await page.waitForFunction(() => window.__fakeDb.contracts.find((c) => c.id === 'ctr-2')?.division === 'finishing')
      // Щелчок по плашке строку не раскрывает.
      assert.equal(await page.locator('.contracts-table tbody tr.contract-expanded-row').count(), 0)
      assert.match(await r.locator('.cdiv').innerText(), /Отделка/)
      // История — подписями.
      const log = await page.evaluate(() => (window.__fakeDb.contract_audit_log || []).filter((l) => l.contract_id === 'ctr-2' && l.field_name === 'division'))
      assert.equal(log.at(-1)?.new_value, 'Отделка')

      // Фильтр в заголовке «Работы»: числа — по реестру без него; «Отделка» — один договор.
      await page.locator('.cth-work .fdrop-trigger').click()
      const options = await page.locator('.fdrop-panel .fdrop-option-text').allTextContents()
      assert.ok(options.includes('Отделка (1)'), options.join(', '))
      await page.locator('.fdrop-panel .fdrop-option', { hasText: 'Отделка' }).click()
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.querySelectorAll('.contracts-table tbody tr.contract-row').length === 1)
      assert.ok(await page.locator('.contracts-table thead th.th-filtered').count() === 1, 'заголовок помечен')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('форма: подразделение договора сохраняется; без колонки в базе — ни плашки, ни фильтра, division не отправляется', async () => {
    const withColumn = await open('&contractsDivision=1')
    try {
      const { page } = withColumn
      await row(page, 'ctr-5').locator('.btn-edit').click()
      await page.locator('#contract-form-division').selectOption('electrical')
      await page.locator('.modal button[type="submit"]').click()
      await page.waitForFunction(() => window.__fakeDb.contracts.find((c) => c.id === 'ctr-5')?.division === 'electrical')
      // У ДС выбора нет — подразделение договора.
      await row(page, 'ctr-2').locator('.ds-toggle').click()
      await page.locator('.ce2-ds').first().getByRole('button', { name: 'Редактировать ДС' }).click()
      assert.equal(await page.locator('select#contract-form-division').count(), 0)
      assert.match(await page.locator('#contract-form-division').innerText(), /Как у договора/)
      assert.deepEqual(withColumn.errors, [])
    } finally { await withColumn.close() }

    const noColumn = await open()
    try {
      const { page } = noColumn
      assert.equal(await page.locator('.cdiv').count(), 0)
      assert.equal(await page.locator('.cth-work').count(), 0)
      await row(page, 'ctr-5').locator('.btn-edit').click()
      assert.equal(await page.locator('#contract-form-division').count(), 0)
      await page.locator('.modal input[name="contract_number"]').fill('5/26-изм')
      await page.locator('.modal button[type="submit"]').click()
      await page.waitForFunction(() => window.__fakeDb.contracts.find((c) => c.id === 'ctr-5')?.contract_number === '5/26-изм')
      assert.equal('division' in (await contract(page, 'ctr-5')), false, 'division не отправлен')
      assert.deepEqual(noColumn.dialogs, [])
      assert.deepEqual(noColumn.errors, [])
    } finally { await noColumn.close() }
  })
})
