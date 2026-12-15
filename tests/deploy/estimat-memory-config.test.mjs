// Ресурс для формирования больших выпусков ВОР: решение владельца
// 11.12.2026. Только лимит контейнера API, без Docker/выкладки.
import { it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const compose=fs.readFileSync(new URL('../../deploy/docker/compose.yml',import.meta.url),'utf8')
const block=name=>compose.split(`\n  ${name}:\n`)[1]?.split(/\n  [a-z][a-z0-9-]*:\s*\n/)[0] ?? ''

it('osp-api: 1024m без подкачки; процессор, временная память и соседние контейнеры прежние',()=>{
  assert.match(block('osp-api'),/^    mem_limit: 1024m$/m)
  assert.match(block('osp-api'),/^    memswap_limit: 1024m$/m)
  assert.match(block('osp-api'),/^    cpus: 0\.45$/m)
  assert.match(block('osp-api'),/^    tmpfs: \["\/tmp:size=32m,mode=1777"\]$/m)
  for(const [service,limit] of [['osp-web','128m'],['osp-postgrest','256m']]) {
    assert.match(block(service),new RegExp(`^    mem_limit: ${limit}$`,'m'))
    assert.match(block(service),new RegExp(`^    memswap_limit: ${limit}$`,'m'))
  }
})
