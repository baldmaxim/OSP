// EstiMat — ручные команды. На сервере corp — в образе выложенного выпуска с настройками портала (по образцу signal-cli.js):
//
//   node src/estimat-cli.js probe
//   node src/estimat-cli.js probe --project <uuid проекта EstiMat>
//
//   probe — только чтение, в базу не ходит: ключ принят ли, роль (живым ВОР нужна engineer), права (нужны estimates:read,
//           vor:read, catalog:read), версия API и отпечаток контракта, сужен ли ключ до объекта и есть ли у него срок, есть
//           ли в спецификации операции волны EstiMat (карточка и состав ВОР), сколько проектов видно. С --project — ещё код
//           проекта, есть ли смета (и не одна ли), сколько строк на первой странице состава, справочников, шифров и ВОР.
//           Названий, ФИО и строк сметы не печатает.
//
// Настройки — те же переменные, что у службы (ESTIMAT_*); ESTIMAT_SYNC для команды не нужен, опечатка в ESTIMAT_* — отказ с
// именем переменной. Ключ не печатается. Выход: 0 — готово; 4 — сбой или ключ не годится (нет прав, отказ EstiMat);
// 1 — ошибка запуска (неверные аргументы).
//
// Для тестов экспортируется runEstimatCli(argv, { env, deps }) → код выхода. deps — только из кода теста, из окружения не
// читается и проверку хостов в окружении не ослабляет:
//   deps.estimatClient — параметры createEstimatClient поверх настроек (baseUrl, allowLoopback, sleep …);
//   deps.stdout/stderr — приёмники строк вместо console.log / console.error.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { loadConfig } from './config.js'
import { createEstimatClient, redact, tokenSecrets } from './lib/estimatClient.js'
import { createEstimatApi, checkCapabilities, ESTIMAT_VOR_DETAIL_OPERATIONS } from './lib/estimatApi.js'
import { ESTIMAT_LIVE_ROLE } from './lib/estimatCapability.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const fmt = (n) => Number(n).toLocaleString('ru-RU')

function makeIo(deps) {
  const out = typeof deps.stdout === 'function' ? deps.stdout : (line) => console.log(line)
  const err = typeof deps.stderr === 'function' ? deps.stderr : (line) => console.error(line)
  return {
    out,
    err,
    log: {
      info: (obj, msg) => err(JSON.stringify({ level: 'info', msg, ...obj })),
      warn: (obj, msg) => err(JSON.stringify({ level: 'warn', msg, ...obj })),
    },
  }
}

function usage(io) {
  io.err('Использование: node src/estimat-cli.js probe [--project <uuid>]')
  return 1
}

const why = (err) => `${err?.code || 'error'}${err?.status ? ` ${err.status}` : ''}`

async function probe({ api, io }, { projectId }) {
  const started = Date.now()
  const caps = await api.capabilities()
  const check = checkCapabilities(caps)
  io.out(`EstiMat: ключ принят, роль ${caps.role}, API ${caps.apiVersion}${caps.contractSha256 ? `, контракт ${caps.contractSha256.slice(0, 12)}…` : ''}`)
  let code = 0
  if (check.ok) io.out(`Права: ${caps.scopes.length} — нужные есть`)
  else {
    io.out(`FAIL нет прав: ${check.missing.join(', ')} — нужна роль ${ESTIMAT_LIVE_ROLE}, «Инженер-сметчик» (estimates:read, vor:read, catalog:read)`)
    code = 4
  }
  if (caps.role !== ESTIMAT_LIVE_ROLE) io.out(`WARN роль ${caps.role}: живые ВОР служба включает только с ролью ${ESTIMAT_LIVE_ROLE} («Инженер-сметчик»)`)
  io.out(check.narrowed ? 'WARN ключ сужен до одного объекта: остальные объекты ОСП он не увидит' : 'Охват ключа: все объекты')
  io.out(check.expiresAt ? `WARN ключ действует до ${check.expiresAt}: нужен бессрочный` : 'Срок ключа: бессрочный')

  try {
    const spec = await api.openapi()
    const have = new Set(spec.operations || [])
    const wave = ESTIMAT_VOR_DETAIL_OPERATIONS.filter((op) => have.has(op))
    io.out(`Спецификация ${spec.apiVersion || '?'}: карточка и состав ВОР EstiMat — ${wave.length === ESTIMAT_VOR_DETAIL_OPERATIONS.length ? 'есть' : 'нет (not_in_api)'}`)
  } catch (err) {
    io.out(`WARN спецификация не прочитана (${why(err)}): карточка и состав ВОР EstiMat будут недоступны`)
  }

  const projects = check.missing.includes('estimates:read') ? null : await api.listProjects()
  if (projects) io.out(`Проектов доступно: ${fmt(projects.length)}`)

  if (projectId) {
    if (check.missing.includes('estimates:read')) return 4
    const project = await api.getProject(projectId)
    const estimate = await api.getProjectEstimate(projectId)
    io.out(`Проект ${project.code}: ${estimate ? `смета есть${estimate.multiple ? ' (WARN смет несколько — EstiMat берёт самую раннюю)' : ''}` : 'сметы нет'}`)
    const [zones, types, tags, ciphers] = await Promise.all([
      api.listZones(projectId), api.listLocationTypes(projectId), api.listLocationTags(projectId), api.listCiphers(projectId),
    ])
    io.out(`Зон ${fmt(zones.length)}, типов местоположения ${fmt(types.length)}, меток ${fmt(tags.length)}, шифров РД ${fmt(ciphers.length)}`)
    if (!check.missing.includes('catalog:read')) {
      const [categories, costTypes] = await Promise.all([api.listCategories(), api.listCostTypes()])
      io.out(`Справочник: разделов ${fmt(categories.length)}, видов работ ${fmt(costTypes.length)}`)
    }
    if (estimate) {
      const first = await api.listItemsPage(estimate.estimateId, { limit: 100 })
      const sets = await api.listCostTypeCiphers(estimate.estimateId)
      io.out(`Состав: строк на первой странице ${fmt(first.rows.length)}${first.nextCursor ? ' (есть ещё)' : ''}; наборов шифров по видам работ ${fmt(sets.length)}${first.warnings.length ? `; WARN ${first.warnings.length} предупр.` : ''}`)
      if (!check.missing.includes('vor:read')) {
        const { vors } = await api.readAllVors(estimate.estimateId)
        io.out(`ВОР в реестре сметы: ${fmt(vors.length)}`)
      }
    }
  }
  io.out(`Готово за ${((Date.now() - started) / 1000).toFixed(1)} с`)
  return code
}

function parseArgs(rest) {
  if (!rest.length) return { projectId: null }
  if (rest.length === 2 && rest[0] === '--project' && UUID.test(rest[1])) return { projectId: rest[1].toLowerCase() }
  return null
}

export async function runEstimatCli(argv, { env = process.env, deps = {} } = {}) {
  const io = makeIo(deps)
  const [cmd, ...rest] = argv
  if (cmd !== 'probe') return usage(io)
  const args = parseArgs(rest)
  if (!args) return usage(io)
  let secrets = tokenSecrets(String(env.ESTIMAT_TOKEN || '').trim())
  try {
    // Строгий режим: опечатка в ESTIMAT_* — отказ с именем переменной (код 4), а не молчаливое умолчание, как у службы.
    const config = loadConfig({ ...env, ESTIMAT_SYNC: '1' }, { strictEstimat: true })
    const s = config.estimat
    secrets = tokenSecrets(s.token)
    const client = createEstimatClient({
      baseUrl: s.baseUrl, hosts: s.hosts, token: s.token, timeoutMs: s.timeoutMs, maxBytes: s.maxBytes, ratePerMinute: s.ratePerMinute,
      log: io.log, ...deps.estimatClient,
    })
    return await probe({ api: createEstimatApi({ client }), io }, args)
  } catch (err) {
    io.err(`FAIL ${redact(err?.message || err, secrets).slice(0, 300)}`)
    return 4
  }
}

function isEntryPoint() {
  try { return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)) } catch { return false }
}

if (isEntryPoint()) {
  runEstimatCli(process.argv.slice(2)).then((code) => { process.exitCode = code }, (err) => {
    console.error(`FAIL ${String(err?.message || err).slice(0, 300)}`)
    process.exitCode = 1
  })
}
