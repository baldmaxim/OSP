// Отдельный процесс для office-text.js: запускает analysis-texts.js. Аргументы — путь файла и имя документа; текст — в stdout,
// причина отказа — в stderr (без пути: в нём имя документа), код выхода 1.
import fs from 'node:fs'
import { officeText } from './office-text.js'

try {
  process.stdout.write(await officeText(process.argv[3], fs.readFileSync(process.argv[2])))
} catch (err) {
  process.stderr.write(err?.path ? String(err.code) : String(err?.message ?? err))
  process.exitCode = 1
}
