// Выжимка спецификации внешнего API EstiMat — только операции, которыми пользуется ОСП (ESTIMAT_OPERATIONS и, если они уже есть
// в спецификации, ESTIMAT_VOR_DETAIL_OPERATIONS, ESTIMAT_VOR_CONTENT_OPERATIONS и ESTIMAT_VOR_BOOK_OPERATIONS из
// server/osp-api/src/lib/estimatApi.js), и схемы, на которые они ссылаются. Ответ не в JSON (книга ВОР .xlsx) — поле content:
// тип → схема; у ответов только в JSON его нет, поэтому прежние выжимки (1.18.0, 1.32.0) воспроизводятся байт в байт.
// По выжимке тест сверяет поддельный EstiMat (tests/osp-api/lib/fake-estimat.mjs) и пути адаптера.
//
//   node scripts/estimat-openapi-digest.mjs <путь к openapi.snapshot.json или openapi.json> [файл выжимки]
//
// По умолчанию пишет tests/osp-api/fixtures/estimat-openapi-<версия>.json. Новая версия EstiMat — новая выжимка: осознанно,
// с разбором разницы (git diff) и правкой адаптера и поддельного сервера. Руками выжимку не правят.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import {
  ESTIMAT_OPERATIONS, ESTIMAT_VOR_DETAIL_OPERATIONS, ESTIMAT_VOR_CONTENT_OPERATIONS, ESTIMAT_VOR_BOOK_OPERATIONS,
} from '../server/osp-api/src/lib/estimatApi.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SCHEMA_REF = '#/components/schemas/'
const RESPONSE_REF = '#/components/responses/'
// Служебные заголовки агентов EstiMat: ОСП их не шлёт.
const SKIP_HEADERS = new Set(['x-agent-run-id', 'traceparent'])

const tpl = (p) => p.replace(/\{[^}]+\}/g, '{}')

function collectRefs(node, out) {
  if (Array.isArray(node)) { for (const v of node) collectRefs(v, out); return }
  if (!node || typeof node !== 'object') return
  if (typeof node.$ref === 'string' && node.$ref.startsWith(SCHEMA_REF)) out.add(node.$ref.slice(SCHEMA_REF.length))
  for (const v of Object.values(node)) collectRefs(v, out)
}

export function buildDigest(spec, { source = 'EstiMat server/openapi.snapshot.json' } = {}) {
  const byTemplate = new Map()
  for (const [p, ops] of Object.entries(spec.paths || {})) {
    for (const [m, op] of Object.entries(ops)) byTemplate.set(`${m.toUpperCase()} ${tpl(p)}`, { path: p, op })
  }
  const missing = ESTIMAT_OPERATIONS.filter((k) => !byTemplate.has(k))
  if (missing.length) throw new Error(`в спецификации нет операций ОСП: ${missing.join(', ')}`)
  const optional = [...ESTIMAT_VOR_DETAIL_OPERATIONS, ...ESTIMAT_VOR_CONTENT_OPERATIONS, ...ESTIMAT_VOR_BOOK_OPERATIONS]
  const wanted = [...ESTIMAT_OPERATIONS, ...optional.filter((k) => byTemplate.has(k))]
  const responses = spec.components?.responses || {}
  const operations = {}
  for (const key of wanted) {
    const { path: p, op } = byTemplate.get(key)
    const out = {
      path: p,
      operationId: op.operationId,
      requiredScopes: op['x-required-scope'] || [],
      parameters: (op.parameters || [])
        .filter((prm) => !(prm.in === 'header' && SKIP_HEADERS.has(String(prm.name).toLowerCase())))
        .map((prm) => ({ in: prm.in, name: prm.name, required: prm.required === true, schema: prm.schema })),
      responses: {},
    }
    for (const [status, raw] of Object.entries(op.responses || {})) {
      const res = typeof raw.$ref === 'string' && raw.$ref.startsWith(RESPONSE_REF) ? responses[raw.$ref.slice(RESPONSE_REF.length)] : raw
      if (!res) throw new Error(`${key}: ответ ${status} — неизвестная ссылка ${raw.$ref}`)
      const entry = { description: res.description }
      const schema = res.content?.['application/json']?.schema
      if (status === '304') entry.notModified = true
      else if (schema) entry.schema = schema
      const other = Object.keys(res.content || {}).filter((type) => type !== 'application/json')
      if (status !== '304' && other.length) entry.content = Object.fromEntries(other.map((type) => [type, res.content[type].schema ?? null]))
      if (res.headers) entry.headers = Object.keys(res.headers)
      out.responses[status] = entry
    }
    operations[key] = out
  }
  // Схемы, на которые ссылаются операции, — с переходом по ссылкам внутри схем.
  const all = spec.components?.schemas || {}
  const names = new Set()
  collectRefs(operations, names)
  for (let grew = true; grew;) {
    grew = false
    for (const n of [...names]) {
      if (!all[n]) throw new Error(`нет схемы ${n}`)
      const before = names.size
      collectRefs(all[n], names)
      if (names.size !== before) grew = true
    }
  }
  const schemas = Object.fromEntries([...names].sort().map((n) => [n, all[n]]))
  return {
    about: 'Выжимка спецификации внешнего API EstiMat для ОСП. Не править руками: node scripts/estimat-openapi-digest.mjs <openapi.json>',
    source,
    apiVersion: spec.info?.version || null,
    operations,
    components: { schemas },
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [input, output] = process.argv.slice(2)
  if (!input) {
    console.error('Использование: node scripts/estimat-openapi-digest.mjs <openapi.json> [файл выжимки]')
    process.exit(1)
  }
  const spec = JSON.parse(fs.readFileSync(input, 'utf8'))
  const digest = buildDigest(spec)
  const out = output || path.join(ROOT, 'tests', 'osp-api', 'fixtures', `estimat-openapi-${digest.apiVersion}.json`)
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, `${JSON.stringify(digest, null, 2)}\n`)
  console.log(`${path.relative(ROOT, out)}: операций ${Object.keys(digest.operations).length}, схем ${Object.keys(digest.components.schemas).length}, версия ${digest.apiVersion}`)
}
