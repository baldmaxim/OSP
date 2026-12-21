// Проверка книги ВОР EstiMat (getVorBook) в отдельном процессе (запускает src/lib/estimatBookCheckRun.js): свой потолок памяти,
// низкий приоритет, родитель снимает по сроку и по отмене. Библиотека Excel читает присланный извне файл — сбой остаётся здесь, а
// не в API. Проверка — общая с сайтом (shared/estimatBookCheck.js — копия src/utils); ответ — компактная сводка без значений ячеек.
import os from 'node:os'
import { checkEstimatBook } from '../shared/estimatBookCheck.js'

try { os.setPriority(19) } catch { /* без права менять приоритет — как есть */ }

process.once('message', (msg) => {
  let out
  try {
    out = checkEstimatBook(msg?.bytes, msg?.expected)
  } catch {
    // Текст исключения не отдаём: в нём бывают значения ячеек.
    out = { ok: false, code: 'verification_failed', mismatch: { kind: 'exception' } }
  }
  process.send(out, () => process.exit(0))
})
