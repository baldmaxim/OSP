// Выгрузка заявок ДП/ДС — ручные команды пересчёта SHA-256 файлов заявок и записей реестра (по образцу signal-cli.js). На сервере corp —
// в образе выложенного выпуска с настройками портала (S3_*, OSP_DB_URL, OSP_DB_CA_FILE):
//
//   node src/doc-review-cli.js backfill-sha256 [--dry-run] [--limit N]
//   node src/doc-review-cli.js verify-sha256 [--limit N] [--fix]
//
//   backfill-sha256 — хеш файлов заявок и записей реестра с пустым sha256, только строки старше часа (до этого повтор подтверждения
//                  загрузки получил бы отказ). Байты читаются одним запросом с условием «объект тот же, что при подтверждении
//                  загрузки» (If-Match: content_etag) и хешируются потоком. Подменённый объект, отсутствующий объект и размер, не
//                  совпавший с записанным, — в отчёт без записи. Запись условная (sha256 всё ещё пуст): параллельный запуск и такт
//                  службы друг друга не перезапишут. --limit N — не больше N прочитанных файлов за запуск: подмена и отсутствие объекта
//                  определяются без чтения тела, в предел не входят (такие файлы не заслоняют остальные при повторных запусках).
//     --dry-run  — пробный режим: только числа из базы (сколько файлов, объём, у скольких есть отпечаток объекта, сколько моложе часа
//                  и ждёт). В хранилище не ходит вовсе (ни HeadObject, ни GetObject), в базу не пишет, барьера записи не требует:
//                  подмену и отсутствие объекта покажет сам пересчёт, а читать сотни мегабайт ради цифры незачем.
//   verify-sha256  — сверка записанных значений с байтами (те же условия чтения). Без --fix ничего не пишет: только отчёт о
//                  расхождениях. --fix — исправляет значение там, где объект подтверждён отпечатком (If-Match прошёл); у файлов без
//                  отпечатка объекта и у строк моложе часа (как у расчёта) расхождение только в отчёте. Применять --fix — по решению
//                  владельца после отчёта.
//
// Настройки — те же переменные, что у службы (OSP_DB_URL, S3_*, OSP_DB_READONLY_FILE); OSP_DOC_REVIEW для команд не нужен.
// Барьер записи на время переноса (OSP_DB_READONLY_FILE при настроенном шлюзе OSP_PGRST_*) соблюдается так же, как службой: команды,
// которые пишут (backfill-sha256 без --dry-run, verify-sha256 --fix), при закрытом барьере ничего не пишут и выходят с кодом 4.
// В отчёте — счётчики и ID строк s3_documents; имён файлов, ключей хранилища, адресов и содержимого нет.
// Выход: 0 — готово; 3 — есть файлы, которым нужно решение владельца (объект изменён после загрузки, нет в хранилище, размер не
// совпал, записанный хеш неверен и не исправлен); 4 — сбой или отказ (база, хранилище не отвечает, ошибки чтения, барьер записи,
// не настроено); 1 — ошибка запуска (аргументы).
//
// Для тестов экспортируется runDocReviewCli(argv, { env, deps }) → код выхода (process.exitCode не трогает). deps — только из кода теста:
//   deps.db — готовая обёртка базы (CLI её не закрывает); deps.s3 — клиент хранилища вместо созданного по настройкам;
//   deps.isReadOnly — вместо барьера из настроек; deps.hashes — параметры createDocReviewHashes (minAgeMs, batch);
//   deps.stdout/stderr — приёмники строк вместо console.log / console.error.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { loadConfig } from './config.js'
import { createDb } from './lib/db.js'
import { createWriteBarrier } from './lib/writeBarrier.js'
import { createDocReviewHashes, needsAttention } from './lib/docReviewHashes.js'

const fmt = (n) => Number(n).toLocaleString('ru-RU')
const MAX_IDS = 50

function fmtBytes(n) {
  const v = Number(n) || 0
  if (v >= 1024 ** 3) return `${(v / 1024 ** 3).toFixed(2).replace('.', ',')} ГБ`
  if (v >= 1024 ** 2) return `${(v / 1024 ** 2).toFixed(1).replace('.', ',')} МБ`
  return `${fmt(v)} Б`
}

function makeIo(deps) {
  const out = typeof deps.stdout === 'function' ? deps.stdout : (line) => console.log(line)
  const err = typeof deps.stderr === 'function' ? deps.stderr : (line) => console.error(line)
  return { out, err }
}

function usage(io) {
  io.err('Использование: node src/doc-review-cli.js backfill-sha256 [--dry-run] [--limit N] | verify-sha256 [--limit N] [--fix]')
  return 1
}

// Барьер записи закрыт: команда, которая пишет в базу, ничего не меняет и сообщает об этом (код выхода 4).
function barrierRefused(io) {
  io.err('FAIL запись закрыта барьером переноса: команда ничего не изменила, повторите после окончания переноса данных')
  return 4
}

// Аргументы: флаги без значения и --limit N (целое от 1). Любое другое, повтор — отказ (null).
function parseArgs(cmd, rest) {
  const flags = cmd === 'backfill-sha256' ? ['--dry-run'] : ['--fix']
  const out = { limit: null, flag: false }
  let seenLimit = false
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]
    if (arg === flags[0]) {
      if (out.flag) return null
      out.flag = true
    } else if (arg === '--limit') {
      const value = rest[i + 1]
      if (seenLimit || value === undefined || !/^[1-9]\d{0,9}$/.test(value)) return null
      out.limit = Number(value)
      seenLimit = true
      i += 1
    } else return null
  }
  return out
}

const ids = (list) => {
  const shown = list.slice(0, MAX_IDS).join(', ')
  return list.length > MAX_IDS ? `${shown} и ещё ${fmt(list.length - MAX_IDS)}` : shown
}
const line = (io, title, list) => { if (list.length) io.out(`${title}: ${fmt(list.length)} — ID: ${ids(list)}`) }

function printProblems(io, r) {
  line(io, 'Объект изменён после загрузки (отпечаток не совпал), хеш не записан', r.changed)
  line(io, 'Нет объекта в хранилище', r.missing)
  line(io, 'Размер объекта не совпал с записанным', r.sizeMismatch)
  if (r.failed.length) {
    const codes = [...new Set(r.failed.map((f) => f.code))].join(', ')
    io.out(`Не прочитано из-за ошибки хранилища: ${fmt(r.failed.length)} (${codes}) — ID: ${ids(r.failed.map((f) => f.id))}`)
  }
  line(io, 'Уже изменено параллельным запуском (пропущено)', r.raced)
}

const STOPPED = {
  limit: 'остановлено по пределу порции (--limit): остальные файлы — в следующем запуске',
  read_only: 'остановлено: запись закрыта барьером переноса',
  storage: 'остановлено: хранилище отвечает ошибками',
  aborted: 'остановлено',
  deadline: 'остановлено по сроку',
}

async function dryRun({ hashes, io }, args) {
  const p = await hashes.plan({ limit: args.limit })
  io.out('Пробный режим: в хранилище и базу ничего не пишется, байты не читаются.')
  const a = p.ready
  io.out(`К пересчёту (без хеша, старше часа): файлов ${fmt(a.files)}, ${fmtBytes(a.bytes)}; с отпечатком объекта ${fmt(a.withEtag)}, без отпечатка ${fmt(a.noEtag)}${a.noSize ? `, без размера ${fmt(a.noSize)}` : ''}`)
  io.out(`Моложе часа (ждут, пока не берутся): ${fmt(p.tooNew)}; хеш уже записан: ${fmt(p.hashed)}`)
  if (args.limit) io.out(`В запуске с --limit ${fmt(args.limit)}: файлов ${fmt(p.selected.files)}, ${fmtBytes(p.selected.bytes)}`)
  return 0
}

async function backfill({ hashes, io, isReadOnly }, args) {
  if (isReadOnly()) return barrierRefused(io)
  const started = Date.now()
  const r = await hashes.backfill({ limit: args.limit })
  io.out(`Взято в работу файлов: ${fmt(r.processed)}; прочитано ${fmtBytes(r.bytes)} за ${((Date.now() - started) / 1000).toFixed(1)} с`)
  io.out(`Хеш записан: ${fmt(r.written.length)}`)
  printProblems(io, r)
  if (r.stopped) io.out(STOPPED[r.stopped] || `остановлено (${r.stopped})`)
  if (r.stopped === 'read_only') return barrierRefused(io)
  if (r.failed.length || r.stopped === 'storage' || r.stopped === 'aborted') return 4
  return needsAttention(r) ? 3 : 0
}

async function verify({ hashes, io, isReadOnly }, args) {
  if (args.flag && isReadOnly()) return barrierRefused(io)
  const started = Date.now()
  const r = await hashes.verify({ limit: args.limit, fix: args.flag })
  io.out(`Проверено файлов: ${fmt(r.checked)} из взятых ${fmt(r.processed)}; прочитано ${fmtBytes(r.bytes)} за ${((Date.now() - started) / 1000).toFixed(1)} с`)
  io.out(`Записанный хеш совпал с байтами: ${fmt(r.same)}`)
  line(io, 'Записанный хеш НЕ совпал с байтами', r.different)
  if (args.flag) {
    line(io, 'Исправлено', r.fixed)
    line(io, 'Не исправлено (нет отпечатка объекта: подмену от ошибки не отличить)', r.notFixed)
    line(io, 'Не исправлено (строка моложе часа: заявленный отпечаток ещё нужен повтору подтверждения загрузки)', r.young)
  } else if (r.different.length) {
    io.out('Ничего не изменено. Исправление — verify-sha256 --fix, по решению владельца после этого отчёта.')
  }
  printProblems(io, { ...r, raced: args.flag ? r.raced : [] })
  if (r.stopped) io.out(STOPPED[r.stopped] || `остановлено (${r.stopped})`)
  if (r.stopped === 'read_only') return barrierRefused(io)
  if (r.failed.length || r.stopped === 'storage' || r.stopped === 'aborted') return 4
  return needsAttention(r) ? 3 : 0
}

const mask = (text, secrets) => secrets.filter(Boolean).reduce((t, s) => t.split(String(s)).join('[скрыто]'), String(text))

export async function runDocReviewCli(argv, { env = process.env, deps = {} } = {}) {
  const io = makeIo(deps)
  const [cmd, ...rest] = argv
  if (!['backfill-sha256', 'verify-sha256'].includes(cmd)) return usage(io)
  const args = parseArgs(cmd, rest)
  if (!args) return usage(io)

  const dry = cmd === 'backfill-sha256' && args.flag
  let db = null
  let ownDb = false
  let secrets = [env.S3_SECRET_ACCESS_KEY, env.S3_ACCESS_KEY_ID, env.OSP_DB_URL]
  try {
    const config = loadConfig({ ...env })
    secrets = [config.s3?.secretAccessKey, config.s3?.accessKeyId, config.db?.url]
    if (deps.db) db = deps.db
    else if (config.db.url) { db = createDb({ url: config.db.url, caFile: config.db.caFile, max: 2, logger: { info() {}, warn: (obj, msg) => io.err(JSON.stringify({ level: 'warn', msg, code: obj?.code })) } }); ownDb = true }
    if (!db) throw new Error('нужен OSP_DB_URL')
    let s3 = deps.s3 || null
    if (!s3 && !dry) {
      const part = config.s3
      if (!part.endpoint || !part.bucket || !part.accessKeyId || !part.secretAccessKey) {
        throw new Error('не заданы настройки хранилища (S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY)')
      }
      const { defaultDeps } = await import('./app.js')
      s3 = defaultDeps.createS3(part)
    }
    // Барьер — как у службы (app.js): шлюз данных настроен и есть файл-переключатель.
    const gatewayOn = Boolean(config.dbGateway?.upstream)
    const isReadOnly = typeof deps.isReadOnly === 'function' ? deps.isReadOnly
      : createWriteBarrier({ file: config.dbGateway?.readOnlyFile, enabled: gatewayOn })
    const hashes = createDocReviewHashes({ db, s3, bucket: config.s3.bucket, isReadOnly, options: deps.hashes })
    const ctx = { hashes, io, isReadOnly }
    if (cmd === 'verify-sha256') return await verify(ctx, args)
    return dry ? await dryRun(ctx, args) : await backfill(ctx, args)
  } catch (err) {
    io.err(`FAIL ${mask(`${err?.code ? `${err.code}: ` : ''}${err?.message || err}`, secrets).slice(0, 300)}`)
    return 4
  } finally {
    if (ownDb) await db?.close()
  }
}

// Запуск как скрипта (а не импорт из теста).
function isEntryPoint() {
  try { return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)) } catch { return false }
}

if (isEntryPoint()) {
  runDocReviewCli(process.argv.slice(2)).then((code) => { process.exitCode = code }, (err) => {
    console.error(`FAIL ${String(err?.message || err).slice(0, 300)}`)
    process.exitCode = 1
  })
}
