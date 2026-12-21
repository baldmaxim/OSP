// Включение импорта «Контур.Фокус» (этап 2): флаг, граница выпуска (required-capabilities), свежая проверка барьера записи.
// Без базы и сети. Обещанное: флаг по умолчанию выключен; без закреплённой защиты колонок приём и воркер не работают; нет файла,
// он не читается или повреждён — «не закреплено»; файл перечитывается при каждом обращении; барьер со свежим чтением обходит
// секундный кэш, прежний вызов остаётся с кэшем.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createWriteBarrier } from '../../server/osp-api/src/lib/writeBarrier.js'
import { GUARD_CAPABILITY } from '../../server/osp-api/src/lib/dbProtectedColumns.js'
import { CAPABILITIES_FILE_NAME, capabilitiesFilePath, createFocusImportGate, readCapabilityFloor } from '../../server/osp-api/src/lib/focusImportGate.js'
import { loadConfig, parseFocusImport } from '../../server/osp-api/src/config.js'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'osp-focus-gate-'))
const rm = (dir) => fs.rmSync(dir, { recursive: true, force: true })

describe('барьер записи: свежая проверка', () => {
  it('файл, появившийся в пределах секундного кэша, виден только свежему чтению; прежний вызов не меняется', () => {
    const dir = tmp()
    try {
      const file = path.join(dir, 'db-readonly')
      let clock = 0
      const isReadOnly = createWriteBarrier({ file, intervalMs: 1000, now: () => clock })
      assert.equal(isReadOnly(), false)
      fs.writeFileSync(file, '')
      assert.equal(isReadOnly(), false, 'кэш: в пределах секунды прежний ответ')
      assert.equal(isReadOnly(undefined), false)
      assert.equal(isReadOnly({}), false)
      assert.equal(isReadOnly({ fresh: false }), false)
      assert.equal(isReadOnly({ fresh: 1 }), false, 'только fresh === true')
      assert.equal(isReadOnly({ fresh: true }), true, 'свежее чтение минует кэш')
      assert.equal(isReadOnly(), true, 'свежее чтение обновило кэш')
      fs.rmSync(file)
      assert.equal(isReadOnly(), true, 'кэш держится')
      assert.equal(isReadOnly({ fresh: true }), false)
      assert.equal(isReadOnly(), false)
      clock += 1001
      fs.writeFileSync(file, '')
      assert.equal(isReadOnly(), true, 'по истечении секунды обычный вызов перечитывает сам')
    } finally { rm(dir) }
  })
  it('барьера нет (файл не задан или шлюз выключен) — свежая проверка тоже «записи можно»', () => {
    assert.equal(createWriteBarrier({ file: '' })({ fresh: true }), false)
    assert.equal(createWriteBarrier({ file: '/nonexistent-dir/db-readonly', enabled: false })({ fresh: true }), false)
  })
})

describe('граница выпуска: файл required-capabilities', () => {
  it('путь: рядом с OSP_DB_READONLY_FILE; без него — явная настройка; иначе пусто', () => {
    assert.equal(CAPABILITIES_FILE_NAME, 'required-capabilities')
    assert.equal(capabilitiesFilePath({ readOnlyFile: '/var/lib/osp-api/db-readonly' }), '/var/lib/osp-api/required-capabilities')
    assert.equal(capabilitiesFilePath({ readOnlyFile: '/var/lib/osp-api/db-readonly', capabilitiesFile: '/x/y' }), '/var/lib/osp-api/required-capabilities', 'рядом с переключателем важнее явной настройки')
    assert.equal(capabilitiesFilePath({ capabilitiesFile: '/x/caps' }), '/x/caps')
    assert.equal(capabilitiesFilePath({}), '')
  })

  it('закреплено только имя защиты; все прочие состояния — «не закреплено» с причиной', () => {
    const dir = tmp()
    try {
      const file = path.join(dir, 'required-capabilities')
      const read = () => readCapabilityFloor(file)
      assert.deepEqual(read(), { ok: false, reason: 'missing' })
      fs.writeFileSync(file, '')
      assert.deepEqual(read(), { ok: false, reason: 'not_pinned' }, 'пустой файл')
      fs.writeFileSync(file, 'other-capability\n')
      assert.deepEqual(read(), { ok: false, reason: 'not_pinned' })
      fs.writeFileSync(file, `${GUARD_CAPABILITY}-x\n`)
      assert.deepEqual(read(), { ok: false, reason: 'not_pinned' }, 'префикс имени — не имя')
      fs.writeFileSync(file, `${GUARD_CAPABILITY}\n`)
      assert.deepEqual(read(), { ok: true })
      fs.writeFileSync(file, `\n  \nother\r\n${GUARD_CAPABILITY}\r\n\n`)
      assert.deepEqual(read(), { ok: true }, 'пустые строки и CRLF допустимы, как у deploy.sh')
      fs.writeFileSync(file, `${GUARD_CAPABILITY}\nне имя возможности!\n`)
      assert.deepEqual(read(), { ok: false, reason: 'corrupt' }, 'одна плохая строка портит файл, даже если нужное имя есть')
      fs.writeFileSync(file, `${GUARD_CAPABILITY}\nUPPER\n`)
      assert.deepEqual(read(), { ok: false, reason: 'corrupt' })
      fs.writeFileSync(file, 'a'.repeat(70 * 1024))
      assert.deepEqual(read(), { ok: false, reason: 'unreadable' }, 'слишком большой файл — не граница')
      fs.rmSync(file)
      fs.mkdirSync(file)
      assert.deepEqual(read(), { ok: false, reason: 'unreadable' }, 'каталог вместо файла')
      assert.deepEqual(readCapabilityFloor(''), { ok: false, reason: 'no_file_configured' })
    } finally { rm(dir) }
  })

  it('нечитаемый файл (ошибка чтения) — «не закреплено», а не «закреплено»', () => {
    const fake = (over) => ({ statSync: () => ({ isFile: () => true, size: 10 }), readFileSync: () => `${GUARD_CAPABILITY}\n`, ...over })
    assert.deepEqual(readCapabilityFloor('/x', GUARD_CAPABILITY, fake()), { ok: true })
    assert.deepEqual(readCapabilityFloor('/x', GUARD_CAPABILITY, fake({ readFileSync: () => { throw Object.assign(new Error('x'), { code: 'EACCES' }) } })), { ok: false, reason: 'unreadable' })
    assert.deepEqual(readCapabilityFloor('/x', GUARD_CAPABILITY, fake({ statSync: () => { throw Object.assign(new Error('x'), { code: 'EACCES' }) } })), { ok: false, reason: 'unreadable' })
    assert.deepEqual(readCapabilityFloor('/x', GUARD_CAPABILITY, fake({ statSync: () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }) } })), { ok: false, reason: 'missing' })
  })

  it('шлюз включения: флаг выключен — выключено при любой границе; файл читается при каждом обращении', () => {
    const dir = tmp()
    try {
      const caps = path.join(dir, 'required-capabilities')
      const off = createFocusImportGate({ enabled: false, readOnlyFile: path.join(dir, 'db-readonly') })
      fs.writeFileSync(caps, `${GUARD_CAPABILITY}\n`)
      assert.deepEqual(off.resolve(), { ok: false, reason: 'flag_off' })
      assert.equal(off.enabled, false)
      const gate = createFocusImportGate({ enabled: true, readOnlyFile: path.join(dir, 'db-readonly') })
      assert.equal(gate.file, caps)
      assert.deepEqual(gate.resolve(), { ok: true })
      fs.writeFileSync(caps, 'other\n')
      assert.deepEqual(gate.resolve(), { ok: false, reason: 'not_pinned' }, 'границу сняли — отказ сразу, без перезапуска')
      fs.rmSync(caps)
      assert.deepEqual(gate.resolve(), { ok: false, reason: 'missing' })
      assert.deepEqual(createFocusImportGate({ enabled: true }).resolve(), { ok: false, reason: 'no_file_configured' })
      assert.deepEqual(createFocusImportGate({ enabled: true, capabilitiesFile: caps }).resolve(), { ok: false, reason: 'missing' })
    } finally { rm(dir) }
  })
})

describe('настройки окружения импорта «Контур.Фокус»', () => {
  it('по умолчанию выключено; допустимы 0 и 1; включённому нужна своя база', () => {
    assert.deepEqual(parseFocusImport({}), { enabled: false, userImport: false, capabilitiesFile: '' })
    assert.deepEqual(parseFocusImport({ OSP_FOCUS_IMPORT: '0' }), { enabled: false, userImport: false, capabilitiesFile: '' })
    assert.deepEqual(parseFocusImport({ OSP_FOCUS_IMPORT: '1', OSP_DB_URL: 'postgres://u@h/d', OSP_FOCUS_CAPABILITIES_FILE: ' /x/caps ' }), { enabled: true, userImport: false, capabilitiesFile: '/x/caps' })
    assert.throws(() => parseFocusImport({ OSP_FOCUS_IMPORT: 'yes' }), /OSP_FOCUS_IMPORT: допустимы 0 или 1/)
    assert.throws(() => parseFocusImport({ OSP_FOCUS_IMPORT: '1' }), /нужен OSP_DB_URL/)
  })
  it('OSP_FOCUS_USER_IMPORT — отдельный переключатель приёма файлов сотрудников: по умолчанию выключен, 0 и 1, включённому нужна своя база, от OSP_FOCUS_IMPORT не зависит при разборе', () => {
    const env = { OSP_DB_URL: 'postgres://u@h/d' }
    assert.equal(parseFocusImport({}).userImport, false)
    assert.equal(parseFocusImport({ ...env, OSP_FOCUS_USER_IMPORT: '0' }).userImport, false)
    assert.deepEqual(parseFocusImport({ ...env, OSP_FOCUS_USER_IMPORT: '1' }), { enabled: false, userImport: true, capabilitiesFile: '' })
    assert.deepEqual(parseFocusImport({ ...env, OSP_FOCUS_IMPORT: '1', OSP_FOCUS_USER_IMPORT: '1' }), { enabled: true, userImport: true, capabilitiesFile: '' })
    assert.throws(() => parseFocusImport({ OSP_FOCUS_USER_IMPORT: 'yes' }), /OSP_FOCUS_USER_IMPORT: допустимы 0 или 1/)
    assert.throws(() => parseFocusImport({ OSP_FOCUS_USER_IMPORT: '1' }), /OSP_FOCUS_USER_IMPORT=1: нужен OSP_DB_URL/)
  })
  it('loadConfig несёт разобранное значение', () => {
    assert.equal(loadConfig({}).focusImport.enabled, false)
    assert.equal(loadConfig({}).focusImport.userImport, false)
    assert.equal(loadConfig({ OSP_FOCUS_IMPORT: '1', OSP_DB_URL: 'postgres://u@h/d' }).focusImport.enabled, true)
    assert.equal(loadConfig({ OSP_FOCUS_USER_IMPORT: '1', OSP_DB_URL: 'postgres://u@h/d' }).focusImport.userImport, true)
  })
})
