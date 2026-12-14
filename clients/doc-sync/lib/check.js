// Команда `doc-sync check` (план, п. 6.6): проверка ключа, TLS, прокси, записи в корень архива и состояния задачи.
// Ничего не меняет, кроме своего временного файла в корне архива (создаётся и сразу удаляется). Код выхода 0 — ошибок нет
// (предупреждения допустимы), 1 — есть ошибки. Каждая проверка печатает одну строку: [ОК], [ВНИМАНИЕ] или [ОШИБКА].
import path from 'node:path'
import { ConfigError, loadConfig, proxyActive } from './config.js'
import { readJsonFile } from './util.js'
import { VERSION } from './version.js'
import { KeyRejectedError, describeKey, hasSystemCa, lockIsFree, probeRoot, rootProblem, verifyKey } from './winkit.js'

// Адрес прокси для показа: имени и пароля в нём быть не должно (config.js их не принимает), но на всякий случай маскируем.
const showProxy = (value) => String(value).replace(/\/\/[^/@]*@/, '//***@')

export async function runCheck(options, ctx) {
  let errors = 0
  let warnings = 0
  const ok = (text) => ctx.say(`[ОК]        ${text}`)
  const warn = (text) => { warnings++; ctx.say(`[ВНИМАНИЕ] ${text}`) }
  const fail = (text) => { errors++; ctx.say(`[ОШИБКА]   ${text}`) }

  ctx.say(`Проверка программы osp-doc-sync ${VERSION}.`)

  // 1. Настройки.
  let loaded = null
  try {
    loaded = await loadConfig({ env: ctx.env })
    ok(`Настройки: ${loaded.paths.configFile}`)
    for (const note of loaded.warnings) warn(`Настройки: ${note}`)
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err
    fail(`${err.message}\n            Установите программу (Установить.cmd) или исправьте файл.`)
  }
  const marker = loaded ? await readJsonFile(path.join(loaded.paths.dataDir, 'install.json'), { fsp: ctx.fsp }).catch(() => null) : null
  if (marker?.version && marker.version !== VERSION) warn(`Установлена версия ${marker.version}, а запущена ${VERSION}: обновите программу (Установить.cmd из нового архива).`)

  // 2. Ключ и связь с порталом (по тому же вызову проверяются TLS и прокси).
  if (loaded) {
    const { config, paths } = loaded
    let key = null
    try {
      key = await ctx.secretFor(paths).load()
      if (key) ok(`Ключ расшифрован (${paths.keyFile})`)
      else fail('Ключ не задан. Выполните Сменить ключ.cmd.')
    } catch (err) {
      fail(`${err.message}\n            Ключ шифруется для учётной записи Windows, под которой его задали; задайте его заново: Сменить ключ.cmd.`)
    }

    ctx.say(`            Адрес API: ${config.apiBase}`)
    ctx.say(`            Прокси: ${config.proxy ? showProxy(config.proxy) : 'не задан'}${config.proxy && !proxyActive({ env: ctx.env, execArgv: ctx.execArgv }) ? ' (в этом запуске не включён: --use-env-proxy)' : ''}`)
    ctx.say(`            Проверка сертификатов: ${hasSystemCa(ctx) ? 'по хранилищу Windows (--use-system-ca)' : 'встроенный список Node.js (запуск без --use-system-ca)'}`)

    if (key) {
      try {
        const info = await verifyKey(ctx, { apiBase: config.apiBase, key })
        ok(`Портал принял ключ ${describeKey(info)}; раздел «Заявки на проверку ДП/ДС: выгрузка» есть`)
        ok('TLS и соединение: портал доступен, сертификат принят')
      } catch (err) {
        if (err.kind === 'tls') fail(`TLS: ${err.message}`)
        else if (err instanceof KeyRejectedError) fail(`${err.message}\n            Выпустите новый ключ и выполните Сменить ключ.cmd.`)
        else if (err.kind === 'network') fail(err.message)
        else if (err.name === 'UserError') fail(err.message)
        else throw err
      }
    }

    // 3. Запись в корень архива.
    try {
      await probeRoot(ctx, config.root)
      ok(`Запись в корень архива: ${config.root}`)
    } catch (err) {
      fail(rootProblem(err, config.root))
    }

    // 4. Задача Планировщика и процесс.
    try {
      const task = await ctx.scheduler.query()
      if (task.exists) {
        ok(`Задача Планировщика «${ctx.scheduler.name}» есть`)
        if (await lockIsFree(ctx, config.root)) warn('Задача есть, но программа сейчас не работает (ПК только что включён, вход не выполнен или программа остановилась): смотрите Состояние.cmd и журнал.')
        else ok('Программа работает (архив занят процессом выгрузки)')
      } else {
        fail(`Задачи Планировщика «${ctx.scheduler.name}» нет: запустите Установить.cmd.`)
      }
    } catch (err) {
      fail(`Планировщик задач недоступен: ${err.message}`)
    }
    ctx.say(`            Журнал: ${paths.logDir}`)
  }

  ctx.say('')
  ctx.say(errors ? `Итог: ошибок ${errors}${warnings ? `, предупреждений ${warnings}` : ''}.` : `Итог: ошибок нет${warnings ? `, предупреждений ${warnings}` : ''}.`)
  return errors ? 1 : 0
}
