// Тестовый «дочерний процесс»: сообщает, что видит (окружение, аргументы, байты stdin), и завершается как положено.
// Протокол тот же, что у parseChild.js: head → rows → end. Только для tests/osp-api/focus-xlsx-child.test.mjs.
import crypto from 'node:crypto'

const chunks = []
for await (const c of process.stdin) chunks.push(c)
const input = Buffer.concat(chunks)
const send = (m) => new Promise((resolve, reject) => process.send(m, (e) => (e ? reject(e) : resolve())))
await send({
  k: 'head',
  head: {
    ok: true, sheet: 'probe', columns: {}, warnings: [], missingOptional: [], stats: {},
    probe: {
      envKeys: Object.keys(process.env), argv: process.argv.slice(2), execArgv: process.execArgv, execPath: process.execPath,
      stdinBytes: input.length, stdinSha256: crypto.createHash('sha256').update(input).digest('hex'), pid: process.pid,
    },
  },
  bytes: 10,
})
await send({ k: 'rows', rows: [{ row: 2 }], bytes: 10 })
await send({ k: 'end' })
// Живём ещё немного: родитель всё равно обязан дождаться закрытия процесса.
setTimeout(() => process.exit(0), 500)
