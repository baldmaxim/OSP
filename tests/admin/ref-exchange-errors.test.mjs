// Обмен справочников: ответы сервера на запись, отмену и привязку файла — в понятный текст (src/utils/refExchange/errors.js).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  conflictLines, explainServerError, isDefiniteApplyFailure, isMissingRefExchange, isNetworkFailure,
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

  it('прежний портал: нет функций или таблицы обмена (42883, PGRST202, 42P01, PGRST205 и название в сообщении) — «только в новом портале»', () => {
    const messages = {
      42883: 'function public.ref_exchange_apply(jsonb, text, jsonb) does not exist',
      PGRST202: 'Could not find the function public.ref_exchange_revert(p_import) in the schema cache',
      '42P01': 'relation "public.ref_exchange_imports" does not exist',
      PGRST205: "Could not find the table 'public.ref_exchange_imports' in the schema cache",
    }
    for (const [code, message] of Object.entries(messages)) {
      assert.equal(isMissingRefExchange({ code, message }), true, code)
      assert.equal(explainServerError({ code, message }).kind, 'legacy', code)
    }
    assert.equal(isMissingRefExchange({ code: 'PGRST202', message: 'Could not find the function public.ref_exchange_attach_file in the schema cache' }), true)
    assert.equal(isMissingRefExchange({ code: '22023', message: 'ref_exchange_row: 1: …' }), false)
    assert.equal(isMissingRefExchange(null), false)
    assert.match(explainServerError({ code: '42883', message: messages[42883] }).text, /только в новом портале/)
  })

  it('ложный «прежний портал» исключён: код «нет функции или таблицы» без названия обмена — другая ошибка, с текстом базы', () => {
    for (const [code, message] of [
      ['42883', 'function public.other_function(integer) does not exist'],
      ['42P01', 'relation "public.audit_log" does not exist'],
      ['PGRST202', 'Could not find the function public.something_else in the schema cache'],
      ['PGRST205', "Could not find the table 'public.s3_documents' in the schema cache"],
      ['42883', 'x'],
    ]) {
      assert.equal(isMissingRefExchange({ code, message }), false, `${code}: ${message}`)
      const r = explainServerError({ code, message }, { action: 'apply' })
      assert.notEqual(r.kind, 'legacy')
      assert.ok(r.text.includes(message), `текст базы виден: ${r.text}`)
    }
    // Одно название без кода — тоже не признак (ответ мог быть любым).
    assert.equal(isMissingRefExchange({ code: '', message: 'Could not find the function public.ref_exchange_apply in the schema cache' }), false)
    assert.equal(isMissingRefExchange({ code: '', message: 'ref_exchange_imports does not exist' }), false)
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

  it('шлюз не дошёл до базы или оборвал ожидание (503 PGRST000, PGRST001–003, OSP_*) — исход неизвестен, как обрыв связи', () => {
    const gateway = { code: 'PGRST000', details: null, hint: null, message: 'Сервис данных временно недоступен, повторите запрос' }
    assert.equal(isNetworkFailure(gateway, 503), true)
    assert.equal(isNetworkFailure(gateway), true)
    for (const code of ['PGRST001', 'PGRST002', 'PGRST003', 'OSP_RIGHTS_UNAVAILABLE', 'OSP_GATEWAY_OFF', 'OSP_READONLY', 'OSP_RATE_LIMIT']) {
      assert.equal(isNetworkFailure({ code, message: 'x' }, 503), true, code)
    }
    const r = explainServerError(gateway, { action: 'apply', status: 503 })
    assert.equal(r.kind, 'network')
    assert.match(r.text, /неизвестно, записалась ли загрузка/)
    assert.equal(isDefiniteApplyFailure(r.kind), false, 'номер попытки сохраняется')
    // Прочие коды PostgREST (запрос неверен, нет права, не найдено) — ответ, а не обрыв.
    for (const code of ['PGRST100', 'PGRST301', 'PGRST116', '42501']) assert.equal(isNetworkFailure({ code, message: 'x' }, 400), false, code)
  })

  it('номер попытки (operation_id) сбрасывается только после окончательного ответа функции; незнакомая ошибка записи — «не подтверждена», номер сохраняется', () => {
    const final = {
      row: { code: '22023', message: 'ref_exchange_row: 1: «Цена»: не заполнено' },
      stale: { code: '40001', message: 'ref_exchange_stale: x: запись изменена после проверки' },
      limit: { code: '22023', message: 'ref_exchange_limit: много' },
      forbidden: { code: '42501', message: 'x' },
      legacy: { code: '42883', message: 'function public.ref_exchange_apply() does not exist' },
      invalid: { code: '22023', message: 'ref_exchange: неизвестный справочник' },
      timeout: { code: '57014', message: 'canceling statement due to statement timeout' },
    }
    for (const [kind, err] of Object.entries(final)) {
      const r = explainServerError(err, { action: 'apply', payload })
      assert.equal(r.kind, kind)
      assert.equal(isDefiniteApplyFailure(r.kind), true, kind)
    }
    for (const err of [{ message: 'Failed to fetch', code: '' }, { code: 'PGRST000', message: 'x' }, { code: 'XX000', message: 'что-то странное' }, { code: '23505', message: 'duplicate key' }]) {
      const r = explainServerError(err, { action: 'apply', status: 0 })
      assert.equal(isDefiniteApplyFailure(r.kind), false, JSON.stringify(err))
    }
    const odd = explainServerError({ code: 'XX000', message: 'что-то странное' }, { action: 'apply' })
    assert.equal(odd.kind, 'other')
    assert.match(odd.text, /Загрузка не подтверждена сервером: что-то странное/)
    assert.match(odd.text, /Проверить журнал и повторить/)
  })

  it('отмена: загрузка уже отменена и не найдена — по-русски; прочее — с названием действия', () => {
    assert.equal(explainServerError({ code: '55000', message: 'ref_exchange: загрузка уже отменена' }, { action: 'revert' }).text, 'Загрузка уже отменена — обновите журнал.')
    assert.equal(explainServerError({ code: 'P0002', message: 'ref_exchange: загрузка не найдена' }, { action: 'revert' }).text, 'Загрузка не найдена — обновите журнал.')
    assert.equal(explainServerError({ code: '55000', message: 'ref_exchange: к загрузке уже привязан файл' }, { action: 'attach' }).text, 'Сервер отклонил запрос: к загрузке уже привязан файл')
    assert.equal(explainServerError({ code: 'XX000', message: 'что-то странное' }, { action: 'revert' }).text, 'Загрузка не отменена: что-то странное')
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
