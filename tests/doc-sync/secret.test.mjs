// Хранение ключа (secret.js). PowerShell на этой машине нет, поэтому вызов проверяется подменой child_process.spawn:
//   • текст сценария PowerShell неизменный и без секрета (его пишет журнал блоков сценариев Windows, событие 4104):
//     он передаётся аргументом и одинаков для любых ключей; ключ и шифртекст идут только через stdin как данные;
//   • PowerShell запускается по абсолютному пути из %SystemRoot%, а не по имени;
//   • в файле key.dpapi лежит шифртекст, а не ключ; чтение возвращает ключ;
//   • тексты ошибок очищаются от ключа, его base64 и длинных base64-строк;
//   • не Windows — отказ; внедряемая реализация в памяти — для остальных тестов.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { PROTECT_SCRIPT, SecretError, UNPROTECT_SCRIPT, createDpapiSecretStore, createMemorySecretStore, normalizeKey, powerShellPath, scrubSecretText } from '../../clients/doc-sync/lib/secret.js'
import { makeDirs } from './lib/helpers.mjs'

const KEY = 'osp_UnitTestKey_9f8e7d6c5b4a'
const OTHER_KEY = 'osp_AnotherKey_00112233445566'
const KEY_B64 = Buffer.from(KEY).toString('base64')

// Поддельный powershell: «шифрует» переворотом байтов. Запоминает аргументы, настройки процесса и весь stdin.
function fakeSpawn({ onScript } = {}) {
  const calls = []
  const spawn = (command, args, options) => {
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    const call = { command, args: [...args], options, input: '' }
    calls.push(call)
    child.kill = () => {}
    child.stdin = new Writable({
      write(chunk, _enc, cb) { call.input += chunk.toString('utf8'); cb() },
      final(cb) {
        cb()
        setImmediate(() => {
          const reply = onScript ? onScript(call.input) : defaultReply(call.input)
          if (reply.stdout) child.stdout.write(reply.stdout)
          if (reply.stderr) child.stderr.write(reply.stderr)
          child.stdout.end()
          child.stderr.end()
          child.emit('close', reply.code ?? 0)
        })
      },
    })
    return child
  }
  spawn.calls = calls
  return spawn
}

// «Шифрование» подделки — переворот байтов: обратимо, поэтому годится и для Protect, и для Unprotect.
function defaultReply(input) {
  return { stdout: Buffer.from(input.trim(), 'base64').reverse().toString('base64') }
}

describe('Хранение ключа: реализация в памяти', () => {
  it('сохраняет, отдаёт и удаляет ключ; пробелы по краям срезаются', async () => {
    const store = createMemorySecretStore()
    assert.equal(await store.load(), null)
    await store.save(`  ${KEY}\n`)
    assert.equal(await store.load(), KEY)
    await store.remove()
    assert.equal(await store.load(), null)
  })

  it('ключ с пробелом, переводом строки внутри, слишком короткий или нелатинский отвергается без эха', () => {
    for (const bad of ['', 'короткий', 'abc def ghi jkl', 'a\nb_ключ_1234567', 'osp_ключ_кириллица', null, 5]) {
      assert.throws(() => normalizeKey(bad), (err) => err instanceof SecretError && !err.message.includes('кириллица'))
    }
  })
})

describe('Хранение ключа: DPAPI через PowerShell (с подменой spawn)', () => {
  it('сохранение: сценарий неизменный и без секрета лежит в аргументе, ключ идёт только в stdin как данные', async () => {
    const dirs = makeDirs()
    try {
      const spawn = fakeSpawn()
      const file = path.join(dirs.dataDir, 'key.dpapi')
      const store = createDpapiSecretStore({ file, spawn, platform: 'win32', env: {} })
      await store.save(KEY)
      await createDpapiSecretStore({ file: path.join(dirs.dataDir, 'other.dpapi'), spawn, platform: 'win32', env: {} }).save(OTHER_KEY)
      assert.equal(spawn.calls.length, 2)
      const [call, other] = spawn.calls
      assert.deepEqual(call.args, ['-NoProfile', '-NonInteractive', '-Command', PROTECT_SCRIPT])
      assert.deepEqual(other.args, call.args, 'сценарий одинаков для любых ключей')
      assert.equal(call.options.windowsHide, true)
      assert.equal(call.options.env, undefined, 'окружение дочернего процесса не меняется: ключ в него не кладётся')
      for (const arg of call.args) assert.ok(!arg.includes(KEY) && !arg.includes(KEY_B64) && !arg.includes(OTHER_KEY))
      assert.ok(!/FromBase64String\('/.test(PROTECT_SCRIPT), 'в сценарии нет вписанных данных')
      assert.ok(PROTECT_SCRIPT.includes('ReadToEnd()') && PROTECT_SCRIPT.includes('ProtectedData]::Protect') && PROTECT_SCRIPT.includes('CurrentUser'))
      assert.ok(!PROTECT_SCRIPT.includes('\n'), 'сценарий однострочный')
      assert.equal(call.input, KEY_B64, 'в stdin — только данные: ключ в base64')
      assert.ok(!call.input.includes('ProtectedData') && !call.input.includes('Add-Type'), 'в stdin нет текста сценария')
      assert.equal(other.input, Buffer.from(OTHER_KEY).toString('base64'))
      for (const value of Object.values(call.options)) assert.ok(!JSON.stringify(value ?? '').includes(KEY))
      const onDisk = fs.readFileSync(file, 'utf8')
      assert.ok(!onDisk.includes(KEY) && !onDisk.includes(KEY_B64), 'в key.dpapi лежит шифртекст, а не ключ')
      assert.deepEqual(fs.readdirSync(dirs.dataDir).sort(), ['key.dpapi', 'other.dpapi'], 'временных файлов не осталось')
    } finally {
      dirs.cleanup()
    }
  })

  it('PowerShell запускается по абсолютному пути из %SystemRoot%, а не по имени (иначе Windows ищет его сначала в текущей папке)', async () => {
    const dirs = makeDirs()
    try {
      const spawn = fakeSpawn()
      const file = path.join(dirs.dataDir, 'key.dpapi')
      await createDpapiSecretStore({ file, spawn, platform: 'win32', env: {} }).save(KEY)
      await createDpapiSecretStore({ file, spawn, platform: 'win32', env: { SystemRoot: 'D:\\WINNT' } }).load()
      assert.equal(spawn.calls[0].command, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
      assert.equal(spawn.calls[1].command, 'D:\\WINNT\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
      assert.equal(powerShellPath({ SystemRoot: 'E:\\Win' }), 'E:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
      for (const call of spawn.calls) assert.ok(/^[A-Z]:\\/.test(call.command), 'путь абсолютный')
    } finally {
      dirs.cleanup()
    }
  })

  it('чтение: шифртекст уходит в stdin, ключ возвращается; файла нет — null', async () => {
    const dirs = makeDirs()
    try {
      const spawn = fakeSpawn()
      const file = path.join(dirs.dataDir, 'key.dpapi')
      const store = createDpapiSecretStore({ file, spawn, platform: 'win32' })
      assert.equal(await store.load(), null)
      assert.equal(spawn.calls.length, 0, 'без файла PowerShell не запускается')
      await store.save(KEY)
      assert.equal(await store.load(), KEY)
      const call = spawn.calls[1]
      assert.deepEqual(call.args, ['-NoProfile', '-NonInteractive', '-Command', UNPROTECT_SCRIPT])
      assert.ok(UNPROTECT_SCRIPT.includes('ProtectedData]::Unprotect') && !/FromBase64String\('/.test(UNPROTECT_SCRIPT))
      assert.equal(call.input, fs.readFileSync(file, 'utf8').trim(), 'в stdin — только шифртекст как данные')
      await store.remove()
      assert.equal(await store.load(), null)
    } finally {
      dirs.cleanup()
    }
  })

  it('сбой PowerShell: в тексте ошибки нет ключа, его base64 и длинных строк, даже если PowerShell напечатал строку сценария', async () => {
    const dirs = makeDirs()
    try {
      const echo = `At line:4 char:1\n+ $data = [Convert]::FromBase64String('${KEY_B64}')\n+ плохо ${KEY} ${'A'.repeat(60)}`
      const spawn = fakeSpawn({ onScript: () => ({ code: 1, stderr: echo }) })
      const store = createDpapiSecretStore({ file: path.join(dirs.dataDir, 'key.dpapi'), spawn, platform: 'win32' })
      await assert.rejects(store.save(KEY), (err) => {
        assert.ok(err instanceof SecretError)
        assert.ok(!err.message.includes(KEY) && !err.message.includes(KEY_B64) && !err.message.includes('AAAAAAAAAAAA'), err.message)
        assert.match(err.message, /кодом 1/)
        return true
      })
      assert.equal(fs.existsSync(path.join(dirs.dataDir, 'key.dpapi')), false, 'при сбое файл ключа не создаётся')
    } finally {
      dirs.cleanup()
    }
  })

  it('не расшифровывается: понятная ошибка; повреждённый файл — отдельная ошибка без запуска PowerShell', async () => {
    const dirs = makeDirs()
    try {
      const file = path.join(dirs.dataDir, 'key.dpapi')
      fs.writeFileSync(file, 'QUJDREVGR0g=\n')
      const failing = fakeSpawn({ onScript: () => ({ code: 1, stderr: 'Ключ недействителен для использования в указанном состоянии' }) })
      await assert.rejects(createDpapiSecretStore({ file, spawn: failing, platform: 'win32' }).load(), /не расшифровывается/)
      fs.writeFileSync(file, 'это не base64!!!')
      const spawn = fakeSpawn()
      await assert.rejects(createDpapiSecretStore({ file, spawn, platform: 'win32' }).load(), /повреждён/)
      assert.equal(spawn.calls.length, 0)
    } finally {
      dirs.cleanup()
    }
  })

  it('PowerShell не запустился или завис: ошибка, а не зависание', async () => {
    const dirs = makeDirs()
    try {
      const file = path.join(dirs.dataDir, 'key.dpapi')
      const broken = () => { throw Object.assign(new Error('spawn powershell ENOENT'), { code: 'ENOENT' }) }
      await assert.rejects(createDpapiSecretStore({ file, spawn: broken, platform: 'win32' }).save(KEY), /не удалось зашифровать/i)
      const hanging = () => {
        const child = new EventEmitter()
        child.stdout = new PassThrough()
        child.stderr = new PassThrough()
        child.stdin = new PassThrough()
        child.kill = () => {}
        return child
      }
      await assert.rejects(createDpapiSecretStore({ file, spawn: hanging, platform: 'win32', timeoutMs: 20 }).save(KEY), /не ответил вовремя/)
    } finally {
      dirs.cleanup()
    }
  })

  it('вне Windows DPAPI недоступен: явный отказ', async () => {
    const store = createDpapiSecretStore({ file: '/tmp/never-used', spawn: fakeSpawn(), platform: 'linux' })
    await assert.rejects(store.load(), /только в Windows/)
    await assert.rejects(store.save(KEY), /только в Windows/)
  })

  it('scrubSecretText: ключ, его base64 и длинные строки заменяются', () => {
    const out = scrubSecretText(`ошибка ${KEY} и ${KEY_B64} и ${'x'.repeat(40)} конец`, [KEY, KEY_B64])
    assert.ok(!out.includes(KEY) && !out.includes(KEY_B64) && !out.includes('xxxxxxxx'))
    assert.match(out, /ошибка \*\*\* и \*\*\* и \*\*\* конец/)
  })
})
