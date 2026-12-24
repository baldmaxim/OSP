// Настоящий build.sh с заглушкой Docker: pull по digest сохраняет образ, но не ставит метку версии.
// Проверяем первый выпуск, повтор после такого pull и отказ при неверном локальном образе без Docker Hub.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const DIR = path.join(ROOT, 'deploy', 'docker')
const PIN = fs.readFileSync(path.join(DIR, 'postgrest.image'), 'utf8').split('\n').find((l) => l && !l.startsWith('#'))
const [REF, DIGEST] = PIN.split('@')
const PIN_REF = REF.slice(0, REF.lastIndexOf(':')) + '@' + DIGEST
const WRONG_REF = PIN_REF.replace(/sha256:.+$/, 'sha256:' + 'f'.repeat(64))
const skip = process.platform === 'win32' || spawnSync('bash', ['-c', 'command -v git sha256sum gzip flock'], { stdio: 'ignore' }).status !== 0
  ? 'нужны bash, git, sha256sum, gzip, flock' : false

const FAKE_DOCKER = `#!/usr/bin/env node
const fs = require('node:fs')
const { STATE, LOG, PIN, REF, PIN_REF, WRONG_REF } = process.env
const args = process.argv.slice(2)
const state = JSON.parse(fs.readFileSync(STATE, 'utf8'))
fs.appendFileSync(LOG, args.join(' ') + '\\n')
const fail = (msg) => { fs.writeSync(2, msg + '\\n'); process.exit(1) }
const persist = () => fs.writeFileSync(STATE, JSON.stringify(state))
const isPinned = (ref) => ref === PIN_REF || ref === PIN
const resolve = (ref) => ref === REF ? state.tag
  : isPinned(ref) ? state.digest && PIN_REF
  : state.images.includes(ref) && ref

if (args[0] === 'image' && args[1] === 'inspect') {
  const image = resolve(args[2])
  if (!image) fail('Error response from daemon: No such image: ' + args[2])
  if (args[4]?.includes('.RepoDigests')) {
    if (state.inspectFails) fail('inspect failed')
    console.log(image)
  } else {
    console.log('fake image layers and config: ' + image)
  }
} else if (args[0] === 'pull' && args[1] === '-q' && isPinned(args[2])) {
  if (state.pullFails) fail('pull failed')
  state.digest = true // По digest, без метки vX.Y.
  if (state.tagDuringPull) state.tag = state.tagDuringPull
  persist()
} else if (args[0] === 'tag' && isPinned(args[1]) && args[2] === REF) {
  if (!state.digest || state.tagFails) fail('tag failed')
  state.tag = state.wrongAfterTag ? WRONG_REF : PIN_REF
  persist()
} else if (args[0] === 'build' || (args[0] === 'buildx' && args[1] === 'build')) {
  state.images.push(args[args.indexOf('-t') + 1])
  persist()
} else if (args[0] === 'save') {
  if (!args.slice(1).every(resolve)) fail('image not found for save')
  console.log('fake image archive')
} else {
  fail('Unexpected docker command: ' + args.join(' '))
}
`

function runBuild(t, state = {}, save = false) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-build-postgrest-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const log = path.join(tmp, 'log')
  const stateFile = path.join(tmp, 'state.json')
  const webEnv = path.join(tmp, 'web-build.env')
  const out = path.join(tmp, 'out')
  fs.writeFileSync(path.join(tmp, 'docker'), FAKE_DOCKER, { mode: 0o755 })
  fs.writeFileSync(log, '')
  fs.writeFileSync(stateFile, JSON.stringify({ digest: false, tag: '', images: [], ...state }))
  fs.writeFileSync(webEnv, 'VITE_SUPABASE_URL=https://example.test\nVITE_SUPABASE_ANON_KEY=public-test-key\n')
  const res = spawnSync('bash', [path.join(DIR, 'build.sh'), '--out', out, ...(save ? [] : ['--no-save'])], {
    cwd: ROOT, encoding: 'utf8', timeout: 30000,
    env: { ...process.env, PATH: tmp + path.delimiter + process.env.PATH, LOG: log, STATE: stateFile,
      PIN, REF, PIN_REF, WRONG_REF, OSP_BUILD_DIRTY: '1', OSP_BUILDER: save ? '' : 'osp-builder', OSP_WEB_BUILD_ENV: webEnv },
  })
  return { ...res, all: res.stdout + res.stderr, out, state: JSON.parse(fs.readFileSync(stateFile, 'utf8')),
    commands: fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) }
}

const mutations = (res) => res.commands.filter((l) => /^(pull|tag|build|buildx build|save) /.test(l))
function built(res, save = false) {
  assert.equal(res.status, 0, res.all)
  const [dir] = fs.readdirSync(res.out)
  const rel = path.join(res.out, dir)
  assert.ok(fs.readFileSync(path.join(rel, 'release.env'), 'utf8').split('\n').includes('OSP_POSTGREST_IMAGE=' + REF))
  const manifest = fs.readFileSync(path.join(rel, 'MANIFEST'), 'utf8').split('\n')
  assert.ok(manifest.some((l) => l.startsWith('image ' + REF + ' ') && /^[0-9a-f]{64}$/.test(l.split(' ')[2])))
  assert.equal(fs.existsSync(path.join(rel, 'images.tar.gz')), save)
  const sums = spawnSync('sha256sum', ['-c', 'SHA256SUMS'], { cwd: rel, encoding: 'utf8' })
  assert.equal(sums.status, 0, sums.stdout + sums.stderr)
}
function refused(res, message) {
  assert.equal(res.status, 1, res.all)
  assert.match(res.all, message)
  assert.ok(!mutations(res).some((l) => /^(build|buildx build|save) /.test(l)), res.commands.join('\n'))
  assert.ok(!fs.existsSync(res.out), 'выпуск не создан')
}

describe('build.sh: закреплённый PostgREST при отсутствии метки версии', { skip }, () => {
  it('первый выпуск: pull по digest → метка → проверка → сборка', (t) => {
    const res = runBuild(t)
    built(res)
    assert.deepEqual(mutations(res).slice(0, 2), ['pull -q ' + PIN_REF, 'tag ' + PIN_REF + ' ' + REF])
    assert.equal(res.state.tag, PIN_REF)
    assert.equal(res.state.images.length, 2)
    const tagged = res.commands.indexOf('tag ' + PIN_REF + ' ' + REF)
    const verified = res.commands.findIndex((l) => l.startsWith('image inspect ' + REF + ' --format ') && l.includes('.RepoDigests'))
    const building = res.commands.findIndex((l) => l.startsWith('buildx build --builder osp-builder '))
    assert.ok(tagged < verified && verified < building, res.commands.join('\n'))
  })

  it('digest уже загружен: повторный pull не нужен, метка попадает и в архив образов', (t) => {
    const res = runBuild(t, { digest: true }, true)
    built(res, true)
    assert.deepEqual(mutations(res).filter((l) => /^(pull|tag) /.test(l)), ['tag ' + PIN_REF + ' ' + REF])
    assert.ok(mutations(res).some((l) => l.startsWith('save ') && l.endsWith(' ' + REF)))
  })

  it('метка уже у правильного образа: можно собирать без pull и tag', (t) => {
    const res = runBuild(t, { digest: true, tag: PIN_REF })
    built(res)
    assert.ok(mutations(res).every((l) => l.startsWith('buildx build ')))
  })

  it('метка занята другим образом: отказ, даже если нужный digest уже есть', (t) => {
    const res = runBuild(t, { digest: true, tag: WRONG_REF })
    refused(res, /отпечаток не совпал/)
    assert.deepEqual(mutations(res), [], 'не меняем существующую метку')
    assert.equal(res.state.tag, WRONG_REF)
  })

  it('метка появилась у другого образа во время pull: не перезаписываем', (t) => {
    const res = runBuild(t, { tagDuringPull: WRONG_REF })
    refused(res, /отпечаток не совпал/)
    assert.deepEqual(mutations(res), ['pull -q ' + PIN_REF])
    assert.equal(res.state.tag, WRONG_REF)
  })

  it('не удалось скачать закреплённый образ: понятный отказ до сборки', (t) => {
    const res = runBuild(t, { pullFails: true })
    refused(res, /не удалось загрузить закреплённый образ/)
    assert.deepEqual(mutations(res), ['pull -q ' + PIN_REF])
  })

  it('не удалось поставить метку: отказ до сборки', (t) => {
    const res = runBuild(t, { digest: true, tagFails: true })
    refused(res, /не удалось присвоить метку/)
    assert.deepEqual(mutations(res), ['tag ' + PIN_REF + ' ' + REF])
  })

  it('после присвоения метки сверка digest обязательна', (t) => {
    const res = runBuild(t, { digest: true, wrongAfterTag: true })
    refused(res, /отпечаток не совпал/)
    assert.deepEqual(mutations(res), ['tag ' + PIN_REF + ' ' + REF])
  })

  it('ошибка docker inspect не выдаётся за несовпадение digest', (t) => {
    const res = runBuild(t, { digest: true, tag: PIN_REF, inspectFails: true })
    refused(res, /не удалось проверить образ/)
    assert.deepEqual(mutations(res), [])
    assert.doesNotMatch(res.all, /отпечаток не совпал/)
  })
})
