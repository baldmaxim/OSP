// Тестовый «дочерний процесс»: лжёт о размере. В сообщениях — устаревшее поле bytes (0 и отрицательное), а по факту ≈1 МБ
// на порцию без конца. Родитель считает размер сам и обязан снять процесс. Только для focus-xlsx-child.test.mjs.
import fs from 'node:fs'
fs.writeFileSync(process.argv[3], String(process.pid))
const send = (m) => new Promise((resolve, reject) => process.send(m, (e) => (e ? reject(e) : resolve())))
await send({ k: 'head', head: { ok: true, sheet: 'liar', columns: {}, warnings: [], missingOptional: [], stats: {} }, bytes: 0 })
for (let i = 0; ; i++) await send({ k: 'rows', rows: [{ row: i + 2, pad: 'x'.repeat(1_000_000) }], bytes: i % 2 ? 0 : -1_000_000_000 })
