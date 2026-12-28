// Перечень полей ответов выгрузки заявок ДП/ДС по ТЗ, п. 4.1–4.5 и 4.10 (журнал обработки): форма каждого ответа и допустимые значения полей. Один источник:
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
export const FILE_MD = { id: UUID, name: STR, size: INT, sha256: HEX64, uploadedAt: TIME, uploadedBy: PERSON }
export const FILE = { id: UUID, category: STR, name: STR, size: nul(INT), mime: nul(STR), sha256: nul(HEX64), uploadedAt: TIME, uploadedBy: PERSON, note: nul(STR), md: nul(FILE_MD) }

// Словари значений — те же, что в ТЗ, раздел 2, и в CHECK базы (migration/yandex/20270219, 20270202, 20260906).
export const REQUEST_TYPES = ['dp', 'ds', 'dp_conclusion']
export const REQUEST_STATUSES = ['cancelled', 'no_iv_visa', 'new', 'in_progress', 'edo', 'signal', 'accounting', 'done', 'awaiting_scan']
export const RECORD_TYPES = ['dp', 'ds_vor', 'ds_extra']
// Статусы журнала обработки ИИ — те же, что в CHECK таблицы osp_private.doc_check_request_processing (миграция 20270406).
export const PROCESSING_STATUS_VALUES = ['exported', 'processing', 'done', 'failed']

export const ME = {
  schema: oneOf(1),
  key: { id: UUID, name: STR, prefix: nul(STR), expiresOn: nul(DATE) },
  resources: [STR],
  objects: oneOf('all'),
  serverTime: TIME,
}

// Сообщение обсуждения — элемент messages[] пакета заявки и ответ PUT /requests/{id}/messages/{messageId}.
export const MESSAGE = { id: UUID, at: TIME, author: PERSON, text: STR, fileIds: [UUID] }

export const REQUEST_PACKAGE = {
  schema: oneOf(1),
  hash: HEX64,
  corpusHash: HEX64,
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
  messages: [MESSAGE],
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
  requests: [{ id: UUID, number: INT, hash: HEX64, corpusHash: HEX64 }],
  contracts: [{ id: UUID, displayId: INT, hash: HEX64 }],
}

// Журнал обработки ИИ (ТЗ, п. 4.10): запись — общая для трёх методов; ответы журнала заявки и сводки добавляют к ней по одному полю.
export const PROCESSING_RECORD = {
  requestId: UUID,
  corpusHash: HEX64,
  key: { id: UUID, name: nul(STR), mine: BOOL },
  status: oneOf(...PROCESSING_STATUS_VALUES),
  exportedAt: nul(TIME),
  startedAt: nul(TIME),
  finishedAt: nul(TIME),
  createdAt: TIME,
  updatedAt: TIME,
}

// PUT /requests/{id}/processing/{corpusHash}: тело запроса — событие { status, at? } (at не обязательно), ответ — результат записи.
export const PROCESSING_PUT_RESULT = { schema: oneOf(1), changed: BOOL, record: PROCESSING_RECORD }

// GET /requests/{id}/processing: журнал заявки; current — запись относится к текущему corpusHash заявки.
export const REQUEST_PROCESSING = {
  schema: oneOf(1),
  requestId: UUID,
  corpusHash: HEX64,
  items: [{ ...PROCESSING_RECORD, current: BOOL }],
  truncated: BOOL,
}

// GET /processing: сводка по всем заявкам; next — курсор следующей страницы или null.
export const PROCESSING_LIST = {
  schema: oneOf(1),
  items: [{ ...PROCESSING_RECORD, number: INT }],
  next: nul(STR),
}

// PUT /requests/{id}/messages/{messageId}: тело запроса — { text?, fileIds? }, ответ — созданное или прежнее сообщение.
export const MESSAGE_PUT_RESULT = { schema: oneOf(1), created: BOOL, message: MESSAGE }

// PUT /requests/{id}/files/{fileId}: тело запроса — байты файла, ответ — черновик вложения в виде элемента files[] пакета.
export const FILE_PUT_RESULT = { schema: oneOf(1), created: BOOL, file: FILE }
export const MD_PUT_RESULT = { schema: oneOf(1), changed: BOOL, md: FILE_MD }
