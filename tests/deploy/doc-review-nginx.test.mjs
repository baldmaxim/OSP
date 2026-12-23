// nginx контейнера сайта (deploy/docker/web/site.conf, location ^~ /api/doc-review/) на настоящем nginx из образа сайта: файлы настроек
// берутся из репозитория как есть (nginx.conf, site.conf, security-headers.conf, csp.conf), вместо osp-api — заглушка в той же сети под
// именем osp-api. Без копии прода и без сборки образов сайта (в отличие от tests/deploy/docker.test.mjs): проверяется то, что обещано
// программе на ПК (ТЗ «API выгрузки заявок ДП/ДС», п. 4.2, 4.6 и раздел 6, «ETag через nginx»):
//   • 304 на повторный индекс (If-None-Match, в том числе слабая форма) и ETag без изменений проходят через nginx;
//   • Range и If-Range: 206 с Content-Range, 416 с Content-Range: bytes */<размер>, 200 целиком при несовпадении If-Range; HEAD доходит
//     до osp-api методом HEAD (заглушка называет принятый метод в заголовке) и отвечает теми же заголовками без тела; перенаправлений нет;
//   • сжатия нет, ETag остаётся сильным — и когда сжатие включено на уровне http (стенд включает gzip для типа ответа заглушки: на /api/ контрольный
//     ответ сжимается и ETag становится слабым, на /api/doc-review/ — нет, потому что в блоке «gzip off»);
//   • один Cache-Control: no-store и один X-Content-Type-Options (заглушка ставит свои, как osp-api);
//   • ключ X-API-Key доходит до osp-api; подложенные клиентом X-Forwarded-For, X-OSP-Edge, X-OSP-Client-IP адрес не подменяют, жетон сайта
//     X-OSP-Web ставит nginx; по http — 403; тело больше 26 МБ — 413 (свои пределы PUT журнала 1 КиБ, сообщения 20 КиБ и вложения 25 МиБ — у osp-api); limit_req по адресу клиента действует на этом префиксе (своя зона osp_doc_review: поток программы не делит предел с обычным /api/);
//   • ответ идёт потоком: при медленном клиенте во временный каталог nginx ничего не пишется (на /api/ — для контроля — пишется), а
//     64 МБ доходят без искажений; ключ из ?key= в журнал не попадает.
// Нужны Docker, curl и образы nginx сайта и node:24-alpine; иначе набор пропускается — это не прохождение.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const DOCKER_DIR = path.join(ROOT, 'deploy', 'docker')
const WEB = path.join(DOCKER_DIR, 'web')
const NGINX_IMAGE = /^FROM (nginx:\S+)$/m.exec(fs.readFileSync(path.join(DOCKER_DIR, 'web.Dockerfile'), 'utf8'))[1]
const NODE_IMAGE = 'node:24-alpine'
const docker = (args, opts = {}) => spawnSync('docker', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts })
const has = (bin) => spawnSync('bash', ['-c', `command -v ${bin}`], { stdio: 'ignore' }).status === 0

function skipReason() {
  if (!has('curl')) return 'нужен curl'
  if (docker(['version']).status !== 0) return 'нет Docker'
  for (const img of [NGINX_IMAGE, NODE_IMAGE]) if (docker(['image', 'inspect', img]).status !== 0) return `нет образа ${img}`
  return false
}
const skip = skipReason()

const P = process.pid
const NET = `osp-docrev-net-${P}`
const UPSTREAM = `osp-docrev-api-${P}`
const NGINX = `osp-docrev-web-${P}`
const EDGE_TOKEN = crypto.randomBytes(24).toString('hex')
const WEB_TOKEN = crypto.randomBytes(24).toString('hex')
const KEY = 'osp_DOCREV-SYNTHETIC-KEY-0000000000000000000000'
const BIG = 64 * 1024 * 1024
const FILE = Buffer.from(Array.from({ length: 1000 }, (_, i) => (i * 7 + 3) & 0xff))

// Заглушка osp-api: то, что от него нужно nginx. Свой Cache-Control и X-Content-Type-Options — как у настоящего (nginx оставляет по одному).
const STUB = `
const http = require('http')
const FILE = Buffer.from(Array.from({ length: 1000 }, (_, i) => (i * 7 + 3) & 255))
const BIG = ${BIG}
const base = { 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff' }
const tags = (h) => String(h || '').split(',').map((t) => t.trim().replace(/^W\\//, '')).filter(Boolean)
function big(res, status) {
  res.writeHead(status, { ...base, 'content-type': 'application/octet-stream', 'content-length': String(BIG), etag: '"big"' })
  let i = 0
  const next = () => {
    while (i * 65536 < BIG) {
      const len = Math.min(65536, BIG - i * 65536)
      const ok = res.write(Buffer.alloc(len, i & 255))
      i += 1
      if (!ok) return res.once('drain', next)
    }
    res.end()
  }
  next()
}
http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname
  res.setHeader('x-echo-method', req.method)
  if (p.endsWith('/echo')) {
    res.writeHead(200, { ...base, 'content-type': 'application/json' })
    return res.end(JSON.stringify({ method: req.method, url: req.url, headers: req.headers }))
  }
  if (p === '/api/doc-review/v1/index') {
    const etag = '"idx1"'
    const none = tags(req.headers['if-none-match'])
    if (none.includes(etag) || none.includes('*')) { res.writeHead(304, { ...base, etag }); return res.end() }
    res.writeHead(200, { ...base, etag, 'content-type': 'application/json; charset=utf-8' })
    return res.end('{"schema":1,"requests":[],"contracts":[]}')
  }
  if (p === '/api/doc-review/v1/big' || p === '/api/other/big') return big(res, 200)
  if (p.startsWith('/api/doc-review/v1/files/') || p === '/api/other/file') {
    const etag = '"obj1"'
    const h = { ...base, etag, 'accept-ranges': 'bytes', 'content-type': 'application/octet-stream',
      'content-disposition': "attachment; filename*=UTF-8''%D0%94%D0%A1.bin" }
    const range = /^bytes=(\\d+)-(\\d*)$/.exec(req.headers.range || '')
    const ifRange = req.headers['if-range']
    if (range && (!ifRange || ifRange === etag)) {
      const a = Number(range[1])
      const b = range[2] === '' ? FILE.length - 1 : Math.min(Number(range[2]), FILE.length - 1)
      if (a >= FILE.length) { res.writeHead(416, { ...base, etag, 'content-range': 'bytes */' + FILE.length, 'content-type': 'application/json' }); return res.end('{"error":"x"}') }
      res.writeHead(206, { ...h, 'content-range': 'bytes ' + a + '-' + b + '/' + FILE.length, 'content-length': String(b - a + 1) })
      return res.end(req.method === 'HEAD' ? undefined : FILE.subarray(a, b + 1))
    }
    res.writeHead(200, { ...h, 'content-length': String(FILE.length) })
    return res.end(req.method === 'HEAD' ? undefined : FILE)
  }
  res.writeHead(404, { ...base, 'content-type': 'application/json' })
  res.end('{"error":"not found"}')
}).listen(8787, '0.0.0.0')
`

describe('nginx сайта: /api/doc-review/ — ETag, 304, Range, 206, 416 и потоковая выдача через настоящий nginx', { skip, timeout: 300000 }, () => {
  let tmp
  let port
  const base = () => `http://127.0.0.1:${port}`
  // Ответ: код, заголовки (имя в нижнем регистре → список значений), тело; one(имя) — заголовок обязан быть ровно один.
  // Тело больше предела nginx (27 МБ) — файлом: в командной строке curl такое не передать.
  const bigBody = () => {
    const file = path.join(tmp, 'big-body.json') // общий временный каталог набора — убирается вместе с ним
    fs.writeFileSync(file, JSON.stringify({ x: 'a'.repeat(27 * 1024 * 1024) }))
    return file
  }
  async function call(url, { method = 'GET', headers = [], data = null } = {}) {
    const bodyFile = path.join(tmp, `body-${crypto.randomBytes(4).toString('hex')}`)
    const args = method === 'HEAD'
      ? ['-I', ...headers.flatMap((h) => ['-H', h]), `${base()}${url}`]
      : ['-D', '-', '-o', bodyFile, '-X', method, ...headers.flatMap((h) => ['-H', h]), ...(data ? ['--data-binary', data] : []), `${base()}${url}`]
    const res = spawnSync('curl', ['-s', '-m', '60', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    const lines = res.stdout.split(/\r?\n/)
    const status = Number(/^HTTP\/\S+ (\d+)/.exec(lines[0])?.[1])
    const parsed = {}
    for (const line of lines.slice(1)) {
      const m = /^([^:\s]+):\s*(.*)$/.exec(line)
      if (m) (parsed[m[1].toLowerCase()] ||= []).push(m[2])
    }
    const body = fs.existsSync(bodyFile) ? fs.readFileSync(bodyFile) : Buffer.alloc(0)
    fs.rmSync(bodyFile, { force: true })
    return { status, headers: parsed, body, one: (name) => { assert.equal(parsed[name]?.length, 1, `${name}: ${JSON.stringify(parsed[name])}`); return parsed[name][0] } }
  }
  const asProgram = (extra = []) => [`X-API-Key: ${KEY}`, 'X-Forwarded-Proto: https', `X-OSP-Edge: ${EDGE_TOKEN}`, 'X-OSP-Client-IP: 203.0.113.9', ...extra]
  const echo = async (headers) => JSON.parse((await call('/api/doc-review/v1/echo', { headers })).body.toString('utf8'))
  const nginxLog = () => { const r = docker(['logs', NGINX]); return r.stdout + r.stderr }

  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-docrev-'))
    assert.equal(docker(['network', 'create', NET]).status, 0, 'сеть')
    port = 26000 + Math.floor(Math.random() * 500)
    const up = docker(['run', '-d', '--name', UPSTREAM, '--network', NET, '--network-alias', 'osp-api', NODE_IMAGE, 'node', '-e', STUB])
    assert.equal(up.status, 0, up.stderr)
    // Карты адреса клиента и жетона сайта — как их собирает web/entrypoint.sh при заданных OSP_EDGE_TOKEN и OSP_WEB_TOKEN.
    const entrypoint = fs.readFileSync(path.join(WEB, 'entrypoint.sh'), 'utf8')
    for (const need of ['map $http_x_osp_edge $osp_client_ip', 'map $http_x_osp_edge $osp_api_limit_key', 'map $host $osp_web_token']) {
      assert.ok(entrypoint.includes(need), `entrypoint.sh больше не собирает «${need}»: обновите стенд теста`)
    }
    const edge = [
      'map $http_x_osp_edge $osp_client_ip {', '    default $remote_addr;', `    "${EDGE_TOKEN}" $http_x_osp_client_ip;`, '}',
      'map $http_x_osp_edge $osp_api_limit_key {', '    default $osp_client_ip;', '}',
      'map $host $osp_web_token {', `    default "${WEB_TOKEN}";`, '}',
    ].join('\n')
    // Сжатие включено на уровне http для типов ответа заглушки: без «gzip off» в блоке выгрузки файл и ответы индекса сжимались бы, а ETag
    // становился слабым. Так проверка «сжатия нет» зависит от настройки блока, а не от того, что сжатие нигде не включено.
    const gzip = 'gzip on;\ngzip_types application/octet-stream application/json;\ngzip_min_length 100;\ngzip_proxied any;'
    // Карты адреса и жетона — в /tmp/osp-edge.conf до запуска nginx (там их ждёт nginx.conf), как это делает entrypoint.sh.
    const run = docker(['run', '-d', '--name', NGINX, '--network', NET, '-p', `127.0.0.1:${port}:8080`, '-e', `EDGE=${edge}`, '-e', `GZIP=${gzip}`,
      '-v', `${path.join(WEB, 'nginx.conf')}:/etc/nginx/nginx.conf:ro`, '-v', `${path.join(WEB, 'site.conf')}:/etc/nginx/conf.d/site.conf:ro`,
      '-v', `${path.join(WEB, 'security-headers.conf')}:/etc/nginx/osp/security-headers.conf:ro`, '-v', `${path.join(WEB, 'csp.conf')}:/etc/nginx/osp/csp.conf:ro`,
      NGINX_IMAGE, 'sh', '-c',
      `printf '%s\\n' "$EDGE" > /tmp/osp-edge.conf && printf '%s\\n' "$GZIP" > /etc/nginx/conf.d/gzip-on.conf && exec nginx -g 'daemon off;'`])
    assert.equal(run.status, 0, run.stderr)
    for (let i = 0; i < 60; i++) {
      if (spawnSync('curl', ['-s', '-o', '/dev/null', '-m', '2', `${base()}/api/doc-review/v1/echo`, '-H', 'X-Forwarded-Proto: https']).status === 0) return
      spawnSync('sleep', ['0.5'])
    }
    assert.fail(`nginx не поднялся: ${docker(['logs', NGINX]).stderr}`)
  })

  after(() => {
    docker(['rm', '-fv', NGINX, UPSTREAM])
    docker(['network', 'rm', NET])
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('настройки сайта годны для nginx образа (nginx -t с настоящими файлами репозитория)', () => {
    const res = docker(['exec', NGINX, 'nginx', '-t'])
    assert.equal(res.status, 0, res.stderr)
  })

  it('индекс: ETag проходит без изменений, повторный запрос с If-None-Match (точный и слабый, в списке) — 304 без тела; один no-store', async () => {
    const first = await call('/api/doc-review/v1/index', { headers: asProgram() })
    assert.equal(first.status, 200)
    assert.equal(first.one('etag'), '"idx1"', 'ETag не стал слабым и не изменён')
    assert.equal(first.one('cache-control'), 'no-store', 'Cache-Control заглушки заменён: ровно один no-store')
    assert.equal(first.headers['content-encoding'], undefined, 'сжатия нет')
    assert.deepEqual(JSON.parse(first.body.toString('utf8')), { schema: 1, requests: [], contracts: [] })
    for (const header of ['"idx1"', 'W/"idx1"', '"zzz", "idx1"', '*']) {
      const again = await call('/api/doc-review/v1/index', { headers: asProgram([`If-None-Match: ${header}`, 'Accept-Encoding: gzip']) })
      assert.equal(again.status, 304, header)
      assert.equal(again.body.length, 0)
      assert.equal(again.one('etag'), '"idx1"', `304 с тем же ETag (${header})`)
      assert.equal(again.one('cache-control'), 'no-store')
    }
    const other = await call('/api/doc-review/v1/index', { headers: asProgram(['If-None-Match: "zzz"']) })
    assert.equal(other.status, 200, 'чужой ETag — тело')
  })

  it('файл: 200 целиком; Range → 206 с Content-Range; If-Range совпал → 206, не совпал → 200 целиком; вне файла → 416; без сжатия', async () => {
    const url = '/api/doc-review/v1/files/e1f2a3b4-c5d6-4e7f-8a9b-0c1d2e3f4a5b'
    // Контроль: вне блока выгрузки то же сжатие включено — ответ сжимается, ETag слабый. Значит, ниже «сжатия нет» обеспечивает блок, а не стенд.
    const control = await call('/api/other/file', { headers: asProgram(['Accept-Encoding: gzip']) })
    assert.equal(control.one('content-encoding'), 'gzip', 'контроль: на /api/ ответ сжимается')
    assert.equal(control.one('etag'), 'W/"obj1"', 'контроль: сжатие делает ETag слабым')
    const whole = await call(url, { headers: asProgram(['Accept-Encoding: gzip, br']) })
    assert.equal(whole.status, 200)
    assert.ok(whole.body.equals(FILE))
    assert.equal(whole.one('etag'), '"obj1"', 'ETag сильный: при сжатии nginx сделал бы его слабым')
    assert.equal(whole.headers['content-encoding'], undefined)
    assert.equal(whole.one('accept-ranges'), 'bytes')
    assert.equal(whole.one('content-length'), '1000')
    assert.equal(whole.one('content-disposition'), "attachment; filename*=UTF-8''%D0%94%D0%A1.bin")
    assert.equal(whole.one('cache-control'), 'no-store')
    assert.equal(whole.one('x-content-type-options'), 'nosniff', 'один заголовок: и заглушка, и nginx его ставят')
    assert.equal(whole.headers.location, undefined, 'перенаправления нет')
    const part = await call(url, { headers: asProgram(['Range: bytes=100-199']) })
    assert.equal(part.status, 206)
    assert.equal(part.one('content-range'), 'bytes 100-199/1000')
    assert.equal(part.one('content-length'), '100')
    assert.ok(part.body.equals(FILE.subarray(100, 200)))
    assert.equal(part.one('etag'), '"obj1"')
    const tail = await call(url, { headers: asProgram(['Range: bytes=990-']) })
    assert.equal(tail.status, 206)
    assert.equal(tail.one('content-range'), 'bytes 990-999/1000')
    const matched = await call(url, { headers: asProgram(['Range: bytes=100-199', 'If-Range: "obj1"']) })
    assert.equal(matched.status, 206)
    const mismatch = await call(url, { headers: asProgram(['Range: bytes=100-199', 'If-Range: "zzz"']) })
    assert.equal(mismatch.status, 200)
    assert.ok(mismatch.body.equals(FILE), 'If-Range не совпал — файл целиком')
    const out = await call(url, { headers: asProgram(['Range: bytes=5000-']) })
    assert.equal(out.status, 416)
    assert.equal(out.one('content-range'), 'bytes */1000')
    assert.equal(out.one('cache-control'), 'no-store')
  })

  it('HEAD: те же заголовки без тела, метод доходит до osp-api как HEAD', async () => {
    const url = '/api/doc-review/v1/files/e1f2a3b4-c5d6-4e7f-8a9b-0c1d2e3f4a5b'
    const res = await call(url, { method: 'HEAD', headers: asProgram() })
    assert.equal(res.status, 200)
    assert.equal(res.one('etag'), '"obj1"')
    assert.equal(res.one('content-length'), '1000')
    assert.equal(res.one('accept-ranges'), 'bytes')
    assert.equal(res.body.length, 0)
    assert.equal(res.one('x-echo-method'), 'HEAD', 'osp-api получил HEAD, а не GET')
    assert.equal((await call(url, { headers: asProgram() })).one('x-echo-method'), 'GET')
    const echoed = JSON.parse((await call('/api/doc-review/v1/echo', { headers: asProgram() })).body.toString('utf8'))
    assert.equal(echoed.method, 'GET')
  })

  it('до osp-api доходят ключ и жетон сайта; адрес клиента — по жетону общего nginx, подложенные заголовки его не подменяют', async () => {
    const withToken = await echo(asProgram(['X-Forwarded-For: 6.6.6.6', 'X-Real-IP: 8.8.8.8']))
    assert.equal(withToken.headers['x-api-key'], KEY)
    assert.equal(withToken.headers['x-osp-web'], WEB_TOKEN, 'жетон сайта ставит nginx')
    assert.equal(withToken.headers['x-forwarded-for'], '203.0.113.9', 'адрес — одним значением, по жетону')
    assert.equal(withToken.headers['x-real-ip'], '203.0.113.9')
    assert.equal(withToken.headers['x-osp-edge'] || '', '', 'жетон общего nginx дальше не передаётся')
    assert.equal(withToken.headers['x-osp-client-ip'] || '', '')
    assert.equal(withToken.headers['x-forwarded-proto'], 'https')
    // Без жетона общего nginx адрес клиента — адрес соединения; подложенный X-OSP-Client-IP и X-Forwarded-For его не подменяют.
    const spoof = await echo([`X-API-Key: ${KEY}`, 'X-Forwarded-Proto: https', 'X-OSP-Client-IP: 7.7.7.7', 'X-OSP-Edge: wrong', 'X-Forwarded-For: 6.6.6.6'])
    assert.ok(!['6.6.6.6', '7.7.7.7'].includes(spoof.headers['x-forwarded-for']), spoof.headers['x-forwarded-for'])
    assert.match(spoof.headers['x-forwarded-for'], /^\d+\.\d+\.\d+\.\d+$/)
    assert.equal(spoof.headers['x-osp-web'], WEB_TOKEN)
    assert.equal(spoof.headers['x-osp-edge'] || '', '')
    assert.equal(spoof.headers['x-osp-client-ip'] || '', '')
  })

  it('по http — 403 без обращения к osp-api; тело запроса больше 26 МБ — 413 (тело до 26 МБ доходит до osp-api: свои пределы — у него)', async () => {
    const http = await call('/api/doc-review/v1/index', { headers: [`X-API-Key: ${KEY}`, 'X-Forwarded-Proto: http'] })
    assert.equal(http.status, 403)
    const big = await call('/api/doc-review/v1/index', { method: 'POST', headers: asProgram(['Content-Type: application/json']), data: `@${bigBody()}` })
    assert.equal(big.status, 413)
    const event = await call(`/api/doc-review/v1/requests/${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}/processing/${'c'.repeat(64)}`,
      { method: 'PUT', headers: asProgram(['Content-Type: application/json']), data: JSON.stringify({ status: 'done', pad: 'a'.repeat(2000) }) })
    assert.notEqual(event.status, 413, 'тело PUT до 4 КБ nginx пропускает к osp-api')
    const message = await call(`/api/doc-review/v1/requests/${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}/messages/${'0'.repeat(8)}-0000-4000-8000-${'1'.repeat(12)}`,
      { method: 'PUT', headers: asProgram(['Content-Type: application/json']), data: JSON.stringify({ text: 'ж'.repeat(4000) }) })
    assert.notEqual(message.status, 413, 'сообщение в 4000 знаков кириллицей (~8 КБ) nginx пропускает к osp-api')
  })

  it('«.md» к PDF: у /api/doc-check-md/ тело до 6 МБ доходит до osp-api (свой предел 5 МиБ — у него), больше — 413; у общего /api/ предел прежний, 2 МБ', async () => {
    const body = (mb) => {
      const file = path.join(tmp, `md-${mb}.md`)
      fs.writeFileSync(file, Buffer.alloc(Math.round(mb * 1024 * 1024), 'a'))
      return `@${file}`
    }
    const put = (url, mb) => call(url, { method: 'PUT', headers: asProgram(['Content-Type: text/markdown', 'Expect:']), data: body(mb) })
    const url = `/api/doc-check-md/files/${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}`
    assert.equal((await put(url, 5.5)).status, 404, 'тело 5,5 МБ дошло до заглушки (она отвечает 404)')
    assert.equal((await put(url, 6.5)).status, 413)
    assert.equal((await put('/api/other/file', 3)).status, 413, 'контроль: на /api/ предел 2 МБ')
  })

  it('limit_req по адресу клиента действует на этом префиксе (своя зона): всплеск с одного адреса получает 429, другой адрес и обычный /api/ с того же адреса — нет', async () => {
    // Пачка зоны — 100 запросов при скорости 10 в секунду: 300 запросов подряд гарантированно выходят за неё, даже если процессы curl
    // стартуют не мгновенно.
    const burst = (ip) => new Promise((resolve) => {
      const script = `for i in $(seq 300); do (curl -s -o /dev/null -m 20 -w '%{http_code}\\n' -H 'X-Forwarded-Proto: https' -H 'X-OSP-Edge: ${EDGE_TOKEN}' -H 'X-OSP-Client-IP: ${ip}' ${base()}/api/doc-review/v1/index) & done; wait`
      const child = spawn('bash', ['-c', script])
      let out = ''
      child.stdout.on('data', (c) => { out += c })
      child.on('close', () => resolve(out.split('\n').filter(Boolean)))
    })
    const codes = await burst('198.51.100.77')
    assert.ok(codes.filter((c) => c === '429').length > 0, `ни одного 429 из ${codes.length}: ${[...new Set(codes)]}`)
    assert.ok(codes.filter((c) => c === '200').length > 0, 'часть запросов проходит')
    const calm = await call('/api/doc-review/v1/index', { headers: asProgram(['X-OSP-Client-IP: 198.51.100.78']) })
    assert.ok([200, 304].includes(calm.status), `другой адрес: ${calm.status}`)
    // Зона выгрузки своя: с адреса, исчерпавшего её предел, обычные запросы /api/ (страницы портала) по-прежнему проходят.
    const page = await call('/api/other/file', { headers: ['X-Forwarded-Proto: https', `X-OSP-Edge: ${EDGE_TOKEN}`, 'X-OSP-Client-IP: 198.51.100.77'] })
    assert.equal(page.status, 200, 'обычный /api/ с того же адреса не получил 429 от зоны выгрузки')
  })

  it('потоком: при медленном клиенте nginx не пишет ответ во временные файлы (на /api/ для контроля — пишет); 64 МБ доходят без искажений', async () => {
    // nginx открывает временный файл ответа и сразу удаляет его имя (ngx_open_tempfile): в каталоге его не видно, виден только открытый
    // дескриптор рабочего процесса — «/tmp/proxy/… (deleted)»; читать его может только тот же пользователь (nginx).
    const tempFiles = () => Number(docker(['exec', '-u', 'nginx', NGINX, 'sh', '-c', 'ls -l /proc/[0-9]*/fd 2>/dev/null | grep -c "/tmp/proxy/"']).stdout.trim() || 0)
    // Клиент читает медленнее osp-api; ядро принимает в свои буферы до ~10 МБ, остальное nginx либо держит (и пишет во временный файл),
    // либо не читает у osp-api. stop — оборвать скачивание после замера (контроль не дочитываем).
    async function slow(url, { stop = false, rate = '1M' } = {}) {
      const out = path.join(tmp, `slow-${crypto.randomBytes(4).toString('hex')}`)
      const child = spawn('curl', ['-s', '-m', '120', '--limit-rate', rate, '-H', 'X-Forwarded-Proto: https', '-H', `X-API-Key: ${KEY}`, '-o', out, `${base()}${url}`])
      const done = new Promise((resolve) => child.on('close', resolve))
      let seen = 0
      const t0 = Date.now()
      while (Date.now() - t0 < 2500) { seen = Math.max(seen, tempFiles()); await new Promise((r) => setTimeout(r, 100)) }
      if (stop) child.kill()
      await done
      return { seen, out }
    }
    const control = await slow('/api/other/big', { stop: true })
    assert.ok(control.seen > 0, 'контроль: на /api/ ответ буферизуется во временный файл — измерение работает')
    const stream = await slow('/api/doc-review/v1/big', { stop: true })
    assert.equal(stream.seen, 0, 'на /api/doc-review/ временных файлов нет')
    for (const out of [control.out, stream.out]) fs.rmSync(out, { force: true })
    // Целиком: 64 МБ доходят без искажений и без временных файлов.
    const whole = path.join(tmp, 'whole.bin')
    const res = spawnSync('curl', ['-s', '-m', '120', '-D', '-', '-o', whole, '-H', 'X-Forwarded-Proto: https', '-H', `X-API-Key: ${KEY}`, `${base()}/api/doc-review/v1/big`], { encoding: 'utf8' })
    assert.match(res.stdout, /^HTTP\/\S+ 200/)
    assert.match(res.stdout, /content-length: 67108864/i)
    const expected = crypto.createHash('sha256')
    for (let i = 0; i * 65536 < BIG; i++) expected.update(Buffer.alloc(65536, i & 255))
    const got = fs.readFileSync(whole)
    assert.equal(got.length, BIG)
    assert.equal(crypto.createHash('sha256').update(got).digest('hex'), expected.digest('hex'))
    fs.rmSync(whole, { force: true })
    assert.equal(tempFiles(), 0)
  })

  it('ключ из ?key= в журнал nginx не попадает: адрес пишется без строки параметров', async () => {
    await call(`/api/doc-review/v1/index?key=${KEY}`, { headers: ['X-Forwarded-Proto: https'] })
    const log = nginxLog()
    assert.ok(log.includes('/api/doc-review/v1/index'), 'запрос записан в журнал')
    assert.ok(!log.includes(KEY) && !log.includes('key='), 'ключа в журнале нет')
    assert.ok(!log.includes(EDGE_TOKEN) && !log.includes(WEB_TOKEN), 'жетоны в журнале не пишутся')
  })
})
