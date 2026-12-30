// Список пропущенных тестов из журнала `node --test`: название и причина, сгруппированы по причине.
// Нужен pre-push: пропуск — не проверка, а счётчик «skipped» наборы (describe с skip) не считает вовсе,
// поэтому разбираются сами строки. Понимает оба вывода Node: tap (по умолчанию без терминала в Node 22) и spec.
// Запуск: node scripts/test-skips.mjs <журнал>. Нет пропусков — ничего не печатает. Код выхода от пропусков не зависит.
import fs from 'node:fs'
import { stripVTControlCharacters } from 'node:util'

// В tap решётка в названии и причине экранирована, перевод строки записан как «\\n».
const unescapeTap = (s) => s.replace(/\\\\n/g, ' ').replace(/\\([\\#])/g, '$1')

const byReason = new Map()
let listed = 0
let counted = 0
for (const line of stripVTControlCharacters(fs.readFileSync(process.argv[2], 'utf8')).split(/\r?\n/)) {
  const total = /^(?:#|ℹ) skipped (\d+)$/.exec(line)
  if (total) counted += Number(total[1])
  const tap = /^\s*ok \d+ - (.*?) # SKIP(?: (.*))?$/.exec(line)
  const spec = !tap && /^\s*﹣ (.*) \([\d.]+ms\) # (.*)$/.exec(line)
  if (!tap && !spec) continue
  const name = tap ? unescapeTap(tap[1]) : spec[1]
  const raw = tap ? unescapeTap(tap[2] ?? '') : spec[2] === 'SKIP' ? '' : spec[2]
  const reason = raw.trim() || 'причина не указана'
  if (!byReason.has(reason)) byReason.set(reason, [])
  byReason.get(reason).push(name)
  listed += 1
}

for (const [reason, names] of byReason) {
  console.log(`  ${reason}:`)
  for (const name of names) console.log(`    - ${name}`)
}
if (!listed && counted) console.log(`  пропущено тестов: ${counted}, названия из журнала не разобраны`)
