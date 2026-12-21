// Два пути загрузки выгрузки «Контур.Фокус» на обоих прокси: внешний API по ключу (POST /api/counterparties/v1/imports) и сотрудник портала по сессии
// (POST /api/counterparty-focus/imports, этап 3) — nginx контейнера сайта (deploy/docker/web/site.conf, location = …) и общий nginx сервера
// (deploy/docker/infra-nginx/site.conf.template, блок HTTPS, те же пути). Все проверки ниже идут по обоим путям одинаково. Что реально стоит перед osp-web на сервере: общий nginx (infra-nginx) → osp-web → osp-api, README выкладки;
// прежний deploy/nginx/osp.root.sx.conf обслуживает старый портал (Supabase), где этих адресов нет, и не менялся.
//
// 1. Статически, всегда (без Docker): отдельный точный location в каждом из двух файлов; предел тела — предел файла разбора (25 МиБ), общий
//    /api/ остаётся 2m; потоковая передача (proxy_request_buffering off) и HTTP/1.1 только здесь; прежние защиты, доверие к прокси и таймауты
//    (внутренний блок — копия /api/ с перечисленными отличиями; таймауты общего nginx больше внутренних).
// 2. На настоящем nginx из образа сайта (Docker, curl, openssl; иначе набор пропускается — это не прохождение): общий nginx с TLS (запись
//    собирает render.sh) → контейнер сайта (файлы репозитория как есть) → заглушка osp-api в той же сети:
//    • файл до 25 МиБ доходит без искажений (хеш) — с Content-Length и без него (chunked), по HTTP/1.1 и HTTP/2; ключ, жетон сайта и адрес клиента
//      передаются, подложенные клиентом X-Forwarded-For и жетоны адрес не подменяют; по http — 403;
//    • тело больше 25 МиБ — 413 от nginx до передачи; общий /api/ принимает не больше 2 МиБ — 413;
//    • отказ по неверному ключу приходит ДО конца передачи тела — через общий nginx и контейнер сайта, и через контейнер сайта напрямую; контроль:
//      на /api/ (буферизация тела включена) тот же отказ приходит только после всего тела — значит, стенд умеет видеть разницу.
// Что здесь НЕ проверяется: сам osp-api (заглушка отказывает по ключу так же, как хук onRequest) — его отказ до чтения тела проверяет
// tests/osp-api/counterparties-imports.test.mjs на настоящем сервере и настоящем сокете.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import net from 'node:net'
import tls from 'node:tls'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const DOCKER_DIR = path.join(ROOT, 'deploy', 'docker')
const WEB = path.join(DOCKER_DIR, 'web')
// Пути загрузки. gate — заголовок, по которому заглушка osp-api отказывает ДО чтения тела: у внешнего API это ключ, у портала — отметка защиты запроса
// (настоящий osp-api проверяет сессию и защиту до тела режимом preBody; заглушка отказывает по неверной отметке так же).
const UPLOADS = [
  { title: 'внешний API', path: '/api/counterparties/v1/imports', gate: 'X-API-Key', other: '/api/counterparties/v1/' },
  { title: 'портал', path: '/api/counterparty-focus/imports', gate: 'X-OSP-CSRF', other: '/api/counterparty-focus/' },
]
const UPLOAD_PATH = UPLOADS[0].path
const FILE_LIMIT = 25 * 1024 * 1024
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')
// Без комментариев: проверяются операторы, а не пояснения.
const code = (text) => text.split('\n').map((l) => l.replace(/(^|\s)#.*$/, '')).join('\n')

// Операторы блока location: «директива аргументы» или «if (…) { … }», пробелы сведены к одному.
function blockOf(text, head) {
  const m = head.exec(text)
  if (!m) return null
  let depth = 1
  let i = m.index + m[0].length
  const from = i
  for (; i < text.length && depth > 0; i++) depth += text[i] === '{' ? 1 : text[i] === '}' ? -1 : 0
  return [...text.slice(from, i - 1).matchAll(/([^;{}]+?)\s*(;|\{[^{}]*\})/g)].map((s) => (s[1] + (s[2] === ';' ? '' : ` ${s[2]}`)).replace(/\s+/g, ' ').trim())
}
const exactOf = (urlPath) => new RegExp(`location\\s+=\\s+${urlPath.replace(/\//g, '\\/')}\\s*\\{`)
const API = /location\s+\^~\s+\/api\/\s*\{/
const directive = (statements, name) => statements.filter((s) => s === name || s.startsWith(`${name} `))

function renderOuter({ httpOnly = false, token = 'a'.repeat(48) } = {}) {
  const res = spawnSync('bash', [path.join(DOCKER_DIR, 'infra-nginx', 'render.sh'), 'osp.example.test', ...(httpOnly ? ['--http-only'] : [])],
    { encoding: 'utf8', env: { ...process.env, OSP_EDGE_TOKEN: token, OSP_HOME: '/nonexistent' } })
  assert.equal(res.status, 0, res.stderr)
  return res.stdout
}

describe('пути загрузки «Контур.Фокус» на прокси: настройки (без Docker)', () => {
  const inner = code(read('deploy', 'docker', 'web', 'site.conf'))
  const outerText = code(renderOuter())

  it('контейнер сайта: у каждого пути загрузки один точный location =, он важнее ^~ /api/ и не вложен в другой; других точных или регулярных для этих путей нет', () => {
    for (const { path: urlPath, title } of UPLOADS) {
      assert.equal((inner.match(new RegExp(`location\\s+=\\s+${urlPath.replace(/\//g, '\\/')}\\s*\\{`, 'g')) || []).length, 1, title)
      const block = blockOf(inner, exactOf(urlPath))
      assert.ok(block, `${title}: блок есть`)
      assert.ok(!block.some((s) => s.startsWith('location ')), `${title}: location не вложен`)
    }
    assert.ok(!/location\s+(?:\^~|~\*?)\s+\S*counterpart(?:ies|y-focus)/.test(inner), 'префикса или регулярного выражения для «Контрагентов» нет: они захватили бы и чтение')
  })

  it('поиск задания по ключу (GET …/imports?idempotencyKey=) идёт точным блоком загрузки, а не общим /api/: `location =` сравнивает путь без строки запроса — так и описано в настройках', () => {
    const raw = read('deploy', 'docker', 'web', 'site.conf')
    assert.match(raw, /GET \/imports\?idempotencyKey=[^\n]*без строки запроса[^\n]*ЭТОТ блок/, 'комментарий называет блок, в который попадает поиск по ключу')
    assert.ok(!/ход задания, GET \/imports\?idempotencyKey=\) идут общим блоком/.test(raw), 'прежняя неверная формулировка убрана')
    // У точного блока нет ни префикса, ни регулярного выражения для запроса со строкой: решение принимает сам nginx (проверка на настоящем nginx — ниже).
    assert.ok(!/location\s+(?:\^~|~\*?)\s+\S*counterparty-focus/.test(inner))
  })

  it('контейнер сайта: предел тела — предел файла разбора (25m), HTTP/1.1, тело потоком; общий /api/ — 2m и с буферизацией', () => {
    const api = blockOf(inner, API)
    assert.equal(FILE_LIMIT, 25 * 1024 * 1024, 'предел файла разбора — 25 МиБ')
    assert.match(read('server', 'osp-api', 'src', 'lib', 'focus', 'limits.js'), /fileBytes:\s*25\s*\*\s*MIB/, 'опора — предел файла разбора')
    for (const { path: urlPath, title } of UPLOADS) {
      const upload = blockOf(inner, exactOf(urlPath))
      assert.deepEqual(directive(upload, 'client_max_body_size'), ['client_max_body_size 25m'], title)
      assert.deepEqual(directive(upload, 'proxy_request_buffering'), ['proxy_request_buffering off'], title)
      assert.ok(upload.includes('proxy_http_version 1.1') && upload.includes('proxy_set_header Connection ""'), title)
    }
    assert.deepEqual(directive(api, 'client_max_body_size'), ['client_max_body_size 2m'], 'общий /api/ остаётся 2m')
    assert.deepEqual(directive(api, 'proxy_request_buffering'), [], 'у общего /api/ тело накапливается (как прежде)')
    // Тело больше 25m на всём сайте допускает только шлюз данных (50m): другого такого места нет; два пути загрузки — по 25m.
    const sizes = [...inner.matchAll(/client_max_body_size\s+(\S+);/g)].map((m) => m[1]).sort()
    assert.deepEqual(sizes, ['1k', '1k', '25m', '25m', '2m', '50m'].sort())
  })

  it('контейнер сайта: каждый блок — копия /api/ с точным перечнем отличий; защиты, доверие к прокси и заголовки те же; блоки двух путей совпадают дословно', () => {
    const api = new Set(blockOf(inner, API))
    for (const { path: urlPath, title } of UPLOADS) {
      const upload = new Set(blockOf(inner, exactOf(urlPath)))
      const onlyApi = [...api].filter((s) => !upload.has(s)).sort()
      const onlyUpload = [...upload].filter((s) => !api.has(s)).sort()
      assert.deepEqual(onlyApi, ['client_max_body_size 2m', 'proxy_read_timeout 180s', 'proxy_send_timeout 60s'], `${title}: есть в /api/, нет в загрузке`)
      assert.deepEqual(onlyUpload, ['client_body_timeout 120s', 'client_max_body_size 25m', 'proxy_read_timeout 60s', 'proxy_request_buffering off', 'proxy_send_timeout 120s'].sort(),
        `${title}: есть в загрузке, нет в /api/`)
      for (const need of ['if ($http_x_forwarded_proto = "http") { return 403; }', 'error_log /dev/stderr crit', 'limit_req zone=osp_api burst=40 nodelay', 'limit_req_status 429',
        'proxy_pass $osp_api', 'proxy_set_header X-Real-IP $osp_client_ip', 'proxy_set_header X-Forwarded-For $osp_client_ip', 'proxy_set_header X-OSP-Edge ""',
        'proxy_set_header X-OSP-Client-IP ""', 'proxy_set_header X-OSP-Web $osp_web_token', 'proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto',
        'proxy_hide_header Cache-Control', 'include /etc/nginx/osp/security-headers.conf', 'add_header Cache-Control "no-store" always']) {
        assert.ok(upload.has(need), `${title}: нет «${need}»`)
      }
    }
    assert.deepEqual([...blockOf(inner, exactOf(UPLOADS[1].path))], [...blockOf(inner, exactOf(UPLOADS[0].path))], 'путь портала — тот же блок, что у внешнего API')
  })

  it('общий nginx сервера: те же пути точными location в блоке HTTPS — 25m, тело потоком, HTTP/1.1, жетон адреса клиента; остальные адреса — как прежде (50m, поток)', () => {
    for (const { path: urlPath, title } of UPLOADS) {
      const upload = blockOf(outerText, exactOf(urlPath))
      assert.ok(upload, `${title}: блок есть в записи с HTTPS`)
      assert.deepEqual(directive(upload, 'client_max_body_size'), ['client_max_body_size 25m'], title)
      assert.deepEqual(directive(upload, 'proxy_request_buffering'), ['proxy_request_buffering off'], title)
      for (const need of ['proxy_pass $osp_web', 'proxy_http_version 1.1', 'proxy_set_header Connection ""', 'proxy_set_header Host $host',
        'proxy_set_header X-Real-IP $remote_addr', 'proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for', 'proxy_set_header X-Forwarded-Proto $scheme',
        'proxy_set_header X-OSP-Client-IP $remote_addr', `proxy_set_header X-OSP-Edge ${'a'.repeat(48)}`]) {
        assert.ok(upload.includes(need), `${title}: нет «${need}»`)
      }
    }
    assert.deepEqual([...blockOf(outerText, exactOf(UPLOADS[1].path))], [...blockOf(outerText, exactOf(UPLOADS[0].path))], 'путь портала — тот же блок, что у внешнего API')
    const rest = blockOf(outerText.slice(outerText.indexOf('listen 443')), /location\s+\/\s*\{/)
    assert.ok(rest.includes('proxy_request_buffering off') && rest.includes('proxy_read_timeout 185s') && rest.includes(`proxy_set_header X-OSP-Edge ${'a'.repeat(48)}`))
    assert.match(outerText, /client_max_body_size 50m;/, 'общий предел сервера не менялся')
    assert.equal((outerText.match(/client_max_body_size/g) || []).length, 3, 'пределов тела три: сервер (50m) и два пути загрузки (25m)')
    // «Только HTTP» пути загрузки не содержит (проксирования в этой записи нет вовсе).
    const http = code(renderOuter({ httpOnly: true }))
    assert.ok(!/imports|proxy_pass|__[A-Z_]+__|#@https/.test(http))
    assert.ok(!/__[A-Z_]+__|#@https/.test(outerText), 'в полной записи нет незаполненных мест')
  })

  it('таймауты: общий nginx ждёт дольше контейнера сайта (чтение 65 > 60 с, запись 125 > 120 с), контейнер — не дольше своих пределов; осп-api отвечает после тела за секунды', () => {
    const num = (statements, name) => Number(/^\S+ (\d+)s$/.exec(directive(statements, name)[0])[1])
    for (const { path: urlPath, title } of UPLOADS) {
      const upload = blockOf(inner, exactOf(urlPath))
      const outer = blockOf(outerText, exactOf(urlPath))
      assert.ok(num(outer, 'proxy_read_timeout') > num(upload, 'proxy_read_timeout'), `${title}: общий nginx отвечает позже контейнера, а не раньше`)
      assert.ok(num(outer, 'proxy_send_timeout') > num(upload, 'proxy_send_timeout'), title)
      assert.equal(num(upload, 'client_body_timeout'), num(outer, 'client_body_timeout'), title)
      assert.ok(num(upload, 'proxy_read_timeout') <= 180, `${title}: не дольше общего /api/`)
    }
  })

  it('прежний nginx старого портала (deploy/nginx/osp.root.sx.conf) не менялся: адресов «Контрагентов» и «Контур.Фокуса» там нет, /api/ — 2m', () => {
    const legacy = read('deploy', 'nginx', 'osp.root.sx.conf')
    assert.ok(!/counterpart(?:ies|y-focus)/.test(legacy))
    assert.deepEqual([...legacy.matchAll(/client_max_body_size\s+(\S+);/g)].map((m) => m[1]), ['2m', '50m'])
    const sha = read('deploy', 'nginx', 'osp.root.sx.conf.sha256').split(/\s+/)[0]
    assert.equal(crypto.createHash('sha256').update(legacy).digest('hex'), sha)
    assert.ok(read('server', 'osp-api', 'src', 'open-routes.js').includes('newPortalOnly: true'))
  })
})

// ── Настоящий nginx ──────────────────────────────────────────────────────────────────────────────────────
const NGINX_IMAGE = /^FROM (nginx:\S+)$/m.exec(read('deploy', 'docker', 'web.Dockerfile'))[1]
const NODE_IMAGE = 'node:24-alpine'
const docker = (args, opts = {}) => spawnSync('docker', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts })
const has = (bin) => spawnSync('bash', ['-c', `command -v ${bin}`], { stdio: 'ignore' }).status === 0

function skipReason() {
  if (!has('curl') || !has('openssl')) return 'нужны curl и openssl'
  if (docker(['version']).status !== 0) return 'нет Docker'
  for (const img of [NGINX_IMAGE, NODE_IMAGE]) if (docker(['image', 'inspect', img]).status !== 0) return `нет образа ${img}`
  return false
}
const skip = skipReason()

const P = process.pid
const NET = `osp-cpimp-net-${P}`
const STUB = `osp-cpimp-api-${P}`
const INNER = `osp-cpimp-web-${P}`
const OUTER = `osp-cpimp-edge-${P}`
const NAME = 'osp.example.test'
const EDGE_TOKEN = crypto.randomBytes(24).toString('hex')
const WEB_TOKEN = crypto.randomBytes(24).toString('hex')
const GOOD = 'osp_CPIMP-SYNTHETIC-KEY-000000000000000000'
const BAD = 'osp_CPIMP-WRONG-KEY-0000000000000000000000'

// Заглушка osp-api: ведёт себя как хук onRequest приёма: неверный ключ (у пути портала — отметка защиты запроса) — 401 сразу, тело не читается; верный —
// читает тело до конца, отвечает 202 с размером и хешем. Журнал запросов отдаёт по /__log: сколько байт тела получила заглушка к моменту ответа и с какими заголовками пришёл запрос.
const STUB_SCRIPT = `
const http = require('http'), crypto = require('crypto')
const GOOD = ${JSON.stringify(GOOD)}
const GATES = { '/api/counterparties/v1/imports': 'x-api-key', '/api/counterparty-focus/imports': 'x-osp-csrf' }
const log = []
const base = { 'cache-control': 'public, max-age=3600' }
http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname
  if (p === '/__log') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(log.splice(0))) }
  const rec = { path: p, method: req.method, httpVersion: req.httpVersion, headers: req.headers, bytes: 0, ended: false, aborted: false, status: null, bytesAtReply: null }
  log.push(rec)
  req.on('aborted', () => { rec.aborted = true })
  if (p === '/api/echo') { res.writeHead(200, { ...base, 'content-type': 'application/json' }); return res.end(JSON.stringify({ headers: req.headers, httpVersion: req.httpVersion })) }
  // Путь загрузки отказывает по своей отметке; прочие пути (контрольные) принимают любую из двух.
  const allowed = GATES[p] ? req.headers[GATES[p]] === GOOD : req.headers['x-api-key'] === GOOD || req.headers['x-osp-csrf'] === GOOD
  if (!allowed) {
    rec.status = 401; rec.bytesAtReply = rec.bytes
    res.writeHead(401, { ...base, 'content-type': 'application/json' })
    return res.end('{"error":"Неверный ключ","code":"OSP_API_KEY_INVALID"}')
  }
  const hash = crypto.createHash('sha256')
  req.on('data', (c) => { rec.bytes += c.length; hash.update(c) })
  req.on('end', () => {
    rec.ended = true; rec.status = 202; rec.bytesAtReply = rec.bytes
    res.writeHead(202, { ...base, 'content-type': 'application/json' })
    res.end(JSON.stringify({ bytes: rec.bytes, sha256: hash.digest('hex') }))
  })
}).listen(8787, '0.0.0.0')
`

describe('путь загрузки «Контур.Фокус» через настоящий nginx: общий nginx сервера → контейнер сайта → osp-api', { skip, timeout: 600000 }, () => {
  let tmp
  let outerPort
  let outerHttpPort
  let innerPort
  const published = {}

  const curl = (args, { timeout = 90 } = {}) => spawnSync('curl', ['-sk', '-m', String(timeout), ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  // Через общий nginx (HTTPS) или прямо в контейнер сайта (HTTP): заголовки сайта X-Forwarded-Proto и жетон общего nginx тест ставит сам.
  const viaOuter = (urlPath = UPLOAD_PATH) => `https://${NAME}:${outerPort}${urlPath}`
  const resolve = () => ['--resolve', `${NAME}:${outerPort}:127.0.0.1`, '--resolve', `${NAME}:${outerHttpPort}:127.0.0.1`]
  const direct = (urlPath = UPLOAD_PATH) => `http://127.0.0.1:${innerPort}${urlPath}`
  const asEdge = ['-H', `X-OSP-Edge: ${EDGE_TOKEN}`, '-H', 'X-OSP-Client-IP: 203.0.113.9', '-H', 'X-Forwarded-Proto: https']
  const stubLog = () => JSON.parse(docker(['exec', STUB, 'node', '-e',
    "require('http').get('http://127.0.0.1:8787/__log', (r) => { let b = ''; r.on('data', (c) => { b += c }); r.on('end', () => process.stdout.write(b)) })"]).stdout || '[]')
  const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

  // Сырой запрос: заголовки и sendBytes байт тела (остальное НЕ отправляется), ответ ждём до waitMs. → { status, ms, sent, response|null }.
  // Так видно, что отказ приходит, пока тело ещё не передано.
  function rawPost({ port, secure = false, path: urlPath = UPLOAD_PATH, gate = 'X-API-Key', key = BAD, declared = 20 * 1024 * 1024, sendBytes = 200 * 1024, waitMs = 4000, extra = [] }) {
    return new Promise((resolveP) => {
      const t0 = Date.now()
      const host = secure ? NAME : '127.0.0.1'
      const socket = secure
        ? tls.connect({ host: '127.0.0.1', port, servername: NAME, rejectUnauthorized: false, ALPNProtocols: ['http/1.1'] })
        : net.connect({ host: '127.0.0.1', port })
      let got = Buffer.alloc(0)
      let done = false
      const finish = (status, response) => {
        if (done) return
        done = true
        clearTimeout(timer)
        socket.destroy()
        resolveP({ status, ms: Date.now() - t0, sent: sendBytes, response })
      }
      const timer = setTimeout(() => finish(null, null), waitMs)
      socket.on('data', (c) => {
        got = Buffer.concat([got, c])
        const text = got.toString('latin1')
        const m = /^HTTP\/1\.[01] (\d{3})/.exec(text)
        if (m && text.includes('\r\n\r\n')) finish(Number(m[1]), text)
      })
      socket.on('error', () => finish(null, null))
      const head = [`POST ${urlPath} HTTP/1.1`, `Host: ${host}`, `${gate}: ${key}`, 'Content-Type: application/octet-stream', `Content-Length: ${declared}`,
        ...(secure ? [] : [`X-OSP-Edge: ${EDGE_TOKEN}`, 'X-OSP-Client-IP: 203.0.113.9', 'X-Forwarded-Proto: https']), ...extra, '', ''].join('\r\n')
      const onReady = () => { socket.write(head); socket.write(crypto.randomBytes(sendBytes)) }
      if (secure) socket.on('secureConnect', onReady)
      else socket.on('connect', onReady)
    })
  }

  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-cpimp-'))
    assert.equal(docker(['network', 'create', NET]).status, 0, 'сеть')
    // Заглушка API.
    const up = docker(['run', '-d', '--name', STUB, '--network', NET, '--network-alias', 'osp-api', NODE_IMAGE, 'node', '-e', STUB_SCRIPT])
    assert.equal(up.status, 0, up.stderr)
    // Контейнер сайта: файлы репозитория как есть; карты адреса клиента и жетона сайта — как их собирает web/entrypoint.sh.
    const entrypoint = read('deploy', 'docker', 'web', 'entrypoint.sh')
    for (const need of ['map $http_x_osp_edge $osp_client_ip', 'map $http_x_osp_edge $osp_api_limit_key', 'map $host $osp_web_token']) {
      assert.ok(entrypoint.includes(need), `entrypoint.sh больше не собирает «${need}»: обновите стенд теста`)
    }
    const edge = [
      'map $http_x_osp_edge $osp_client_ip {', '    default $remote_addr;', `    "${EDGE_TOKEN}" $http_x_osp_client_ip;`, '}',
      'map $http_x_osp_edge $osp_api_limit_key {', '    default $osp_client_ip;', '}',
      'map $host $osp_web_token {', `    default "${WEB_TOKEN}";`, '}',
    ].join('\n')
    innerPort = 27000 + Math.floor(Math.random() * 400)
    const inner = docker(['run', '-d', '--name', INNER, '--network', NET, '--network-alias', 'osp-web', '-p', `127.0.0.1:${innerPort}:8080`, '-e', `EDGE=${edge}`,
      '-v', `${path.join(WEB, 'nginx.conf')}:/etc/nginx/nginx.conf:ro`, '-v', `${path.join(WEB, 'site.conf')}:/etc/nginx/conf.d/site.conf:ro`,
      '-v', `${path.join(WEB, 'security-headers.conf')}:/etc/nginx/osp/security-headers.conf:ro`, '-v', `${path.join(WEB, 'csp.conf')}:/etc/nginx/osp/csp.conf:ro`,
      NGINX_IMAGE, 'sh', '-c', `printf '%s\\n' "$EDGE" > /tmp/osp-edge.conf && exec nginx -g 'daemon off;'`])
    assert.equal(inner.status, 0, inner.stderr)
    // Общий nginx сервера: запись собирает render.sh (с блоком HTTPS), сертификат — самоподписанный на имя записи. Файлы — через окружение
    // контейнера, а не монтированием из временного каталога: Docker из snap не видит /tmp (монтирование даёт пустой каталог).
    const ssl = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', `/CN=${NAME}`, '-addext', `subjectAltName=DNS:${NAME}`,
      '-keyout', path.join(tmp, 'privkey.pem'), '-out', path.join(tmp, 'fullchain.pem')], { encoding: 'utf8' })
    assert.equal(ssl.status, 0, ssl.stderr)
    outerPort = 27500 + Math.floor(Math.random() * 200)
    outerHttpPort = outerPort + 250
    const live = `/etc/letsencrypt/live/${NAME}`
    const outer = docker(['run', '-d', '--name', OUTER, '--network', NET, '-p', `127.0.0.1:${outerPort}:443`, '-p', `127.0.0.1:${outerHttpPort}:80`,
      '-e', `CONF=${renderOuter({ token: EDGE_TOKEN })}`, '-e', `CERT=${fs.readFileSync(path.join(tmp, 'fullchain.pem'), 'utf8')}`, '-e', `KEY=${fs.readFileSync(path.join(tmp, 'privkey.pem'), 'utf8')}`,
      NGINX_IMAGE, 'sh', '-c',
      `rm -f /etc/nginx/conf.d/default.conf && mkdir -p ${live} && printf '%s\\n' "$CONF" > /etc/nginx/conf.d/osp.conf && printf '%s\\n' "$CERT" > ${live}/fullchain.pem && printf '%s\\n' "$KEY" > ${live}/privkey.pem && exec nginx -g 'daemon off;'`])
    assert.equal(outer.status, 0, outer.stderr)
    published.ok = false
    for (let i = 0; i < 60; i++) {
      const a = curl([...resolve(), ...asEdge, '-o', '/dev/null', '-m', '2', viaOuter('/api/echo')])
      const b = curl(['-o', '/dev/null', '-m', '2', ...asEdge, direct('/api/echo')])
      if (a.status === 0 && b.status === 0) { published.ok = true; break }
      spawnSync('sleep', ['0.5'])
    }
    assert.ok(published.ok, `nginx не поднялся: ${docker(['logs', OUTER]).stderr}${docker(['logs', INNER]).stderr}`)
  })

  after(() => {
    docker(['rm', '-fv', OUTER, INNER, STUB])
    docker(['network', 'rm', NET])
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('настройки обоих nginx годны (nginx -t с настоящими файлами репозитория)', () => {
    for (const name of [INNER, OUTER]) {
      const res = docker(['exec', name, 'nginx', '-t'])
      assert.equal(res.status, 0, `${name}: ${res.stderr}`)
    }
  })

  for (const up of UPLOADS) {
    const gateHeader = ['-H', `${up.gate}: ${GOOD}`]

    it(`${up.title}: файл 20 МиБ доходит до osp-api без искажений через оба nginx: HTTP/1.1 с Content-Length, chunked (без Content-Length) и HTTP/2`, () => {
      const body = crypto.randomBytes(20 * 1024 * 1024)
      const file = path.join(tmp, 'body.bin')
      fs.writeFileSync(file, body)
      stubLog()
      const cases = [
        ['HTTP/1.1, Content-Length', ['--http1.1', '--data-binary', `@${file}`]],
        ['HTTP/1.1, chunked', ['--http1.1', '-H', 'Transfer-Encoding: chunked', '--data-binary', `@${file}`]],
        ['HTTP/2', ['--http2', '--data-binary', `@${file}`]],
      ]
      for (const [title, args] of cases) {
        const res = curl([...resolve(), '-D', '-', '-o', path.join(tmp, 'out.json'), '-X', 'POST', ...gateHeader, '-H', 'Content-Type: application/octet-stream',
          '-H', 'Expect:', ...args, viaOuter(up.path)])
        assert.equal(res.status, 0, `${title}: curl ${res.stderr}`)
        assert.match(res.stdout, /^HTTP\/[12](?:\.1)? 202/, title)
        const answer = JSON.parse(fs.readFileSync(path.join(tmp, 'out.json'), 'utf8'))
        assert.equal(answer.bytes, body.length, title)
        assert.equal(answer.sha256, sha(body), `${title}: хеш тела`)
        const headers = res.stdout.toLowerCase()
        assert.equal((headers.match(/cache-control: /g) || []).length, 1, `${title}: ровно один Cache-Control`)
        assert.match(headers, /cache-control: no-store/, title)
        assert.equal((headers.match(/x-content-type-options: /g) || []).length, 1, title)
        assert.match(headers, /strict-transport-security: /, `${title}: заголовки защиты`)
      }
      const log = stubLog().filter((r) => r.path === up.path)
      assert.equal(log.length, 3)
      for (const rec of log) {
        assert.equal(rec.httpVersion, '1.1', 'до osp-api — HTTP/1.1')
      }
      // Тело идёт потоком: у запроса без Content-Length osp-api получает chunked, с Content-Length — длину как есть.
      assert.equal(log[0].headers['content-length'], String(body.length))
      assert.equal(log[1].headers['transfer-encoding'], 'chunked')
      assert.equal(log[1].headers['content-length'], undefined)
      fs.rmSync(file, { force: true })
    })

    it(`${up.title}: до osp-api доходят защита запроса, жетон сайта и адрес клиента; подложенные X-Forwarded-For, X-Real-IP, жетоны адрес не подменяют; по http — 403`, () => {
      const res = curl([...resolve(), '-X', 'POST', ...gateHeader, '-H', 'X-Forwarded-For: 6.6.6.6', '-H', 'X-Real-IP: 8.8.8.8', '-H', 'X-OSP-Edge: wrong',
        '-H', 'X-OSP-Client-IP: 7.7.7.7', '-H', 'X-OSP-Web: forged', '-H', 'Content-Type: application/octet-stream', '--data-binary', 'x', viaOuter(up.path)])
      assert.equal(res.status, 0)
      const rec = stubLog().find((r) => r.path === up.path)
      assert.equal(rec.headers[up.gate.toLowerCase()], GOOD)
      assert.equal(rec.headers['x-osp-web'], WEB_TOKEN, 'жетон сайта ставит nginx контейнера, подложенный не доходит')
      const xff = rec.headers['x-forwarded-for']
      assert.match(xff, /^\d+\.\d+\.\d+\.\d+$/, 'адрес клиента — одним значением')
      assert.ok(!['6.6.6.6', '7.7.7.7', '8.8.8.8'].includes(xff), xff)
      assert.equal(rec.headers['x-real-ip'], xff)
      assert.equal(rec.headers['x-osp-edge'] || '', '', 'жетон общего nginx дальше не передаётся')
      assert.equal(rec.headers['x-osp-client-ip'] || '', '')
      assert.equal(rec.headers['x-forwarded-proto'], 'https')
      // Нет HTTPS — отказ без обращения к osp-api: прямо в контейнер сайта без X-Forwarded-Proto: https, и на порту 80 общего nginx.
      const plain = curl(['-o', '/dev/null', '-w', '%{http_code}', '-X', 'POST', ...gateHeader, '-H', 'X-Forwarded-Proto: http', '--data-binary', 'x', direct(up.path)])
      assert.equal(plain.stdout, '403')
      const http80 = curl([...resolve(), '-o', '/dev/null', '-w', '%{http_code}', '-X', 'POST', ...gateHeader, '--data-binary', 'x', `http://${NAME}:${outerHttpPort}${up.path}`])
      assert.equal(http80.stdout, '403')
      assert.equal(stubLog().filter((r) => r.path === up.path).length, 0, 'до osp-api отказы по http не дошли')
    })

    it(`${up.title}: предел тела — 2 МиБ и 25 МиБ проходят, на байт больше 25 МиБ — 413 от nginx до передачи (оба nginx); общий /api/ принимает не больше 2 МиБ`, () => {
      const codeOf = (url, size, extra = []) => {
        const file = path.join(tmp, `sz-${size}.bin`)
        fs.writeFileSync(file, Buffer.alloc(size, 7))
        const res = curl([...resolve(), '-o', '/dev/null', '-w', '%{http_code}', '-X', 'POST', ...gateHeader, '-H', 'Content-Type: application/octet-stream', '-H', 'Expect:',
          ...extra, '--data-binary', `@${file}`, url])
        fs.rmSync(file, { force: true })
        return res.stdout
      }
      // Файл между 2 МиБ (предел общего /api/) и 25 МиБ — именно ради него путь выделен; 5 МиБ — между ними.
      assert.equal(codeOf(viaOuter(up.path), 5 * 1024 * 1024), '202', '5 МиБ — принято (общий /api/ отказал бы)')
      assert.equal(codeOf(viaOuter(up.path), FILE_LIMIT), '202', 'ровно 25 МиБ — принято')
      assert.equal(codeOf(viaOuter(up.path), FILE_LIMIT + 1), '413', 'на байт больше — общий nginx')
      assert.equal(codeOf(direct(up.path), FILE_LIMIT, asEdge), '202', 'контейнер сайта напрямую: 25 МиБ')
      assert.equal(codeOf(direct(up.path), FILE_LIMIT + 1, asEdge), '413', 'контейнер сайта: на байт больше')
      // Общий /api/: 2 МиБ — предел (контроль, что новые блоки не расширили его), 3 МиБ — 413 в контейнере сайта.
      assert.equal(codeOf(direct('/api/other/upload'), 2 * 1024 * 1024, asEdge), '202')
      assert.equal(codeOf(direct('/api/other/upload'), 3 * 1024 * 1024, asEdge), '413', 'общий /api/ — 2 МиБ')
      assert.equal(codeOf(viaOuter('/api/other/upload'), 3 * 1024 * 1024), '413', 'и через общий nginx')
      // Остальные адреса этого семейства (чтение, ход задания) — общий блок /api/, 2 МиБ.
      assert.equal(codeOf(direct(`${up.path}/11111111-1111-4111-8111-111111111111`), 3 * 1024 * 1024, asEdge), '413')
      stubLog()
    })

    it(`${up.title}: GET со строкой запроса (поиск задания по ключу …/imports?idempotencyKey=) попадает в блок загрузки (25m), а адреса ниже по пути и общий /api/ — в блок /api/ (2m)`, () => {
      // Блоки различает предел тела: у GET тела обычно нет, поэтому проверочный запрос несёт 3 МиБ (Content-Length больше 2m — общий /api/ отвечает 413 ещё до osp-api).
      // Решает nginx: `location =` не смотрит на строку запроса, значит запрос со строкой к точному пути идёт блоком загрузки.
      const file = path.join(tmp, 'get-body.bin')
      fs.writeFileSync(file, Buffer.alloc(3 * 1024 * 1024, 7))
      stubLog()
      const getWithBody = (url, extra = []) => curl(['-o', '/dev/null', '-w', '%{http_code}', '-X', 'GET', ...gateHeader, '-H', 'Content-Type: application/octet-stream', '-H', 'Expect:',
        ...extra, '--data-binary', `@${file}`, url]).stdout
      assert.equal(getWithBody(direct(`${up.path}?idempotencyKey=search-1`), asEdge), '202', 'контейнер сайта: поиск по ключу — блок загрузки')
      assert.equal(getWithBody(viaOuter(`${up.path}?idempotencyKey=search-2`), resolve()), '202', 'через общий nginx: тот же путь')
      assert.equal(getWithBody(direct(`${up.path}/11111111-1111-4111-8111-111111111111?x=1`), asEdge), '413', 'адрес ниже по пути — общий /api/')
      assert.equal(getWithBody(direct('/api/other/upload?idempotencyKey=search-3'), asEdge), '413', 'общий /api/ со строкой запроса')
      const reached = stubLog().filter((r) => r.path === up.path)
      assert.equal(reached.length, 2, 'до osp-api дошли два поиска (путь без строки запроса — путь загрузки)')
      for (const rec of reached) assert.equal(rec.method, 'GET')
      fs.rmSync(file, { force: true })
    })

    it(`${up.title}: отказ по неверному ключу (защите запроса) приходит ДО конца передачи тела: через общий nginx и контейнер сайта, и через контейнер сайта напрямую`, async () => {
      stubLog()
      // Заявлено 20 МиБ, отправлено 200 КиБ; ответ ждём 4 с. Остальные 19,8 МиБ не отправляются вовсе.
      const viaBoth = await rawPost({ port: outerPort, secure: true, path: up.path, gate: up.gate })
      assert.equal(viaBoth.status, 401, 'через общий nginx отказ пришёл при неоконченной передаче')
      assert.ok(viaBoth.ms < 3000, `за ${viaBoth.ms} мс`)
      assert.match(viaBoth.response, /cache-control: no-store/i)
      const viaInner = await rawPost({ port: innerPort, path: up.path, gate: up.gate })
      assert.equal(viaInner.status, 401, 'через контейнер сайта отказ пришёл при неоконченной передаче')
      assert.ok(viaInner.ms < 3000)
      const log = stubLog().filter((r) => r.path === up.path)
      assert.equal(log.length, 2)
      for (const rec of log) {
        assert.equal(rec.status, 401)
        assert.ok(rec.bytesAtReply < 4 * 1024 * 1024, `osp-api ответил, получив ${rec.bytesAtReply} из 20 МиБ`)
      }
      // Контроль: на общем /api/ (тело накапливается до передачи в osp-api) тот же запрос не получает ответа, пока тело не передано, —
      // значит, проверка выше видит разницу, а не отсутствие буферизации вообще. Заявлено 1 МиБ, отправлено 200 КиБ.
      const buffered = await rawPost({ port: innerPort, path: '/api/other/upload', declared: 1024 * 1024, waitMs: 2500 })
      assert.equal(buffered.status, null, 'на /api/ (буферизация включена) ответа до конца тела нет — контроль работает')
      assert.deepEqual(stubLog().filter((r) => r.path === '/api/other/upload'), [], 'до osp-api недопереданное тело не дошло вовсе')
    })

    it(`${up.title}: curl с Expect: 100-continue (его по умолчанию шлёт curl на больших телах): первый байт ответа приходит задолго до конца передачи 16 МиБ`, () => {
      const file = path.join(tmp, 'expect.bin')
      fs.writeFileSync(file, crypto.randomBytes(16 * 1024 * 1024))
      const res = curl([...resolve(), '-o', '/dev/null', '-w', '%{http_code} %{time_starttransfer} %{time_total}', '-X', 'POST', '-H', `${up.gate}: ${BAD}`, '-H', 'Content-Type: application/octet-stream',
        '-H', 'Expect: 100-continue', '--limit-rate', '2M', '--data-binary', `@${file}`, viaOuter(up.path)], { timeout: 60 })
      fs.rmSync(file, { force: true })
      const [status, first, total] = res.stdout.split(' ')
      assert.equal(status, '401')
      // 16 МиБ при 2 МиБ/с — около 8 с: ответ приходит в первые секунды, а не после всего файла.
      assert.ok(Number(first) < 3.5, `первый байт ответа через ${first} с (вся передача — ${total} с)`)
      // До osp-api заголовок Expect не доходит: «100 Continue» клиенту отвечает сам nginx (оба прокси), служба видит обычный запрос.
      const rec = stubLog().find((r) => r.path === up.path)
      assert.ok(rec, 'запрос дошёл до osp-api')
      assert.equal(rec.headers.expect, undefined, 'Expect: 100-continue до osp-api не передаётся')
    })
  }
})
