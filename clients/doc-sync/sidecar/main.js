// Сайдкар Antigravity «ОСП — ИИ-анализ» (docs/DOC_CHECK_AI.md, разд. 4): передаёт ИИ задания, которые программа на ПК кладёт
// в рабочую папку. Запускает его Antigravity: node.exe app\sidecar\main.js --dir <рабочая папка>.
// Ни ключа, ни адреса портала у сайдкара нет: он не загружает secret.js, api.js и config.js (проверяется тестом).
// --beat-ms и --scan-ms — паузы для тестов.
import path from 'node:path'
import { createLogger } from '../lib/log.js'
import { createSidecar } from './service.js'

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 2) {
    const name = { '--dir': 'dir', '--beat-ms': 'beatMs', '--scan-ms': 'scanMs' }[argv[i]]
    if (!name || argv[i + 1] === undefined) return null
    out[name] = name === 'dir' ? argv[i + 1] : Number(argv[i + 1])
  }
  return out.dir && path.isAbsolute(out.dir) ? out : null
}

const options = parseArgs(process.argv.slice(2))
if (!options) {
  process.stderr.write('Использование: main.js --dir <рабочая папка, полный путь>\n')
  process.exit(2)
}

// Папка данных сайдкара: её даёт Antigravity; без неё — рабочий каталог (папка сайдкара).
const stateDir = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR || process.cwd()
const log = createLogger({ dir: path.join(stateDir, 'logs') })
const { dir, ...timings } = options
const sidecar = createSidecar({ dir, stateDir, log, timings })

let stopping = false
const stop = () => {
  if (stopping) return
  stopping = true
  log.info('sidecar_stopped')
  void sidecar.stop().finally(() => process.exit(0))
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)

await sidecar.start()
log.info('sidecar_started')
