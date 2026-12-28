// «Администрирование» → «Доступ к API» без сервера: маршруты /api/admin/api-keys* отвечают из памяти так же, как
// server/osp-api/src/routes/apiKeys.js (проверки сервера — tests/osp-api/api-keys.test.mjs).
//   apiKeys=missing — сервера раздела нет (прежний портал: на /api отвечает страница сайта);
//   apiKeysMany=N   — ещё N ключей в списке.
// window.__apiKeys — состояние «сервера»: ключи, журнал, полученные запросы (тело выпуска — без ключа).
import '../../../src/pages/AdminPage.css'
import { useState } from 'react'
import ApiKeysTab from '../../../src/components/admin/ApiKeysTab'

const params = new URLSearchParams(window.location.search)
// Как API_RESOURCES сервера (server/osp-api/src/lib/apiKeys.js): адреса проверки и примера — у каждой записи.
const RESOURCES = [
  { code: 'kp', label: 'Расценки от подрядчиков (КП)', path: '/api/rates/kp', hint: 'Цены подрядчиков из КП по тендерам ОСП: материалы и работы',
    checkPath: '/api/rates/health', examplePath: '/api/rates/kp?limit=10' },
  { code: 'supply', label: 'Расценки от снабжения СУ-10', path: '/api/rates/supply', hint: 'Цены снабжения по материалам ВОР тендеров',
    checkPath: '/api/rates/health', examplePath: '/api/rates/supply?limit=10' },
  { code: 'larix', label: 'Договорные расценки (Larix)', path: '/api/rates/larix', hint: 'Цены материалов и работ из ВОР договоров Larix.CPM',
    checkPath: '/api/rates/health', examplePath: '/api/rates/larix?limit=10' },
  { code: 'estimat', label: 'Интеграция EstiMat (живые ВОР)', path: '/api/integration/v1/tenders', hint: 'Отдельный ключ только для интеграции; входящий API и пилот включаются отдельно',
    checkPath: '/api/integration/v1/tenders', examplePath: '/api/integration/v1/tenders?estimatProjectId=<UUID-проекта>&active=true' },
  { code: 'doc_review', label: 'Заявки на проверку ДП/ДС: выгрузка', path: '/api/doc-review/v1', hint: 'Отдельный ключ для программы выгрузки заявок и документов на ПК: только чтение, один ключ на одну установку',
    checkPath: '/api/doc-review/v1/me', examplePath: '/api/doc-review/v1/index' },
  { code: 'dc_requests', label: 'Заявки на ДС: полный доступ (служебный ключ)', path: '/api/db', hint: 'Всё, что раздел «Заявки на ДС» делает в веб-версии, кроме безвозвратного удаления',
    checkPath: '/api/dc-requests-api/v1/me', examplePath: '/api/db/dc_requests?select=id,request_number&deleted_at=is.null&order=created_at.desc,id&limit=10' },
  { code: 'dc_requests_create', label: 'Заявки на ДС: только создание (клиентский ключ)', path: '/api/dc-requests-create/v1', hint: 'Подача новых заявок и файлов к ним, без чтения, правки и удаления',
    checkPath: '/api/dc-requests-create/v1/me', examplePath: '/api/dc-requests-create/v1/objects?limit=10' },
  { code: 'counterparties_read', label: 'Контрагенты — чтение', path: '/api/counterparties/v1', hint: 'Поиск, список и карточка контрагента: наименование, ИНН, КПП, статус, адреса',
    checkPath: '/api/counterparties/v1/me', examplePath: '/api/counterparties/v1?limit=10' },
  { code: 'counterparties_focus_read', label: 'Отчёт Контур.Фокуса — чтение', path: '/api/counterparties/v1/{id}/focus', hint: 'Актуальный отчёт Контур.Фокуса по карточке контрагента: сведения, проверки, финансы, арбитраж',
    checkPath: '/api/counterparties/v1/me', examplePath: '/api/counterparties/v1/<UUID-контрагента>/focus' },
  { code: 'counterparties_focus_import', label: 'Отчёт Контур.Фокуса — загрузка', path: '/api/counterparties/v1/imports', hint: 'Загрузка выгрузки XLSX и ход её обработки; приём файлов включается отдельно',
    checkPath: '/api/counterparties/v1/me', examplePath: '/api/counterparties/v1/me' },
]
const DEDICATED = ['estimat', 'doc_review', 'dc_requests', 'dc_requests_create']
const COUNTERPARTIES = ['counterparties_read', 'counterparties_focus_read', 'counterparties_focus_import']
// Тип ключа — как scopeFamily сервера: отдельный вид, «Контрагенты» или расценки; несколько типов сразу — null.
const kindOf = (scopes) => DEDICATED.find((s) => scopes.includes(s)) || (scopes.some((s) => COUNTERPARTIES.includes(s)) ? 'counterparties' : 'rates')
const mixed = (scopes) => new Set(scopes.map((s) => (DEDICATED.includes(s) ? s : COUNTERPARTIES.includes(s) ? 'counterparties' : 'rates'))).size > 1 || (scopes.some((s) => DEDICATED.includes(s)) && scopes.length !== 1)
const TODAY = '2026-10-29'
const at = (min) => new Date(Date.UTC(2026, 9, 29, 7, 0) - min * 60_000).toISOString()
const base = (over) => ({
  note: '', expiresOn: null, status: 'active', updatedAt: null, updatedByName: '', revokedAt: null, revokedByName: '', revokeReason: '',
  envMissingAt: null, lastUsedAt: null, callsDay: 0, errorsDay: 0, source: 'portal', createdByName: 'Админов А. А.', ...over,
})
const state = {
  keys: [
    base({ id: 'k-tender', name: 'Тендерный отдел', prefix: 'osp_Ab12Cd34', scopes: ['kp', 'larix'], createdAt: at(3000), lastUsedAt: at(5), callsDay: 702, errorsDay: 3, note: 'Петров, доб. 214' }),
    base({ id: 'k-env', name: 'Ключ из настроек сервера № 1', prefix: 'a1b2', scopes: ['kp', 'supply'], source: 'env', createdByName: 'Настройки сервера', createdAt: at(9000), lastUsedAt: at(60), callsDay: 12 }),
    base({ id: 'k-docs', name: 'ПК юриста ОСП, к. 305', prefix: 'osp_Dr45Ef67', scopes: ['doc_review'], createdAt: at(1500), lastUsedAt: at(2), callsDay: 288, errorsDay: 2, note: 'Программа выгрузки заявок' }),
    base({ id: 'k-cp', name: 'Система закупок', prefix: 'osp_Cp78Gh90', scopes: ['counterparties_read', 'counterparties_focus_read'], createdAt: at(1000), lastUsedAt: at(8), callsDay: 41, errorsDay: 1, note: 'Сверка контрагентов' }),
    base({ id: 'k-old', name: 'Старый расчётчик', prefix: 'osp_Zz99Yy88', scopes: ['supply'], status: 'revoked', revokedAt: at(2000), revokedByName: 'Админов А. А.', revokeReason: 'Сотрудник уволился', createdAt: at(20000) }),
  ],
  calls: [],
  requests: [],
}
for (let i = 0; i < Number(params.get('apiKeysMany') || 0); i++) {
  state.keys.push(base({ id: `k-many-${i}`, name: `Система ${i + 1}`, prefix: `osp_M${String(i).padStart(7, '0')}`, scopes: ['kp'], createdAt: at(30000 + i) }))
}
let callId = 1000
for (let i = 0; i < 130; i++) {
  const forbidden = i % 10 === 3
  state.calls.push({ id: callId--, at: at(i * 3), keyId: 'k-tender', keyName: 'Тендерный отдел', keyPrefix: 'osp_Ab12Cd34', keyDeleted: false,
    resource: forbidden ? 'supply' : 'kp', status: forbidden ? 403 : 200, rows: forbidden ? null : 1000, ms: 120 + i, ip: '10.0.0.15', reason: forbidden ? 'forbidden_resource' : '' })
}
// Вызовы программы выгрузки: подписи ресурсов и причины отказов по пределам.
for (const [i, [resource, status, reason]] of [
  ['doc_review:me', 200, ''], ['doc_review:index', 200, ''], ['doc_review:request', 200, ''], ['doc_review:contract', 200, ''],
  ['doc_review:file', 200, ''], ['doc_review:file', 429, 'busy'], ['doc_review:index', 429, 'rate_limit'],
].entries()) {
  state.calls.push({ id: 2990 + i, at: at(10 - i), keyId: 'k-docs', keyName: 'ПК юриста ОСП, к. 305', keyPrefix: 'osp_Dr45Ef67', keyDeleted: false,
    resource, status, rows: status === 200 && resource !== 'doc_review:file' ? 1 : null, ms: 15 + i, ip: '10.0.0.31', reason })
}
// Вызовы внешнего API «Контрагенты»: ресурс — код права маршрута, у проверки ключа — counterparties_me.
for (const [i, [resource, status, reason]] of [
  ['counterparties_me', 200, ''], ['counterparties_read', 200, ''], ['counterparties_focus_read', 200, ''], ['counterparties_focus_import', 403, 'forbidden_resource'],
].entries()) {
  state.calls.push({ id: 2900 + i, at: at(20 - i), keyId: 'k-cp', keyName: 'Система закупок', keyPrefix: 'osp_Cp78Gh90', keyDeleted: false,
    resource, status, rows: status === 200 && resource !== 'counterparties_me' ? 1 : null, ms: 9 + i, ip: '10.0.0.41', reason })
}
state.calls.push({ id: 1, at: at(5000), keyId: 'k-old', keyName: 'Старый расчётчик', keyPrefix: 'osp_Zz99Yy88', keyDeleted: false,
  resource: 'kp', status: 401, rows: null, ms: 4, ip: '10.0.0.77', reason: 'revoked' })
state.calls.sort((a, b) => b.id - a.id) // как сервер: свежие первыми, страницы — по before
window.__apiKeys = state

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const keyById = (id) => state.keys.find((k) => k.id === id)
let issued = 0

async function handle(url, init) {
  const u = new URL(url, window.location.origin)
  const method = (init?.method || 'GET').toUpperCase()
  const body = init?.body ? JSON.parse(init.body) : undefined
  state.requests.push({ method, path: u.pathname + u.search, body })
  if (params.get('apiKeys') === 'missing') return new Response('<!doctype html><title>ОСП</title>', { status: 200, headers: { 'content-type': 'text/html' } })
  const path = u.pathname.replace('/api/admin/api-keys', '')
  if (method === 'GET' && path === '') return json(200, { resources: RESOURCES, keys: state.keys, today: TODAY })
  if (method === 'GET' && path === '/calls') {
    const key = u.searchParams.get('key')
    const before = Number(u.searchParams.get('before') || 0)
    const limit = Number(u.searchParams.get('limit') || 100)
    const rows = state.calls.filter((c) => (!key || c.keyId === key) && (u.searchParams.get('errors') !== '1' || c.status >= 400) && (!before || c.id < before))
    return json(200, { calls: rows.slice(0, limit), hasMore: rows.length > limit })
  }
  if (method === 'POST' && path === '') {
    if (mixed(body.scopes || [])) return json(400, { error: 'Права ключа не смешиваются' })
    if (body.expiresOn && body.expiresOn < TODAY) return json(400, { error: 'Срок действия — сегодня или позже', code: 'OSP_API_KEY_DATE' })
    issued += 1
    const estimat = body.scopes.includes('estimat')
    const secret = estimat ? `osp_est_${`StandSecret${issued}`.padEnd(43, 'x')}` : `osp_StandSecret${issued}xxxxxxxxxxxxxxxxxxxxxxxxxxxx`
    const key = base({ id: `k-new-${issued}`, name: body.name, prefix: secret.slice(0, estimat ? 16 : 12), scopes: RESOURCES.map((r) => r.code).filter((c) => body.scopes.includes(c)),
      expiresOn: body.expiresOn || null, note: body.note || '', createdAt: new Date().toISOString() })
    state.keys.unshift(key)
    return json(200, { key, secret })
  }
  const m = /^\/([^/]+)(\/revoke|\/delete)?$/.exec(path)
  const key = m && keyById(decodeURIComponent(m[1]))
  if (!key) return json(404, { error: 'Ключ не найден — обновите список', code: 'OSP_API_KEY_NOT_FOUND' })
  if (m[2] === '/revoke') {
    if (key.status !== 'revoked') Object.assign(key, { status: 'revoked', revokedAt: new Date().toISOString(), revokedByName: 'Админов А. А.', revokeReason: body.reason || '' })
    return json(200, { key })
  }
  if (m[2] === '/delete') {
    state.keys = state.keys.filter((k) => k !== key)
    return json(200, { ok: true })
  }
  if ((body.scopes || body.expiresOn !== undefined) && key.source === 'env') {
    return json(409, { error: 'Права ключа из настроек сервера задаёт строка RATES_API_KEYS', code: 'OSP_API_KEY_ENV' })
  }
  if (body.scopes && kindOf(body.scopes) !== kindOf(key.scopes)) {
    return json(409, { error: 'Тип ключа API нельзя менять', code: 'OSP_API_KEY_SCOPE_FAMILY' })
  }
  Object.assign(key, body, { note: body.note === null ? '' : body.note ?? key.note, updatedAt: new Date().toISOString(), updatedByName: 'Админов А. А.' })
  return json(200, { key })
}

const realFetch = window.fetch.bind(window)
window.fetch = (input, init) => {
  const url = typeof input === 'string' ? input : input.url
  if (url.includes('/api/admin/api-keys')) return handle(url, init)
  return realFetch(input, init)
}

export default function ApiKeysStand() {
  const [toast, setToast] = useState(null)
  return (
    <div className="admin-page" style={{ padding: '1rem' }}>
      <div className="admin-panel">
        <div className="admin-tabpane">
          <ApiKeysTab notify={(kind, text) => setToast({ kind, text })} />
        </div>
      </div>
      {toast && <div className={`admin-toast ${toast.kind === 'ok' ? 'toast-ok' : 'toast-err'}`} role="status">{toast.text}</div>}
    </div>
  )
}
