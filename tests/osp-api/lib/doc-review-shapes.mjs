// Перечень полей ответов выгрузки заявок ДП/ДС по ТЗ, п. 4.1–4.5: форма каждого ответа и допустимые значения полей. Один источник:
// им пользуются тест пакетов (tests/osp-api/doc-review-data.test.mjs: ключи реальных пакетов совпадают с перечнем рекурсивно) и тест
// OpenAPI (tests/osp-api/doc-review-openapi.test.mjs: схемы docs/doc-review-api.v1.yaml описывают ровно эти поля, с теми же типами и
// допустимыми null). Поле — функция-проверка с меткой kind (uuid, string, integer, boolean, date-time, date, hex64, enum, any), nullable(…)
// — значение или null, [форма] — список, объект — набор полей без лишних и недостающих.
export const NULLABLE = Symbol('nullable')
export const nullable = (shape) => ({ [NULLABLE]: shape })
const tag = (kind, fn, extra = {}) => Object.assign(fn, { kind, ...extra })
export const UUID = tag('uuid', (v) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v))
export const STR = tag('string', (v) => typeof v === 'string')
export const INT = tag('integer', (v) => Number.isInteger(v))
export const BOOL = tag('boolean', (v) => typeof v === 'boolean')
export const TIME = tag('date-time', (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v))
export const DATE = tag('date', (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v))
export const HEX64 = tag('hex64', (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v))
export const ANY = tag('any', () => true)
export const oneOf = (...values) => tag('enum', (v) => values.includes(v), { values })
export const nul = nullable

export const PERSON = { id: nul(UUID), name: nul(STR) }
export const STAFF = { id: UUID, name: nul(STR) }
export const FILE = { id: UUID, category: STR, name: STR, size: nul(INT), mime: nul(STR), sha256: nul(HEX64), uploadedAt: TIME, uploadedBy: PERSON, note: nul(STR) }

// Словари значений — те же, что в ТЗ, раздел 2, и в CHECK базы (migration/yandex/20270219, 20270202, 20260906).
export const REQUEST_TYPES = ['dp', 'ds', 'dp_conclusion']
export const REQUEST_STATUSES = ['no_iv_visa', 'new', 'in_progress', 'edo', 'signal', 'accounting', 'done', 'awaiting_scan']
export const RECORD_TYPES = ['dp', 'ds_vor', 'ds_extra']

export const ME = {
  schema: oneOf(1),
  key: { id: UUID, name: STR, prefix: nul(STR), expiresOn: nul(DATE) },
  resources: [STR],
  objects: oneOf('all'),
  serverTime: TIME,
}

export const REQUEST_PACKAGE = {
  schema: oneOf(1),
  hash: HEX64,
  request: {
    id: UUID, number: INT, type: oneOf(...REQUEST_TYPES),
    status: oneOf(...REQUEST_STATUSES),
    priority: nul(STR), labels: [STR], dueDate: nul(DATE), docNumber: nul(STR), docDate: nul(DATE), notes: nul(STR), emailLink: nul(STR),
    object: nullable({ id: UUID, name: nul(STR), code: nul(STR) }),
    counterparty: nullable({ id: UUID, name: nul(STR), inn: nul(STR) }),
    tenderId: nul(UUID), author: PERSON, assignees: [STAFF], manualAssignees: [STR], psdcResponsible: nullable(STAFF),
    steps: [{ id: UUID, title: STR, done: BOOL }],
    contractId: nul(UUID), createdAt: TIME, archivedAt: nul(TIME), deletedAt: nul(TIME),
  },
  files: [FILE],
  messages: [{ id: UUID, at: TIME, author: PERSON, text: STR, fileIds: [UUID] }],
  history: [{ id: UUID, at: TIME, actor: { name: nul(STR), role: nul(STR) }, event: STR, field: nul(STR), old: ANY, new: ANY, description: nul(STR) }],
}

export const CONTRACT_PACKAGE = {
  schema: oneOf(1),
  hash: HEX64,
  contract: {
    id: UUID, displayId: INT, type: oneOf(...RECORD_TYPES), status: STR, number: nul(STR), date: nul(DATE), subject: nul(STR),
    objectId: nul(UUID), counterparties: [{ id: UUID, name: nul(STR), inn: nul(STR) }], parentId: nul(UUID), rootId: nul(UUID),
    requestId: nul(UUID), tenderId: nul(UUID), acceptedDate: nul(DATE), signedDate: nul(DATE), createdAt: TIME, deletedAt: nul(TIME),
  },
  appendices: [{ id: UUID, parentId: nul(UUID), number: nul(STR), sortOrder: nul(INT), name: nul(STR), approvedObject: BOOL, approvedCounterparty: BOOL, notes: nul(STR) }],
  files: [FILE],
}

export const INDEX = {
  schema: oneOf(1),
  requests: [{ id: UUID, number: INT, hash: HEX64 }],
  contracts: [{ id: UUID, displayId: INT, hash: HEX64 }],
}
