// Разбор одной выгрузки «Контур.Фокус» в отдельном процессе (запускает runFocusParseChild из child.js).
//
// По образцу supplyParseChild.js / coverThumbChild.js: низкий приоритет, свой потолок памяти (--max-old-space-size
// задаёт родитель), родитель снимает процесс по таймауту. Отличия: байты книги приходят в stdin (не копируются через
// структурное клонирование IPC), пределы — первым аргументом (JSON), окружение пустое, а результат уходит порциями
// по IPC — родитель сам считает размер сообщений и снимает процесс, как только предел превышен (чужим словам не верит).
//
// Аргументы: [2] — пределы (JSON); «--report-date=ГГГГ-ММ-ДД» — дата отчёта задания (окно арбитража детальной выгрузки).
//
// Сообщения родителю: { k: 'head', head } → { k: 'rows', rows } … → { k: 'end' }
// либо { k: 'fail', result } (ошибка файла). Содержимое ячеек в stderr и в тексты ошибок не попадает.
import fs from 'node:fs'
import os from 'node:os'
import { fileError } from './errors.js'
import { resolveLimits } from './limits.js'
import { parseFocusWorkbook } from './parse.js'

try { os.setPriority(19) } catch { /* без права менять приоритет — как есть */ }
// Память контейнера общая с API: при нехватке система должна снять этот процесс, а не службу.
try { fs.writeFileSync('/proc/self/oom_score_adj', '1000') } catch { /* не Linux — как есть */ }

const BATCH_BYTES = 256 * 1024

const send = (message) => new Promise((resolve, reject) => {
  process.send(message, (err) => (err ? reject(err) : resolve()))
})

async function readInput(maxBytes) {
  const chunks = []
  let total = 0
  for await (const chunk of process.stdin) {
    total += chunk.length
    if (total > maxBytes) return null
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, total)
}

async function main() {
  const limits = resolveLimits(JSON.parse(process.argv[2] || '{}'))
  const reportArg = process.argv.slice(3).find((a) => a.startsWith('--report-date='))
  const reportDate = reportArg ? reportArg.slice('--report-date='.length) : undefined
  const input = await readInput(limits.fileBytes)
  let result
  if (input === null) {
    result = fileError('zip_limit', 'размер файла больше предела')
  } else {
    try {
      result = await parseFocusWorkbook(input, { limits, reportDate })
    } catch {
      result = fileError('parse_crashed', 'внутренняя ошибка разбора')
    }
  }
  if (!result.ok) {
    await send({ k: 'fail', result })
    return
  }
  const { rows, ...head } = result
  const headJson = JSON.stringify(head)
  let total = Buffer.byteLength(headJson)
  await send({ k: 'head', head })
  let batch = []
  let batchBytes = 0
  for (const row of rows) {
    const size = Buffer.byteLength(JSON.stringify(row))
    total += size
    if (total > limits.resultBytes) {
      await send({ k: 'fail', result: fileError('result_too_large', 'результат разбора больше предела') })
      return
    }
    batch.push(row)
    batchBytes += size
    if (batchBytes >= BATCH_BYTES) {
      await send({ k: 'rows', rows: batch })
      batch = []
      batchBytes = 0
    }
  }
  if (batch.length) await send({ k: 'rows', rows: batch })
  await send({ k: 'end' })
}

main().then(() => process.exit(0), () => process.exit(1))
