// Данные и «сервер» вкладки «Администрирование» → «Обмен справочников» (route=/admin&refExchange=1; данные — ref-exchange-data.mjs).
// Подменяет в window.__fakeDb таблицы справочников (цены КП, цены СУ-10, контрагенты, объекты, тендеры, виды работ), журнал загрузок
// и файлы книг, а в window.__fakeRpc — функции ref_exchange_apply / revert / attach_file (записывают вызовы в window.__rxCalls).
// Правил базы здесь нет: запись, отмену и права проверяют tests/db/ref-exchange-db.test.mjs, стенд проверяет только экран.
//   refExchange=1     — новый портал: журнал из трёх загрузок (записана с файлом, записана без файла, отменена);
//   rxJournal=N       — ещё N старых загрузок в журнале (постраничное чтение, «Показать ещё»);
//   rxLegacy=1        — прежний портал: журнала и функций нет (42P01 / PGRST202), выгрузка и шаблон работают;
//   rxJournalError=1  — журнал не читается по другой причине (нет какой-то другой таблицы, 42P01): это не «прежний портал»;
// Переопределения (задаёт тест перед действием): window.__rxApplyError — ответ записи ошибкой ({ code, message });
// window.__rxApplyLostAnswer = true — следующая запись выполнится, а ответ потеряется (обрыв связи; повтор с тем же operation_id вернёт прежний ответ);
// window.__rxApplyDelay — запись отвечает через N мс (окно в это время заблокировано); window.__rxAttachError — привязка файла отвечает ошибкой; window.__rxRevertResult — ответ отмены (например, { ok: false, conflicts: [{ row_id, reason }], total });
// window.__rxRevertError — отмена отвечает ошибкой; window.__rxCalls = { apply, revert, attach } — что ушло на сервер.
import {
  BOOK_KEY, COUNTERPARTIES, DOC, IMP, KP_RATES, OBJECTS, SUPPLY_ROWS, TENDERS, WORK_TYPES,
} from './ref-exchange-data.mjs'

const params = new URLSearchParams(window.location.search)

if (params.get('refExchange') === '1') {
  const fdb = window.__fakeDb
  const legacy = params.get('rxLegacy') === '1'
  const minutesAgo = (m) => new Date(Date.now() - m * 60000).toISOString()
  const copy = (rows) => rows.map((r) => ({ ...r }))

  fdb.counterparties = copy(COUNTERPARTIES)
  fdb.objects = copy(OBJECTS)
  fdb.tenders = copy(TENDERS)
  fdb.work_types = copy(WORK_TYPES)
  fdb.kp_manual_rates = copy(KP_RATES)
  fdb.supply_rates_registry = copy(SUPPLY_ROWS)

  const ADMIN = 'Петрова Анна Сергеевна'
  const base = { reverted_by: null, reverted_by_name: null, reverted_at: null, excluded: 0, created_by: 'adm-u-1' }
  const journal = [
    { ...base, id: IMP.a, kind: 'kp_rates', file_name: 'кп-ноябрь.xlsx', s3_document_id: DOC.a, rows_total: 12, added: 5, updated: 3, unchanged: 4, status: 'applied', created_by_name: ADMIN, created_at: minutesAgo(60) },
    { ...base, id: IMP.b, kind: 'counterparties', file_name: 'контрагенты.xlsx', s3_document_id: null, rows_total: 7, added: 2, updated: 0, unchanged: 5, status: 'applied', created_by_name: ADMIN, created_at: minutesAgo(120) },
    { ...base, id: IMP.c, kind: 'objects', file_name: 'объекты.xlsx', s3_document_id: DOC.c, rows_total: 4, added: 1, updated: 2, unchanged: 1, status: 'reverted', created_by_name: ADMIN, created_at: minutesAgo(180), reverted_by: 'adm-u-1', reverted_by_name: 'Сидоров Пётр Иванович', reverted_at: minutesAgo(90) },
  ]
  const more = Number(params.get('rxJournal') || 0)
  for (let i = 0; i < more; i++) {
    journal.push({
      ...base, id: `00000000-0000-4000-8000-${String(2000 + i).padStart(12, '0')}`, kind: 'kp_rates', file_name: `старая-загрузка-${i + 1}.xlsx`, s3_document_id: null,
      rows_total: 3, added: 1, updated: 1, unchanged: 1, status: 'applied', created_by_name: ADMIN, created_at: minutesAgo(1000 + i),
    })
  }
  fdb.ref_exchange_imports = journal

  // Файлы книг журнала: скачивание — из «хранилища» стенда (window.__fakeFiles).
  const xlsxLike = 'data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,UEsDBA=='
  fdb.s3_documents = [
    { id: DOC.a, owner_type: 'general', owner_id: IMP.a, file_name: 'кп-ноябрь.xlsx', s3_key: BOOK_KEY, doc_category: 'ref_exchange' },
    { id: DOC.c, owner_type: 'general', owner_id: IMP.c, file_name: 'объекты.xlsx', s3_key: 'general/imp/объекты.xlsx', doc_category: 'ref_exchange' },
  ]
  window.__fakeFiles = { ...(window.__fakeFiles || {}), [BOOK_KEY]: xlsxLike, 'general/imp/объекты.xlsx': xlsxLike }

  window.__rxCalls = { apply: [], revert: [], attach: [] }
  const missing = { code: 'PGRST202', message: 'Could not find the function public.ref_exchange_apply in the schema cache' }
  const clone = (v) => JSON.parse(JSON.stringify(v))
  const done = new Map() // operation_id → ответ записи

  if (params.get('rxJournalError') === '1') {
    window.__fakeErrors = { ...(window.__fakeErrors || {}), ref_exchange_imports: { code: '42P01', message: 'relation "public.audit_log" does not exist' } }
  }

  if (legacy) {
    window.__fakeErrors = { ...(window.__fakeErrors || {}), ref_exchange_imports: { code: '42P01', message: 'relation "public.ref_exchange_imports" does not exist' } }
    window.__fakeRpc = {
      ...(window.__fakeRpc || {}),
      ref_exchange_apply: async () => ({ data: null, error: missing }),
      ref_exchange_revert: async () => ({ data: null, error: missing }),
      ref_exchange_attach_file: async () => ({ data: null, error: missing }),
    }
  } else {
    window.__fakeRpc = {
      ...(window.__fakeRpc || {}),
      ref_exchange_apply: async (args) => {
        window.__rxCalls.apply.push(clone(args))
        if (window.__rxApplyDelay) await new Promise((r) => setTimeout(r, window.__rxApplyDelay))
        if (window.__rxApplyError) return { data: null, error: window.__rxApplyError }
        // Повтор с тем же operation_id — прежний ответ, вторая загрузка не пишется (как у сервера).
        const op = args.p_file?.operation_id
        if (op && done.has(op)) return { data: done.get(op), error: null }
        const rows = args.p_rows || []
        const row = {
          ...base, id: crypto.randomUUID(), kind: args.p_kind, file_name: args.p_file.name, s3_document_id: null, rows_total: args.p_file.rows_total,
          added: rows.filter((r) => r.op === 'insert').length, updated: rows.filter((r) => r.op === 'update').length,
          unchanged: args.p_file.unchanged ?? 0, excluded: args.p_file.excluded ?? 0, status: 'applied', created_by_name: ADMIN, created_at: new Date().toISOString(),
        }
        fdb.ref_exchange_imports.push(row)
        const answer = { import_id: row.id, added: row.added, updated: row.updated, unchanged: row.unchanged }
        if (op) done.set(op, answer)
        // Запись прошла, а ответ потерялся (обрыв связи): один раз, по флагу теста.
        if (window.__rxApplyLostAnswer) {
          window.__rxApplyLostAnswer = false
          return { data: null, error: { message: 'TypeError: Failed to fetch', details: '', hint: '', code: '' }, status: 0 }
        }
        return { data: answer, error: null }
      },
      ref_exchange_attach_file: async (args) => {
        window.__rxCalls.attach.push(clone(args))
        if (window.__rxAttachError) return { data: null, error: window.__rxAttachError }
        const row = fdb.ref_exchange_imports.find((r) => r.id === args.p_import)
        if (row) row.s3_document_id = args.p_doc
        return { data: null, error: null }
      },
      ref_exchange_revert: async (args) => {
        window.__rxCalls.revert.push(clone(args))
        if (window.__rxRevertError) return { data: null, error: window.__rxRevertError }
        if (window.__rxRevertResult) return { data: window.__rxRevertResult, error: null }
        const row = fdb.ref_exchange_imports.find((r) => r.id === args.p_import)
        if (!row) return { data: null, error: { code: 'P0002', message: 'ref_exchange: загрузка не найдена' } }
        row.status = 'reverted'
        row.reverted_at = new Date().toISOString()
        row.reverted_by_name = ADMIN
        return { data: { ok: true, removed: row.added, restored: row.updated, already_gone: 0 }, error: null }
      },
    }
  }
}
