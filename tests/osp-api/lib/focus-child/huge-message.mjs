// Тестовый «дочерний процесс»: одно сообщение на ≈20 МБ (больше допустимого размера сообщения).
import fs from 'node:fs'
fs.writeFileSync(process.argv[3], String(process.pid))
const send = (m) => new Promise((resolve, reject) => process.send(m, (e) => (e ? reject(e) : resolve())))
await send({ k: 'head', head: { ok: true, sheet: 'huge', columns: {}, warnings: [], missingOptional: [], stats: {} } })
await send({ k: 'rows', rows: [{ row: 2, pad: 'x'.repeat(20 * 1024 * 1024) }] })
setInterval(() => {}, 1000)
