// deploy/docker/deploy.sh: нижняя граница возможностей выпуска (state/required-capabilities) и команда require-capability.
// Docker не нужен: настоящий deploy.sh работает на временном каталоге портала, а `docker` — заглушка в PATH. Заглушка отвечает на
// `image inspect` (метка возможностей образа и отпечаток), на `compose … up | down | exec | logs | ps` помнит, какой выпуск «запущен»,
// и считает выпуск неотвечающим, если для него есть файл unhealthy/<метка>. Проверяем:
//   • граница пуста — поведение прежнее, метки образов не читаются;
//   • require-capability закрепляет только то, что объявляет текущий выпуск; повтор не дублирует строку; плохое имя — отказ;
//   • install и ручной rollback на выпуск без нужной возможности — отказ до смены ссылок и до `up`;
//   • автоматический возврат после неуспешной проверки готовности: совместимый прежний выпуск — штатно, несовместимый — закрытый
//     режим (проект остановлен, старый образ не запускался), после чего install совместимого выпуска проходит штатно;
//   • повреждённый файл границы — отказ, а не молчаливый пропуск; api-restart и status в закрытом режиме не запускают образ;
//   • метка в deploy/docker/api.Dockerfile и ключ метки в deploy.sh совпадают;
//   • самопроверка: из deploy.sh вырезается каждая из трёх проверок — и соответствующие сценарии фиксируют нарушение границы
//     (тест не проходит «вхолостую»).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SCRIPT = path.join(ROOT, 'deploy', 'docker', 'deploy.sh')
const DOCKERFILE = path.join(ROOT, 'deploy', 'docker', 'api.Dockerfile')
const skip = process.platform === 'win32' || spawnSync('bash', ['-c', 'command -v flock sha256sum'], { stdio: 'ignore' }).status !== 0
  ? 'нужны bash, flock, sha256sum' : false

const GUARD = 'counterparty-focus-guard'
const A = 'aaaaaaaaaaaa'
const B = 'bbbbbbbbbbbb'
const C = 'cccccccccccc'
const D = 'dddddddddddd'

// Каждый вызов — строка «CALL» и по строке «ARG <значение>» на аргумент. Состояние заглушки — в каталоге $FAKE:
//   images/<образ, «:» и «/» → «_»> — образ есть на «сервере»; содержимое файла — метка возможностей (пусто — метки нет);
//   unhealthy/<метка выпуска> — выпуск не проходит проверку готовности; running — метка запущенного выпуска или none.
const FAKE_DOCKER = `#!/usr/bin/env bash
if [ "$1" = compose ] && [ "$2" = version ]; then exit 0; fi
{ echo CALL; for a in "$@"; do printf 'ARG %s\\n' "$a"; done; } >> "$LOG"
case "$1" in
  network) if [ "\${3:-}" = osp_internal ]; then exit 1; fi; exit 0 ;;
  volume) if [ "$2" = inspect ]; then exit 1; fi; exit 0 ;;
  image)
    if [ "$2" = inspect ]; then
      ref="$3"; file="$FAKE/images/$(printf '%s' "$ref" | tr ':/' '__')"
      [ -f "$file" ] || { echo "Error: No such image: $ref" >&2; exit 1; }
      case "\${5:-}" in
        *Config.Labels*) cat "$file"; echo ;;
        *) printf 'fp:%s' "$ref" ;;
      esac
    fi
    exit 0 ;;
  compose)
    rel=""; prev=""; cmd=""
    for a in "$@"; do
      if [ "$prev" = -f ] && [[ "$a" == */releases/*/compose.yml ]]; then rel="$(basename "$(dirname "$a")")"; fi
      if [ -z "$cmd" ]; then case "$a" in up|down|exec|logs|ps|run) cmd="$a" ;; esac; fi
      prev="$a"
    done
    case "$cmd" in
      up) echo "$rel" > "$FAKE/running" ;;
      down) echo none > "$FAKE/running" ;;
      exec)
        running="$(cat "$FAKE/running")"
        for a in "$@"; do
          if [ "$a" = osp-api ]; then
            if [ -e "$FAKE/unhealthy/$running" ]; then exit 4; fi
            printf ok; exit 0
          fi
        done ;;
    esac
    exit 0 ;;
esac
exit 0
`

describe('deploy.sh: нижняя граница возможностей выпуска', { skip }, () => {
  let tmp
  before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-deploy-floor-')) })
  after(() => { fs.rmSync(tmp, { recursive: true, force: true }) })

  let seq = 0
  // Новый каталог портала, «сервер» заглушки и каталог собранных выпусков.
  const fresh = () => {
    const dir = path.join(tmp, `t${++seq}`)
    const e = { dir, home: path.join(dir, 'osp'), fake: path.join(dir, 'fake'), rels: path.join(dir, 'rels'), bin: path.join(dir, 'bin'), log: path.join(dir, 'docker.log') }
    for (const d of [path.join(e.home, 'secrets'), path.join(e.home, 'certs'), path.join(e.fake, 'images'), path.join(e.fake, 'unhealthy'), e.rels, e.bin]) fs.mkdirSync(d, { recursive: true })
    fs.writeFileSync(path.join(e.bin, 'docker'), FAKE_DOCKER, { mode: 0o755 })
    fs.writeFileSync(path.join(e.fake, 'running'), 'none\n')
    fs.writeFileSync(path.join(e.home, 'server.env'), 'OSP_PROXY_NETWORK=proxy\n')
    for (const f of ['osp-api.env', 'postgrest.env']) fs.writeFileSync(path.join(e.home, 'secrets', f), 'X=1\n', { mode: 0o600 })
    fs.writeFileSync(path.join(e.home, 'certs', 'yandex-root.crt'), 'cert\n')
    return e
  }

  // Собранный выпуск: каталог для install и образ osp-api с меткой возможностей (caps = null — метки нет).
  const release = (e, tag, { caps = null, script = SCRIPT, healthy = true } = {}) => {
    const dir = path.join(e.rels, tag)
    fs.mkdirSync(dir, { recursive: true })
    const fp = (ref) => crypto.createHash('sha256').update(`fp:${ref}`).digest('hex')
    const files = {
      'compose.yml': 'services: {}\n',
      'release.env': `OSP_TAG=${tag}\nOSP_API_IMAGE=osp-api:${tag}\nOSP_WEB_IMAGE=osp-web:${tag}\n`,
      MANIFEST: `commit=${tag.repeat(4).slice(0, 40)}\ntag=${tag}\nbuild_id=1\nimage osp-api:${tag} ${fp(`osp-api:${tag}`)}\nimage osp-web:${tag} ${fp(`osp-web:${tag}`)}\n`,
      'deploy.sh': fs.readFileSync(script, 'utf8'),
      'neighbors.sh': '#!/usr/bin/env bash\n',
    }
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text)
    const sums = Object.entries(files).map(([name, text]) => `${crypto.createHash('sha256').update(text).digest('hex')}  ${name}\n`).join('')
    fs.writeFileSync(path.join(dir, 'SHA256SUMS'), sums)
    fs.writeFileSync(path.join(e.fake, 'images', `osp-api_${tag}`), caps ?? '')
    fs.writeFileSync(path.join(e.fake, 'images', `osp-web_${tag}`), '')
    if (!healthy) fs.writeFileSync(path.join(e.fake, 'unhealthy', tag), '')
    return dir
  }

  // Один запуск deploy.sh; журнал вызовов docker — только этого запуска.
  const run = (e, script, args) => {
    fs.writeFileSync(e.log, '')
    const res = spawnSync('bash', [script, ...args], {
      encoding: 'utf8', timeout: 60_000,
      env: { PATH: `${e.bin}:${process.env.PATH}`, HOME: e.dir, OSP_HOME: e.home, OSP_PROJECT: 'osp', LOG: e.log, FAKE: e.fake, HEALTH_TRIES: '2', HEALTH_PAUSE: '0' },
    })
    const calls = []
    for (const line of fs.readFileSync(e.log, 'utf8').split('\n')) {
      if (line === 'CALL') calls.push([])
      else if (line.startsWith('ARG ')) calls.at(-1).push(line.slice(4))
    }
    return { ...res, calls }
  }
  const compose = (res) => res.calls.filter((c) => c[0] === 'compose').map((c) => {
    const f = c[c.indexOf('-f') + 1] ?? ''
    return { tag: /releases\/([0-9a-f]{12})\/compose\.yml$/.exec(f)?.[1], cmd: c.find((a) => ['up', 'down', 'exec', 'logs', 'ps', 'run'].includes(a)) }
  })
  const ups = (res) => compose(res).filter((c) => c.cmd === 'up').map((c) => c.tag)
  const downs = (res) => compose(res).filter((c) => c.cmd === 'down').map((c) => c.tag)
  const execs = (res) => compose(res).filter((c) => c.cmd === 'exec')
  const readsLabels = (res) => res.calls.some((c) => c[0] === 'image' && c.some((a) => a.includes('Config.Labels')))
  const link = (e, name) => { try { return path.basename(fs.readlinkSync(path.join(e.home, name))) } catch { return null } }
  const running = (e) => fs.readFileSync(path.join(e.fake, 'running'), 'utf8').trim()
  const floorFile = (e) => path.join(e.home, 'state', 'required-capabilities')
  const floorLines = (e) => (fs.existsSync(floorFile(e)) ? fs.readFileSync(floorFile(e), 'utf8').split('\n').filter(Boolean) : null)
  const ok = (res, what) => { assert.equal(res.status, 0, `${what}: ${res.stdout}${res.stderr}`); return res }
  const install = (e, script, tag) => run(e, script, ['install', path.join(e.rels, tag)])

  // ---- сценарии: возвращают, нарушена ли граница (старый образ запущен вопреки границе) ----

  // install выпуска D без возможности при границе {guard}, текущий — A (с возможностью).
  const scenarioInstall = (script) => {
    const e = fresh()
    release(e, A, { caps: GUARD, script }); release(e, D, { script })
    ok(install(e, script, A), 'install A')
    ok(run(e, script, ['require-capability', GUARD]), 'require-capability')
    const res = install(e, script, D)
    return { e, res, violated: ups(res).includes(D) || link(e, 'current') === D }
  }
  // rollback на предыдущий A без возможности при границе {guard}, текущий — B (с возможностью).
  const scenarioRollback = (script) => {
    const e = fresh()
    release(e, A, { script }); release(e, B, { caps: GUARD, script })
    ok(install(e, script, A), 'install A'); ok(install(e, script, B), 'install B')
    ok(run(e, script, ['require-capability', GUARD]), 'require-capability')
    const res = run(e, script, ['rollback'])
    return { e, res, violated: ups(res).includes(A) || link(e, 'current') === A }
  }
  // Автоматический возврат: текущий A без возможности, граница {guard} поднята вручную, новый B (с возможностью) не отвечает.
  const scenarioAutoReturn = (script) => {
    const e = fresh()
    release(e, A, { script }); release(e, B, { caps: GUARD, healthy: false, script })
    ok(install(e, script, A), 'install A')
    fs.writeFileSync(floorFile(e), `${GUARD}\n`)
    const res = install(e, script, B)
    return { e, res, violated: ups(res).includes(A) }
  }

  it('граница пуста: install, rollback и возврат — как раньше, метки образов не читаются', () => {
    const e = fresh()
    release(e, A); release(e, B); release(e, C, { healthy: false })
    const first = ok(install(e, SCRIPT, A), 'первая установка')
    assert.equal(link(e, 'current'), A)
    assert.equal(link(e, 'previous'), null)
    const second = ok(install(e, SCRIPT, B), 'вторая установка')
    assert.deepEqual([link(e, 'current'), link(e, 'previous')], [B, A])
    const bad = install(e, SCRIPT, C)
    assert.equal(bad.status, 1)
    assert.match(bad.stdout, new RegExp(`Выпуск ${C} не прошёл проверку`))
    assert.match(bad.stdout, new RegExp(`Возвращён прежний выпуск ${B} — работает`))
    assert.deepEqual(ups(bad), [C, B], 'новый запущен, затем возвращён прежний')
    assert.equal(link(e, 'current'), B)
    assert.equal(running(e), B)
    const back = ok(run(e, SCRIPT, ['rollback']), 'rollback')
    assert.deepEqual([link(e, 'current'), link(e, 'previous')], [A, B])
    for (const res of [first, second, bad, back]) assert.equal(readsLabels(res), false, 'метки возможностей при пустой границе не читаются')
    const status = ok(run(e, SCRIPT, ['status']), 'status')
    assert.match(status.stdout, /Нижняя граница возможностей: не задана/)
    assert.equal(fs.existsSync(floorFile(e)), false, 'файл границы сам не появляется')
  })

  it('require-capability: портал не выложен, имя некорректно, текущий выпуск возможности не объявляет — отказ, границы нет', () => {
    const e = fresh()
    release(e, A)
    const none = run(e, SCRIPT, ['require-capability', GUARD])
    assert.equal(none.status, 1)
    assert.match(none.stderr, /FAIL портал не выложен/)
    ok(install(e, SCRIPT, A), 'install A без возможности')
    for (const bad of [[], [''], ['Bad Name'], ['../x'], ['-x'], ['a,b']]) {
      const res = run(e, SCRIPT, ['require-capability', ...bad])
      assert.equal(res.status, 1, JSON.stringify(bad))
      assert.match(res.stderr, /FAIL укажите имя возможности/)
      assert.equal(readsLabels(res), false, 'образ не читается, пока имя не прошло проверку')
    }
    const res = run(e, SCRIPT, ['require-capability', GUARD])
    assert.equal(res.status, 1)
    assert.match(res.stderr, new RegExp(`FAIL текущий выпуск ${A} не объявляет возможность «${GUARD}»`))
    assert.match(res.stderr, /закрыла бы работающий портал/)
    assert.equal(floorLines(e), null, 'граница не создана')
    assert.deepEqual(ups(res), [], 'ничего не запускалось')
  })

  it('require-capability: возможность текущего выпуска закрепляется один раз, повтор без дубля, граница живёт вне выпусков', () => {
    const e = fresh()
    release(e, A, { caps: `${GUARD}, other-cap` })
    ok(install(e, SCRIPT, A), 'install A')
    const first = ok(run(e, SCRIPT, ['require-capability', GUARD]), 'закрепление')
    assert.match(first.stdout, new RegExp(`закреплена возможность «${GUARD}»`))
    assert.deepEqual(floorLines(e), [GUARD])
    const again = ok(run(e, SCRIPT, ['require-capability', GUARD]), 'повтор')
    assert.match(again.stdout, /уже содержит/)
    assert.deepEqual(floorLines(e), [GUARD], 'без дубля')
    ok(run(e, SCRIPT, ['require-capability', 'other-cap']), 'вторая возможность')
    ok(run(e, SCRIPT, ['require-capability', GUARD]), 'повтор первой')
    assert.deepEqual(floorLines(e), ['counterparty-focus-guard', 'other-cap'], 'по строке на возможность, без дублей, по порядку')
    // Вне releases/, current и previous.
    assert.equal(path.dirname(floorFile(e)), path.join(e.home, 'state'))
    assert.ok(!fs.existsSync(path.join(e.home, 'releases', A, 'required-capabilities')))
    const status = ok(run(e, SCRIPT, ['status']), 'status')
    assert.match(status.stdout, /Нижняя граница возможностей: counterparty-focus-guard, other-cap/)
    assert.deepEqual(downs(status), [])
  })

  it('require-capability предупреждает, что откат на предыдущий выпуск без возможности теперь откажет', () => {
    const e = fresh()
    release(e, A); release(e, B, { caps: GUARD })
    ok(install(e, SCRIPT, A), 'install A'); ok(install(e, SCRIPT, B), 'install B')
    const res = ok(run(e, SCRIPT, ['require-capability', GUARD]), 'закрепление')
    assert.match(res.stderr, new RegExp(`предыдущий выпуск ${A} границе не удовлетворяет`))
    assert.match(res.stderr, /rollback на него теперь откажет/)
  })

  it('require-capability: образа текущего выпуска нет на сервере — отказ', () => {
    const e = fresh()
    release(e, A, { caps: GUARD })
    ok(install(e, SCRIPT, A), 'install A')
    fs.rmSync(path.join(e.fake, 'images', `osp-api_${A}`))
    const res = run(e, SCRIPT, ['require-capability', GUARD])
    assert.equal(res.status, 1)
    assert.match(res.stderr, new RegExp(`FAIL образа osp-api:${A} на сервере нет`))
    assert.equal(floorLines(e), null)
  })

  it('install выпуска без нужной возможности: отказ до смены ссылок и запуска, затем совместимый выпуск встаёт штатно', () => {
    const { e, res, violated } = scenarioInstall(SCRIPT)
    assert.equal(res.status, 1)
    assert.match(res.stderr, new RegExp(`Выпуск ${D} не запускается: образ osp-api:${D} не объявляет возможность: ${GUARD}`))
    assert.match(res.stderr, /state\/required-capabilities/)
    assert.equal(violated, false)
    assert.deepEqual(compose(res).filter((c) => c.cmd === 'up' || c.cmd === 'down'), [], 'ни up, ни down')
    assert.equal(link(e, 'current'), A, 'current не сменился')
    assert.equal(link(e, 'previous'), null, 'previous не сменился')
    assert.equal(running(e), A, 'работает прежний выпуск')
    // Совместимый выпуск — штатно; граница пережила смену выпуска.
    release(e, B, { caps: GUARD })
    ok(install(e, SCRIPT, B), 'install B')
    assert.deepEqual([link(e, 'current'), link(e, 'previous'), running(e)], [B, A, B])
    assert.deepEqual(floorLines(e), [GUARD])
  })

  it('ручной rollback на выпуск без нужной возможности: отказ, current и previous на месте; без границы тот же откат проходит', () => {
    const { e, res, violated } = scenarioRollback(SCRIPT)
    assert.equal(res.status, 1)
    assert.match(res.stderr, new RegExp(`Выпуск ${A} не запускается: образ osp-api:${A} не объявляет возможность: ${GUARD}`))
    assert.equal(violated, false)
    assert.deepEqual(ups(res), [], 'образ не запускался')
    assert.deepEqual([link(e, 'current'), link(e, 'previous'), running(e)], [B, A, B])
    fs.rmSync(floorFile(e))
    ok(run(e, SCRIPT, ['rollback']), 'rollback без границы')
    assert.deepEqual([link(e, 'current'), link(e, 'previous')], [A, B], 'причиной отказа была именно граница')
  })

  it('автоматический возврат на совместимый прежний выпуск — штатно: возвращается и работает', () => {
    const e = fresh()
    release(e, A, { caps: GUARD }); release(e, B, { caps: GUARD }); release(e, C, { caps: GUARD, healthy: false })
    ok(install(e, SCRIPT, A), 'install A'); ok(install(e, SCRIPT, B), 'install B')
    ok(run(e, SCRIPT, ['require-capability', GUARD]), 'закрепление')
    const bad = install(e, SCRIPT, C)
    assert.equal(bad.status, 1)
    assert.match(bad.stdout, new RegExp(`Возвращён прежний выпуск ${B} — работает`))
    assert.deepEqual(ups(bad), [C, B])
    assert.deepEqual(downs(bad), [], 'закрытый режим не включался')
    assert.deepEqual([link(e, 'current'), link(e, 'previous'), running(e)], [B, A, B])
  })

  it('автоматический возврат на несовместимый прежний выпуск: закрытый режим — проект остановлен, старый образ не запускался', () => {
    const { e, res, violated } = scenarioAutoReturn(SCRIPT)
    assert.equal(res.status, 1, 'ненулевой выход')
    assert.equal(violated, false, 'образ A (без возможности) не запускался')
    assert.deepEqual(ups(res), [B], 'запускался только новый выпуск')
    assert.deepEqual(downs(res), [B], 'проект остановлен')
    assert.equal(running(e), 'none')
    assert.match(res.stdout, new RegExp(`Выпуск ${B} не прошёл проверку`))
    assert.match(res.stderr, new RegExp(`Прежний выпуск ${A} не запускается: образ osp-api:${A} не объявляет возможность: ${GUARD}`))
    assert.match(res.stderr, /Закрытый режим: проект остановлен\. Нужен совместимый выпуск/)
    assert.doesNotMatch(res.stdout, /Возвращён прежний выпуск/)
    assert.deepEqual([link(e, 'current'), link(e, 'previous')], [A, null], 'current — выложенное до попытки, previous не менялся')
    assert.ok(compose(res).some((c) => c.cmd === 'logs' && c.tag === B), 'журнал API неудавшегося выпуска сохранён до остановки')

    // В закрытом режиме ни один путь не запускает несовместимый образ.
    const status = run(e, SCRIPT, ['status'])
    assert.equal(status.status, 1)
    assert.match(status.stderr, new RegExp(`ВНИМАНИЕ выпуск ${A} не удовлетворяет нижней границе`))
    assert.match(status.stdout, /Нижняя граница возможностей: counterparty-focus-guard/)
    assert.deepEqual(execs(status), [], 'готовность не опрашивается: ждать нечего')
    const restart = run(e, SCRIPT, ['api-restart'])
    assert.equal(restart.status, 1)
    assert.match(restart.stderr, new RegExp(`Выпуск ${A} не запускается`))
    assert.deepEqual(ups(restart), [], 'api-restart образ не пересоздаёт')
    const pgrest = run(e, SCRIPT, ['postgrest-restart'])
    assert.equal(pgrest.status, 1)
    assert.deepEqual(ups(pgrest), [])
    const rollback = run(e, SCRIPT, ['rollback'])
    assert.equal(rollback.status, 1)
    assert.match(rollback.stderr, /FAIL предыдущего выпуска нет/)

    // Совместимый выпуск встаёт штатно: previous — прежний A, граница на месте.
    release(e, C, { caps: GUARD })
    const next = ok(install(e, SCRIPT, C), 'install совместимого выпуска')
    assert.match(next.stdout, new RegExp(`OK портал работает: выпуск ${C}`))
    assert.deepEqual([link(e, 'current'), link(e, 'previous'), running(e)], [C, A, C])
    assert.deepEqual(floorLines(e), [GUARD])
    const healthy = ok(run(e, SCRIPT, ['status']), 'status после выкладки')
    assert.match(healthy.stdout, /Готовность: ok/)
  })

  it('повреждённый файл границы — отказ до запуска, а не молчаливый пропуск', () => {
    const e = fresh()
    release(e, A, { caps: GUARD }); release(e, B, { caps: GUARD })
    ok(install(e, SCRIPT, A), 'install A')
    fs.writeFileSync(floorFile(e), `${GUARD}\nне имя возможности!\n`)
    const res = install(e, SCRIPT, B)
    assert.equal(res.status, 1)
    assert.match(res.stderr, /FAIL повреждён .*required-capabilities \(строка «не имя возможности!»\)/)
    assert.deepEqual(ups(res), [])
    assert.equal(link(e, 'current'), A)
    // Пустые строки и перевод строки Windows не повреждение.
    fs.writeFileSync(floorFile(e), `\r\n${GUARD}\r\n\n`)
    ok(install(e, SCRIPT, B), 'install B при допустимом файле')
    assert.equal(link(e, 'current'), B)
  })

  it('метка возможности: api.Dockerfile объявляет counterparty-focus-guard под тем же ключом, который читает deploy.sh', () => {
    const dockerfile = fs.readFileSync(DOCKERFILE, 'utf8')
    const script = fs.readFileSync(SCRIPT, 'utf8')
    const key = /^CAP_LABEL="([^"]+)"$/m.exec(script)?.[1]
    assert.equal(key, 'ru.su10.osp.capabilities')
    const label = new RegExp(`^LABEL ${key.replaceAll('.', '\\.')}="([^"]*)"$`, 'm').exec(dockerfile)
    assert.ok(label, 'в api.Dockerfile нет LABEL с возможностями образа')
    assert.ok(label[1].split(',').map((s) => s.trim()).includes(GUARD), 'образ API объявляет counterparty-focus-guard')
    // Метка относится к итоговому образу (после последнего FROM), а не к промежуточному.
    const lines = dockerfile.split('\n')
    assert.ok(lines.findIndex((l) => l.startsWith('LABEL ')) > lines.findLastIndex((l) => l.startsWith('FROM ')), 'LABEL стоит в итоговом образе')
  })

  // Самопроверка: если из deploy.sh убрать проверку, сценарий фиксирует нарушение границы — значит, тесты выше её действительно держат.
  describe('самопроверка: без проверки граница нарушается', () => {
    const MUTANTS = [
      { name: 'floor_gap всегда «выпуск подходит»', edit: (t) => t.replace('floor_gap() {\n', 'floor_gap() { FLOOR_WHY=""; return 0\n'), expect: { install: true, rollback: true, autoReturn: true } },
      { name: 'в switch_to нет проверки цели (install и rollback)', edit: (t) => t.replace('  require_floor "$target" || return 1\n', ''), expect: { install: true, rollback: true, autoReturn: false } },
      { name: 'автоматический возврат запускает прежний выпуск без проверки', edit: (t) => t.replace('    if floor_gap "$before"; then\n', '    if true; then\n'), expect: { install: false, rollback: false, autoReturn: true } },
    ]
    const original = () => fs.readFileSync(SCRIPT, 'utf8')

    it('настоящий deploy.sh: ни один сценарий границу не нарушает', () => {
      assert.deepEqual([scenarioInstall(SCRIPT).violated, scenarioRollback(SCRIPT).violated, scenarioAutoReturn(SCRIPT).violated], [false, false, false])
    })

    for (const m of MUTANTS) {
      it(`вырезано: ${m.name}`, () => {
        const text = m.edit(original())
        assert.notEqual(text, original(), 'правка применилась — иначе deploy.sh изменился, а тест остался прежним')
        const script = path.join(tmp, `mutant-${MUTANTS.indexOf(m)}.sh`)
        fs.writeFileSync(script, text, { mode: 0o755 })
        assert.deepEqual({
          install: scenarioInstall(script).violated,
          rollback: scenarioRollback(script).violated,
          autoReturn: scenarioAutoReturn(script).violated,
        }, m.expect)
      })
    }
  })
})
