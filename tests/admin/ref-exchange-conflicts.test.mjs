// Обмен справочников: отказ отмены загрузки — причины конфликтов по-русски (src/utils/refExchange/conflicts.js).
// Формулировки сервера — migration/yandex/20270316_ref_exchange.sql, функция ref_exchange_revert.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CONSTRAINT_LABELS, TABLE_LABELS, TRUNCATED_RE, constraintLabel, explainConflictReason, tableLabel,
} from '../../src/utils/refExchange/conflicts.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

describe('Конфликты отмены: служебные имена → русские подписи', () => {
  it('«используется: таблица N; таблица N» — перечень подписей с числами; схема в имени не мешает', () => {
    assert.equal(explainConflictReason('используется: tender_winners 2; osp_private.signal_nodes 1'), 'на запись ссылаются: победители тендеров — 2, узлы Signal — 1')
    assert.equal(explainConflictReason('используется: kp_manual_rates 3'), 'на запись ссылаются: цены КП подрядчиков — 3')
    assert.equal(explainConflictReason('используется: s3_documents 1; user_roles 4'), 'на запись ссылаются: файлы документов — 1, охват сотрудников (роли) — 4')
  })

  it('перечень причин одной записи: «ссылаются» не склеивается с соседними причинами', () => {
    assert.equal(
      explainConflictReason('запись изменена после загрузки; используется: tender_winners 2; user_roles 1'),
      'запись изменена после загрузки; на запись ссылаются: победители тендеров — 2, охват сотрудников (роли) — 1',
    )
    assert.equal(
      explainConflictReason('используется: tender_winners 2; запись изменена после загрузки'),
      'на запись ссылаются: победители тендеров — 2; запись изменена после загрузки',
    )
    assert.equal(explainConflictReason('контрагент перенесён в «Удалённые» после загрузки; прежний объект удалён'), 'контрагент перенесён в «Удалённые» после загрузки; прежний объект удалён')
  })

  it('«(ограничение имя)» — подпись ограничения; внешний ключ «<таблица>_<столбец>_fkey» — подпись таблицы; неизвестное — имя как есть', () => {
    assert.equal(explainConflictReason('прежнее значение занято другой записью (ограничение supply_registry_rates_uniq)'),
      `прежнее значение занято другой записью: ${CONSTRAINT_LABELS.supply_registry_rates_uniq}`)
    assert.equal(explainConflictReason('на запись есть ссылка (ограничение tender_winners_counterparty_id_fkey)'), 'на запись есть ссылка: «победители тендеров»')
    assert.equal(explainConflictReason('на запись есть ссылка (ограничение gpr_contracts_object_id_fkey)'), 'на запись есть ссылка: «договоры ГПР»')
    assert.equal(explainConflictReason('на запись есть ссылка (ограничение object_gsr_contractors_counterparty_id_fkey)'), 'на запись есть ссылка: «подрядчики позиций ГСР»')
    assert.equal(explainConflictReason('используется: object_gsr_items 3; tender_work_rates 1'), 'на запись ссылаются: позиции ГСР объектов — 3, цены работ тендеров — 1')
    assert.equal(explainConflictReason('прежнее значение занято другой записью (ограничение какое_то_новое)'), 'прежнее значение занято другой записью: какое_то_новое')
    assert.equal(explainConflictReason('на запись есть ссылка (ограничение базы)'), 'на запись есть ссылка', 'имя ограничения неизвестно — скобка убирается')
    assert.equal(constraintLabel('org_links_counterparty_fkey'), CONSTRAINT_LABELS.org_links_counterparty_fkey)
    assert.equal(constraintLabel('osp_auth.org_links_counterparty_fkey'), CONSTRAINT_LABELS.org_links_counterparty_fkey)
  })

  it('чего нет в словаре — имя как есть; готовый русский текст и незнакомые формулировки не меняются', () => {
    assert.equal(tableLabel('new_table_2027'), 'new_table_2027')
    assert.equal(tableLabel('osp_private.new_table_2027'), 'new_table_2027')
    assert.equal(explainConflictReason('используется: new_table_2027 5'), 'на запись ссылаются: new_table_2027 — 5')
    assert.equal(explainConflictReason('используется: что-то непонятное'), 'используется: что-то непонятное')
    assert.equal(explainConflictReason('контрагент связан с организацией СУ-10: снимите связь во вкладке «Организации СУ-10» и повторите отмену'),
      'контрагент связан с организацией СУ-10: снимите связь во вкладке «Организации СУ-10» и повторите отмену')
    assert.equal(explainConflictReason(''), '')
    assert.equal(explainConflictReason(null), '')
  })

  it('строка «и ещё N записей с конфликтами (список обрезан)» распознаётся (число — во второй группе)', () => {
    assert.equal(TRUNCATED_RE.exec('и ещё 234 записей с конфликтами (список обрезан)')[1], '234')
    assert.equal(TRUNCATED_RE.test('запись изменена после загрузки'), false)
  })

  it('словарь знает таблицы, на которые ссылаются объекты, контрагенты и цены: каждая подпись — русский текст, без служебных имён', () => {
    for (const [name, label] of Object.entries(TABLE_LABELS)) {
      assert.match(label, /[а-яё]/i, name)
      assert.ok(!/[a-z]_[a-z]/.test(label), `${name}: в подписи служебное имя «${label}»`)
    }
    // Таблицы, которые отмена называет: FK из каталога базы (список — по миграциям) и ссылки без ключа (user_roles, signal_nodes, s3_documents).
    for (const name of ['user_roles', 'signal_nodes', 's3_documents', 'kp_manual_rates', 'supply_registry_rates', 'tender_winners', 'tenders', 'contracts', 'gpr_contracts', 'org_links',
      'object_gsr_items', 'object_gsr_contractors', 'object_gsr_log', 'tender_work_rates', 'tender_work_position_notes',
      'tender_bid_confirmations', 'tender_proposal_marks']) {
      assert.ok(TABLE_LABELS[name], name)
    }
  })

  it('формулировки совпадают с функцией базы ref_exchange_revert: «используется: », «(ограничение », «и ещё … записей с конфликтами»', () => {
    const sql = fs.readFileSync(path.join(ROOT, 'migration', 'yandex', '20270316_ref_exchange.sql'), 'utf8')
    assert.ok(sql.includes("'используется: '"), 'префикс причины «используется: »')
    assert.ok(sql.includes("(ограничение '"), 'скобка «(ограничение имя)»')
    assert.ok(/и ещё %s записей с конфликтами/.test(sql), 'строка обрезанного перечня')
    assert.ok(/'total'/.test(sql), 'поле total в ответе с конфликтами')
    // Ограничение, которое функция называет по имени, есть в словаре; уникальный индекс СУ-10 отмена называет по имени из ответа базы.
    assert.ok(sql.includes('org_links_counterparty_fkey'))
    assert.ok(CONSTRAINT_LABELS.org_links_counterparty_fkey)
    assert.ok(CONSTRAINT_LABELS.supply_registry_rates_uniq)
  })
})
