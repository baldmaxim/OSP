// Обмен справочников: ответы сервера на запись, отмену и привязку файла — в понятный текст (src/utils/refExchange/errors.js).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  conflictLines, explainServerError, isMissingRefExchange, isNetworkFailure,
} from '../../src/utils/refExchange/errors.js'

// Запрос, у которого строки Excel — 5, 7 и 9: сервер называет строку номером в p_rows (с 1).
const payload = { rowNos: [5, 7, 9] }

describe('Обмен справочников: ответы сервера', () => {
  it('ошибка строки: номер строки Excel вместо номера в p_rows, причина — как у сервера', () => {
    const r = explainServerError({ code: '22023', message: 'ref_exchange_row: 2: «Цена за ед. с НДС, ₽»: не заполнено' }, { payload })
    assert.deepEqual(r, { kind: 'row', fileRow: 7, text: 'Строка 7 файла: «Цена за ед. с НДС, ₽»: не заполнено' })
    // Номера в соответствии нет — честно называем строку отправленного списка.
    const lost = explainServerError({ code: '22023', message: 'ref_exchange_row: 12: «Подрядчик»: запись не найдена или удалена' }, { payload })
    assert.equal(lost.fileRow, null)
    assert.equal(lost.text, 'Строка 12 в отправленном списке: «Подрядчик»: запись не найдена или удалена')
  })

  it('42501 — нужны права администратора; запись изменили после проверки — проверить файл заново; предел строк — текст сервера', () => {
    assert.deepEqual(explainServerError({ code: '42501', message: 'Загрузка справочников доступна только администратору' }), { kind: 'forbidden', text: 'Нужны права администратора.', fileRow: null })
    const stale = explainServerError({ code: '40001', message: 'ref_exchange_stale: 00000000-0000-4000-8000-000000000102: запись изменена после проверки' })
    assert.equal(stale.kind, 'stale')
    assert.equal(stale.text, 'Запись изменена после проверки — проверьте файл заново.')
    const limit = explainServerError({ code: '22023', message: 'ref_exchange_limit: в файле 25001 строк — за один раз не больше 25000' })
    assert.equal(limit.kind, 'limit')
    assert.equal(limit.text, 'в файле 25001 строк — за один раз не больше 25000')
  })

  it('прежний портал: нет функций или таблицы (42883, PGRST202, 42P01, PGRST205) — «только в новом портале»', () => {
    for (const code of ['42883', 'PGRST202', '42P01', 'PGRST205']) {
      assert.equal(isMissingRefExchange({ code, message: 'x' }), true, code)
      assert.equal(explainServerError({ code, message: 'x' }).kind, 'legacy', code)
    }
    assert.equal(isMissingRefExchange({ code: '', message: 'Could not find the function public.ref_exchange_apply in the schema cache' }), true)
    assert.equal(isMissingRefExchange({ code: '22023', message: 'ref_exchange_row: 1: …' }), false)
    assert.equal(isMissingRefExchange(null), false)
    assert.match(explainServerError({ code: '42883', message: 'x' }).text, /только в новом портале/)
  })

  it('обрыв связи и ошибки шлюза без ответа базы — «неизвестно, записалась ли загрузка», с повтором по operation_id', () => {
    for (const [err, status] of [
      [{ message: 'TypeError: Failed to fetch', code: '' }, 0],
      [{ message: 'Load failed', code: '' }, null],
      [{ message: '<html>504 Gateway Time-out</html>', code: '' }, 504],
      [{ message: 'upstream request timeout', code: '' }, null],
    ]) {
      assert.equal(isNetworkFailure(err, status), true, JSON.stringify(err))
      const r = explainServerError(err, { payload, action: 'apply', status })
      assert.equal(r.kind, 'network')
      assert.match(r.text, /неизвестно, записалась ли загрузка/)
      assert.match(r.text, /Проверить журнал и повторить/)
    }
    assert.match(explainServerError({ message: 'Failed to fetch', code: '' }, { action: 'revert', status: 0 }).text, /неизвестно, отменена ли загрузка/)
    // Ответ базы (есть код) — не обрыв: отказ окончателен.
    assert.equal(isNetworkFailure({ message: 'canceling statement due to statement timeout', code: '57014' }, 500), false)
    assert.equal(explainServerError({ message: 'canceling statement due to statement timeout', code: '57014' }).kind, 'timeout')
    assert.equal(isNetworkFailure({ message: 'permission denied', code: '42501' }, 403), false)
  })

  it('отмена: загрузка уже отменена и не найдена — по-русски; прочее — с названием действия', () => {
    assert.equal(explainServerError({ code: '55000', message: 'ref_exchange: загрузка уже отменена' }, { action: 'revert' }).text, 'Загрузка уже отменена — обновите журнал.')
    assert.equal(explainServerError({ code: 'P0002', message: 'ref_exchange: загрузка не найдена' }, { action: 'revert' }).text, 'Загрузка не найдена — обновите журнал.')
    assert.equal(explainServerError({ code: '55000', message: 'ref_exchange: к загрузке уже привязан файл' }, { action: 'attach' }).text, 'Сервер отклонил запрос: к загрузке уже привязан файл')
    assert.equal(explainServerError({ code: 'XX000', message: 'что-то странное' }, { action: 'revert' }).text, 'Загрузка не отменена: что-то странное')
    assert.equal(explainServerError({ code: 'XX000', message: 'что-то странное' }, { action: 'apply' }).text, 'Загрузка не записана: что-то странное')
  })

  it('конфликты отмены: код записи и причина; пустая причина — «причина не названа»', () => {
    assert.deepEqual(conflictLines([{ row_id: 'a', reason: 'изменена после загрузки' }, { row_id: 'b' }, null]), [
      { rowId: 'a', reason: 'изменена после загрузки' },
      { rowId: 'b', reason: 'причина не названа' },
      { rowId: '', reason: 'причина не названа' },
    ])
    assert.deepEqual(conflictLines(undefined), [])
  })
})
