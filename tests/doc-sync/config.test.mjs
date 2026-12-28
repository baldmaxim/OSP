// Настройки программы на ПК (config.js): значения по умолчанию, проверка, отказ при поле ключа, пути данных.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ConfigError, DEFAULT_API_BASE, DEFAULT_ROOT, defaultConfig, foldersOverlap, loadConfig, proxyEnv, resolvePaths, validateConfig } from '../../clients/doc-sync/lib/config.js'
import { makeDirs } from './lib/helpers.mjs'

const OBJECT_ID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const problemsOf = (raw) => validateConfig(raw).problems.join('\n')
// Полный путь к исполняемому файлу в системе, на которой идут тесты.
const AI_EXE = process.platform === 'win32' ? 'C:\\Tools\\ai.exe' : '/opt/tools/ai'

describe('Настройки: значения по умолчанию и корректный файл', () => {
  it('пустой объект даёт значения по умолчанию из плана', () => {
    const { config, problems } = validateConfig({})
    assert.deepEqual(problems, [])
    assert.deepEqual(config, defaultConfig())
    assert.equal(config.apiBase, DEFAULT_API_BASE)
    assert.equal(config.root, DEFAULT_ROOT)
    assert.equal(config.pollMinutes, 5)
    assert.equal(config.downloads, 4)
    assert.equal(config.registry.allDs, false)
    assert.deepEqual(config.ai.statuses, ['new', 'in_progress'])
    assert.deepEqual(config.ai.triggers, ['files', 'messages'])
  })

  it('полный файл принимается; адрес API приводится к виду без закрывающей косой; ID объекта — в нижний регистр', () => {
    const { config, problems, warnings } = validateConfig({
      apiBase: 'https://tender.su10.ru/api/doc-review/v1/',
      root: 'D:\\!Все объекты\\8. Проверка документов',
      objectFolders: { [OBJECT_ID.toUpperCase()]: '1. Кинг' },
      pollMinutes: 10, downloads: 2, proxy: 'http://proxy.local:3128',
      registry: { allDs: true },
      ai: { command: AI_EXE, args: ['--x', '--id={requestId}', '{requestNumber}'], statuses: ['new', 'done'], triggers: ['files'], timeoutMin: 45 },
    })
    assert.deepEqual(problems, [])
    assert.deepEqual(warnings, [])
    assert.equal(config.apiBase, 'https://tender.su10.ru/api/doc-review/v1')
    assert.deepEqual(config.objectFolders, { [OBJECT_ID]: '1. Кинг' })
    assert.equal(config.pollMinutes, 10)
    assert.equal(config.downloads, 2)
    assert.equal(config.proxy, 'http://proxy.local:3128')
    assert.equal(config.registry.allDs, true)
    assert.deepEqual(config.ai, { command: AI_EXE, args: ['--x', '--id={requestId}', '{requestNumber}'], statuses: ['new', 'done'], triggers: ['files'], timeoutMin: 45 })
  })

  it('незнакомые поля пропускаются с предупреждением, а не отказом', () => {
    const { config, warnings } = validateConfig({ futureField: 1 })
    assert.ok(config)
    assert.match(warnings.join('\n'), /futureField/)
  })
})

describe('Настройки: отказы', () => {
  it('адрес API: только https (http — лишь для 127.0.0.1 и localhost), без параметров, якоря и пароля', () => {
    assert.match(problemsOf({ apiBase: 'http://tender.su10.ru/api/doc-review/v1' }), /HTTPS/)
    assert.deepEqual(validateConfig({ apiBase: 'http://127.0.0.1:8080/api/doc-review/v1' }).problems, [])
    assert.deepEqual(validateConfig({ apiBase: 'http://localhost:8080/x' }).problems, [])
    assert.match(problemsOf({ apiBase: 'https://tender.su10.ru/api/doc-review/v1?key=abc' }), /параметров/)
    assert.match(problemsOf({ apiBase: 'https://tender.su10.ru/api#x' }), /параметров/)
    assert.match(problemsOf({ apiBase: 'https://user:pw@tender.su10.ru/api' }), /пользователя/)
    assert.match(problemsOf({ apiBase: 'не адрес' }), /apiBase/)
    assert.match(problemsOf({ apiBase: '' }), /apiBase/)
  })

  it('поле ключа в настройках недопустимо на любой глубине и в любой записи', () => {
    for (const raw of [{ apiKey: 'x' }, { key: 'x' }, { 'X-API-Key': 'x' }, { api_key: 'x' }, { ai: { token: 'x' } }, { registry: { Password: 'x' } }, { secret: 1 }]) {
      assert.match(problemsOf(raw), /ключа API и других секретов/, JSON.stringify(raw))
    }
  })

  it('значение, похожее на ключ портала, отвергается где бы оно ни стояло', () => {
    assert.match(problemsOf({ objectFolders: { [OBJECT_ID]: 'osp_Ab12Cd34Ef56Gh78' } }), /похоже на ключ/)
    assert.match(problemsOf({ ai: { args: ['--key', 'osp_Ab12Cd34Ef56Gh78'] } }), /похоже на ключ/)
    assert.match(problemsOf({ apiBase: 'https://tender.su10.ru/api?key=osp_Ab12Cd34Ef56Gh78' }), /ключ/)
  })

  it('одновременных скачиваний не больше четырёх', () => {
    assert.match(problemsOf({ downloads: 5 }), /не больше 4/)
    assert.match(problemsOf({ downloads: 0 }), /downloads/)
    assert.match(problemsOf({ downloads: '4' }), /downloads/)
    assert.deepEqual(validateConfig({ downloads: 4 }).problems, [])
  })

  it('интервал опроса — целые минуты от 1 до 1440', () => {
    for (const bad of [0, -1, 1.5, '5', 1441, null]) assert.match(problemsOf({ pollMinutes: bad }), /pollMinutes/, String(bad))
  })

  it('таблица папок объектов: UUID и безопасное имя папки', () => {
    assert.match(problemsOf({ objectFolders: { 'не-uuid': 'A' } }), /не ID объекта/)
    for (const bad of ['', '..', 'a/b', 'a\\b', 'a:b', 'a*', 'конец.', 'конец. ', 'x'.repeat(121), 'a\u0001b', 5]) {
      assert.match(problemsOf({ objectFolders: { [OBJECT_ID]: bad } }), /имя папки/, JSON.stringify(bad))
    }
    assert.match(problemsOf({ objectFolders: [] }), /objectFolders/)
    // Пробелы по краям срезаются, имя остаётся рабочим.
    assert.deepEqual(validateConfig({ objectFolders: { [OBJECT_ID]: '  1. Кинг ' } }).config.objectFolders, { [OBJECT_ID]: '1. Кинг' })
  })

  it('корень архива — полный путь', () => {
    assert.match(problemsOf({ root: 'относительная\\папка' }), /полный путь/)
    assert.match(problemsOf({ root: '' }), /root/)
    assert.deepEqual(validateConfig({ root: '/srv/archive' }).problems, [])
    assert.deepEqual(validateConfig({ root: 'D:\\Архив' }).problems, [])
  })

  it('прокси: адрес без имени и пароля', () => {
    assert.match(problemsOf({ proxy: 'http://u:p@proxy:3128' }), /пароль/)
    assert.match(problemsOf({ proxy: 'socks5://proxy:1080' }), /http/)
    assert.match(problemsOf({ proxy: 5 }), /proxy/)
    assert.equal(validateConfig({ proxy: null }).config.proxy, null)
    assert.deepEqual(proxyEnv({ proxy: 'http://proxy:3128' }), { HTTPS_PROXY: 'http://proxy:3128', HTTP_PROXY: 'http://proxy:3128', NODE_USE_ENV_PROXY: '1' })
    assert.deepEqual(proxyEnv({ proxy: null }), {})
  })

  it('блок ИИ: этапы доски, триггеры, список аргументов, таймаут', () => {
    assert.match(problemsOf({ ai: { statuses: ['new', 'бред'] } }), /ai.statuses/)
    assert.match(problemsOf({ ai: { triggers: ['status'] } }), /ai.triggers/)
    assert.match(problemsOf({ ai: { args: 'x' } }), /ai.args/)
    assert.match(problemsOf({ ai: { command: '' } }), /ai.command/)
    assert.match(problemsOf({ ai: { timeoutMin: 0 } }), /ai.timeoutMin/)
    assert.match(problemsOf({ ai: 5 }), /ai/)
    assert.deepEqual(validateConfig({ ai: { statuses: [] } }).problems, [])
  })

  it('ai.command — только полный путь: имя без пути Windows ищет сначала в папке заявки, где команда запускается', () => {
    const win = (command) => validateConfig({ ai: { command } }, { platform: 'win32' })
    for (const ok of ['C:\\Tools\\ai.exe', 'D:/Tools/ai.exe', '\\\\srv\\share\\ai.exe']) assert.deepEqual(win(ok).problems, [], ok)
    for (const bad of ['ai.exe', '.\\ai.exe', 'tools\\ai.exe', 'C:ai.exe', 'cmd']) {
      assert.match(win(bad).problems.join('\n'), /ai\.command: нужен полный путь.*C:\\Tools\\ai\.exe/, bad)
      assert.equal(win(bad).config, null, bad)
    }
    const posix = (command) => validateConfig({ ai: { command } }, { platform: 'linux' })
    assert.deepEqual(posix('/opt/tools/ai').problems, [])
    for (const bad of ['ai', './ai', 'tools/ai', 'C:\\Tools\\ai.exe']) assert.match(posix(bad).problems.join('\n'), /ai\.command: нужен полный путь.*\/opt\/tools\/ai/, bad)
    assert.deepEqual(validateConfig({ ai: { command: null } }, { platform: 'win32' }).problems, [], 'команда не задана — очередь копится')
  })

  it('ai.args — только подстановки {requestId} и {requestNumber}: пути и имена из данных портала в аргументы не попадают', () => {
    const check = (args) => validateConfig({ ai: { args } })
    assert.deepEqual(check(['--id={requestId}', '{requestNumber}', '--json={"a":1}', '{}', 'без подстановок']).problems, [])
    for (const name of ['requestDir', 'resultDir', 'objectName', 'неизвестно', 'HOME']) {
      const out = check([`--x={${name}}`])
      assert.match(out.problems.join('\n'), new RegExp(`ai\\.args\\[0\\]: подстановка \\{${name}\\} не допускается — в аргументах только \\{requestId\\} и \\{requestNumber\\}.*OSP_REQUEST_DIR`), name)
      assert.equal(out.config, null, name)
    }
    assert.match(check(['ok', '{requestId}', '{resultDir}']).problems.join('\n'), /ai\.args\[2\]/, 'номер аргумента в замечании')
  })

  it('триггеры ИИ: card и history допустимы (по умолчанию выключены), порядок и повторы не важны', () => {
    const { config, problems } = validateConfig({ ai: { triggers: ['history', 'card', 'files', 'card'] } })
    assert.deepEqual(problems, [])
    assert.deepEqual(config.ai.triggers, ['history', 'card', 'files'])
    assert.deepEqual(defaultConfig().ai.triggers, ['files', 'messages'])
  })

  it('markOfTheWeb: по умолчанию включена; true или false; другое значение отклоняется', () => {
    assert.equal(validateConfig({}).config.markOfTheWeb, true)
    assert.equal(validateConfig({ markOfTheWeb: false }).config.markOfTheWeb, false)
    assert.equal(validateConfig({ markOfTheWeb: true }).config.markOfTheWeb, true)
    assert.match(problemsOf({ markOfTheWeb: 'yes' }), /markOfTheWeb/)
    assert.deepEqual(validateConfig({ markOfTheWeb: false }).warnings, [], 'поле известно')
  })

  it('registry.allDs — только true или false', () => {
    assert.match(problemsOf({ registry: { allDs: 'yes' } }), /allDs/)
    assert.match(problemsOf({ registry: 1 }), /allDs/)
  })

  it('все замечания приходят разом', () => {
    const { problems } = validateConfig({ pollMinutes: 0, downloads: 9, apiKey: 'x' })
    assert.ok(problems.length >= 3, problems.join('\n'))
  })

  it('настройки — JSON-объект', () => {
    for (const raw of [null, [], 'x', 5]) assert.equal(validateConfig(raw).config, null)
  })
})

describe('Настройки: папка данных и файл', () => {
  it('в Windows данные лежат в %LOCALAPPDATA%\\osp-doc-sync (план, п. 6.2)', () => {
    const paths = resolvePaths({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' } })
    assert.equal(paths.dataDir, 'C:\\Users\\u\\AppData\\Local\\osp-doc-sync')
    assert.equal(paths.configFile, 'C:\\Users\\u\\AppData\\Local\\osp-doc-sync\\config.json')
    assert.equal(paths.keyFile, 'C:\\Users\\u\\AppData\\Local\\osp-doc-sync\\key.dpapi')
    assert.equal(paths.logDir, 'C:\\Users\\u\\AppData\\Local\\osp-doc-sync\\logs')
    assert.equal(paths.statusFile, 'C:\\Users\\u\\AppData\\Local\\osp-doc-sync\\status.json')
  })

  it('без LOCALAPPDATA в Windows берётся AppData\\Local профиля', () => {
    const paths = resolvePaths({ platform: 'win32', env: {}, homedir: 'C:\\Users\\u' })
    assert.equal(paths.dataDir, 'C:\\Users\\u\\AppData\\Local\\osp-doc-sync')
  })

  it('папку данных можно переопределить: аргументом и OSP_DOC_SYNC_HOME', () => {
    assert.equal(resolvePaths({ dataDir: '/x/data', platform: 'linux' }).configFile, '/x/data/config.json')
    assert.equal(resolvePaths({ env: { OSP_DOC_SYNC_HOME: '/y/home' }, platform: 'linux' }).dataDir, '/y/home')
    assert.equal(resolvePaths({ dataDir: '/x/data', env: { OSP_DOC_SYNC_HOME: '/y' }, platform: 'linux' }).dataDir, '/x/data')
  })

  it('loadConfig читает файл, проверяет и отказывает с понятным текстом', async () => {
    const dirs = makeDirs()
    try {
      await assert.rejects(loadConfig({ dataDir: dirs.dataDir }), (err) => err instanceof ConfigError && /файла настроек нет/.test(err.message) && err.message.includes(path.join(dirs.dataDir, 'config.json')))
      fs.writeFileSync(path.join(dirs.dataDir, 'config.json'), '{ не json')
      await assert.rejects(loadConfig({ dataDir: dirs.dataDir }), (err) => err instanceof ConfigError && /JSON/.test(err.message))
      fs.writeFileSync(path.join(dirs.dataDir, 'config.json'), JSON.stringify({ root: dirs.root, apiKey: 'x', downloads: 9 }))
      await assert.rejects(loadConfig({ dataDir: dirs.dataDir }), (err) => err instanceof ConfigError && err.problems.length >= 2)
      fs.writeFileSync(path.join(dirs.dataDir, 'config.json'), JSON.stringify({ root: dirs.root, apiBase: 'http://127.0.0.1:9/api/doc-review/v1', extra: 1 }))
      const loaded = await loadConfig({ dataDir: dirs.dataDir })
      assert.equal(loaded.config.root, dirs.root)
      assert.equal(loaded.paths.dataDir, dirs.dataDir)
      assert.equal(loaded.warnings.length, 1)
    } finally {
      dirs.cleanup()
    }
  })
})

describe('Настройки: «ИИ-анализ»', () => {
  const root = process.platform === 'win32' ? 'D:\\Архив' : '/srv/archive'

  it('по умолчанию выключен, и прежний автозапуск ИИ работает как раньше', () => {
    const { config } = validateConfig({})
    assert.deepEqual(config.analysis, { enabled: false, dir: null, timeoutMin: 60 })
    assert.deepEqual(config.ai.triggers, ['files', 'messages'])
    assert.deepEqual(validateConfig({ ai: { command: AI_EXE } }).problems, [])
  })

  it('включённый анализ выключает автозапуск по файлам и сообщениям, а ai.command вместе с ним — ошибка настроек', () => {
    const { config, problems } = validateConfig({ root, analysis: { enabled: true }, ai: { triggers: ['files', 'messages'] } })
    assert.deepEqual(problems, [])
    assert.deepEqual(config.ai.triggers, [])
    const clash = validateConfig({ root, analysis: { enabled: true }, ai: { command: AI_EXE } })
    assert.equal(clash.config, null)
    assert.match(clash.problems.join('\n'), /ai\.command: не задаётся вместе с analysis\.enabled/)
  })

  it('неверные поля отклоняются; рабочая папка не пересекается с архивом', () => {
    assert.match(problemsOf({ analysis: 1 }), /analysis: нужен объект/)
    assert.match(problemsOf({ analysis: { enabled: 'да' } }), /analysis\.enabled/)
    assert.match(problemsOf({ analysis: { dir: 'рядом' } }), /analysis\.dir/)
    assert.match(problemsOf({ analysis: { timeoutMin: 0 } }), /analysis\.timeoutMin/)
    for (const dir of [root, `${root}${path.sep}анализ`, path.dirname(root)]) {
      assert.match(problemsOf({ root, analysis: { enabled: true, dir } }), /корнем архива/, dir)
    }
    assert.ok(foldersOverlap('D:\\Архив', 'd:\\архив\\x'))
    assert.ok(!foldersOverlap('D:\\Архив', 'D:\\Архив анализа'))
  })

  it('loadConfig подставляет рабочую папку по умолчанию и не даёт ей пересечься с папкой ключа', async () => {
    const dirs = makeDirs()
    try {
      const file = path.join(dirs.dataDir, 'config.json')
      const env = { XDG_DATA_HOME: dirs.base, LOCALAPPDATA: dirs.base }
      fs.writeFileSync(file, JSON.stringify({ root: dirs.root, analysis: { enabled: true } }))
      const loaded = await loadConfig({ dataDir: dirs.dataDir, env })
      assert.equal(loaded.config.analysis.dir, path.join(dirs.base, 'osp-ai-analysis'))
      for (const dir of [dirs.dataDir, path.join(dirs.dataDir, 'анализ'), dirs.base]) {
        fs.writeFileSync(file, JSON.stringify({ root: dirs.root, analysis: { enabled: true, dir } }))
        await assert.rejects(loadConfig({ dataDir: dirs.dataDir, env }), (err) => err instanceof ConfigError && /analysis\.dir/.test(err.message), dir)
      }
    } finally {
      dirs.cleanup()
    }
  })
})
