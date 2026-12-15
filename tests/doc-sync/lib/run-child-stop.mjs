// Дочерний процесс для теста команды stop: настоящий main() команды run, замок — сервер на сокете из OSP_TEST_LOCK_ADDRESS
// (именованного канала Windows в тесте нет). Ключ фальшивый, тестовый.
import { main } from '../../../clients/doc-sync/lib/cli.js'
import { createMemorySecretStore } from '../../../clients/doc-sync/lib/secret.js'
import { TEST_KEY } from './fake-api.mjs'

process.exitCode = await main(['run'], { deps: { secret: createMemorySecretStore(TEST_KEY), apiOptions: { maxPerMinute: null }, lockAddress: process.env.OSP_TEST_LOCK_ADDRESS } })
