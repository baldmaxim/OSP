// Запись полей и статуса договора с «Историей» (src/services/contractFields.js) — общий код реестра и карточки договора.
// Без базы и браузера: модуль собирается esbuild, а `db` из src/api подменяется записывающим двойником — смотрим, что уходит
// в contracts.update и в contract_audit_log.insert, а также тексты отказов (чистая contractFieldSaveError).
import { describe, it, before, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'
import { CONTRACT_DIVISION_MIGRATION_HINT } from '../../src/utils/contractDivision.js'
import { CONTRACT_LAWYER_MIGRATION_HINT, LAWYER_FIELD } from '../../src/utils/contractLawyer.js'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const DB_KEY = '__contractFieldsFakeDb'

let svc
before(async () => {
  // src/api тянет клиент сервера и import.meta.env — подставляем двойник, который берёт db из globalThis.
  const fakeApi = {
    name: 'fake-api',
    setup(build) {
      build.onResolve({ filter: /^\.\.\/api$/ }, () => ({ path: 'fake-api', namespace: 'fake-api' }))
      build.onLoad({ filter: /.*/, namespace: 'fake-api' }, () => ({
        contents: `export const db = { from: (...a) => globalThis.${DB_KEY}.from(...a) }`,
        loader: 'js',
      }))
    },
  }
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'osp-contract-fields-')), 'contractFields.mjs')
  await esbuild.build({
    entryPoints: [path.join(REPO, 'src', 'services', 'contractFields.js')],
    bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent', absWorkingDir: REPO,
    plugins: [fakeApi],
  })
  svc = await import(pathToFileURL(out).href)
})

// Записывающая база: contracts.update(patch).eq('id', id) и contract_audit_log.insert(rows). Порядок вызовов — в calls.
// insertThrows — запись журнала бросает исключение; insertError — адаптер db возвращает { error } и не бросает.
function makeDb({ updateError = null, updateThrows = null, insertThrows = null, insertError = null } = {}) {
  const calls = []
  return {
    calls,
    from(table) {
      return {
        update(patch) {
          return {
            async eq(col, id) {
              calls.push({ op: 'update', table, patch, col, id })
              if (updateThrows) throw updateThrows
              return { error: updateError }
            },
          }
        },
        async insert(rows) {
          calls.push({ op: 'insert', table, rows })
          if (insertThrows) throw insertThrows
          return { error: insertError }
        },
      }
    },
  }
}

const people = new Map([
  ['law-1', { user_id: 'law-1', display_name: 'Юристова Юлия Юрьевна', role: 'lawyer' }],
  ['law-2', { user_id: 'law-2', display_name: 'Правова Анна Сергеевна', role: 'lawyer' }],
  ['eco-1', { user_id: 'eco-1', display_name: 'Экономистова Эльвира', role: 'admin' }],
])

let role = null
let consoleErrors
let consoleWarns
const realConsoleError = console.error
const realConsoleWarn = console.warn
beforeEach(() => {
  role = 'lawyer'
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (k) => (k === 'userRole' ? role : null) },
  })
  consoleErrors = []
  consoleWarns = []
  console.error = (...args) => { consoleErrors.push(args.join(' ')) }
  console.warn = (...args) => { consoleWarns.push(args.join(' ')) }
})
afterEach(() => {
  console.error = realConsoleError
  console.warn = realConsoleWarn
  delete globalThis.localStorage
  delete globalThis[DB_KEY]
})
const useDb = (fake) => { globalThis[DB_KEY] = fake; return fake }

describe('«История» договора: logContractEvent', () => {
  it('одна строка contract_audit_log: поля события, роль из localStorage, автор', async () => {
    const fake = useDb(makeDb())
    await svc.logContractEvent('c-1', 'field_updated', { fieldName: 'notes', oldValue: 'a', newValue: 'b', description: 'Изменено: Примечание' }, 'Юристова Ю. Ю.')
    assert.deepEqual(fake.calls, [{
      op: 'insert', table: 'contract_audit_log',
      rows: [{
        contract_id: 'c-1', event_type: 'field_updated', field_name: 'notes', old_value: 'a', new_value: 'b',
        description: 'Изменено: Примечание', changed_by_role: 'lawyer', changed_by_name: 'Юристова Ю. Ю.',
      }],
    }])
  })

  it('без полей payload и автора — null, а не undefined; 0 и пустая строка в значениях сохраняются как есть', async () => {
    const fake = useDb(makeDb())
    role = null
    await svc.logContractEvent('c-1', 'restored')
    assert.deepEqual(fake.calls[0].rows[0], {
      contract_id: 'c-1', event_type: 'restored', field_name: null, old_value: null, new_value: null,
      description: null, changed_by_role: null, changed_by_name: null,
    })
    await svc.logContractEvent('c-1', 'field_updated', { fieldName: 'x', oldValue: 0, newValue: '' })
    assert.equal(fake.calls[1].rows[0].old_value, 0)
    assert.equal(fake.calls[1].rows[0].new_value, '')
  })

  it('нет договора или типа события — ничего не пишется', async () => {
    const fake = useDb(makeDb())
    await svc.logContractEvent('', 'created')
    await svc.logContractEvent(null, 'created')
    await svc.logContractEvent('c-1', '')
    assert.deepEqual(fake.calls, [])
  })

  it('исключение при записи журнала не роняет действие: оно уходит в консоль', async () => {
    useDb(makeDb({ insertThrows: new Error('журнал недоступен') }))
    await assert.doesNotReject(svc.logContractEvent('c-1', 'created', { description: 'x' }))
    assert.equal(consoleErrors.length, 1)
    assert.match(consoleErrors[0], /журнал недоступен/)
  })

  it('ответ базы { error } на запись журнала: действие не падает, след — одно предупреждение, а не ошибка консоли', async () => {
    const fake = useDb(makeDb({ insertError: { code: '42501', message: 'нет права на журнал' } }))
    await assert.doesNotReject(svc.logContractEvent('c-1', 'created', { description: 'x' }))
    assert.equal(fake.calls.length, 1, 'запись пробовали')
    assert.deepEqual(consoleErrors, [], 'тесты страниц падают на ошибках консоли (console.error)')
    assert.equal(consoleWarns.length, 1)
    assert.match(consoleWarns[0], /Ошибка записи истории договора:.*нет права на журнал/)
  })
})

describe('запись поля: saveContractField', () => {
  const contract = { id: 'c-1', notes: 'старое', accepted_date: '2026-12-01', [LAWYER_FIELD]: 'law-1', division: 'monolith', signal_link: null }

  it('в contracts.update уходит одно поле, в журнал — «Изменено: подпись поля»', async () => {
    const fake = useDb(makeDb())
    const res = await svc.saveContractField({ contractId: 'c-1', field: 'notes', value: 'новое', contract, employees: people, actorName: 'Автор А. А.' })
    assert.deepEqual(res, { ok: true, changed: true, value: 'новое' })
    assert.deepEqual(fake.calls.map((c) => [c.op, c.table]), [['update', 'contracts'], ['insert', 'contract_audit_log']])
    assert.deepEqual(fake.calls[0], { op: 'update', table: 'contracts', patch: { notes: 'новое' }, col: 'id', id: 'c-1' })
    assert.deepEqual(fake.calls[1].rows[0], {
      contract_id: 'c-1', event_type: 'field_updated', field_name: 'notes', old_value: 'старое', new_value: 'новое',
      description: 'Изменено: Примечание', changed_by_role: 'lawyer', changed_by_name: 'Автор А. А.',
    })
  })

  it('пустая строка — null: так очищают дату, примечание и путь', async () => {
    const fake = useDb(makeDb())
    const res = await svc.saveContractField({ contractId: 'c-1', field: 'accepted_date', value: '', contract, employees: people })
    assert.deepEqual(res, { ok: true, changed: true, value: null })
    assert.deepEqual(fake.calls[0].patch, { accepted_date: null })
    assert.equal(fake.calls[1].rows[0].old_value, '2026-12-01')
    assert.equal(fake.calls[1].rows[0].new_value, null)
    assert.equal(fake.calls[1].rows[0].description, 'Изменено: Дата принятия в работу ДП')
  })

  it('значение не изменилось — ни правки, ни записи в журнал', async () => {
    const fake = useDb(makeDb())
    const same = await svc.saveContractField({ contractId: 'c-1', field: 'notes', value: 'старое', contract, employees: people })
    assert.deepEqual(same, { ok: true, changed: false })
    // Пусто в базе (null) и пустая строка на входе — тоже «без изменений».
    const empty = await svc.saveContractField({ contractId: 'c-1', field: 'signal_link', value: '', contract, employees: people })
    assert.deepEqual(empty, { ok: true, changed: false })
    // Поля в выборке нет вовсе (undefined) — как пусто.
    const absent = await svc.saveContractField({ contractId: 'c-1', field: 'folder_path', value: '', contract, employees: people })
    assert.deepEqual(absent, { ok: true, changed: false })
    assert.deepEqual(fake.calls, [], 'запросов нет')
  })

  it('документа нет среди показанных — писать нечего, запросов нет', async () => {
    const fake = useDb(makeDb())
    const res = await svc.saveContractField({ contractId: 'c-x', field: 'notes', value: 'a', contract: undefined, employees: people })
    assert.deepEqual(res, { ok: true, changed: false })
    assert.deepEqual(fake.calls, [])
  })

  it('юрист — в журнале ФИО, а не id; описание «Ответственный юрист: A → B»', async () => {
    const fake = useDb(makeDb())
    const res = await svc.saveContractField({ contractId: 'c-1', field: LAWYER_FIELD, value: 'law-2', contract, employees: people })
    assert.deepEqual(res, { ok: true, changed: true, value: 'law-2' })
    assert.deepEqual(fake.calls[0].patch, { [LAWYER_FIELD]: 'law-2' }, 'в базу — id')
    const row = fake.calls[1].rows[0]
    assert.equal(row.field_name, LAWYER_FIELD)
    assert.equal(row.old_value, 'Юристова Юлия Юрьевна')
    assert.equal(row.new_value, 'Правова Анна Сергеевна')
    assert.equal(row.description, 'Ответственный юрист: Юристова Юлия Юрьевна → Правова Анна Сергеевна')
  })

  it('юрист снят: «→ —»; не юрист и неизвестный id в журнале — пусто (null), в описании — «—»', async () => {
    const fake = useDb(makeDb())
    await svc.saveContractField({ contractId: 'c-1', field: LAWYER_FIELD, value: '', contract, employees: people })
    assert.deepEqual(fake.calls[0].patch, { [LAWYER_FIELD]: null })
    assert.equal(fake.calls[1].rows[0].new_value, null)
    assert.equal(fake.calls[1].rows[0].description, 'Ответственный юрист: Юристова Юлия Юрьевна → —')

    const other = { ...contract, [LAWYER_FIELD]: 'ghost' }
    await svc.saveContractField({ contractId: 'c-1', field: LAWYER_FIELD, value: 'eco-1', contract: other, employees: people })
    const row = fake.calls[3].rows[0]
    assert.equal(row.old_value, null)
    assert.equal(row.new_value, null)
    assert.equal(row.description, 'Ответственный юрист: — → —')
  })

  it('подразделение — в журнале подписью, а не кодом', async () => {
    const fake = useDb(makeDb())
    const res = await svc.saveContractField({ contractId: 'c-1', field: 'division', value: 'electrical', contract, employees: people })
    assert.deepEqual(res, { ok: true, changed: true, value: 'electrical' })
    assert.deepEqual(fake.calls[0].patch, { division: 'electrical' })
    const row = fake.calls[1].rows[0]
    assert.equal(row.old_value, 'Монолит')
    assert.equal(row.new_value, 'ЭОМ/СС')
    assert.equal(row.description, 'Изменено: Подразделение')
    // Подразделение снято.
    await svc.saveContractField({ contractId: 'c-1', field: 'division', value: '', contract, employees: people })
    assert.equal(fake.calls[3].rows[0].new_value, null)
  })

  it('подпись поля, которой нет в таблице, — само имя поля', async () => {
    const fake = useDb(makeDb())
    await svc.saveContractField({ contractId: 'c-1', field: 'bsm', value: 'x', contract, employees: people })
    assert.equal(fake.calls[1].rows[0].description, 'Изменено: bsm')
  })

  it('onSaved зовётся после contracts.update и до записи в журнал, со значением для записи', async () => {
    const fake = useDb(makeDb())
    const seen = []
    await svc.saveContractField({
      contractId: 'c-1', field: 'signed_date', value: '2027-01-15', contract, employees: people,
      onSaved: (v) => seen.push([v, fake.calls.map((c) => c.op).join('>')]),
    })
    assert.deepEqual(seen, [['2027-01-15', 'update']])
    assert.deepEqual(fake.calls.map((c) => c.op), ['update', 'insert'])
  })

  it('исключение журнала не ломает результат: поле записано', async () => {
    const fake = useDb(makeDb({ insertThrows: new Error('журнал недоступен') }))
    const res = await svc.saveContractField({ contractId: 'c-1', field: 'notes', value: 'новое', contract, employees: people })
    assert.deepEqual(res, { ok: true, changed: true, value: 'новое' })
    assert.equal(fake.calls[0].op, 'update')
    assert.equal(consoleErrors.length, 1)
  })

  it('ответ { error } на запись журнала не ломает результат: поле записано, одно предупреждение, ошибок консоли нет', async () => {
    const fake = useDb(makeDb({ insertError: { code: '42501', message: 'нет права на журнал' } }))
    const res = await svc.saveContractField({ contractId: 'c-1', field: 'notes', value: 'новое', contract, employees: people })
    assert.deepEqual(res, { ok: true, changed: true, value: 'новое' })
    assert.deepEqual(fake.calls.map((c) => c.op), ['update', 'insert'])
    assert.deepEqual(consoleErrors, [])
    assert.equal(consoleWarns.length, 1)
    assert.match(consoleWarns[0], /нет права на журнал/)
  })

  it('отказ базы — { ok: false, message }: журнала и onSaved нет', async () => {
    const fake = useDb(makeDb({ updateError: { code: '23514', message: 'нарушено ограничение' } }))
    let saved = false
    const res = await svc.saveContractField({ contractId: 'c-1', field: 'notes', value: 'новое', contract, employees: people, onSaved: () => { saved = true } })
    assert.equal(res.ok, false)
    assert.equal(res.message, 'Ошибка: нарушено ограничение')
    assert.equal(res.error.code, '23514')
    assert.equal(saved, false)
    assert.deepEqual(fake.calls.map((c) => c.op), ['update'], 'в журнал ничего')
    assert.equal(consoleErrors.length, 1)
  })

  it('запрос упал (сеть) — тоже { ok: false, message }', async () => {
    useDb(makeDb({ updateThrows: new Error('сеть пропала') }))
    const res = await svc.saveContractField({ contractId: 'c-1', field: 'notes', value: 'новое', contract, employees: people })
    assert.deepEqual([res.ok, res.message], [false, 'Ошибка: сеть пропала'])
  })

  it('понятная ошибка миграции доходит до вызывающего: подразделение, юрист, Signal', async () => {
    useDb(makeDb({ updateError: { code: 'PGRST204', message: "Could not find the 'division' column of 'contracts'" } }))
    const division = await svc.saveContractField({ contractId: 'c-1', field: 'division', value: 'general', contract, employees: people })
    assert.equal(division.message, CONTRACT_DIVISION_MIGRATION_HINT)

    useDb(makeDb({ updateError: { code: 'PGRST204', message: "Could not find the 'responsible_user_id' column of 'contracts'" } }))
    const lawyer = await svc.saveContractField({ contractId: 'c-1', field: LAWYER_FIELD, value: 'law-2', contract, employees: people })
    assert.equal(lawyer.message, CONTRACT_LAWYER_MIGRATION_HINT)

    useDb(makeDb({ updateError: { code: 'PGRST204', message: "Could not find the 'signal_link' column of 'contracts'" } }))
    const signal = await svc.saveContractField({ contractId: 'c-1', field: 'signal_link', value: 'https://x.invalid/f', contract, employees: people })
    assert.equal(signal.message, svc.SIGNAL_LINK_MIGRATION_HINT)
  })
})

describe('тексты отказов: contractFieldSaveError', () => {
  // svc собирается в before — до тестов; на этапе описания набора его ещё нет.
  const contractFieldSaveError = (...a) => svc.contractFieldSaveError(...a)

  it('подразделение: колонки нет — миграция 20261112, иначе «Ошибка: …»', () => {
    assert.match(contractFieldSaveError('division', { code: 'PGRST204', message: "no 'division' column" }), /20261112_contracts_division/)
    assert.match(contractFieldSaveError('division', { code: '42703', message: 'column division does not exist' }), /20261112_contracts_division/)
    assert.equal(contractFieldSaveError('division', { code: '23514', message: 'плохое значение' }), 'Ошибка: плохое значение')
    assert.equal(contractFieldSaveError('division', { code: 'PGRST204', message: "no 'notes' column" }), "Ошибка: no 'notes' column", 'другая колонка — не миграция подразделения')
  })

  it('юрист: колонки нет — миграция 20270226, не юрист — текст базы', () => {
    assert.match(contractFieldSaveError(LAWYER_FIELD, { code: 'PGRST204', message: "no 'responsible_user_id' column" }), /20270226_registry_osp_lawyers/)
    assert.equal(contractFieldSaveError(LAWYER_FIELD, { code: 'P0001', message: 'Ответственным юристом можно назначить только действующего юриста ОСП' }),
      'Ошибка: Ответственным юристом можно назначить только действующего юриста ОСП')
  })

  it('Signal: PGRST204 и любой отказ, где названа signal_link, — миграция 20260919', () => {
    const SIGNAL_LINK_MIGRATION_HINT = svc.SIGNAL_LINK_MIGRATION_HINT
    assert.equal(SIGNAL_LINK_MIGRATION_HINT, 'Не удалось сохранить путь к Signal: в базе не применена миграция 20260919_contract_signal_link.')
    assert.equal(contractFieldSaveError('signal_link', { code: 'PGRST204', message: 'любое' }), SIGNAL_LINK_MIGRATION_HINT)
    assert.equal(contractFieldSaveError('signal_link', { code: '42703', message: 'column "signal_link" of relation "contracts" does not exist' }), SIGNAL_LINK_MIGRATION_HINT)
    assert.equal(contractFieldSaveError('signal_link', { code: '23505', message: 'дубликат' }), 'Ошибка: дубликат')
  })

  it('прочее поле: «Ошибка: » и текст базы; про signal_link в других полях не говорим', () => {
    assert.equal(contractFieldSaveError('notes', { code: 'PGRST204', message: 'нет колонки' }), 'Ошибка: нет колонки')
    assert.equal(contractFieldSaveError('folder_path', { message: 'mentions signal_link' }), 'Ошибка: mentions signal_link')
  })
})

describe('смена статуса: saveContractStatus', () => {
  it('update статуса и строка «Истории» «Статус изменён: A → B»', async () => {
    const fake = useDb(makeDb())
    const res = await svc.saveContractStatus({ contractId: 'c-1', status: 'in_work', oldStatus: 'new_request', actorName: 'Автор А. А.' })
    assert.deepEqual(res, { ok: true })
    assert.deepEqual(fake.calls[0], { op: 'update', table: 'contracts', patch: { status: 'in_work' }, col: 'id', id: 'c-1' })
    assert.deepEqual(fake.calls[1].rows[0], {
      contract_id: 'c-1', event_type: 'status_changed', field_name: 'status', old_value: 'new_request', new_value: 'in_work',
      description: 'Статус изменён: Новая заявка → В работе', changed_by_role: 'lawyer', changed_by_name: 'Автор А. А.',
    })
  })

  it('полная подпись «Ожидание подписания в бум. виде»; неизвестный и пустой прежний статус — как есть', async () => {
    const fake = useDb(makeDb())
    await svc.saveContractStatus({ contractId: 'c-1', status: 'awaiting_paper_sign', oldStatus: 'in_work' })
    assert.equal(fake.calls[1].rows[0].description, 'Статус изменён: В работе → Ожидание подписания в бум. виде')
    await svc.saveContractStatus({ contractId: 'c-1', status: 'completed', oldStatus: 'archived' })
    assert.equal(fake.calls[3].rows[0].description, 'Статус изменён: archived → Завершено')
    await svc.saveContractStatus({ contractId: 'c-1', status: 'paused', oldStatus: undefined })
    assert.equal(fake.calls[5].rows[0].description, 'Статус изменён: undefined → Приостановка')
    assert.equal(fake.calls[5].rows[0].old_value, null, 'в базу пустой прежний статус — null')
  })

  it('отказ базы — { ok: false, message }, журнала нет', async () => {
    const fake = useDb(makeDb({ updateError: { message: 'нет права' } }))
    const res = await svc.saveContractStatus({ contractId: 'c-1', status: 'completed', oldStatus: 'in_work' })
    assert.equal(res.ok, false)
    assert.equal(res.message, 'Ошибка изменения статуса: нет права')
    assert.deepEqual(fake.calls.map((c) => c.op), ['update'])
    assert.equal(consoleErrors.length, 1)
  })

  it('исключение журнала не ломает результат', async () => {
    useDb(makeDb({ insertThrows: new Error('журнал недоступен') }))
    const res = await svc.saveContractStatus({ contractId: 'c-1', status: 'completed', oldStatus: 'in_work' })
    assert.deepEqual(res, { ok: true })
  })

  it('ответ { error } на запись журнала не ломает результат: одно предупреждение, ошибок консоли нет', async () => {
    const fake = useDb(makeDb({ insertError: { code: '42501', message: 'нет права на журнал' } }))
    const res = await svc.saveContractStatus({ contractId: 'c-1', status: 'completed', oldStatus: 'in_work' })
    assert.deepEqual(res, { ok: true })
    assert.deepEqual(fake.calls.map((c) => c.op), ['update', 'insert'])
    assert.deepEqual(consoleErrors, [])
    assert.equal(consoleWarns.length, 1)
    assert.match(consoleWarns[0], /нет права на журнал/)
  })
})

describe('подписи полей', () => {
  it('таблица INLINE_FIELD_LABEL — те же подписи, что были в реестре', () => {
    assert.deepEqual(svc.INLINE_FIELD_LABEL, {
      [LAWYER_FIELD]: 'Ответственный юрист',
      accepted_date: 'Дата принятия в работу ДП',
      signed_date: 'Дата подписания',
      notes: 'Примечание',
      folder_path: 'Путь к папке',
      signal_link: 'Путь к Signal',
      document_link: 'Путь к Larix.CPM',
      division: 'Подразделение',
    })
  })
})
