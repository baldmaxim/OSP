// Контракт v1, ред. 4 (integration/osp-tender/contract-v1.md), API EstiMat 1.32.0.
// Только проверка формы и справочники отказов; сетевые вызовы, сохранение и публикация — отдельные этапы.
import { z } from 'zod'
import { EstimatError } from './estimatClient.js'

// Токены EstiMat непрозрачны. Проверяем только формат, никогда не считаем хэш по данным ответа.
const tokenPattern = /^sha256:[0-9a-f]{64}$/
export const isEstimatContentToken = (v) => typeof v === 'string' && v.length === 71 && tokenPattern.test(v)
const token = z.string().refine(isEstimatContentToken, { abort: true })
const uuid = z.guid()
const number = z.number()
const integer = z.int()
const string = z.string()
// validate проверяет без построения объекта ошибки, но обычная z.array может создать
// промежуточную копию массива/элементов и собрать много issues. Проверяем элементы отдельно;
// достаточно первого отказа, а корректный массив остаётся исходным.
const list = (of) => z.custom((value) => {
  if (!Array.isArray(value)) return false
  for (const entry of value) if (!of.validate(entry)) return false
  return true
}, { abort: true })
const namedId = z.strictObject({ id: uuid, name: string })
const revision = z.strictObject({
  id: uuid,
  seq: integer,
  mode: z.enum(['initial', 'accept', 'addendum', 'refresh', 'reissue']),
  createdAt: z.iso.datetime({ offset: true }),
})
// Внешний DTO возвращает сохранённый отбор после разбора с defaults, а locationTags добавляет
// даже к старым отборам. Отсутствующий отбор — отказ 409, а не null или пустой объект в ответе 200.
const filters = z.strictObject({
  categories: list(namedId),
  types: list(namedId),
  zones: list(namedId),
  floorsText: string,
  locationTypes: list(namedId),
  locationTags: list(namedId),
  volumeType: z.enum(['all', 'main', 'additional']),
  onlyUnreconciled: z.boolean(),
  source: z.enum(['all', 'api']),
})
// OpenAPI оставляет locations без схемы. Форма из §2.2 и LocationEntry: корпус может не быть задан.
const location = z.strictObject({ zoneId: uuid.nullable(), floors: list(integer) })
const cipher = z.strictObject({ id: uuid, code: string, latestDate: z.iso.date().nullable() })
const material = z.strictObject({
  id: uuid,
  itemId: uuid,
  materialId: uuid.nullable(),
  description: string,
  unit: string,
  unitId: uuid.nullable(),
  quantity: number,
  unitPrice: number,
  total: number,
  qtyRatio: number.nullable(),
  qtyBase: number.nullable(),
  isBase: z.boolean(),
  acquirer: z.enum(['gc', 'contractor']).nullable(),
  status: string,
  needsReview: z.boolean(),
  sortOrder: number,
  externalRef: string.nullable(),
  version: integer,
})
const label = string.refine((s) => s.trim().length > 0, { abort: true })
const printed = z.strictObject({
  costCategoryName: label,
  costTypeName: label,
  // Имя зоны может состоять из пробелов: EstiMat передаёт его без trim.
  locationLabel: string.min(1),
  typeName: string.nullable(),
  notes: string.nullable(),
  files: list(string),
  composition: string.nullable(),
})
const row = z.strictObject({
  id: uuid,
  costTypeId: uuid.nullable(),
  costCategoryId: uuid.nullable(),
  rateId: uuid.nullable(),
  description: string,
  unit: string,
  unitId: uuid.nullable(),
  quantity: number,
  unitPrice: number,
  total: number,
  sortOrder: number,
  locations: list(location),
  locationTypeName: string.nullable(),
  locationTagName: string.nullable(),
  volumeType: string,
  source: string,
  needsReview: z.boolean(),
  externalRef: string.nullable(),
  version: integer,
  materials: list(material),
  rdCiphers: list(cipher),
  printed,
  rowHash: token,
})
const removed = z.strictObject({ itemId: uuid, mark: z.enum(['dropped', 'deleted']), description: string })
const contentEnvelope = z.strictObject({
  data: z.strictObject({
    projectId: uuid,
    estimateId: uuid,
    vorId: uuid,
    vorNo: integer,
    name: string,
    archived: z.boolean(),
    deletionMarked: z.boolean(),
    currentRevision: revision.nullable(),
    filters,
    hashSchemaVersion: integer.positive(), // Не привязываемся к схеме 4: смена схемы предусмотрена контрактом.
    contentToken: token,
    priceToken: token,
    rows: list(row),
    removed: list(removed),
  }),
})

const invalid = (reason) => new EstimatError('invalid', `EstiMat: неверный ответ getVorContent — ${reason}`)

// На входе — разобранный JSON, на выходе то же проверенное data (НЕ для публикации).
// Все схемы без приведения типов, defaults и transform: возвращаем сам исходный объект,
// не меняем порядок/строки и не держим вторую полную копию содержимого. Ошибка без значений ответа.
export function validateVorContent(body) {
  if (!contentEnvelope.validate(body)) throw invalid('форма тела')
  const data = body.data
  const itemIds = new Set()
  const materialIds = new Set()
  for (const item of data.rows) {
    const id = item.id.toLowerCase()
    if (itemIds.has(id)) throw invalid('повтор id строки')
    itemIds.add(id)
    for (const mat of item.materials) {
      if (mat.itemId.toLowerCase() !== id) throw invalid('материал чужой строки')
      const matId = mat.id.toLowerCase()
      if (materialIds.has(matId)) throw invalid('повтор id материала')
      materialIds.add(matId)
    }
  }
  for (const item of data.removed) {
    const id = item.itemId.toLowerCase()
    if (itemIds.has(id)) throw invalid('повтор id строки в removed или в живом составе')
    itemIds.add(id)
  }
  return data
}

// §3.3: машинный код отказа Tender → HTTP. При записи связи неверный sourceContentToken
// отклоняется самим Tender как invalid_request ещё до обращения к EstiMat (У2).
export const TENDER_VOR_LINK_REFUSALS = Object.freeze({
  invalid_request: 400,
  api_key_invalid: 401,
  actor_unknown: 403,
  actor_forbidden: 403,
  tender_not_found: 404,
  tender_not_active: 409,
  project_mismatch: 409,
  object_not_enabled: 409,
  target_version_conflict: 409,
  replace_confirmation_required: 409,
  source_already_linked: 409,
  source_changed: 409,
  source_archived: 409,
  idempotency_in_progress: 409,
  source_selection_unknown: 422,
  source_not_found: 422,
  source_too_large: 422,
  idempotency_conflict: 422,
  rate_limited: 429,
  estimat_unavailable: 502,
  integration_disabled: 503,
})

// §3.2: именно эти шесть кодов применимы к GET.
// Отсутствие доступа сотрудника к объекту и binding.state = disabled — пустой список, не отказ.
export const TENDER_LIST_REFUSALS = Object.freeze(Object.fromEntries([
  'invalid_request', 'api_key_invalid', 'actor_unknown', 'actor_forbidden', 'rate_limited', 'integration_disabled',
].map((code) => [code, TENDER_VOR_LINK_REFUSALS[code]])))

// §2.4: известные отказы content, их HTTP и соответствие коду Tender при записи.
// Для state_conflict соответствие действует только с details.reason = content_changed
// и корректным details.contentToken; неожиданная форма/код — общий отказ, не source_changed.
// 500/прочие сбои от EstiMat — estimat_unavailable; неизвестные коды обрабатываются по failureClass.
const refusal = (status, tenderError) => Object.freeze({ status, tenderError })
export const ESTIMAT_VOR_CONTENT_REFUSALS = Object.freeze({
  validation_failed: refusal(400, 'estimat_unavailable'),
  api_token_required: refusal(401, 'estimat_unavailable'),
  api_token_invalid: refusal(401, 'estimat_unavailable'),
  api_token_revoked: refusal(401, 'estimat_unavailable'),
  api_token_expired: refusal(401, 'estimat_unavailable'),
  insufficient_scope: refusal(403, 'estimat_unavailable'),
  not_found: refusal(404, 'source_not_found'),
  vor_selection_unknown: refusal(409, 'source_selection_unknown'),
  state_conflict: Object.freeze({ ...refusal(409, 'source_changed'), reason: 'content_changed' }),
  rate_limited: refusal(429, 'estimat_unavailable'),
  database_busy: refusal(503, 'estimat_unavailable'),
})
