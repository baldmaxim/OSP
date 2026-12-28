// ПСДЦ части договора → разделы и строки раздела «Договоры» (§3.5–3.6 плана). Суммы строк — из базы, не пересчитываются.
import { amendmentLabel } from '../../../utils/dcRequestContracts.js'
import { fromQtyUnits, mulDiv, toKopecks, toQtyUnits, toScaled } from './money.js'

// Поля psdc_compare, изменение которых отмечает строку: наименование, единица, норма, объём, цены, ДМ, материал, завод.
const MARKED_FIELDS = new Set(['name', 'unit', 'consumption_norm', 'volume', 'material_price', 'work_price', 'customer_material', 'materials', 'manufacturer'])
const NO_SECTION = 'Без раздела'
const NO_MATERIAL = 'Материал не указан в ПДЦ'

const text = (value) => String(value ?? '').trim()

/**
 * Часть ПДЦ.
 *
 * ref — PartRef из buildContracts; pdc — ответ loadPdc: { total, vatRate, vatIncluded, rows, changes }.
 *
 * → Part { ref, vat: { rate: number|null, included }, total: копейки,
 *          sections: [{ id, num, name, depth, parentId }] в порядке ведомости, rows: Row[] в порядке ведомости }
 *
 * Row: id, logicalLineId, documentId, partKey, sectionId (всегда раздел из sections: строкам без раздела заводится «Без раздела»),
 * code, name, unit, dm, material, maker, hasMaterial (позиция материальная — §3.6), changed («ДС № N» или пусто);
 * деньги в копейках: workPrice, unitPrice (цена акта, у ДМ — работа), matPrice (на единицу работы), matUnitPrice (на единицу
 * материала, только для показа), matCost, workCost, total;
 * количества: volume, norm, need — числа; volumeText, normText — точные строки базы; volumeUnits, needUnits — стотысячные.
 */
export function buildPart(ref, pdc) {
  const kept = pdc.rows.filter((r) => r.row_kind && !r.legacy_deleted)

  const sections = []
  const bySection = new Map()
  for (const r of kept) {
    if (r.row_kind !== 'section') continue
    const section = { id: r.id, num: r.number || '', name: r.name || '', depth: 0, parentId: r.parent_section_id || null }
    sections.push(section)
    bySection.set(r.id, section)
  }
  // Вложенный раздел идёт в ведомости после своего — глубина родителя к этому моменту уже посчитана.
  for (const section of sections) {
    const parent = bySection.get(section.parentId)
    section.parentId = parent ? parent.id : null
    section.depth = parent ? parent.depth + 1 : 0
  }

  const changedLabel = ref.changeNumber ? amendmentLabel({ contract_number: ref.changeNumber }) : ''
  const marks = (changedLabel && pdc.changes?.rows) || {}
  const isMarked = (mark) => mark?.status === 'new' || (mark?.status === 'changed' && mark.fields.some((f) => MARKED_FIELDS.has(f)))

  const noSectionId = `none:${ref.key}`
  let orphans = false
  const rows = []
  for (const r of kept) {
    if (r.row_kind !== 'process') continue
    if (!bySection.has(r.parent_section_id)) orphans = true
    const volumeUnits = toQtyUnits(r.volume) ?? 0
    // Норма — два знака; пустая равна единице.
    const normHundredths = toScaled(r.consumption_norm, 2) ?? 100
    const needUnits = mulDiv(volumeUnits, normHundredths, 100)
    const dm = r.is_customer_material === true
    const matPrice = toKopecks(r.material_price) ?? 0
    const matCost = toKopecks(r.material_cost) ?? 0
    const material = text(r.materials)
    const hasMaterial = !!material || matPrice !== 0 || matCost !== 0 || dm
    rows.push({
      id: r.id,
      logicalLineId: r.logical_line_id,
      documentId: ref.documentId,
      partKey: ref.key,
      sectionId: bySection.has(r.parent_section_id) ? r.parent_section_id : noSectionId,
      code: r.number || '',
      name: r.name || '',
      unit: r.unit || '',
      volume: fromQtyUnits(volumeUnits),
      volumeText: String(r.volume ?? '0'),
      volumeUnits,
      dm,
      workPrice: toKopecks(r.work_price) ?? 0,
      unitPrice: toKopecks(dm ? r.work_price : r.unit_price) ?? 0,
      matCost,
      workCost: toKopecks(r.work_cost) ?? 0,
      total: toKopecks(r.total_cost) ?? 0,
      norm: normHundredths / 100,
      normText: String(r.consumption_norm ?? '1'),
      need: fromQtyUnits(needUnits),
      needUnits,
      matPrice,
      matUnitPrice: needUnits ? mulDiv(matCost, 100000, needUnits) : matPrice,
      material: material || (hasMaterial ? NO_MATERIAL : ''),
      maker: text(r.manufacturer),
      hasMaterial,
      changed: isMarked(marks[r.id]) ? changedLabel : '',
    })
  }
  if (orphans) sections.unshift({ id: noSectionId, num: '', name: NO_SECTION, depth: 0, parentId: null })

  return {
    ref,
    vat: { rate: pdc.vatRate == null || pdc.vatRate === '' ? null : Number(pdc.vatRate), included: pdc.vatIncluded !== false },
    total: toKopecks(pdc.total) ?? 0,
    sections,
    rows,
  }
}
