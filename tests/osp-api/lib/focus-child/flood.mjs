// Тестовый «дочерний процесс»: не соблюдает предел результата и шлёт порции без конца. Родитель обязан снять процесс.
import fs from 'node:fs'
fs.writeFileSync(process.argv[3], String(process.pid))
const send = (m) => new Promise((resolve, reject) => process.send(m, (e) => (e ? reject(e) : resolve())))
await send({ k: 'head', head: { ok: true, sheet: 'flood', columns: {}, warnings: [], missingOptional: [], stats: {} }, bytes: 10 })
for (;;) await send({ k: 'rows', rows: [{ row: 2, pad: 'я'.repeat(1000) }], bytes: 1000 })
