// Вкладка «ГПР» карточки объекта, этап 3б — просмотр (миграция 20270313, только tender.su10.ru). Окна правки (загрузка графика, ДС,
// редактор договора, смена документа листов, удаление) — этап 3в: на настоящей карточке кнопок правки пока нет ни у кого, а свойство
// editing (обработчики окон) проверяется на стенде /stand/gpr с заглушками: с правом «Объекты» кнопки есть и вызывают обработчик, без права — нет.
// Окно видимых строк (5000 строк: gpr=big), гонки загрузки (latency=400), файл-основание договора без права «Договоры».
// Без браузера: страница PDF для листа («первая страница = N»), источник листов, подписи изменений, разбор отказов функций
// (GP403 / GP404 / GP409 / GP422 → русский текст), границы кода (вкладка между «Смета» и «Площади», только src/api).
// В Chromium на стенде (tests/tender/ui/gpr-stand.js, вымышленные данные): вкладка и ?tab=gpr, пустое состояние, прежний портал,
// шапка и «Основания», поиск и фильтры, шкала с отклонением ДЕМО-01 («Окончание позже на 7 дней»), окно работы и «Открыть лист N»
// (#page=N), листы файлами и документ не PDF / удалённый, договоры и их отметки, история и просмотр прежней редакции, выгрузка Excel
// (читается обратно parseGprExcel), телефон 390, без права правки. Права и запись проверяет tests/db/object-gpr-db.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import { parseGprExcel } from '../../src/components/gpr/gprImport.js'
import { GPR_FILTERS } from '../../src/components/gpr/gprModel.js'
import { GPR_EDITING, canDeleteGraph, canOpenContractFiles, contractStateMark, contractTitle, describeChange, exportFileName, revisionSourceKind, sheetPage } from '../../src/components/gpr/gprView.js'
import { GPR_MISSING_TEXT, gprErrorInfo, isMissingTable } from '../../src/services/gprErrors.js'

const read = (f) => fs.readFileSync(path.join(REPO, f), 'utf8')
const OBJECT = 'obj-gpr'

describe('вкладка «ГПР»: страница листа, источник листов, подписи', () => {
  it('«файл начинается со страницы N»: страница = лист − N + 1; «страницы как в документе»: страница = лист', () => {
    assert.deepEqual(sheetPage({ sheet_mode: 'document', first_page: null }, 140), { page: 140 })
    assert.deepEqual(sheetPage({ sheet_mode: 'offset', first_page: 139 }, 140), { page: 2 })
    assert.deepEqual(sheetPage({ sheet_mode: 'offset', first_page: 139 }, 139), { page: 1 })
    assert.deepEqual(sheetPage({ sheet_mode: 'offset', first_page: 139 }, 143), { page: 5 })
    assert.equal(sheetPage({ sheet_mode: 'offset', first_page: 139 }, 138).problem, 'before_first_page', 'лист раньше первой страницы файла')
    assert.equal(sheetPage({ sheet_mode: 'offset', first_page: null }, 140).problem, 'no_first_page')
    assert.equal(sheetPage({ sheet_mode: 'document' }, null).problem, 'no_sheet')
    assert.equal(sheetPage({ sheet_mode: 'document' }, 0).problem, 'no_sheet')
  })

  it('источник листов: документ карточки, листы файлами, документ удалён (слепок подписи), не указан', () => {
    assert.equal(revisionSourceKind({ source_document_id: 'd1', source_label: 'Прил. 3' }, []), 'document')
    assert.equal(revisionSourceKind({ source_document_id: null, source_label: null }, [{ page: 139 }]), 'sheets')
    assert.equal(revisionSourceKind({ source_document_id: null, source_label: 'Прил. 3' }, []), 'deleted')
    assert.equal(revisionSourceKind({ source_document_id: null, source_label: null }, []), 'none')
    assert.equal(revisionSourceKind(null, []), 'none')
  })

  it('отметки договора по состоянию в реестре, подпись договора, имя файла выгрузки, перечень изменений', () => {
    assert.equal(contractStateMark('active'), null)
    assert.equal(contractStateMark(null), null, 'функции состояний нет — отметок нет')
    assert.equal(contractStateMark('deleted').text, 'Договор удалён из реестра')
    assert.equal(contractStateMark('missing').text, 'Договор удалён из реестра')
    assert.equal(contractStateMark('moved').text, 'Перенесён на другой объект')
    assert.equal(contractTitle({ number: 'ДЕМО-01', date: '2026-11-20' }), 'Договор № ДЕМО-01 от 20.11.2026')
    assert.equal(contractTitle({ number: '' }), 'Договор без номера')
    assert.equal(exportFileName('ЖК "Южный": корпус 1/2', 3, new Date(2026, 11, 8)), 'ГПР — ЖК Южный корпус 1 2 — редакция 3 — 08.12.2026.xlsx')
    assert.deepEqual(
      describeChange({ kind: 'dates', pos_no: '10', code: '02.04', name: 'Демонтаж', was: { start: '2027-01-04', end: '2027-04-08' }, now: { start: '2027-01-04', end: '2027-04-15' } }),
      { label: '№ 10 · 02.04 · Демонтаж', text: 'Сроки: 04.01.2027 — 08.04.2027 → 04.01.2027 — 15.04.2027' },
    )
    assert.match(describeChange({ kind: 'removed', code: '09', name: 'Отделка', was: { start: '2027-01-01', end: null } }).text, /Строка убрана, срок был 01\.01\.2027 — —/)
    assert.match(describeChange({ kind: 'source', by: 'Иванова Анна', at: '2027-02-11T10:30:00Z' }).text, /Иванова Анна/)
  })
})

describe('вкладка «ГПР»: отказы функций → понятный русский текст', () => {
  const gp = (code, message, hint = null, details = null) => ({ code, message, hint, details })
  const text = (e) => gprErrorInfo(e).text

  it('коды GP403 / GP404 / GP409 / GP422: ключ — в message, подробность — в hint', () => {
    assert.equal(text(gp('GP409', 'stale_revision')), 'График изменён другим сотрудником — обновите вкладку')
    assert.equal(gprErrorInfo(gp('GP409', 'stale_revision')).key, 'stale_revision')
    assert.match(text(gp('GP409', 'basis_required')), /Нужно основание ДС/)
    assert.equal(text(gp('GP409', 'stale_export')), 'Выгрузка устарела: в графике есть изменения после неё. Выгрузите график заново')
    assert.equal(text(gp('GP409', 'stages_changed')), 'Этапы изменены, проверьте сопоставление заново')
    assert.match(text(gp('GP409', 'stale_contract')), /Договор изменён другим сотрудником/)
    assert.match(text(gp('GP409', 'contract_taken')), /уже есть в графике/)
    assert.match(text(gp('GP409', 'no_graph')), /График ДГП не добавлен/)
    assert.match(text(gp('GP403', 'forbidden', 'objects_edit')), /Нет доступа.*правка раздела «Объекты»|нужна правка раздела «Объекты»/)
    assert.match(text(gp('GP403', 'forbidden', 'blocked')), /заблокирована/)
    assert.match(text(gp('GP403', 'contracts_forbidden')), /Нет права «Договоры»/)
    assert.match(text(gp('GP403', 'admin_only')), /только администратор/)
    assert.match(text(gp('GP404', 'not_found', 'graph')), /график ДГП не найден/)
    assert.match(text(gp('GP404', 'not_found', 'gpr_contract')), /договор в графике не найден/)
    assert.equal(text(gp('GP422', 'foreign_id', 'basis_document')), 'Документ-основание не относится к этому объекту')
    assert.equal(text(gp('GP422', 'foreign_id', 'sheet_file')), 'Файл листа не относится к этому объекту')
    assert.match(text(gp('GP422', 'basis_not_ds', 'basis_document')), /только дополнительное соглашение/)
    assert.match(text(gp('GP422', 'basis_incomplete', 'basis_document')), /не указаны номер и дата/)
    assert.match(text(gp('GP422', 'contract_not_dp')), /только договор подряда/)
    assert.match(text(gp('GP422', 'contract_deleted')), /удалён из реестра/)
  })

  it('неверные данные: подробность из hint читается человеком (в скобках или по таблице)', () => {
    assert.equal(text(gp('GP422', 'invalid', 'rows_count (нужно от 1 до 5000 строк)')), 'Неверные данные: нужно от 1 до 5000 строк')
    assert.equal(text(gp('GP422', 'invalid', 'parent_cycle')), 'Неверные данные: у строк есть цикл родителей')
    assert.equal(text(gp('GP422', 'invalid', 'source_id:12 (нужен идентификатор без пробелов)')), 'Неверные данные: строка 12: нужен идентификатор без пробелов')
    assert.match(text(gp('GP422', 'invalid', 'stage_milestone (веху привязать нельзя)')), /веху привязать нельзя/)
    assert.match(text(gp('GP422', 'invalid', 'reserved_key (идентификатор вида r<число>-… занят порталом)')), /занят порталом/)
    assert.equal(text(gp('GP422', 'invalid')), 'Неверные данные')
  })

  it('ключ, которого нет в таблице, — текст базы (details); таблицы нет — «ГПР ведётся на tender.su10.ru»; прочие ошибки — как есть', () => {
    assert.equal(text(gp('GP409', 'new_key', null, 'Текст базы')), 'Текст базы')
    assert.deepEqual([gprErrorInfo({ code: 'PGRST205', message: "Could not find the table 'public.gpr_revisions' in the schema cache" }).key, GPR_MISSING_TEXT], ['missing', 'ГПР ведётся на tender.su10.ru'])
    assert.equal(text({ code: '42P01', message: 'relation "gpr_revisions" does not exist' }), GPR_MISSING_TEXT)
    assert.equal(text({ code: 'PGRST202', message: 'Could not find the function public.gpr_import' }), GPR_MISSING_TEXT)
    assert.equal(text({ message: 'Failed to fetch' }), 'Failed to fetch')
    assert.equal(gprErrorInfo({ message: 'Failed to fetch' }).key, null)
  })
})

describe('вкладка «ГПР»: права, «таблиц нет» только по признакам прежнего портала', () => {
  it('файл договора — при просмотре или правке «Договоров»; «Удалить график» — по условиям gpr_delete', () => {
    const role = (view, edit) => ({ canView: (x) => view.includes(x), canEdit: (x) => edit.includes(x) })
    assert.equal(canOpenContractFiles(role(['contracts'], [])), true)
    assert.equal(canOpenContractFiles(role([], ['contracts'])), true)
    assert.equal(canOpenContractFiles(role(['objects'], ['objects'])), false, 'права «Объекты» на файлы договоров не хватает')
    assert.equal(canDeleteGraph({ revisionsCount: 1, contractsCount: 0, isAdmin: false }), true)
    assert.equal(canDeleteGraph({ revisionsCount: 2, contractsCount: 0, isAdmin: false }), false, 'несколько редакций — только администратор')
    assert.equal(canDeleteGraph({ revisionsCount: 1, contractsCount: 1, isAdmin: false }), false, 'есть договоры — только администратор')
    assert.equal(canDeleteGraph({ revisionsCount: 3, contractsCount: 4, isAdmin: true }), true)
    assert.deepEqual(Object.keys(GPR_EDITING), ['onAddGraph', 'onAddContract', 'onReviseDates', 'onNewRevision', 'onChangeSheetSource', 'onDeleteGraph', 'onEditContract', 'onDeleteContract', 'onAddStage'])
    assert.deepEqual(Object.values(GPR_EDITING).map((h) => h.label), [
      'Добавить график ДГП', 'Добавить договор подряда', 'Изменить сроки по ДС', 'Загрузить новую редакцию', 'Сменить документ листов', 'Удалить график',
      'Изменить', 'Удалить', 'Добавить этап подрядчика',
    ])
  })

  it('ошибка запроса не выдаётся за прежний портал: колонки или оператора нет — это не «таблиц нет»', () => {
    for (const e of [
      { code: '42703', message: 'column gpr_rows.md_texts does not exist' },
      { code: '42883', message: 'operator does not exist: uuid = text' },
      { code: '42883', message: 'function foo(uuid) does not exist' },
      { code: 'PGRST204', message: "Could not find the 'md_text' column of 'gpr_rows' in the schema cache" },
    ]) {
      assert.equal(isMissingTable(e), false, e.message)
      assert.notEqual(gprErrorInfo(e).key, 'missing', e.message)
      assert.equal(gprErrorInfo(e).text, e.message)
    }
    for (const e of [
      { code: 'PGRST205', message: "Could not find the table 'public.gpr_revisions' in the schema cache" },
      { code: '42P01', message: 'relation "gpr_revisions" does not exist' },
      { code: 'PGRST202', message: 'Could not find the function public.gpr_import(p_object) in the schema cache' },
      { message: 'relation "public.gpr_rows" does not exist' },
    ]) assert.equal(isMissingTable(e), true, e.message)
  })

  it('листы редакции читаются постранично: до 500 листов на редакцию, а PostgREST отдаёт 1000 строк', () => {
    const svc = read('src/services/gpr.js')
    const body = svc.slice(svc.indexOf('export async function loadSheets'), svc.indexOf('// Состояние договоров ГПР'))
    assert.match(body, /fetchAllRows\(/)
    assert.match(body, /\.order\('revision_id', \{ ascending: true \}\)\.order\('page', \{ ascending: true \}\)\.order\('id', \{ ascending: true \}\)/)
  })
})

describe('вкладка «ГПР»: границы кода', () => {
  it('вкладка между «Смета» и «Площади»; ?tab=gpr открывает её; код вкладки грузится лениво', () => {
    const page = read('src/pages/ObjectDetailPage.jsx')
    assert.match(page, /const OBJECT_TABS = \['info', 'documents', 'warranty', 'retentions', 'estimate', 'gpr', 'areas'\]/)
    const iEstimate = page.indexOf("setActiveTab('estimate')")
    const iGpr = page.indexOf("setActiveTab('gpr')")
    const iAreas = page.indexOf("setActiveTab('areas')")
    assert.ok(iEstimate > 0 && iEstimate < iGpr && iGpr < iAreas, 'кнопки: Смета, ГПР, Площади')
    assert.match(page, /const GprWorkspace = lazy\(\(\) => import\('\.\.\/components\/gpr\/GprWorkspace'\)\)/)
    assert.match(page, /<Suspense[\s\S]{0,200}<GprWorkspace objectId=\{objectId\} objectName=\{object\.name\} \/>/)
  })

  it('запросы — только через src/api; длинные списки — постранично и порциями; запись — семь функций, ключи и порядок как в базе', () => {
    const svc = read('src/services/gpr.js')
    assert.doesNotMatch(svc, /@supabase|supabaseClient/)
    assert.match(svc, /from '\.\.\/api'/)
    assert.match(svc, /fetchAllRows/)
    assert.match(svc, /chunkList/)
    assert.match(svc, /\.order\('sort_no', \{ ascending: true \}\)\.order\('id', \{ ascending: true \}\)/, 'строки редакции — порядок sort_no, id')
    for (const fn of ['gpr_import', 'gpr_revise', 'gpr_contract_save', 'gpr_source_set', 'gpr_contract_delete', 'gpr_contract_states', 'gpr_delete']) {
      assert.match(svc, new RegExp(`'${fn}'`), fn)
    }
    // Все семь есть и в шлюзе: вызов функции вошедшим разрешён строкой osp:allow в миграции.
    const migration = read('migration/yandex/20270313_object_gpr.sql')
    for (const fn of ['gpr_import', 'gpr_revise', 'gpr_contract_save', 'gpr_source_set', 'gpr_contract_delete', 'gpr_contract_states', 'gpr_delete']) {
      assert.match(migration, new RegExp(`-- osp:allow rpc ${fn} authenticated`), fn)
    }
  })

  it('предпросмотр: необязательный page → #page=N только у PDF; прежние вызовы не меняются', () => {
    const preview = read('src/components/S3DocumentPreview.jsx')
    assert.match(preview, /export default function S3DocumentPreview\(\{ doc, onClose, onRenamed, page = null \}\)/)
    assert.match(preview, /url && pdf && Number\.isInteger\(page\) && page > 0 \? `\$\{url\}#page=\$\{page\}` : url/)
    assert.match(preview, /<iframe src=\{frameSrc\}/)
  })

  it('фильтры вкладки — как в постановке', () => {
    assert.deepEqual(GPR_FILTERS.map((f) => f.label), ['Все работы', 'С договорами подряда', 'С выходом за сроки', 'Требует уточнения'])
  })
})

const launch = browserLaunchOptions()
const EDIT_BUTTONS = /^(Изменить|Удалить|Добавить|Загрузить|Сменить)/

describe('вкладка «ГПР»: интерфейс (стенд)', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 900000 }, () => {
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

  // route — адрес внутри приложения (как «прямая ссылка»), query — режим стенда; ждём состояние вкладки (data-gpr-state).
  async function open({ query = 'gpr=sample', route = `/general/objects/${OBJECT}?tab=gpr`, viewport = { width: 1400, height: 1000 }, state = 'ready' } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Europe/Moscow', viewport, acceptDownloads: true })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()) })
    await page.goto(`${stand.url}?route=${encodeURIComponent(route)}${/(^|&)latency=/.test(query) ? '' : '&latency=0'}&${query}`)
    if (state) {
      const ready = (timeout) => page.locator(`.gpr-root[data-gpr-state="${state}"]`).waitFor({ timeout })
      try {
        try {
          await ready(40000)
        } catch {
          // Сервер разработки Vite на загруженной машине иногда не отдаёт модуль страницы («Failed to fetch dynamically imported module»,
          // устаревшие предсобранные зависимости): страница остаётся пустой. Один раз перезагружаем; настоящая ошибка вкладки повторится.
          errors.length = 0
          await page.reload()
          await ready(80000)
        }
      } catch (e) {
        // Не дождались «ready» и после перезагрузки: что было на странице — отличает зависший сервер (страница пуста) от ошибки вкладки.
        const body = await page.evaluate(() => document.body?.innerText?.replace(/\s+/g, ' ').slice(0, 300)).catch(() => 'страница недоступна')
        throw new Error(`${e.message.split('\n')[0]}; на странице: «${body}»; ошибки: ${errors.join(' | ') || 'нет'}`)
      }
    }
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  const rowKeys = (page) => page.locator('.gpr-row--work').evaluateAll((els) => els.map((e) => e.dataset.row))
  // Поиск считается с отставанием (useDeferredValue): ждём, пока применён именно этот запрос.
  const search = async (page, text) => {
    await page.fill('.gpr-search', text)
    await page.waitForFunction((t) => document.querySelector('.gpr-toolbar')?.dataset.appliedQuery === t, text)
  }
  // Сколько работ в списке: в разметке только видимая часть, поэтому счёт — по атрибуту области прокрутки.
  const workTotal = (page) => page.locator('.gpr-scroll').getAttribute('data-work-total').then(Number)
  const rendered = (page) => page.locator('.gpr-scroll').getAttribute('data-rendered').then(Number)
  const workName = (page, text) => page.locator('.gpr-work-name', { hasText: text }).first()
  const dialog = (page) => page.locator('.gpr-modal[role="dialog"]')
  // Работа ДГП 02.04 найдена поиском и открыта окном.
  async function openRow(page, query, name) {
    await search(page, query)
    await workName(page, name).click()
    await dialog(page).waitFor()
  }

  it('вкладка «ГПР» между «Смета» и «Площади»: кнопка, прямая ссылка ?tab=gpr и перезагрузка (F5)', async () => {
    const { page, errors, close } = await open({ route: `/general/objects/${OBJECT}`, state: null })
    try {
      await page.locator('.tabs .tab').first().waitFor({ timeout: 120000 })
      assert.deepEqual(await page.locator('.tabs .tab').allTextContents().then((t) => t.map((s) => s.trim())),
        ['Информация', 'Документы', 'Гарантия', 'Гарантийные удержания', 'Смета', 'ГПР', 'Площади'])
      assert.equal(await page.locator('.gpr-root').count(), 0, 'без ?tab=gpr вкладка не открыта и не грузится')
      await page.locator('.tabs .tab', { hasText: 'ГПР' }).click()
      await page.locator('.gpr-root[data-gpr-state="ready"]').waitFor()
      assert.match(await page.locator('.tabs .tab.active').innerText(), /ГПР/)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }

    const direct = await open()
    try {
      assert.match(await direct.page.locator('.tabs .tab.active').innerText(), /ГПР/, 'прямая ссылка ?tab=gpr')
      await direct.page.reload()
      await direct.page.locator('.gpr-root[data-gpr-state="ready"]').waitFor({ timeout: 120000 })
      assert.match(await direct.page.locator('.tabs .tab.active').innerText(), /ГПР/, 'после F5')
      assert.deepEqual(direct.errors, [])
    } finally {
      await direct.close()
    }
  })

  it('графика нет — «График ДГП не добавлен»; таблиц нет (прежний портал) — «ГПР ведётся на tender.su10.ru»', async () => {
    const empty = await open({ query: 'gpr=empty', state: 'empty' })
    try {
      assert.match(await empty.page.locator('.gpr-root').innerText(), /График ДГП не добавлен/)
      assert.equal(await empty.page.getByRole('button', { name: EDIT_BUTTONS }).count(), 0, 'кнопку «Добавить график ДГП» подключит этап 3в')
      assert.deepEqual(empty.errors, [])
    } finally {
      await empty.close()
    }
    const old = await open({ query: 'gpr=missing', state: 'missing' })
    try {
      assert.match(await old.page.locator('.gpr-root').innerText(), /ГПР ведётся на tender\.su10\.ru/)
      assert.equal(await old.page.locator('.gpr-scroll').count(), 0)
      assert.deepEqual(old.errors, [])
    } finally {
      await old.close()
    }
  })

  it('шапка: редакция, основание, контрольные сроки ДГП; «Основания»: документ карточки открывается предпросмотром, строки договора', async () => {
    const { page, errors, close } = await open()
    try {
      assert.equal(await page.locator('.gpr-head .gpr-h').innerText(), 'Приложение № 3 к ДГП № ДГП-ДЕМО-1 от 01.09.2026')
      const meta = await page.locator('.gpr-head-meta').innerText()
      assert.match(meta, /Редакция № 1/)
      assert.match(meta, /Основание: Первоначальное подписание/)
      const marks = await page.locator('[aria-label="Контрольные сроки ДГП"] li').allInnerTexts()
      assert.equal(marks.length, 4)
      assert.match(marks[0], /п\. 3\.2\.1 Начало строительно-монтажных работ — 01\.12\.2026/)
      assert.match(marks[3], /20\.12\.2028/)
      const basis = page.locator('[aria-label="Основания"]')
      assert.match(await basis.innerText(), /Документ карточки: Приложение № 3, Прил\. 3 \(файл начинается с листа 139\)/)
      await basis.getByRole('button', { name: 'Строки договора-основания (3)' }).click()
      assert.match(await basis.innerText(), /Строка MD № 314\s+п\. 3\.2\.1\. Начало работ — 01\.12\.2026\./)
      await basis.getByRole('button', { name: 'Приложение № 3, Прил. 3' }).click()
      await page.locator('.s3-doc-modal-frame').waitFor()
      assert.equal(await page.locator('.s3-doc-modal-title').innerText(), 'Приложение 3.pdf')
      assert.doesNotMatch(await page.getAttribute('.s3-doc-modal-frame', 'src'), /#page=/, 'документ открыт целиком')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('поиск по коду, работе, договору и подрядчику; «Ничего не найдено»; раскрыть и свернуть все', async () => {
    const { page, errors, close } = await open()
    try {
      assert.equal(await workTotal(page), 29, 'по умолчанию раскрыты корни: 8 корней и 21 строка первого уровня; 03.02.01 и 03.02.02 свёрнуты')
      await search(page, '02.04')
      assert.deepEqual(await rowKeys(page), ['a3-6', 'a3-10'], 'по коду: строка и её предок')
      await search(page, 'демонтаж ограждения')
      assert.deepEqual(await rowKeys(page), ['a3-6', 'a3-10'], 'по работе')
      await search(page, 'ДЕМО-01')
      assert.deepEqual(await rowKeys(page), ['a3-6', 'a3-7', 'a3-10'], 'по договору')
      await search(page, 'демо-фундамент')
      assert.deepEqual(await rowKeys(page), ['a3-12', 'a3-13', 'a3-14', 'a3-15', 'a3-16', 'a3-18'], 'по подрядчику (регистр не важен); вложенные открыты')
      assert.match(await page.locator('.gpr-found').innerText(), /Найдено работ: 4/)
      await search(page, 'нет такой работы')
      assert.match(await page.locator('.gpr-nothing').innerText(), /Ничего не найдено/)
      await search(page, '')
      await page.getByRole('button', { name: 'Раскрыть все' }).click()
      assert.equal(await workTotal(page), 31)
      await page.getByRole('button', { name: 'Свернуть все' }).click()
      assert.deepEqual(await rowKeys(page), ['a3-1', 'a3-6', 'a3-12', 'a3-19', 'a3-23', 'a3-26', 'a3-30', 'a3-31'], 'остались только корни')
      await page.getByRole('button', { name: 'Раскрыть: Фундаменты' }).click()
      assert.ok((await rowKeys(page)).includes('a3-13'))
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('фильтры: «С выходом за сроки», «С договорами подряда», «Требует уточнения» (этапы без строки ДГП видны в нём)', async () => {
    const { page, errors, close } = await open()
    try {
      const filter = (name) => page.locator('.gpr-filters button', { hasText: name })
      assert.equal(await filter('Все работы').getAttribute('aria-pressed'), 'true')
      await filter('С выходом за сроки').click()
      assert.equal(await filter('С выходом за сроки').getAttribute('aria-pressed'), 'true')
      assert.deepEqual(await rowKeys(page), ['a3-6', 'a3-10', 'a3-12', 'a3-13', 'a3-14', 'a3-16'], 'ДЕМО-01 на 02.04, ДЕМО-02 на 03.01 и 03.02.02 — и их предки')
      assert.equal(await page.locator('.gpr-row--orphan').count(), 0, 'у этапа без строки отклонение не считается')
      await filter('С договорами подряда').click()
      assert.deepEqual(await rowKeys(page), ['a3-6', 'a3-7', 'a3-10', 'a3-12', 'a3-13', 'a3-14', 'a3-15', 'a3-16', 'a3-18'])
      await filter('Требует уточнения').click()
      assert.deepEqual(await rowKeys(page), ['a3-12', 'a3-18', 'a3-31'], 'окончание раньше начала, без дат — и родитель первой')
      const orphan = page.locator('.gpr-row--orphan')
      assert.equal(await orphan.count(), 1)
      assert.match(await orphan.innerText(), /ДЕМО-03.*Монтаж фасадной системы.*Строка ДГП отсутствует в действующей редакции/s)
      assert.match(await filter('Требует уточнения').innerText(), /3$/, 'в счётчике: две строки и один этап')
      await search(page, 'дренаж')
      assert.deepEqual(await rowKeys(page), ['a3-12', 'a3-18'], 'фильтр и поиск вместе')
      await filter('Все работы').click()
      await search(page, '')
      assert.equal(await workTotal(page), 29)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('ДЕМО-01: этап на 02.04 до 22.04.2027 — на шкале «Окончание позже на 7 дней», полоса выхода у конца этапа', async () => {
    const { page, errors, close } = await open()
    try {
      await search(page, '02.04')
      const stage = page.locator('.gpr-row--stage[data-contract="gc-1"]')
      assert.equal(await stage.count(), 1)
      assert.match(await stage.innerText(), /ДЕМО-01 · ООО «Демо-Монолит»/)
      assert.equal(await stage.locator('.gpr-bar-label').innerText(), 'Окончание позже на 7 дней')
      const dev = await stage.locator('.gpr-bar--dev').boundingBox()
      const bar = await stage.locator('.gpr-bar--stage').boundingBox()
      assert.ok(Math.abs(dev.x + dev.width - (bar.x + bar.width)) <= 1.5, 'полоса выхода — у правого края этапа')
      assert.ok(dev.width > 4 && dev.width < bar.width / 4, `7 дней — малая часть этапа (${dev.width} из ${bar.width})`)
      const work = await page.locator('.gpr-row--work[data-row="a3-10"] .gpr-bar--work').boundingBox()
      assert.ok(Math.abs(dev.x - (work.x + work.width)) <= 2, 'выход начинается там, где кончается работа ДГП')
      // Другие подписи: ранний старт, «Срок ДГП требует уточнения», вехи и «Требует уточнения» без расчёта.
      await search(page, 'ДЕМО-02')
      assert.match(await page.locator('.gpr-row--stage[data-contract="gc-2"]').first().innerText(), /ДЕМО-02/)
      const labels = await page.locator('.gpr-row--stage[data-contract="gc-2"] .gpr-bar-label').allInnerTexts()
      assert.deepEqual(labels.sort(), ['Начало раньше на 5 дней', 'Окончание позже на 10 дней', 'Срок ДГП требует уточнения'])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('окно работы: сроки, лист, «Открыть лист 140» → предпросмотр на странице 2, «Файл MD», этапы; Escape закрывает сначала предпросмотр', async () => {
    const { page, errors, close } = await open()
    try {
      await openRow(page, '02.04', 'Демонтаж ограждения котлована')
      const dlg = dialog(page)
      assert.match(await dlg.locator('h3').innerText(), /^02\.04 Демонтаж ограждения котлована$/)
      const text = await dlg.innerText()
      assert.match(text, /Срок по ДГП\s+04\.01\.2027 — 15\.04\.2027/)
      assert.match(text, /Строка MD\s+№ 4530/)
      assert.match(text, /\| 10 \| 02\.04 \| Демонтаж ограждения котлована \|/, 'текст строки MD')
      assert.match(text, /ДЕМО-01 от 20\.11\.2026 · ООО «Демо-Монолит»\s+Демонтаж ограждения \(этап 1\): 11\.01\.2027 — 22\.04\.2027\s+Окончание позже на 7 дней/)
      assert.doesNotMatch(text, /Требует уточнения/)
      const open140 = dlg.getByRole('button', { name: 'Открыть лист 140' })
      await open140.waitFor()
      await page.waitForFunction(() => !document.querySelector('.gpr-modal button[aria-busy="true"]'))
      await open140.click()
      await page.locator('.s3-doc-modal-frame').waitFor()
      assert.match(await page.getAttribute('.s3-doc-modal-frame', 'src'), /#page=2$/, 'файл начинается с листа 139: лист 140 — страница 2')
      const onTop = await page.evaluate(() => {
        const r = document.querySelector('.s3-doc-modal-frame').getBoundingClientRect()
        return Boolean(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('.s3-doc-modal-overlay'))
      })
      assert.ok(onTop, 'предпросмотр лежит поверх окна работы, а не под ним')
      assert.equal(await page.locator('.s3-doc-modal-title').innerText(), 'Приложение 3.pdf')
      await page.keyboard.press('Escape')
      await page.locator('.s3-doc-modal-frame').waitFor({ state: 'detached' })
      assert.equal(await dlg.count(), 1, 'Escape закрыл предпросмотр, а не окно работы')
      const [download] = await Promise.all([page.waitForEvent('download'), dlg.getByRole('button', { name: 'Файл MD' }).click()])
      assert.equal(download.suggestedFilename(), 'Приложение 3.md', '«Файл MD» скачивается, а не открывается во вкладке')
      await page.keyboard.press('Escape')
      await dlg.waitFor({ state: 'detached' })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('окно работы: «Требует уточнения» с пояснением, предупреждение о выходе за укрупнённую строку; вехи и строка без дат', async () => {
    const { page, errors, close } = await open()
    try {
      await openRow(page, 'дренаж', 'Устройство дренажа')
      let text = await dialog(page).innerText()
      assert.match(text, /Требует уточнения/)
      assert.match(text, /Окончание \(30\.06\.2027\) раньше начала \(10\.07\.2027\)\. Даты оставлены как в документе/)
      assert.match(text, /ДЕМО-02.*Дренаж.*Срок ДГП требует уточнения/s)
      await page.keyboard.press('Escape')
      await openRow(page, 'кладка наружных', 'Кладка наружных стен')
      text = await dialog(page).innerText()
      assert.match(text, /Срок выходит за даты укрупнённой строки\. Срок укрупнённой строки «Надземная часть» — 01\.06\.2027 — 30\.04\.2028; окончание позже на 46 дней\./)
      assert.doesNotMatch(text, /Требует уточнения/)
      await page.keyboard.press('Escape')
      await openRow(page, 'отделка квартир', 'Отделка квартир')
      text = await dialog(page).innerText()
      assert.match(text, /Срок по ДГП\s+Сроков нет/)
      assert.match(text, /В документе у работы нет сроков/)
      assert.match(text, /Этапов подрядчиков по этой работе нет/)
      await page.keyboard.press('Escape')
      await openRow(page, 'сдача корпуса', 'Сдача корпуса в эксплуатацию')
      assert.match(await dialog(page).innerText(), /Веха: 20\.12\.2028/)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('документ с листами — не PDF: «Лист не открывается: файл не PDF»; документ удалён из карточки: «Документ удалён из карточки: <слепок>»', async () => {
    const word = await open({ query: 'gpr=sample&src=docx' })
    try {
      await openRow(word.page, '02.04', 'Демонтаж ограждения котлована')
      const text = await dialog(word.page).innerText()
      assert.match(text, /Лист не открывается: файл не PDF/)
      assert.equal(await dialog(word.page).getByRole('button', { name: /Открыть лист/ }).count(), 0)
      assert.equal(await dialog(word.page).getByRole('button', { name: 'Файл MD' }).count(), 1, '.md у документа есть и при листе не в PDF')
      assert.deepEqual(word.errors, [])
    } finally {
      await word.close()
    }
    const gone = await open({ query: 'gpr=sample&src=deleted' })
    try {
      assert.match(await gone.page.locator('[aria-label="Основания"]').innerText(), /Документ удалён из карточки: Приложение № 3, Прил\. 3/)
      await openRow(gone.page, '02.04', 'Демонтаж ограждения котлована')
      const text = await dialog(gone.page).innerText()
      assert.match(text, /Документ удалён из карточки: Приложение № 3, Прил\. 3/)
      assert.equal(await dialog(gone.page).getByRole('button', { name: /Открыть лист/ }).count(), 0)
      assert.equal(await dialog(gone.page).getByRole('button', { name: 'Файл MD' }).count(), 0)
      assert.deepEqual(gone.errors, [])
    } finally {
      await gone.close()
    }
  })

  it('«Договоры подряда»: карточки, «Договор удалён из реестра», «Перенесён на другой объект», «Строка ДГП отсутствует», основание; кнопок правки нет', async () => {
    const { page, errors, close } = await open()
    try {
      const cards = page.locator('.gpr-contract')
      assert.equal(await cards.count(), 4)
      const c1 = page.locator('[data-gpr-contract="gc-1"]')
      assert.match(await c1.locator('h4').innerText(), /^Договор № ДЕМО-01 от 20\.11\.2026$/)
      assert.match(await c1.innerText(), /ООО «Демо-Монолит»/)
      assert.doesNotMatch(await c1.innerText(), /удалён из реестра|Перенесён/)
      assert.match(await c1.locator('tr[data-stage="gs-1"]').innerText(), /Демонтаж ограждения \(этап 1\)\s+11\.01\.2027 — 22\.04\.2027\s+02\.04 Демонтаж ограждения котлована\s+Окончание позже на 7 дней/)
      assert.match(await c1.locator('tr[data-stage="gs-2"]').innerText(), /—$/, 'без отклонения — прочерк')
      assert.match(await page.locator('[data-gpr-contract="gc-2"]').innerText(), /Договор удалён из реестра/)
      assert.match(await page.locator('[data-gpr-contract="gc-2"] tr[data-stage="gs-6"]').innerText(), /03\.04 Устройство дренажа\s+Срок ДГП требует уточнения/)
      assert.match(await page.locator('[data-gpr-contract="gc-3"]').innerText(), /Перенесён на другой объект/)
      assert.match(await page.locator('[data-gpr-contract="gc-3"] tr[data-stage="gs-7"]').innerText(), /Строка ДГП отсутствует в действующей редакции/)
      assert.match(await page.locator('[data-gpr-contract="gc-2"] .gpr-contract-basis').innerText(), /Документ-основание удалён: Протокол согласования/)
      assert.equal(await page.getByRole('button', { name: EDIT_BUTTONS }).count(), 0, 'окна правки — этап 3в')
      await c1.getByRole('button', { name: /Договор генерального подряда/ }).click()
      await page.locator('.s3-doc-modal-frame').waitFor()
      assert.equal(await page.locator('.s3-doc-modal-title').innerText(), 'Договор генподряда.pdf')
      await page.locator('.s3-doc-modal-close').click()
      await c1.locator('tr[data-stage="gs-1"] .gpr-link').click()
      assert.match(await dialog(page).locator('h3').innerText(), /02\.04 Демонтаж ограждения котлована/, 'работа ДГП из карточки договора открывается окном')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('история редакций: список, перечень изменений, прежняя редакция — только просмотр; ДС и листы файлами у действующей', async () => {
    const { page, errors, close } = await open({ query: 'gpr=history' })
    try {
      assert.match(await page.locator('.gpr-head-meta').innerText(), /Редакция № 2 · Основание: ДС № 1 от 10\.02\.2027 · Петров Пётр/)
      assert.match(await page.locator('[aria-label="Основания"]').innerText(), /Редакция № 1: Листы приложения: Лист 139\s+Лист 140/, 'листы остались у прежней редакции')
      // Окно работы: ДС и лист-картинка прежней редакции.
      await openRow(page, '02.04', 'Демонтаж ограждения котлована')
      const dlg = dialog(page)
      assert.match(await dlg.innerText(), /Сроки изменены ДС № 1 от 10\.02\.2027\. Открыть ДС/)
      assert.match(await dlg.innerText(), /Срок по ДГП\s+04\.01\.2027 — 15\.04\.2027/)
      await dlg.getByRole('button', { name: 'Открыть ДС' }).click()
      await page.locator('.s3-doc-modal-frame').waitFor()
      assert.equal(await page.locator('.s3-doc-modal-title').innerText(), 'ДС 1.pdf')
      await page.locator('.s3-doc-modal-close').click()
      const sheet = dlg.getByRole('button', { name: 'Открыть лист 140' })
      await page.waitForFunction(() => document.querySelector('.gpr-modal button[aria-busy="true"]') === null)
      await sheet.click()
      await page.locator('.s3-doc-modal-img').waitFor()
      assert.equal(await page.locator('.s3-doc-modal-title').innerText(), 'лист-140.png', 'лист — файл gpr_revision_sheets той редакции, на которую указывает строка')
      assert.equal(await dlg.getByRole('button', { name: 'Файл MD' }).count(), 0)
      await page.locator('.s3-doc-modal-close').click()
      await page.keyboard.press('Escape')
      await dlg.waitFor({ state: 'detached' })

      await page.getByRole('button', { name: /История редакций \(2\)/ }).click()
      const items = page.locator('.gpr-history-item')
      assert.equal(await items.count(), 2)
      assert.match(await items.nth(0).innerText(), /Редакция № 2\s+Действующая\s+Открыта на вкладке\s+ДС № 1 от 10\.02\.2027\s+Петров Пётр, 11\.02\.2027, \d\d:\d\d · строк: 31/)
      assert.match(await items.nth(1).innerText(), /Редакция № 1\s+Прежняя\s+Первоначальное подписание/)
      assert.equal(await items.nth(0).getByRole('button', { name: /Открыть/ }).count(), 0, 'открытую редакцию открывать не нужно')
      await items.nth(0).getByRole('button', { name: 'Изменения' }).click()
      assert.match(await items.nth(0).innerText(), /№ 10 · 02\.04 · Демонтаж ограждения котлована: Сроки: 04\.01\.2027 — 08\.04\.2027 → 04\.01\.2027 — 15\.04\.2027/)
      await items.nth(1).getByRole('button', { name: 'Изменения' }).click()
      assert.match(await items.nth(1).innerText(), /Перечня изменений нет/)
      await items.nth(1).getByRole('button', { name: 'Открыть для просмотра' }).click()
      await dialog(page).waitFor({ state: 'detached' })

      const banner = page.locator('[data-gpr-banner="archived"]')
      await banner.waitFor()
      assert.match(await banner.innerText(), /Прежняя редакция № 1 — только просмотр/)
      assert.equal(await page.locator('.gpr-root').getAttribute('data-revision'), '1')
      assert.equal(await page.locator('.gpr-contracts').count(), 0, 'этапы относятся к действующей редакции')
      assert.equal(await page.locator('.gpr-row--stage').count(), 0)
      assert.equal(await page.getByRole('button', { name: EDIT_BUTTONS }).count(), 0)
      await search(page, '02.04')
      await workName(page, 'Демонтаж ограждения котлована').click()
      assert.match(await dialog(page).innerText(), /Срок по ДГП\s+04\.01\.2027 — 08\.04\.2027/, 'в прежней редакции — прежний срок')
      assert.doesNotMatch(await dialog(page).innerText(), /Сроки изменены/)
      await page.keyboard.press('Escape')
      await banner.getByRole('button', { name: 'Открыть действующую' }).click()
      await page.locator('.gpr-root[data-revision="2"]').waitFor()
      assert.equal(await page.locator('[data-gpr-banner="archived"]').count(), 0)
      assert.equal(await page.locator('.gpr-contract').count(), 4)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Выгрузить в Excel»: файл скачивается и читается обратно parseGprExcel — те же строки, паспорт редакции', async () => {
    const { page, errors, close } = await open()
    try {
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Выгрузить в Excel' }).click()])
      assert.match(download.suggestedFilename(), /^ГПР — ЖК Пример, корпус 1 — редакция 1 — \d\d\.\d\d\.\d{4}\.xlsx$/)
      const bytes = fs.readFileSync(await download.path())
      const parsed = parseGprExcel(new Uint8Array(bytes), { objectId: OBJECT })
      assert.deepEqual(parsed.errors, [])
      assert.equal(parsed.ok, true)
      assert.equal(parsed.rows.length, 31, 'столько же строк, сколько в редакции')
      assert.deepEqual(parsed.passport, {
        object_id: OBJECT, object_name: 'ЖК Пример, корпус 1', contract_no: 'ДГП-ДЕМО-1', revision_id: 'gr-1', revision_no: '1', fingerprint: 'a'.repeat(64),
      })
      const row = parsed.rows.find((r) => r.code === '02.04')
      assert.equal(row.name, 'Демонтаж ограждения котлована')
      assert.equal(row.start, '2027-01-04')
      assert.equal(row.end, '2027-04-15')
      assert.equal(row.sheet, 140)
      assert.equal(row.parent_source_id, 'a3-6')
      assert.equal(parsed.file_keys['a3-10'], 'a3-10', 'ID строки — ключ портала (ступень 0 сопоставления)')
      assert.equal(await page.getByRole('button', { name: 'Выгрузить в Excel' }).isEnabled(), true)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('телефон 390: страница не шире окна, шкала прокручивается в своём блоке, окна — на весь экран', async () => {
    const { page, errors, close } = await open({ viewport: { width: 390, height: 900 } })
    try {
      const m = await page.evaluate(() => {
        const scroll = document.querySelector('.gpr-scroll')
        return { doc: document.documentElement.scrollWidth, win: window.innerWidth, scroll: scroll.scrollWidth, client: scroll.clientWidth, left: document.querySelector('.gpr-left').getBoundingClientRect().width }
      })
      assert.ok(m.doc <= m.win, `страница шире окна: ${m.doc} > ${m.win}`)
      assert.ok(m.scroll > m.client * 2, `шкала прокручивается вбок: ${m.scroll} против ${m.client}`)
      assert.ok(m.left < 200, `левая колонка уже: ${m.left}`)
      await page.locator('.gpr-scroll').evaluate((el) => { el.scrollLeft = 300 })
      const stuck = await page.locator('.gpr-row--work .gpr-left').first().boundingBox()
      assert.ok(stuck.x < 80, `колонка работ остаётся у левого края при прокрутке: ${stuck.x}`)
      const card = await page.locator('.gpr-contract').first().boundingBox()
      assert.ok(card.x + card.width <= 392, 'карточки договоров помещаются в экран')
      await openRow(page, '02.04', 'Демонтаж ограждения котлована')
      const box = await dialog(page).boundingBox()
      assert.ok(box.width <= 390 && box.width >= 380, `окно работы на весь экран: ${box.width}`)
      assert.ok(box.height >= 800, `окно работы на всю высоту: ${box.height}`)
      assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= 390)
      await page.getByRole('button', { name: 'Закрыть', exact: true }).last().click()
      await page.getByRole('button', { name: /История редакций/ }).click()
      assert.ok((await dialog(page).boundingBox()).width <= 390)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('кнопки правки (editing, этап 3в): с правом «Объекты» есть и вызывают обработчик; без права, у прежней редакции и на настоящей карточке — нет', async () => {
    const calls = (page) => page.evaluate(() => window.__gprCalls)
    const head = ['Добавить договор подряда', 'Изменить сроки по ДС', 'Загрузить новую редакцию', 'Сменить документ листов', 'Удалить график']
    const group = (page) => page.getByRole('group', { name: 'Правка графика' })
    const admin = await open({ route: '/stand/gpr' })
    try {
      assert.equal(await admin.page.locator('.gpr-root').getAttribute('data-can-edit'), '1')
      assert.deepEqual(await group(admin.page).getByRole('button').allInnerTexts(), head)
      for (const name of head) await group(admin.page).getByRole('button', { name }).click()
      assert.deepEqual((await calls(admin.page)).map((c) => c.name), ['onAddContract', 'onReviseDates', 'onNewRevision', 'onChangeSheetSource', 'onDeleteGraph'])
      assert.equal(await admin.page.getByRole('button', { name: 'Изменить', exact: true }).count(), 4, 'у каждого договора «Изменить»')
      assert.equal(await admin.page.getByRole('button', { name: 'Удалить', exact: true }).count(), 4, 'и «Удалить»')
      await admin.page.locator('[data-gpr-contract="gc-1"]').getByRole('button', { name: 'Изменить', exact: true }).click()
      await admin.page.locator('[data-gpr-contract="gc-3"]').getByRole('button', { name: 'Удалить', exact: true }).click()
      await openRow(admin.page, '02.04', 'Демонтаж ограждения котлована')
      await dialog(admin.page).getByRole('button', { name: 'Добавить этап подрядчика' }).click()
      assert.deepEqual((await calls(admin.page)).slice(5), [{ name: 'onEditContract', arg: 'gc-1' }, { name: 'onDeleteContract', arg: 'gc-3' }, { name: 'onAddStage', arg: 'a3-10' }])
      assert.deepEqual(admin.errors, [])
    } finally {
      await admin.close()
    }

    // «Удалить график» — по условиям gpr_delete: одна редакция и нет договоров — правка «Объектов»; иначе только администратор.
    for (const [query, expectDelete, why] of [
      ['gpr=sample&asRole=engineer', false, 'есть договоры'],
      ['gpr=sample&contracts=0&asRole=engineer', true, 'одна редакция, договоров нет'],
      ['gpr=history&contracts=0&asRole=engineer', false, 'две редакции'],
      ['gpr=history&contracts=0', true, 'администратор — всегда'],
    ]) {
      const one = await open({ route: '/stand/gpr', query })
      try {
        const names = await group(one.page).getByRole('button').allInnerTexts()
        assert.equal(names.includes('Удалить график'), expectDelete, `${query}: ${why}`)
        assert.deepEqual(names.filter((n) => n !== 'Удалить график'), head.slice(0, 4))
      } finally {
        await one.close()
      }
    }

    const viewer = await open({ route: '/stand/gpr', query: 'gpr=sample&noEdit=objects' })
    try {
      assert.equal(await viewer.page.locator('.gpr-root').getAttribute('data-can-edit'), '0')
      assert.equal(await viewer.page.getByRole('group', { name: 'Правка графика' }).count(), 0)
      assert.equal(await viewer.page.getByRole('button', { name: EDIT_BUTTONS }).count(), 0, 'ни в шапке, ни у договоров')
      await openRow(viewer.page, '02.04', 'Демонтаж ограждения котлована')
      assert.equal(await dialog(viewer.page).getByRole('button', { name: /Добавить этап/ }).count(), 0)
      assert.equal(await viewer.page.getByRole('button', { name: 'Выгрузить в Excel' }).count(), 1, 'выгрузка и история — всем')
      assert.equal(await viewer.page.getByRole('button', { name: /История редакций/ }).count(), 1)
      assert.deepEqual(await calls(viewer.page), [])
      assert.deepEqual(viewer.errors, [])
    } finally {
      await viewer.close()
    }

    const empty = await open({ route: '/stand/gpr', query: 'gpr=empty', state: 'empty' })
    try {
      await empty.page.getByRole('button', { name: 'Добавить график ДГП' }).click()
      assert.deepEqual(await calls(empty.page), [{ name: 'onAddGraph', arg: null }])
    } finally {
      await empty.close()
    }
    const emptyViewer = await open({ route: '/stand/gpr', query: 'gpr=empty&noEdit=objects', state: 'empty' })
    try {
      assert.equal(await emptyViewer.page.getByRole('button', { name: /Добавить/ }).count(), 0)
    } finally {
      await emptyViewer.close()
    }

    const history = await open({ route: '/stand/gpr', query: 'gpr=history' })
    try {
      await history.page.getByRole('button', { name: /История редакций/ }).click()
      await history.page.locator('.gpr-history-item[data-status="archived"]').getByRole('button', { name: 'Открыть для просмотра' }).click()
      await history.page.locator('[data-gpr-banner="archived"]').waitFor()
      assert.equal(await history.page.getByRole('group', { name: 'Правка графика' }).count(), 0, 'прежняя редакция — только просмотр')
      assert.equal(await history.page.getByRole('button', { name: EDIT_BUTTONS }).count(), 0)
    } finally {
      await history.close()
    }

    // На настоящей карточке (этап 3б) обработчиков нет: даже с правом правки кнопок нет.
    const card = await open()
    try {
      assert.equal(await card.page.locator('.gpr-root').getAttribute('data-can-edit'), '1')
      assert.equal(await card.page.getByRole('group', { name: 'Правка графика' }).count(), 0)
      assert.equal(await card.page.getByRole('button', { name: EDIT_BUTTONS }).count(), 0)
    } finally {
      await card.close()
    }
  })

  it('файл-основание договора: ссылка — только с правом «Договоры»; без права — подпись без ссылки, а номер, дата и подрядчик видны', async () => {
    const none = await open({ query: 'gpr=sample&noView=contracts&noEdit=contracts' })
    try {
      const card = none.page.locator('[data-gpr-contract="gc-4"]')
      assert.match(await card.innerText(), /Договор № ДЕМО-04 от 05\.12\.2026\s+ООО «Демо-Отделка»/)
      assert.match(await card.locator('.gpr-contract-basis').innerText(), /^Основание: Договор ДЕМО-04 \(скан\)$/)
      assert.equal(await card.locator('[data-basis="no-access"]').count(), 1)
      assert.equal(await card.getByRole('button').count(), 0, 'у файла договора нет ни ссылки, ни кнопки')
      assert.equal(await none.page.locator('[data-gpr-contract="gc-1"]').getByRole('button', { name: /Договор генерального подряда/ }).count(), 1, 'документ карточки объекта — по-прежнему ссылкой')
      assert.deepEqual(none.errors, [])
    } finally {
      await none.close()
    }
    for (const query of ['gpr=sample', 'gpr=sample&noEdit=contracts', 'gpr=sample&noView=contracts']) {
      const some = await open({ query })
      try {
        await some.page.locator('[data-gpr-contract="gc-4"]').getByRole('button', { name: 'Договор ДЕМО-04 (скан)' }).click()
        await some.page.locator('.s3-doc-modal-frame').waitFor()
        assert.equal(await some.page.locator('.s3-doc-modal-title').innerText(), 'Договор ДЕМО-04.pdf', query)
        assert.deepEqual(some.errors, [])
      } finally {
        await some.close()
      }
    }
  })

  it('5000 строк (gpr=big): в разметке только видимая часть; «Раскрыть все», поиск и прокрутка до конца укладываются во время', async () => {
    const warm = await open() // модули стенда компилируются при первом открытии — в замер не входят
    await warm.close()
    const t0 = Date.now()
    const { page, errors, close } = await open({ query: 'gpr=big' })
    try {
      const ready = Date.now() - t0
      assert.ok(ready < 8000, `до «ready» ${ready} мс`)
      assert.equal(await workTotal(page), 50, 'больше 600 строк — по умолчанию раскрыты только 50 разделов')
      assert.ok(await rendered(page) <= 60)
      const t1 = Date.now()
      await page.getByRole('button', { name: 'Раскрыть все' }).click()
      await page.waitForFunction(() => document.querySelector('.gpr-scroll').dataset.workTotal === '5000')
      const expandMs = Date.now() - t1
      assert.ok(expandMs < 6000, `«Раскрыть все»: ${expandMs} мс`)
      assert.ok(await rendered(page) < 100, `в разметке ${await rendered(page)} строк из 5000`)
      const nodes = await page.evaluate(() => document.querySelectorAll('.gpr-root *').length)
      assert.ok(nodes < 6000, `элементов в разметке: ${nodes}`)
      assert.ok(await page.locator('.gpr-row--work').count() < 100)
      await page.locator('.gpr-scroll').evaluate((el) => { el.scrollTop = el.scrollHeight })
      await page.locator('[data-row="big-5000"]').waitFor({ timeout: 5000 })
      assert.equal(await page.locator('[data-row="big-1"]').count(), 0, 'верх списка из разметки ушёл')
      const t2 = Date.now()
      await search(page, 'котлована')
      const searchMs = Date.now() - t2
      assert.ok(searchMs < 6000, `поиск: ${searchMs} мс`)
      assert.match(await page.locator('.gpr-found').innerText(), /Найдено работ: 500/)
      assert.equal(await workTotal(page), 550, '500 найденных и 50 разделов-предков')
      assert.ok(await rendered(page) < 100)
      await page.waitForFunction(() => document.querySelector('.gpr-scroll').scrollTop === 0) // новый поиск возвращает список наверх
      await page.locator('.gpr-work-name', { hasText: 'элемента 1-3' }).first().click()
      assert.match(await dialog(page).locator('h3').innerText(), /^S01\.03 Разработка котлована под элемента 1-3$/)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('гонки загрузки (latency=400): двойное «Обновить» читает один раз; новая действующая редакция — строки один раз; закрытое окно предпросмотр не открывает', async () => {
    const count = (page, table) => page.evaluate((t) => window.__supabaseStats.requests.filter((r) => r.table === t && r.op === 'select').length, table)
    const refreshBtn = (page) => page.locator('.gpr-head-actions button').first()
    const idle = (page) => page.waitForFunction(() => document.querySelector('.gpr-head-actions button')?.textContent === 'Обновить')

    const dbl = await open({ query: 'gpr=sample&latency=400' })
    try {
      const [rows0, revs0] = await Promise.all([count(dbl.page, 'gpr_rows'), count(dbl.page, 'gpr_revisions')])
      await dbl.page.evaluate(() => { const b = document.querySelector('.gpr-head-actions button'); b.click(); b.click() })
      await dbl.page.waitForFunction(() => document.querySelector('.gpr-head-actions button').disabled)
      assert.equal(await refreshBtn(dbl.page).innerText(), 'Обновляем…', 'на время загрузки кнопка выключена')
      await idle(dbl.page)
      assert.equal(await count(dbl.page, 'gpr_rows') - rows0, 1, 'строки читались один раз')
      assert.equal(await count(dbl.page, 'gpr_revisions') - revs0, 2, 'редакции и строки MD — по одному запросу')
      assert.deepEqual(dbl.errors, [])
    } finally {
      await dbl.close()
    }

    const swap = await open({ query: 'gpr=sample&latency=400' })
    try {
      await swap.page.evaluate(() => window.__gprColleague())
      const rows0 = await count(swap.page, 'gpr_rows')
      await refreshBtn(swap.page).click()
      await swap.page.locator('.gpr-root[data-revision="2"]').waitFor()
      await idle(swap.page)
      await swap.page.waitForTimeout(1200)
      assert.equal(await count(swap.page, 'gpr_rows') - rows0, 1, 'действующая редакция сменилась — строки новой читаются один раз, а не дважды')
      assert.match(await swap.page.locator('.gpr-head-meta').innerText(), /Редакция № 2 · Основание: ДС № 1 от 01\.03\.2027 · Сидорова Мария/)
      assert.deepEqual(swap.errors, [])
    } finally {
      await swap.close()
    }

    const closed = await open({ query: 'gpr=history&latency=400' })
    try {
      await openRow(closed.page, '02.04', 'Демонтаж ограждения котлована')
      await dialog(closed.page).getByRole('button', { name: 'Открыть ДС' }).click()
      await closed.page.keyboard.press('Escape')
      await dialog(closed.page).waitFor({ state: 'detached' })
      await closed.page.waitForTimeout(2000)
      assert.equal(await closed.page.locator('.s3-doc-modal-overlay').count(), 0, 'окно закрыли до ответа — предпросмотр не открылся')
      assert.deepEqual(closed.errors, [])
    } finally {
      await closed.close()
    }
  })

  it('«Выгрузить» при просмотре прежней редакции отдаёт действующую (паспорт прежней загрузка отклонила бы как устаревший)', async () => {
    const { page, errors, close } = await open({ query: 'gpr=history' })
    try {
      assert.equal(await page.getByRole('button', { name: 'Выгрузить в Excel' }).count(), 1, 'у действующей — обычная подпись')
      await page.getByRole('button', { name: /История редакций/ }).click()
      await page.locator('.gpr-history-item[data-status="archived"]').getByRole('button', { name: 'Открыть для просмотра' }).click()
      await page.locator('[data-gpr-banner="archived"]').waitFor()
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Выгрузить действующую в Excel' }).click()])
      assert.match(download.suggestedFilename(), /редакция 2 —/)
      const parsed = parseGprExcel(new Uint8Array(fs.readFileSync(await download.path())), { objectId: OBJECT })
      assert.equal(parsed.ok, true)
      assert.equal(parsed.passport.revision_id, 'gr-2')
      assert.equal(parsed.passport.revision_no, '2')
      assert.equal(parsed.rows.find((r) => r.code === '02.04').end, '2027-04-15', 'сроки действующей редакции')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('стили: окна выше полосы меню на 641–768 px и на телефоне, ниже предпросмотра файла; подписи на подсвеченных строках — --text-secondary', async () => {
    const zOf = async (viewport) => {
      const { page, errors, close } = await open({ viewport })
      try {
        await page.getByRole('button', { name: /История редакций/ }).click()
        const z = await page.locator('.gpr-modal-overlay').evaluate((el) => getComputedStyle(el).zIndex)
        assert.deepEqual(errors, [])
        return z
      } finally {
        await close()
      }
    }
    assert.equal(await zOf({ width: 700, height: 900 }), '1255', 'планшет: .mobile-topbar (1250) действует до 768 px')
    assert.equal(await zOf({ width: 390, height: 900 }), '1255')
    assert.equal(await zOf({ width: 1400, height: 1000 }), '1000')

    const { page, errors, close } = await open()
    try {
      await search(page, 'дренаж')
      const [got, want] = await page.evaluate(() => {
        const probe = document.createElement('i')
        probe.style.color = 'var(--text-secondary)'
        document.body.append(probe)
        const expected = getComputedStyle(probe).color
        probe.remove()
        return [getComputedStyle(document.querySelector('.gpr-row--conflict .gpr-work-meta')).color, expected]
      })
      assert.equal(got, want, 'на подсвеченной строке «Требует уточнения» — --text-secondary, не --text-tertiary')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })
})
