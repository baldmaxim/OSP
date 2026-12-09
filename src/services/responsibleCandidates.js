// Кого можно назначать ответственным (миграция 20270313): список для выбора на странице и настройка вкладки /admin →
// «Ответственные». Список считает база — responsible_candidates(ключ): страница видит только id, ФИО и роль, настройку не
// читает. Нет миграции (или аварийный откат) — { missing: true }: страница берёт прежнее правило выбора.
import { db } from '../api'
import { isMissingResponsibleSchema } from '../utils/responsiblePickers'

const cache = new Map() // ключ выбора → промис { list, missing }

// → { list: [{ user_id, display_name, role, role_label }], missing: false } | { list: [], missing: true }
export function fetchResponsibleCandidates(pickerKey, { force = false } = {}) {
  if (!force && cache.has(pickerKey)) return cache.get(pickerKey)
  const run = (async () => {
    const { data, error } = await db.rpc('responsible_candidates', { p_picker: pickerKey })
    if (error) {
      if (isMissingResponsibleSchema(error)) return { list: [], missing: true }
      throw error
    }
    // Набор строк функции — всегда массив (пустой — пустой список); не массив — функции нет (так отвечает и стенд UI).
    if (!Array.isArray(data)) return { list: [], missing: true }
    return { list: data, missing: false }
  })()
  cache.set(pickerKey, run)
  run.catch(() => cache.delete(pickerKey))
  return run
}

// После правки настройки в /admin — списки страниц перечитываются при следующем открытии.
export function clearResponsibleCandidatesCache() {
  cache.clear()
}

// ── Настройка (только администратор) ────────────────────────────────────────────────────────────────────

const ELIGIBILITY_COLUMNS = 'id, picker_key, role, user_id, allow, created_at'

// → { pickers: [{ key, label, section, sort_order }], rows: [...], missing: false } | { missing: true }
export async function fetchResponsibleSettings() {
  const [pickersRes, rowsRes] = await Promise.all([
    db.from('responsible_pickers').select('key, label, section, sort_order').order('sort_order', { ascending: true }).order('key'),
    db.from('responsible_eligibility').select(ELIGIBILITY_COLUMNS).order('created_at', { ascending: true }).order('id'),
  ])
  const err = pickersRes.error || rowsRes.error
  if (err) {
    if (isMissingResponsibleSchema(err)) return { pickers: [], rows: [], missing: true }
    throw err
  }
  return { pickers: pickersRes.data || [], rows: rowsRes.data || [], missing: false }
}

// Сохранить настройку одного выбора: draft — { roles, added, excluded } (как pickerSetting). Пишется только разница со строками
// базы: снятые роли и люди удаляются, новые добавляются, «добавлен» ↔ «исключён» — сменой allow.
export async function saveResponsibleSetting(pickerKey, rows, draft) {
  const own = (rows || []).filter(r => r.picker_key === pickerKey)
  const wantRoles = new Set(draft.roles)
  const wantUser = new Map([...draft.added.map(id => [id, true]), ...draft.excluded.map(id => [id, false])])

  const removeIds = []
  const flips = []
  const haveRoles = new Set()
  const haveUsers = new Set()
  for (const r of own) {
    if (r.role) {
      haveRoles.add(r.role)
      if (!wantRoles.has(r.role)) removeIds.push(r.id)
    } else if (r.user_id) {
      haveUsers.add(r.user_id)
      if (!wantUser.has(r.user_id)) removeIds.push(r.id)
      else if (wantUser.get(r.user_id) !== r.allow) flips.push({ id: r.id, allow: wantUser.get(r.user_id) })
    }
  }
  const inserts = [
    ...[...wantRoles].filter(role => !haveRoles.has(role)).map(role => ({ picker_key: pickerKey, role, allow: true })),
    ...[...wantUser].filter(([id]) => !haveUsers.has(id)).map(([user_id, allow]) => ({ picker_key: pickerKey, user_id, allow })),
  ]

  if (removeIds.length) {
    const { error } = await db.from('responsible_eligibility').delete().in('id', removeIds)
    if (error) throw error
  }
  for (const f of flips) {
    const { error } = await db.from('responsible_eligibility').update({ allow: f.allow }).eq('id', f.id)
    if (error) throw error
  }
  if (inserts.length) {
    const { error } = await db.from('responsible_eligibility').insert(inserts)
    if (error) throw error
  }
  clearResponsibleCandidatesCache()
  return { removed: removeIds.length, changed: flips.length, added: inserts.length }
}
