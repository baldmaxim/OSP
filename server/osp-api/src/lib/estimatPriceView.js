// Только сервер, только внутреннее представление актуального data из readLink после проверки
// canViewPrices. Не передавать в базисы, историю, файлы или общую проекцию ВОР.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const invalid = () => new TypeError('Некорректные данные сметных цен EstiMat')

function ident(value) {
  if (typeof value !== 'string' || value.length !== 36 || !uuid.test(value)) throw invalid()
  return value
}
function amounts(row) {
  if (!Number.isFinite(row?.unitPrice) || !Number.isFinite(row?.total)) throw invalid()
  // Не округляем и не пересчитываем полученные из EstiMat значения.
  return { unitPrice: row.unitPrice, total: row.total }
}

export function projectEstimatPriceView(data) {
  if (!Array.isArray(data?.rows)) throw invalid()
  const works = []
  const materials = []
  const workIds = new Set()
  const materialIds = new Set()
  for (const row of data.rows) {
    const itemId = ident(row?.id)
    const workKey = itemId.toLowerCase()
    if (workIds.has(workKey) || !Array.isArray(row.materials)) throw invalid()
    workIds.add(workKey)
    works.push({ itemId, ...amounts(row) })
    for (const material of row.materials) {
      // Идентификатор записи материала в позиции, а не ID материала справочника.
      const materialId = ident(material?.id)
      const materialKey = materialId.toLowerCase()
      if (ident(material.itemId).toLowerCase() !== workKey || materialIds.has(materialKey)) throw invalid()
      materialIds.add(materialKey)
      materials.push({ itemId, materialId, ...amounts(material) })
    }
  }
  return { works, materials }
}
