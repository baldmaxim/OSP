// Права по направлениям тендеров (хотфикс 17.12.2026): в «Правах доступа» — четыре галочки «Просмотр» (tenders_dept_*),
// роль видит только отмеченные направления. Правила без браузера: ключи разделов, разрешённые направления, выбор в реестре и
// ?dept= по разрешённым, запрос по разрешённым, отбор строк смежных экранов. Реестр, хаб, карточка и «Права доступа» — стенд
// tests/tender/ui (ниже, этап интерфейса).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  NO_EDIT_SECTIONS, ROLES, SECTIONS, TENDER_DEPT_SECTIONS, VIEW_ONLY_SECTIONS, hasSectionPermission,
} from '../../src/contexts/roleConstants.js'
import {
  DEPTS_STORAGE_KEY, allDeptsSelected, allowedTenderDepts, defaultDepts, deptFromParam, deptsQueryFilter, deptsTitle,
  loadDepts, normalizeDepts, saveDepts, tenderInDepts, toggleDept,
} from '../../src/utils/tenderDeptSelection.js'
import { DEPARTMENT_KEYS } from '../../src/utils/tenderMove.js'

const memoryStorage = (init = {}) => {
  const data = new Map(Object.entries(init))
  return { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), data }
}
// canView роли: просмотр только перечисленных разделов.
const viewer = (...sections) => (section) => sections.includes(section)
const GO = ['warranty']
const ALL = [...DEPARTMENT_KEYS]

describe('Разделы прав направлений тендеров', () => {
  it('четыре ключа сразу после «Тендеров», с понятными подписями; правки у них нет, но предпросмотр роли их показывает', () => {
    const keys = Object.keys(SECTIONS)
    const at = keys.indexOf('tenders')
    assert.deepEqual(keys.slice(at + 1, at + 5),
      ['tenders_dept_construction', 'tenders_dept_warranty', 'tenders_dept_joint', 'tenders_dept_other'])
    assert.equal(SECTIONS.tenders_dept_construction, 'Тендеры: ОС (основное строительство)')
    assert.equal(SECTIONS.tenders_dept_warranty, 'Тендеры: ГО (гарантийный отдел)')
    assert.equal(SECTIONS.tenders_dept_joint, 'Тендеры: совместные')
    assert.equal(SECTIONS.tenders_dept_other, 'Тендеры: прочее')
    assert.deepEqual(Object.keys(TENDER_DEPT_SECTIONS), DEPARTMENT_KEYS)
    assert.deepEqual([...NO_EDIT_SECTIONS].sort(), Object.values(TENDER_DEPT_SECTIONS).sort())
    // Не VIEW_ONLY_SECTIONS: тот скрывает раздел в «Просмотре от имени роли».
    for (const s of NO_EDIT_SECTIONS) assert.ok(!VIEW_ONLY_SECTIONS.has(s), s)
  })

  it('hasSectionPermission: администратор видит все, роль — по галочкам, предпросмотр показывает то же, что роль', () => {
    const perms = { tenders: { can_view: true, can_edit: false }, tenders_dept_warranty: { can_view: true, can_edit: false } }
    const role = { role: 'go_dept', permissions: perms, isSuperAdmin: false, previewActive: false }
    const preview = { ...role, previewActive: true }
    for (const ctx of [role, preview]) {
      assert.equal(hasSectionPermission(ctx, 'tenders_dept_warranty', 'view'), true)
      assert.equal(hasSectionPermission(ctx, 'tenders_dept_construction', 'view'), false)
    }
    const admin = { role: ROLES.ADMIN, permissions: {}, isSuperAdmin: false, previewActive: false }
    for (const key of Object.values(TENDER_DEPT_SECTIONS)) assert.equal(hasSectionPermission(admin, key, 'view'), true, key)
  })
})

describe('Разрешённые направления', () => {
  it('по галочкам роли, в порядке справочника; администратор — все; нет галочек — пусто', () => {
    assert.deepEqual(allowedTenderDepts(() => true), ALL)
    assert.deepEqual(allowedTenderDepts(viewer('tenders_dept_warranty')), GO)
    assert.deepEqual(allowedTenderDepts(viewer('tenders_dept_other', 'tenders_dept_construction')), ['construction', 'other'])
    assert.deepEqual(allowedTenderDepts(viewer('tenders', 'tenders_materials')), [], 'право «Тендеры» без направлений — ничего не открывает')
  })
})

describe('Выбор направлений по разрешённым', () => {
  it('нормализация: запрещённые отбрасываются; пусто — ОС, если она разрешена, иначе все разрешённые; без разрешённых — пусто', () => {
    assert.deepEqual(normalizeDepts(['construction', 'warranty'], GO), ['warranty'])
    assert.deepEqual(normalizeDepts(['construction'], GO), GO, 'сохранён только запрещённый ОС — берём разрешённое')
    assert.deepEqual(normalizeDepts([], GO), GO)
    assert.deepEqual(normalizeDepts(['warranty'], ['construction', 'joint']), ['construction'], 'ОС разрешена — по умолчанию она')
    assert.deepEqual(normalizeDepts(['x'], ['warranty', 'joint']), ['warranty', 'joint'], 'без ОС — все разрешённые')
    assert.deepEqual(normalizeDepts(['construction'], []), [])
    assert.deepEqual(defaultDepts([]), [])
    assert.deepEqual(defaultDepts(ALL), ['construction'])
    // Без второго параметра — как прежде.
    assert.deepEqual(normalizeDepts([]), ['construction'])
    assert.deepEqual(normalizeDepts(['other', 'x', 'warranty']), ['warranty', 'other'])
  })

  it('сохранённый выбор сужается до разрешённых, запрещённые не сохраняются', () => {
    const storage = memoryStorage({ [DEPTS_STORAGE_KEY]: '["construction","warranty","other"]' })
    assert.deepEqual(loadDepts(storage, GO), GO)
    assert.deepEqual(loadDepts(storage, ['warranty', 'other']), ['warranty', 'other'])
    assert.deepEqual(loadDepts(storage, ALL), ['construction', 'warranty', 'other'])
    assert.deepEqual(loadDepts(memoryStorage({ [DEPTS_STORAGE_KEY]: '{битое' }), GO), GO)
    assert.deepEqual(loadDepts(memoryStorage(), GO), GO, 'первый вход роли без ОС')
    saveDepts(['construction', 'warranty', 'joint'], storage, ['warranty', 'joint'])
    assert.equal(storage.getItem(DEPTS_STORAGE_KEY), '["warranty","joint"]')
    saveDepts(['construction'], storage, [])
    assert.equal(storage.getItem(DEPTS_STORAGE_KEY), '["warranty","joint"]', 'без разрешённых направлений выбор не перезаписывается')
  })

  it('галочки в пределах разрешённых: чужое не выбирается; повтор по единственному — все разрешённые', () => {
    const two = ['warranty', 'joint']
    assert.deepEqual(toggleDept(['warranty'], 'construction', two), ['warranty'], 'запрещённое направление не выбирается')
    assert.deepEqual(toggleDept(['warranty'], 'joint', two), ['warranty', 'joint'])
    assert.deepEqual(toggleDept(['warranty', 'joint'], 'warranty', two), ['joint'])
    assert.deepEqual(toggleDept(['warranty'], 'warranty', two), ['warranty', 'joint'], 'все разрешённые, не все четыре')
    assert.deepEqual(toggleDept(['warranty'], 'warranty', GO), GO)
    assert.deepEqual(toggleDept(['construction'], 'warranty'), ['construction', 'warranty'], 'без ограничения — как прежде')
    assert.equal(allDeptsSelected(['warranty', 'joint'], two), true)
    assert.equal(allDeptsSelected(['warranty'], two), false)
    assert.equal(allDeptsSelected(['warranty'], []), false, 'нет разрешённых — «все» не выбраны')
    assert.equal(allDeptsSelected(['construction', 'warranty', 'joint', 'other']), true)
  })

  it('?dept=: запрещённое направление отбрасывается — реестр берёт сохранённый выбор', () => {
    assert.deepEqual(deptFromParam('warranty', GO), ['warranty'])
    assert.equal(deptFromParam('construction', GO), null)
    assert.equal(deptFromParam('materials', GO), null)
    assert.deepEqual(deptFromParam('other'), ['other'], 'без ограничения — как прежде')
  })

  it('заголовок: одно разрешённое направление — прежний заголовок его страницы', () => {
    assert.equal(deptsTitle(loadDepts(memoryStorage(), GO)), 'Тендеры — Гарантийный отдел')
    assert.equal(deptsTitle(['warranty', 'joint']), 'Тендеры — ГО, Совместные', 'два разрешённых из четырёх — не «все направления»')
  })

  it('запрос: только разрешённые; с ОС — пустое направление (старые записи), без ОС — eq-список', () => {
    assert.deepEqual(deptsQueryFilter(['construction', 'warranty'], GO), { in: ['warranty'] }, 'запрещённая ОС в запрос не попадает')
    assert.deepEqual(deptsQueryFilter(['warranty'], GO), { in: ['warranty'] })
    assert.deepEqual(deptsQueryFilter(['construction', 'joint'], ['construction', 'joint']),
      { or: 'department.is.null,department.eq.construction,department.eq.joint' })
    assert.deepEqual(deptsQueryFilter(['construction'], []), { in: [] }, 'нет разрешённых — пустой отбор, страница тендеры не запрашивает')
  })

  it('строки: направление пустое — ОС; в разрешённых или нет', () => {
    assert.equal(tenderInDepts({ department: 'warranty' }, GO), true)
    assert.equal(tenderInDepts({ department: 'joint' }, GO), false)
    assert.equal(tenderInDepts({ department: null }, GO), false, 'пустое направление — ОС, роли ГО она не видна')
    assert.equal(tenderInDepts({ department: '' }, ['construction']), true)
  })
})
