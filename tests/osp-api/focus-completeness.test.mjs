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
import { COMPANY_KPP, fullCompanyBook, fullRegistryBook, missingMarkers } from './lib/focus-xlsx-builder.mjs'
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

  async function upload(bytes, reportDate, name) {
    const owner = { type: 'apiKey', id: keyId }
    const { jobId } = await focus.enqueue({ owner, idempotencyKey: null, fileName: name, reportDate, bytes, sha256: sha(bytes) })
    await focus.worker.tick()
    const job = await focus.getJob({ owner, jobId })
    assert.equal(job.status, 'succeeded', JSON.stringify(job))
    assert.deepEqual([job.result.rows, job.result.warned, job.result.unknownColumns, job.result.missingOptional], [1, undefined, undefined, []])
    return job.result
  }

  // Карточка сценария (своя, с ИНН и КПП книг: КПП импорт в карточку не пишет, а только сверяет) → обе загрузки → ответ.
  async function run(index, { dates, order }) {
    const innBody = `99000${String(1001 + index)}`
    const books = { registry: fullRegistryBook({ innBody }), company: fullCompanyBook({ innBody }) }
    const [card] = await q(`insert into public.counterparties (name, inn, kpp, status) values ('ООО «Полнота»', $1, $2, 'active') returning id`,
      [books.registry.inn, COMPANY_KPP])
    for (const kind of order) {
      await upload(books[kind].book, DATES[dates][kind], kind === 'registry' ? `Мои_контрагенты-${DATES[dates][kind]}.xlsx` : `Полнота-1990000001011-${DATES[dates][kind]}.xlsx`)
    }
    const answer = await data.focus(card.id)
    assert.equal(answer.state, 'ready')
    return { books, report: answer.report }
  }

  for (const [index, scenario] of SCENARIOS.entries()) {
    it(`${ORDER_TEXT[scenario.order]}, ${DATES_TEXT[scenario.dates]}: все метки обеих книг в ответе (кроме полей, где побеждает другая часть)`, async () => {
      const { books, report } = await run(index, scenario)
      assert.ok(books.registry.markers.length > 150 && books.company.markers.length > 200, 'книги действительно помечены')
      assert.deepEqual([report.details.warnings, report.details.truncated], [[], {}])
      const lostRegistry = missingMarkers(books.registry.markers, report)
      const lostCompany = missingMarkers(books.company.markers, report)
      if (scenario.dates === 'registryNewer') {
        assert.deepEqual(lostRegistry, [], 'реестр новее: его метки видны все')
        assert.deepEqual(lostCompany.filter((m) => m.where !== COMPANY_OVERLAP_SHEET), [], 'листы карточки компании есть только у неё')
        assert.deepEqual(lostCompany.filter((m) => SUMMARY_ONLY.includes(m.value)), [], 'поля «Сводки», которых нет в реестре')
      } else {
        assert.deepEqual(lostCompany, [], 'карточка компании новее или той же даты: её метки видны все')
        assert.deepEqual(lostRegistry.filter((m) => !REGISTRY_OVERLAP.has(m.where)), [], 'поля реестра без пары в карточке компании')
      }
      // Порядок загрузки на ответ не влияет.
      const key = scenario.dates
      const stable = { ...report, source: { ...report.source, importedAt: '2026-12-20T00:00:00.000Z' }, company: { ...report.company, inn: '123456789012' } }
      if (reports[key]) assert.deepEqual(comparable(stable), comparable(reports[key]))
      else reports[key] = stable
    })
  }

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
