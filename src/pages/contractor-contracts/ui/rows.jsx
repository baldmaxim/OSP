// Строки VorTable из ПДЦ: часть договора → разделы (с вложенными) → работа → материал под ней (как лист «КП»).
import { filterVorRows, nameMatches, searchWords } from '../../../components/vor-table/vorRows'
import { vatMode, vatWords } from './parts'

const workRows = (out, row, folds, materials) => {
  const withMaterial = materials && row.hasMaterial
  const open = withMaterial && folds.isOpen(`m:${row.id}`)
  out.push({
    id: row.id, kind: materials ? 'work' : 'item', r: row,
    ...(withMaterial ? { foldKey: `m:${row.id}`, collapsed: !open, foldLabel: `Материал позиции ${row.code}` } : {}),
  })
  if (open) out.push({ id: `m:${row.id}`, kind: 'material', r: row })
}

// Ветка раздела для отбора keep: свои позиции и вложенные разделы в порядке ведомости; без позиций раздела нет.
function branches(part, keep) {
  const own = new Map()
  part.rows.forEach((row, at) => {
    if (keep && !keep(row)) return
    if (!own.has(row.sectionId)) own.set(row.sectionId, [])
    own.get(row.sectionId).push({ at, row })
  })
  const children = new Map()
  for (const section of part.sections) {
    if (!children.has(section.parentId)) children.set(section.parentId, [])
    children.get(section.parentId).push(section)
  }
  const build = (section) => {
    const items = [...(own.get(section.id) || [])]
    for (const child of children.get(section.id) || []) {
      const node = build(child)
      if (node) items.push({ at: node.at, node })
    }
    if (!items.length) return null
    items.sort((a, b) => a.at - b.at)
    return { section, items, at: items[0].at, rows: items.flatMap((item) => (item.node ? item.node.rows : [item.row])) }
  }
  return (children.get(null) || []).map(build).filter(Boolean).sort((a, b) => a.at - b.at)
}

function sectionRows(out, node, depth, folds, materials) {
  const { section } = node
  const key = `s:${section.id}`
  const open = folds.isOpen(key)
  out.push({ id: key, kind: 'section', depth, className: 'bid-kp-section', num: section.num, label: section.name, rows: node.rows, foldKey: key, collapsed: !open })
  if (!open) return
  for (const item of node.items) {
    if (item.node) sectionRows(out, item.node, depth + 1, folds, materials)
    else workRows(out, item.row, folds, materials)
  }
}

/**
 * parts — derived.parts; folds — useFolds (ключи «s:<ID раздела>» и «m:<ID позиции>»); materials — строка материала под
 * работой; docs — строка части перед её разделами (по умолчанию — когда частей несколько); keep(row) — отбор позиций.
 * Строки разделов и частей несут rows — свои позиции вместе с вложенными, после отбора; строки позиций — r (Row модели).
 */
export function treeRows(parts, { folds, materials = false, docs = parts.length > 1, keep }) {
  const out = []
  // Разные режимы НДС у частей — режим назван у каждой.
  const mixed = new Set(parts.map((part) => vatMode(part.vat))).size > 1
  for (const part of parts) {
    const nodes = branches(part, keep)
    if (!nodes.length) continue
    if (docs) {
      const label = mixed ? `${part.ref.label} · цены ${vatWords(vatMode(part.vat))}` : part.ref.label
      out.push({ id: `g:${part.ref.key}`, kind: 'doc', className: 'bid-kp-doc', label, partKey: part.ref.key, rows: nodes.flatMap((node) => node.rows) })
    }
    for (const node of nodes) sectionRows(out, node, 0, folds, materials)
  }
  return out
}

// Один раздел без вложенных — для сводного списка разделов (смета «Общая по разделам»).
export function pushSection(out, { key, num, name, rows, folds, materials = false }) {
  const open = folds.isOpen(key)
  out.push({ id: `s:${key}`, kind: 'section', depth: 0, className: 'bid-kp-section', num, label: name, rows, foldKey: key, collapsed: !open })
  if (open) for (const row of rows) workRows(out, row, folds, materials)
}

// Поиск по строкам дерева: совпавшие позиции и путь к ним; textOf({ kind, r }) — где искать.
export function searchRows(rows, query, textOf) {
  const words = searchWords(query)
  return words.length ? filterVorRows(rows, (row) => nameMatches(textOf(row), words)) : rows
}

export const groupLabel = (row) => <>{row.num && <span className="vor-muted">{row.num}</span>}{row.label}</>
