// Клиент PostgreSQL для наборов восстановления: копии и временные серверы — 17-й версии, а первым в PATH бывает клиент
// старше («pg_restore: unsupported version (1.16)», pg_dump отказывается читать сервер новее себя). Если рядом уже
// установлен клиент 17 или новее (Debian/Ubuntu кладут версии в /usr/lib/postgresql/<N>/bin), он ставится в начало PATH
// этого набора и запущенных им скриптов. Ничего не устанавливает; подходящий клиент в PATH не трогается.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const SERVER_MAJOR = 17 // образ postgres:17-alpine
const HOME = '/usr/lib/postgresql'

const major = (bin) => Number(/\(PostgreSQL\) (\d+)/.exec(spawnSync(bin, ['--version'], { encoding: 'utf8' }).stdout || '')?.[1] || 0)
const fits = (dir) => ['pg_dump', 'pg_restore'].every((tool) => major(path.join(dir, tool)) >= SERVER_MAJOR)

// path.join('', tool) — просто имя: проверяется то, что найдётся в PATH.
if (!fits('')) {
  const installed = fs.existsSync(HOME) ? fs.readdirSync(HOME).map(Number).filter((v) => v >= SERVER_MAJOR).sort((a, b) => b - a) : []
  const dir = installed.map((v) => path.join(HOME, String(v), 'bin')).find(fits)
  if (dir) process.env.PATH = `${dir}${path.delimiter}${process.env.PATH}`
}
