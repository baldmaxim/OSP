// КОПИЯ src/utils/estimatLiveDiff.js — не править здесь: правка в оригинале, затем node scripts/sync-osp-api-shared.mjs
// Живые ВОР EstiMat, контракт v1 ред. 4 (§2.2–2.3, план §6.2).
// Общая чистая проекция и сравнение для сервера и интерфейса. На входе — data
// проверенного ответа content, НЕ конверт {data}; базис из закрытой схемы.
// Токены/хэши непрозрачны. Не пересчитываем количество/расход/стоимость,
// не размножаем работу по зонам, не тянем цены, версии и служебные поля DTO.

const invalid = () => { throw new TypeError('Некорректная структура состава или базиса ВОР EstiMat') }
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : invalid()
const string = value => typeof value === 'string' ? value : invalid()
// DTO ред. 4 использует z.guid(): не ограничиваем версию UUID, но не
// допускаем произвольную строку в полях идентичности. Написание сохраняем
// для отображения; в ключах сопоставления регистр незначим.
const uuid = value => typeof value === 'string' && value.length === 36 && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value : invalid()
const nullableUuid = value => value === null ? null : uuid(value)
// Только формат контракта, никаких вычислений или толкования токенов.
const isToken = value => typeof value === 'string' && value.length === 71 && /^sha256:[0-9a-f]{64}$/.test(value)
const token = value => isToken(value) ? value : invalid()
const nullableString = value => value === null ? null : string(value)
const number = value => typeof value === 'number' && Number.isFinite(value) ? value : invalid()
const integer = value => Number.isSafeInteger(value) ? value : invalid()
const positiveInteger = value => Number.isSafeInteger(value) && value > 0 ? value : invalid()
const nullableNumber = value => value === null ? null : number(value)
const boolean = value => typeof value === 'boolean' ? value : invalid()
const list = value => {
  if (!Array.isArray(value)) return invalid()
  for (let i = 0; i < value.length; i++) if (!Object.hasOwn(value, i)) return invalid()
  return value
}
const identity = id => id.toLowerCase()
const compareText = (a, b) => a === b ? 0 : a < b ? -1 : 1

// Явный список каждого уровня. Даже у испорченного базиса (например, лишнее
// поле с ценой внутри printed/files/filters/materials) в ответ не попадёт
// необработанный объект: лишнее игнорируем, неправильный тип — отказ.
function namedId(value) {
  const row = object(value)
  return { id: uuid(row.id), name: string(row.name) }
}
function projectFilters(value) {
  const f = object(value)
  return {
    categories: list(f.categories).map(namedId),
    types: list(f.types).map(namedId),
    zones: list(f.zones).map(namedId),
    floorsText: string(f.floorsText),
    locationTypes: list(f.locationTypes).map(namedId),
    volumeType: string(f.volumeType),
    onlyUnreconciled: boolean(f.onlyUnreconciled),
    source: string(f.source),
    locationTags: list(f.locationTags).map(namedId),
  }
}
function projectPrinted(value) {
  const p = object(value)
  return {
    costCategoryName: string(p.costCategoryName),
    costTypeName: string(p.costTypeName),
    locationLabel: string(p.locationLabel),
    typeName: nullableString(p.typeName),
    notes: nullableString(p.notes),
    files: list(p.files).map(string),
    composition: nullableString(p.composition),
  }
}
function projectLocations(values) {
  return list(values).map(value => {
    const r = object(value)
    return { zoneId: nullableUuid(r.zoneId), floors: list(r.floors).map(integer) }
  })
}
function projectCiphers(values) {
  // Код и дата актуальной версии — сравниваются отдельно от rowHash. ID
  // шифра в содержимое не входит. Порядок кода/даты однозначный и одинаковый
  // в браузере и Node (без localeCompare/национальной сортировки).
  return list(values).map(value => {
    const r = object(value)
    return { code: string(r.code), latestDate: nullableString(r.latestDate) }
  }).sort((a, b) => compareText(a.code, b.code) || compareText(a.latestDate ?? '', b.latestDate ?? ''))
}
function projectMaterial(value, order, itemId, fromBasis) {
  const m = object(value)
  if (fromBasis) {
    if (m.order !== order) invalid()
  } else if (identity(uuid(m.itemId)) !== identity(itemId)) invalid()
  return {
    id: uuid(m.id), order,
    materialId: nullableUuid(m.materialId),
    description: string(m.description), unit: string(m.unit),
    quantity: number(m.quantity), qtyRatio: nullableNumber(m.qtyRatio),
  }
}
function projectRows(values, fromBasis = false) {
  const items = new Set(), materials = new Set()
  return list(values).map((value, order) => {
    const r = object(value)
    const itemId = uuid(fromBasis ? r.itemId : r.id)
    if (fromBasis && r.order !== order) invalid()
    if (items.has(identity(itemId))) invalid()
    items.add(identity(itemId))
    return {
      itemId, order, rowHash: token(r.rowHash),
      description: string(r.description), unit: string(r.unit), quantity: number(r.quantity),
      costCategoryId: nullableUuid(r.costCategoryId), costTypeId: nullableUuid(r.costTypeId),
      printed: projectPrinted(r.printed),
      locations: projectLocations(r.locations),
      locationTypeName: nullableString(r.locationTypeName), locationTagName: nullableString(r.locationTagName),
      volumeType: string(r.volumeType),
      rdCiphers: projectCiphers(r.rdCiphers),
      materials: list(r.materials).map((value, i) => {
        const m = projectMaterial(value, i, itemId, fromBasis)
        if (materials.has(identity(m.id))) invalid()
        materials.add(identity(m.id))
        return m
      }),
    }
  })
}
function projectRevision(value) {
  if (value === null) return null
  const r = object(value)
  return { id: uuid(r.id), seq: integer(r.seq), mode: string(r.mode), createdAt: string(r.createdAt) }
}
function projectRemoved(values, rows) {
  const ids = new Set(rows.map(r => identity(r.itemId)))
  return list(values).map(value => {
    const r = object(value)
    const itemId = uuid(r.itemId), id = identity(itemId)
    if (ids.has(id) || (r.mark !== 'dropped' && r.mark !== 'deleted')) invalid()
    ids.add(id)
    return { itemId, mark: r.mark, description: string(r.description) }
  })
}

// Безопасный DTO текущего состава: НЕ raw payload и не basis. Обычные
// маршруты, книга и клиент могут использовать проекцию без сметных цен.
export function projectEstimatContent(data) {
  const d = object(data)
  const rows = projectRows(d.rows)
  return {
    projectId: uuid(d.projectId), estimateId: uuid(d.estimateId),
    vorId: uuid(d.vorId), vorNo: integer(d.vorNo), name: string(d.name),
    archived: boolean(d.archived), deletionMarked: boolean(d.deletionMarked),
    currentRevision: projectRevision(d.currentRevision),
    contentToken: token(d.contentToken), hashSchemaVersion: positiveInteger(d.hashSchemaVersion),
    filters: projectFilters(d.filters), rows, removed: projectRemoved(d.removed, rows),
  }
}

// Внутренний базис сравнения start/ack/release. Только priceToken нужен для
// булева сигнала: этот объект нельзя отдавать в публичный ответ целиком.
export function buildEstimatBasis(data) {
  const d = object(data)
  return {
    contentToken: token(d.contentToken), priceToken: token(d.priceToken),
    hashSchemaVersion: positiveInteger(d.hashSchemaVersion),
    sourceName: string(d.name), sourceArchived: boolean(d.archived), sourceDeletionMarked: boolean(d.deletionMarked),
    filters: projectFilters(d.filters), rows: projectRows(d.rows),
  }
}
// История замороженной/завершённой связи читается без текущего кэша.
// Повторная проекция неизменяемого базиса: цена и служебные поля БД наружу
// не идут, даже если появились лишние свойства или вложенные поля.
export function projectEstimatBasis(value) {
  const b = object(value)
  return {
    contentToken: token(b.contentToken),
    hashSchemaVersion: positiveInteger(b.hashSchemaVersion),
    sourceName: string(b.sourceName), sourceArchived: boolean(b.sourceArchived),
    sourceDeletionMarked: boolean(b.sourceDeletionMarked),
    filters: projectFilters(b.filters), rows: projectRows(b.rows, true),
  }
}
// Все значения на этой границе — уже проекции. Строки/числа сравниваем
// как есть, без округления, trim, пересчёта или нормализации названий.
function equal(a, b) {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) return a.length === b.length && a.every((v, i) => equal(v, b[i]))
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(k => equal(a[k], b[k]))
}
const ROW_FIELDS = [
  'description', 'unit', 'quantity', 'costCategoryId', 'costTypeId',
  'locationTypeName', 'locationTagName', 'volumeType', 'locations', 'rdCiphers',
]
const PRINTED_FIELDS = ['costCategoryName', 'costTypeName', 'locationLabel', 'typeName', 'notes', 'files', 'composition']
const MATERIAL_FIELDS = ['materialId', 'description', 'unit', 'quantity', 'qtyRatio']

// Добавление/удаление позиции не сдвигает «порядок» всех оставшихся.
// Сравниваем относительные индексы ТОЛЬКО общих id в двух списках.
function reorderedIds(previous, current, key) {
  const oldIds = new Set(previous.map(key)), newIds = new Set(current.map(key))
  const oldCommon = previous.filter(row => newIds.has(key(row))).map(key)
  const newCommon = current.filter(row => oldIds.has(key(row))).map(key)
  const result = new Set()
  for (let i = 0; i < newCommon.length; i++) if (oldCommon[i] !== newCommon[i]) result.add(newCommon[i])
  return result
}
// normalizeLocations EstiMat (vor-content.ts, ред. 4): порядок зон и
// этажей в массиве не часть местоположения. Сортируем копии для сравнения;
// printed.locationLabel и сами массивы в публичном DTO остаются как есть.
function compareLocationsValue(locations) {
  return locations.map(l => ({
    zoneId: l.zoneId === null ? null : identity(l.zoneId),
    floors: [...l.floors].sort((a, b) => a - b),
  })).sort((a, b) => compareText(a.zoneId ?? '', b.zoneId ?? ''))
}
function comparableField(value, field) {
  if (field === 'locations') return compareLocationsValue(value)
  if (['costCategoryId', 'costTypeId', 'materialId'].includes(field)) {
    return value === null ? null : identity(value)
  }
  return value
}
function changedFields(before, after, fields, prefix = '') {
  const changes = []
  for (const k of fields) {
    if (!equal(comparableField(before[k], prefix + k), comparableField(after[k], prefix + k))) changes.push({ field: prefix + k, before: before[k], after: after[k] })
  }
  return changes
}
function compareMaterials(current, previous = []) {
  if (!current.length && !previous.length) return []
  const key = m => identity(m.id)
  const oldById = new Map(previous.map(m => [key(m), m]))
  const newIds = new Set(current.map(key))
  const moved = reorderedIds(previous, current, key)
  const out = []
  for (const m of current) {
    const old = oldById.get(key(m))
    if (!old) {
      out.push({ id: m.id, state: 'added', reordered: false, changes: [] })
      continue
    }
    const reordered = moved.has(key(m))
    const changes = changedFields(old, m, MATERIAL_FIELDS)
    if (changes.length || reordered) out.push({ id: m.id, state: changes.length ? 'changed' : 'reordered', reordered, changes })
  }
  for (const m of previous) {
    if (!newIds.has(key(m))) out.push({ id: m.id, state: 'excluded', reordered: false, changes: [], row: m })
  }
  return out
}
function compareRow(row, old, reordered, schemaChanged) {
  if (!old) {
    return { itemId: row.itemId, state: 'added', reordered: false, changes: [], materials: compareMaterials(row.materials) }
  }
  const changes = [
    ...changedFields(old, row, ROW_FIELDS),
    ...changedFields(old.printed, row.printed, PRINTED_FIELDS, 'printed.'),
  ]
  const materials = compareMaterials(row.materials, old.materials)
  const materialsChanged = materials.length > 0
  // rowHash покрывает печатное содержание, но не шифры. Изменение токена
  // неизвестного поля не скрываем даже при одинаковых сравнимых значениях.
  // При смене схемы сравниваем только значения (schemaChanged отдельно).
  const knownHashChange = changes.some(c => c.field !== 'rdCiphers') || materialsChanged
  if (!schemaChanged && old.rowHash !== row.rowHash && !knownHashChange) {
    changes.push({ field: 'rowHash', before: old.rowHash, after: row.rowHash })
  }
  if (!changes.length && !materialsChanged && !reordered) return null
  return {
    itemId: row.itemId, state: changes.length || materialsChanged ? 'changed' : 'reordered',
    reordered, changes, materials,
  }
}

// Сравнение самого отбора, не его подписей: правила EstiMat
// vor-identity.ts / canonicalFloorsText. Диапазон 2-4 намеренно НЕ
// раскрываем в 2,3,4 — для идентичности ВОР это разные отборы. Не
// пересчитываем filtersKey, contentToken или хэши; только сравниваем
// значения по каноническим правилам, сохраняя исходные подписи и текст.
function compareFilterValue(filters) {
  const ids = rows => [...new Set(rows.map(r => identity(r.id)))].sort()
  const floors = filters.floorsText.replace(/[^0-9,-]/g, '').split(',').filter(Boolean)
  return {
    categories: ids(filters.categories), types: ids(filters.types), zones: ids(filters.zones),
    locationTypes: ids(filters.locationTypes), locationTags: ids(filters.locationTags),
    floorsText: [...new Set(floors)].sort().join(','),
    volumeType: filters.volumeType, onlyUnreconciled: filters.onlyUnreconciled, source: filters.source,
  }
}

// Diff содержит только id, признаки и значения изменённых полей; полные
// текущие строки живут в content ровно один раз, исключённые — из safe basis.
// Дифф разреженный: отсутствие id работы/материала означает без изменений.
// Состояние reordered может сочетаться с changed; counts.reordered включает
// оба случая, а associated state показывает главный тип изменения.
export function compareEstimatContent(data, basis = null) {
  const content = projectEstimatContent(data)
  const currentPriceToken = token(object(data).priceToken)
  const old = basis == null ? null : projectEstimatBasis(basis)
  // Токен цен нужен только для булева сравнения; безопасный базис уже построен
  // и может быть отдан вместе с диффом, без второй глубокой проекции.
  const oldPriceToken = old ? token(object(basis).priceToken) : null
  const previous = old?.rows || []
  const key = row => identity(row.itemId)
  const oldById = new Map(previous.map(row => [key(row), row]))
  const currentIds = new Set(content.rows.map(key))
  const moved = reorderedIds(previous, content.rows, key)
  const schemaChanged = !!old && old.hashSchemaVersion !== content.hashSchemaVersion
  const rows = []
  for (const row of content.rows) {
    const entry = compareRow(row, oldById.get(key(row)), moved.has(key(row)), schemaChanged)
    if (entry) rows.push(entry)
  }
  const reasons = new Map(content.removed.map(row => [identity(row.itemId), row.mark]))
  const excludedRows = previous.filter(row => !currentIds.has(key(row)))
    .map(row => ({ row, reason: reasons.get(key(row)) || 'unknown' }))
  const counts = { added: 0, changed: 0, excluded: excludedRows.length, reordered: 0 }
  for (const row of rows) {
    if (row.state === 'added') counts.added++
    if (row.state === 'changed') counts.changed++
    if (row.reordered) counts.reordered++
  }
  const headerChanges = old ? changedFields(old, {
    sourceName: content.name, sourceArchived: content.archived, sourceDeletionMarked: content.deletionMarked,
  }, ['sourceName', 'sourceArchived', 'sourceDeletionMarked']) : []
  return {
    content,
    basis: old,
    diff: {
      counts, rows, excludedRows,
      filterChanged: !!old && !equal(compareFilterValue(old.filters), compareFilterValue(content.filters)),
      headerChanges, schemaChanged,
      tokenChanged: !!old && old.contentToken !== content.contentToken,
      priceChanged: !!old && oldPriceToken !== currentPriceToken,
    },
  }
}

function millis(value) {
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'number') return value
  if (typeof value === 'string' && value.length) return Date.parse(value)
  return NaN
}

// Актуальность ВОР — равенство непрозрачного contentToken с последним
// выпуском, не с ack. Успешная проверка действительна не дольше двух
// интервалов; когда ВСЕ связи источника приостановлены, интервал ×3.
// Неудачная проверка не делает прежний кэш свежим. Для frozen/ended
// источник отсутствует (null), истории недостаточно для актуальности.
export function estimatActuality(source, releasedToken, { now = Date.now(), intervalSec = 300 } = {}) {
  const unknown = { actuality: 'unknown', fresh: false }
  if (!source || typeof source !== 'object') return unknown
  if (source.status === 'not_found' || source.status === 'selection_unknown') {
    return { actuality: 'source_unavailable', fresh: false }
  }
  if (source.status !== 'ok' || source.hasPayload !== true ||
      !isToken(source.contentToken)) return unknown
  const multiplier = source.intervalMultiplier ?? 1
  const checked = millis(source.okAt), current = millis(now)
  if (!Number.isFinite(checked) || !Number.isFinite(current) || current < checked ||
      typeof intervalSec !== 'number' || !Number.isFinite(intervalSec) || intervalSec <= 0 ||
      ![1, 3].includes(multiplier) || current - checked > 2 * intervalSec * multiplier * 1000) return unknown
  if (releasedToken == null) return { actuality: 'not_released', fresh: true }
  if (!isToken(releasedToken)) return unknown
  return { actuality: source.contentToken === releasedToken ? 'actual' : 'changed', fresh: true }
}
