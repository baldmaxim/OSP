// Есть ли в базе колонки номера и вида договора (loadContractNumberColumns, src/services/contractNumbering.js): «колонки нет» —
// миграции нет, любой другой неудачный ответ — «неизвестно», и признак сбоя не зависит от текста. Ответы разбирает настоящий
// клиент данных (createOwnDb → postgrest-js): подменён только fetch. Без базы и браузера, модуль собирается esbuild.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'
import { createOwnDb } from '../../src/api/ownDb.js'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const DB_KEY = '__numberColumnsDb'

let svc
let answer
const consoleError = console.error
before(async () => {
  const fakeApi = {
    name: 'fake-api',
    setup(build) {
      build.onResolve({ filter: /^\.\.\/api$/ }, () => ({ path: 'fake-api', namespace: 'fake-api' }))
      build.onLoad({ filter: /.*/, namespace: 'fake-api' }, () => ({
        contents: `export const db = { from: (...a) => globalThis.${DB_KEY}.from(...a) }`,
        loader: 'js',
      }))
    },
  }
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'osp-number-columns-')), 'contractNumbering.mjs')
  await esbuild.build({
    entryPoints: [path.join(REPO, 'src', 'services', 'contractNumbering.js')],
    bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent', absWorkingDir: REPO,
    plugins: [fakeApi],
  })
  svc = await import(pathToFileURL(out).href)
  globalThis[DB_KEY] = createOwnDb({ baseUrl: 'http://stand.test/api/db', getToken: async () => null, fetchImpl: async (input) => answer(String(input)) })
  console.error = () => {}
})
after(() => { console.error = consoleError; delete globalThis[DB_KEY] })

const reply = (status, body) => () => new Response(body, { status })
const json = (status, body) => reply(status, JSON.stringify(body))
const load = (next) => { answer = next; return svc.loadContractNumberColumns() }

describe('Колонки номера и вида договора: ответы базы', () => {
  it('колонки есть — удачный ответ, и пустым списком', async () => {
    assert.deepEqual(await load(json(200, [])), { numberAuto: true, kinds: true })
    assert.deepEqual(await load(json(200, [{ number_source: null }])), { numberAuto: true, kinds: true })
  })

  it('колонки нет — миграции нет, и по отдельности', async () => {
    const missing = json(400, { code: '42703', message: 'column contracts.number_source does not exist' })
    assert.deepEqual(await load(missing), { numberAuto: false, kinds: false })
    assert.deepEqual(await load((url) => (url.includes('contract_kind') ? missing() : json(200, [])())), { numberAuto: true, kinds: false })
  })

  for (const [what, next, text] of [
    ['отказ базы с сообщением', json(403, { code: '42501', message: 'permission denied for table contracts' }), 'permission denied for table contracts'],
    ['база недоступна: { error, code } без message', json(503, { error: 'Сервис временно недоступен, повторите через минуту', code: 'DB_UNAVAILABLE' }),
      'Сервис временно недоступен, повторите через минуту'],
    ['общий обработчик службы: { error }', json(500, { error: 'Internal error' }), 'Internal error'],
    ['пустой объект', json(500, {}), 'нет ответа сервера'],
    ['502 с пустым телом', reply(502, ''), 'нет ответа сервера'],
    ['502 со страницей прокси', reply(502, '<html>\r\n<head><title>502 Bad Gateway</title></head>\r\n<body></body>\r\n</html>'), 'нет ответа сервера'],
    ['404 с пустым телом — клиент не даёт ошибки', reply(404, ''), 'нет ответа сервера'],
    ['200 с пустым телом', reply(200, ''), 'нет ответа сервера'],
  ]) {
    it(`${what} — неизвестно`, async () => {
      assert.deepEqual(await load(next), { failed: true, text })
    })
  }

  it('сети нет — неизвестно, с текстом клиента', async () => {
    const got = await load(() => { throw new TypeError('Failed to fetch') })
    assert.equal(got.failed, true)
    assert.match(got.text, /Failed to fetch/)
  })
})
