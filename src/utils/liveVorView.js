// Строки живой ВОР для общей таблицы. Работы собраны как на листе «КП» книги EstiMat: по первому появлению категории, вида работ
// внутри неё и местоположения внутри вида, внутри ветки — порядок сметы; материалы — в порядке, отданном сервером. Номера
// присваиваются после группировки и до поиска и отбора. Исключённые позиции номеров не получают.
const lower = (value) => String(value ?? '').toLowerCase()
const idName = (id, name) => JSON.stringify([lower(id), name || ''])

export const REMOVED_REASONS = { dropped: 'Исключена из отбора', deleted: 'Удалена из сметы', unknown: 'Причина исключения не подтверждена' }
export const EXCLUDED_SECTION = 'Исключённые позиции — не входят в текущие объёмы'

function child(map, key, name) {
  let node = map.get(key)
  if (!node) {
    node = { key, name, children: new Map(), works: [] }
    map.set(key, node)
  }
  return node
}

function groupWorks(works) {
  const root = new Map()
  for (const work of works) {
    const printed = work.printed || {}
    const category = child(root, idName(work.costCategoryId, printed.costCategoryName), printed.costCategoryName || 'Без категории')
    const type = child(category.children, idName(work.costTypeId, printed.costTypeName), printed.costTypeName || 'Без вида работ')
    child(type.children, printed.locationLabel || '', printed.locationLabel || 'Без местоположения').works.push(work)
  }
  return root
}

const rowClassName = (kind, excluded, diff) => ['lv-row', kind === 'material' ? 'lv-material' : '',
  excluded ? 'lv-excluded' : diff?.state ? `lv-${diff.state}` : ''].filter(Boolean).join(' ')

const position = (fields) => ({ ...fields, className: rowClassName(fields.kind, fields.excluded, fields.diff) })

export function buildLiveVorRows(content, diff) {
  const changed = new Map((diff?.rows || []).map((d) => [lower(d.itemId), d]))
  const rows = []
  let workNo = 0

  const addWork = (work) => {
    const number = String(++workNo)
    const d = changed.get(lower(work.itemId))
    const materials = work.materials || []
    const removed = (d?.materials || []).filter((m) => m.state === 'excluded' && m.row)
    rows.push(position({
      id: `work:${work.itemId}`, kind: 'work', number, row: work, itemId: work.itemId, diff: d,
      foldKey: materials.length || removed.length ? `work:${work.itemId}` : null,
      foldLabel: `Материалы к работе ${number} · ${work.description}`,
    }))
    const byId = new Map((d?.materials || []).map((m) => [lower(m.id), m]))
    materials.forEach((m, index) => {
      rows.push(position({
        id: `mat:${work.itemId}:${m.id}`, kind: 'material', number: `${number}.${index + 1}`, row: m, itemId: work.itemId,
        diff: byId.get(lower(m.id)), workAdded: d?.state === 'added',
      }))
    })
    for (const m of removed) {
      rows.push(position({ id: `oldmat:${work.itemId}:${m.id}`, kind: 'material', row: m.row, diff: m, excluded: true, reason: 'Материал исключён из состава' }))
    }
  }

  const walk = (nodes, depth, prefix) => {
    for (const node of nodes.values()) {
      const key = `${prefix}/${node.key}`
      rows.push({ id: `group:${key}`, kind: 'section', depth, name: node.name, foldKey: `group:${key}` })
      if (depth < 2) walk(node.children, depth + 1, key)
      else node.works.forEach(addWork)
    }
  }
  walk(groupWorks(content?.rows || []), 0, '')

  const excluded = diff?.excludedRows || []
  if (excluded.length) rows.push({ id: 'excluded', kind: 'section', depth: 0, name: EXCLUDED_SECTION, foldKey: null })
  for (const entry of excluded) {
    const work = entry.row
    rows.push(position({
      id: `oldwork:${work.itemId}`, kind: 'work', row: work, excluded: true, reason: REMOVED_REASONS[entry.reason] || REMOVED_REASONS.unknown,
      foldKey: work.materials?.length ? `oldwork:${work.itemId}` : null,
      foldLabel: `Материалы к исключённой работе · ${work.description}`,
    }))
    for (const m of work.materials || []) {
      rows.push(position({ id: `oldworkmat:${work.itemId}:${m.id}`, kind: 'material', row: m, excluded: true, reason: 'Из исключённой работы' }))
    }
  }
  return rows
}

// «Только изменения»: изменённые и исключённые позиции; у добавленной работы — все её материалы.
export const isLiveChange = (row) => !!(row.excluded || row.diff || row.workAdded)

// Свёрнутые вручную разделы скрывают всё вложенное, свёрнутая работа — свои материалы.
export function foldLiveVorRows(rows, collapsed) {
  const out = []
  let hiddenDepth = null
  let materialsHidden = false
  for (const row of rows) {
    if (row.kind === 'section') {
      if (hiddenDepth != null && row.depth > hiddenDepth) continue
      hiddenDepth = row.foldKey != null && collapsed.has(row.foldKey) ? row.depth : null
      materialsHidden = false
    } else {
      if (hiddenDepth != null) continue
      if (row.kind === 'work') materialsHidden = row.foldKey != null && collapsed.has(row.foldKey)
      else if (materialsHidden) continue
    }
    out.push(row.foldKey != null && collapsed.has(row.foldKey) ? { ...row, collapsed: true } : row)
  }
  return out
}
