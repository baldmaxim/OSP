// Дочерний процесс для теста сигналов: настоящий main() команды run с ключом из памяти (DPAPI вне Windows нет).
// Ключ здесь фальшивый, тестовый; в реальной программе он берётся из хранилища ключа.
import { main } from '../../../clients/doc-sync/bin/doc-sync.js'
import { createMemorySecretStore } from '../../../clients/doc-sync/lib/secret.js'
import { TEST_KEY } from './fake-api.mjs'

process.exitCode = await main(['run'], { deps: { secret: createMemorySecretStore(TEST_KEY), apiOptions: { maxPerMinute: null } } })
