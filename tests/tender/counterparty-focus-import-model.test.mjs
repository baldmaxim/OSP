// Модель импорта выгрузки «Контур.Фокус» из реестра (src/components/counterparty/focus/focusImportModel.js), без браузера:
// дата отчёта из имени по правилу приёма сервера, отпечаток содержимого, хранилище попыток и окно повтора, разбор ошибок отправки,
// тексты кодов итога, группировка причин пропуска по строкам, интервалы опроса и чтение отметки CSRF-сессии.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { readCsrfMark, CSRF_COOKIE } from '../../src/api/session.js'
import { dateFromFileName as serverDateFromFileName, validDate as serverValidDate } from '../../server/osp-api/src/routes/counterpartiesImports.js'
import {
  ATTEMPTS_KEY, RETRY_WINDOW_MS, backoffDelay, classifyUploadError, codeSummary, createAttemptStore, dateFromFileName, fileNameProblem, fingerprintOf,
  formatDate, groupSkipsByRow, isValidDate, jobErrorText, moscowToday, pollDelay, reportDateProblem, resultNotes, sha256Hex, skipReasonText, successNote,
} from '../../src/components/counterparty/focus/focusImportModel.js'

const memoryStorage = (initial = {}) => {
  const map = new Map(Object.entries(initial))
  return { getItem: (key) => (map.has(key) ? map.get(key) : null), setItem: (key, value) => { map.set(key, String(value)) }, map }
}
const counter = () => { let n = 0; return () => `u${++n}` }

describe('Дата отчёта: правило приёма сервера повторено на клиенте', () => {
  it('Берёт дату из имени «Мои_контрагенты-ГГГГ-ММ-ДД.xlsx»; другое имя — undefined; несуществующая дата — null', () => {
    assert.equal(dateFromFileName('Мои_контрагенты-2026-12-18.xlsx'), '2026-12-18')
    assert.equal(dateFromFileName('Мои_контрагенты-2026-02-30.xlsx'), null)
    assert.equal(dateFromFileName('Мои_контрагенты-2026-12-18 (1).xlsx'), undefined)
    assert.equal(dateFromFileName('выгрузка.xlsx'), undefined)
    assert.equal(dateFromFileName('Мои_контрагенты-2026-12-18.xls'), undefined)
    // macOS отдаёт имена в NFD («й» — две буквы): правило сравнивает NFC, как сервер.
    assert.equal(dateFromFileName('Мои_контрагенты-2026-12-18.xlsx'.normalize('NFD')), '2026-12-18')
  })

  it('Совпадает с серверным разбором имён и дат на наборе примеров', () => {
    const names = ['Мои_контрагенты-2026-12-18.xlsx', 'Мои_контрагенты-2026-02-30.xlsx', 'Мои_контрагенты-2027-13-01.xlsx', 'Мои_контрагенты-2000-01-01.xlsx',
      'Мои_контрагенты-1999-12-31.xlsx', 'мои_контрагенты-2026-12-18.xlsx', 'Мои_контрагенты-2026-12-18.XLSX', 'отчёт.xlsx', ' Мои_контрагенты-2026-12-18.xlsx']
    for (const name of names) assert.equal(dateFromFileName(name), serverDateFromFileName(name.normalize('NFC').trim()), name)
    for (const date of ['2026-12-18', '2026-02-29', '2024-02-29', '2026-1-1', '', 'abc', '0000-01-01']) assert.equal(isValidDate(date), serverValidDate(date), date)
  })

  it('Карточка компании: «<название>-<ОГРН 13 или 15 цифр>-ГГГГ-ММ-ДД.xlsx» — дата из имени; реестровый шаблон и прочие имена не затронуты', () => {
    // Вымышленные ОГРН (13 цифр — юрлицо, 15 — ИП).
    assert.equal(dateFromFileName('ООО_Вымышленная_компания-1990000000012-2026-12-22.xlsx'), '2026-12-22')
    assert.equal(dateFromFileName('ИП_Иванов_Иван-319990000000002-2026-12-22.xlsx'), '2026-12-22')
    assert.equal(dateFromFileName('Название с пробелами и - дефисом-1990000000012-2026-12-22.xlsx'), '2026-12-22')
    assert.equal(dateFromFileName('ООО_Вымышленная_компания-1990000000012-2026-02-30.xlsx'), null, 'вид тот, даты такой нет')
    assert.equal(dateFromFileName('ООО_Вымышленная_компания-1990000000012-2026-13-01.xlsx'), null)
    // ОГРН не той длины, нет названия, не .xlsx, лишнее после даты — имя другого вида.
    for (const name of ['ООО-199000000001-2026-12-22.xlsx', 'ООО-19900000000123-2026-12-22.xlsx', '-1990000000012-2026-12-22.xlsx', 'ООО-1990000000012-2026-12-22.xls',
      'ООО-1990000000012-2026-12-22 (1).xlsx', 'ООО-1990000000012-26-12-22.xlsx', 'ООО_1990000000012_2026-12-22.xlsx', 'ООО-1990000000012.xlsx']) {
      assert.equal(dateFromFileName(name), undefined, name)
    }
    // Реестровый шаблон остаётся прежним: его проверка не расширилась на произвольные имена.
    assert.equal(dateFromFileName('Мои_контрагенты-2026-12-18.xlsx'), '2026-12-18')
    assert.equal(dateFromFileName('Мои_контрагенты-2026-12-18 (1).xlsx'), undefined)
    assert.equal(dateFromFileName('Мои_контрагенты-2026-02-30.xlsx'), null)
    assert.equal(dateFromFileName('ООО_Вымышленная_компания-1990000000012-2026-12-22.xlsx'.normalize('NFD')), '2026-12-22', 'NFD macOS')
  })

  // Сервер и клиент разбирают имя одним шаблоном (контракт §2): имя карточки компании «<наименование>-<ОГРН|ОГРНИП>-ГГГГ-ММ-ДД.xlsx» и имя реестра.
  it('Имена реестра и карточки компании разбираются так же, как на сервере', () => {
    const names = ['ООО_Вымышленная_компания-1990000000012-2026-12-22.xlsx', 'ИП_Иванов-319990000000002-2026-12-22.xlsx', 'А-1990000000012-2026-02-30.xlsx',
      'А-199000000001-2026-12-22.xlsx', '-1990000000012-2026-12-22.xlsx', 'А-1990000000012-2026-12-22.XLSX', 'А-1990000000012-2026-12-22 (1).xlsx', 'Мои_контрагенты-2026-12-18.xlsx',
      'Мои_контрагенты-2026-12-18 (1).xlsx', 'Мои_контрагенты-2026-02-30.xlsx', 'выгрузка.xlsx']
    assert.equal(serverDateFromFileName('ООО-1990000000012-2026-12-22.xlsx'), '2026-12-22', 'сервер знает шаблон карточки компании')
    for (const name of names) assert.equal(dateFromFileName(name), serverDateFromFileName(name.normalize('NFC').trim()), name)
  })

  it('Дата отчёта: не в будущем по московскому дню, не раньше 2000-01-01, существующий день', () => {
    assert.equal(reportDateProblem('2026-12-21', '2026-12-21'), null)
    assert.match(reportDateProblem('2026-12-22', '2026-12-21'), /в будущем/)
    assert.match(reportDateProblem('1999-12-31', '2026-12-21'), /раньше/)
    assert.match(reportDateProblem('2026-02-30', '2026-12-21'), /существующий/)
    assert.match(reportDateProblem('', '2026-12-21'), /Укажите/)
    // 22:30 UTC 20 декабря — уже 21 декабря в Москве.
    assert.equal(moscowToday(Date.parse('2026-12-20T22:30:00Z')), '2026-12-21')
    assert.equal(moscowToday(Date.parse('2026-12-20T20:59:59Z')), '2026-12-20')
  })

  it('Имя файла: .xlsx, без пути и невидимых знаков, не длиннее 200 знаков', () => {
    assert.equal(fileNameProblem('Мои_контрагенты-2026-12-18.xlsx'), null)
    assert.match(fileNameProblem('данные.xls'), /XLSX/)
    assert.match(fileNameProblem('данные.xls'), /«Мои контрагенты» или карточка компании/, 'отказ называет оба вида выгрузки')
    assert.match(fileNameProblem('a/b.xlsx'), /недопустимые/)
    assert.match(fileNameProblem('a\\b.xlsx'), /недопустимые/)
    assert.match(fileNameProblem('a\u200bb.xlsx'), /недопустимые/)
    assert.match(fileNameProblem(`${'я'.repeat(200)}.xlsx`), /200/)
    assert.equal(fileNameProblem(`${'я'.repeat(195)}.xlsx`), null)
    assert.equal(formatDate('2026-12-18'), '18.12.2026')
  })
})

describe('Отпечаток содержимого (SHA-256)', () => {
  it('SHA-256 даёт стандартное значение; отпечаток зависит от файла, даты и имени', async () => {
    assert.equal(await sha256Hex(new TextEncoder().encode('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    const base = { fileHash: 'a'.repeat(64), reportDate: '2026-12-18', fileName: 'Мои_контрагенты-2026-12-18.xlsx' }
    const one = await fingerprintOf(base)
    assert.match(one, /^[0-9a-f]{64}$/)
    assert.equal(await fingerprintOf({ ...base }), one)
    assert.notEqual(await fingerprintOf({ ...base, fileHash: 'b'.repeat(64) }), one)
    assert.notEqual(await fingerprintOf({ ...base, reportDate: '2026-12-19' }), one)
    assert.notEqual(await fingerprintOf({ ...base, fileName: 'другое.xlsx' }), one)
    // Имя приводится к NFC: то же имя в NFD — тот же отпечаток.
    assert.equal(await fingerprintOf({ ...base, fileName: base.fileName.normalize('NFD') }), one)
  })
})

describe('Попытки отправки: хранилище, окно повтора', () => {
  const attempt = { fingerprint: 'f1', fileName: 'Мои_контрагенты-2026-12-18.xlsx', reportDate: '2026-12-18', fileSize: 1000 }

  it('Тот же файл и дата — прежний ключ; до POST записаны ключ, отпечаток, имя, дата, время первой отправки; после ответа — jobId', () => {
    let now = 1_000_000
    const storage = memoryStorage()
    const store = createAttemptStore({ storage, userId: 'user-1', now: () => now, uuid: counter() })
    const first = store.begin(attempt)
    assert.equal(first.reused, false)
    assert.equal(first.key, 'cpf-u1')
    assert.match(first.key, /^[\x20-\x7e]{1,200}$/, 'ключ годится для Idempotency-Key сервера')
    now += 5000
    const again = store.begin(attempt)
    assert.equal(again.reused, true)
    assert.equal(again.key, first.key)
    assert.equal(again.firstSentAt, 1_000_000, 'время первой отправки не сдвигается')
    store.update('f1', { jobId: 'job-1' })
    assert.equal(store.get('f1').jobId, 'job-1')
    const stored = JSON.parse(storage.getItem(ATTEMPTS_KEY))
    assert.deepEqual(Object.keys(stored.users), ['user-1'])
    assert.deepEqual(Object.keys(stored.users['user-1'].f1).sort(), ['fileName', 'fileSize', 'fingerprint', 'finished', 'firstSentAt', 'jobId', 'key', 'reportDate'])
    assert.ok(!JSON.stringify(stored).includes('csrf'), 'отметки сессии в хранилище нет')
  })

  it('По истечении окна повтора (30 суток от первой отправки) — новый ключ; записи другой учётки не видны', () => {
    let now = 0
    const storage = memoryStorage()
    const store = createAttemptStore({ storage, userId: 'user-1', now: () => now, uuid: counter() })
    const first = store.begin(attempt)
    now = RETRY_WINDOW_MS - 1
    assert.equal(store.begin(attempt).key, first.key, 'до конца окна — прежний ключ')
    now = RETRY_WINDOW_MS
    const next = store.begin(attempt)
    assert.notEqual(next.key, first.key)
    assert.equal(next.reused, false)
    const other = createAttemptStore({ storage, userId: 'user-2', now: () => now, uuid: counter() })
    assert.deepEqual(other.unfinished(), [])
    assert.equal(other.begin(attempt).reused, false, 'другая учётка начинает свою попытку')
    assert.equal(store.unfinished().length, 1)
  })

  it('Завершённое задание повторно не отдаётся: выбор того же файла после итога — новый ключ; незавершённые перечисляются', () => {
    const store = createAttemptStore({ storage: memoryStorage(), userId: 'user-1', now: () => 10, uuid: counter() })
    const first = store.begin(attempt)
    store.begin({ ...attempt, fingerprint: 'f2' })
    assert.equal(store.unfinished().length, 2)
    store.update('f1', { jobId: 'job-1', finished: 'succeeded' })
    assert.deepEqual(store.unfinished().map((record) => record.fingerprint), ['f2'])
    const second = store.begin(attempt)
    assert.notEqual(second.key, first.key, 'после итога — новое задание, а не старый результат')
    store.forget('f2')
    assert.equal(store.get('f2'), null)
  })

  it('Повреждённое или недоступное хранилище не ломает: запись остаётся в памяти окна', () => {
    const broken = createAttemptStore({ storage: memoryStorage({ [ATTEMPTS_KEY]: '{не json' }), userId: 'u', now: () => 1, uuid: counter() })
    assert.deepEqual(broken.unfinished(), [])
    assert.equal(broken.begin(attempt).reused, false)
    const throwing = { getItem: () => { throw new Error('нет доступа') }, setItem: () => { throw new Error('квота') } }
    const store = createAttemptStore({ storage: throwing, userId: 'u', now: () => 1, uuid: counter() })
    assert.equal(store.begin(attempt).reused, false)
    const memoryOnly = createAttemptStore({ storage: null, userId: 'u', now: () => 1, uuid: counter() })
    const first = memoryOnly.begin(attempt)
    assert.equal(memoryOnly.begin(attempt).key, first.key)
  })

  it('Хранилище не читается или не пишется: запасная память держит попытку — тот же ключ при повторе, незавершённая видна, итог и забвение работают', () => {
    const quota = { getItem: () => null, setItem: () => { throw new Error('квота') } }
    const unreadable = { getItem: () => { throw new Error('нет доступа') }, setItem: () => { throw new Error('квота') } }
    for (const storage of [quota, unreadable]) {
      const store = createAttemptStore({ storage, userId: 'u', now: () => 1, uuid: counter() })
      const first = store.begin(attempt)
      assert.equal(first.reused, false)
      const again = store.begin(attempt)
      assert.equal(again.reused, true)
      assert.equal(again.key, first.key, 'повтор — прежний ключ')
      assert.equal(store.unfinished().length, 1)
      store.update(attempt.fingerprint, { jobId: 'job-1' })
      assert.equal(store.get(attempt.fingerprint).jobId, 'job-1')
      store.update(attempt.fingerprint, { finished: 'succeeded' })
      assert.equal(store.unfinished().length, 0)
      assert.notEqual(store.begin(attempt).key, first.key, 'после итога — новое задание')
      store.forget(attempt.fingerprint)
      assert.equal(store.get(attempt.fingerprint), null)
    }
  })

  it('Признак отказа сервера (refusedCode) хранится в записи и доходит до восстановления; отказ другой учётки не виден', () => {
    const storage = memoryStorage()
    const store = createAttemptStore({ storage, userId: 'u', now: () => 1, uuid: counter() })
    store.begin(attempt)
    store.update(attempt.fingerprint, { refusedCode: 'OSP_BUSY' })
    assert.equal(store.unfinished()[0].refusedCode, 'OSP_BUSY')
    const other = createAttemptStore({ storage, userId: 'v', now: () => 1, uuid: counter() })
    assert.deepEqual(other.unfinished(), [])
  })

  it('Не больше 20 попыток на учётку: старые вытесняются', () => {
    let now = 0
    const store = createAttemptStore({ storage: memoryStorage(), userId: 'u', now: () => ++now, uuid: counter() })
    for (let i = 0; i < 25; i += 1) store.begin({ ...attempt, fingerprint: `f${i}` })
    assert.equal(store.unfinished().length, 20)
    assert.equal(store.get('f0'), null)
    assert.ok(store.get('f24'))
  })
})

describe('Ошибки отправки', () => {
  const error = (status, code = null, extra = {}) => Object.assign(new Error('x'), { status, code, network: false, idle: false, ...extra })

  it('Разбор: сессия, конфликт ключа, отказ до создания задания, неопределённый исход, отказ по файлу', () => {
    assert.equal(classifyUploadError(error(409, 'OSP_SESSION_MISMATCH')), 'session')
    assert.equal(classifyUploadError(error(401)), 'session')
    assert.equal(classifyUploadError(error(409, 'OSP_IDEMPOTENCY_CONFLICT')), 'conflict')
    assert.equal(classifyUploadError(error(403)), 'rejected')
    for (const code of ['OSP_SSO_REAUTH_REQUIRED', 'OSP_CSRF', 'OSP_PASSWORD_CHANGE_REQUIRED', 'OSP_ACCOUNT_DISABLED', 'OSP_SESSION_REQUIRED']) {
      assert.equal(classifyUploadError(error(403, code)), 'session', `${code}: нужен повторный вход или действие пользователя`)
    }
    assert.equal(classifyUploadError(error(403, 'OSP_FORBIDDEN')), 'rejected', 'нет права — повтор не поможет')
    assert.equal(classifyUploadError(error(401, 'OSP_AUTH_MODE')), 'session')
    assert.equal(classifyUploadError(error(429, 'OSP_RATE_LIMIT')), 'refused')
    assert.equal(classifyUploadError(error(400, 'OSP_BAD_REQUEST')), 'rejected')
    assert.equal(classifyUploadError(error(400, 'OSP_BAD_REQUEST')), 'rejected')
    assert.equal(classifyUploadError(error(413)), 'rejected')
    assert.equal(classifyUploadError(error(415, 'OSP_UNSUPPORTED_MEDIA_TYPE')), 'rejected')
    for (const code of ['OSP_IMPORT_DISABLED', 'OSP_READONLY', 'OSP_SCHEMA_MISSING', 'OSP_BUSY', 'OSP_FOCUS_UNAVAILABLE', 'OSP_SSO_CHECK_UNAVAILABLE']) assert.equal(classifyUploadError(error(503, code)), 'refused', code)
    assert.equal(classifyUploadError(error(429, 'OSP_IMPORT_QUOTA')), 'refused')
    assert.equal(classifyUploadError(error(429)), 'refused')
    assert.equal(classifyUploadError(error(401, 'OSP_IDLE', { idle: true })), 'refused', 'простой — сети не было, повтор безопасен')
    assert.equal(classifyUploadError(error(0, null, { network: true })), 'uncertain')
    assert.equal(classifyUploadError(error(502)), 'uncertain')
    assert.equal(classifyUploadError(error(504)), 'uncertain')
    assert.equal(classifyUploadError(error(503, 'OSP_COMMIT_UNCERTAIN')), 'uncertain')
    assert.equal(classifyUploadError(error(503, 'OSP_UNAVAILABLE')), 'uncertain')
    assert.equal(classifyUploadError(error(408)), 'uncertain')
    assert.equal(classifyUploadError(error(500, 'OSP_INTERNAL')), 'uncertain')
    assert.equal(classifyUploadError(error(502, 'invalid_response')), 'uncertain')
  })
})

describe('Итог задания: тексты и разбор', () => {
  it('Коды ошибок задания: известные — свои пояснения, неизвестный — общий текст с кодом', () => {
    assert.match(jobErrorText('sheet_missing'), /«Список организаций»/)
    assert.match(jobErrorText('header_missing'), /ИНН/)
    assert.match(jobErrorText('parse_memory'), /не поможет/)
    assert.match(jobErrorText('actor_forbidden'), /права или допуск перестали действовать.*допуск СУ-10.*Войдите заново или обратитесь к администратору/)
    assert.match(jobErrorText('apply_unavailable'), /Проверка прав или база данных были недоступны.*не применено.*Повторите/)
    assert.match(jobErrorText('apply_busy'), /Карточки реестра или права были заняты.*не применено.*Повторите/)
    assert.equal(jobErrorText('details_unavailable'), 'Расширенные сведения карточки компании база пока не принимает: портал обновляется. Повторите загрузку позже.')
    assert.doesNotMatch(jobErrorText('details_unavailable'), /не распознан/, 'код детальной выгрузки до миграции известен клиенту')
    assert.match(jobErrorText('owner_unsupported'), /не распознан/, 'кода owner_unsupported больше нет: общий текст')
    assert.match(jobErrorText('новый_код'), /не распознан/)
    assert.match(jobErrorText('new_future_code'), /Код: new_future_code/)
    assert.match(jobErrorText(null), /не распознан/)
    assert.doesNotMatch(jobErrorText('<script>'), /<script>/, 'код вне безопасного вида в текст не попадает')
  })

  it('Карточка компании: ошибки файла — свои тексты; «нет листа» называет оба вида выгрузки; те же коды понятны и как причина пропуска', () => {
    assert.match(jobErrorText('sheet_missing'), /«Список организаций».*«Мои контрагенты».*«Сводка и история».*карточка компании/)
    assert.match(jobErrorText('company_inn_missing'), /«Сводка и история».*нет ИНН/)
    assert.match(jobErrorText('company_too_large'), /Расширенные сведения.*слишком велики.*администратору/)
    for (const code of ['company_inn_missing', 'company_too_large', 'sheet_missing']) assert.doesNotMatch(jobErrorText(code), /не распознан|Код:/, code)
    assert.doesNotMatch(jobErrorText('company_inn_missing'), /без ошибок/)
    assert.match(skipReasonText('company_inn_missing'), /нет ИНН/)
    assert.match(skipReasonText('company_too_large'), /слишком велики/)
    // Общие тексты разбора файла не привязаны к одному виду выгрузки.
    for (const code of ['not_zip', 'not_xlsx']) assert.match(jobErrorText(code), /карточку компании/, code)
  })

  it('Причины пропуска: известные, по полям, неизвестные — общим текстом', () => {
    assert.match(skipReasonText('inn_missing'), /нет ИНН/)
    assert.match(skipReasonText('card_not_found'), /нет карточки/)
    assert.match(skipReasonText('same_date_conflict'), /другого содержания/)
    assert.equal(skipReasonText('inn_invalid', 'inn'), 'Значение в столбце «ИНН» не принято')
    assert.equal(skipReasonText('registeredOn_invalid', 'registeredOn'), 'Значение в столбце «Дата образования» не принято')
    assert.match(skipReasonText('kpp_digits_lost', 'kpp'), /потеряны цифры/)
    assert.match(skipReasonText('formula_cell', 'balance'), /формула.*«Баланс»/)
    assert.equal(skipReasonText('что_то_новое'), 'Причина пропуска не распознана')
    assert.equal(skipReasonText(undefined), 'Строка пропущена (причина не указана)')
  })

  it('Несколько причин у одной строки собираются вместе, порядок строк сохраняется', () => {
    const groups = groupSkipsByRow([
      { row: 4, code: 'inn_invalid', field: 'inn' }, { row: 4, code: 'kpp_invalid', field: 'kpp' }, { row: 7, code: 'card_not_found', field: null },
      { row: 9, code: 'inn_duplicate', field: null }, { row: 9, code: 'card_ambiguous', field: null },
    ])
    assert.deepEqual(groups.map((g) => [g.row, g.reasons.length]), [[4, 2], [7, 1], [9, 2]])
    assert.deepEqual(groups[0].reasons.map((r) => r.text), ['Значение в столбце «ИНН» не принято', 'Значение в столбце «КПП» не принято'])
    assert.deepEqual(groupSkipsByRow(null), [])
  })

  it('Сводка по кодам — по убыванию; успех с нулём обновлений и ошибка файла объясняются по-разному', () => {
    const summary = codeSummary({ card_not_found: 2, inn_missing: 5, report_older: 0 })
    assert.deepEqual(summary.map((item) => [item.code, item.count]), [['inn_missing', 5], ['card_not_found', 2]])
    assert.equal(successNote({ rows: 3, updated: 2, unchanged: 0, skipped: 1 }).tone, 'success')
    const zeroSkipped = successNote({ rows: 3, updated: 0, unchanged: 0, skipped: 3 })
    assert.equal(zeroSkipped.tone, 'warning')
    assert.match(zeroSkipped.text, /ни одна карточка не обновлена/)
    assert.match(zeroSkipped.text, /без ошибок/)
    const actual = successNote({ rows: 3, updated: 0, unchanged: 3, skipped: 0 })
    assert.equal(actual.tone, 'neutral')
    assert.match(actual.text, /изменений нет/)
    assert.doesNotMatch(jobErrorText('sheet_missing'), /без ошибок/, 'ошибка файла не похожа на успех')
  })

  it('Расширенные сведения записаны без отчёта (detailsUpdated): итог — успех со своим пояснением; вместе с отчётом — дополнение к тексту; без поля — прежние тексты', () => {
    const only = successNote({ rows: 1, updated: 0, unchanged: 0, skipped: 1, detailsUpdated: 1, codes: { report_older: 1 } })
    assert.equal(only.tone, 'success')
    assert.equal(only.text, 'Расширенные сведения обновлены в карточках: 1. Отчёт карточки не менялся: в ней уже есть отчёт той же или более поздней даты.')
    assert.equal(successNote({ rows: 1, updated: 0, unchanged: 1, skipped: 0, detailsUpdated: 1 }).tone, 'success', 'отчёт совпал, сведения иные')
    assert.equal(successNote({ rows: 2, updated: 1, unchanged: 0, skipped: 1, detailsUpdated: 1 }).text, 'Отчёты Контур.Фокуса обновлены в карточках: 1. Расширенные сведения обновлены в карточках: 1.')
    assert.equal(successNote({ rows: 1, updated: 1, unchanged: 0, skipped: 0 }).text, 'Отчёты Контур.Фокуса обновлены в карточках: 1.')
    assert.equal(successNote({ rows: 1, updated: 0, unchanged: 0, skipped: 1, detailsUpdated: 0 }).tone, 'warning', 'нуль — как отсутствие поля')
    assert.equal(successNote({ rows: 1, updated: 0, unchanged: 0, skipped: 1, detailsUpdated: 'x' }).tone, 'warning', 'неверное значение не считается')
  })
})

describe('Замечания к итогу: записано с замечаниями и незнакомые столбцы', () => {
  it('по подписи на warned и unknownColumns; без них и с неверными значениями — ничего', () => {
    assert.deepEqual(resultNotes({ rows: 1, updated: 1 }), [])
    assert.deepEqual(resultNotes(null), [])
    assert.deepEqual(resultNotes({ warned: 0, unknownColumns: [] }), [])
    assert.deepEqual(resultNotes({ warned: 'x', unknownColumns: 'Столбец' }), [])
    assert.deepEqual(resultNotes({ warned: 2, unknownColumns: ['Новый столбец', '', 5, 'Ещё один'] }), [
      { key: 'warned', text: 'Записано с замечаниями: 2. Сами замечания — на вкладке «Контур.Фокус» карточки, в подвкладке «Реквизиты».' },
      { key: 'unknownColumns', text: 'Незнакомые столбцы: «Новый столбец», «Ещё один». Их значения не загружены.' },
    ])
  })
})

describe('Интервалы опроса и отметка сессии', () => {
  it('Опрос: от 1,5 до 5 с, Retry-After — нижняя граница (не больше минуты); после сбоя 3, 6, 12, 24, 30 с', () => {
    assert.equal(pollDelay(0), 1500)
    assert.equal(pollDelay(2), 2500)
    assert.equal(pollDelay(50), 5000)
    assert.equal(pollDelay(0, 20), 20_000)
    assert.equal(pollDelay(0, 9999), 60_000)
    assert.deepEqual([1, 2, 3, 4, 5, 6].map((n) => backoffDelay(n)), [3000, 6000, 12_000, 24_000, 30_000, 30_000])
    assert.equal(backoffDelay(1, 45), 45_000)
  })

  it('Отметка CSRF-сессии — значение cookie; нет cookie — null; значение в ошибки и журнал не попадает', () => {
    assert.equal(readCsrfMark(() => `a=1; ${CSRF_COOKIE}=tok123; b=2`), 'tok123')
    assert.equal(readCsrfMark(() => 'a=1'), null)
    assert.equal(readCsrfMark(() => ''), null)
  })
})
