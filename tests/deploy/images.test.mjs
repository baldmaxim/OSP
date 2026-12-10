// Закреплённые версии базовых образов — без Docker. PostgREST ставится двумя путями: образ для сервера в Docker
// (deploy/docker/postgrest.image, с отпечатком) и бинарник для systemd (deploy/postgrest/install.sh, с контрольной
// суммой архива); тесты с настоящим PostgREST берут версию из install.sh. Версии должны совпадать, иначе права
// проверяются не на той сборке, что работает на сервере. nginx сайта — точная версия, а не плавающая метка:
// сборка выпуска не должна сменить nginx незаметно.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')

describe('Закреплённые образы', () => {
  it('PostgREST: одна версия в образе Docker и в install.sh, отпечаток и сумма закреплены', () => {
    const image = read('deploy', 'docker', 'postgrest.image').split('\n').find((l) => l && !l.startsWith('#'))
    const m = /^postgrest\/postgrest:v(\d+\.\d+(?:\.\d+)?)@sha256:[0-9a-f]{64}$/.exec(image)
    assert.ok(m, `postgrest.image: ожидается postgrest/postgrest:vX.Y@sha256:…, а не ${image}`)
    const install = read('deploy', 'postgrest', 'install.sh')
    assert.equal(/^VERSION=(\S+)$/m.exec(install)?.[1], m[1], 'версия в install.sh и в postgrest.image')
    assert.match(install, /^SHA256=[0-9a-f]{64}$/m, 'install.sh проверяет архив по контрольной сумме')
  })

  it('nginx сайта — точная версия, тест Docker собирает на ней же', () => {
    const from = /^FROM (nginx:\S+)$/m.exec(read('deploy', 'docker', 'web.Dockerfile'))?.[1]
    assert.match(from ?? '', /^nginx:\d+\.\d+\.\d+-alpine$/, `web.Dockerfile: ${from}`)
    assert.ok(!/const NGINX_IMAGE = '/.test(read('tests', 'deploy', 'docker.test.mjs')), 'docker.test.mjs берёт образ из web.Dockerfile')
  })
})
