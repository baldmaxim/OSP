// Приёмка полноты «Контур.Фокуса» (план полного объёма §7): две синтетические книги одной компании с меткой в КАЖДОЙ ячейке
// (tests/osp-api/lib/focus-xlsx-builder.mjs: fullRegistryBook — все 59 столбцов реестра, fullCompanyBook — все столбцы всех листов карточки)
// проходят настоящий путь: приём в очередь → разбор в дочернем процессе → сверка и запись воркером в настоящий PostgreSQL → focusReport
// (тот же ответ, что у вкладки и внешнего API). Оба порядка загрузки, даты — реестр новее, карточка новее, равные.
//
// Правило: метка, которой нет в ответе, допустима только для пересечения полей, где по контракту §6 побеждает другая часть (стандартный блок
// отчёта и общие поля: при более новой или равной дате — карточка компании). Общего списка исключений нет: то же поле обязано быть в ответе при
// обратном соотношении дат, а всё остальное — при любом.
//
// Ответы двух соотношений дат сохранены в fixtures/focus-completeness-reports.json — ими UI-тест вкладки (tests/tender/counterparty-focus-tab)
// проверяет показ. Тест сверяет, что файл актуален; обновить: UPDATE_FOCUS_FIXTURE=1 node --test tests/osp-api/focus-completeness.test.mjs
// Нужны Docker, psql и зависимости сервера. Все значения вымышлены.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ROOT, skipReason, psqlAt } from '../db/lib/stand.mjs'
import { startFocusBaseStand } from '../db/lib/focus-stand.mjs'
import { COMPANY_KPP, formula, fullCompanyBook, fullRegistryBook, missingMarkers } from './lib/focus-xlsx-builder.mjs'
import { GUARD_CAPABILITY as GUARD } from '../../server/osp-api/src/lib/dbProtectedColumns.js'

const SERVER = path.join(ROOT, 'server', 'osp-api')
const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'focus-completeness-reports.json')
const depsOk = fs.existsSync(path.join(SERVER, 'node_modules', 'pg'))
const skip = skipReason() || (!depsOk && 'нет зависимостей: npm ci --prefix server/osp-api')
const sha = (buf) => createHash('sha256').update(buf).digest('hex')

// Столбцы реестра, поля которых есть и в карточке компании (контракт §6 и замена стандартного блока более новой выгрузкой): только они могут
// отсутствовать в ответе, когда карточка компании новее реестра или той же даты.
const REGISTRY_OVERLAP = new Set([
  'A', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'P', 'T', 'U', 'V', 'W', 'Y', 'Z', 'AA', 'AB', 'AE', 'AF', 'AG', 'AH',
  'AQ', 'AR', 'AV', 'AW', 'AX', 'AY', 'AZ', 'BD', 'BG',
])
// Общие с реестром поля карточки компании лежат только в «Сводке»; все прочие листы — только у неё и видны при любом соотношении дат.
const COMPANY_OVERLAP_SHEET = 'Сводка'
// Поля «Сводки», которых в реестре нет: видны и тогда, когда реестр новее.
const SUMMARY_ONLY = ['foreign', 'регорган', 'налорган', 'почта', 'допоквэд', 'банк', 'пометка банка', 'статистика', 'владелец']
  .map((name) => `МЕТКА-Сводка-${name}`)

const OLDER = '2026-12-10'
const NEWER = '2026-12-18'
const DATES = {
  registryNewer: { registry: NEWER, company: OLDER },
  companyNewer: { registry: OLDER, company: NEWER },
  sameDate: { registry: OLDER, company: OLDER },
}
const SCENARIOS = Object.keys(DATES).flatMap((dates) => [['registry', 'company'], ['company', 'registry']].map((order) => ({ dates, order })))
const ORDER_TEXT = { 'registry,company': 'реестр, потом карточка', 'company,registry': 'карточка, потом реестр' }
const DATES_TEXT = { registryNewer: 'реестр новее', companyNewer: 'карточка новее', sameDate: 'даты равны' }

describe('полнота «Контур.Фокуса»: обе выгрузки от файла до ответа', { skip, timeout: 900000 }, () => {
  let stand
  let app
  let focus
  let data
  let keyId
  const reports = {}

  const q = async (text_, values = []) => (await app.write(null, (tx) => tx.query(text_, values))).rows

  before(async () => {
    stand = startFocusBaseStand()
    psqlAt(stand.db.port, null, { file: path.join(ROOT, 'migration', 'yandex', '20270317_counterparty_status_inactive.sql') })
    for (const m of ['20270330_counterparty_focus', '20270331_api_keys_counterparties', '20270401_counterparty_focus_user_jobs', '20270405_counterparty_focus_details', '20270410_counterparty_focus_details_limit']) {
      psqlAt(stand.db.port, null, { file: path.join(ROOT, 'migration', 'yandex', `${m}.sql`) })
    }
    const barrierFile = path.join(stand.tmp, 'db-readonly')
    fs.writeFileSync(path.join(stand.tmp, 'required-capabilities'), `${GUARD}\n`)
    const { createDb } = await import(path.join(SERVER, 'src/lib/db.js'))
    const { createFocusImport } = await import(path.join(SERVER, 'src/lib/focusImportWorker.js'))
    const { createWriteBarrier } = await import(path.join(SERVER, 'src/lib/writeBarrier.js'))
    const { createCounterpartiesData } = await import(path.join(SERVER, 'src/lib/counterpartiesData.js'))
    app = createDb({ url: `postgres://postgres@127.0.0.1:${stand.db.port}/postgres`, max: 4, lockTimeoutMs: 15000 })
    // Разбор — настоящий (дочерний процесс), как в службе.
    focus = createFocusImport({
      db: app, isReadOnly: createWriteBarrier({ file: barrierFile, intervalMs: 1000 }), config: { enabled: true, readOnlyFile: barrierFile },
      options: { worker: { parseTimeoutMs: 60000, cleanupEveryMs: 1e12 } },
    })
    data = createCounterpartiesData(app)
    keyId = (await q('select gen_random_uuid() as id'))[0].id
    await q(`insert into osp_private.api_keys (id, name, key_prefix, key_hash, scopes, source)
      values ($1, 'Ключ теста', 'osp_test', $2, array['counterparties_focus_import'], 'portal')`, [keyId, sha(Buffer.from(keyId))])
  })
  after(async () => {
    await app?.close()
    stand?.db.stop()
    if (stand) fs.rmSync(stand.tmp, { recursive: true, force: true })
  })

  async function upload(bytes, reportDate, kind) {
    const owner = { type: 'apiKey', id: keyId }
    const name = kind === 'registry' ? `Мои_контрагенты-${reportDate}.xlsx` : `Полнота-1990000001011-${reportDate}.xlsx`
    const { jobId } = await focus.enqueue({ owner, idempotencyKey: null, fileName: name, reportDate, bytes, sha256: sha(bytes) })
    await focus.worker.tick()
    const job = await focus.getJob({ owner, jobId })
    assert.equal(job.status, 'succeeded', JSON.stringify(job))
    assert.equal(job.result.rows, 1)
    return job.result
  }

  // Своя карточка на каждый прогон, с ИНН и КПП книг (КПП импорт в карточку не пишет, а только сверяет).
  let cards = 0
  const nextInnBody = () => `99000${String(1001 + cards++)}`
  async function newCard(inn) {
    const [card] = await q(`insert into public.counterparties (name, inn, kpp, status) values ('ООО «Полнота»', $1, $2, 'active') returning id`,
      [inn, COMPANY_KPP])
    return card.id
  }
  async function reportOf(cardId) {
    const answer = await data.focus(cardId)
    assert.equal(answer.state, 'ready')
    return answer.report
  }

  // Обе загрузки в свою карточку → книги, итоги заданий и ответ. registry и company — параметры конструктора книг.
  async function run({ dates, order }, { registry = {}, company = {} } = {}) {
    const innBody = nextInnBody()
    const books = { registry: fullRegistryBook({ innBody, ...registry }), company: fullCompanyBook({ innBody, ...company }) }
    const cardId = await newCard(books.registry.inn)
    const results = []
    for (const kind of order) results.push(await upload(books[kind].book, DATES[dates][kind], kind))
    return { books, results, report: await reportOf(cardId) }
  }

  // Ответ без того, что меняется от прогона к прогону (ИНН карточки, время загрузки): для сравнения порядков и с фикстурой.
  const stable = (report) => ({ ...report, source: { ...report.source, importedAt: '2026-12-20T00:00:00.000Z' }, company: { ...report.company, inn: '123456789012' } })

  // Метка может отсутствовать только из-за пересечения полей: overlap — столбцы реестра, поле которых есть со значением в карточке компании
  // (она новее или той же даты); summaryAllowed — метки «Сводки», поле которых есть со значением в более новом реестре.
  function assertComplete({ books, report }, dates, { overlap = REGISTRY_OVERLAP, summaryAllowed = (m) => !SUMMARY_ONLY.includes(m.value) } = {}) {
    const lostRegistry = missingMarkers(books.registry.markers, report)
    const lostCompany = missingMarkers(books.company.markers, report)
    if (dates === 'registryNewer') {
      assert.deepEqual(lostRegistry, [], 'реестр новее: его метки видны все')
      assert.deepEqual(lostCompany.filter((m) => m.where !== COMPANY_OVERLAP_SHEET || !summaryAllowed(m)), [], 'метки карточки компании, которых нет в реестре')
    } else {
      assert.deepEqual(lostCompany, [], 'карточка компании новее или той же даты: её метки видны все')
      assert.deepEqual(lostRegistry.filter((m) => !overlap.has(m.where)), [], 'поля реестра без пары в карточке компании')
    }
  }

  // Один сценарий в обоих порядках: полнота и один и тот же ответ.
  async function bothOrders(dates, options, rules) {
    const answers = []
    for (const order of [['registry', 'company'], ['company', 'registry']]) {
      const got = await run({ dates, order }, options)
      assert.ok(got.books.registry.markers.length > 50 && got.books.company.markers.length > 80, 'книги действительно помечены')
      try {
        assertComplete(got, dates, rules)
      } catch (err) {
        err.message = `${ORDER_TEXT[order]}: ${err.message}`
        throw err
      }
      answers.push(stable(got.report))
    }
    assert.deepEqual(comparable(answers[1]), comparable(answers[0]), 'порядок загрузки на ответ не влияет')
  }

  for (const [index, scenario] of SCENARIOS.entries()) {
    it(`${ORDER_TEXT[scenario.order]}, ${DATES_TEXT[scenario.dates]}: все метки обеих книг в ответе (кроме полей, где побеждает другая часть)`, async () => {
      const got = await run(scenario)
      assert.ok(got.books.registry.markers.length > 150 && got.books.company.markers.length > 200, 'книги действительно помечены')
      assert.deepEqual([got.report.details.warnings, got.report.details.truncated], [[], {}])
      for (const result of got.results) assert.deepEqual([result.warned, result.unknownColumns, result.missingOptional], [undefined, undefined, []])
      assertComplete(got, scenario.dates)
      // Порядок загрузки на ответ не влияет.
      const key = scenario.dates
      if (reports[key]) assert.deepEqual(comparable(stable(got.report)), comparable(reports[key]))
      else reports[key] = stable(got.report)
    })
  }

  // ── Неполные файлы: «выгрузка обновляет только то, что в ней есть» ─────────────────────────────────────
  // Карточка компании без листов «Финансы» и «Арбитраж» и без строки МСП: этих полей реестра она не заменяет.
  const PARTIAL_COMPANY = { omitSheets: ['finance', 'plaintiff', 'defendant'], omitFields: ['Реестр МСП'] }
  const PARTIAL_OVERLAP = new Set([...REGISTRY_OVERLAP].filter((c) => !['K', 'Y', 'Z', 'AA', 'AB', 'AE', 'AF', 'AG', 'AH'].includes(c)))
  // Реестр без необязательных столбцов из пересечения: остаются обязательные «Статус» и «Автоматическая проверка».
  const BARE_REGISTRY = { omit: [...REGISTRY_OVERLAP].filter((c) => c !== 'F' && c !== 'BD') }

  for (const dates of Object.keys(DATES)) {
    it(`карточка компании без листов «Финансы», «Арбитраж» и строки МСП и реестр, ${DATES_TEXT[dates]}: из реестра ничего не пропадает`, async () => {
      await bothOrders(dates, { company: PARTIAL_COMPANY }, { overlap: PARTIAL_OVERLAP })
    })

    it(`реестр без необязательных столбцов и карточка компании, ${DATES_TEXT[dates]}: из карточки компании ничего не пропадает`, async () => {
      await bothOrders(dates, { registry: BARE_REGISTRY }, {
        overlap: new Set(['F', 'BD']), summaryAllowed: (m) => ['МЕТКА-Сводка-статус', 'МЕТКА-Сводка-маркер'].includes(m.value),
      })
    })
  }

  // Отчёт, записанный прежней версией разбора реестра: стандартный блок без source.kind и без расширенных сведений.
  const V1_STANDARD = ['B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'T', 'Y', 'Z', 'AA', 'AB', 'AC', 'AD', 'AE', 'AF', 'AG', 'AH', 'BD', 'BE']
  for (const [title, company, overlap] of [['полная', {}, REGISTRY_OVERLAP], ['без «Финансов», «Арбитража» и МСП', PARTIAL_COMPANY, PARTIAL_OVERLAP]]) {
    for (const dates of ['companyNewer', 'sameDate']) {
      it(`реестр прежней версии, потом карточка компании (${title}), ${DATES_TEXT[dates]}: стандартный блок реестра не теряется`, async () => {
        const innBody = nextInnBody()
        const books = { registry: fullRegistryBook({ innBody }), company: fullCompanyBook({ innBody, ...company }) }
        const cardId = await newCard(books.registry.inn)
        await upload(books.registry.book, DATES[dates].registry, 'registry')
        await q(`update public.counterparties set focus_details = null,
          focus_data = jsonb_set(focus_data, '{source}', (focus_data -> 'source') - array['kind', 'kept', 'keptFrom', 'absent']) where id = $1`, [cardId])
        await upload(books.company.book, DATES[dates].company, 'company')
        const report = await reportOf(cardId)
        assert.deepEqual(missingMarkers(books.company.markers, report), [])
        const standard = books.registry.markers.filter((m) => V1_STANDARD.includes(m.where))
        assert.deepEqual(missingMarkers(standard, report).filter((m) => !overlap.has(m.where)), [], 'поля прежнего отчёта, которых нет в карточке компании')
      })
    }
  }

  // ── Особые формы ячеек ────────────────────────────────────────────────────────────────────────────────
  async function single(kind, options) {
    const innBody = nextInnBody()
    const made = kind === 'registry' ? fullRegistryBook({ innBody, ...options }) : fullCompanyBook({ innBody, ...options })
    const cardId = await newCard(made.inn)
    const result = await upload(made.book, NEWER, kind)
    const report = await reportOf(cardId)
    return { made, result, report, lost: missingMarkers(made.markers, report) }
  }

  it('два значения у полей «Сводки» с одним значением: видны оба', async () => {
    const { lost, report } = await single('company', { extraValues: true })
    assert.deepEqual(lost, [])
    assert.ok(report.details.recordDates.filter((r) => r.value?.includes('второе')).length >= 10)
  })

  it('текст вместо даты и числа («Бессрочно») и дробный балл: значения видны, о каждом — замечание', async () => {
    const { lost, report, result } = await single('company', { textDates: true })
    assert.deepEqual(lost, [])
    assert.equal(report.details.ekg.score, 87.5)
    assert.equal(result.warned, 1)
    assert.ok(report.details.warnings.length >= 8, JSON.stringify(report.details.warnings))
  })

  it('связи без пустых строк и перечень названий без реквизитов: каждая строка — своя запись', async () => {
    const { lost, report } = await single('registry', { compact: true })
    assert.deepEqual(lost, [])
    assert.deepEqual(report.details.shares.map((x) => [x.name, x.inn === null]),
      [['МЕТКА-R-имя-1', false], ['МЕТКА-R-имя-2', false], ['МЕТКА-R-без реквизитов-1', true], ['МЕТКА-R-без реквизитов-2', true]])
  })

  it('задолженность по налогам за 72 месяца: видны все периоды и значения', async () => {
    const { lost, report } = await single('company', { debtMonths: 72 })
    assert.deepEqual(lost, [])
    assert.equal(report.details.taxDebts.periods.length, 72)
    assert.deepEqual(report.details.truncated, {})
  })

  it('переименованный столбец листа: пропавшее значение названо замечаниями', async () => {
    const { lost, report, result } = await single('company', { renamed: { 'Статус': 'Состояние' } })
    assert.deepEqual(lost.map((m) => m.value), ['МЕТКА-Лицензии-статус'])
    assert.deepEqual(report.details.warnings, ['Лист «Лицензии»: незнакомый столбец «Состояние»', 'Лист «Лицензии»: не найден столбец «Статус»'])
    assert.equal(result.warned, 1)
  })

  // Нечитаемое значение «Сводки» не стирает то, что известно из реестра.
  it('текст вместо даты, капитала и численности в карточке компании поверх реестра: значения реестра остаются', async () => {
    await bothOrders('companyNewer', { company: { textDates: true } }, { overlap: new Set([...REGISTRY_OVERLAP].filter((c) => !['G', 'L', 'T'].includes(c))) })
  })

  // Контракт v2 §8.5: от настоящего разбора до ответа. Нечитаемая ячейка не стирает ни своё поле стандартного блока, ни связанные с ним.
  it('нечитаемые ячейки новой выгрузки реестра: поля стандартного блока и их группы остаются прежними, с датой прежней выгрузки', async () => {
    const innBody = nextInnBody()
    const first = fullRegistryBook({ innBody })
    const cardId = await newCard(first.inn)
    await upload(first.book, OLDER, 'registry')
    const before = await reportOf(cardId)
    // Z — выручка (AA того же года читается), J — вид деятельности, L — численность, AC — производства, AF — дела ответчика; AH — дела истца читаются.
    const second = fullRegistryBook({ innBody, override: { J: 43.2, L: 'несколько', Z: 'много', AA: 99, AC: 'сто', AF: 'пара', AH: 77 } })
    const result = await upload(second.book, NEWER, 'registry')
    const report = await reportOf(cardId)

    assert.equal(result.warned, 1)
    assert.equal(report.reportDate, NEWER)
    assert.deepEqual(report.finance, before.finance, 'финансы — прежние целиком: новую прибыль к старому году не подмешивают')
    assert.deepEqual(report.arbitration.defendant, before.arbitration.defendant)
    assert.deepEqual(report.enforcement, before.enforcement)
    assert.equal(report.details.registryDates.enforcement, OLDER)
    assert.deepEqual([report.company.staff, report.company.okvedCode, report.company.okvedName],
      [before.company.staff, before.company.okvedCode, before.company.okvedName])
    assert.equal(report.arbitration.plaintiff.count, 77, 'читаемая группа взята из нового файла')
    const keptPaths = ['company.staff', 'company.okvedCode', 'company.okvedName', 'finance.year', 'finance.revenue', 'finance.netProfit',
      'finance.balance', 'arbitration.defendant.count', 'arbitration.defendant.amount']
    assert.deepEqual(Object.keys(report.keptFields).sort(), [...keptPaths].sort())
    assert.ok(Object.values(report.keptFields).every((from) => from.date === OLDER && from.kind === 'registry'))
    // Часть «реестр» в сведениях показывает новый файл: о каждой нечитаемой ячейке — замечание.
    assert.equal(report.details.warnings.filter((w) => w.includes('значение не распознано')).length, 5, JSON.stringify(report.details.warnings))
  })

  // Оба значения вкладка берёт из части реестра: нечитаемая ячейка не должна ни стирать их, ни выдавать половину нового значения.
  it('нечитаемые сумма производств и «Другая информация»: в ответе прежние значения со своей датой', async () => {
    const innBody = nextInnBody()
    const first = fullRegistryBook({ innBody, override: { AD: 2 } })
    const cardId = await newCard(first.inn)
    await upload(first.book, OLDER, 'registry')
    const before = await reportOf(cardId)
    assert.equal(before.enforcement.count, 2)
    assert.ok(before.enforcement.amount !== null && before.company.otherInfo !== null)
    const second = fullRegistryBook({ innBody, override: { AD: 5, AC: 'много', BE: formula('1+1') } })
    await upload(second.book, NEWER, 'registry')
    const report = await reportOf(cardId)
    assert.equal(report.reportDate, NEWER)
    assert.deepEqual(report.enforcement, before.enforcement, 'новое число к прежней сумме не подмешивается')
    assert.equal(report.company.otherInfo, before.company.otherInfo)
    assert.deepEqual([report.details.registryDates.enforcement, report.details.registryDates.otherInfo], [OLDER, OLDER])
    assert.equal(report.details.warnings.filter((w) => w.includes('значение не распознано')).length, 2, JSON.stringify(report.details.warnings))
  })

  // Две книги сценариев различаются только ИНН карточки и строкой реестра: для сравнения порядков ИНН книг убирается.
  function comparable(report) {
    return JSON.parse(JSON.stringify(report).replace(/"99000\d{5}"/g, '"ИНН"'))
  }

  it('сохранённые для вкладки ответы совпадают с тем, что отдаёт настоящий путь', async () => {
    const actual = JSON.parse(JSON.stringify({ registryNewer: reports.registryNewer, companyNewer: reports.companyNewer }))
    assert.ok(actual.registryNewer && actual.companyNewer)
    if (process.env.UPDATE_FOCUS_FIXTURE === '1') fs.writeFileSync(FIXTURE, `${JSON.stringify(actual, null, 1)}\n`)
    const saved = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))
    assert.deepEqual(comparable(actual.registryNewer), comparable(saved.registryNewer), 'фикстура устарела: UPDATE_FOCUS_FIXTURE=1')
    assert.deepEqual(comparable(actual.companyNewer), comparable(saved.companyNewer), 'фикстура устарела: UPDATE_FOCUS_FIXTURE=1')
  })
})
