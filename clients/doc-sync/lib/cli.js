// Командная строка программы выгрузки заявок ДП/ДС (ТЗ «API выгрузки заявок ДП/ДС», часть Б). Разбор команд живёт здесь,
// а bin/doc-sync.js только вызывает main() безусловно: проверка «запущен ли файл как точка входа» не работает при запуске
// через символьную ссылку или junction (путь argv[1] не совпадает с настоящим) и молча ничего не делала бы. Команды:
//
//   once        один цикл опроса (ТЗ, п. 5.3) и выход
//   run         цикл каждые pollMinutes до сигнала остановки (SIGINT, SIGTERM, SIGBREAK); корректно завершает цикл
//   objects     объекты из буфера: ID, наименование, текущая папка (названия папок задаются в objectFolders настроек)
//   status      состояние по status.json и очереди ИИ (status-command.js); код 3 — опрос остановлен (ключ не принят)
//   install, set-key, restart, check, uninstall   установка на Windows, смена ключа, перезапуск задачи, проверка, удаление
//               (lib/wincmd.js)
//   analysis-setup, analysis-check   включение и проверка «ИИ-анализа» (lib/analysis-setup.js)
//
// Переменная OSP_DOC_SYNC_HOME переопределяет папку данных (по умолчанию %LOCALAPPDATA%\osp-doc-sync).
// Ключ API в аргументах командной строки не принимается и не печатается.
//
// Коды выхода: 0 — готово, 1 — ошибка или неполный цикл, 2 — неверная команда, 3 — опрос остановлен (ключ не принят),
// 4 — уже запущена другая копия.
import { loadConfig, ConfigError } from './config.js'
import { createBuffer } from './buffer.js'
import { formatObjects, listObjects } from './objects.js'
import { createDpapiSecretStore } from './secret.js'
import { EXIT, runLoop, runOnce } from './runner.js'
import { runStatus } from './status-command.js'
import { VERSION } from './version.js'
import { WINDOWS_COMMANDS, runWindowsCommand } from './wincmd.js'

const HELP = `osp-doc-sync ${VERSION} — выгрузка заявок на проверку ДП/ДС

Использование: doc-sync <команда>

  once        один цикл опроса и выход
  run         опрос каждые pollMinutes минут до остановки (Ctrl+C, SIGTERM)
  status      состояние: последний цикл, ошибки, очередь ИИ (код 3 — опрос остановлен)
  objects     объекты из буфера: ID, наименование, папка
  check       проверка ключа, TLS, прокси, записи в корень архива, задачи
  set-key     задать или сменить ключ API (ввод без отображения)
  restart     остановить программу и запустить задачу снова (после правки proxy в настройках)
  install     установить программу и зарегистрировать задачу (--root, --dir, --api-base, --proxy, --proxy-from-env, --key-stdin)
  uninstall   удалить задачу и программу (--dir, --yes — удалить и настройки с ключом)
  analysis-setup  включить «ИИ-анализ»: рабочая папка, сайдкар Antigravity, самопроверка
  analysis-check  только самопроверка «ИИ-анализа»

Папка данных: %LOCALAPPDATA%\\osp-doc-sync или OSP_DOC_SYNC_HOME.
Коды выхода: 0 готово; 1 ошибка; 2 неверная команда; 3 опрос остановлен (ключ не принят); 4 уже запущена другая копия.
`

export async function main(argv = process.argv.slice(2), { env = process.env, stdout = process.stdout, stderr = process.stderr, deps = {} } = {}) {
  const [command, ...rest] = argv
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    stdout.write(HELP)
    return command ? EXIT.OK : EXIT.USAGE
  }
  if (command === '--version' || command === '-v') {
    stdout.write(`${VERSION}\n`)
    return EXIT.OK
  }
  if (WINDOWS_COMMANDS.has(command)) return runWindowsCommand(command, rest, { env, stdout, stderr, deps })
  if (command !== 'once' && command !== 'run' && command !== 'objects' && command !== 'status') {
    stderr.write(`Неизвестная команда «${command}». Справка: doc-sync help\n`)
    return EXIT.USAGE
  }
  if (rest.length) {
    stderr.write('Команда не принимает аргументов. Ключ API в командной строке не передаётся (его задаёт команда set-key).\n')
    return EXIT.USAGE
  }

  // Состояние читает файлы, которые пишет работающая программа: настройки могут быть неверны, замок не нужен.
  if (command === 'status') return (deps.runStatus ?? runStatus)({ env, stdout, loadConfig: deps.loadConfig, isAlive: deps.isAlive, now: deps.now })

  let loaded
  try {
    loaded = await (deps.loadConfig ?? loadConfig)({ env })
  } catch (err) {
    if (err instanceof ConfigError) {
      stderr.write(`${err.message}\n`)
      return EXIT.ERROR
    }
    throw err
  }
  const { config, paths, warnings } = loaded
  for (const warning of warnings ?? []) stderr.write(`Настройки: ${warning}\n`)
  if (command === 'objects') {
    // Только чтение буфера: замок не нужен, записи буфера атомарны.
    const buffer = createBuffer({ root: config.root })
    await buffer.load()
    stdout.write(formatObjects(await listObjects({ config, buffer: buffer.facade() })))
    return EXIT.OK
  }
  const secret = deps.secret ?? createDpapiSecretStore({ file: paths.keyFile })

  const abort = new AbortController()
  const onSignal = (name) => {
    if (abort.signal.aborted) {
      stderr.write('Повторный сигнал: остановка без ожидания.\n')
      process.exit(EXIT.ERROR)
    }
    stderr.write(`Получен сигнал ${name}: останавливаюсь после текущего шага.\n`)
    abort.abort()
  }
  const signals = (deps.signals ?? ['SIGINT', 'SIGTERM', 'SIGBREAK'])
  const handlers = signals.map((name) => [name, () => onSignal(name)])
  const target = deps.processLike ?? process
  for (const [name, handler] of handlers) target.on(name, handler)

  try {
    const onStopRequest = () => {
      stderr.write('Получена команда остановки (stop): останавливаюсь после текущего шага.\n')
      abort.abort()
    }
    const opts = { config, paths, secret, env, signal: abort.signal, onStopRequest, lockAddress: deps.lockAddress, fetchImpl: deps.fetchImpl, sleep: deps.sleep, now: deps.now, apply: deps.apply, reconcile: deps.reconcile, makeApply: deps.makeApply, makeReconcile: deps.makeReconcile, apiOptions: deps.apiOptions, pollMs: deps.pollMs, aiDeps: deps.aiDeps, notifyDeps: deps.notifyDeps, analysisDeps: deps.analysisDeps }
    const outcome = command === 'once' ? await runOnce(opts) : await runLoop(opts)
    if (outcome.exitCode === EXIT.LOCKED) stderr.write(`${outcome.error.message}. Вторая копия не нужна.\n`)
    else if (outcome.exitCode === EXIT.STOPPED) stderr.write(`Опрос остановлен: ${outcome.stopped?.message ?? 'ключ не принят'}\n`)
    else if (command === 'once' && outcome.result) {
      const c = outcome.result.counts
      stdout.write(outcome.outcome === 'not_modified'
        ? 'Изменений на портале нет (304).\n'
        : `Цикл: ${outcome.outcome}. В индексе: заявок ${c.indexRequests}, записей реестра ${c.indexContracts}; принято пакетов ${c.accepted}; ошибок ${outcome.result.errors.length}.\n`)
    }
    return outcome.exitCode
  } finally {
    for (const [name, handler] of handlers) target.off(name, handler)
  }
}
