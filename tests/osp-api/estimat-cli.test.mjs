// Настройки ESTIMAT_* (parseEstimat в server/osp-api/src/config.js) и команда probe (server/osp-api/src/estimat-cli.js) против
// поддельного EstiMat (tests/osp-api/lib/fake-estimat.mjs). Базы и сети не нужно. Проверяем: ошибка настройки не роняет службу
// (config_invalid с именами переменных, без значений), строгий режим CLI называет переменную, probe печатает роль, права, версию
// и признак волны EstiMat, недостающее право — код 4, ключ не печатается ни при успехе, ни при отказе.
import { describe, it, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { parseEstimat, loadConfig } from '../../server/osp-api/src/config.js'
import { runEstimatCli } from '../../server/osp-api/src/estimat-cli.js'
import { ESTIMAT_DEFAULT_URL } from '../../server/osp-api/src/lib/estimatClient.js'
import { startFakeEstimat, TOKEN } from './lib/fake-estimat.mjs'

const SECRET_PART = TOKEN.slice(TOKEN.indexOf('.') + 1)

describe('parseEstimat: настройки ESTIMAT_*', () => {
  it('выключено по умолчанию; негодные числа при выключенной возможности — без ошибок', () => {
    const s = parseEstimat({ ESTIMAT_TICK_MS: 'abc' })
    assert.equal(s.sync, false)
    assert.equal(s.baseUrl, ESTIMAT_DEFAULT_URL)
    assert.equal(s.tickMs, undefined)
    assert.deepEqual(s.configErrors, [])
  })
  it('включено и настроено: адрес, хосты, ключ (с обрезкой краёв), интервалы, режим карточки ВОР', () => {
    const s = parseEstimat({
      ESTIMAT_SYNC: '1', ESTIMAT_TOKEN: ` ${TOKEN}\n`, ESTIMAT_HOSTS: 'API.estimat.su10.ru', ESTIMAT_TICK_MS: '60000',
      ESTIMAT_INTERVAL_MIN: '30', ESTIMAT_FULL_DAYS: '7', ESTIMAT_RATE_PER_MIN: '150', ESTIMAT_VOR_DETAIL: 'OFF',
    })
    assert.deepEqual(s.configErrors, [])
    assert.equal(s.token, TOKEN)
    assert.deepEqual(s.hosts, ['api.estimat.su10.ru'])
    assert.equal(s.tickMs, 60_000)
    assert.equal(s.intervalMin, 30)
    assert.equal(s.fullDays, 7)
    assert.equal(s.ratePerMinute, 150)
    assert.equal(s.vorDetail, 'off')
    assert.equal(parseEstimat({ ESTIMAT_SYNC: '1', ESTIMAT_TOKEN: TOKEN }).vorDetail, 'auto')
  })
  it('ошибки настройки — config_invalid по именам, без значений; служба не падает', () => {
    const env = {
      ESTIMAT_SYNC: '1', ESTIMAT_TOKEN: 'Bearer abc def', ESTIMAT_BASE_URL: 'http://estimat.example', ESTIMAT_HOSTS: 'bad host!',
      ESTIMAT_RATE_PER_MIN: '900', ESTIMAT_VOR_DETAIL: 'always',
    }
    const s = parseEstimat(env)
    assert.deepEqual(s.configErrors.sort(), ['ESTIMAT_BASE_URL', 'ESTIMAT_HOSTS', 'ESTIMAT_RATE_PER_MIN', 'ESTIMAT_TOKEN', 'ESTIMAT_VOR_DETAIL'])
    assert.equal(s.ratePerMinute, undefined, 'негодное число — значение модуля по умолчанию')
    for (const i of s.configIssues) assert.ok(!i.text.includes('abc def') && !i.text.includes('estimat.example'), i.text)
    const config = loadConfig(env)
    assert.deepEqual(config.estimat.configErrors.sort(), s.configErrors)
    assert.deepEqual(parseEstimat({ ESTIMAT_SYNC: '1' }).configErrors, ['ESTIMAT_TOKEN'], 'без ключа — ошибка настройки')
    assert.deepEqual(parseEstimat({ ESTIMAT_SYNC: '1', ESTIMAT_TOKEN: `"${TOKEN}"` }).configErrors, ['ESTIMAT_TOKEN'], 'ключ в кавычках')
  })
  it('строгий режим (CLI) — первая ошибка исключением с именем переменной', () => {
    assert.throws(() => parseEstimat({ ESTIMAT_SYNC: '1', ESTIMAT_TOKEN: TOKEN, ESTIMAT_FULL_DAYS: '0' }, { strict: true }), /^Error: ESTIMAT_FULL_DAYS:/)
    assert.throws(() => loadConfig({ ESTIMAT_SYNC: '1' }, { strictEstimat: true }), /ESTIMAT_TOKEN/)
  })
})

describe('estimat-cli probe против поддельного EstiMat', () => {
  let fake
  let out
  let err
  const deps = () => ({
    stdout: (l) => out.push(l),
    stderr: (l) => err.push(l),
    estimatClient: { baseUrl: fake.url, allowLoopback: true, sleep: async () => {} },
  })
  const run = (argv, env = { ESTIMAT_TOKEN: TOKEN }) => runEstimatCli(argv, { env, deps: deps() })
  const noSecrets = () => {
    for (const line of [...out, ...err]) for (const s of [TOKEN, SECRET_PART]) assert.ok(!line.includes(s), `ключ в выводе: ${line}`)
  }

  before(async () => { fake = await startFakeEstimat() })
  after(async () => { await fake.close() })
  beforeEach(() => {
    fake.reset()
    out = []
    err = []
  })

  it('неверные аргументы — код 1 и подсказка', async () => {
    assert.equal(await run([]), 1)
    assert.equal(await run(['sync']), 1)
    assert.equal(await run(['probe', '--project', 'не-uuid']), 1)
    assert.equal(await run(['probe', 'лишнее']), 1)
    assert.match(err.join('\n'), /Использование/)
    assert.equal(fake.requests.length, 0)
  })
  it('нет ключа или опечатка в настройке — FAIL с именем переменной, код 4, в сеть не ходит', async () => {
    assert.equal(await run(['probe'], {}), 4)
    assert.match(err.at(-1), /ESTIMAT_TOKEN/)
    assert.equal(await run(['probe'], { ESTIMAT_TOKEN: TOKEN, ESTIMAT_VOR_DETAIL: 'всегда' }), 4)
    assert.match(err.at(-1), /ESTIMAT_VOR_DETAIL/)
    assert.equal(fake.requests.length, 0)
    noSecrets()
  })
  it('ключ годится: роль, права, охват, срок, волна EstiMat, число проектов; код 0', async () => {
    fake.seedProject({ n: 1 })
    fake.seedProject({ n: 2 })
    fake.state.role = 'engineer'
    assert.equal(await run(['probe']), 0)
    const text = out.join('\n')
    assert.match(text, /ключ принят, роль engineer, API 1\.18\.0, контракт c0ffee00c0ff…/)
    assert.doesNotMatch(text, /WARN роль/)
    assert.match(text, /нужные есть/)
    assert.match(text, /Охват ключа: все объекты/)
    assert.match(text, /Срок ключа: бессрочный/)
    assert.match(text, /карточка и состав ВОР EstiMat — нет \(not_in_api\)/)
    assert.match(text, /Проектов доступно: 2/)
    assert.deepEqual(fake.violations, [])
    noSecrets()
  })
  it('--project: смета, справочники, шифры, первая страница состава, ВОР — только числа, без названий и ФИО', async () => {
    const seed = fake.seedProject({ n: 1, items: 150, vors: 3, multiple: true })
    fake.extraOperations = ['GET /vors/{vorId}', 'GET /vors/{vorId}/items']
    assert.equal(await run(['probe', '--project', seed.projectId]), 0)
    const text = out.join('\n')
    assert.match(text, /карточка и состав ВОР EstiMat — есть/)
    assert.match(text, /Проект 100001: смета есть \(WARN смет несколько/)
    assert.match(text, /Зон 1, типов местоположения 1, меток 1, шифров РД 1/)
    assert.match(text, /разделов 1, видов работ 1/)
    assert.match(text, /строк на первой странице 100 \(есть ещё\); наборов шифров по видам работ 1/)
    assert.match(text, /ВОР в реестре сметы: 3/)
    assert.doesNotMatch(text, /Объект 1|Сметчик|Пример|Работа/)
    noSecrets()
  })
  it('проект без сметы — так и пишет, код 0', async () => {
    const seed = fake.seedProject({ n: 4, estimate: false })
    assert.equal(await run(['probe', '--project', seed.projectId]), 0)
    assert.match(out.join('\n'), /Проект 100004: сметы нет/)
  })
  it('нет права роли — FAIL с перечнем и ролью engineer, код 4; чужая роль, сужение и срок ключа — WARN', async () => {
    fake.state.scopes = ['estimates:read']
    fake.state.projectId = fake.seedProject().projectId
    fake.state.expiresAt = '2027-01-01T00:00:00.000Z'
    assert.equal(await run(['probe']), 4)
    const text = out.join('\n')
    assert.match(text, /FAIL нет прав: vor:read, catalog:read — нужна роль engineer, «Инженер-сметчик»/)
    assert.match(text, /WARN роль rp: живые ВОР служба включает только с ролью engineer/)
    assert.doesNotMatch(text, /роль rp \(/, 'подсказка не советует роль УОК-офиса')
    assert.match(text, /WARN ключ сужен до одного объекта/)
    assert.match(text, /WARN ключ действует до 2027-01-01/)
    noSecrets()
  })
  it('EstiMat отклонил ключ — FAIL без ключа в тексте, код 4', async () => {
    fake.revoked = true
    assert.equal(await run(['probe']), 4)
    assert.match(err.at(-1), /^FAIL EstiMat отклонил ключ \(HTTP 401, api_token_revoked\)/)
    noSecrets()
  })
  it('спецификация недоступна — WARN, остальное проверено, код 0', async () => {
    fake.fail('/openapi.json', { status: 502, body: '<html/>', times: 10 })
    assert.equal(await run(['probe']), 0)
    assert.match(out.join('\n'), /WARN спецификация не прочитана \(http 502\)/)
  })
})
