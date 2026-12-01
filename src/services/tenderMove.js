// Тендер на материалы при переносе основного тендера в другой раздел (utils/tenderMove.js).
//
// Дочерние ищутся по parent_tender_id, а не по встроенному materials_tender: связь не уникальна, а встраивание
// отдаёт только первый. Удалённые (deleted_at) тоже учитываются: при возврате в ОС переезжает прежний, а новый
// создаётся, только если дочернего не было вовсе — иначе ОС → Прочее → ОС давал бы второй тендер на материалы и
// лишний номер.
import { db } from '../api'

const MATERIALS_FIELDS = 'id, public_tender_number, department, object_id, deleted_at'

// parent — основной тендер после правки (id, object_id, work_description, start_date, end_date).
// → { moved: [{ id, ... }], created: { id, public_tender_number } | null }
export async function moveMaterialsWithParent(parent, toDept) {
  const { data: kids, error } = await db
    .from('tenders')
    .select(MATERIALS_FIELDS)
    .eq('parent_tender_id', parent.id)
    .eq('tender_type', 'materials')
    .order('id', { ascending: true })
  if (error) throw error

  if ((kids || []).length > 0) {
    // Объект — как у основного: у тендера на материалы он не правится, а реестр материалов отбирает по объекту.
    const { error: upError } = await db
      .from('tenders')
      .update({ department: toDept, object_id: parent.object_id || null })
      .eq('parent_tender_id', parent.id)
      .eq('tender_type', 'materials')
    if (upError) throw upError
    return { moved: kids, created: null }
  }

  // В ОС у каждого основного тендера есть тендер на материалы — как при создании тендера в ОС.
  if (toDept !== 'construction') return { moved: [], created: null }
  const { data: created, error: insError } = await db
    .from('tenders')
    .insert([{
      object_id: parent.object_id || null,
      work_description: parent.work_description,
      status: 'Не начат',
      start_date: parent.start_date || null,
      end_date: parent.end_date || null,
      tender_type: 'materials',
      parent_tender_id: parent.id,
      department: 'construction',
    }])
    .select('id, public_tender_number')
    .single()
  if (insError) throw insError
  return { moved: [], created }
}
