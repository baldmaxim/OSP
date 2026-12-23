// Запуск разбора «Контур.Фокус» в дочернем процессе (server/osp-api/src/lib/focus/child.js): результат, пределы,
// таймаут, падение, нехватка памяти, окружение без переменных родителя, ответ только после закрытия процесса.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseFocusWorkbook } from '../../server/osp-api/src/lib/focus/parse.js'
import { runFocusParseChild } from '../../server/osp-api/src/lib/focus/child.js'
import { FOCUS_PARSE_LIMITS } from '../../server/osp-api/src/lib/focus/limits.js'
import { INN_A, INN_B, COMPANY_INN, companyFields, focusBook, focusCompanyBook, num, text, buildZip } from './lib/focus-xlsx-builder.mjs'

const fixture = (name) => fileURLToPath(new URL(`./lib/focus-child/${name}.mjs`, import.meta.url))
const book = (rows) => focusBook(rows ?? [
  { B: text(INN_A), A: text('Ромашка'), F: text('Действует'), Z: num('327500'), BD: text('Активность в течение года\nОтметка') },
  { B: text(INN_B), F: text('Ликвидирована'), AC: text('1250,40') },
])
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }

let dir
before(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-child-')) })
after(() => { fs.rmSync(dir, { recursive: true, force: true }) })
const pidFile = (name) => path.join(dir, `${name}.pid`)
const readPid = (name) => Number(fs.readFileSync(pidFile(name), 'utf8'))
const waitFor = async (check, ms = 5000) => {
  const end = Date.now() + ms
  while (Date.now() < end) { const v = check(); if (v) return v; await new Promise((r) => setTimeout(r, 20)) }
  throw new Error('не дождались')
}
const readPidWhenReady = (name) => waitFor(() => (fs.existsSync(pidFile(name)) && fs.readFileSync(pidFile(name), 'utf8') ? readPid(name) : null))

describe('настоящий дочерний процесс разбора', () => {
  it('результат совпадает с разбором в текущем процессе', async () => {
    const buf = book()
    const inProcess = await parseFocusWorkbook(buf)
    const viaChild = await runFocusParseChild(buf)
    assert.equal(viaChild.ok, true)
    assert.deepEqual(viaChild, inProcess)
    assert.equal(viaChild.rows[0].values.finance.balance, '327500000')
    assert.equal(viaChild.rows[1].values.enforcement.amount, '1250.40')
  })
  it('детальная выгрузка: kind и details доходят из дочернего процесса, дата отчёта — аргументом; результат совпадает с разбором в текущем процессе', async () => {
    const buf = focusCompanyBook()
    const inProcess = await parseFocusWorkbook(buf, { reportDate: '2026-12-22' })
    const viaChild = await runFocusParseChild(buf, { reportDate: '2026-12-22' })
    assert.equal(viaChild.ok, true, JSON.stringify(viaChild))
    assert.equal(viaChild.kind, 'company')
    assert.deepEqual(viaChild, inProcess)
    assert.equal(viaChild.rows.length, 1)
    assert.equal(viaChild.rows[0].inn, COMPANY_INN)
    assert.equal(viaChild.rows[0].details.version, 2)
    assert.equal(viaChild.rows[0].present.length, 16, 'поля стандартного блока, что есть в файле, доходят из дочернего процесса')
    assert.ok((await runFocusParseChild(book())).rows[0].present.includes('finance.balance'))
    assert.deepEqual(viaChild.rows[0].values.arbitration.defendant, { count: 2, amount: '2800000.5' })
    // другая дата отчёта — другое окно арбитража: аргумент действительно доходит до процесса разбора
    const earlier = await runFocusParseChild(buf, { reportDate: '2024-12-01' })
    assert.deepEqual(earlier.rows[0].values.arbitration.defendant, { count: 1, amount: '70000' })
    // без даты окно не считается
    assert.deepEqual((await runFocusParseChild(buf)).rows[0].values.arbitration.defendant, { count: null, amount: null })
  })
  it('детальная выгрузка: ошибки файла company_inn_missing и company_too_large доходят кодами; реестр от даты отчёта не меняется', async () => {
    const noInn = await runFocusParseChild(focusCompanyBook({ fields: companyFields({ set: { ИНН: null } }) }), { reportDate: '2026-12-22' })
    assert.equal(noInn.ok, false)
    assert.equal(noInn.code, 'company_inn_missing')
    const registry = book()
    assert.deepEqual(await runFocusParseChild(registry, { reportDate: '2026-12-22' }), await runFocusParseChild(registry))
    await assert.rejects(async () => runFocusParseChild(registry, { reportDate: '22.12.2026' }), /ГГГГ-ММ-ДД/)
  })
  it('детальная выгрузка с очень большими сведениями (десятки КБ) приходит целиком', async () => {
    const lines = Array.from({ length: 200 }, (_, i) => `${(i % 80) + 10}.${(i % 79) + 10} ${'ы'.repeat(300)}${i}`)
    const buf = focusCompanyBook({ fields: companyFields({ set: { 'Дополнительный вид деятельности (заявительный)': lines } }) })
    const res = await runFocusParseChild(buf, { reportDate: '2026-12-22' })
    assert.equal(res.ok, true, JSON.stringify(res).slice(0, 300))
    assert.equal(res.rows[0].details.okvedExtra.length, 200)
    assert.deepEqual(res, await parseFocusWorkbook(buf, { reportDate: '2026-12-22' }))
  })
  it('сведения, замечания и неизвестные столбцы реестра доходят из дочернего процесса', async () => {
    const buf = focusBook([{ B: text(INN_A), Z: text('abc'), M: text('Действующие:\n\nИванов И.И., ИНН 990000100102\n50%') }], { headers: { BH: 'Прочее BH' } })
    const viaChild = await runFocusParseChild(buf)
    assert.equal(viaChild.ok, true, JSON.stringify(viaChild))
    assert.deepEqual(viaChild, await parseFocusWorkbook(buf))
    assert.deepEqual(viaChild.unknownColumns, ['Прочее BH'])
    assert.deepEqual(viaChild.rows[0].warnings, [{ code: 'balance_invalid', field: 'balance', column: 'Z' }])
    assert.equal(viaChild.rows[0].details.heads[0].sharePercent, 50)
  })
  it('большой результат приходит порциями: 3000 строк', async () => {
    const rows = Array.from({ length: 3000 }, (_, i) => ({ B: text(INN_A), A: text(`Организация ${i} ${'я'.repeat(200)}`), BD: text('Отметка') }))
    const buf = book(rows)
    const res = await runFocusParseChild(buf, { limits: { resultBytes: 64 * 1024 * 1024 } })
    assert.equal(res.ok, true)
    assert.equal(res.rows.length, 3000)
    assert.equal(res.rows[2999].name, `Организация 2999 ${'я'.repeat(200)}`)
  })
  it('ошибки файла приходят кодом (со списком для header_missing)', async () => {
    assert.deepEqual(await runFocusParseChild(Buffer.from('не архив, совсем не архив, просто текст')), { ok: false, code: 'not_zip', detail: 'файл не является архивом ZIP' })
    const missing = await runFocusParseChild(focusBook([{ B: text(INN_A) }], { headers: { B: null } }))
    assert.equal(missing.code, 'header_missing')
    assert.deepEqual(missing.missing, ['inn'])
    const dup = await runFocusParseChild(focusBook([{ B: text(INN_A) }], { headers: { AZ: 'ИНН' } }))
    assert.equal(dup.code, 'header_duplicate')
    assert.deepEqual(dup.fields, ['inn'])
    assert.equal((await runFocusParseChild(buildZip([{ name: 'a.txt', data: 'x' }]))).code, 'not_xlsx')
  })
  it('пределы доходят до дочернего процесса', async () => {
    assert.equal((await runFocusParseChild(book(), { limits: { cells: 10 } })).code, 'cells_limit')
    assert.equal((await runFocusParseChild(book(), { limits: { partBytes: 500 } })).code, 'zip_limit')
  })
  it('вход больше предела отклоняется до запуска процесса', async () => {
    const res = await runFocusParseChild(book(), { limits: { fileBytes: 100 }, childFile: fixture('crash') })
    assert.equal(res.code, 'zip_limit', 'до запуска: иначе ответил бы падением crash.mjs')
  })
  it('результат больше предела — result_too_large (дочерний процесс считает и сам останавливается)', async () => {
    const rows = Array.from({ length: 200 }, () => ({ B: text(INN_A), A: text('Ромашка') }))
    const res = await runFocusParseChild(book(rows), { limits: { resultBytes: 20_000 } })
    assert.equal(res.code, 'result_too_large')
  })
})

describe('запуск: окружение, аргументы, вход, закрытие', () => {
  it('пустое окружение (без OSP_DB_URL и NODE_OPTIONS), свой потолок памяти, байты — через stdin', async () => {
    const saved = { OSP_DB_URL: process.env.OSP_DB_URL, OSP_JWT_SECRET: process.env.OSP_JWT_SECRET, NODE_OPTIONS: process.env.NODE_OPTIONS }
    process.env.OSP_DB_URL = 'postgres://секрет-родителя'
    process.env.OSP_JWT_SECRET = 'секрет-родителя'
    try {
      const input = crypto.randomBytes(300_000)
      const res = await runFocusParseChild(input, { childFile: fixture('probe'), limits: { heapMb: 96 } })
      assert.equal(res.ok, true)
      const { probe } = res
      assert.deepEqual(probe.envKeys, [], `в окружении дочернего процесса: ${probe.envKeys.join(', ')}`)
      assert.equal(probe.stdinBytes, input.length)
      assert.equal(probe.stdinSha256, crypto.createHash('sha256').update(input).digest('hex'))
      assert.deepEqual(probe.execArgv, ['--max-old-space-size=96'], 'флаги родителя не наследуются')
      assert.equal(probe.execPath, process.execPath)
      assert.equal(JSON.parse(probe.argv[0]).heapMb, 96, 'пределы — первым аргументом')
      assert.deepEqual(res.rows, [{ row: 2 }])
    } finally {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
    }
  })
  it('промис завершается только после закрытия процесса (процесса уже нет)', async () => {
    for (let i = 0; i < 5; i++) {
      const res = await runFocusParseChild(Buffer.from('x'), { childFile: fixture('probe') })
      assert.equal(res.ok, true)
      assert.equal(alive(res.probe.pid), false, 'ответ получен, но процесс ещё жив — слот withWorkbookResource освободился бы раньше памяти')
    }
  })
  it('таймаут: процесс убит, ответ — parse_timeout, после закрытия', async () => {
    const started = Date.now()
    const res = await runFocusParseChild(Buffer.from('x'), { childFile: fixture('hang'), childArgs: [pidFile('timeout')], timeoutMs: 400 })
    assert.equal(res.code, 'parse_timeout')
    assert.ok(Date.now() - started < 4000)
    assert.equal(alive(readPid('timeout')), false)
  })
  it('отмена сигналом: parse_aborted, процесс убит до ответа; уже отменённый сигнал — без запуска', async () => {
    const controller = new AbortController()
    const promise = runFocusParseChild(Buffer.from('x'), { childFile: fixture('hang'), childArgs: [pidFile('abort')], signal: controller.signal })
    const pid = await readPidWhenReady('abort')
    assert.equal(alive(pid), true)
    controller.abort()
    const res = await promise
    assert.equal(res.code, 'parse_aborted')
    assert.equal(alive(pid), false)
    const before = AbortSignal.abort()
    assert.equal((await runFocusParseChild(Buffer.from('x'), { childFile: fixture('crash'), signal: before })).code, 'parse_aborted')
  })
  it('падение без ответа — parse_crashed; stderr — коротким хвостом', async () => {
    const res = await runFocusParseChild(Buffer.from('x'), { childFile: fixture('crash') })
    assert.equal(res.code, 'parse_crashed')
    assert.match(res.detail, /\(3\)/)
    assert.ok(res.stderr.length <= 300)
    assert.equal((await runFocusParseChild(Buffer.from('x'), { childFile: fixture('silent') })).code, 'parse_crashed')
  })
  it('предел кучи V8 — parse_memory (окончательная ошибка файла, воркер не повторяет)', async () => {
    const res = await runFocusParseChild(Buffer.from('x'), { childFile: fixture('memory'), limits: { heapMb: 24 }, timeoutMs: 30_000 })
    assert.equal(res.code, 'parse_memory')
    assert.match(res.detail, /предел кучи/)
    assert.ok(res.stderr.length <= 300)
  })
  it('процесс снят внешним сигналом (SIGKILL, как OOM-killer контейнера) без признаков кучи — parse_crashed, временный сбой', async () => {
    const killed = await runFocusParseChild(Buffer.from('x'), { childFile: fixture('sigkill') })
    assert.equal(killed.code, 'parse_crashed')
    assert.match(killed.detail, /SIGKILL/)
    // Слова «heap», «out of memory», «allocation failed» в stderr сами по себе — не предел кучи V8.
    const noisy = await runFocusParseChild(Buffer.from('x'), { childFile: fixture('sigkill-noise') })
    assert.equal(noisy.code, 'parse_crashed')
  })
  it('неверный ответ и неизвестный код ошибки — parse_crashed, а не пропуск наружу', async () => {
    assert.equal((await runFocusParseChild(Buffer.from('x'), { childFile: fixture('garbage') })).code, 'parse_crashed')
    assert.equal((await runFocusParseChild(Buffer.from('x'), { childFile: fixture('fail') })).code, 'parse_crashed')
  })
  it('родитель сам снимает процесс, не соблюдающий предел результата (честные порции без конца)', async () => {
    const res = await runFocusParseChild(Buffer.from('x'), { childFile: fixture('flood'), childArgs: [pidFile('flood')], limits: { resultBytes: 50_000 }, timeoutMs: 20_000 })
    assert.equal(res.code, 'result_too_large')
    assert.equal(alive(readPid('flood')), false)
  })
  it('размер результата считает родитель: поле bytes от дочернего процесса (0, отрицательное) не учитывается', async () => {
    const res = await runFocusParseChild(Buffer.from('x'), { childFile: fixture('liar'), childArgs: [pidFile('liar')], limits: { resultBytes: 5_000_000 }, timeoutMs: 20_000 })
    assert.equal(res.code, 'result_too_large')
    assert.equal(alive(readPid('liar')), false)
  })
  it('одно слишком большое сообщение — result_too_large', async () => {
    const res = await runFocusParseChild(Buffer.from('x'), { childFile: fixture('huge-message'), childArgs: [pidFile('huge')], limits: { resultBytes: 512 * 1024 * 1024 }, timeoutMs: 20_000 })
    assert.equal(res.code, 'result_too_large')
    assert.equal(alive(readPid('huge')), false)
  })
  it('предел результата по умолчанию — 64 МиБ, куча дочернего процесса — 384 МиБ, срок — 60 с (воркер передаёт свой)', () => {
    assert.equal(FOCUS_PARSE_LIMITS.resultBytes, 64 * 1024 * 1024)
    assert.equal(FOCUS_PARSE_LIMITS.heapMb, 384)
    assert.equal(FOCUS_PARSE_LIMITS.timeMs, 60_000)
  })
  it('нет файла дочернего процесса — parse_crashed, промис завершается', async () => {
    const res = await runFocusParseChild(Buffer.from('x'), { childFile: path.join(dir, 'нет-такого.mjs') })
    assert.equal(res.code, 'parse_crashed')
  })
  it('буфер обязателен', () => {
    assert.throws(() => runFocusParseChild('строка'), TypeError)
  })
})
