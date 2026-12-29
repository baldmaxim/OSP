// Сборка архива программы выгрузки для Windows (план, п. 3.2 и 6): `npm run build:doc-sync`.
//
// Что делает:
//   1. берёт официальный архив Node.js win-x64 нужной версии (build/node-win.json): из --node-zip, из кеша или скачивает
//      с nodejs.org и проверяет его SHA-256 по закреплённому значению — не совпал, сборка падает;
//   2. достаёт из него node.exe (свой разбор zip, zlib.inflateRaw) и сверяет SHA-256 самого файла;
//   3. собирает dist/doc-sync/osp-doc-sync-<версия>.zip (свой писатель zip, deflateRaw, CRC-32, имена в UTF-8):
//        node.exe, app/ (bin, lib, sidecar, package.json, windows/task.xml — без тестов и сборочных файлов), .cmd из
//        windows/ (Установить, Состояние, Сменить ключ, Проверка, ИИ-анализ, ИИ-анализ — проверка), Инструкция.md (копия
//        docs/DOC_SYNC_INSTALL.md);
//   4. рядом кладёт <архив>.sha256 — контрольная сумма для передачи по отдельному каналу.
// Версия берётся из clients/doc-sync/package.json. Внешних утилит и библиотек нет.
//
// Параметры: --node-zip <файл> (готовый архив Node.js, без скачивания), --node-config <файл> (вместо node-win.json),
// --out <папка> (по умолчанию dist/doc-sync), --cache <папка> (по умолчанию .local/doc-sync-cache), --date <ISO> (время
// в архиве; по умолчанию SOURCE_DATE_EPOCH или текущее).
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { listZip, readEntry, writeZip } from './zip.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const CLIENT_DIR = path.resolve(HERE, '..')
export const REPO_ROOT = path.resolve(CLIENT_DIR, '..', '..')
export const NODE_CONFIG_FILE = path.join(HERE, 'node-win.json')
export const MANUAL_FILE = path.join(REPO_ROOT, 'docs', 'DOC_SYNC_INSTALL.md')

export class BuildError extends Error {
  constructor(message) {
    super(message)
    this.name = 'BuildError'
  }
}

export const sha256Hex = (data) => crypto.createHash('sha256').update(data).digest('hex')

export async function loadNodeConfig(file = NODE_CONFIG_FILE) {
  const config = JSON.parse(await fs.readFile(file, 'utf8'))
  for (const field of ['version', 'archive', 'url', 'sha256', 'innerExe', 'exeSha256']) {
    if (typeof config[field] !== 'string' || !config[field]) throw new BuildError(`В ${file} нет поля «${field}»`)
  }
  if (!/^[0-9a-f]{64}$/.test(config.sha256) || !/^[0-9a-f]{64}$/.test(config.exeSha256)) throw new BuildError(`В ${file} SHA-256 должен быть 64 шестнадцатеричными знаками`)
  return config
}

// Файлы программы, которые попадают в app/: bin, lib, sidecar (с шаблоном правил анализа), package.json и шаблон задачи. Тесты, сборка и .cmd (они лежат в
// корне архива) сюда не входят. Возвращает [{ name: 'bin/doc-sync.js', file: абсолютный путь }], по алфавиту.
export async function collectAppFiles(clientDir = CLIENT_DIR) {
  const out = []
  const walk = async (dir, prefix) => {
    for (const item of await fs.readdir(dir, { withFileTypes: true })) {
      if (item.name.startsWith('.') || /\.(test\.[a-z]+|map)$/i.test(item.name)) continue
      const rel = `${prefix}${item.name}`
      if (item.isDirectory()) await walk(path.join(dir, item.name), `${rel}/`)
      else if (item.isFile()) out.push({ name: rel, file: path.join(dir, item.name) })
    }
  }
  await walk(path.join(clientDir, 'bin'), 'bin/')
  await walk(path.join(clientDir, 'lib'), 'lib/')
  await walk(path.join(clientDir, 'sidecar'), 'sidecar/')
  out.push({ name: 'package.json', file: path.join(clientDir, 'package.json') })
  out.push({ name: 'windows/task.xml', file: path.join(clientDir, 'windows', 'task.xml') })
  return out.sort((a, b) => (a.name < b.name ? -1 : 1))
}

async function readNodeZip({ nodeConfig, nodeZipPath, cacheDir, fetchImpl, log }) {
  let data
  if (nodeZipPath) {
    data = await fs.readFile(nodeZipPath)
    log(`Архив Node.js: ${nodeZipPath}`)
  } else {
    const cached = path.join(cacheDir, nodeConfig.archive)
    data = await fs.readFile(cached).catch(() => null)
    if (data) log(`Архив Node.js из кеша: ${cached}`)
    else {
      log(`Загрузка ${nodeConfig.url}`)
      const res = await fetchImpl(nodeConfig.url)
      if (!res.ok) throw new BuildError(`Не удалось скачать ${nodeConfig.url}: HTTP ${res.status}`)
      data = Buffer.from(await res.arrayBuffer())
      // В кеш — только проверенное.
      if (sha256Hex(data) === nodeConfig.sha256) {
        await fs.mkdir(cacheDir, { recursive: true })
        await fs.writeFile(cached, data)
      }
    }
  }
  const actual = sha256Hex(data)
  if (actual !== nodeConfig.sha256) {
    throw new BuildError(`SHA-256 архива Node.js не совпал с закреплённым в node-win.json: ожидался ${nodeConfig.sha256}, получен ${actual}. Сборка остановлена.`)
  }
  log(`SHA-256 архива Node.js совпал: ${actual}`)
  return data
}

async function extractNodeExe(zipData, nodeConfig) {
  const entry = listZip(zipData).find((e) => e.name === nodeConfig.innerExe)
  if (!entry) throw new BuildError(`В архиве Node.js нет ${nodeConfig.innerExe}`)
  const exe = await readEntry(zipData, entry)
  const actual = sha256Hex(exe)
  if (actual !== nodeConfig.exeSha256) {
    throw new BuildError(`SHA-256 node.exe не совпал с закреплённым в node-win.json: ожидался ${nodeConfig.exeSha256}, получен ${actual}. Сборка остановлена.`)
  }
  return exe
}

// Собирает архив. Возвращает { zipPath, sha256, version, entries: [имена] }.
export async function buildArchive({
  clientDir = CLIENT_DIR, manualFile = MANUAL_FILE, nodeConfig, nodeZipPath = null, outDir, cacheDir,
  date = new Date(), fetchImpl = globalThis.fetch, log = () => {},
} = {}) {
  if (!outDir) throw new BuildError('Не указана папка результата')
  const config = nodeConfig ?? await loadNodeConfig()
  const version = JSON.parse(await fs.readFile(path.join(clientDir, 'package.json'), 'utf8')).version
  if (!/^\d+\.\d+\.\d+([-.][0-9A-Za-z.-]+)?$/.test(String(version))) throw new BuildError(`Версия «${version}» в package.json не годится для имени архива`)

  const zipData = await readNodeZip({ nodeConfig: config, nodeZipPath, cacheDir: cacheDir ?? path.join(REPO_ROOT, '.local', 'doc-sync-cache'), fetchImpl, log })
  const nodeExe = await extractNodeExe(zipData, config)
  log(`node.exe ${config.version}: ${nodeExe.length} байт, SHA-256 совпал`)

  const entries = [{ name: 'node.exe', data: nodeExe }]
  for (const item of await collectAppFiles(clientDir)) entries.push({ name: `app/${item.name}`, data: await fs.readFile(item.file) })
  const cmdNames = (await fs.readdir(path.join(clientDir, 'windows'))).filter((n) => /\.cmd$/i.test(n)).sort()
  if (!cmdNames.length) throw new BuildError('В clients/doc-sync/windows нет .cmd-файлов')
  for (const name of cmdNames) entries.push({ name, data: await fs.readFile(path.join(clientDir, 'windows', name)) })
  entries.push({ name: 'Инструкция.md', data: await fs.readFile(manualFile).catch(() => { throw new BuildError(`Нет инструкции: ${manualFile}`) }) })

  const zip = await writeZip(entries, { date })
  await fs.mkdir(outDir, { recursive: true })
  const zipPath = path.join(outDir, `osp-doc-sync-${version}.zip`)
  await fs.writeFile(zipPath, zip)
  const sha256 = sha256Hex(zip)
  await fs.writeFile(`${zipPath}.sha256`, `${sha256}  ${path.basename(zipPath)}\n`)
  log(`Архив: ${zipPath} (${zip.length} байт), SHA-256 ${sha256}`)
  return { zipPath, sha256, version, entries: entries.map((e) => e.name) }
}

function parseArgs(argv) {
  const known = { '--node-zip': 'nodeZip', '--node-config': 'nodeConfig', '--out': 'out', '--cache': 'cache', '--date': 'date' }
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const name = known[argv[i]]
    if (!name || argv[i + 1] === undefined) throw new BuildError(`Неизвестный параметр или нет значения: ${argv[i]}`)
    out[name] = argv[++i]
  }
  return out
}

export async function main(argv = process.argv.slice(2), { env = process.env, stdout = process.stdout } = {}) {
  const args = parseArgs(argv)
  const epoch = env.SOURCE_DATE_EPOCH && /^\d+$/.test(env.SOURCE_DATE_EPOCH) ? new Date(Number(env.SOURCE_DATE_EPOCH) * 1000) : null
  const result = await buildArchive({
    nodeConfig: args.nodeConfig ? await loadNodeConfig(path.resolve(args.nodeConfig)) : undefined,
    nodeZipPath: args.nodeZip ? path.resolve(args.nodeZip) : null,
    outDir: path.resolve(args.out ?? path.join(REPO_ROOT, 'dist', 'doc-sync')),
    cacheDir: args.cache ? path.resolve(args.cache) : undefined,
    date: args.date ? new Date(args.date) : (epoch ?? new Date()),
    log: (text) => stdout.write(`${text}\n`),
  })
  stdout.write(`Состав:\n${result.entries.map((n) => `  ${n}`).join('\n')}\n`)
  return result
}

// Запуск как сценария (`node clients/doc-sync/build/build.js`); при импорте из тестов ничего не выполняется.
const entry = process.argv[1] ? await fs.realpath(process.argv[1]).catch(() => null) : null
if (entry && entry === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    process.stderr.write(`Ошибка сборки: ${err?.message ?? err}\n`)
    process.exitCode = 1
  })
}
