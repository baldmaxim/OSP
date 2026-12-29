// Включение и проверка «ИИ-анализа» на ПК (docs/DOC_SYNC_INSTALL.md, разд. 8).
//
//   analysis-setup  («ИИ-анализ.cmd»): создаёт рабочую папку и файл правил (имеющийся не перезаписывает), кладёт
//                   sidecar.json, ждёт, пока человек включит сайдкар в Antigravity, проводит самопроверку и только после
//                   «ГОТОВО» включает analysis в config.json. «НЕ ГОТОВО» — анализ выключен.
//   analysis-check  («ИИ-анализ — проверка.cmd»): только самопроверка. Нарушение, доказанное диском или сервером, выключает
//                   analysis; без достоверного ответа настройка остаётся как была.
//
// Настройки самого Antigravity ни одна команда не меняет.
import path from 'node:path'
import { foldersOverlap } from './config.js'
import { installedDir, loadInstalledConfig, restartTask } from './install.js'
import { LIMITS_TEXT, SELFCHECK_TIMINGS, runSelfCheck, waitForSidecar } from './selfcheck.js'
import { SIDECAR_NAME, sidecarConfig, sidecarFile } from './sidecar-config.js'
import { atomicWriteFile, readJsonFile } from './util.js'
import { isInteractive } from './windows.js'
import { UserError } from './winkit.js'
import { RULES_FILE, workPaths } from './workdir.js'

const exists = (ctx, file) => ctx.fsp.stat(file).then(() => true, () => false)

// Пишет analysis.enabled, сохраняя остальные поля настроек, и перезапускает задачу, чтобы программа их прочитала.
async function setEnabled(ctx, { paths, config, dest, enabled }) {
  const raw = await readJsonFile(paths.configFile, { fsp: ctx.fsp })
  if ((raw.analysis?.enabled === true) === enabled) return
  const next = { ...raw, analysis: { ...raw.analysis, enabled } }
  await atomicWriteFile(paths.configFile, `${JSON.stringify(next, null, 2)}\n`, { fsp: ctx.fsp })
  if (!(await restartTask(ctx, { root: config.root, paths, dir: dest }))) ctx.warn(`задача «${ctx.scheduler.name}» не найдена: настройка применится при следующем запуске программы.`)
}

function report(ctx, result) {
  ctx.say('')
  if (result.ok) ctx.say('Проверка: ГОТОВО.')
  else {
    ctx.say('Проверка: НЕ ГОТОВО.')
    for (const problem of result.problems) ctx.say(`  - ${problem}`)
  }
  for (const line of LIMITS_TEXT) ctx.say(line)
}

export async function runAnalysisSetup(options, ctx) {
  const { config, paths } = await loadInstalledConfig(ctx)
  if (config.ai.command) {
    throw new UserError(`В настройках задана своя команда проверки ИИ (ai.command): вместе с «ИИ-анализом» она не работает. Уберите ai.command из ${paths.configFile} и запустите ИИ-анализ.cmd ещё раз.`)
  }
  const dest = await installedDir(ctx, paths, options)
  const template = path.join(dest, 'app', 'sidecar', RULES_FILE)
  if (!(await exists(ctx, path.join(dest, 'node.exe'))) || !(await exists(ctx, template))) {
    throw new UserError(`В папке «${dest}» нет программы с «ИИ-анализом». Сначала обновите программу: Установить.cmd из нового архива.`)
  }
  const dir = config.analysis.dir
  for (const [other, what] of [[config.root, 'корнем архива'], [paths.dataDir, 'папкой настроек и ключа'], [dest, 'папкой программы']]) {
    if (foldersOverlap(dir, other)) throw new UserError(`Рабочая папка анализа «${dir}» пересекается с ${what} («${other}»). Укажите другую в config.json, поле analysis.dir.`)
  }
  let sidecar
  try {
    sidecar = sidecarConfig({ installDir: dest, dir, root: config.root })
  } catch (err) {
    throw new UserError(err.message)
  }

  const work = workPaths(dir)
  await ctx.fsp.mkdir(work.jobs, { recursive: true })
  await ctx.fsp.mkdir(work.outputs, { recursive: true })
  await ctx.fsp.mkdir(work.rules, { recursive: true })
  if (!(await exists(ctx, work.rulesFile))) await ctx.fsp.copyFile(template, work.rulesFile)
  const file = sidecarFile({ env: ctx.env })
  await ctx.fsp.mkdir(path.dirname(file), { recursive: true })
  await atomicWriteFile(file, `${JSON.stringify(sidecar, null, 2)}\n`, { fsp: ctx.fsp })

  ctx.say(`Рабочая папка: ${dir}`)
  ctx.say(`Правила анализа: ${work.rulesFile}`)
  ctx.say(`Описание сайдкара: ${file}`)
  ctx.say('')
  ctx.say(`Теперь откройте приложение Antigravity и включите сайдкар «${SIDECAR_NAME}».`)
  ctx.say('Если он уже был включён, выключите и включите его снова (или перезапустите Antigravity).')
  if (isInteractive(ctx.stdin)) await ctx.readLine({ stdin: ctx.stdin, stdout: ctx.stdout, prompt: 'Когда включите, нажмите Enter: ' })
  ctx.say('Жду отметку сайдкара (до 2 минут)…')

  const times = { ...SELFCHECK_TIMINGS, ...ctx.deps.selfCheck }
  const result = (await waitForSidecar(ctx, dir, times))
    ? await runSelfCheck(ctx, { config, paths, dir })
    : { ok: false, problems: [`сайдкар «${SIDECAR_NAME}» не отвечает: проверьте, что Antigravity открыт и сайдкар включён.`] }
  report(ctx, result)
  await setEnabled(ctx, { paths, config, dest, enabled: result.ok })
  ctx.say('')
  if (result.ok) {
    ctx.say('«ИИ-анализ» включён: запросы из портала будут выполняться, пока открыт Antigravity.')
    return 0
  }
  ctx.say('«ИИ-анализ» выключен. Устраните причины и запустите ИИ-анализ.cmd ещё раз.')
  return 1
}

export async function runAnalysisCheck(options, ctx) {
  const { config, paths } = await loadInstalledConfig(ctx)
  const dir = config.analysis.dir
  if (!(await exists(ctx, workPaths(dir).rulesFile))) throw new UserError('«ИИ-анализ» на этом компьютере ещё не настраивали: запустите ИИ-анализ.cmd.')
  const result = await runSelfCheck(ctx, { config, paths, dir })
  report(ctx, result)
  if (result.ok) return 0
  if (!config.analysis.enabled) return 1
  ctx.say('')
  if (result.proven) {
    await setEnabled(ctx, { paths, config, dest: await installedDir(ctx, paths, options), enabled: false })
    ctx.say('Нарушение подтверждено: «ИИ-анализ» выключен. Устраните причину и запустите ИИ-анализ.cmd.')
  } else {
    ctx.say('Настройка не изменена: «ИИ-анализ» остаётся включённым, нарушение не подтверждено. Чтобы выключить его до исправления, запустите ИИ-анализ.cmd: при «НЕ ГОТОВО» он выключит анализ.')
  }
  return 1
}
