// Перенос тендера между разделами «Тендеров» (решение пользователя 01.12.2026): администратор в форме
// «Редактировать тендер» меняет tenders.department — основное строительство, гарантийный отдел, совместные, прочее.
//
// Что при переносе НЕ меняется: № тендера (public_tender_number — один сквозной счётчик на все разделы и уникальный
// индекс), участники, документы, история, путь к папке (хранится у самого тендера целиком).
// Что меняется вместе с разделом:
//   • тендер на материалы (дочерний, parent_tender_id) переезжает следом — «Тендеры на материалы» ведутся только по
//     основному строительству (isConstructionTender); при возврате в ОС возвращается прежний, новый создаётся, только
//     если его не было вовсе (иначе второй дочерний и лишний номер);
//   • объект — по правилам раздела назначения (как в форме создания): ОС — объект основного строительства, ГО —
//     гарантийного обслуживания, совместные — любой объект реестра, прочее — объект или вписанное название;
//   • статус: у ОС нет «Заявки на тендер» — она становится «Подготовкой ВОР» (utils/tenderStatuses.js).
// Менять раздел может только администратор: интерфейс показывает поле ему, база проверяет триггером
// tenders_department_admin_guard (миграция 20270310).
//
// Триггер объектов sync_tenders_department_from_object по-прежнему переводит тендеры ОС ↔ ГО при смене статуса
// объекта: ручной выбор ОС/ГО он перепишет, если статус объекта потом изменится. Совместные и прочие не трогает.
import { TENDER_DEPARTMENTS, departmentConfig } from './tenderDepartments.js'
import { shownMainTenderStatus } from './tenderStatuses.js'

export const DEPARTMENT_KEYS = TENDER_DEPARTMENTS.map(d => d.key)

// Направление тендера; пустое — старые записи до tenders.department, это основное строительство.
export const tenderDepartmentKey = (tender) => tender?.department || 'construction'

// Короткие названия разделов для истории и подсказок.
export const DEPARTMENT_SHORT = { construction: 'ОС', warranty: 'ГО', joint: 'Совместные', other: 'Прочее' }
export const departmentShort = (key) => DEPARTMENT_SHORT[key] || key || '—'

// Переносится только основной тендер: тендер на материалы следует за своим основным.
export const canMoveTender = (tender) => !!tender && tender.tender_type !== 'materials'

// Объекты, которые форма предлагает в разделе (как в форме создания этого раздела).
export function objectsForDepartment(objects, deptKey) {
  const status = departmentConfig(deptKey).objectStatus
  return status ? (objects || []).filter(o => o.status === status) : (objects || [])
}

// Статус основного тендера в разделе назначения.
export const statusInDepartment = (status, deptKey) => shownMainTenderStatus(status, deptKey)

// Что мешает сохранить перенос; null — можно.
//   to       — раздел назначения;
//   objectId — объект из реестра, который будет у тендера (null — без объекта / вписанное название);
//   objects  — объекты реестра со статусами (чтобы проверить, подходит ли объект разделу);
//   fromStatus / toStatus — статус до и после правки.
export function moveProblem({ to, objectId, objects, fromStatus, toStatus }) {
  if (!DEPARTMENT_KEYS.includes(to)) return 'Неизвестный раздел'
  // Без списка объектов не проверить объект, а у «прочего» вписанное имя не сопоставить с реестром.
  if (!objects) return 'Объекты реестра ещё не загрузились — сохраните через пару секунд'
  const cfg = departmentConfig(to)
  if (cfg.requireObject && !objectId) return `Выберите объект: в разделе «${cfg.label}» объект обязателен`
  if (objectId) {
    const obj = objects.find(o => o.id === objectId)
    if (!obj) return 'Объект не найден в реестре объектов — выберите его заново'
    if (cfg.objectStatus && obj.status !== cfg.objectStatus) {
      return `Объект «${obj.name}» не относится к разделу «${cfg.label}» — выберите объект этого раздела`
    }
  }
  // Завершение у ОС — окно с победителем и понятийным соглашением, и судит оно по разделу, в котором тендер открыт.
  // Перенос и завершение в одном сохранении развели бы окно и проверку базы (она смотрит на новый раздел).
  if (toStatus === 'Завершен' && fromStatus !== 'Завершен') {
    return 'Перенос и завершение — по очереди: сохраните перенос, затем завершите тендер уже в новом разделе'
  }
  // Вход в тендерную процедуру у ОС — через чек-лист (utils/tenderLaunchChecklist.js), окно открывается в разделе тендера.
  if (to === 'construction' && toStatus === 'Идет тендерная процедура' && fromStatus !== 'Идет тендерная процедура') {
    return 'Перенос и запуск тендерной процедуры — по очереди: сохраните перенос, затем смените статус — откроется чек-лист'
  }
  return null
}

// Подсказка под полем «Раздел»: что произойдёт при сохранении. Пустой массив — переноса нет.
export function moveNotes({ from, to, hasMaterials }) {
  if (!to || from === to) return []
  const notes = [`№ тендера, участники, документы и история не меняются — тендер переедет в «${departmentConfig(to).label}».`]
  if (from === 'construction') {
    notes.push(hasMaterials
      ? 'Тендер и его тендер на материалы уйдут из «ВОРов и РД», «Планов затрат» и «Тендеров на материалы»; данные сохранятся и вернутся при обратном переносе.'
      : 'Тендер уйдёт из «ВОРов и РД» и «Планов затрат»; данные сохранятся и вернутся при обратном переносе.')
  }
  if (to === 'construction') {
    notes.push(hasMaterials
      ? 'Тендер появится в «ВОРах и РД» и «Планах затрат», его тендер на материалы вернётся в «Тендеры на материалы».'
      : 'Тендер появится в «ВОРах и РД» и «Планах затрат»; тендер на материалы вернётся прежний или будет создан, если его не было.')
  }
  if (to === 'joint' && from !== 'construction') notes.push('Тендер появится в «ВОРах и РД» на вкладке «Совместные».')
  return notes
}

// Попадает ли строка (событие онлайн-обновления) в реестр раздела. Без связей: окончательно реестр «Тендеры на
// материалы» отбирает isConstructionTender по статусу объекта уже при загрузке. departments — направления, выбранные
// в реестре основных тендеров (utils/tenderDeptSelection.js); без них — одно направление department.
export function rowInRegistry(row, { tenderType, department, departments }) {
  if (!row) return false
  if ((row.tender_type || 'main') !== tenderType) return false
  if (tenderType === 'materials') return tenderDepartmentKey(row) === 'construction' && !!row.object_id
  return (departments || [department]).includes(tenderDepartmentKey(row))
}
