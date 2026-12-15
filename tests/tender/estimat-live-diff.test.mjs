// Э5a: чистая безопасная проекция content и дифф живых ВОР. Реальный контракт
// 1.32.0 / ред. 4 из integration/osp-tender/samples; синтетические правки,
// без БД, браузера и внешнего сервиса.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { buildEstimatBasis, projectEstimatBasis, projectEstimatContent, compareEstimatContent, estimatActuality } from '../../src/utils/estimatLiveDiff.js'
import * as shared from '../../server/osp-api/src/shared/estimatLiveDiff.js'

const sample = name => JSON.parse(fs.readFileSync(new URL(`../../integration/osp-tender/samples/content-200-${name}.json`, import.meta.url), 'utf8')).response.body.data
const clone = structuredClone
const token = ch => 'sha256:' + ch.repeat(64)
const id = n => 'a1000000-0000-4000-8000-' + String(n).padStart(12, '0')
const compare = (before, after) => compareEstimatContent(after, buildEstimatBasis(before))
const zero = { added: 0, changed: 0, excluded: 0, reordered: 0 }
const changed = (row, field) => row.changes.find(c => c.field === field)
const noPrices = value => {
  if (Array.isArray(value)) { value.forEach(noPrices); return }
  if (!value || typeof value !== 'object') return
  for (const key of Object.keys(value)) {
    assert.ok(!/price|^total$/i.test(key) || key === 'priceChanged', 'Недопустимое поле в ответе: ' + key)
    noPrices(value[key])
  }
}
const simpleRow = (row, n) => ({ ...clone(row), id: id(n), description: 'Строка ' + n, materials: [], rdCiphers: [], sortOrder: n })
const withRows = (data, rows) => ({ ...clone(data), rows, removed: [] })

describe('Э5a: только разрешённые сравнимые поля', () => {
  it('реальный regular: точный текст, количество, материал-экземпляр, места не размножают объёмы', () => {
    const data = sample('regular')
    const before = clone(data)
    const content = projectEstimatContent(data), basis = buildEstimatBasis(data)
    assert.deepEqual(Object.keys(basis).sort(), [
      'contentToken', 'priceToken', 'hashSchemaVersion', 'sourceName', 'sourceArchived', 'sourceDeletionMarked', 'filters', 'rows',
    ].sort())
    assert.deepEqual(Object.keys(content).sort(), [
      'projectId', 'estimateId', 'vorId', 'vorNo', 'name', 'archived', 'deletionMarked', 'currentRevision',
      'contentToken', 'hashSchemaVersion', 'filters', 'rows', 'removed',
    ].sort())
    assert.equal(content.rows.length, data.rows.length)
    assert.equal(content.rows[0].itemId, data.rows[0].id)
    assert.equal(content.rows[0].order, 0)
    assert.equal(content.rows[1].order, 1)
    assert.equal(content.rows[0].quantity, 1250.5)
    assert.equal(content.rows[0].locations.length, 2)
    assert.deepEqual(content.rows[0].locations, data.rows[0].locations)
    assert.equal(content.rows[0].materials[0].id, data.rows[0].materials[0].id)
    assert.equal(content.rows[0].materials[0].quantity, 15006)
    assert.equal(content.rows[0].materials[1].quantity, 1313.03, 'не округлили расход')
    assert.equal(content.rows[0].materials[1].qtyRatio, 1.05)
    assert.equal(content.rows[0].materials[1].materialId, null)
    assert.equal(content.rows[0].printed.composition, data.rows[0].printed.composition)
    assert.deepEqual(content.rows[1].printed.files, data.rows[1].printed.files)
    assert.equal(content.rows[0].rowHash, data.rows[0].rowHash)
    assert.deepEqual(content.rows[0].rdCiphers, [{ code: 'АР-1', latestDate: null }, { code: 'КЖ-2.1', latestDate: '2026-11-02' }])
    assert.equal(basis.priceToken, data.priceToken)
    assert.equal(basis.contentToken, data.contentToken)
    noPrices(content); noPrices(basis.rows); noPrices(basis.filters); noPrices(projectEstimatBasis(basis))
    assert.equal(Object.hasOwn(content.rows[0], 'rateId'), false)
    assert.equal(Object.hasOwn(content.rows[0].materials[0], 'externalRef'), false)
    assert.equal(Object.hasOwn(content.rows[0].materials[0], 'itemId'), false)
    // Изменение проекции не меняет исходный кэш.
    content.rows[0].locations[0].floors.push(123)
    content.rows[0].printed.files.push('добавлено')
    assert.deepEqual(data, before)
    assert.deepEqual(shared.buildEstimatBasis(data), basis)
    assert.deepEqual(shared.projectEstimatContent(data), projectEstimatContent(data))
  })

  it('цены/суммы не меняют потребность; только внутренний булев сигнал priceToken', () => {
    const before = sample('regular'), after = clone(before)
    after.priceToken = token('e')
    after.rows[0].unitPrice = 9999999991
    after.rows[0].total = 9999999992
    after.rows[0].materials[0].total = 9999999993
    after.rows[0].materials[0].unitPrice = 9999999994
    after.rows[0].version += 1
    const result = compare(before, after)
    assert.deepEqual(result.diff.counts, zero)
    assert.equal(result.diff.tokenChanged, false)
    assert.equal(result.diff.priceChanged, true)
    assert.equal(result.diff.schemaChanged, false)
    assert.deepEqual(result.content, projectEstimatContent(before))
    assert.deepEqual(result.diff.rows, [])
    noPrices(result)
    assert.doesNotMatch(JSON.stringify(result), /999999999[1-4]|sha256:e{64}/)
  })

  it('не отдаём неизвестные поля raw и immutable basis, включая исключённые строки и вложенные материалы', () => {
    const data = sample('regular')
    data.debug = { apiKey: 'SECRET_RAW' }
    data.currentRevision.priceToken = 'SECRET_REV'
    data.filters.categories[0].unitPrice = 'SECRET_FILTER'
    data.rows[0].printed.priceToken = 'SECRET_PRINT'
    data.rows[0].locations[0].priceToken = 'SECRET_LOC'
    data.rows[0].rdCiphers[0].unitPrice = 'SECRET_CIPHER'
    data.rows[0].materials[0].hidden = { priceToken: 'SECRET_MATERIAL' }
    const basis = buildEstimatBasis(data)
    basis.basisId = 'SECRET_META'
    basis.reviewedBy = 'SECRET_ACTOR'
    basis.filters.categories[0].total = 'SECRET_OLD_FILTER'
    basis.rows[0].total = 'SECRET_OLD_ROW'
    basis.rows[0].printed.extra = { unitPrice: 'SECRET_OLD_PRINT' }
    basis.rows[0].locations[0].extra = 'SECRET_OLD_LOC'
    basis.rows[0].materials[0].extra = 'SECRET_OLD_MAT'
    basis.rows[1].printed.notes = 'Прежнее примечание'
    const after = clone(data)
    after.rows = [after.rows[1]]
    after.rows[0].printed.notes = 'Новое примечание'
    after.contentToken = token('a')
    const answer = compareEstimatContent(after, basis)
    const history = projectEstimatBasis(basis)
    assert.deepEqual(answer.basis, history)
    assert.equal(answer.diff.excludedRows[0].row, answer.basis.rows[0], 'единственная безопасная проекция строки базиса')
    assert.equal(answer.diff.excludedRows.length, 1)
    assert.equal(answer.diff.excludedRows[0].row.itemId, basis.rows[0].itemId)
    assert.equal(answer.diff.excludedRows[0].reason, 'unknown')
    assert.equal(answer.diff.rows[0].changes.find(c => c.field === 'printed.notes').before, 'Прежнее примечание')
    for (const dto of [answer, history]) {
      noPrices(dto); assert.doesNotMatch(JSON.stringify(dto), /SECRET_/)
    }
    assert.equal(Object.hasOwn(history, 'basisId'), false)
    assert.equal(Object.hasOwn(history, 'priceToken'), false)
  })

  it('все сравнимые UUID проходят формат guid; испорченный базис не выдаёт значения и не превращается в добавление/исключение', () => {
    const actual = sample('regular')
    const corruptions = [
      d => { d.projectId = 'SECRET' }, d => { d.estimateId = 'SECRET' }, d => { d.vorId = 'SECRET' },
      d => { d.currentRevision.id = 'SECRET' }, d => { d.rows[0].id = 'SECRET' },
      d => { d.rows[0].id += '\n' },
      d => { d.rows[0].costCategoryId = 'SECRET' }, d => { d.rows[0].costTypeId = 'SECRET' },
      d => { d.rows[0].locations[0].zoneId = 'SECRET' },
      d => { d.rows[0].materials[0].id = 'SECRET' }, d => { d.rows[0].materials[0].itemId = 'SECRET' },
      d => { d.rows[0].materials[0].materialId = 'SECRET' },
      d => { d.removed.push({ itemId: 'SECRET', mark: 'dropped', description: '' }) },
      ...['categories', 'types', 'zones', 'locationTypes', 'locationTags'].map(k => d => { d.filters[k] = [{id: 'SECRET', name: 'Подпись'}] }),
    ]
    for (const corrupt of corruptions) {
      const raw = clone(actual); corrupt(raw)
      assert.throws(() => projectEstimatContent(raw), e => e instanceof TypeError && !/SECRET/.test(e.message))
    }
    for (const corrupt of [
      b => { b.rows[0].itemId = 'SECRET' }, b => { b.rows[0].costCategoryId = 'SECRET' },
      b => { b.rows[0].costTypeId = 'SECRET' }, b => { b.rows[0].locations[0].zoneId = 'SECRET' },
      b => { b.rows[0].materials[0].id = 'SECRET' }, b => { b.rows[0].materials[0].materialId = 'SECRET' },
      b => { b.filters.categories[0].id = 'SECRET' },
    ]) {
      const basis = buildEstimatBasis(actual); corrupt(basis)
      assert.throws(() => projectEstimatBasis(basis), e => e instanceof TypeError && !/SECRET/.test(e.message))
      assert.throws(() => compareEstimatContent(actual, basis), e => e instanceof TypeError && !/SECRET/.test(e.message))
    }
  })

  it('регистр UUID не меняет идентичность работ, материалов, разделов, зон или фильтров', () => {
    const before = sample('regular')
    const r = before.rows[0]
    r.costCategoryId = id(85); r.costTypeId = id(86); r.locations[0].zoneId = id(87)
    r.materials[0].materialId = id(88)
    before.filters.zones = [{ id: id(87), name: 'Корпус' }]
    const after = clone(before), row = after.rows[0]
    row.id = row.id.toUpperCase(); row.costCategoryId = row.costCategoryId.toUpperCase(); row.costTypeId = row.costTypeId.toUpperCase()
    row.locations[0].zoneId = row.locations[0].zoneId.toUpperCase()
    for (const m of row.materials) { m.id = m.id.toUpperCase(); m.itemId = row.id; if (m.materialId) m.materialId = m.materialId.toUpperCase() }
    after.filters.zones[0].id = after.filters.zones[0].id.toUpperCase()
    const result = compare(before, after)
    assert.deepEqual(result.diff.counts, zero)
    assert.deepEqual(result.diff.rows, [])
    assert.equal(result.diff.filterChanged, false)
    assert.equal(result.content.rows[0].itemId, row.id, 'исходное написание в отображаемом DTO сохраняется')
  })

  it('испорченный тип сравнимого поля, повтор id или чужой родитель материала — отказ без значений ответа', () => {
    const actual = sample('regular')
    for (const corrupt of [
      d => { d.rows = null },
      d => { d.rows[0].description = { unitPrice: 'SECRET' } },
      d => { d.rows[0].printed.files = [{ priceToken: 'SECRET' }] },
      d => { d.filters.categories[0].name = { total: 'SECRET' } },
      d => { d.rows[0].quantity = NaN },
      d => { d.rows[0].rowHash = 'SECRET_NO_HASH' },
      d => { d.rows[0].rowHash += '\n' },
      d => { delete d.filters.categories[0] },
      d => { d.rows[0].materials[0].itemId = d.rows[1].id },
      d => { d.rows.push(clone(d.rows[0])) },
      d => { d.rows[0].materials.push(clone(d.rows[0].materials[0])) },
      d => { d.removed.push({ itemId: d.rows[0].id, mark: 'dropped', description: 'SECRET' }) },
    ]) {
      const data = clone(actual); corrupt(data)
      assert.throws(() => projectEstimatContent(data), e => e instanceof TypeError && !/SECRET/.test(e.message))
    }
    const basis = buildEstimatBasis(actual)
    basis.rows[0].materials[0].quantity = { total: 'SECRET' }
    assert.throws(() => projectEstimatBasis(basis), TypeError)
    assert.throws(() => compareEstimatContent(actual, basis), TypeError)
    assert.throws(() => compareEstimatContent(null, null), TypeError)
    const malformedHash = buildEstimatBasis(actual)
    malformedHash.rows[0].rowHash = 'не хэш'
    assert.throws(() => projectEstimatBasis(malformedHash), TypeError)
    const invalidOrder = buildEstimatBasis(actual)
    invalidOrder.rows[0].order = 99
    assert.throws(() => projectEstimatBasis(invalidOrder), TypeError)
  })
})

describe('Э5a: сравнение состава, структуры, материалов и шифров', () => {
  it('все явные сравнимые поля дают точное было/стало, без потери числовых значений', () => {
    const before = sample('regular'), after = clone(before)
    const r = after.rows[0]
    r.description += ' '
    r.unit = 'м²'
    r.quantity = 1200.125
    r.costCategoryId = id(88)
    r.costTypeId = id(89)
    r.printed.costCategoryName = 'Новый раздел'
    r.printed.costTypeName = 'Новый вид затрат'
    r.printed.locationLabel = 'Корпус 2 · эт. 4'
    r.printed.typeName = 'Технические помещения'
    r.printed.notes = 'Проверить образец'
    r.printed.files = ['разрез.pdf']
    r.printed.composition = 'Новый состав работ'
    r.locations = [{ zoneId: null, floors: [4] }]
    r.locationTypeName = 'Технические помещения'
    r.locationTagName = 'Секция 2'
    r.volumeType = 'additional'
    r.rdCiphers[0].latestDate = '2026-12-02'
    r.rowHash = token('b')
    after.contentToken = token('c')
    const result = compare(before, after), row = result.diff.rows[0]
    assert.equal(row.state, 'changed')
    assert.deepEqual(result.diff.counts, { ...zero, changed: 1 })
    assert.deepEqual(row.changes.map(c => c.field).sort(), [
      'description', 'unit', 'quantity', 'costCategoryId', 'costTypeId', 'locations', 'locationTypeName', 'locationTagName', 'volumeType', 'rdCiphers',
      'printed.costCategoryName', 'printed.costTypeName', 'printed.locationLabel', 'printed.typeName', 'printed.notes', 'printed.files', 'printed.composition',
    ].sort())
    assert.equal(changed(row, 'description').after, r.description, 'не trim')
    assert.deepEqual(changed(row, 'quantity'), { field: 'quantity', before: 1250.5, after: 1200.125 })
    assert.deepEqual(changed(row, 'locations').after, [{ zoneId: null, floors: [4] }])
    assert.equal(result.content.rows[0].quantity, 1200.125)
    assert.equal(result.diff.tokenChanged, true)
    noPrices(result)
  })

  it('порядок зон и этажей не меняет местоположение; проекция хранит исходные массивы, новый этаж виден', () => {
    const before = sample('regular'), after = clone(before)
    before.rows[0].locations.push({ zoneId: null, floors: [-2, 1] })
    after.rows[0].locations = clone(before.rows[0].locations).reverse()
    for (const l of after.rows[0].locations) l.floors.reverse()
    let result = compare(before, after)
    assert.deepEqual(result.diff.counts, zero)
    assert.deepEqual(result.diff.rows, [])
    assert.deepEqual(result.content.rows[0].locations, after.rows[0].locations)
    assert.notDeepEqual(result.content.rows[0].locations, before.rows[0].locations)
    after.rows[0].locations[0].floors.push(9)
    result = compare(before, after)
    assert.equal(result.diff.rows[0].state, 'changed')
    assert.deepEqual(changed(result.diff.rows[0], 'locations').before, before.rows[0].locations)
    assert.deepEqual(changed(result.diff.rows[0], 'locations').after, after.rows[0].locations)
    after.rows[0].locations = clone(before.rows[0].locations)
    after.rows[0].printed.locationLabel += ' (уточнено)'
    result = compare(before, after)
    assert.deepEqual(result.diff.rows[0].changes.map(c => c.field), ['printed.locationLabel'])
  })

  it('материал с одинаковым materialId, но новым id экземпляра — добавлен; удаление и изменения подсвечивают работу', () => {
    const before = sample('regular'), after = clone(before)
    const old = before.rows[0].materials
    const row = after.rows[0]
    const m = row.materials[0]
    const sameCatalog = clone(m)
    sameCatalog.id = id(91)
    m.description = 'Смесь — другая'
    m.unit = 'т'
    m.materialId = id(92)
    m.quantity = 15.006
    m.qtyRatio = 0.012
    row.materials = [m, sameCatalog]
    row.rowHash = token('d')
    after.contentToken = token('e')
    const { content, diff } = compare(before, after)
    const changedRow = diff.rows[0]
    assert.equal(changedRow.state, 'changed')
    assert.equal(diff.counts.changed, 1, 'считаем работу один раз')
    assert.deepEqual(changedRow.materials.map(m => [m.id, m.state]), [
      [old[0].id, 'changed'], [sameCatalog.id, 'added'], [old[1].id, 'excluded'],
    ])
    assert.deepEqual(changedRow.materials[0].changes.map(c => c.field), ['materialId', 'description', 'unit', 'quantity', 'qtyRatio'])
    assert.equal(content.rows[0].materials[0].quantity, 15.006)
    assert.equal(content.rows[0].materials[1].quantity, old[0].quantity)
    assert.equal(changedRow.materials[2].row.quantity, old[1].quantity)
    assert.equal(Object.hasOwn(changedRow.materials[0], 'row'), false)
    noPrices(diff)
  })

  it('порядок материалов сравнивается по общим id внутри работы, не по их названию или справочнику', () => {
    const before = sample('regular'), after = clone(before)
    const old = after.rows[0].materials
    const added = { ...clone(old[0]), id: id(95) }
    after.rows[0].materials = [added, ...old]
    let result = compare(before, after)
    assert.deepEqual(result.diff.rows[0].materials.map(m => [m.state, m.reordered]), [['added', false]])
    assert.equal(result.content.rows[0].materials.length, 3)
    after.rows[0].materials = [old[1], added, old[0]]
    result = compare(before, after)
    assert.deepEqual(result.diff.rows[0].materials.map(m => [m.state, m.reordered]), [
      ['reordered', true], ['added', false], ['reordered', true],
    ])
    assert.equal(result.diff.rows[0].state, 'changed')
  })

  it('добавление/исключение не сдвигает порядок общих id; реальная перестановка отдельно от changed', () => {
    const data = sample('regular')
    const a = simpleRow(data.rows[0], 1), b = simpleRow(data.rows[0], 2), c = simpleRow(data.rows[0], 3), d = simpleRow(data.rows[0], 4)
    const before = withRows(data, [a, b, c])
    const after = withRows(data, [d, a, c])
    after.removed = [{ itemId: b.id, mark: 'dropped', description: b.description }]
    after.contentToken = token('9')
    let result = compare(before, after)
    assert.deepEqual(result.diff.counts, { added: 1, changed: 0, excluded: 1, reordered: 0 })
    assert.deepEqual(result.diff.rows.map(r => r.state), ['added'])
    assert.equal(result.diff.excludedRows[0].reason, 'dropped')
    assert.equal(result.diff.excludedRows[0].row.quantity, b.quantity)
    const reordered = withRows(data, [c, { ...a, quantity: 5 }, d])
    result = compare(before, reordered)
    assert.deepEqual(result.diff.counts, { added: 1, changed: 1, excluded: 1, reordered: 2 })
    assert.deepEqual(result.diff.rows.map(r => [r.state, r.reordered]), [['reordered', true], ['changed', true], ['added', false]])
    assert.equal(result.diff.excludedRows[0].reason, 'unknown')
  })

  it('removed из реального образца различает dropped/deleted; отсутствующая причина не додумывается', () => {
    const current = sample('removed')
    const before = clone(current)
    const unknown = simpleRow(current.rows[0], 99)
    before.rows.push(...current.removed.map((r, i) => ({ ...simpleRow(current.rows[0], i + 10), id: r.itemId, description: r.description })), unknown)
    before.removed = []
    const result = compare(before, current)
    assert.deepEqual(result.diff.counts, { ...zero, excluded: 3 })
    assert.deepEqual(result.diff.excludedRows.map(r => [r.row.itemId, r.reason]), [
      ...current.removed.map(r => [r.itemId, r.mark]), [unknown.id, 'unknown'],
    ])
    assert.deepEqual(result.content.removed, current.removed)
    assert.equal(result.content.rows.length, 1)
    noPrices(result)
  })

  it('шифры сортируются по код/дата, меняются отдельно при том же rowHash', () => {
    const before = sample('regular'), after = clone(before)
    after.rows[0].rdCiphers.reverse()
    assert.deepEqual(compare(before, after).diff.counts, zero, 'порядок шифров не меняет содержимое')
    after.rows[0].rdCiphers[0].latestDate = '2026-12-03'
    after.contentToken = token('8')
    const result = compare(before, after)
    assert.equal(result.content.rows[0].rowHash, before.rows[0].rowHash)
    assert.deepEqual(result.diff.rows[0].changes.map(c => c.field), ['rdCiphers'])
    assert.equal(result.diff.counts.changed, 1)
    assert.equal(result.diff.tokenChanged, true)
  })

  it('неизвестное отличие rowHash той же схемы видно; новая схема без изменений значений не притворяется changed', () => {
    const before = sample('regular'), after = clone(before)
    after.rows[0].rowHash = token('8')
    after.contentToken = token('7')
    let result = compare(before, after)
    assert.equal(result.diff.schemaChanged, false)
    assert.equal(result.diff.rows[0].state, 'changed')
    assert.deepEqual(result.diff.rows[0].changes, [{ field: 'rowHash', before: before.rows[0].rowHash, after: after.rows[0].rowHash }])
    after.hashSchemaVersion++
    result = compare(before, after)
    assert.equal(result.diff.schemaChanged, true, 'нужно обычное принятие на новом базисе')
    assert.equal(result.diff.tokenChanged, true)
    assert.deepEqual(result.diff.counts, zero)
    assert.deepEqual(result.diff.rows, [])
    after.rows[0].quantity += 1
    result = compare(before, after)
    assert.equal(result.diff.rows[0].state, 'changed')
    assert.deepEqual(result.diff.rows[0].changes.map(c => c.field), ['quantity'])
  })

  it('имя/архивность/пометка удаления вне токена; изменение фильтров отдельно, порядок выбора не изменение набора', () => {
    for (const name of ['archived', 'deletion-marked']) {
      const actual = sample(name), previous = { ...clone(actual), archived: false, deletionMarked: false, name: 'Прежнее имя' }
      const result = compare(previous, actual)
      assert.equal(result.diff.tokenChanged, false)
      assert.deepEqual(result.diff.counts, zero)
      assert.deepEqual(result.diff.headerChanges.map(c => c.field), [
        'sourceName', name === 'archived' ? 'sourceArchived' : 'sourceDeletionMarked',
      ])
      assert.equal(result.content[name === 'archived' ? 'archived' : 'deletionMarked'], true)
    }
    const before = sample('regular')
    before.filters.zones = [{ id: id(101), name: 'Зона 1' }, { id: id(102), name: 'Зона 2' }]
    const after = clone(before)
    after.filters.zones.reverse()
    assert.equal(compare(before, after).diff.filterChanged, false)
    after.filters.onlyUnreconciled = !before.filters.onlyUnreconciled
    after.contentToken = token('6')
    assert.equal(compare(before, after).diff.filterChanged, true)
  })

  it('фильтры сравнивают канон отбора EstiMat: UUID-множества, подписи не часть отбора, диапазоны этажей не раскрываем', () => {
    const before = sample('regular')
    before.filters.floorsText = '1, 2'
    for (const k of ['categories', 'types', 'zones', 'locationTypes', 'locationTags']) {
      before.filters[k] = [{ id: id(101), name: 'Подпись 1' }, { id: id(102), name: 'Подпись 2' }]
    }
    const after = clone(before)
    after.filters.floorsText = '2,1'
    for (const k of ['categories', 'types', 'zones', 'locationTypes', 'locationTags']) {
      after.filters[k].reverse()
      after.filters[k][0].id = after.filters[k][0].id.toUpperCase()
      after.filters[k][0].name = 'Переименовано'
      after.filters[k].push(clone(after.filters[k][0]))
    }
    let result = compare(before, after)
    assert.equal(result.diff.filterChanged, false)
    assert.deepEqual(result.content.filters, after.filters, 'подписи/порядок/текст не канонизируются в проекции')
    after.filters.categories = [{ id: id(103), name: 'Фактически новый выбор' }]
    assert.equal(compare(before, after).diff.filterChanged, true)
    const a = clone(before), b = clone(before)
    a.filters.floorsText = ' -3--1, 2-4, 6, \ufeff 6 '
    b.filters.floorsText = '6,2-4,-3--1'
    assert.equal(compare(a, b).diff.filterChanged, false)
    b.filters.floorsText = '-3,-2,-1,2,3,4,6'
    assert.equal(compare(a, b).diff.filterChanged, true, '2-4 не равняется 2,3,4 по канону EstiMat')
    a.filters.floorsText = '2–4, 6' // whitelist EstiMat удаляет длинное тире, не превращает его в дефис.
    b.filters.floorsText = '6,24'
    assert.equal(compare(a, b).diff.filterChanged, false)
    for (const [key, value] of [['volumeType','additional'], ['source','api'], ['onlyUnreconciled',true]]) {
      const c = clone(before); c.filters[key] = value
      assert.equal(compare(before, c).diff.filterChanged, true, key)
    }
  })

  it('крупный ВОР 6000×4: неизменный дифф пуст, полный current только один раз, одно изменение даёт одну запись', () => {
    const data = sample('regular'), mat = data.rows[0].materials[0]
    const rowTemplate = data.rows[0]
    data.rows = Array.from({ length: 6000 }, (_, i) => {
      const row = simpleRow(rowTemplate, i + 1)
      row.materials = Array.from({ length: 4 }, (_, j) => ({
        ...clone(mat), id: id(100000 + i * 4 + j), itemId: row.id, sortOrder: j,
      }))
      return row
    })
    const basis = buildEstimatBasis(data)
    let result = compareEstimatContent(data, basis)
    assert.equal(result.content.rows.length, 6000)
    assert.equal(result.content.rows.reduce((n, r) => n + r.materials.length, 0), 24000)
    assert.deepEqual(result.diff.rows, [])
    assert.deepEqual(result.diff.excludedRows, [])
    assert.deepEqual(result.diff.counts, zero)
    data.rows.at(-1).materials[2].quantity += 1
    data.rows.at(-1).rowHash = token('5')
    data.contentToken = token('6')
    result = compareEstimatContent(data, basis)
    assert.equal(result.diff.rows.length, 1)
    assert.equal(result.diff.rows[0].itemId, data.rows.at(-1).id)
    assert.equal(result.diff.rows[0].materials.length, 1)
    assert.deepEqual(result.diff.counts, { ...zero, changed: 1 })
  })

  it('отсутствие базиса: новые позиции без выдуманного сравнения токенов и цены', () => {
    const data = sample('regular')
    const result = compareEstimatContent(data, null)
    assert.deepEqual(result.diff.counts, { ...zero, added: data.rows.length })
    assert.ok(result.diff.rows.every(r => r.state === 'added' && r.materials.every(m => m.state === 'added')))
    assert.equal(result.diff.tokenChanged, false)
    assert.equal(result.diff.priceChanged, false)
    assert.equal(result.diff.schemaChanged, false)
    noPrices(result)
  })
})

describe('Э5a: актуальность относительно выпуска', () => {
  const now = Date.parse('2026-12-11T10:00:00.000Z')
  const at = age => new Date(now - age * 1000).toISOString()
  const live = (age, extra = {}) => ({ status: 'ok', hasPayload: true, contentToken: token('a'), okAt: at(age), ...extra })
  const act = (source, releasedToken = token('a')) => estimatActuality(source, releasedToken, { now, intervalSec: 300 })
  it('равные/разные токены, не выгружено и подтверждённая пустая ведомость', () => {
    assert.deepEqual(act(live(0)), { actuality: 'actual', fresh: true })
    assert.deepEqual(act(live(0), token('b')), { actuality: 'changed', fresh: true })
    assert.deepEqual(act(live(0), null), { actuality: 'not_released', fresh: true })
    assert.deepEqual(act(live(0, { rowsCount: 0 })), { actuality: 'actual', fresh: true })
    assert.deepEqual(act(live(0, { priceToken: token('e') })), { actuality: 'actual', fresh: true })
  })
  it('ровно два интервала ещё свежо, свежее по ×3 только у всех приостановленных', () => {
    assert.deepEqual(act(live(600)), { actuality: 'actual', fresh: true })
    assert.deepEqual(act(live(601)), { actuality: 'unknown', fresh: false })
    assert.deepEqual(act(live(1800, { intervalMultiplier: 3 })), { actuality: 'actual', fresh: true })
    assert.deepEqual(act(live(1801, { intervalMultiplier: 3 })), { actuality: 'unknown', fresh: false })
    assert.deepEqual(act(live(601, { intervalMultiplier: 1 })), { actuality: 'unknown', fresh: false })
  })
  it('unavailable приоритетнее свежести; ошибка, frozen/null, нет кэша или срока, будущая дата — unknown', () => {
    for (const status of ['not_found', 'selection_unknown']) {
      assert.deepEqual(act({ status }), { actuality: 'source_unavailable', fresh: false })
      assert.deepEqual(act(live(1, { status })), { actuality: 'source_unavailable', fresh: false })
    }
    for (const source of [null, live(1, { status: 'error' }), live(1, { status: 'forbidden' }),
      live(1, { hasPayload: false }), live(1, { contentToken: null }), live(1, { contentToken: 'bad' }), live(1, { okAt: null }),
      live(-1), live(1, { intervalMultiplier: 0 }), { status: 'ok' }]) {
      assert.deepEqual(act(source), { actuality: 'unknown', fresh: false })
    }
  })
})
