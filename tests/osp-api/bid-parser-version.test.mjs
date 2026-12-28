// Версия разбора ВОР кабинета должна быть известна базе: bid_positions не отдаёт позиции чужой версии. Список службы
// (server/osp-api/src/lib/bidParserVersion.js) и список в osp_private.bid_parser_known из последней миграции — один и тот же.
// Без базы: читается текст миграций.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BID_PARSER_VERSION, TRUSTED_PARSER_VERSIONS } from '../../server/osp-api/src/lib/bidParserVersion.js'

const MIGRATIONS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'migration', 'yandex')
const DEFINITION = /CREATE OR REPLACE FUNCTION osp_private\.bid_parser_known\([\s\S]*?\bIN \(([^)]*)\)/

// Миграции применяются по порядку имён — действует тело из последней, где функция определена.
function latestDefinition() {
  const found = fs.readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith('.sql') && !name.endsWith('.check.sql'))
    .sort()
    .map((name) => ({ name, match: fs.readFileSync(path.join(MIGRATIONS, name), 'utf8').match(DEFINITION) }))
    .filter((file) => file.match)
    .at(-1)
  assert.ok(found, 'в migration/yandex нет миграции с osp_private.bid_parser_known')
  return { name: found.name, versions: [...found.match[1].matchAll(/'([^']*)'/g)].map((m) => m[1]) }
}

describe('Версия разбора ВОР: служба и база', () => {
  it('доверенные версии службы — те же, что в последней миграции с bid_parser_known', () => {
    const { name, versions } = latestDefinition()
    assert.deepEqual(TRUSTED_PARSER_VERSIONS, versions, name)
  })

  it('текущая версия службы входит в список базы', () => {
    const { name, versions } = latestDefinition()
    assert.ok(versions.includes(BID_PARSER_VERSION), `${BID_PARSER_VERSION} нет в ${name}: новая версия — сначала миграция`)
    assert.ok(TRUSTED_PARSER_VERSIONS.includes(BID_PARSER_VERSION))
  })
})
