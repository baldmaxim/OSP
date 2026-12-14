#!/usr/bin/env node
// Программа выгрузки заявок ДП/ДС (ТЗ «API выгрузки заявок ДП/ДС», часть Б). Команды:
//
//   once        один цикл опроса (ТЗ, п. 5.3) и выход
//   run         цикл каждые pollMinutes до сигнала остановки (SIGINT, SIGTERM, SIGBREAK); корректно завершает цикл
//   status, check, set-key, objects, install, uninstall — появятся на следующих этапах (сообщение об этом выводится)
//
// Переменная OSP_DOC_SYNC_HOME переопределяет папку данных (по умолчанию %LOCALAPPDATA%\osp-doc-sync).
// Ключ API в аргументах командной строки не принимается и не печатается.
//
// Коды выхода: 0 — готово, 1 — ошибка или неполный цикл, 2 — неверная команда, 3 — опрос остановлен (ключ не принят),
// 4 — уже запущена другая копия.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig, ConfigError } from '../lib/config.js'
import { createDpapiSecretStore } from '../lib/secret.js'
import { EXIT, runLoop, runOnce } from '../lib/runner.js'
import { VERSION } from '../lib/version.js'

const STUBS = {
  status: 'будет на этапе 7 (состояние, очередь ИИ)',
  objects: 'будет на этапе 6 (папки объектов)',
  check: 'будет на этапе 8 (проверка ключа, TLS, прокси, записи в корень)',
  'set-key': 'будет на этапе 8 (ввод ключа без отображения, DPAPI)',
  install: 'будет на этапе 8 (установка, задача Планировщика)',
  uninstall: 'будет на этапе 8 (удаление задачи и программы)',
}

const HELP = `osp-doc-sync ${VERSION} — выгрузка заявок на проверку ДП/ДС

Использование: doc-sync <команда>

  once        один цикл опроса и выход
  run         опрос каждые pollMinutes минут до остановки (Ctrl+C, SIGTERM)
  status      состояние (этап 7)
  objects     папки объектов (этап 6)
  check       проверка ключа, TLS, прокси (этап 8)
  set-key     задать или сменить ключ API (этап 8)
  install     установить и зарегистрировать задачу (этап 8)
  uninstall   удалить задачу и программу (этап 8)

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
  if (STUBS[command]) {
    stderr.write(`Команда «${command}»: ${STUBS[command]}.\n`)
    return EXIT.ERROR
  }
  if (command !== 'once' && command !== 'run') {
    stderr.write(`Неизвестная команда «${command}». Справка: doc-sync help\n`)
    return EXIT.USAGE
  }
  if (rest.length) {
    stderr.write('Команда не принимает аргументов. Ключ API в командной строке не передаётся (его задаёт команда set-key).\n')
    return EXIT.USAGE
  }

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
    const opts = { config, paths, secret, env, signal: abort.signal, fetchImpl: deps.fetchImpl, sleep: deps.sleep, now: deps.now, apply: deps.apply, reconcile: deps.reconcile, apiOptions: deps.apiOptions, pollMs: deps.pollMs }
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

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isEntry) {
  main().then((code) => { process.exitCode = code }, (err) => {
    process.stderr.write(`Ошибка: ${err?.message ?? err}\n`)
    process.exitCode = EXIT.ERROR
  })
}
