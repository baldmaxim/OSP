// Тестовый «дочерний процесс»: записывает свой pid в файл (argv[3]) и зависает. Для проверок таймаута и отмены.
import fs from 'node:fs'
fs.writeFileSync(process.argv[3], String(process.pid))
process.stdin.resume()
setInterval(() => {}, 1000)
