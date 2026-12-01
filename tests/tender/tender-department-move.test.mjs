// Перенос тендера между разделами (решение пользователя 01.12.2026): правила формы без браузера — utils/tenderMove.js.
// Окно правки на стенде — tender-department-move-ui.test.mjs, запрет для не-администратора в базе —
// tender-department-move-db.test.mjs.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEPARTMENT_KEYS, canMoveTender, departmentShort, moveNotes, moveProblem, objectsForDepartment, rowInRegistry,
  statusInDepartment, tenderDepartmentKey,
} from '../../src/utils/tenderMove.js'

const OBJECTS = [
  { id: 'os', name: 'Событие 6.2', status: 'main_construction' },
  { id: 'go', name: 'ЖК Сданный', status: 'warranty_service' },
]

describe('Перенос тендера между разделами — правила', () => {
  it('четыре раздела; переносится только основной тендер; пустое направление — ОС', () => {
    assert.deepEqual(DEPARTMENT_KEYS, ['construction', 'warranty', 'joint', 'other'])
    assert.equal(canMoveTender({ tender_type: 'main' }), true)
    assert.equal(canMoveTender({}), true, 'старые записи без tender_type — основные')
    assert.equal(canMoveTender({ tender_type: 'materials' }), false)
    assert.equal(canMoveTender(null), false)
    assert.equal(tenderDepartmentKey({ department: null }), 'construction')
    assert.equal(tenderDepartmentKey({ department: 'joint' }), 'joint')
    assert.deepEqual(['construction', 'warranty', 'joint', 'other'].map(departmentShort), ['ОС', 'ГО', 'Совместные', 'Прочее'])
  })

  it('объекты формы — по разделу назначения, как в форме создания', () => {
    assert.deepEqual(objectsForDepartment(OBJECTS, 'construction').map(o => o.id), ['os'])
    assert.deepEqual(objectsForDepartment(OBJECTS, 'warranty').map(o => o.id), ['go'])
    assert.deepEqual(objectsForDepartment(OBJECTS, 'joint').map(o => o.id), ['os', 'go'])
    assert.deepEqual(objectsForDepartment(OBJECTS, 'other').map(o => o.id), ['os', 'go'])
    assert.deepEqual(objectsForDepartment(null, 'joint'), [])
  })

  it('«Заявка на тендер» в ОС — «Подготовка ВОР», в остальных разделах статус сохраняется', () => {
    assert.equal(statusInDepartment('Заявка на тендер', 'construction'), 'Подготовка ВОР')
    for (const d of ['warranty', 'joint', 'other']) assert.equal(statusInDepartment('Заявка на тендер', d), 'Заявка на тендер')
    assert.equal(statusInDepartment('Идет тендерная процедура', 'construction'), 'Идет тендерная процедура')
  })

  it('объект: ОС — только объект ОС, ГО — только ГО, совместные — любой из реестра, прочее — можно без объекта', () => {
    const ok = (to, objectId) => moveProblem({ to, objectId, objects: OBJECTS, fromStatus: 'Подведение итогов', toStatus: 'Подведение итогов' })
    assert.equal(ok('construction', 'os'), null)
    assert.match(ok('construction', 'go'), /не относится к разделу «Основное строительство»/)
    assert.match(ok('construction', null), /объект обязателен/)
    assert.equal(ok('warranty', 'go'), null)
    assert.match(ok('warranty', 'os'), /не относится к разделу «Гарантийный отдел»/)
    assert.match(ok('warranty', null), /объект обязателен/)
    assert.equal(ok('joint', 'os'), null)
    assert.equal(ok('joint', 'go'), null)
    assert.match(ok('joint', null), /объект обязателен/)
    assert.equal(ok('other', null), null, 'прочее — без объекта или с вписанным названием')
    assert.equal(ok('other', 'go'), null)
    assert.match(ok('other', 'нет-такого'), /не найден в реестре/)
    assert.match(ok('archive', 'os'), /Неизвестный раздел/)
  })

  it('пока объекты реестра не загрузились — не сохранять (иначе у «прочего» объект стал бы текстом)', () => {
    assert.match(moveProblem({ to: 'other', objectId: null, objects: null }), /ещё не загрузились/)
    assert.match(moveProblem({ to: 'joint', objectId: 'os', objects: null }), /ещё не загрузились/)
  })

  it('перенос и завершение — по очереди; уже завершённый переносится', () => {
    assert.match(moveProblem({ to: 'construction', objectId: 'os', objects: OBJECTS, fromStatus: 'Подведение итогов', toStatus: 'Завершен' }),
      /по очереди/)
    assert.match(moveProblem({ to: 'other', objectId: null, objects: OBJECTS, fromStatus: 'Подведение итогов', toStatus: 'Завершен' }),
      /по очереди/)
    assert.equal(moveProblem({ to: 'other', objectId: null, objects: OBJECTS, fromStatus: 'Завершен', toStatus: 'Завершен' }), null)
  })

  it('подсказка под полем: номер не меняется; из ОС — уходит из ВОРов, планов и материалов; в ОС — возвращается', () => {
    assert.deepEqual(moveNotes({ from: 'construction', to: 'construction' }), [])
    assert.deepEqual(moveNotes({ from: 'construction', to: null }), [])
    const out = moveNotes({ from: 'construction', to: 'warranty', hasMaterials: true })
    assert.match(out[0], /№ тендера.*не меняются.*«Гарантийный отдел»/)
    assert.match(out[1], /тендер на материалы уйдут из «ВОРов и РД», «Планов затрат» и «Тендеров на материалы»/)
    assert.match(moveNotes({ from: 'other', to: 'construction', hasMaterials: false }).join(' '), /будет создан, если его не было/)
    assert.match(moveNotes({ from: 'warranty', to: 'joint' }).join(' '), /вкладке «Совместные»/)
  })

  it('онлайн-обновление: строка уходит из реестра прежнего раздела и попадает в реестр нового', () => {
    const row = { id: 't', tender_type: 'main', department: 'warranty', object_id: 'go' }
    assert.equal(rowInRegistry(row, { tenderType: 'main', department: 'construction' }), false)
    assert.equal(rowInRegistry(row, { tenderType: 'main', department: 'warranty' }), true)
    assert.equal(rowInRegistry({ ...row, department: null }, { tenderType: 'main', department: 'construction' }), true)
    assert.equal(rowInRegistry({ ...row, tender_type: null, department: 'other' }, { tenderType: 'main', department: 'other' }), true)
    const kid = { id: 'm', tender_type: 'materials', department: 'construction', object_id: 'os' }
    assert.equal(rowInRegistry(kid, { tenderType: 'materials', department: 'construction' }), true)
    assert.equal(rowInRegistry({ ...kid, department: 'other' }, { tenderType: 'materials', department: 'construction' }), false)
    assert.equal(rowInRegistry({ ...kid, object_id: null }, { tenderType: 'materials', department: 'construction' }), false)
    assert.equal(rowInRegistry(kid, { tenderType: 'main', department: 'construction' }), false)
  })
})
