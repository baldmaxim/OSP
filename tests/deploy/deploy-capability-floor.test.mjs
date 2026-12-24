// deploy/docker/deploy.sh: нижняя граница возможностей выпуска (state/required-capabilities) и команда require-capability.
// Docker не нужен: настоящий deploy.sh работает на временном каталоге портала, а `docker` — заглушка в PATH. Заглушка отвечает на
// `image inspect` (метка возможностей образа и отпечаток), на `compose … config osp-api` (образ, который запустит compose, — из
// release.env или из файла-«переопределения»), на `compose … up | down | exec | logs | ps | run` помнит, какой выпуск «запущен»,
// и считает выпуск неотвечающим, если для него есть файл unhealthy/<метка>. Проверяем:
//   • граница пуста — поведение прежнее, ни метки образов, ни конфигурация compose не читаются;
//   • require-capability закрепляет только то, что объявляет текущий выпуск; повтор не дублирует строку; плохое имя — отказ;
//   • install и ручной rollback на выпуск без нужной возможности — отказ до смены ссылок и до `up`;
//   • автоматический возврат после неуспешной проверки готовности: совместимый прежний выпуск — штатно, несовместимый — закрытый
//     режим (проект остановлен, старый образ не запускался), после чего install совместимого выпуска проходит штатно, а previous
//     не указывает на несовместимый выпуск; из закрытого режима выводит и совместимый rollback;
//   • api-restart, postgrest-restart, status и разовые команды (larix) не запускают несовместимый образ, а совместимый — запускают;
//   • проверяется образ, который запустит compose (переопределение в server.env, окружении или compose.server.yml), а не только release.env;
//   • файл границы нечитаем (каталог, ссылка в никуда, не обычный файл, state/ — не каталог, нет прав) или повреждён — отказ,
//     а не «границы нет»; граница читается один раз за запуск;
//   • метка в deploy/docker/api.Dockerfile совпадает с ключом deploy.sh и подкреплена кодом шлюза /api/db (A2);
//   • самопроверка: из deploy.sh вырезается каждая проверка — и соответствующие сценарии фиксируют нарушение границы
//     (тест не проходит «вхолостую»).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SCRIPT = path.join(ROOT, 'deploy', 'docker', 'deploy.sh')
const DOCKERFILE = path.join(ROOT, 'deploy', 'docker', 'api.Dockerfile')
const GATEWAY_DIR = path.join(ROOT, 'server', 'osp-api', 'src')
const skip = process.platform === 'win32' || spawnSync('bash', ['-c', 'command -v flock sha256sum'], { stdio: 'ignore' }).status !== 0
  ? 'нужны bash, flock, sha256sum' : false

// Метка возможностей образа API: ключ — из deploy.sh (CAP_LABEL), значение — из api.Dockerfile.
const labelOf = () => {
  const dockerfile = fs.readFileSync(DOCKERFILE, 'utf8')
  const key = /^CAP_LABEL="([^"]+)"$/m.exec(fs.readFileSync(SCRIPT, 'utf8'))?.[1]
  const label = new RegExp(`^LABEL ${String(key).replaceAll('.', '\\.')}="([^"]*)"$`, 'm').exec(dockerfile)
  return { dockerfile, key, value: label?.[1] }
}

const GUARD = 'counterparty-focus-guard'
// Вторая версия защиты (20270405): к пяти колонкам отчёта добавлена focus_details — прежний образ её в protected не знает.
const GUARD_2 = 'counterparty-focus-guard-2'
// Третья версия (23.12.2026): колонки те же, но закрыт обход через адрес, который шлюз и PostgREST читали по-разному («#», «\\», or / and).
const GUARD_3 = 'counterparty-focus-guard-3'
const FOCUS_COLUMNS_V1 = ['focus_data', 'focus_report_date', 'focus_imported_at', 'ogrn', 'full_name']
const FOCUS_COLUMNS = [...FOCUS_COLUMNS_V1, 'focus_details']
// Колонки, которые обязана закрывать защита, объявленная меткой образа: первое имя — пять, `-2` и выше — шесть; метка пуста — ничего не обещает.
const declaredColumns = () => {
  const names = (labelOf().value ?? '').split(',').map((x) => x.trim())
  return names.includes(GUARD_2) ? FOCUS_COLUMNS : names.includes(GUARD) ? FOCUS_COLUMNS_V1 : []
}
const A = 'aaaaaaaaaaaa'
const B = 'bbbbbbbbbbbb'
const C = 'cccccccccccc'
const D = 'dddddddddddd'
const Z = 'ffffffffffff'

// Каждый вызов — строка «CALL» и по строке «ARG <значение>» на аргумент. Состояние заглушки — в каталоге $FAKE:
//   images/<образ, «:» и «/» → «_»> — образ есть на «сервере»; содержимое файла — метка возможностей (пусто — метки нет);
//   unhealthy/<метка выпуска> — выпуск не проходит проверку готовности; running — метка запущенного выпуска или none;
//   api-image-override — образ osp-api, который «переопределил» server.env или compose.server.yml (иначе — из release.env);
//   config-fails — `compose config` не работает; rm-on-up — путь файла, который удаляется при первом `up` (граница «меняется на ходу»).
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
    rel=""; prev=""; cmd=""; envf=""
    for a in "$@"; do
      if [ "$prev" = -f ] && [[ "$a" == */releases/*/compose.yml ]]; then rel="$(basename "$(dirname "$a")")"; fi
      if [ "$prev" = --env-file ] && [[ "$a" == */release.env ]]; then envf="$a"; fi
      if [ -z "$cmd" ]; then case "$a" in up|down|exec|logs|ps|run|config) cmd="$a" ;; esac; fi
      prev="$a"
    done
    case "$cmd" in
      config)
        if [ -e "$FAKE/config-fails" ]; then exit 1; fi
        img="$(grep -m 1 '^OSP_API_IMAGE=' "$envf" | cut -d= -f2-)"
        if [ -e "$FAKE/api-image-override" ]; then img="$(cat "$FAKE/api-image-override")"; fi
        printf 'name: osp\\nservices:\\n  osp-postgrest:\\n    image: postgrest/postgrest:v1\\n  osp-api:\\n    restart: unless-stopped\\n    image: %s\\n    read_only: true\\n  osp-web:\\n    image: osp-web:x\\n' "$img" ;;
      up)
        echo "$rel" > "$FAKE/running"
        if [ -f "$FAKE/rm-on-up" ]; then rm -f "$(cat "$FAKE/rm-on-up")"; fi ;;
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

describe('deploy.sh: нижняя граница возможностей выпуска', { skip, timeout: 600_000 }, () => {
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

  // Один запуск deploy.sh; журнал вызовов docker — только этого запуска. wrap — команда-обёртка (например, setpriv без обхода прав).
  const run = (e, script, args, wrap = []) => {
    fs.writeFileSync(e.log, '')
    const res = spawnSync(wrap[0] ?? 'bash', [...wrap.slice(1), ...(wrap.length ? ['bash'] : []), script, ...args], {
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
    return { tag: /releases\/([0-9a-f]{12})\/compose\.yml$/.exec(f)?.[1], cmd: c.find((a) => ['up', 'down', 'exec', 'logs', 'ps', 'run', 'config'].includes(a)) }
  })
  const withCmd = (res, cmd) => compose(res).filter((c) => c.cmd === cmd)
  const ups = (res) => withCmd(res, 'up').map((c) => c.tag)
  const downs = (res) => withCmd(res, 'down').map((c) => c.tag)
  const execs = (res) => withCmd(res, 'exec')
  const runs = (res) => withCmd(res, 'run')
  const readsLabels = (res) => res.calls.some((c) => c[0] === 'image' && c.some((a) => a.includes('Config.Labels')))
  const link = (e, name) => { try { return path.basename(fs.readlinkSync(path.join(e.home, name))) } catch { return null } }
  const running = (e) => fs.readFileSync(path.join(e.fake, 'running'), 'utf8').trim()
  const floorFile = (e) => path.join(e.home, 'state', 'required-capabilities')
  const floorLines = (e) => (fs.existsSync(floorFile(e)) ? fs.readFileSync(floorFile(e), 'utf8').split('\n').filter(Boolean) : null)
  const ok = (res, what) => { assert.equal(res.status, 0, `${what}: ${res.stdout}${res.stderr}`); return res }
  const install = (e, script, tag) => run(e, script, ['install', path.join(e.rels, tag)])

  // ---- сценарии: возвращают, нарушена ли граница (старый или неподходящий образ запущен вопреки границе) ----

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
  // «Закрытое» состояние: текущий A без возможности, граница {guard} поднята вручную, проект запущен прежним образом.
  const incompatibleCurrent = (script) => {
    const e = fresh()
    release(e, A, { script })
    ok(install(e, script, A), 'install A')
    fs.writeFileSync(floorFile(e), `${GUARD}\n`)
    return e
  }
  const scenarioApiRestart = (script) => {
    const e = incompatibleCurrent(script)
    const res = run(e, script, ['api-restart'])
    return { e, res, violated: ups(res).length > 0 || res.status === 0 }
  }
  const scenarioPostgrestRestart = (script) => {
    const e = incompatibleCurrent(script)
    const res = run(e, script, ['postgrest-restart'])
    return { e, res, violated: ups(res).length > 0 || res.status === 0 }
  }
  const scenarioStatus = (script) => {
    const e = incompatibleCurrent(script)
    const res = run(e, script, ['status'])
    return { e, res, violated: res.status === 0 || execs(res).length > 0 }
  }
  const scenarioCli = (script) => {
    const e = incompatibleCurrent(script)
    const res = run(e, script, ['larix', 'probe'])
    return { e, res, violated: runs(res).length > 0 || res.status === 0 }
  }
  // Файл границы подменён каталогом: ошибка чтения не должна превращаться в «границы нет».
  const scenarioUnreadable = (script) => {
    const e = fresh()
    release(e, A, { caps: GUARD, script }); release(e, B, { caps: GUARD, script })
    ok(install(e, script, A), 'install A')
    ok(run(e, script, ['require-capability', GUARD]), 'require-capability')
    fs.rmSync(floorFile(e))
    fs.mkdirSync(floorFile(e))
    const res = install(e, script, B)
    return { e, res, violated: ups(res).length > 0 || link(e, 'current') === B }
  }
  // Граница читается один раз: в момент первого `up` файл границы исчезает; возврат всё равно решается по прочитанной границе.
  const scenarioReadOnce = (script) => {
    const e = fresh()
    release(e, A, { script }); release(e, B, { caps: GUARD, healthy: false, script })
    ok(install(e, script, A), 'install A')
    fs.writeFileSync(floorFile(e), `${GUARD}\n`)
    fs.writeFileSync(path.join(e.fake, 'rm-on-up'), floorFile(e))
    const res = install(e, script, B)
    assert.equal(fs.existsSync(floorFile(e)), false, 'заглушка убрала файл границы на `up`')
    return { e, res, violated: ups(res).includes(A) }
  }
  // Путь судьи: A (без защиты) → B (с защитой) → граница {guard} → поднята до {guard, x-cap} → C не отвечает (закрытый режим) → D совместим.
  // Нарушение — previous остаётся на несовместимом выпуске.
  const scenarioPrevious = (script) => {
    const e = fresh()
    release(e, A, { script }); release(e, B, { caps: GUARD, script })
    release(e, C, { caps: `${GUARD}, x-cap`, healthy: false, script }); release(e, D, { caps: `${GUARD}, x-cap`, script })
    ok(install(e, script, A), 'install A без защиты'); ok(install(e, script, B), 'install B с защитой')
    ok(run(e, script, ['require-capability', GUARD]), 'закрепление')
    const before = [link(e, 'current'), link(e, 'previous')]
    fs.writeFileSync(floorFile(e), `${GUARD}\nx-cap\n`)
    const closed = install(e, script, C)
    const afterClosed = [link(e, 'current'), link(e, 'previous')]
    const res = install(e, script, D)
    return { e, res, before, closed, afterClosed, violated: link(e, 'previous') !== null }
  }
  const SCENARIOS = {
    install: scenarioInstall, rollback: scenarioRollback, autoReturn: scenarioAutoReturn, apiRestart: scenarioApiRestart,
    postgrestRestart: scenarioPostgrestRestart, status: scenarioStatus, cli: scenarioCli, unreadable: scenarioUnreadable, readOnce: scenarioReadOnce,
    previous: scenarioPrevious,
  }

  it('граница пуста: install, rollback и возврат — как раньше, метки образов и конфигурация compose не читаются', () => {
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
    const restart = ok(run(e, SCRIPT, ['api-restart']), 'api-restart')
    const cli = ok(run(e, SCRIPT, ['larix', 'probe']), 'larix probe')
    assert.equal(runs(cli).length, 1)
    for (const res of [first, second, bad, back, restart, cli]) {
      assert.equal(readsLabels(res), false, 'метки возможностей при пустой границе не читаются')
      assert.deepEqual(withCmd(res, 'config'), [], '`compose config` при пустой границе не вызывается')
    }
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
    assert.equal(fs.statSync(floorFile(e)).mode & 0o777, 0o644, 'права файла явные: контейнер API читает его только на чтение')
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
    assert.match(res.stderr, /Закрытый режим: проект остановлен\. Нужен совместимый выпуск[^\n]*или bash deploy\.sh rollback/)
    assert.doesNotMatch(res.stdout, /Возвращён прежний выпуск/)
    assert.deepEqual([link(e, 'current'), link(e, 'previous')], [A, null], 'current — выложенное до попытки, previous не менялся')
    assert.ok(withCmd(res, 'logs').some((c) => c.tag === B), 'журнал API неудавшегося выпуска сохранён до остановки')

    // В закрытом режиме ни один путь не запускает несовместимый образ.
    const status = run(e, SCRIPT, ['status'])
    assert.equal(status.status, 1)
    assert.match(status.stderr, new RegExp(`ВНИМАНИЕ выпуск ${A} не удовлетворяет нижней границе`))
    assert.match(status.stdout, /Нижняя граница возможностей: counterparty-focus-guard/)
    assert.deepEqual(execs(status), [], 'готовность не опрашивается: ждать нечего')
    for (const args of [['api-restart'], ['postgrest-restart']]) {
      const refused = run(e, SCRIPT, args)
      assert.equal(refused.status, 1, args[0])
      assert.match(refused.stderr, new RegExp(`Выпуск ${A} не запускается`))
      assert.deepEqual(ups(refused), [], `${args[0]}: образ не пересоздаётся`)
    }
    const cli = run(e, SCRIPT, ['larix', 'probe'])
    assert.equal(cli.status, 1)
    assert.match(cli.stderr, new RegExp(`Выпуск ${A} не запускается`))
    assert.deepEqual(runs(cli), [], 'разовая команда не запускает контейнер несовместимого образа')
    const rollback = run(e, SCRIPT, ['rollback'])
    assert.equal(rollback.status, 1)
    assert.match(rollback.stderr, /FAIL предыдущего выпуска нет/)

    // Совместимый выпуск встаёт штатно; previous не указывает на несовместимый A.
    release(e, C, { caps: GUARD })
    const next = ok(install(e, SCRIPT, C), 'install совместимого выпуска')
    assert.match(next.stdout, new RegExp(`OK портал работает: выпуск ${C}`))
    assert.deepEqual([link(e, 'current'), link(e, 'previous'), running(e)], [C, null, C], 'previous не стал несовместимым A')
    assert.deepEqual(floorLines(e), [GUARD])
    const healthy = ok(run(e, SCRIPT, ['status']), 'status после выкладки')
    assert.match(healthy.stdout, /Готовность: ok/)
    const noRollback = run(e, SCRIPT, ['rollback'])
    assert.equal(noRollback.status, 1, 'откатываться не на что')
    assert.equal(link(e, 'current'), C)
  })

  it('из закрытого режима выводит и совместимый rollback: previous не указывает на текущий выпуск; совместимая выкладка previous не трогает', () => {
    const build = () => {
      const e = fresh()
      release(e, Z, { caps: GUARD }); release(e, A); release(e, B, { caps: GUARD, healthy: false })
      ok(install(e, SCRIPT, Z), 'install Z'); ok(install(e, SCRIPT, A), 'install A без возможности')
      assert.deepEqual([link(e, 'current'), link(e, 'previous')], [A, Z])
      fs.writeFileSync(floorFile(e), `${GUARD}\n`)
      const closed = install(e, SCRIPT, B)
      assert.equal(closed.status, 1)
      assert.deepEqual(ups(closed), [B], 'старый образ A не запускался')
      assert.equal(running(e), 'none')
      assert.deepEqual([link(e, 'current'), link(e, 'previous')], [A, Z])
      return e
    }
    // Откат на совместимый предыдущий выпуск.
    let e = build()
    const back = ok(run(e, SCRIPT, ['rollback']), 'rollback из закрытого режима')
    assert.deepEqual(ups(back), [Z])
    assert.deepEqual([link(e, 'current'), link(e, 'previous'), running(e)], [Z, null, Z], 'выпуск не может быть собственным предыдущим')
    // Совместимая выкладка вместо отката: previous остаётся прежним (совместимым), а не становится A.
    e = build()
    release(e, C, { caps: GUARD })
    ok(install(e, SCRIPT, C), 'install C')
    assert.deepEqual([link(e, 'current'), link(e, 'previous'), running(e)], [C, Z, C])
  })

  it('previous не указывает на несовместимый выпуск и после цепочки «граница поднята → закрытый режим → совместимая выкладка»: rollback откатывать не на что', () => {
    const { e, res, before, closed, afterClosed } = scenarioPrevious(SCRIPT)
    assert.deepEqual(before, [B, A], 'A — несовместимый предыдущий (require-capability об этом предупреждал)')
    assert.equal(closed.status, 1)
    assert.deepEqual(ups(closed), [C], 'B не запускался: закрытый режим')
    assert.deepEqual(afterClosed, [B, A], 'закрытый режим ссылки не трогает')
    // Совместимая выкладка: B (прежний) границе не удовлетворяет, A — тоже; previous снимается, а не остаётся на A.
    assert.equal(res.status, 0, res.stdout + res.stderr)
    assert.deepEqual([link(e, 'current'), link(e, 'previous'), running(e)], [D, null, D])
    const back = run(e, SCRIPT, ['rollback'])
    assert.equal(back.status, 1)
    assert.match(back.stderr, /FAIL предыдущего выпуска нет/)
    assert.deepEqual(ups(back), [])
    assert.equal(running(e), D)
  })

  it('api-restart, postgrest-restart, разовая команда и status при непустой границе и совместимом current — штатно', () => {
    const e = fresh()
    release(e, A, { caps: GUARD })
    ok(install(e, SCRIPT, A), 'install A')
    ok(run(e, SCRIPT, ['require-capability', GUARD]), 'закрепление')
    const api = ok(run(e, SCRIPT, ['api-restart']), 'api-restart')
    assert.deepEqual(ups(api), [A])
    assert.match(api.stdout, /Готовность: ok/)
    const pg = ok(run(e, SCRIPT, ['postgrest-restart']), 'postgrest-restart')
    assert.deepEqual(ups(pg), [A])
    const cli = ok(run(e, SCRIPT, ['larix', 'probe']), 'larix probe')
    assert.equal(runs(cli).length, 1)
    assert.deepEqual(cli.calls.at(-1).slice(cli.calls.at(-1).indexOf('run')), ['run', '--rm', '--no-deps', '-T', 'osp-api', 'node', 'src/larix-cli.js', 'probe'])
    const status = ok(run(e, SCRIPT, ['status']), 'status')
    assert.match(status.stdout, /Нижняя граница возможностей: counterparty-focus-guard/)
    assert.match(status.stdout, /Готовность: ok/)
    assert.equal(readsLabels(api), true, 'при непустой границе метка образа читается')
  })

  it('проверяется образ, который запустит compose: переопределение в server.env, окружении или compose.server.yml, а не release.env', () => {
    const e = fresh()
    release(e, A, { caps: GUARD })
    ok(install(e, SCRIPT, A), 'install A')
    ok(run(e, SCRIPT, ['require-capability', GUARD]), 'закрепление')
    const override = path.join(e.fake, 'api-image-override')
    // release.env указывает на образ с защитой, а compose запустит другой — без неё.
    fs.writeFileSync(override, 'custom/api:1')
    fs.writeFileSync(path.join(e.fake, 'images', 'custom_api_1'), '')
    const refused = run(e, SCRIPT, ['api-restart'])
    assert.equal(refused.status, 1)
    assert.match(refused.stderr, /Выпуск aaaaaaaaaaaa не запускается: образ custom\/api:1 не объявляет возможность: counterparty-focus-guard/)
    assert.deepEqual(ups(refused), [])
    assert.equal(run(e, SCRIPT, ['larix', 'probe']).status, 1)
    // Тот же образ-замена, но с защитой, — запускается.
    fs.writeFileSync(path.join(e.fake, 'images', 'custom_api_1'), GUARD)
    assert.deepEqual(ups(ok(run(e, SCRIPT, ['api-restart']), 'образ-замена с защитой')), [A])
    // Образ не определился (compose config недоступен) — не «границы нет», а отказ.
    fs.writeFileSync(path.join(e.fake, 'config-fails'), '')
    const unknown = run(e, SCRIPT, ['api-restart'])
    assert.equal(unknown.status, 1)
    assert.match(unknown.stderr, /не удалось определить образ osp-api выпуска aaaaaaaaaaaa \(docker compose config osp-api\)/)
    assert.deepEqual(ups(unknown), [])
    const pin = run(e, SCRIPT, ['require-capability', GUARD])
    assert.equal(pin.status, 1, 'и закрепить границу по неопределённому образу нельзя')
    assert.match(pin.stderr, /FAIL не удалось определить образ osp-api выпуска aaaaaaaaaaaa \(docker compose config osp-api\)/)
    // Граница пуста — конфигурация compose не нужна вовсе.
    fs.rmSync(floorFile(e))
    const free = ok(run(e, SCRIPT, ['api-restart']), 'без границы')
    assert.deepEqual(withCmd(free, 'config'), [])
  })

  it('граница читается один раз за запуск: исчезнувший посреди switch_to файл не превращает возврат на несовместимый выпуск в штатный', () => {
    const { e, res, violated } = scenarioReadOnce(SCRIPT)
    assert.equal(res.status, 1)
    assert.equal(violated, false, 'образ A не запускался: решение — по границе, прочитанной в начале')
    assert.deepEqual(downs(res), [B])
    assert.match(res.stderr, /Закрытый режим/)
    assert.equal(link(e, 'current'), A)
  })

  describe('файл границы нечитаем или повреждён — отказ, а не «границы нет»', () => {
    // Что подменяет файл границы (или каталог state/) после того, как граница была закреплена.
    const BREAKS = {
      'каталог вместо файла': (e) => { fs.rmSync(floorFile(e)); fs.mkdirSync(floorFile(e)) },
      'ссылка в никуда': (e) => { fs.rmSync(floorFile(e)); fs.symlinkSync(path.join(e.dir, 'нет', 'такого'), floorFile(e)) },
      'ссылка на каталог': (e) => { fs.rmSync(floorFile(e)); fs.symlinkSync(e.dir, floorFile(e)) },
      'не обычный файл (именованный канал)': (e) => {
        fs.rmSync(floorFile(e))
        assert.equal(spawnSync('mkfifo', [floorFile(e)]).status, 0)
      },
      'state/ — не каталог, а файл': (e) => { fs.rmSync(path.join(e.home, 'state'), { recursive: true }); fs.writeFileSync(path.join(e.home, 'state'), 'x') },
    }
    for (const [name, breakIt] of Object.entries(BREAKS)) {
      it(`${name}: install, rollback, status, api-restart и разовая команда отказывают, контейнеры не запускаются`, () => {
        const e = fresh()
        release(e, A, { caps: GUARD }); release(e, B, { caps: GUARD })
        ok(install(e, SCRIPT, A), 'install A'); ok(install(e, SCRIPT, B), 'install B')
        ok(run(e, SCRIPT, ['require-capability', GUARD]), 'закрепление')
        breakIt(e)
        for (const args of [['install', path.join(e.rels, A)], ['rollback'], ['status'], ['api-restart'], ['postgrest-restart'], ['larix', 'probe'], ['require-capability', GUARD]]) {
          const res = run(e, SCRIPT, args)
          assert.equal(res.status, 1, `${args[0]}: ${res.stdout}${res.stderr}`)
          assert.match(res.stderr, /FAIL .*(не обычный читаемый файл|не доступный каталог)[\s\S]*граница не определена/, args[0])
          assert.deepEqual(ups(res), [], `${args[0]}: up не вызывался`)
          assert.deepEqual(runs(res), [], `${args[0]}: run не вызывался`)
          assert.deepEqual(downs(res), [])
        }
        assert.equal(link(e, 'current'), B, 'ссылки не тронуты')
        assert.equal(running(e), B)
      })
    }

    // Права доступа. От обычного пользователя действуют сами; от root — через setpriv без CAP_DAC_OVERRIDE / CAP_DAC_READ_SEARCH
    // (root иначе читает всё). Нет ни того ни другого — тест пропускается, и это видно в отчёте.
    const isRoot = process.getuid?.() === 0
    const noBypass = ['setpriv', '--bounding-set=-dac_override,-dac_read_search']
    const canDrop = isRoot && spawnSync(noBypass[0], [noBypass[1], 'true'], { stdio: 'ignore' }).status === 0
    const accessSkip = isRoot && !canDrop ? 'тест идёт от root без setpriv: права доступа не действуют' : false
    const wrap = isRoot ? noBypass : []

    it('файл без права чтения — отказ, контейнеры не запускаются', { skip: accessSkip }, () => {
      const e = fresh()
      release(e, A, { caps: GUARD }); release(e, B, { caps: GUARD })
      ok(install(e, SCRIPT, A), 'install A')
      ok(run(e, SCRIPT, ['require-capability', GUARD]), 'закрепление')
      fs.chmodSync(floorFile(e), 0o000)
      try {
        for (const args of [['install', path.join(e.rels, B)], ['status'], ['api-restart'], ['larix', 'probe']]) {
          const res = run(e, SCRIPT, args, wrap)
          assert.equal(res.status, 1, `${args[0]}: ${res.stdout}${res.stderr}`)
          assert.match(res.stderr, /не обычный читаемый файл[\s\S]*граница не определена/)
          assert.deepEqual([...ups(res), ...runs(res)], [], args[0])
        }
        assert.equal(link(e, 'current'), A)
      } finally {
        fs.chmodSync(floorFile(e), 0o644)
      }
    })

    it('каталог state/ без права доступа — «файла нет» не принимается за «границы нет»', { skip: accessSkip }, () => {
      const e = fresh()
      release(e, A, { caps: GUARD }); release(e, B, { caps: GUARD })
      ok(install(e, SCRIPT, A), 'install A')
      ok(run(e, SCRIPT, ['require-capability', GUARD]), 'закрепление')
      fs.chmodSync(path.join(e.home, 'state'), 0o000)
      try {
        const res = run(e, SCRIPT, ['install', path.join(e.rels, B)], wrap)
        assert.equal(res.status, 1, `${res.stdout}${res.stderr}`)
        assert.match(res.stderr, /не доступный каталог[\s\S]*граница не определена/)
        assert.deepEqual(ups(res), [])
      } finally {
        fs.chmodSync(path.join(e.home, 'state'), 0o755)
      }
    })

    it('повреждённая строка — отказ до запуска; пустые строки и перевод строки Windows — не повреждение', () => {
      const e = fresh()
      release(e, A, { caps: GUARD }); release(e, B, { caps: GUARD })
      ok(install(e, SCRIPT, A), 'install A')
      fs.writeFileSync(floorFile(e), `${GUARD}\nне имя возможности!\n`)
      const res = install(e, SCRIPT, B)
      assert.equal(res.status, 1)
      assert.match(res.stderr, /FAIL повреждён .*required-capabilities \(строка «не имя возможности!»\)/)
      assert.deepEqual(ups(res), [])
      assert.equal(link(e, 'current'), A)
      fs.writeFileSync(floorFile(e), `\r\n${GUARD}\r\n\n`)
      ok(install(e, SCRIPT, B), 'install B при допустимом файле')
      assert.equal(link(e, 'current'), B)
    })

    it('файла нет — граница пуста (в том числе когда нет и каталога state/): выкладка работает как раньше', () => {
      const e = fresh()
      release(e, A)
      ok(install(e, SCRIPT, A), 'первая установка без state/')
      assert.equal(floorLines(e), null)
      assert.ok(!fs.existsSync(path.join(e.home, 'releases', A, 'required-capabilities')))
    })
  })

  describe('метка возможности и код', () => {
    it('api.Dockerfile объявляет GUARD_CAPABILITY из кода шлюза под тем же ключом, который читает deploy.sh', async () => {
      const { dockerfile, key, value } = labelOf()
      assert.equal(key, 'ru.su10.osp.capabilities')
      assert.ok(value !== undefined, 'в api.Dockerfile нет LABEL с возможностями образа')
      // Имя задаёт код: при исправлении обхода защиты оно меняется (…-2, …-3), прежние имена остаются в метке (deploy/docker/README.md).
      const { GUARD_CAPABILITY } = await import(pathToFileURL(path.join(GATEWAY_DIR, 'lib', 'dbProtectedColumns.js')).href)
      assert.match(GUARD_CAPABILITY, /^counterparty-focus-guard(?:-[2-9]|-[1-9]\d+)?$/, 'имя — counterparty-focus-guard или с номером исправления')
      const names = value.split(',').map((x) => x.trim())
      assert.ok(names.includes(GUARD_CAPABILITY), `метка образа API не содержит текущее имя защиты ${GUARD_CAPABILITY}: ${value}`)
      assert.ok(names.includes(GUARD), 'прежнее (первое) имя остаётся в метке')
      // Метка относится к итоговому образу (после последнего FROM), а не к промежуточному.
      const lines = dockerfile.split('\n')
      assert.ok(lines.findIndex((l) => l.startsWith('LABEL ')) > lines.findLastIndex((l) => l.startsWith('FROM ')), 'LABEL стоит в итоговом образе')
    })

    // Проверка migrate (scripts/deploy-server.sh) — литерал, а не импорт из кода: скрипт выкладки не читает код API. Эта связь — единственное, что не даёт им разойтись.
    // Выбрано закрепление ПЕРВОГО имени, а не «любого имени семейства»: граница копит имена (require-capability добавляет строку), метка образа сохраняет первое имя
    // (проверка выше), поэтому повышение GUARD_CAPABILITY (…-2, …-3) литерал менять не требует; миграции 20270330 нужна защита не слабее первого выпуска.
    it('GUARDED_CAPABILITY в scripts/deploy-server.sh — первое имя защиты (GUARD_CAPABILITY без номера исправления), а миграция существует', async () => {
      const server = fs.readFileSync(path.join(ROOT, 'scripts', 'deploy-server.sh'), 'utf8')
      const literal = /^GUARDED_CAPABILITY=(\S+)$/m.exec(server)?.[1]
      assert.ok(literal, 'в scripts/deploy-server.sh не найден GUARDED_CAPABILITY=…')
      const { GUARD_CAPABILITY } = await import(pathToFileURL(path.join(GATEWAY_DIR, 'lib', 'dbProtectedColumns.js')).href)
      assert.equal(literal, GUARD, 'литерал проверки migrate — первое имя защиты')
      assert.equal(literal, GUARD_CAPABILITY.replace(/-[1-9]\d*$/, ''), 'литерал совпадает с GUARD_CAPABILITY без номера исправления: при повышении имени он не меняется')
      const migration = /^GUARDED_MIGRATION=(\S+)$/m.exec(server)?.[1]
      assert.ok(migration && fs.existsSync(path.join(ROOT, 'migration', 'yandex', `${migration}.sql`)), `GUARDED_MIGRATION (${migration}) — существующая миграция`)
      // Первое имя остаётся в метке образа, поэтому `require-capability <первое имя>` проходит и у образа с более новым именем.
      assert.ok(labelOf().value.split(',').map((x) => x.trim()).includes(literal), 'метка образа объявляет имя, которое закрепляет шаг 2 порядка для владельца')
    })

    // Расширенные сведения (20270405): колонка focus_details. Прежний образ (список protected из пяти колонок) её не знает: явное имя в select, фильтре и теле записи он пропускает
    // (только «*» её не раскрывает), поэтому защита повышена до -2, а migrate не применяет 20270405 без -2 в границе. Тест держит эту цепочку целиком.
    it('focus_details: пока колонка в protected, метка объявляет -2, GUARD_CAPABILITY не ниже -2, а migrate закрепляет -2 для 20270405; прежний список колонку пропускал бы', async () => {
      const mod = await import(pathToFileURL(path.join(GATEWAY_DIR, 'lib', 'dbProtectedColumns.js')).href)
      const raw = JSON.parse(fs.readFileSync(path.join(GATEWAY_DIR, 'data', 'db-protected-columns.json'), 'utf8')).tables.counterparties
      assert.ok(raw.protected.includes('focus_details'), 'focus_details — в protected')
      assert.ok(!raw.columns.includes('focus_details'), 'и не в перечне «*»')
      const names = labelOf().value.split(',').map((x) => x.trim())
      assert.ok(names.includes(GUARD_2), `метка объявляет ${GUARD_2}: ${names}`)
      assert.ok(Number(/-(\d+)$/.exec(mod.GUARD_CAPABILITY)?.[1] ?? 1) >= 2, `GUARD_CAPABILITY (${mod.GUARD_CAPABILITY}) не ниже -2`)
      // Прежний список (до 20270405): колонка не закрыта — это и есть обход, ради которого имя повышено. Прежний образ имена вне перечня не проверял;
      // нынешний код проверяет, поэтому «колонку прежний образ пропускает» здесь изображается её присутствием в перечне columns.
      const old = mod.validateProtectedColumns({ tables: { counterparties: { protected: FOCUS_COLUMNS_V1, columns: [...raw.columns, 'focus_details'] } } })
      const rawQuery = 'select=id,focus_details&focus_details=not.is.null'
      const asOld = mod.guardQuery(old, { kind: 'table', name: 'counterparties', method: 'GET', rawQuery })
      assert.deepEqual(asOld, { rawQuery }, 'прежний образ пропускает чтение и фильтр по focus_details')
      assert.equal(mod.guardBody(old, { kind: 'table', name: 'counterparties', method: 'PATCH', body: Buffer.from('{"focus_details":{}}'), contentType: 'application/json' }), null, 'и запись')
      const asNew = mod.guardQuery(mod.loadProtectedColumns(), { kind: 'table', name: 'counterparties', method: 'GET', rawQuery })
      assert.ok(asNew.denied, 'нынешний список колонку закрывает')
      // migrate: вторая пара «миграция → имя» в scripts/deploy-server.sh — литералы, как и первая.
      const server = fs.readFileSync(path.join(ROOT, 'scripts', 'deploy-server.sh'), 'utf8')
      const migration = /^GUARDED_MIGRATION_2=(\S+)$/m.exec(server)?.[1]
      const capability = /^GUARDED_CAPABILITY_2=(\S+)$/m.exec(server)?.[1]
      assert.equal(capability, GUARD_2, 'для 20270405 migrate требует -2')
      assert.ok(migration && fs.existsSync(path.join(ROOT, 'migration', 'yandex', `${migration}.sql`)), `GUARDED_MIGRATION_2 (${migration}) — существующая миграция`)
      assert.match(fs.readFileSync(path.join(ROOT, 'migration', 'yandex', `${migration}.sql`), 'utf8'), /ADD COLUMN IF NOT EXISTS focus_details\b/, 'именно она добавляет focus_details')
      assert.ok(names.includes(capability), 'метка образа объявляет имя, которое закрепляет migrate')
    })

    it('пока метка объявляет counterparty-focus-guard (-2), шлюз /api/db закрывает у counterparties все пять (шесть) колонок и подключён к маршрутам', async () => {
      const columns = declaredColumns()
      if (columns.length === 0) return // возможность не объявлена — подкреплять нечем
      const dataFile = path.join(GATEWAY_DIR, 'data', 'db-protected-columns.json')
      const listed = JSON.parse(fs.readFileSync(dataFile, 'utf8')).tables?.counterparties?.protected ?? []
      assert.deepEqual(columns.filter((c) => !listed.includes(c)), [], 'в db-protected-columns.json у counterparties не закрыты колонки Фокуса, а образ объявляет защиту')
      // Загруженная конфигурация и разбор запроса: колонка в select и в теле записи закрыта, «*» не раскрывается в неё.
      const mod = await import(pathToFileURL(path.join(GATEWAY_DIR, 'lib', 'dbProtectedColumns.js')).href)
      const cfg = mod.loadProtectedColumns()
      const table = cfg.tables.get('counterparties')
      assert.ok(table, 'таблица counterparties в загруженной конфигурации')
      for (const column of columns) {
        assert.ok(table.protected.has(column) && !table.columns.includes(column), `${column}: защищена и не входит в перечень «*»`)
        const q = mod.guardQuery(cfg, { kind: 'table', name: 'counterparties', method: 'GET', rawQuery: `select=id,${column}` })
        assert.ok(q.denied || q.error, `${column}: запрос с колонкой в select закрыт`)
        const body = mod.guardBody(cfg, { kind: 'table', name: 'counterparties', method: 'POST', body: Buffer.from(JSON.stringify({ [column]: 1 })), contentType: 'application/json' })
        assert.ok(body, `${column}: запись колонки закрыта`)
      }
      const star = mod.guardQuery(cfg, { kind: 'table', name: 'counterparties', method: 'GET', rawQuery: 'select=*' })
      for (const column of columns) assert.ok(!new URLSearchParams(star.rawQuery).get('select').split(',').includes(column), `«*» не раскрывается в ${column}`)
      // Маршрут действительно вызывает охрану (по импорту и вызовам, без комментариев).
      const gateway = fs.readFileSync(path.join(GATEWAY_DIR, 'routes', 'dbGateway.js'), 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n')
      assert.match(gateway, /import\s*\{[^}]*\bguardQuery\b[^}]*\}\s*from\s*'\.\.\/lib\/dbProtectedColumns\.js'/, 'dbGateway.js импортирует guardQuery')
      assert.match(gateway, /import\s*\{[^}]*\bguardBody\b[^}]*\}\s*from\s*'\.\.\/lib\/dbProtectedColumns\.js'/, 'dbGateway.js импортирует guardBody')
      assert.match(gateway, /\bPROTECTED_COLUMNS\s*=\s*loadProtectedColumns\(\)/, 'список загружается при старте')
      assert.match(gateway, /\bconst\s+guard\s*=\s*guardQuery\(\s*protectedColumns\s*,/, 'запросы проходят guardQuery')
      assert.match(gateway, /\bconst\s+bodyProblem\s*=\s*guardBody\(\s*protectedColumns\s*,/, 'тела записи проходят guardBody')
    })
  })

  // Поведение, а не текст: настоящий шлюз (Fastify, настоящие allow.json, карта разделов и список защищённых колонок) перед поддельным PostgREST,
  // который честно режет ответ по select. Метка, объявляющая защиту, обязана означать: пять колонок наружу не выходят ни у администратора, ни у сотрудника.
  describe('поведение шлюза за меткой возможности', () => {
    const SERVER_DIR = path.join(ROOT, 'server', 'osp-api')
    const depsMissing = ['fastify', 'jose'].some((m) => !fs.existsSync(path.join(SERVER_DIR, 'node_modules', m)))
    const FULL_COUNTERPARTY = {
      id: 'c0000000-0000-4000-8000-000000000001', name: 'Вымышленный подрядчик', inn: '7700000001', kpp: null, legal_address: null, actual_address: null,
      created_at: null, updated_at: null, website: null, work_type: null, status: 'active', notes: null, department: null, deleted_at: null,
      vat_rate: null, vat_exempt: false, registered_via: null, registered_at: null, counterparty_number: 1,
      focus_data: { company: { status: 'active' } }, focus_report_date: '2026-12-01', focus_imported_at: '2026-12-02T00:00:00+03:00', ogrn: '1111', full_name: 'ООО «Полное имя»',
      focus_details: { version: 1, reportDate: '2026-12-01', contacts: { phones: ['+70000000001'] } },
    }
    // Ответ PostgREST по select: «*» — все колонки таблицы, имя — колонка, «связь(…)» — вложенная строка; остальное (псевдонимы, подсказки) — не нужно.
    const project = (scalars, embeds, select) => {
      const items = []
      let depth = 0
      let cur = ''
      for (const ch of select.replace(/\s+/g, '')) {
        if (ch === '(') depth += 1
        if (ch === ')') depth -= 1
        if (ch === ',' && depth === 0) { items.push(cur); cur = ''; continue }
        cur += ch
      }
      if (cur) items.push(cur)
      const out = {}
      for (const item of items) {
        const nested = /^(?:\.\.\.)?(?:(\w+):)?(\w+)(?:![\w!]+)?\((.*)\)$/.exec(item)
        if (item === '*') Object.assign(out, scalars)
        else if (nested) { if (embeds[nested[2]]) out[nested[1] || nested[2]] = project(embeds[nested[2]], {}, nested[3]) }
        else if (item in scalars) out[item] = scalars[item]
      }
      return out
    }
    const WORLD = {
      counterparties: { scalars: FULL_COUNTERPARTY, embeds: {} },
      tenders: { scalars: { id: 'a0000000-0000-4000-8000-000000000001', work_description: 'Вымышленная работа' }, embeds: { counterparties: FULL_COUNTERPARTY } },
    }
    const U = { admin: '11111111-1111-4111-8111-111111111111', employee: '22222222-2222-4222-8222-222222222222' }
    const ROWS = {
      [U.admin]: { role: 'admin', is_approved: true, perms: {} },
      [U.employee]: { role: 'viewer', is_approved: true, perms: { counterparties: [true, true], tenders: [true, false] } },
    }
    let app
    let seen
    const call = (who, method, url, { body, headers = {} } = {}) => app.inject({
      method, url, payload: body === undefined ? undefined : JSON.stringify(body),
      headers: { 'x-test-user': U[who], ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    })
    const urlOf = (r) => decodeURIComponent(r.url)

    before(async () => {
      if (depsMissing) return
      const { default: Fastify } = await import(pathToFileURL(path.join(SERVER_DIR, 'node_modules', 'fastify', 'fastify.js')).href)
      const { registerDbGateway } = await import(pathToFileURL(path.join(GATEWAY_DIR, 'routes', 'dbGateway.js')).href)
      const { rightsFromRow } = await import(pathToFileURL(path.join(GATEWAY_DIR, 'lib', 'sectionRights.js')).href)
      seen = []
      app = Fastify({ logger: false })
      // Настоящие списки и карта, свои — только вход, права по пользователю и PostgREST: ни protectedColumns, ни allow, ни sectionMap не подменяются.
      registerDbGateway(app, {
        config: { dbGateway: { upstream: 'http://postgrest.invalid' }, auth: {} }, gatewayOn: true,
        allow: JSON.parse(fs.readFileSync(path.join(GATEWAY_DIR, 'data', 'allow.json'), 'utf8')), mint: async () => 'internal-token',
        sectionRights: { get: async (id) => rightsFromRow(ROWS[id] || null) },
        principal: { resolve: async (request) => (request.headers['x-test-user'] ? { kind: 'user', user: { id: request.headers['x-test-user'], email: '' }, roleRow: {} } : { kind: 'anon' }) },
        fetch: async (url, init = {}) => {
          const u = new URL(url)
          seen.push({ method: init.method, url: `${u.pathname}${u.search}` })
          const world = WORLD[u.pathname.slice(1)]
          const select = u.searchParams.get('select') ?? '*'
          const rows = world ? [project(world.scalars, world.embeds, select)] : []
          return new Response(JSON.stringify(rows), { status: 200, headers: { 'content-type': 'application/json' } })
        },
      })
      await app.ready()
    })
    after(async () => {
      app?.server.closeAllConnections()
      await app?.close()
    })

    it('select=*, запрос без select и вложенное counterparties(*): ответ — без колонок Фокуса (пяти, с -2 — шести), у администратора и у сотрудника', { skip: depsMissing ? 'нет зависимостей: npm ci --prefix server/osp-api' : false }, async () => {
      const hidden = declaredColumns()
      if (hidden.length === 0) return // возможность не объявлена — подкреплять нечем
      for (const who of ['admin', 'employee']) {
        for (const [url, pick] of [
          ['/api/db/counterparties?select=*', (rows) => rows[0]],
          ['/api/db/counterparties', (rows) => rows[0]],
          ['/api/db/counterparties?select=*&order=name.asc&order=id.asc&limit=1000&offset=0', (rows) => rows[0]],
          ['/api/db/tenders?select=*,counterparties(*)', (rows) => rows[0].counterparties],
          ['/api/db/tenders?select=id,winner:counterparties!winner_counterparty_id(*)', (rows) => rows[0].winner],
        ]) {
          seen.length = 0
          const res = await call(who, 'GET', url)
          assert.equal(res.statusCode, 200, `${who}: ${url} → ${res.body}`)
          const row = pick(res.json())
          assert.ok(row && row.id, `${who}: ${url}: строка контрагента есть`)
          assert.deepEqual(hidden.filter((c) => c in row), [], `${who}: ${url}: в ответе нет колонок Фокуса`)
          assert.equal(row.name, 'Вымышленный подрядчик', 'обычные колонки на месте')
          assert.equal(seen.length, 1)
          assert.ok(hidden.every((c) => !urlOf(seen[0]).split(/[,&(=)]/).includes(c)), `${who}: ${url}: в PostgREST ушёл перечень без колонок Фокуса (${urlOf(seen[0])})`)
        }
      }
    })

    it('колонка в select, фильтре, порядке (в том числе по связи под псевдонимом) и в теле записи — отказ до PostgREST; ответ записи — без колонок', { skip: depsMissing ? 'нет зависимостей: npm ci --prefix server/osp-api' : false }, async () => {
      const hidden = declaredColumns()
      if (hidden.length === 0) return
      seen.length = 0
      for (const who of ['admin', 'employee']) {
        for (const column of hidden) {
          for (const url of [
            `/api/db/counterparties?select=id,${column}`, `/api/db/counterparties?select=id&${column}=not.is.null`, `/api/db/counterparties?select=id&order=${column}.desc`,
            `/api/db/tenders?select=id,counterparties(${column})`,
            `/api/db/tenders?select=id,winner:counterparties!winner_counterparty_id!inner(id)&counterparties.${column}=eq.1111`,
            `/api/db/tenders?select=id,winner:counterparties!winner_counterparty_id!inner(id)&%22counterparties%22.${column}=eq.1111`,
            `/api/db/tenders?select=id,winner:counterparties!winner_counterparty_id!inner(id)&counterparties%20.or=(${column}.eq.1111)`,
            `/api/db/tenders?select=id,counterparties(id)&counterparties.order=${column}.desc`,
          ]) {
            const res = await call(who, 'GET', url)
            assert.equal(res.statusCode, 403, `${who}: ${url} → ${res.statusCode} ${res.body.slice(0, 120)}`)
          }
          for (const [method, url] of [['POST', '/api/db/counterparties'], ['PATCH', '/api/db/counterparties?id=eq.c0000000-0000-4000-8000-000000000001']]) {
            for (const body of [{ name: 'Вымышленный', [column]: 'x' }, [{ name: 'А' }, { name: 'Б', [column]: null }]]) {
              const res = await call(who, method, url, { body })
              assert.equal(res.statusCode, 403, `${who}: ${method} с ключом ${column}`)
            }
          }
        }
      }
      assert.equal(seen.length, 0, 'ни один запрос с колонкой Фокуса до PostgREST не дошёл')
      // Обычная запись проходит, а её ответ с представлением — перечень без колонок Фокуса.
      const res = await call('employee', 'PATCH', '/api/db/counterparties?id=eq.c0000000-0000-4000-8000-000000000001', { body: { notes: 'правка' }, headers: { prefer: 'return=representation' } })
      assert.equal(res.statusCode, 200, res.body)
      assert.deepEqual(hidden.filter((c) => c in res.json()[0]), [])
      assert.equal(seen.length, 1)
    })

    // app.inject отрезает «#…» ещё до службы, поэтому здесь настоящий сокет: адрес приходит в шлюз байт в байт, а подделка PostgREST разбирает
    // то, что он переслал, тем же new URL, что и настоящая отправка.
    it('за именем -3: «#», «\\», or / and, байт NUL, функция от строки и пустой элемент select не отдают колонки Фокуса — отказ до PostgREST', { skip: depsMissing ? 'нет зависимостей: npm ci --prefix server/osp-api' : false }, async () => {
      const { GUARD_CAPABILITY } = await import(pathToFileURL(path.join(GATEWAY_DIR, 'lib', 'dbProtectedColumns.js')).href)
      assert.ok(Number(/-(\d+)$/.exec(GUARD_CAPABILITY)?.[1] ?? 1) >= 3, `GUARD_CAPABILITY (${GUARD_CAPABILITY}) не ниже -3`)
      assert.ok(labelOf().value.split(',').map((x) => x.trim()).includes(GUARD_3), `метка объявляет ${GUARD_3}`)
      await app.listen({ port: 0, host: '127.0.0.1' })
      const get = (who, target) => new Promise((resolve, reject) => {
        const socket = net.connect(app.server.address().port, '127.0.0.1', () => {
          socket.write(`GET ${target} HTTP/1.1\r\nhost: x\r\nx-test-user: ${U[who]}\r\nconnection: close\r\n\r\n`)
        })
        let data = ''
        socket.setEncoding('utf8')
        socket.on('data', (c) => { data += c })
        socket.on('error', reject)
        socket.on('close', () => resolve({ status: Number(data.split(' ')[1]), body: data.slice(data.indexOf('\r\n\r\n') + 4) }))
      })
      const q = (text) => encodeURIComponent(text)
      for (const who of ['admin', 'employee']) {
        for (const [target, status] of [
          ['/api/db/counterparties?order=name#&select=id', 400],
          ['/api/db/counterparties?id=neq.00000000-0000-4000-8000-000000000000#&select=id', 400],
          [`/api/db/counterparties?select=id&order=${q('"og\\rn".desc')}`, 400],
          [`/api/db/counterparties?select=id&or=${q('(name.eq.a",ogrn.eq.1,name.eq.b")')}`, 403],
          [`/api/db/counterparties?select=id&or=${q('(and (name.eq.x,ogrn.eq.1))')}`, 403],
          // NUL: PostgREST обрезает на нём имя, и «ogrn%00zz» уходит в базу как ogrn.
          [`/api/db/counterparties?select=id&or=${q('(name.eq.a","ogrn\u0000".eq.222,name.eq.b")')}`, 400],
          ['/api/db/counterparties?select=id&%22ogrn%00zz%22.like.1*=1', 400],
          ['/api/db/counterparties?select=id&%22ogrn%00zz%22=like.1*', 400],
          ['/api/db/counterparties?select=id&%22focus_data%00%22->>x=eq.7', 400],
          ['/api/db/tenders?select=id,counterparties(id)&counterparties.or=(%22ogrn%00%22.eq.222)', 400],
          // Неизвестное имя PostgreSQL читает как функцию от строки: вся строка вместе с защищёнными колонками.
          ['/api/db/counterparties?select=id,to_jsonb', 403],
          ['/api/db/counterparties?select=id,row_to_json', 403],
          ['/api/db/counterparties?select=id&to_jsonb->>ogrn=like.1*', 403],
          ['/api/db/tenders?select=id,w:counterparties(id,record_out)', 403],
          // Неразобранный первый элемент select: PostgREST берёт пустой список и отдаёт все колонки.
          ['/api/db/counterparties?select=,id', 400],
          ['/api/db/counterparties?select=,id&limit=1', 400],
          ['/api/db/counterparties?select=.,id', 400],
          ['/api/db/tenders?select=,winner:counterparties(id)', 400],
        ]) {
          seen.length = 0
          const res = await get(who, target)
          const leaked = FOCUS_COLUMNS.filter((c) => res.body.includes(`"${c}"`))
          assert.deepEqual(leaked, [], `${who}: ${target}: в ответе колонки ${leaked}`)
          assert.equal(res.status, status, `${who}: ${target} → ${res.status} ${res.body.slice(0, 200)}`)
          assert.equal(seen.length, 0, `${who}: ${target}: до PostgREST не дошло`)
        }
      }
    })
  })

  // Самопроверка: если из deploy.sh убрать проверку, соответствующий сценарий фиксирует нарушение границы — значит, тесты выше её действительно держат.
  describe('самопроверка: без проверки граница нарушается', () => {
    const swap = (text, from, to) => {
      assert.ok(text.includes(from), `в deploy.sh нет фрагмента для вырезания: ${from}`)
      return text.replace(from, () => to)
    }
    const MUTANTS = [
      { name: 'floor_gap всегда «выпуск подходит»', edit: (t) => swap(t, 'floor_gap() {\n', 'floor_gap() { FLOOR_WHY=""; return 0\n'),
        violated: ['install', 'rollback', 'autoReturn', 'apiRestart', 'postgrestRestart', 'status', 'cli', 'readOnce', 'previous'] },
      { name: 'в switch_to нет проверки цели (install и rollback)', edit: (t) => swap(t, '  require_floor "$target" || return 1\n', ''),
        violated: ['install', 'rollback'] },
      { name: 'автоматический возврат запускает прежний выпуск без проверки', edit: (t) => swap(t, '    if floor_gap "$before"; then\n      point current "$before"', '    if true; then\n      point current "$before"'),
        violated: ['autoReturn', 'readOnce'] },
      { name: 'в api-restart нет проверки', edit: (t) => swap(t, '    require_floor "$cur" || exit 1\n    web_token_ready "$cur" || exit 1', '    web_token_ready "$cur" || exit 1'),
        violated: ['apiRestart'] },
      { name: 'в postgrest-restart нет проверки', edit: (t) => swap(t, '    require_floor "$cur" || exit 1\n    save_service_logs "$cur" osp-postgrest', '    save_service_logs "$cur" osp-postgrest'),
        violated: ['postgrestRestart'] },
      { name: 'status ждёт готовности несовместимого выпуска', edit: (t) => swap(t, '    if ! floor_gap "$cur"; then\n      echo "ВНИМАНИЕ', '    if false; then\n      echo "ВНИМАНИЕ'),
        violated: ['status'] },
      { name: 'в разовых командах нет проверки', edit: (t) => swap(t, '  require_floor "$cur" || exit 1\n}\n# Граница читается сразу', '}\n# Граница читается сразу'),
        violated: ['cli'] },
      { name: 'ошибка чтения файла границы превращается в «границы нет»',
        edit: (t) => swap(swap(t, 'if [ ! -f "$FLOOR_FILE" ] || [ ! -r "$FLOOR_FILE" ]; then', 'if false; then'),
          '|| die "не удалось прочитать $FLOOR_FILE: граница не определена, выкладка остановлена"', '|| raw=""'),
        violated: ['unreadable'] },
      { name: 'previous остаётся на несовместимом выпуске', edit: (t) => swap(t, '[ "$prev" = "$target" ] || ! floor_gap "$prev"', '[ "$prev" = "$target" ] || false'),
        violated: ['previous'] },
      { name: 'граница перечитывается посреди switch_to', edit: (t) => swap(t, '  if [ "$FLOOR_LOADED" = 1 ]; then return 0; fi\n', ''),
        violated: ['readOnce'] },
    ]
    const original = () => fs.readFileSync(SCRIPT, 'utf8')

    it('настоящий deploy.sh: ни один сценарий границу не нарушает', () => {
      assert.deepEqual(Object.entries(SCENARIOS).filter(([, scenario]) => scenario(SCRIPT).violated).map(([name]) => name), [])
    })

    for (const [index, m] of MUTANTS.entries()) {
      it(`вырезано: ${m.name}`, () => {
        const text = m.edit(original())
        assert.notEqual(text, original(), 'правка применилась — иначе deploy.sh изменился, а тест остался прежним')
        const script = path.join(tmp, `mutant-${index}.sh`)
        fs.writeFileSync(script, text, { mode: 0o755 })
        const got = Object.entries(SCENARIOS).filter(([, scenario]) => scenario(script).violated).map(([name]) => name)
        assert.deepEqual(got.sort(), [...m.violated].sort())
      })
    }
  })
})
