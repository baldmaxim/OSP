// ГСР объекта — запросы к базе (миграция 20270315). Таблицы: object_gsr_items (позиции), object_gsr_contractors (линии
// подрядчиков), object_gsr_log (история, пишут только триггеры и загрузка). Читает право «Объекты», пишет только
// администратор — проверяет база; охват объектов — правило базы. Расчёты — utils/objectGsr.js.
import { db } from '../api'
import { fetchAllRows } from '../utils/fetchAllRows'
import { chunkList } from '../utils/inChunks'

export const GSR_ITEM_COLUMNS = 'id, object_id, parent_id, sort_order, code, name, caption, customer_start, customer_end, baseline_start, baseline_end, created_by_name, created_at, updated_by_name, updated_at'
export const GSR_CONTRACTOR_COLUMNS = 'id, item_id, object_id, counterparty_id, counterparty_name, tender_id, tender_label, start_date, end_date, note, sort_order, created_by_name, created_at, updated_by_name, updated_at'
export const GSR_LOG_COLUMNS = 'id, object_id, item_id, item_label, contractor_id, contractor_label, entity, action, changes, changed_by_name, changed_at'
export const GSR_LOG_PAGE = 100

// ГСР ещё нет: база раньше миграции (таблиц нет, шлюз их не знает).
export const isGsrMissing = (error) => ['PGRST205', '42P01', 'PGRST202', '42883'].includes(error?.code)
  || /does not exist|could not find the (table|function)/i.test(String(error?.message || ''))
// Нет прав: шлюз отказал по праву раздела «Объекты» (42501) или права сняты аварийным откатом (Supabase).
export const isGsrDenied = (error) => error?.code === '42501' || /permission denied/i.test(String(error?.message || ''))

function check({ data, error }) {
  if (error) throw error
  return data
}

// Позиции и подрядчики объекта — двумя параллельными запросами. { available: false, reason: 'missing' } — ГСР в базе ещё
// нет («появится после обновления базы»), reason: 'denied' — нет прав.
export async function loadGsr(objectId) {
  try {
    const [items, contractors] = await Promise.all([
      fetchAllRows((from, to) => db.from('object_gsr_items').select(GSR_ITEM_COLUMNS).eq('object_id', objectId)
        .order('sort_order', { ascending: true }).order('id', { ascending: true }).range(from, to)),
      fetchAllRows((from, to) => db.from('object_gsr_contractors').select(GSR_CONTRACTOR_COLUMNS).eq('object_id', objectId)
        .order('sort_order', { ascending: true }).order('id', { ascending: true }).range(from, to)),
    ])
    return { available: true, reason: null, items, contractors }
  } catch (error) {
    if (isGsrMissing(error)) return { available: false, reason: 'missing', items: [], contractors: [] }
    if (isGsrDenied(error)) return { available: false, reason: 'denied', items: [], contractors: [] }
    throw error
  }
}

// История — новые сверху, порциями: всего объекта или одной позиции (вместе с её подрядчиками). beforeId — «показать ещё».
export async function loadGsrLog(objectId, { itemId = null, beforeId = null, limit = GSR_LOG_PAGE } = {}) {
  let q = db.from('object_gsr_log').select(GSR_LOG_COLUMNS).eq('object_id', objectId)
  if (itemId) q = q.eq('item_id', itemId)
  if (beforeId) q = q.lt('id', beforeId)
  return check(await q.order('id', { ascending: false }).limit(limit)) || []
}

// ── Позиции ────────────────────────────────────────────────────────────────────────────────────────
const ITEM_FIELDS = ['parent_id', 'sort_order', 'code', 'name', 'caption', 'customer_start', 'customer_end', 'baseline_start', 'baseline_end']
const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => Object.hasOwn(obj || {}, k)).map((k) => [k, obj[k]]))

export async function createGsrItem(objectId, fields) {
  return check(await db.from('object_gsr_items').insert({ object_id: objectId, ...pick(fields, ITEM_FIELDS) })
    .select(GSR_ITEM_COLUMNS).single())
}

export async function updateGsrItem(id, patch) {
  return check(await db.from('object_gsr_items').update(pick(patch, ITEM_FIELDS)).eq('id', id).select(GSR_ITEM_COLUMNS).single())
}

// Удаление позиции: её подпозиции и подрядчики уходят вместе с ней (в истории — одна запись).
export async function deleteGsrItem(id) {
  check(await db.from('object_gsr_items').delete().eq('id', id))
}

// Перестановка и перенос между группами: [{ id, sort_order, parent_id? }] — по одной строке, по 5 одновременно.
export async function applyGsrPlacement(updates = []) {
  for (const part of chunkList(updates, 5)) {
    await Promise.all(part.map((u) => db.from('object_gsr_items').update(pick(u, ['sort_order', 'parent_id'])).eq('id', u.id).then(check)))
  }
}

// «Сгруппировать» (utils/objectGsr.js groupPlan): новая группа на месте первой выбранной, выбранные — в неё по порядку.
export async function groupGsrItems(objectId, plan, name) {
  const group = await createGsrItem(objectId, { parent_id: plan.parentId, sort_order: plan.sortOrder, name })
  await applyGsrPlacement(plan.ids.map((id, k) => ({ id, parent_id: group.id, sort_order: k + 1 })))
  return group
}

// ── Подрядчики ─────────────────────────────────────────────────────────────────────────────────────
const CONTRACTOR_FIELDS = ['counterparty_id', 'counterparty_name', 'tender_id', 'tender_label', 'start_date', 'end_date', 'note', 'sort_order']

// object_id — по правилу записи (охват объекта); база всё равно ставит объект позиции.
export async function createGsrContractor(objectId, itemId, fields) {
  return check(await db.from('object_gsr_contractors').insert({ item_id: itemId, object_id: objectId, ...pick(fields, CONTRACTOR_FIELDS) })
    .select(GSR_CONTRACTOR_COLUMNS).single())
}

export async function updateGsrContractor(id, patch) {
  return check(await db.from('object_gsr_contractors').update(pick(patch, CONTRACTOR_FIELDS)).eq('id', id).select(GSR_CONTRACTOR_COLUMNS).single())
}

export async function deleteGsrContractor(id) {
  check(await db.from('object_gsr_contractors').delete().eq('id', id))
}

// ── Загрузка из Excel ──────────────────────────────────────────────────────────────────────────────
// items — utils/objectGsr.js importPayload; только в пустой ГСР; ответ — число позиций.
export async function importGsr(objectId, items, source) {
  return check(await db.rpc('object_gsr_import', { p_object: objectId, p_items: items, p_source: source || null }))
}

// ── Справочники формы подрядчика (только при её открытии) ─────────────────────────────────────────────
// Тендеры объекта — основные, не удалённые; победители — подрядчиком по умолчанию. Нет прав на тендеры — пустой список
// (подрядчика можно указать без тендера).
export async function loadGsrTenderPickers(objectId) {
  const settle = async (p) => { try { return await p } catch { return [] } }
  const tenders = await settle(fetchAllRows((from, to) => db.from('tenders')
    .select('id, object_id, public_tender_number, parent_tender_id, work_description, status, deleted_at')
    .eq('object_id', objectId).order('public_tender_number', { ascending: false }).order('id', { ascending: true }).range(from, to)))
  const live = tenders.filter((t) => !t.deleted_at && !t.parent_tender_id)
  const winners = []
  for (const part of chunkList(live.map((t) => t.id), 100)) {
    winners.push(...await settle(db.from('tender_winners').select('tender_id, counterparty_id').in('tender_id', part).then(check)))
  }
  const ids = [...new Set(winners.map((w) => w.counterparty_id).filter(Boolean))]
  const names = []
  for (const part of chunkList(ids, 100)) {
    names.push(...await settle(db.from('counterparties').select('id, name').in('id', part).then(check)))
  }
  return { tenders: live, winners, winnerNames: new Map(names.map((c) => [c.id, c.name])) }
}
