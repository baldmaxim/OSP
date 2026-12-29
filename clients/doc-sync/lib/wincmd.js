// Команды Windows (install, set-key, restart, check, uninstall, analysis-setup, analysis-check): разбор параметров, запуск с нужными флагами сети и коды выхода.
// lib/cli.js только передаёт сюда команду; сами команды — install.js, check.js и analysis-setup.js. Коды выхода те же, что у остальных
// команд: 0 — готово, 1 — ошибка, 2 — неверные параметры.
import { readJsonFile } from './util.js'
import { resolvePaths } from './config.js'
import { runCheck } from './check.js'
import { runAnalysisCheck, runAnalysisSetup } from './analysis-setup.js'
import { runInstall, runRestart, runSetKey, runUninstall } from './install.js'
import { EXIT } from './runner.js'
import { PromptCancelled, WindowsError } from './windows.js'
import { UserError, defaultRelaunch, makeContext, parseOptions, relaunchPlan } from './winkit.js'

export const WINDOWS_COMMANDS = new Set(['install', 'set-key', 'restart', 'check', 'uninstall', 'analysis-setup', 'analysis-check'])

// Команды, которые ходят на портал, запускаются с --use-system-ca и --use-env-proxy (см. winkit.relaunchPlan).
const NETWORK_COMMANDS = new Set(['install', 'set-key', 'check'])

const RUNNERS = {
  install: runInstall, 'set-key': runSetKey, restart: runRestart, check: runCheck, uninstall: runUninstall,
  'analysis-setup': runAnalysisSetup, 'analysis-check': runAnalysisCheck,
}

export async function runWindowsCommand(command, args, { env = process.env, stdout = process.stdout, stderr = process.stderr, deps = {} } = {}) {
  const parsed = parseOptions(command, args)
  if (parsed.error) {
    stderr.write(`${parsed.error}\n`)
    return EXIT.USAGE
  }
  const ctx = makeContext({ env, stdout, stderr, deps })
  if (ctx.platform !== 'win32') {
    stderr.write(`Команда «${command}» работает только в Windows (установка, Планировщик задач, DPAPI).\n`)
    return EXIT.ERROR
  }
  try {
    if (NETWORK_COMMANDS.has(command)) {
      const proxy = parsed.options.proxy ?? (await readJsonFile(resolvePaths({ env }).configFile, { fsp: ctx.fsp }).catch(() => null))?.proxy ?? null
      const plan = relaunchPlan(ctx, { command, args, proxy: typeof proxy === 'string' ? proxy : null })
      if (plan) return await (deps.relaunch ?? defaultRelaunch)(plan)
    }
    return await RUNNERS[command](parsed.options, ctx)
  } catch (err) {
    if (err instanceof PromptCancelled) {
      stderr.write('Отменено.\n')
      return EXIT.ERROR
    }
    if (err instanceof UserError || err instanceof WindowsError || err?.name === 'SecretError' || err?.name === 'ConfigError') {
      stderr.write(`${err.message}\n`)
      return EXIT.ERROR
    }
    throw err
  }
}
