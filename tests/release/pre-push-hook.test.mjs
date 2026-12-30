// Хук pre-push: журнал упавшего прогона остаётся на диске, пропуски с причинами видны в итоге.
// Настоящие наборы не запускаются: временный репозиторий, поддельный npm и крошечные тесты вместо них —
// вывод у них настоящий, от `node --test`.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const HOOK = 'scripts/git-hooks/pre-push'
const skip = process.platform === 'win32' ? 'хуку нужен bash' : false

const PASS = "import test from 'node:test'\ntest('проходит', () => {})\n"
const SKIPS = `import test, { describe, it } from 'node:test'
describe('набор на базе', { skip: 'нет PostgreSQL # 17' }, () => { it('не идёт', () => {}) })
test('проверка в браузере', (t) => t.skip('нет Chromium'))
test('без причины', { skip: true }, () => {})
test('проходит', () => { console.log('ok 9 - строка из вывода теста # SKIP не пропуск') })
`

describe('pre-push: журналы и пропуски', { skip }, () => {
  let dir
  let repo
  let env

  const write = (file, text, mode) => {
    const full = path.join(dir, file)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, text, { mode })
  }
  const fakeTests = (api, signal) => {
    write('repo/api.test.mjs', api)
    write('repo/tests/db/signal-migration.test.mjs', signal)
  }
  const run = (extra = {}) => spawnSync('bash', [HOOK], { cwd: repo, env: { ...env, ...extra }, encoding: 'utf8' })
  const logOf = (out) => /полный журнал: (.+)$/m.exec(out)?.[1]
  const leftovers = () => fs.readdirSync(env.TMPDIR).filter((f) => f.startsWith('osp-pre-push'))

  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-'))
    repo = path.join(dir, 'repo')
    for (const file of [HOOK, 'scripts/test-skips.mjs']) {
      if (fs.existsSync(path.join(ROOT, file))) write(`repo/${file}`, fs.readFileSync(path.join(ROOT, file), 'utf8'))
    }
    write('repo/server/osp-api/node_modules/fastify/package.json', '{}')
    write('bin/npm', `#!/usr/bin/env bash
[ "\${*: -1}" = test:api ] || exit 0
if [ -n "\${FAKE_API_FAIL:-}" ]; then eval "$FAKE_API_FAIL"; exit 1; fi
exec node --test api.test.mjs
`, 0o755)
    // Длинный TMPDIR: хук обязан работать и с ним.
    const tmp = path.join(dir, 'очень-длинный-временный-каталог-'.repeat(3))
    fs.mkdirSync(tmp)
    env = { ...process.env, TMPDIR: tmp, PATH: `${path.join(dir, 'bin')}${path.delimiter}${process.env.PATH}` }
    // Иначе вложенный `node --test` отчитывается родительскому прогону, а git смотрит в чужой репозиторий.
    for (const key of Object.keys(env)) if (key === 'NODE_TEST_CONTEXT' || key.startsWith('GIT_')) delete env[key]
    assert.equal(spawnSync('git', ['init', '-q'], { cwd: repo, env }).status, 0)
  })
  after(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('хук в git исполняемый: иначе после hooks:install git на Linux его молча пропускает', () => {
    const r = spawnSync('git', ['ls-files', '-s', HOOK], { cwd: ROOT, encoding: 'utf8' })
    assert.match(r.stdout, /^100755 /)
  })

  it('всё прошло без пропусков: «всё зелёное», журналы убраны', () => {
    fakeTests(PASS, PASS)
    const r = run()
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /pre-push: всё зелёное/)
    assert.doesNotMatch(r.stderr, /пропущен/)
    assert.deepEqual(leftovers(), [])
  })

  it('пропуски обоих прогонов видны с названиями и причинами, код выхода — 0', () => {
    fakeTests(SKIPS, "import { describe, it } from 'node:test'\ndescribe('миграция на слепке', { skip: 'нужны Docker, psql' }, () => { it('x', () => {}) })\n")
    const r = run()
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stderr, /test:api:\n {2}нет PostgreSQL # 17:\n {4}- набор на базе\n/)
    assert.match(r.stderr, /нет Chromium:\n {4}- проверка в браузере/)
    assert.match(r.stderr, /причина не указана:\n {4}- без причины/)
    assert.doesNotMatch(r.stderr, /не пропуск/)
    // Пропущенный набор целиком счётчик «skipped» не считает — увидеть его можно только по строкам.
    assert.match(r.stderr, /signal-migration:\n {2}нужны Docker, psql:\n {4}- миграция на слепке/)
    assert.match(r.stderr, /миграция НЕ проверена/)
    assert.doesNotMatch(r.stdout, /всё зелёное/)
    assert.deepEqual(leftovers(), [])
  })

  for (const [title, api, signal, message, inLog] of [
    ['test:api', "import test from 'node:test'\ntest('ломается', () => { throw new Error('МЕТКА-API') })\n", PASS,
      /тесты своего API не прошли/, /МЕТКА-API/],
    ['signal-migration', PASS, "import test from 'node:test'\ntest('ломается', () => { throw new Error('МЕТКА-SIGNAL') })\n",
      /миграция сверки с SIGNAL не прошла/, /МЕТКА-SIGNAL/],
  ]) {
    it(`упал ${title}: код 1, журнал остался целиком, путь напечатан`, () => {
      fakeTests(api, signal)
      const r = run()
      assert.equal(r.status, 1, r.stdout + r.stderr)
      assert.match(r.stderr, message)
      const log = logOf(r.stderr)
      assert.ok(log && log.startsWith(env.TMPDIR), r.stderr)
      const text = fs.readFileSync(log, 'utf8')
      assert.match(text, inLog)
      assert.match(text, /# fail 1/)
      fs.rmSync(path.dirname(log), { recursive: true })
    })
  }

  for (const [title, command] of [
    ['в журнале нет ни одной знакомой строки', 'echo boom'],
    ['знакомых строк больше, чем помещается в выжимку', 'seq -f "Error %g" 1 100000'],
  ]) {
    it(`${title}: путь всё равно напечатан`, () => {
      const r = run({ FAKE_API_FAIL: command })
      assert.equal(r.status, 1, r.stderr)
      const log = logOf(r.stderr)
      assert.ok(log && fs.statSync(log).size > 0, r.stderr.slice(-500))
      fs.rmSync(path.dirname(log), { recursive: true })
    })
  }

  // С Node 23 вывод без терминала — spec, а не tap.
  it('пропуски разбираются и в выводе spec', () => {
    fakeTests(SKIPS, PASS)
    const out = spawnSync('node', ['--test', '--test-reporter=spec', 'api.test.mjs'], { cwd: repo, env, encoding: 'utf8' })
    write('spec.log', out.stdout)
    const r = spawnSync('node', ['scripts/test-skips.mjs', path.join(dir, 'spec.log')], { cwd: repo, env, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /нет PostgreSQL # 17:\n {4}- набор на базе\n/)
    assert.match(r.stdout, /нет Chromium:\n {4}- проверка в браузере/)
    assert.match(r.stdout, /причина не указана:\n {4}- без причины/)
  })

  it('два хука разом: у каждого свой журнал', async () => {
    const one = (mark) => new Promise((resolve) => {
      const child = spawn('bash', [HOOK], { cwd: repo, env: { ...env, FAKE_API_FAIL: `echo ${mark}; sleep 1` } })
      let err = ''
      child.stderr.on('data', (chunk) => { err += chunk })
      child.on('close', () => resolve(logOf(err)))
    })
    const [first, second] = await Promise.all([one('ПЕРВЫЙ'), one('ВТОРОЙ')])
    assert.notEqual(first, second)
    assert.equal(fs.readFileSync(first, 'utf8'), 'ПЕРВЫЙ\n')
    assert.equal(fs.readFileSync(second, 'utf8'), 'ВТОРОЙ\n')
  })
})
