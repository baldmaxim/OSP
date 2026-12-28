// Задача Планировщика Windows (план, п. 6.4): сборка текста действия и подстановки в шаблон windows/task.xml.
//
// Действие задачи — powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -Command "<сценарий>". Используется
// -Command, а не файл сценария, поэтому политика выполнения скриптов запуск не блокирует. Сценарий:
//   1. читает proxy из config.json (явно в UTF-8: Windows PowerShell 5.1 без указания читает файл в кодировке ANSI)
//      и, если он задан, выставляет HTTPS_PROXY, HTTP_PROXY и NODE_USE_ENV_PROXY — до запуска node.exe: Node читает
//      переменные прокси при старте и в уже работающем процессе их не подхватывает (проверено: переменная, заданная
//      внутри процесса после старта, на fetch не влияет). Так правка proxy в config.json действует при ближайшем
//      запуске задачи, без переустановки;
//   2. запускает node.exe с --use-system-ca (корпоративная проверка TLS через хранилище Windows) и --use-env-proxy
//      (учёт HTTPS_PROXY из окружения; без переменных флаг ничего не меняет);
//   3. возвращает код выхода программы Планировщику (exit $LASTEXITCODE).
// Учётных данных прокси здесь нет: настройки их не принимают (config.js), Node не умеет NTLM/Kerberos-прокси.
// Ключа API в задаче нет вовсе: он лежит в key.dpapi и расшифровывается самой программой.
//
// Файл для `schtasks /Create /XML` — UTF-16 LE с меткой порядка байтов: так его принимает schtasks.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

export const TASK_TEMPLATE_URL = new URL('../windows/task.xml', import.meta.url)

export const escapeXml = (text) => String(text)
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&apos;')

// Строка в одинарных кавычках PowerShell: апостроф удваивается, остальное — буквально ($ и ` не раскрываются). PowerShell
// считает кавычками строки и типографские апострофы U+2018…U+201B (‘ ’ ‚ ‛): имя папки с «’» иначе оборвало бы строку.
export const psQuote = (text) => `'${String(text).replace(/['\u2018-\u201b]/g, (c) => c + c)}'`

// В пути установки нельзя % (Планировщик раскрывает переменные окружения в аргументах) и " (ломает кавычки аргумента).
export function unsafePathProblem(p) {
  if (/[%"]/.test(p)) return 'в пути не должно быть знаков % и "'
  if (/[\0\r\n]/.test(p)) return 'в пути недопустимые управляющие знаки'
  return null
}

// Сценарий -Command (одна строка, без двойных кавычек).
export function taskScript({ nodeExe, appScript, configFile, dataDirOverride = null }) {
  const home = dataDirOverride ? `$env:OSP_DOC_SYNC_HOME=${psQuote(dataDirOverride)};` : ''
  const proxy = `$p=$null;try{$p=(Get-Content -Raw -ErrorAction SilentlyContinue -Encoding UTF8 -LiteralPath ${psQuote(configFile)}|ConvertFrom-Json).proxy}catch{};`
    + "if($p -is [string] -and $p){$env:HTTPS_PROXY=$p;$env:HTTP_PROXY=$p;$env:NODE_USE_ENV_PROXY='1'};"
  return `${home}${proxy}& ${psQuote(nodeExe)} --use-system-ca --use-env-proxy ${psQuote(appScript)} run; exit $LASTEXITCODE`
}

export const taskArguments = (script) => `-NoProfile -NonInteractive -WindowStyle Hidden -Command "${script}"`

// Подставляет значения в шаблон. Каждое значение экранируется для XML; остаток неподставленных меток — ошибка.
export function renderTaskXml(template, values) {
  const out = String(template).replace(/\{\{([A-Z_]+)\}\}/g, (all, name) => {
    if (!(name in values)) throw new Error(`В шаблоне задачи нет значения для {{${name}}}`)
    return escapeXml(values[name])
  })
  const left = /\{\{[A-Z_]+\}\}/.exec(out)
  if (left) throw new Error(`В шаблоне задачи осталась метка ${left[0]}`)
  return out
}

// Запускает ли задача эту программу: одно действие — powershell, и в нём app\bin\doc-sync.js … run. Текст — вывод
// `schtasks /Query /XML`; нули убираются на случай UTF-16. Всё остальное, в том числе непрочитанное, — чужая обёртка.
export function ownsTaskXml(xml) {
  const text = String(xml).replaceAll('\0', '')
  const actions = /<Actions\b[^>]*>([\s\S]*?)<\/Actions>/.exec(text)?.[1] ?? ''
  const exec = /^\s*<Exec>([\s\S]*)<\/Exec>\s*$/.exec(actions)?.[1]
  if (!exec || exec.includes('<Exec>')) return false
  const command = /<Command>([^<]*)<\/Command>/.exec(exec)?.[1].trim() ?? ''
  const args = /<Arguments>([^<]*)<\/Arguments>/.exec(exec)?.[1] ?? ''
  return /powershell(\.exe)?$/i.test(command) && /app[\\/]bin[\\/]doc-sync\.js(?:'|&apos;|&#39;)?\s+run\b/i.test(args)
}

// UTF-16 LE с меткой порядка байтов (FF FE): в таком виде schtasks читает XML, объявленный как encoding="UTF-16".
export const encodeTaskFile = (xml) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(String(xml).replace(/\r?\n/g, '\r\n'), 'utf16le')])

export const readTaskTemplate = (file = fileURLToPath(TASK_TEMPLATE_URL), fsp = fs.promises) => fsp.readFile(file, 'utf8')
