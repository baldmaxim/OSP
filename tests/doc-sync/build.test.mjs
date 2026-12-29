// Сборка архива программы (clients/doc-sync/build): zip-писатель и читатель, проверка SHA-256 архива Node.js и node.exe,
// состав и кириллические имена, побайтное равенство node.exe, воспроизводимость. Сети нет: вместо nodejs.org — поддельный
// архив Node.js, собранный тем же писателем, и поддельный fetch. Настоящая сборка с загрузкой v24.24.0 — вручную (отчёт).
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { BuildError, CLIENT_DIR, MANUAL_FILE, buildArchive, collectAppFiles, loadNodeConfig, main, sha256Hex } from '../../clients/doc-sync/build/build.js'
import { ZipError, crc32, listZip, readEntry, readZip, writeZip } from '../../clients/doc-sync/build/zip.js'
import { rmDir, tempDir } from './lib/helpers.mjs'

const FAKE_EXE = crypto.randomBytes(300_000)
const DATE = new Date(Date.UTC(2026, 11, 15, 9, 30, 0))
const hasUnzip = spawnSync('unzip', ['-v']).status === 0
const hasPython = spawnSync('python3', ['-I', '-c', 'pass']).status === 0

// Поддельный архив Node.js: та же раскладка, что у настоящего (папка node-vX-win-x64/ с node.exe и прочим).
async function fakeNodeArchive(exe = FAKE_EXE) {
  const data = await writeZip([
    { name: 'node-v0.0.0-win-x64/node.exe', data: exe },
    { name: 'node-v0.0.0-win-x64/LICENSE', data: Buffer.from('лицензия '.repeat(500)) },
    { name: 'node-v0.0.0-win-x64/npm.cmd', data: Buffer.from('@echo off\r\n') },
  ], { date: DATE })
  return {
    data,
    config: {
      version: 'v0.0.0', archive: 'node-v0.0.0-win-x64.zip', url: 'https://nodejs.example.test/node-v0.0.0-win-x64.zip',
      sha256: sha256Hex(data), innerExe: 'node-v0.0.0-win-x64/node.exe', exeSha256: sha256Hex(exe),
    },
  }
}

describe('Zip: писатель и читатель', () => {
  it('круг: кириллические имена и пробелы, пустой файл, сжимаемые и несжимаемые данные, имена UTF-8 с флагом 0x800', async () => {
    const random = crypto.randomBytes(5000)
    const text = Buffer.from('строка для сжатия\n'.repeat(2000))
    const zip = await writeZip([
      { name: 'Установить.cmd', data: Buffer.from('@echo off\r\n') },
      { name: 'Сменить ключ.cmd', data: text },
      { name: 'app/пустой.txt', data: Buffer.alloc(0) },
      { name: 'app/случайные.bin', data: random },
    ], { date: DATE })
    const entries = listZip(zip)
    assert.deepEqual(entries.map((e) => e.name), ['Установить.cmd', 'Сменить ключ.cmd', 'app/пустой.txt', 'app/случайные.bin'])
    assert.ok(entries.every((e) => (e.flags & 0x800) === 0x800), 'флаг UTF-8 у каждой записи')
    assert.equal(entries[1].method, 8)
    assert.ok(entries[1].compressedSize < text.length / 10)
    assert.equal(entries[3].method, 0, 'несжимаемое хранится как есть')
    const map = await readZip(zip)
    assert.deepEqual(map.get('app/случайные.bin'), random)
    assert.deepEqual(map.get('Сменить ключ.cmd'), text)
    assert.equal(map.get('app/пустой.txt').length, 0)
  })

  it('CRC-32 совпадает с эталоном (zlib и известное значение)', () => {
    assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926)
  })

  it('повреждение данных, обрезанный архив и чужой файл распознаются', async () => {
    const zip = await writeZip([{ name: 'a.txt', data: Buffer.from('важные данные '.repeat(100)) }], { date: DATE })
    const bad = Buffer.from(zip)
    bad[45] ^= 0xff // байт внутри сжатых данных
    await assert.rejects(() => readZip(bad))
    assert.throws(() => listZip(zip.subarray(0, 40)), /не zip-архив/)
    assert.throws(() => listZip(Buffer.from('не архив')), ZipError)
    const stored = await writeZip([{ name: 'b.bin', data: crypto.randomBytes(100) }], { date: DATE })
    const flipped = Buffer.from(stored)
    flipped[31 + 5] ^= 0x01
    await assert.rejects(() => readZip(flipped), /Контрольная сумма/)
  })

  it('недопустимые и повторяющиеся имена отвергаются при записи', async () => {
    for (const name of ['', '/abs.txt', '../выше.txt', 'a/../b.txt', 'win\\путь.txt']) {
      await assert.rejects(() => writeZip([{ name, data: Buffer.from('x') }]), ZipError, name)
    }
    await assert.rejects(() => writeZip([{ name: 'a', data: Buffer.from('1') }, { name: 'a', data: Buffer.from('2') }]), /повторяется/)
  })

  it('одинаковые входные данные и дата дают одинаковые байты', async () => {
    const entries = [{ name: 'node.exe', data: FAKE_EXE }, { name: 'Инструкция.md', data: Buffer.from('текст') }]
    assert.deepEqual(await writeZip(entries, { date: DATE }), await writeZip(entries, { date: DATE }))
  })

  it('чужая реализация (Python zipfile): читает наш архив и пишет архив, который читает наш разборщик', { skip: !hasPython && 'нет python3' }, async () => {
    const dir = tempDir('doc-sync-zip-')
    try {
      const own = path.join(dir, 'own.zip')
      const random = crypto.randomBytes(3000)
      fs.writeFileSync(own, await writeZip([{ name: 'Установить.cmd', data: Buffer.from('@echo off\r\n') }, { name: 'app/данные.bin', data: random }], { date: DATE }))
      const read = spawnSync('python3', ['-I', '-c', 'import sys,zipfile,hashlib,json\nz=zipfile.ZipFile(sys.argv[1])\nprint(json.dumps({"bad":z.testzip(),"names":z.namelist(),"sha":{n:hashlib.sha256(z.read(n)).hexdigest() for n in z.namelist()}}))', own], { encoding: 'utf8' })
      assert.equal(read.status, 0, read.stderr)
      const parsed = JSON.parse(read.stdout)
      assert.equal(parsed.bad, null)
      assert.deepEqual(parsed.names, ['Установить.cmd', 'app/данные.bin'])
      assert.equal(parsed.sha['app/данные.bin'], sha256Hex(random))

      const foreign = path.join(dir, 'foreign.zip')
      const write = spawnSync('python3', ['-I', '-c', 'import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1],"w",zipfile.ZIP_DEFLATED)\nz.writestr("папка/файл с пробелом.txt","содержимое "*300)\nz.writestr("b.bin",bytes(range(256))*20)\nz.close()', foreign], { encoding: 'utf8' })
      assert.equal(write.status, 0, write.stderr)
      const map = await readZip(fs.readFileSync(foreign))
      assert.equal(map.get('папка/файл с пробелом.txt').toString('utf8'), 'содержимое '.repeat(300))
      assert.deepEqual(map.get('b.bin'), Buffer.from(Array.from({ length: 5120 }, (_, i) => i % 256)))
    } finally {
      rmDir(dir)
    }
  })
})

describe('Сборка архива программы', () => {
  let out
  let cache
  beforeEach(() => { out = tempDir('doc-sync-build-out-'); cache = tempDir('doc-sync-build-cache-') })
  afterEach(() => { rmDir(out); rmDir(cache) })

  const build = async (fake, extra = {}) => {
    const nodeZipPath = path.join(cache, 'node.zip')
    fs.writeFileSync(nodeZipPath, fake.data)
    return buildArchive({ nodeConfig: fake.config, nodeZipPath, outDir: out, cacheDir: cache, date: DATE, ...extra })
  }

  it('SHA-256 архива Node.js совпал: собран zip с нужным составом; node.exe побайтно равен исходному', async () => {
    const fake = await fakeNodeArchive()
    const log = []
    const result = await build(fake, { log: (text) => log.push(text) })
    const version = JSON.parse(fs.readFileSync(path.join(CLIENT_DIR, 'package.json'), 'utf8')).version
    assert.equal(path.basename(result.zipPath), `osp-doc-sync-${version}.zip`)
    assert.equal(result.version, version)
    const bytes = fs.readFileSync(result.zipPath)
    assert.equal(result.sha256, sha256Hex(bytes))
    assert.equal(fs.readFileSync(`${result.zipPath}.sha256`, 'utf8'), `${result.sha256}  osp-doc-sync-${version}.zip\n`)
    assert.ok(log.some((line) => line.includes('SHA-256 архива Node.js совпал')))

    const files = await readZip(bytes)
    assert.deepEqual(files.get('node.exe'), FAKE_EXE, 'node.exe побайтно')
    assert.deepEqual(files.get('Инструкция.md'), fs.readFileSync(MANUAL_FILE))
    for (const name of ['Установить.cmd', 'Состояние.cmd', 'Сменить ключ.cmd', 'Проверка.cmd', 'ИИ-анализ.cmd', 'ИИ-анализ — проверка.cmd']) {
      assert.deepEqual(files.get(name), fs.readFileSync(path.join(CLIENT_DIR, 'windows', name)), name)
    }
    // Состав app\: программа без тестов, сборки и лишнего.
    const appNames = [...files.keys()].filter((n) => n.startsWith('app/')).map((n) => n.slice(4))
    const expectedApp = (await collectAppFiles(CLIENT_DIR)).map((item) => item.name)
    assert.deepEqual(appNames, expectedApp)
    for (const required of ['bin/doc-sync.js', 'package.json', 'windows/task.xml', 'lib/cli.js', 'lib/install.js', 'lib/windows.js', 'lib/task.js', 'lib/secret.js', 'lib/config.js', 'lib/analysis.js', 'lib/analysis-setup.js', 'lib/selfcheck.js', 'lib/unzip.js',
      'sidecar/main.js', 'sidecar/service.js', 'sidecar/agentapi.js', 'sidecar/prompt.js', 'sidecar/Правила анализа.md']) assert.ok(appNames.includes(required), required)
    assert.ok(!appNames.some((n) => /^build\/|\.test\.|node_modules|\.cmd$/.test(n)), `лишнее в app: ${appNames.join(', ')}`)
    for (const name of appNames) assert.deepEqual(files.get(`app/${name}`), fs.readFileSync(path.join(CLIENT_DIR, ...name.split('/'))), name)
    assert.deepEqual([...files.keys()].filter((n) => !n.startsWith('app/')), ['node.exe', 'ИИ-анализ — проверка.cmd', 'ИИ-анализ.cmd', 'Проверка.cmd', 'Сменить ключ.cmd', 'Состояние.cmd', 'Установить.cmd', 'Инструкция.md'])
    assert.deepEqual(result.entries, [...files.keys()])
    // Содержимое архива: ни ключей, ни сведений о машине сборки.
    assert.ok(![...files.values()].some((data, i) => i > 0 && /osp_[A-Za-z0-9_-]{16,}/.test(data.toString('latin1'))), 'в архиве нет значений, похожих на ключ')
  })

  it('архив читает системный unzip: целостность (-t), состав и кириллические имена', { skip: !hasUnzip && 'нет утилиты unzip' }, async () => {
    const result = await build(await fakeNodeArchive())
    const env = { ...process.env, LC_ALL: 'C.UTF-8', UNZIP: '' }
    const test = spawnSync('unzip', ['-tq', result.zipPath], { encoding: 'utf8', env })
    assert.equal(test.status, 0, test.stdout + test.stderr)
    assert.match(test.stdout, /No errors detected/)
    const list = spawnSync('unzip', ['-Z1', result.zipPath], { encoding: 'utf8', env })
    assert.equal(list.status, 0, list.stderr)
    const names = list.stdout.split('\n').filter(Boolean)
    assert.deepEqual(names, result.entries)
    assert.ok(names.includes('Установить.cmd') && names.includes('Сменить ключ.cmd') && names.includes('Инструкция.md'), names.join('|'))
    const long = spawnSync('unzip', ['-l', result.zipPath], { encoding: 'utf8', env })
    assert.equal(long.status, 0)
    assert.match(long.stdout, new RegExp(`${result.entries.length} files`))
    // Извлечение утилитой: node.exe совпадает побайтно.
    const dir = tempDir('doc-sync-unzip-')
    try {
      assert.equal(spawnSync('unzip', ['-q', result.zipPath, '-d', dir], { env }).status, 0)
      assert.deepEqual(fs.readFileSync(path.join(dir, 'node.exe')), FAKE_EXE)
      assert.ok(fs.existsSync(path.join(dir, 'Сменить ключ.cmd')))
    } finally {
      rmDir(dir)
    }
  })

  it('SHA-256 архива Node.js не совпал: сборка падает, результата нет', async () => {
    const fake = await fakeNodeArchive()
    const tampered = { ...fake, data: Buffer.concat([fake.data.subarray(0, -1), Buffer.from([fake.data.at(-1) ^ 1])]) }
    await assert.rejects(() => build(tampered), (err) => err instanceof BuildError && /SHA-256 архива Node\.js не совпал/.test(err.message) && err.message.includes(fake.config.sha256))
    assert.deepEqual(fs.readdirSync(out), [])
    const wrongPin = { ...fake, config: { ...fake.config, sha256: '0'.repeat(64) } }
    await assert.rejects(() => build(wrongPin), /не совпал/)
    assert.deepEqual(fs.readdirSync(out), [])
  })

  it('node.exe с другим SHA-256, чем закреплён, и отсутствие node.exe в архиве — ошибки сборки', async () => {
    const fake = await fakeNodeArchive()
    await assert.rejects(() => build({ ...fake, config: { ...fake.config, exeSha256: '1'.repeat(64) } }), /SHA-256 node\.exe не совпал/)
    await assert.rejects(() => build({ ...fake, config: { ...fake.config, innerExe: 'node-v0.0.0-win-x64/нет.exe' } }), /нет node-v0\.0\.0-win-x64\/нет\.exe|В архиве Node\.js нет/)
    assert.deepEqual(fs.readdirSync(out), [])
  })

  it('загрузка: поддельный fetch; проверенный архив кладётся в кеш и дальше берётся из него, непроверенный в кеш не попадает', async () => {
    const fake = await fakeNodeArchive()
    const urls = []
    const fetchImpl = async (url) => { urls.push(url); return new Response(fake.data, { status: 200 }) }
    const first = await buildArchive({ nodeConfig: fake.config, outDir: out, cacheDir: cache, date: DATE, fetchImpl })
    assert.deepEqual(urls, [fake.config.url])
    assert.ok(fs.existsSync(path.join(cache, fake.config.archive)))
    const second = await buildArchive({ nodeConfig: fake.config, outDir: out, cacheDir: cache, date: DATE, fetchImpl: async () => { throw new Error('из кеша сеть не нужна') } })
    assert.equal(second.sha256, first.sha256, 'та же сборка — те же байты')

    const cache2 = tempDir('doc-sync-build-cache2-')
    try {
      const evil = async () => new Response(Buffer.from('подмена'), { status: 200 })
      await assert.rejects(() => buildArchive({ nodeConfig: fake.config, outDir: out, cacheDir: cache2, date: DATE, fetchImpl: evil }), /не совпал/)
      assert.deepEqual(fs.readdirSync(cache2), [], 'непроверенный архив в кеш не записан')
      await assert.rejects(() => buildArchive({ nodeConfig: fake.config, outDir: out, cacheDir: cache2, date: DATE, fetchImpl: async () => new Response('', { status: 503 }) }), /HTTP 503/)
    } finally {
      rmDir(cache2)
    }
  })

  it('испорченный кеш не принимается молча: SHA-256 проверяется и у кеша', async () => {
    const fake = await fakeNodeArchive()
    fs.writeFileSync(path.join(cache, fake.config.archive), Buffer.from('битый кеш'))
    await assert.rejects(() => buildArchive({ nodeConfig: fake.config, outDir: out, cacheDir: cache, date: DATE, fetchImpl: async () => { throw new Error('сеть') } }), /не совпал/)
  })

  it('main: параметры командной строки, SOURCE_DATE_EPOCH задаёт время в архиве, вывод со составом', async () => {
    const fake = await fakeNodeArchive()
    const configFile = path.join(cache, 'node-win.json')
    fs.writeFileSync(configFile, JSON.stringify(fake.config))
    const nodeZip = path.join(cache, 'node.zip')
    fs.writeFileSync(nodeZip, fake.data)
    const chunks = []
    const stdout = { write: (t) => { chunks.push(t); return true } }
    const result = await main(['--node-config', configFile, '--node-zip', nodeZip, '--out', out], { env: { SOURCE_DATE_EPOCH: String(Math.floor(DATE.getTime() / 1000)) }, stdout })
    assert.ok(fs.existsSync(result.zipPath))
    assert.match(chunks.join(''), /Состав:\n {2}node\.exe\n/)
    assert.equal(result.sha256, (await build(fake, { outDir: path.join(out, 'второй') })).sha256, 'SOURCE_DATE_EPOCH = та же дата → те же байты')
    await assert.rejects(() => main(['--нет-такого', 'x']), /Неизвестный параметр/)
  })
})

describe('Закреплённая версия Node.js (node-win.json)', () => {
  it('все поля заданы, адрес и имена согласованы с версией, контрольные суммы — по 64 знака', async () => {
    const config = await loadNodeConfig()
    assert.match(config.version, /^v24\.\d+\.\d+$/, 'Node 24 LTS')
    assert.equal(config.archive, `node-${config.version}-win-x64.zip`)
    assert.equal(config.url, `https://nodejs.org/dist/${config.version}/${config.archive}`)
    assert.equal(config.innerExe, `node-${config.version}-win-x64/node.exe`)
    assert.equal(config.shasumsUrl, `https://nodejs.org/dist/${config.version}/SHASUMS256.txt`)
    assert.match(config.sha256, /^[0-9a-f]{64}$/)
    assert.match(config.exeSha256, /^[0-9a-f]{64}$/)
    assert.notEqual(config.sha256, config.exeSha256)
  })

  it('неполный или с неверной контрольной суммой файл настроек отвергается', async () => {
    const dir = tempDir('doc-sync-nodecfg-')
    try {
      const file = path.join(dir, 'c.json')
      fs.writeFileSync(file, JSON.stringify({ version: 'v24.0.0' }))
      await assert.rejects(() => loadNodeConfig(file), /нет поля/)
      const good = await loadNodeConfig()
      fs.writeFileSync(file, JSON.stringify({ ...good, sha256: 'xyz' }))
      await assert.rejects(() => loadNodeConfig(file), /64 шестнадцатеричными/)
    } finally {
      rmDir(dir)
    }
  })
})
