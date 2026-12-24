// Пакеты и индекс API выгрузки заявок ДП/ДС (ТЗ, разделы 2 и 4.2–4.7): server/osp-api/src/lib/docReviewData.js на настоящем
// PostgreSQL (tests/osp-api/lib/doc-review-db.mjs: настоящие миграции заявок и реестра, настоящая обёртка db.js).
// Проверяем обещанное:
//   • пакет заявки и записи реестра по ТЗ, п. 4.3–4.5: все поля, порядок списков, нормализация (время с миллисекундами в UTC без
//     округления, даты, UUID, null/[]), заявка без объекта и контрагента, удалённая и архивная, записи dp / ds_vor / ds_extra;
//   • охват: семья записей, созданных из заявок (в том числе удалённые записи), запись вне семьи — null и не в индексе;
//   • список разрешённых полей: ключи каждого пакета и индекса сверяются с перечнем из ТЗ рекурсивно, лишнее поле — падение;
//     суммы и контакты есть в базе, но не в пакете; в исходном тексте модуля нет «select *»;
//   • хеши: hash индекса = hash пакета для каждого элемента, hash пакета = stateHash от перечитанного JSON, ETag индекса;
//   • что хеш не меняет (перестановка и цвет карточки — правкой сотрудника с настоящими триггерами базы) и что меняет (сообщение,
//     имя файла, sha256, имя исполнителя, статус, связь с реестром);
//   • имена людей без почты: базовые триггеры пишут «ФИО, иначе почта», в ответе — null; свободный текст как есть;
//   • пустые значения и порядок: size файла null, sortOrder приложения и порядок сторон null — как ноль;
//   • черновики обсуждения: нет в files и fileIds, fileForDownload — null; файл тендера и чужие файлы — null;
//   • один снимок: запись между запросами сборки в индекс не попадает (и без снимка — попала бы: контрольный прогон);
//   • индекс читается пачкой (число запросов не растёт с числом заявок), отметки о прочтении не читаются, кеш хешей — до 60 с;
//   • хеш корпуса документов заявки (corpusHash, lib/docReviewCorpus.js): у индекса и пакета совпадает и равен пересчёту «как на ПК» из
//     пакета заявки и пакетов записей реестра; что его меняет (файлы заявки и записей цепочки, имя, раздел, sha256, размер, цепочка) и
//     что не меняет (карточка, сообщения без вложений, описание файла, категория внутри «прочих», реквизиты записи, ДС вне цепочки);
//     hash пакета заявки меняется от файла записи цепочки и не меняется от файла ДС вне её; у пакета заявки ровно два новых запроса;
//   • замер buildIndex на синтетике: 3 000 заявок, 30 000 файлов, 100 000 записей истории — время и задержка цикла событий.
// Нужны зависимости сервера и PostgreSQL 17 (Docker: PG_TEST_MODE=docker). Без них файл пропускается — это не прохождение.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { performance, monitorEventLoopDelay } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { startDocReviewDb, docReviewDbSkip } from './lib/doc-review-db.mjs'
import { NULLABLE, TIME, REQUEST_PACKAGE, CONTRACT_PACKAGE, INDEX } from './lib/doc-review-shapes.mjs'
import {
  createDocReviewData, buildIndex, buildRequestPackage, buildContractPackage, fileForDownload, INDEX_CACHE_MAX_MS, plainName,
  DEFAULT_MAX_INDEX_ITEMS, INDEX_TOO_LARGE,
} from '../../server/osp-api/src/lib/docReviewData.js'
import { stateHash, etagOf, jcs } from '../../server/osp-api/src/lib/docReviewHash.js'
import { corpusFromPackages, corpusHashOf } from '../../server/osp-api/src/lib/docReviewCorpus.js'
import { createHash } from 'node:crypto'

const SOURCE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'server', 'osp-api', 'src', 'lib', 'docReviewData.js')
const reread = (value) => JSON.parse(JSON.stringify(value))

// Рекурсивная сверка: набор ключей объекта совпадает с перечнем в точности (лишнего и недостающего поля нет), значения — по форме.
function checkShape(value, shape, where = '$') {
  if (shape && shape[NULLABLE]) {
    if (value === null) return
    return checkShape(value, shape[NULLABLE], where)
  }
  if (typeof shape === 'function') {
    assert.ok(shape(value), `${where}: недопустимое значение ${JSON.stringify(value)}`)
    return
  }
  if (Array.isArray(shape)) {
    assert.ok(Array.isArray(value), `${where}: ждали массив`)
    value.forEach((item, i) => checkShape(item, shape[0], `${where}[${i}]`))
    return
  }
  assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value), `${where}: ждали объект, а не ${JSON.stringify(value)}`)
  assert.deepEqual(Object.keys(value).sort(), Object.keys(shape).sort(), `${where}: набор полей не совпал с перечнем ТЗ`)
  for (const key of Object.keys(shape)) checkShape(value[key], shape[key], `${where}.${key}`)
}

const fakeSha = (c) => c.repeat(64)

describe('Выгрузка заявок ДП/ДС: пакеты и индекс на настоящей базе', { skip: docReviewDbSkip, timeout: 900000 }, () => {
  let db
  let sdb
  let data
  let seed
  const S = {}
  const fid = (n) => db.uuid('fil', n)
  const mid = (n) => db.uuid('msg', n)
  const hid = (n) => db.uuid('his', n)
  // Запись от имени сотрудника без ФИО (S.lawyerNoName) через настоящую обёртку db.write, с настоящими триггерами заявки и сообщения.
  const asEmployee = (fn) => db.withRealTriggers(() => sdb.write({ userId: S.lawyerNoName, email: '' }, fn))
  const historyRows = (id, field) => Number(db.sql(`select count(*) from public.doc_check_request_audit_log where request_id = '${id}' and field_name = '${field}'`))

  before(async () => {
    db = await startDocReviewDb()
    sdb = await db.serverDb()
    data = createDocReviewData(sdb, { cacheMs: 0 })
    seed = db.seed

    // Объекты, контрагенты, сотрудники справочника.
    S.objA = seed.object({ name: 'Тест: ЖК Северный', code: 'СЕВ' })
    S.objB = seed.object({ name: 'Тест: объект без кода', code: null })
    S.cpA = seed.counterparty({ name: 'ООО «Тест-Фасад»', inn: '7700000000' })
    S.cpB = seed.counterparty({ name: 'ООО Тест-Монтаж', inn: null })
    S.cpC = seed.counterparty({ name: 'ООО Тест-Третий', inn: '7711111111' })
    S.tender = seed.tender()
    S.lawyer1 = seed.employee({ role: 'lawyer', fullName: 'Юрист Первый', email: 'lawyer1@example.invalid' })
    S.lawyer2 = seed.employee({ role: 'lawyer', fullName: 'Юрист Второй', email: 'lawyer2@example.invalid' })
    // Сотрудник без ФИО с правом правки раздела заявок: пишет через db.write({ userId }) с настоящими триггерами; база подписывает
    // его сообщения и записи истории почтой.
    S.lawyerNoName = seed.employee({ role: 'lawyer', fullName: '', email: 'noname@example.invalid', docCheck: 'edit' })
    S.lawyerEmailName = seed.employee({ role: 'lawyer', fullName: 'x@example.invalid', email: 'x-lawyer@example.invalid' })
    S.economistEmailName = seed.employee({ role: 'economist', fullName: 'econ@example.invalid', email: 'econ@example.invalid' })
    S.lawyer3 = seed.employee({ role: 'lawyer', fullName: 'Юрист Третий', email: 'lawyer3@example.invalid' })
    S.economist = seed.employee({ role: 'economist', fullName: 'Экономист Первый', email: 'economist@example.invalid' })
    S.engineer = seed.employee({ role: 'engineer', fullName: 'Инженер Не-Исполнитель', email: 'engineer@example.invalid' })
    S.author = db.id('usr')

    // R1 — заявка со всеми полями: ДС, «В работе», объект, контрагент, тендер, исполнители, шаги, файлы, сообщения, история.
    S.R1 = seed.request({
      id: 'f1f1f1f1-0000-4000-8000-0000000010f1', number: 1051, type: 'ds', status: 'in_progress', priority: 'high', labels: ['срочно', 'ДС'],
      dueDate: '2026-12-20', docNumber: '3', docDate: '2026-12-10', notes: 'Сумма: 100 ₽ — примечание как есть',
      emailLink: 'https://mail.example.org/m/1', object: S.objA, counterparty: S.cpA, tender: S.tender, createdBy: S.author,
      createdByName: 'Сотрудник ОСП', assignees: [S.lawyer2, S.engineer, S.lawyer1, S.lawyer2], manualAssignees: ['Иван Тестов'],
      psdcResponsible: S.economist, color: 'blue', sortOrder: 7, createdAt: '2026-12-10T07:12:31.512345Z',
    })
    seed.step({ request: S.R1, id: db.uuid('stp', 2), title: 'Подписать', done: false, sortOrder: 2 })
    seed.step({ request: S.R1, id: db.uuid('stp', 1), title: 'Сверить реквизиты', done: true, sortOrder: 1 })
    // Файлы: два одноимённых с теми же миллисекундами, но обратным порядком микросекунд и id — порядок по id, а не по микросекундам.
    seed.file({ owner: S.R1, id: fid(0x101), name: 'Ведомость.docx', category: 'general', at: '2026-12-10T07:15:02.0041Z', sha256: fakeSha('a'), uploadedBy: S.author, notes: 'Первая редакция' })
    seed.file({ owner: S.R1, id: fid(0x100), name: 'Ведомость.docx', category: 'general', at: '2026-12-10T07:15:02.0049Z', sha256: null, size: 4822 })
    seed.file({ owner: S.R1, id: fid(0x102), name: 'Понятийное соглашение.pdf', category: 'doc_check_concept_agreement', mime: 'application/pdf', at: '2026-12-10T07:10:00Z', sha256: fakeSha('c') })
    seed.file({ owner: S.R1, id: fid(0x103), name: 'Скриншот.png', category: 'doc_check_chat', mime: 'image/png', at: '2026-12-11T07:59:00Z' })
    seed.file({ owner: S.R1, id: fid(0x104), name: 'черновик.png', category: 'doc_check_chat', mime: 'image/png', at: '2026-12-11T08:30:00Z' })
    // Сообщения: m2 и m1 — в одну миллисекунду (порядок по id), в m1 — вложение и «висящее» id без файла.
    seed.message({ request: S.R1, id: mid(0x201), at: '2026-12-11T08:00:00.000Z', authorId: S.lawyer1, authorName: 'Юрист Первый', body: 'Замечания во вложении', files: [fid(0x103)], attachmentIds: [fid(0x1ff)] })
    seed.message({ request: S.R1, id: mid(0x200), at: '2026-12-11T08:00:00.000Z', authorId: null, authorName: 'Прежний автор', body: 'Раньше по id' })
    seed.message({ request: S.R1, id: mid(0x202), at: '2026-12-12T09:00:00.7778Z', authorId: S.lawyer2, authorName: 'Юрист Второй', body: 'Позже, 0.777 с' })
    // История: два события в одну миллисекунду (порядок по id), числовое значение с дробной частью, объект в значении.
    seed.history({ request: S.R1, id: hid(0x300), at: '2026-12-10T07:12:31.512Z', event: 'created', field: null, old: null, next: null, description: 'Заявка создана', actorName: 'Сотрудник ОСП', actorRole: 'lawyer' })
    seed.history({ request: S.R1, id: hid(0x302), at: '2026-12-11T07:40:10.2504Z', event: 'status_changed', field: 'status', old: 'new', next: 'in_progress', description: 'Статус: Новые заявки → В работе' })
    seed.history({ request: S.R1, id: hid(0x301), at: '2026-12-11T07:40:10.2509Z', event: 'field_updated', field: 'rate', old: 1, next: 1.5, description: null, actorName: 'Юрист Второй', actorRole: null })
    seed.history({ request: S.R1, id: hid(0x303), at: '2026-12-11T09:00:00Z', event: 'file_attached', field: 'file', old: null, next: { id: fid(0x101), file_name: 'Ведомость.docx', category: 'general', size_bytes: 4821, sha256: null }, description: 'Загружаемые документы: Ведомость.docx' })

    // R2 — минимальная: ДП без объекта, контрагента, исполнителей, шагов, файлов.
    S.R2 = seed.request({ id: 'a2a2a2a2-0000-4000-8000-0000000010a2', type: 'dp', status: 'new', createdByName: 'Старый автор', createdAt: '2026-11-01T00:00:00Z' })
    // R3 — «Заключение ДП»: удалена и в архиве; время создания задано со смещением и микросекундами (отбрасываются, не округляются).
    S.R3 = seed.request({ id: 'b3b3b3b3-0000-4000-8000-0000000010b3', type: 'dp_conclusion', status: 'done', object: S.objB, counterparty: S.cpB,
      createdAt: '2026-12-10T10:12:31.9996+03:00', archivedAt: '2026-12-11T00:00:00.5Z', deletedAt: '2026-12-12T23:59:59.999999Z', createdBy: null, createdByName: null })
    // R4 — ДП с записью реестра P4 (основной договор сам себе корень); к P4 есть ДС без заявки.
    S.R4 = seed.request({ id: 'c4c4c4c4-0000-4000-8000-0000000010c4', type: 'dp', status: 'edo', object: S.objA, counterparty: S.cpB, docNumber: '15-26', docDate: '2026-06-01' })
    // R5 и семья P5/D5 — для проверок «что меняет хеш»: их правят тесты, остальные заявки не трогаются.
    S.R5 = seed.request({ id: 'd5d5d5d5-0000-4000-8000-0000000010d5', type: 'ds', status: 'in_progress', object: S.objA, counterparty: S.cpA, assignees: [S.lawyer3], color: 'red', sortOrder: 1 })
    S.R5file = seed.file({ owner: S.R5, name: 'До переименования.docx', category: 'general' })
    seed.message({ request: S.R5, at: '2026-12-11T08:00:00Z', authorName: 'Юрист Третий', body: 'Одно сообщение' })

    // R6 — имена-почта и пустые значения: в каждом поле имени у человека записан адрес (так пишут триггеры базы), у файла нет размера.
    S.R6 = seed.request({ id: '60606060-0000-4000-8000-0000000010e6', type: 'ds', status: 'in_progress', object: S.objA, counterparty: S.cpA, createdBy: S.author,
      createdByName: 'x@example.invalid', notes: 'Пишите на help@example.org — свободный текст как есть',
      assignees: [S.lawyerEmailName, S.lawyer1], psdcResponsible: S.economistEmailName,
      manualAssignees: ['Иван Тестов', 'ivan@example.invalid', 'Пётр (p.petrov@example.invalid)', '@анна', 'Анна Тестова'] })
    seed.file({ owner: S.R6, id: fid(0x501), name: 'Без размера.docx', size: null, uploadedByName: 'x@example.invalid', at: '2026-12-10T07:15:02.004Z' })
    seed.message({ request: S.R6, id: mid(0x501), at: '2026-12-11T08:00:00Z', authorId: S.lawyerNoName, authorName: 'x@example.invalid', body: 'Пишите на help@example.org' })
    seed.history({ request: S.R6, id: hid(0x501), at: '2026-12-10T08:00:00Z', event: 'field_updated', field: 'created_by_name', old: 'x@example.invalid', next: 'Сотрудник ОСП',
      description: 'Автор заявки изменён', actorName: 'x@example.invalid', actorRole: 'admin' })
    seed.history({ request: S.R6, id: hid(0x502), at: '2026-12-10T09:00:00Z', event: 'field_updated', field: 'created_by_name', old: 'Сотрудник ОСП', next: 'y@example.invalid',
      description: 'Связь: help@example.org' })
    seed.history({ request: S.R6, id: hid(0x503), at: '2026-12-10T10:00:00Z', event: 'field_updated', field: 'notes', old: 'Старый help@example.org', next: 'Пишите на help@example.org', description: null })
    seed.history({ request: S.R6, id: hid(0x504), at: '2026-12-10T11:00:00Z', event: 'field_updated', field: 'color', old: 'red', next: 'blue', description: null })
    // Исполнители, внесённые текстом: массив имён в old/new (так пишет триггер заявки); в списке — и имена, и адреса.
    seed.history({ request: S.R6, id: hid(0x505), at: '2026-12-10T12:00:00Z', event: 'field_updated', field: 'manual_assignees',
      old: ['Иван Тестов', 'ivan@example.invalid'], next: ['Иван Тестов', 'ivan@example.invalid', 'Анна Тестова', '@анна'], description: null })
    seed.history({ request: S.R6, id: hid(0x506), at: '2026-12-10T13:00:00Z', event: 'field_updated', field: 'manual_assignees', old: [], next: ['p@example.invalid'], description: null })
    // Метки — свободный текст: массив с «@» отдаётся как записан.
    seed.history({ request: S.R6, id: hid(0x507), at: '2026-12-10T14:00:00Z', event: 'field_updated', field: 'labels', old: ['срочно'], next: ['срочно', 'пишите а@б'], description: null })

    // Записи реестра. Идентификаторы заданы «против порядка»: индекс идёт по displayId, а не по id.
    S.P1 = seed.contract({ id: 'ffffffff-0000-4000-8000-0000000000a1', type: 'dp', number: '15-26', date: '2026-06-01', subject: 'Основной договор', object: S.objA,
      counterparties: [S.cpA, S.cpB], acceptedDate: '2026-06-02', signedDate: '2026-06-05' })
    S.D1 = seed.contract({ id: '00000001-0000-4000-8000-0000000000d1', type: 'ds_extra', number: '3', date: '2026-12-10', subject: 'Устройство навесного фасада',
      object: S.objA, counterparties: [S.cpA], parent: S.P1, request: S.R1, tender: S.tender, acceptedDate: '2026-12-11' })
    S.D2 = seed.contract({ id: 'eeeeeeee-0000-4000-8000-0000000000d2', type: 'ds_vor', number: '4', status: 'completed', object: S.objA, parent: S.P1 })
    S.D3 = seed.contract({ id: '00000003-0000-4000-8000-0000000000d3', type: 'ds_vor', number: '5', object: S.objA, parent: S.D2, deletedAt: '2026-12-13T00:00:00Z' })
    S.P4 = seed.contract({ id: '11111111-0000-4000-8000-0000000000b4', type: 'dp', number: '16-26', object: S.objA, counterparties: [S.cpB], parties: false, request: S.R4 })
    S.D4 = seed.contract({ id: '22222222-0000-4000-8000-0000000000b5', type: 'ds_vor', number: '1', object: S.objA, parent: S.P4 })
    // Вне охвата: основной договор и ДС без связи с заявками.
    S.Q1 = seed.contract({ id: '33333333-0000-4000-8000-0000000000c1', type: 'dp', number: '99-26', object: S.objB })
    S.Q2 = seed.contract({ id: '44444444-0000-4000-8000-0000000000c2', type: 'ds_extra', number: '1', object: S.objB, parent: S.Q1 })
    S.P5 = seed.contract({ id: '55555555-0000-4000-8000-0000000000e1', type: 'dp', number: '17-26', object: S.objA, counterparties: [S.cpA], request: null })
    S.D5 = seed.contract({ id: '66666666-0000-4000-8000-0000000000e2', type: 'ds_extra', number: '1', object: S.objA, counterparties: [S.cpA], parent: S.P5, request: S.R5 })

    // P6 (из заявки R6): пустой порядок сторон и приложений — как ноль, значение отдаётся как есть.
    S.P6 = seed.contract({ id: '77777777-0000-4000-8000-0000000000f1', type: 'dp', number: '18-26', object: S.objA, counterparties: [S.cpA, S.cpB, S.cpC],
      partyOrders: [1, null, -1], request: S.R6 })
    S.apW = seed.appendix({ contract: S.P6, id: db.uuid('app', 0x23), sortOrder: -1, name: 'Минус один' })
    S.apY = seed.appendix({ contract: S.P6, id: db.uuid('app', 0x20), sortOrder: 0, name: 'Ноль' })
    S.apX = seed.appendix({ contract: S.P6, id: db.uuid('app', 0x21), sortOrder: null, name: 'Пусто' })
    S.apZ = seed.appendix({ contract: S.P6, id: db.uuid('app', 0x22), sortOrder: 1, name: 'Один' })

    // Приложения D1: два уровня, ручной и автоматический номер, одинаковый sortOrder (порядок по id).
    S.A1 = seed.appendix({ contract: S.D1, id: db.uuid('app', 0x11), sortOrder: 2, name: 'Смета', number: '2', manual: true, approvedCounterparty: true, approvedObject: false })
    seed.appendix({ contract: S.D1, id: db.uuid('app', 0x12), sortOrder: 1, name: 'ПСДЦ', number: 'авто-номер из базы', manual: false })
    seed.appendix({ contract: S.D1, id: db.uuid('app', 0x10), sortOrder: 1, name: 'График', number: null, manual: false, notes: 'Примечание юриста' })
    seed.appendix({ contract: S.D1, id: db.uuid('app', 0x13), parent: S.A1, sortOrder: 1, name: 'Подпункт', number: '2.1', manual: true })

    // Файлы записей: несколько понятийных соглашений у P1, файл D3 (удалённая запись), файлы вне охвата.
    seed.file({ owner: S.P1, ownerType: 'contract', id: fid(0x401), name: 'Договор.docx', category: 'general', at: '2026-06-01T08:00:00Z', sha256: fakeSha('d') })
    seed.file({ owner: S.P1, ownerType: 'contract', id: fid(0x402), name: 'Понятийное 1.pdf', category: 'concept_agreement', at: '2026-06-01T09:00:00Z' })
    seed.file({ owner: S.P1, ownerType: 'contract', id: fid(0x403), name: 'Понятийное 2.pdf', category: 'concept_agreement', at: '2026-06-01T10:00:00Z' })
    seed.file({ owner: S.D1, ownerType: 'contract', id: fid(0x404), name: 'ДС 3.docx', category: 'general', at: '2026-12-10T07:15:02.004Z' })
    seed.file({ owner: S.D3, ownerType: 'contract', id: fid(0x405), name: 'ДС 5 удалено.docx', category: 'general' })
    seed.file({ owner: S.Q1, ownerType: 'contract', id: fid(0x4f1), name: 'Чужой договор.docx', category: 'general' })
    seed.file({ owner: S.tender, ownerType: 'tender', id: fid(0x4f2), name: 'Файл тендера.xlsx', category: 'general' })
    seed.file({ owner: db.id('req'), ownerType: 'doc_check_request', id: fid(0x4f3), name: 'Файл без заявки.docx', category: 'general' })
    S.draftId = fid(0x104)
    S.chatId = fid(0x103)
  })
  after(async () => { await db?.stop() })

  const requestPackage = (id) => data.requestPackage(id)
  const contractPackage = (id) => data.contractPackage(id)

  describe('пакет заявки: поля, нормализация, порядок', () => {
    it('заявка со всеми полями: каждое поле ТЗ, п. 4.3, на месте и с нужным значением', async () => {
      const pkg = await requestPackage(S.R1)
      const { hash, ...body } = pkg
      assert.match(hash, /^[0-9a-f]{64}$/)
      // Корпус R1, выписанный руками: файлы заявки (без черновика обсуждения) по разделам и файлы цепочки D1 → P1 (ДС D2 и D3 той же
      // семьи — вне цепочки). Порядок — раздел, запись, id; хеш — независимым createHash от канонической записи.
      const corpus = {
        schema: 1,
        files: [
          { section: 'chat', recordId: null, id: fid(0x103), name: 'Скриншот.png', size: 4821, sha256: null },
          { section: 'concept', recordId: null, id: fid(0x102), name: 'Понятийное соглашение.pdf', size: 4821, sha256: fakeSha('c') },
          { section: 'registry', recordId: S.D1, id: fid(0x404), name: 'ДС 3.docx', size: 4821, sha256: null },
          { section: 'registry', recordId: S.P1, id: fid(0x401), name: 'Договор.docx', size: 4821, sha256: fakeSha('d') },
          { section: 'registry', recordId: S.P1, id: fid(0x402), name: 'Понятийное 1.pdf', size: 4821, sha256: null },
          { section: 'registry', recordId: S.P1, id: fid(0x403), name: 'Понятийное 2.pdf', size: 4821, sha256: null },
          { section: 'uploads', recordId: null, id: fid(0x100), name: 'Ведомость.docx', size: 4822, sha256: null },
          { section: 'uploads', recordId: null, id: fid(0x101), name: 'Ведомость.docx', size: 4821, sha256: fakeSha('a') },
        ],
      }
      assert.ok(S.D1 < S.P1, 'условие теста: запись D1 раньше P1 по id')
      assert.equal(body.corpusHash, createHash('sha256').update(jcs(corpus), 'utf8').digest('hex'))
      assert.deepEqual(body, {
        schema: 1,
        corpusHash: body.corpusHash,
        request: {
          id: S.R1, number: 1051, type: 'ds', status: 'in_progress', priority: 'high', labels: ['срочно', 'ДС'], dueDate: '2026-12-20',
          docNumber: '3', docDate: '2026-12-10', notes: 'Сумма: 100 ₽ — примечание как есть', emailLink: 'https://mail.example.org/m/1',
          object: { id: S.objA, name: 'Тест: ЖК Северный', code: 'СЕВ' },
          counterparty: { id: S.cpA, name: 'ООО «Тест-Фасад»', inn: '7700000000' },
          tenderId: S.tender,
          author: { id: S.author, name: 'Сотрудник ОСП' },
          // Как на доске: только действующие юристы, порядок исполнителей, без повторов; инженер (не юрист) не показывается.
          assignees: [{ id: S.lawyer2, name: 'Юрист Второй' }, { id: S.lawyer1, name: 'Юрист Первый' }],
          manualAssignees: ['Иван Тестов'],
          psdcResponsible: { id: S.economist, name: 'Экономист Первый' },
          steps: [{ id: db.uuid('stp', 1), title: 'Сверить реквизиты', done: true }, { id: db.uuid('stp', 2), title: 'Подписать', done: false }],
          contractId: S.D1,
          createdAt: '2026-12-10T07:12:31.512Z', archivedAt: null, deletedAt: null,
        },
        files: [
          { id: fid(0x102), category: 'doc_check_concept_agreement', name: 'Понятийное соглашение.pdf', size: 4821, mime: 'application/pdf', sha256: fakeSha('c'),
            uploadedAt: '2026-12-10T07:10:00.000Z', uploadedBy: { id: null, name: 'Сотрудник ОСП' }, note: null, md: null },
          { id: fid(0x100), category: 'general', name: 'Ведомость.docx', size: 4822,
            mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', sha256: null,
            uploadedAt: '2026-12-10T07:15:02.004Z', uploadedBy: { id: null, name: 'Сотрудник ОСП' }, note: null, md: null },
          { id: fid(0x101), category: 'general', name: 'Ведомость.docx', size: 4821,
            mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', sha256: fakeSha('a'),
            uploadedAt: '2026-12-10T07:15:02.004Z', uploadedBy: { id: S.author, name: 'Сотрудник ОСП' }, note: 'Первая редакция', md: null },
          { id: fid(0x103), category: 'doc_check_chat', name: 'Скриншот.png', size: 4821, mime: 'image/png', sha256: null,
            uploadedAt: '2026-12-11T07:59:00.000Z', uploadedBy: { id: null, name: 'Сотрудник ОСП' }, note: null, md: null },
        ],
        messages: [
          { id: mid(0x200), at: '2026-12-11T08:00:00.000Z', author: { id: null, name: 'Прежний автор' }, text: 'Раньше по id', fileIds: [] },
          { id: mid(0x201), at: '2026-12-11T08:00:00.000Z', author: { id: S.lawyer1, name: 'Юрист Первый' }, text: 'Замечания во вложении', fileIds: [fid(0x103)] },
          { id: mid(0x202), at: '2026-12-12T09:00:00.777Z', author: { id: S.lawyer2, name: 'Юрист Второй' }, text: 'Позже, 0.777 с', fileIds: [] },
        ],
        history: [
          { id: hid(0x300), at: '2026-12-10T07:12:31.512Z', actor: { name: 'Сотрудник ОСП', role: 'lawyer' }, event: 'created', field: null, old: null, new: null, description: 'Заявка создана' },
          { id: hid(0x301), at: '2026-12-11T07:40:10.250Z', actor: { name: 'Юрист Второй', role: null }, event: 'field_updated', field: 'rate', old: 1, new: 1.5, description: null },
          { id: hid(0x302), at: '2026-12-11T07:40:10.250Z', actor: { name: 'Юрист ОСП', role: 'lawyer' }, event: 'status_changed', field: 'status', old: 'new', new: 'in_progress', description: 'Статус: Новые заявки → В работе' },
          { id: hid(0x303), at: '2026-12-11T09:00:00.000Z', actor: { name: 'Юрист ОСП', role: 'lawyer' }, event: 'file_attached', field: 'file', old: null,
            new: { id: fid(0x101), file_name: 'Ведомость.docx', category: 'general', size_bytes: 4821, sha256: null }, description: 'Загружаемые документы: Ведомость.docx' },
        ],
      })
    })

    it('заявка без объекта, контрагента, исполнителей, шагов и файлов: поля на месте, пустое — null и []', async () => {
      const { hash, ...body } = await requestPackage(S.R2)
      assert.match(hash, /^[0-9a-f]{64}$/)
      const { number, id, createdAt, ...rest } = body.request
      assert.equal(id, S.R2)
      assert.ok(Number.isInteger(number))
      assert.equal(createdAt, '2026-11-01T00:00:00.000Z')
      assert.deepEqual(rest, {
        type: 'dp', status: 'new', priority: null, labels: [], dueDate: null, docNumber: null, docDate: null, notes: null, emailLink: null,
        object: null, counterparty: null, tenderId: null, author: { id: null, name: 'Старый автор' }, assignees: [], manualAssignees: [],
        psdcResponsible: null, steps: [], contractId: null, archivedAt: null, deletedAt: null,
      })
      assert.deepEqual([body.files, body.messages, body.history], [[], [], []])
    })

    it('удалённая и архивная заявка в охвате; микросекунды отбрасываются, а не округляются; смещение приводится к UTC', async () => {
      const pkg = await requestPackage(S.R3)
      assert.equal(pkg.request.type, 'dp_conclusion')
      assert.equal(pkg.request.status, 'done')
      // 10:12:31.9996 +03:00 → 07:12:31.999Z (округление дало бы 07:12:32.000Z).
      assert.equal(pkg.request.createdAt, '2026-12-10T07:12:31.999Z')
      assert.equal(pkg.request.archivedAt, '2026-12-11T00:00:00.500Z')
      assert.equal(pkg.request.deletedAt, '2026-12-12T23:59:59.999Z')
      assert.deepEqual(pkg.request.author, { id: null, name: null })
      assert.deepEqual(pkg.request.object, { id: S.objB, name: 'Тест: объект без кода', code: null })
      assert.deepEqual(pkg.request.counterparty, { id: S.cpB, name: 'ООО Тест-Монтаж', inn: null })
    })

    it('исполнитель без ФИО: имя null, почта в ответ не попадает; инженер и подрядчик исполнителями не показываются', async () => {
      const id = seed.request({ type: 'ds', assignees: [S.lawyerNoName, S.engineer], psdcResponsible: S.lawyer1, createdByName: 'Автор' })
      const pkg = await requestPackage(id)
      assert.deepEqual(pkg.request.assignees, [{ id: S.lawyerNoName, name: null }])
      // Ответственный за ПСДЦ — только экономист: юрист в этом поле на доске не показывается.
      assert.equal(pkg.request.psdcResponsible, null)
      assert.ok(!JSON.stringify(pkg).includes('example.invalid'))
    })

    it('ID не UUID, несуществующая заявка и запись вместо заявки — null; ID в верхнем регистре принимается', async () => {
      assert.equal(await requestPackage('не-uuid'), null)
      assert.equal(await requestPackage(''), null)
      assert.equal(await requestPackage(undefined), null)
      assert.equal(await requestPackage(db.id('req')), null)
      assert.equal(await requestPackage(S.P1), null)
      assert.equal((await requestPackage(S.R1.toUpperCase())).request.id, S.R1)
    })
  })

  describe('низкоуровневый интерфейс над открытой транзакцией', () => {
    it('buildRequestPackage / buildContractPackage / buildIndex в чужой транзакции дают те же пакеты и хеши', async () => {
      const inTx = await sdb.read(null, async (tx) => ({
        request: await buildRequestPackage(tx, S.R1),
        contract: await buildContractPackage(tx, S.D1),
        missing: await buildRequestPackage(tx, db.id('req')),
        index: await buildIndex(tx),
      }), { repeatableRead: true })
      assert.deepEqual(inTx.request, await requestPackage(S.R1))
      assert.deepEqual(inTx.contract, await contractPackage(S.D1))
      assert.equal(inTx.missing, null)
      assert.equal(inTx.index.requests.find((r) => r.id === S.R1).hash, inTx.request.hash)
      assert.equal(inTx.index.contracts.find((c) => c.id === S.D1).hash, inTx.contract.hash)
    })
  })

  describe('пакет записи реестра: поля, семья, охват', () => {
    it('ДС на дополнительные работы D1 из заявки: поля ТЗ, п. 4.4, приложения и файлы', async () => {
      const { hash, ...body } = await contractPackage(S.D1)
      assert.match(hash, /^[0-9a-f]{64}$/)
      assert.deepEqual(body.contract, {
        id: S.D1, displayId: Number(db.sql(`select display_id from public.contracts where id = '${S.D1}'`)), type: 'ds_extra', status: 'in_work',
        number: '3', date: '2026-12-10', subject: 'Устройство навесного фасада', objectId: S.objA,
        counterparties: [{ id: S.cpA, name: 'ООО «Тест-Фасад»', inn: '7700000000' }],
        parentId: S.P1, rootId: S.P1, requestId: S.R1, tenderId: S.tender, acceptedDate: '2026-12-11', signedDate: null,
        createdAt: '2026-12-10T07:12:31.900Z', deletedAt: null,
      })
      // Порядок: sortOrder, затем id; номер — только заданный вручную.
      assert.deepEqual(body.appendices, [
        { id: db.uuid('app', 0x10), parentId: null, number: null, sortOrder: 1, name: 'График', approvedObject: true, approvedCounterparty: false, notes: 'Примечание юриста' },
        { id: db.uuid('app', 0x12), parentId: null, number: null, sortOrder: 1, name: 'ПСДЦ', approvedObject: true, approvedCounterparty: false, notes: null },
        { id: db.uuid('app', 0x13), parentId: S.A1, number: '2.1', sortOrder: 1, name: 'Подпункт', approvedObject: true, approvedCounterparty: false, notes: null },
        { id: S.A1, parentId: null, number: '2', sortOrder: 2, name: 'Смета', approvedObject: false, approvedCounterparty: true, notes: null },
      ])
      assert.deepEqual(body.files.map((f) => [f.id, f.name, f.category]), [[fid(0x404), 'ДС 3.docx', 'general']])
    })

    it('основной договор dp: rootId и parentId — null (значение базы, равное id записи, не отдаётся); стороны — по порядку', async () => {
      assert.equal(db.sql(`select root_contract_id = id from public.contracts where id = '${S.P1}'`), 't')
      const pkg = await contractPackage(S.P1)
      assert.equal(pkg.contract.type, 'dp')
      assert.equal(pkg.contract.parentId, null)
      assert.equal(pkg.contract.rootId, null)
      assert.equal(pkg.contract.requestId, null)
      assert.deepEqual(pkg.contract.counterparties.map((c) => c.id), [S.cpA, S.cpB])
      assert.equal(pkg.contract.signedDate, '2026-06-05')
      // Файлы записи — всех категорий, по времени загрузки; понятийных соглашений несколько.
      assert.deepEqual(pkg.files.map((f) => [f.name, f.category]),
        [['Договор.docx', 'general'], ['Понятийное 1.pdf', 'concept_agreement'], ['Понятийное 2.pdf', 'concept_agreement']])
      assert.equal(pkg.files[0].sha256, fakeSha('d'))
    })

    it('ds_vor в семье: родитель — не корень (цепочка), корень — основной договор; удалённая запись в охвате с deletedAt', async () => {
      const d2 = await contractPackage(S.D2)
      assert.equal(d2.contract.type, 'ds_vor')
      assert.equal(d2.contract.status, 'completed')
      assert.deepEqual([d2.contract.parentId, d2.contract.rootId, d2.contract.requestId], [S.P1, S.P1, null])
      assert.deepEqual(d2.contract.counterparties, [])
      const d3 = await contractPackage(S.D3)
      assert.equal(d3.contract.type, 'ds_vor')
      assert.deepEqual([d3.contract.parentId, d3.contract.rootId], [S.D2, S.P1])
      assert.equal(d3.contract.deletedAt, '2026-12-13T00:00:00.000Z')
      assert.deepEqual(d3.files.map((f) => f.name), ['ДС 5 удалено.docx'])
    })

    it('семья: основной договор, созданный из заявки, и его ДС без заявки — в охвате; сторона без строк — основной контрагент', async () => {
      const p4 = await contractPackage(S.P4)
      assert.equal(p4.contract.requestId, S.R4)
      assert.deepEqual(p4.contract.counterparties, [{ id: S.cpB, name: 'ООО Тест-Монтаж', inn: null }])
      const d4 = await contractPackage(S.D4)
      assert.deepEqual([d4.contract.type, d4.contract.parentId, d4.contract.rootId, d4.contract.requestId], ['ds_vor', S.P4, S.P4, null])
      assert.equal((await requestPackage(S.R4)).request.contractId, S.P4)
    })

    it('запись вне семьи заявок — вне охвата: пакет null, в индексе нет', async () => {
      for (const id of [S.Q1, S.Q2]) assert.equal(await contractPackage(id), null)
      const { body } = await data.index()
      assert.ok(!body.contracts.some((c) => [S.Q1, S.Q2].includes(c.id)))
      assert.equal(await contractPackage('не-uuid'), null)
      assert.equal(await contractPackage(db.id('ctr')), null)
      assert.equal(await contractPackage(S.R1), null)
    })
  })

  describe('индекс', () => {
    it('все заявки по number и все записи семей по displayId; порядок не зависит от id', async () => {
      const { body } = await data.index()
      const byNumber = db.sql(`select id from public.doc_check_requests order by request_number`).split('\n')
      assert.deepEqual(body.requests.map((r) => r.id), byNumber)
      assert.ok(body.requests.length >= 5)
      const inScope = [S.P1, S.D1, S.D2, S.D3, S.P4, S.D4, S.P5, S.D5, S.P6]
      const byDisplay = db.sql(`select id from public.contracts where id in (${inScope.map((id) => `'${id}'`).join(',')}) order by display_id`).split('\n')
      assert.deepEqual(body.contracts.map((c) => c.id), byDisplay)
      assert.deepEqual(body.contracts.map((c) => c.displayId), body.contracts.map((c) => c.displayId).slice().sort((a, b) => a - b))
      assert.deepEqual(Object.keys(body).sort(), ['contracts', 'requests', 'schema'])
    })

    it('хеш каждого элемента индекса равен полю hash пакета; hash пакета — stateHash от перечитанного JSON', async () => {
      const { body, etag } = await data.index()
      for (const item of body.requests) {
        const pkg = await requestPackage(item.id)
        assert.equal(item.hash, pkg.hash, `заявка ${item.number}`)
        assert.equal(item.corpusHash, pkg.corpusHash, `корпус заявки ${item.number}`)
        assert.equal(item.number, pkg.request.number)
        const { hash, ...rest } = reread(pkg)
        assert.equal(stateHash(rest), hash)
        assert.equal(stateHash(reread(pkg)), hash)
      }
      for (const item of body.contracts) {
        const pkg = await contractPackage(item.id)
        assert.equal(item.hash, pkg.hash, `запись ${item.displayId}`)
        assert.equal(item.displayId, pkg.contract.displayId)
        assert.equal(stateHash(reread(pkg)), pkg.hash)
      }
      assert.equal(etag, etagOf(reread(body)))
      assert.match(etag, /^"[0-9a-f]{64}"$/)
    })

    it('одно и то же состояние даёт один и тот же JSON и ETag; пакет заявки повторяется байт в байт', async () => {
      const first = await data.index()
      const second = await data.index()
      assert.equal(JSON.stringify(first.body), JSON.stringify(second.body))
      assert.equal(first.etag, second.etag)
      assert.equal(JSON.stringify(await requestPackage(S.R1)), JSON.stringify(await requestPackage(S.R1)))
      assert.equal(JSON.stringify(await contractPackage(S.D1)), JSON.stringify(await contractPackage(S.D1)))
    })
  })

  describe('список разрешённых полей', () => {
    it('ключи каждого пакета заявки, пакета записи и индекса совпадают с перечнем ТЗ, п. 4.2–4.5, рекурсивно', async () => {
      const { body } = await data.index()
      checkShape(body, INDEX, 'индекс')
      for (const item of body.requests) checkShape(await requestPackage(item.id), REQUEST_PACKAGE, `заявка ${item.number}`)
      for (const item of body.contracts) checkShape(await contractPackage(item.id), CONTRACT_PACKAGE, `запись ${item.displayId}`)
      assert.ok(body.requests.length > 0 && body.contracts.length > 0)
    })

    // docs/doc-review-api.v1.yaml описывает те же пакеты: настоящие ответы базы проходят проверку по схемам документа (типы, форматы,
    // допустимые null, значения закрытых словарей), а значения открытых словарей — из перечней документа.
    it('настоящие индекс и пакеты проходят проверку по схемам OpenAPI; значения статусов, категорий, событий и ролей — из словарей документа', async () => {
      const { default: yaml } = await import('js-yaml')
      const { checkSchema } = await import('./lib/openapi-check.mjs')
      const { components } = yaml.load(fs.readFileSync(path.resolve(path.dirname(SOURCE), '..', '..', '..', '..', 'docs', 'doc-review-api.v1.yaml'), 'utf8'))
      const dict = (name) => new Set(components.schemas[name]['x-dictionary'].map((e) => e.value))
      const { body } = await data.index()
      assert.deepEqual(checkSchema({ $ref: '#/components/schemas/Index' }, reread(body), components), [])
      const seen = { status: new Set(), category: new Set(), event: new Set(), role: new Set() }
      for (const item of body.requests) {
        const pkg = reread(await requestPackage(item.id))
        assert.deepEqual(checkSchema({ $ref: '#/components/schemas/RequestPackage' }, pkg, components), [], `заявка ${item.number}`)
        for (const f of pkg.files) seen.category.add(f.category)
        for (const e of pkg.history) { seen.event.add(e.event); if (e.actor.role) seen.role.add(e.actor.role) }
      }
      for (const item of body.contracts) {
        const pkg = reread(await contractPackage(item.id))
        assert.deepEqual(checkSchema({ $ref: '#/components/schemas/ContractPackage' }, pkg, components), [], `запись ${item.displayId}`)
        seen.status.add(pkg.contract.status)
        for (const f of pkg.files) seen.category.add(f.category)
      }
      for (const [name, schema] of [['status', 'ContractStatus'], ['category', 'FileCategory'], ['event', 'HistoryEvent'], ['role', 'ActorRole']]) {
        assert.ok(seen[name].size > 0, `в данных теста нет значений ${name}`)
        for (const value of seen[name]) assert.ok(dict(schema).has(value), `${schema}: значения «${value}» нет в словаре документа`)
      }
    })

    it('сама проверка ловит лишнее и недостающее поле, неверный формат времени и UUID', () => {
      const good = { schema: 1, requests: [], contracts: [] }
      checkShape(good, INDEX)
      assert.throws(() => checkShape({ ...good, extra: 1 }, INDEX), /набор полей/)
      assert.throws(() => checkShape({ schema: 1, requests: [] }, INDEX), /набор полей/)
      assert.throws(() => checkShape({ ...good, requests: [{ id: 'X', number: 1, hash: 'a'.repeat(64), corpusHash: 'b'.repeat(64) }] }, INDEX), /недопустимое значение/)
      assert.throws(() => checkShape({ ...good, requests: [{ id: db.id('req'), number: 1, hash: 'a'.repeat(64), corpusHash: 'b'.repeat(64), amount: 5 }] }, INDEX), /набор полей/)
      assert.throws(() => checkShape({ ...good, requests: [{ id: db.id('req'), number: 1, hash: 'a'.repeat(64) }] }, INDEX), /набор полей/)
      assert.throws(() => checkShape('2026-12-10T07:12:31Z', TIME), /недопустимое значение/)
      assert.throws(() => checkShape('2026-12-10T07:12:31.5Z', TIME), /недопустимое значение/)
      checkShape('2026-12-10T07:12:31.500Z', TIME)
    })

    it('в базе у записей есть суммы, НДС, телефоны, почта и комментарии, а в пакетах заявок и записей — ни значений, ни имён этих полей', async () => {
      const row = db.sql(`select contract_amount || '|' || vat_rate || '|' || phone || '|' || email from public.contracts where id = '${S.D1}'`)
      assert.equal(row, '1234567.89|20.00|+7 000 000-00-00|contract@example.invalid')
      const { body } = await data.index()
      const text = []
      for (const item of body.requests) text.push(JSON.stringify(await requestPackage(item.id)))
      for (const item of body.contracts) text.push(JSON.stringify(await contractPackage(item.id)))
      const all = text.join('\n')
      for (const secret of ['1234567', '111.11', 'contract@example.invalid', '+7 000 000-00-00', 'Директоров', 'Тест: БСМ', 'Тест: комментарий с суммой',
        'example.invalid', 'не-для-выдачи']) {
        assert.ok(!all.includes(secret), `в ответе есть «${secret}»`)
      }
      // sortOrder есть только у приложений договора (ТЗ, п. 4.4); поля порядка карточки на доске у заявки нет.
      for (const item of body.requests) assert.ok(!('sortOrder' in (await requestPackage(item.id)).request))
    })

    it('в исходном тексте модуля нет «select *» и «таблица.*»: поля перечислены явно', () => {
      const code = fs.readFileSync(SOURCE, 'utf8').replace(/\/\/.*$/gm, '')
      assert.ok(!/select\s+\*/i.test(code))
      assert.ok(!/\b[a-z_]+\.\*/i.test(code))
      assert.ok(!/to_jsonb\(\s*[a-z]+\s*\)/i.test(code))
    })
  })

  describe('имена людей без почты', () => {
    // event — запись истории, внутри которой идёт обход (её поле field решает, имя это или свободный текст).
    const walk = (value, path, parent, found, event = null) => {
      if (typeof value === 'string') { if (value.includes('@')) found.push({ path, parent, event }); return found }
      if (Array.isArray(value)) value.forEach((item, i) => walk(item, `${path}[${i}]`, value, found, event))
      else if (value && typeof value === 'object') {
        const here = 'event' in value && 'old' in value && 'new' in value ? value : event
        for (const [k, v] of Object.entries(value)) walk(v, `${path}.${k}`, value, found, here)
      }
      return found
    }
    // Свободный текст — как есть (ТЗ, принцип 6): примечание, текст сообщения, описание и значения old/new истории, кроме имён людей
    // (поля created_by_name и manual_assignees — имена без почты). Правило то же, что в historyValue модуля.
    const NAME_FIELDS = ['created_by_name', 'manual_assignees']
    const isFreeText = ({ path, event }) => /\.(notes|text|description)$/.test(path)
      || (event !== null && /\.(old|new)(\[\d+\])*$/.test(path) && !NAME_FIELDS.includes(event.field))

    it('plainName: значение со знаком «@» — null, прочее без изменений', () => {
      assert.equal(plainName('x@example.invalid'), null)
      assert.equal(plainName('Юрист Первый'), 'Юрист Первый')
      assert.equal(plainName(null), null)
      assert.equal(plainName(undefined), null)
      assert.equal(plainName(''), '')
    })

    it('сотрудник без ФИО пишет сообщение и меняет заявку сам: база подписывает его почтой, в пакете — null', async () => {
      await asEmployee(async (tx) => {
        await tx.query(`insert into public.doc_check_request_comments (request_id, body) values ($1, $2)`, [S.R6, 'Сообщение сотрудника без ФИО'])
        await tx.query(`update public.doc_check_requests set status = 'edo' where id = $1`, [S.R6])
      })
      // Условие теста: настоящие триггеры действительно записали почту в поля имён.
      assert.equal(db.sql(`select author_name || '|' || author_user_id from public.doc_check_request_comments where body = 'Сообщение сотрудника без ФИО'`), `noname@example.invalid|${S.lawyerNoName}`)
      assert.equal(db.sql(`select changed_by_name from public.doc_check_request_audit_log where request_id = '${S.R6}' and event_type = 'status_changed'`), 'noname@example.invalid')
      const pkg = await requestPackage(S.R6)
      const message = pkg.messages.find((m) => m.text === 'Сообщение сотрудника без ФИО')
      assert.deepEqual(message.author, { id: S.lawyerNoName, name: null })
      assert.equal(pkg.history.find((e) => e.event === 'status_changed').actor.name, null)
    })

    it('каждое поле имени: автор заявки, автор сообщения, актор истории, загрузивший файл, исполнитель, ответственный за ПСДЦ', async () => {
      const pkg = await requestPackage(S.R6)
      assert.deepEqual(pkg.request.author, { id: S.author, name: null })
      assert.deepEqual(pkg.messages.find((m) => m.id === mid(0x501)).author, { id: S.lawyerNoName, name: null })
      assert.equal(pkg.history.find((e) => e.id === hid(0x501)).actor.name, null)
      assert.deepEqual(pkg.files.find((f) => f.id === fid(0x501)).uploadedBy, { id: null, name: null })
      assert.deepEqual(pkg.request.assignees, [{ id: S.lawyerEmailName, name: null }, { id: S.lawyer1, name: 'Юрист Первый' }])
      assert.deepEqual(pkg.request.psdcResponsible, { id: S.economistEmailName, name: null })
      // История по полю created_by_name: имя в old/new — без почты, остальное значение как есть.
      const renamed = pkg.history.filter((e) => e.field === 'created_by_name')
      assert.deepEqual(renamed.map((e) => [e.id, e.old, e.new]), [[hid(0x501), null, 'Сотрудник ОСП'], [hid(0x502), 'Сотрудник ОСП', null]])
    })

    // manualAssignees — имена, внесённые текстом, а не свободный текст: адрес почты, внесённый в список вместо имени, не выдаётся
    // (ТЗ, принцип 6 и п. 4). Элемент со знаком «@» в список не попадает; остальные — как записаны и в прежнем порядке.
    it('manualAssignees: элементы со знаком «@» в список не попадают, остальные — как записаны; пусто и без «@» — без изменений', async () => {
      assert.equal(db.sql(`select manual_assignees::text from public.doc_check_requests where id = '${S.R6}'`),
        '{"Иван Тестов",ivan@example.invalid,"Пётр (p.petrov@example.invalid)",@анна,"Анна Тестова"}', 'условие теста: в базе записаны и имена, и адреса')
      const pkg = await requestPackage(S.R6)
      assert.deepEqual(pkg.request.manualAssignees, ['Иван Тестов', 'Анна Тестова'])
      assert.ok(!JSON.stringify(pkg.request.manualAssignees).includes('@'))
      assert.deepEqual((await requestPackage(S.R1)).request.manualAssignees, ['Иван Тестов'], 'имя без «@» — как записано')
      assert.deepEqual((await requestPackage(S.R2)).request.manualAssignees, [], 'пусто — []')
      // История поля manual_assignees: то же правило для массивов old/new; прочие поля с массивами (метки) — как записаны.
      const events = Object.fromEntries(pkg.history.filter((e) => [hid(0x505), hid(0x506), hid(0x507)].includes(e.id)).map((e) => [e.id, e]))
      assert.deepEqual([events[hid(0x505)].old, events[hid(0x505)].new], [['Иван Тестов'], ['Иван Тестов', 'Анна Тестова']])
      assert.deepEqual([events[hid(0x506)].old, events[hid(0x506)].new], [[], []], 'остался пустой список, а не null')
      assert.deepEqual([events[hid(0x507)].old, events[hid(0x507)].new], [['срочно'], ['срочно', 'пишите а@б']], 'метки — свободный текст')
      assert.equal(events[hid(0x505)].field, 'manual_assignees')
      assert.match(db.sql(`select new_value::text from public.doc_check_request_audit_log where id = '${hid(0x505)}'`), /ivan@example\.invalid/, 'в базе адрес записан')
      // Хеш считается по выдаваемому списку: запись адреса в список исполнителей хеш не меняет, а запись имени — меняет.
      const before = pkg.hash
      db.seed.updateRequest(S.R6, { manualAssignees: ['Иван Тестов', 'ivan@example.invalid', 'другой@example.invalid', 'Пётр (p.petrov@example.invalid)', '@анна', 'Анна Тестова'] })
      assert.equal((await requestPackage(S.R6)).hash, before, 'ещё один адрес — выдаваемый список прежний')
      db.seed.updateRequest(S.R6, { manualAssignees: ['Иван Тестов', 'Анна Тестова', 'Новый Человек'] })
      assert.notEqual((await requestPackage(S.R6)).hash, before)
      db.seed.updateRequest(S.R6, { manualAssignees: ['Иван Тестов', 'ivan@example.invalid', 'Пётр (p.petrov@example.invalid)', '@анна', 'Анна Тестова'] })
      assert.equal((await requestPackage(S.R6)).hash, before)
    })

    it('свободный текст отдаётся как есть: примечание, текст сообщения, описание и old/new истории по другим полям', async () => {
      const pkg = await requestPackage(S.R6)
      assert.equal(pkg.request.notes, 'Пишите на help@example.org — свободный текст как есть')
      assert.equal(pkg.messages.find((m) => m.id === mid(0x501)).text, 'Пишите на help@example.org')
      assert.equal(pkg.history.find((e) => e.id === hid(0x502)).description, 'Связь: help@example.org')
      const notes = pkg.history.find((e) => e.id === hid(0x503))
      assert.deepEqual([notes.old, notes.new], ['Старый help@example.org', 'Пишите на help@example.org'])
    })

    it('в JSON всех пакетов нет «@» вне свободного текста; в индексе нет вовсе', async () => {
      const { body } = await data.index()
      assert.equal(JSON.stringify(body).includes('@'), false)
      const free = []
      for (const item of body.requests) {
        for (const hit of walk(await requestPackage(item.id), `request#${item.number}`, null, [])) {
          assert.ok(isFreeText(hit), `почта вне свободного текста: ${hit.path}`)
          free.push(hit.path)
        }
      }
      for (const item of body.contracts) {
        assert.deepEqual(walk(await contractPackage(item.id), `contract#${item.displayId}`, null, []), [])
      }
      // Проверка не пуста: свободный текст с «@» в пакете действительно есть.
      assert.ok(free.some((p) => p.endsWith('.notes')) && free.some((p) => p.endsWith('.text')) && free.some((p) => p.endsWith('.description')))
      assert.ok(free.some((p) => /\.old$/.test(p)) && free.some((p) => /\.new$/.test(p)))
    })
  })

  describe('пустые значения и порядок', () => {
    it('размер файла без значения в базе — size null; выдача файла тоже', async () => {
      assert.equal(db.sql(`select size_bytes is null from public.s3_documents where id = '${fid(0x501)}'`), 't')
      const pkg = await requestPackage(S.R6)
      const file = pkg.files.find((f) => f.id === fid(0x501))
      assert.equal(file.size, null)
      assert.equal(file.name, 'Без размера.docx')
      assert.equal((await data.fileForDownload(fid(0x501))).size, null)
    })

    it('пустой sortOrder приложения и пустой порядок стороны — как ноль при сортировке, в ответе null', async () => {
      const pkg = await contractPackage(S.P6)
      // -1, затем ноль и «пусто» (оба как 0 — по id), затем 1.
      assert.deepEqual(pkg.appendices.map((a) => [a.id, a.sortOrder]), [[S.apW, -1], [S.apY, 0], [S.apX, null], [S.apZ, 1]])
      // Стороны: -1, пусто (как 0), 1.
      assert.deepEqual(pkg.contract.counterparties.map((c) => c.id), [S.cpC, S.cpB, S.cpA])
      checkShape(pkg, CONTRACT_PACKAGE, 'P6')
    })
  })

  describe('что меняет и не меняет хеш', () => {
    // Правка — от имени сотрудника (asEmployee) с настоящими триггерами базы: история заявки пишется только от вошедшего.
    // Прежний тест правил служебной операцией, где триггер истории молчит, и не мог упасть.
    it('перестановка в колонке и смена цвета сотрудником хеш заявки не меняют, хотя база пишет цвет в историю', async () => {
      const before = await requestPackage(S.R5)
      const colorRows = historyRows(S.R5, 'color')
      // Как DocCheckRequestsPage: update { status, sort_order } — статус прежний (карточка осталась в колонке).
      await asEmployee((tx) => tx.query(`update public.doc_check_requests set status = status, sort_order = 99 where id = $1`, [S.R5]))
      assert.equal((await requestPackage(S.R5)).hash, before.hash, 'перестановка в колонке')
      await asEmployee((tx) => tx.query(`update public.doc_check_requests set color = 'green' where id = $1`, [S.R5]))
      // Условие теста: база действительно записала смену цвета в историю заявки — иначе проверка пуста.
      assert.equal(historyRows(S.R5, 'color'), colorRows + 1)
      const after = await requestPackage(S.R5)
      assert.equal(after.hash, before.hash, 'смена цвета')
      assert.ok(after.history.every((e) => e.field !== 'color'), 'записи истории по цвету в пакет не входят')
      assert.equal(db.sql(`select sort_order || '|' || color from public.doc_check_requests where id = '${S.R5}'`), '99|green')
    })

    it('смена статуса (перенос в другую колонку) — изменение карточки: хеш меняется, запись истории в пакете', async () => {
      const before = await requestPackage(S.R5)
      await asEmployee((tx) => tx.query(`update public.doc_check_requests set status = 'edo', sort_order = 5 where id = $1`, [S.R5]))
      const after = await requestPackage(S.R5)
      assert.notEqual(after.hash, before.hash)
      assert.equal(after.request.status, 'edo')
      const moved = after.history.filter((e) => e.event === 'status_changed')
      assert.equal(moved.length, 1)
      assert.deepEqual([moved[0].old, moved[0].new], ['in_progress', 'edo'])
      // Имя сотрудника без ФИО база записала почтой — в пакете null.
      assert.equal(db.sql(`select changed_by_name from public.doc_check_request_audit_log where request_id = '${S.R5}' and event_type = 'status_changed'`), 'noname@example.invalid')
      assert.equal(moved[0].actor.name, null)
    })

    it('новое сообщение, переименование файла, появление sha256 и смена имени исполнителя хеш меняют', async () => {
      let pkg = await requestPackage(S.R5)
      let last = pkg.hash
      const changed = async (what) => {
        pkg = await requestPackage(S.R5)
        assert.notEqual(pkg.hash, last, what)
        last = pkg.hash
      }
      seed.message({ request: S.R5, at: '2026-12-11T09:00:00Z', authorName: 'Юрист Третий', body: 'Ещё одно сообщение' })
      await changed('новое сообщение')
      assert.equal(pkg.messages.length, 2)
      seed.renameFile(S.R5file, 'После переименования.docx')
      await changed('переименование файла')
      assert.equal(pkg.files[0].name, 'После переименования.docx')
      seed.setSha256(S.R5file, fakeSha('e'))
      await changed('появление sha256')
      assert.equal(pkg.files[0].sha256, fakeSha('e'))
      db.sql(`update public.user_roles set full_name = 'Юрист Третий (новое имя)' where user_id = '${S.lawyer3}'`)
      await changed('смена имени исполнителя')
      assert.equal(pkg.request.assignees[0].name, 'Юрист Третий (новое имя)')
      seed.history({ request: S.R5, at: '2026-12-11T10:00:00Z', event: 'field_updated', field: 'notes', old: null, next: 'новое примечание', description: null })
      await changed('новая запись истории')
      seed.updateRequest(S.R5, { notes: 'примечание карточки' })
      await changed('поле карточки')
      seed.updateRequest(S.R5, { status: 'done' })
      await changed('статус')
    })

    it('связь с реестром меняет хеш заявки и записи; файл записи и приложение меняют хеш записи', async () => {
      const requestBefore = (await requestPackage(S.R5)).hash
      const contractBefore = (await contractPackage(S.D5)).hash
      seed.setContract(S.D5, { status: 'completed' })
      assert.notEqual((await contractPackage(S.D5)).hash, contractBefore)
      assert.equal((await requestPackage(S.R5)).hash, requestBefore)
      seed.setContract(S.D5, { request: null })
      assert.equal((await requestPackage(S.R5)).request.contractId, null)
      assert.notEqual((await requestPackage(S.R5)).hash, requestBefore)
      // Связь снята: в семье P5 больше нет записи, созданной из заявки, — вся семья вне охвата.
      assert.equal(await contractPackage(S.D5), null)
      assert.equal(await contractPackage(S.P5), null)
      seed.setContract(S.D5, { request: S.R5 })
      assert.equal((await requestPackage(S.R5)).hash, requestBefore)
      const withFile = (await contractPackage(S.P5)).hash
      seed.file({ owner: S.P5, ownerType: 'contract', name: 'Новый файл.pdf' })
      assert.notEqual((await contractPackage(S.P5)).hash, withFile)
    })
  })

  describe('корпус документов заявки (corpusHash)', () => {
    // Пересчёт «как на ПК»: пакеты всех записей индекса, цепочка — по contract.parentId от request.contractId.
    const asOnPc = async () => {
      const { body } = await data.index()
      const contracts = new Map()
      for (const item of body.contracts) contracts.set(item.id, await contractPackage(item.id))
      return { body, contractOf: (id) => contracts.get(id) }
    }

    it('у каждой заявки corpusHash индекса = corpusHash пакета = пересчёт из пакета заявки и пакетов записей реестра', async () => {
      const { body, contractOf } = await asOnPc()
      assert.ok(body.requests.length >= 6)
      let withChain = 0
      for (const item of body.requests) {
        const pkg = await requestPackage(item.id)
        assert.equal(item.corpusHash, pkg.corpusHash, `заявка ${item.number}`)
        const corpus = corpusFromPackages(reread(pkg), contractOf)
        assert.equal(corpusHashOf(corpus), pkg.corpusHash, `заявка ${item.number}: пересчёт как на ПК`)
        if (corpus.files.some((f) => f.section === 'registry')) withChain += 1
      }
      assert.ok(withChain >= 1, 'условие теста: у заявки есть файлы записей цепочки')
      // Без записи реестра и без файлов — корпус пустой, но хеш есть и одинаков у всех таких заявок.
      const empty = createHash('sha256').update('{"files":[],"schema":1}', 'utf8').digest('hex')
      assert.equal((await requestPackage(S.R2)).corpusHash, empty)
    })

    it('что меняет и что не меняет corpusHash; hash заявки — от файла записи цепочки, но не от файла ДС вне цепочки', async () => {
      // Своя семья: P7 (основной договор) ← D7 (ДС из заявки R7) ← D7c (ДС к ДС, ниже по цепочке); D7b — соседняя ДС к P7.
      const R7 = seed.request({ type: 'ds', status: 'in_progress', object: S.objA, counterparty: S.cpA })
      const P7 = seed.contract({ type: 'dp', number: '70-26', object: S.objA, counterparties: [S.cpA] })
      // ДС завершены: в одной ветке база допускает только одно незавершённое изменение (contracts_hierarchy_guard).
      const D7 = seed.contract({ type: 'ds_extra', number: '1', status: 'completed', object: S.objA, parent: P7, request: R7 })
      const D7b = seed.contract({ type: 'ds_vor', number: '2', status: 'completed', object: S.objA, parent: P7 })
      const D7c = seed.contract({ type: 'ds_vor', number: '3', status: 'completed', object: S.objA, parent: D7 })
      const upload = seed.file({ owner: R7, name: 'Документ заявки.docx', category: 'general' })
      seed.file({ owner: P7, ownerType: 'contract', name: 'Договор 70.pdf' })

      let pkg = await requestPackage(R7)
      let corpus = pkg.corpusHash
      let hash = pkg.hash
      const check = async (what, { corpusChanges, hashChanges = corpusChanges }) => {
        pkg = await requestPackage(R7)
        const index = (await data.index()).body.requests.find((r) => r.id === R7)
        assert.equal(index.corpusHash, pkg.corpusHash, `${what}: индекс и пакет`)
        if (corpusChanges) assert.notEqual(pkg.corpusHash, corpus, `${what}: corpusHash должен смениться`)
        else assert.equal(pkg.corpusHash, corpus, `${what}: corpusHash не должен смениться`)
        if (hashChanges) assert.notEqual(pkg.hash, hash, `${what}: hash должен смениться`)
        else assert.equal(pkg.hash, hash, `${what}: hash не должен смениться`)
        corpus = pkg.corpusHash
        hash = pkg.hash
      }

      // Не меняют корпус.
      seed.updateRequest(R7, { notes: 'правка карточки' })
      await check('поле карточки', { corpusChanges: false, hashChanges: true })
      seed.message({ request: R7, at: '2026-12-11T08:00:00Z', authorName: 'Юрист', body: 'Сообщение без вложений' })
      await check('сообщение без вложений', { corpusChanges: false, hashChanges: true })
      db.sql(`update public.s3_documents set notes = 'описание файла' where id = '${upload}'`)
      await check('описание файла', { corpusChanges: false, hashChanges: true })
      db.sql(`update public.s3_documents set doc_category = 'other' where id = '${upload}'`)
      await check('смена категории внутри «прочих»', { corpusChanges: false, hashChanges: true })
      db.sql(`update public.doc_check_requests set object_id = '${S.objB}' where id = '${R7}'`)
      await check('переезд папки заявки (объект)', { corpusChanges: false, hashChanges: true })
      seed.setContract(P7, { number: '70-26/1' })
      await check('реквизиты записи реестра', { corpusChanges: false, hashChanges: false })
      seed.file({ owner: D7b, ownerType: 'contract', name: 'Соседняя ДС.pdf' })
      await check('файл ДС той же семьи вне цепочки', { corpusChanges: false, hashChanges: false })
      seed.file({ owner: D7c, ownerType: 'contract', name: 'ДС ниже по цепочке.pdf' })
      await check('файл ДС ниже записи заявки', { corpusChanges: false, hashChanges: false })
      const draft = seed.file({ owner: R7, name: 'черновик.png', category: 'doc_check_chat', mime: 'image/png' })
      await check('черновик обсуждения', { corpusChanges: false, hashChanges: false })

      // Меняют корпус (а с ним и hash пакета заявки).
      seed.message({ request: R7, at: '2026-12-12T08:00:00Z', authorName: 'Юрист', body: 'С вложением', files: [draft] })
      await check('черновик опубликован вложением сообщения', { corpusChanges: true })
      const second = seed.file({ owner: R7, name: 'Второй.docx', category: 'general' })
      await check('новый файл заявки', { corpusChanges: true })
      seed.renameFile(second, 'Второй (новое имя).docx')
      await check('переименование', { corpusChanges: true })
      db.sql(`update public.s3_documents set doc_category = 'doc_check_concept_agreement' where id = '${second}'`)
      await check('перенос в «Понятийное соглашение»', { corpusChanges: true })
      seed.setSha256(second, fakeSha('f'))
      await check('появление sha256 (Р8)', { corpusChanges: true })
      db.sql(`update public.s3_documents set size_bytes = 9999 where id = '${second}'`)
      await check('смена размера', { corpusChanges: true })
      const chainFile = seed.file({ owner: P7, ownerType: 'contract', name: 'Новый файл договора.pdf' })
      await check('новый файл записи цепочки (основной договор)', { corpusChanges: true })
      seed.file({ owner: D7, ownerType: 'contract', name: 'Файл ДС заявки.pdf' })
      await check('новый файл записи заявки', { corpusChanges: true })
      db.sql(`delete from public.s3_documents where id = '${chainFile}'`)
      await check('удалён файл записи цепочки', { corpusChanges: true })
      db.sql(`delete from public.s3_documents where id = '${second}'`)
      await check('удалён файл заявки', { corpusChanges: true })
      // Без родителя ДС база не сохранит (contracts_hierarchy_guard): связь снята в обход триггеров, как у испорченных данных.
      db.sql(`alter table public.contracts disable trigger user; update public.contracts set parent_contract_id = null, root_contract_id = null where id = '${D7}';
        alter table public.contracts enable trigger user`)
      await check('цепочка оборвана (у записи заявки нет родителя)', { corpusChanges: true })
      db.sql(`alter table public.contracts disable trigger user; update public.contracts set doc_check_request_id = null where id = '${D7}';
        alter table public.contracts enable trigger user`)
      await check('у заявки больше нет записи реестра', { corpusChanges: true })
      assert.equal(pkg.request.contractId, null)
    })

    it('пакет заявки: ровно два новых запроса (цепочка и её файлы) в том же снимке; индекс — без новых запросов', async () => {
      const texts = []
      await sdb.read(null, (tx) => buildRequestPackage({ query: (text, values) => { texts.push(text); return tx.query(text, values) } }, S.R1), { repeatableRead: true })
      assert.equal(texts.filter((t) => /WITH RECURSIVE chain/.test(t)).length, 1)
      assert.equal(texts.filter((t) => /s\.owner_id = ANY\(\$1::uuid\[\]\)/.test(t)).length, 1)
      // Было 7: jit, заявки, сотрудники, шаги, сообщения, история, файлы; с корпусом — 9; .md — ещё один (есть ли таблица; в этом стенде её нет,
      // с таблицей добавляется чтение её строк — tests/osp-api/doc-check-md.test.mjs).
      assert.equal(texts.length, 10, texts.join('\n---\n'))
      const index = []
      await sdb.read(null, (tx) => buildIndex({ query: (text, values) => { index.push(text); return tx.query(text, values) } }), { repeatableRead: true })
      assert.ok(index.every((t) => !/WITH RECURSIVE/.test(t)), 'индекс не читает цепочки отдельными запросами')
      // Нет заявки — запросов цепочки нет.
      const none = []
      await sdb.read(null, (tx) => buildRequestPackage({ query: (text, values) => { none.push(text); return tx.query(text, values) } }, db.uuid('req', 0xdead)), { repeatableRead: true })
      assert.ok(none.every((t) => !/WITH RECURSIVE chain/.test(t)))
    })

    it('цепочка в базе: петля, запись вне охвата и предел 64 — как у индекса', async () => {
      // Петля: P8 ← D8 (из заявки R8) и P8.parent = D8 (связь задана в обход триггеров базы: так данные могли испортиться).
      const R8 = seed.request({ type: 'ds' })
      const P8 = seed.contract({ type: 'dp', number: '80-26' })
      const D8 = seed.contract({ type: 'ds_extra', number: '1', status: 'completed', parent: P8, request: R8 })
      seed.file({ owner: P8, ownerType: 'contract', name: 'Петля P8.pdf' })
      seed.file({ owner: D8, ownerType: 'contract', name: 'Петля D8.pdf' })
      db.sql(`alter table public.contracts disable trigger user; update public.contracts set parent_contract_id = '${D8}', root_contract_id = '${P8}' where id = '${P8}'; alter table public.contracts enable trigger user`)
      const pkg8 = await requestPackage(R8)
      const item8 = (await data.index()).body.requests.find((r) => r.id === R8)
      assert.equal(item8.corpusHash, pkg8.corpusHash, 'петля: индекс и пакет совпадают')
      assert.equal(pkg8.corpusHash, corpusHashOf({ schema: 1, files: [
        ...pkg8.files.map(() => assert.fail('у R8 нет своих файлов')),
        ...[[D8, (await contractPackage(D8)).files], [P8, (await contractPackage(P8)).files]]
          .flatMap(([recordId, files]) => files.map((f) => ({ section: 'registry', recordId, id: f.id, name: f.name, size: f.size, sha256: f.sha256 })))
          .sort((a, b) => (a.recordId < b.recordId ? -1 : a.recordId > b.recordId ? 1 : a.id < b.id ? -1 : 1)),
      ] }), 'петля: в корпусе обе записи по одному разу')

      // Родитель вне охвата: у D10 (из заявки R10) родитель — договор Q10 без заявок, а корень D10 пуст (тоже в обход триггеров): семья Q10
      // вне охвата, его файл в корпус не входит.
      const R10 = seed.request({ type: 'ds' })
      const Q10 = seed.contract({ type: 'dp', number: '100-26' })
      const D10 = seed.contract({ type: 'ds_extra', number: '1', status: 'completed', parent: Q10, request: R10 })
      seed.file({ owner: Q10, ownerType: 'contract', name: 'Вне охвата.pdf' })
      seed.file({ owner: D10, ownerType: 'contract', name: 'ДС 10.pdf' })
      db.sql(`alter table public.contracts disable trigger user; update public.contracts set root_contract_id = null where id = '${D10}'; alter table public.contracts enable trigger user`)
      assert.equal(await contractPackage(Q10), null, 'условие теста: Q10 вне охвата')
      const pkg10 = await requestPackage(R10)
      assert.equal((await data.index()).body.requests.find((r) => r.id === R10).corpusHash, pkg10.corpusHash)
      const files10 = (await contractPackage(D10)).files
      assert.equal(pkg10.corpusHash, corpusHashOf({ schema: 1, files: files10.map((f) => ({ section: 'registry', recordId: D10, id: f.id, name: f.name, size: f.size, sha256: f.sha256 })) }))

      // Длинная цепочка: 70 записей, каждая — родитель следующей; заявка у последней. В корпус входят 64 записи.
      const R9 = seed.request({ type: 'ds' })
      const ids = []
      for (let i = 0; i < 70; i += 1) {
        const id = seed.contract({ type: i === 0 ? 'dp' : 'ds_vor', number: String(i), status: i === 0 ? 'in_work' : 'completed', parent: ids[i - 1] ?? null, request: i === 69 ? R9 : null })
        seed.file({ owner: id, ownerType: 'contract', name: `Звено ${i}.pdf` })
        ids.push(id)
      }
      const pkg9 = await requestPackage(R9)
      const item9 = (await data.index()).body.requests.find((r) => r.id === R9)
      assert.equal(item9.corpusHash, pkg9.corpusHash, 'длинная цепочка: индекс и пакет совпадают')
      const { contractOf } = await asOnPc()
      const corpus9 = corpusFromPackages(reread(pkg9), contractOf)
      assert.equal(new Set(corpus9.files.map((f) => f.recordId)).size, 64)
      assert.equal(corpusHashOf(corpus9), pkg9.corpusHash)
      assert.equal(corpusHashOf(corpusFromPackages(reread(pkg8), contractOf)), pkg8.corpusHash)
    })
  })

  describe('файлы: условие отбора одно у пакетов и у выдачи', () => {
    it('черновик обсуждения: нет в files, нет в fileIds, fileForDownload — null; отправленный файл обсуждения — выдаётся', async () => {
      const pkg = await requestPackage(S.R1)
      assert.ok(!pkg.files.some((f) => f.id === S.draftId))
      assert.ok(pkg.files.some((f) => f.id === S.chatId && f.category === 'doc_check_chat'))
      assert.ok(!JSON.stringify(pkg.messages).includes(S.draftId))
      assert.equal(await data.fileForDownload(S.draftId), null)
      assert.equal(await fileForDownload(sdb, S.draftId), null)
      const posted = await data.fileForDownload(S.chatId)
      assert.equal(posted.id, S.chatId)
      assert.equal(posted.name, 'Скриншот.png')
    })

    it('fileIds сообщения — только id из files: «висящее» вложение без файла не попадает', async () => {
      const pkg = await requestPackage(S.R1)
      const ids = new Set(pkg.files.map((f) => f.id))
      for (const message of pkg.messages) for (const fileId of message.fileIds) assert.ok(ids.has(fileId))
      assert.equal(db.sql(`select count(*) from public.doc_check_request_comments where attachments::text like '%${fid(0x1ff)}%'`), '1')
      assert.ok(!JSON.stringify(pkg).includes(fid(0x1ff)))
    })

    it('для каждого файла каждого пакета fileForDownload возвращает служебные поля; файла вне пакетов — null', async () => {
      const { body } = await data.index()
      const inPackages = new Set()
      for (const item of body.requests) for (const f of (await requestPackage(item.id)).files) inPackages.add(f.id)
      for (const item of body.contracts) for (const f of (await contractPackage(item.id)).files) inPackages.add(f.id)
      assert.ok(inPackages.size >= 10)
      const allFiles = db.sql(`select id from public.s3_documents order by id`).split('\n')
      for (const id of allFiles) {
        const found = await data.fileForDownload(id)
        assert.equal(found !== null, inPackages.has(id), `файл ${id}: выдача и пакеты расходятся`)
      }
      // Вне охвата: файл тендера, файл записи вне семьи, файл несуществующей заявки, черновик, не UUID.
      for (const id of [fid(0x4f1), fid(0x4f2), fid(0x4f3), S.draftId]) assert.equal(await data.fileForDownload(id), null)
      assert.equal(await data.fileForDownload('не-uuid'), null)
      assert.equal(await data.fileForDownload(db.id('fil')), null)
    })

    it('служебные поля выдачи: ключ объекта, content_etag, mime, размер, имя — и только они в пакеты не попадают', async () => {
      const file = await data.fileForDownload(fid(0x101))
      assert.deepEqual(file, {
        id: fid(0x101), key: `doc_check_request/${S.R1}/${fid(0x101)}`, contentEtag: '"etag-1"',
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 4821, name: 'Ведомость.docx', sha256: fakeSha('a'),
      })
      const pkg = JSON.stringify(await requestPackage(S.R1))
      assert.ok(!pkg.includes(file.key) && !pkg.includes('etag-1'))
      // Файл записи семьи — выдаётся (в том числе удалённой записи), с тем же отбором, что у пакета записи.
      assert.equal((await data.fileForDownload(fid(0x405))).name, 'ДС 5 удалено.docx')
      assert.equal((await data.fileForDownload(fid(0x401))).key, `contract/${S.P1}/${fid(0x401)}`)
      // Принимает и транзакцию, и обёртку базы.
      assert.equal((await sdb.read(null, (tx) => fileForDownload(tx, fid(0x401).toUpperCase()))).name, 'Договор.docx')
    })
  })

  describe('один снимок и пакетное чтение', () => {
    // Обёртка базы: каждый запрос сборки идёт через spy, после запроса можно записать в базу другим соединением.
    function spied(real, after) {
      const calls = []
      const opts = []
      return {
        calls,
        opts,
        read: (who, fn, options) => {
          opts.push(options)
          return real.read(who, (tx) => fn({
            ...tx,
            query: async (text, values) => {
              const result = await tx.query(text, values)
              calls.push(text)
              await after?.(text, calls.length)
              return result
            },
          }), options)
        },
      }
    }

    it('запись другим соединением между запросами сборки в индекс не попадает; без снимка — попала бы', async () => {
      const baseline = (await data.index()).body
      const target = baseline.requests.find((r) => r.id === S.R5)
      const targetContract = baseline.contracts.find((c) => c.id === S.P5)
      assert.ok(target && targetContract)

      let writes = 0
      const writeBetween = (text) => {
        // После запроса заявок — новое сообщение и файл к R5; после запроса записей — новый файл записи P5.
        if (/FROM public\.doc_check_requests r\b/.test(text)) {
          seed.message({ request: S.R5, at: '2026-12-20T10:00:00Z', authorName: 'Гонка', body: `Сообщение между запросами ${++writes}` })
          seed.file({ owner: S.R5, name: `Файл между запросами ${writes}.docx` })
        } else if (/FROM public\.contracts c\s+WHERE/.test(text) && /ORDER BY c\.display_id/.test(text)) {
          seed.file({ owner: S.P5, ownerType: 'contract', name: `Файл записи между запросами ${writes}.pdf` })
        }
      }

      // 1. Через настоящую обёртку модуля: снимок REPEATABLE READ — запись не видна ни в сообщениях и файлах заявки, ни в файлах записи.
      const snapDb = spied(sdb, async (text) => writeBetween(text))
      const snapshot = await createDocReviewData(snapDb, { cacheMs: 0 }).index()
      assert.deepEqual(snapshot.body, baseline, 'запись между запросами попала в индекс')
      assert.ok(snapDb.opts.every((o) => o?.repeatableRead === true), 'индекс прочитан без repeatableRead')
      assert.ok(writes >= 1)

      // Следующая сборка уже видит записанное: хеши R5 и P5 изменились.
      const after = (await data.index()).body
      assert.notEqual(after.requests.find((r) => r.id === S.R5).hash, target.hash)
      assert.notEqual(after.contracts.find((c) => c.id === S.P5).hash, targetContract.hash)
      assert.equal(after.requests.length, baseline.requests.length)

      // 2. Контроль: тот же сценарий без снимка (READ COMMITTED) запись видит — значит, проверка выше способна поймать ошибку.
      const plainDb = spied({ read: (who, fn) => sdb.read(who, fn) }, async (text) => writeBetween(text))
      const plain = await createDocReviewData(plainDb, { cacheMs: 0 }).index()
      assert.notDeepEqual(plain.body.requests.find((r) => r.id === S.R5), after.requests.find((r) => r.id === S.R5), 'без снимка запись должна быть видна')
    })

    it('пакет заявки собирается в одном снимке: запись между запросами не попадает', async () => {
      const baseline = await requestPackage(S.R5)
      const snapDb = spied(sdb, async (text, n) => {
        if (n === 1) seed.message({ request: S.R5, at: '2026-12-21T10:00:00Z', authorName: 'Гонка', body: 'Между запросами пакета' })
      })
      const pkg = await createDocReviewData(snapDb, { cacheMs: 0 }).requestPackage(S.R5)
      assert.deepEqual(pkg, baseline)
      assert.ok(snapDb.opts.every((o) => o?.repeatableRead === true))
      assert.notEqual((await requestPackage(S.R5)).hash, baseline.hash)
    })

    it('индекс читается пачкой: число запросов не зависит от числа заявок, записей и файлов', async () => {
      const count = async () => {
        const texts = []
        await sdb.read(null, (tx) => buildIndex({ query: (text, values) => { texts.push(text); return tx.query(text, values) } }), { repeatableRead: true })
        return texts
      }
      const small = await count()
      db.sql(`INSERT INTO public.doc_check_requests (id, doc_type, status, created_by_name)
        SELECT ('e5000000-0000-4000-8000-' || lpad(to_hex(g), 12, '0'))::uuid, 'dp', 'new', 'Пачка' FROM generate_series(1, 200) g`)
      db.sql(`INSERT INTO public.s3_documents (owner_type, owner_id, s3_key, file_name, size_bytes)
        SELECT 'doc_check_request', ('e5000000-0000-4000-8000-' || lpad(to_hex(g), 12, '0'))::uuid, 'k/' || g, 'f' || g || '.docx', 10 FROM generate_series(1, 200) g`)
      const large = await count()
      assert.equal(large.length, small.length)
      assert.ok(small.length <= 13, `запросов на индекс: ${small.length}`)
      // Отметки о прочтении не читаются и не вызываются ни в индексе, ни в пакетах.
      const all = [...small, ...large].join('\n')
      assert.ok(!/doc_check_talk/.test(all))
      assert.ok(!/doc_check_talk/.test(fs.readFileSync(SOURCE, 'utf8').replace(/\/\/.*$/gm, '')))
      assert.equal(db.sql(`select count(*) from public.doc_check_talk_reads`), '0')
    })
  })

  describe('кеш хешей индекса', () => {
    it('часы, пошедшие назад, кеш не продлевают: отрицательный возраст — кеш истёк; часы по умолчанию монотонные', async () => {
      let clock = 1_000_000
      let reads = 0
      const countingDb = { read: (who, fn, options) => { reads += 1; return sdb.read(who, fn, options) } }
      const cached = createDocReviewData(countingDb, { cacheMs: 30_000, now: () => clock })
      await cached.index()
      clock += 10_000
      await cached.index()
      assert.equal(reads, 1, 'в пределах срока кеш действует')
      clock -= 600_000
      await cached.index()
      assert.equal(reads, 2, 'часы ушли назад — кеш истёк')
      // Без now берутся монотонные часы процесса: два вызова подряд делят кеш.
      let reads2 = 0
      const counting2 = { read: (who, fn, options) => { reads2 += 1; return sdb.read(who, fn, options) } }
      const byDefault = createDocReviewData(counting2, { cacheMs: 30_000 })
      assert.equal(await byDefault.index(), await byDefault.index())
      assert.equal(reads2, 1)
    })

    it('до 60 с — один и тот же ответ без обращения к базе; позже — новая сборка; предел не больше 60 с', async () => {
      let clock = 1_000_000
      let reads = 0
      const countingDb = { read: (who, fn, options) => { reads += 1; return sdb.read(who, fn, options) } }
      const cached = createDocReviewData(countingDb, { cacheMs: 10 * 60_000, now: () => clock })
      const first = await cached.index()
      assert.equal(reads, 1)
      clock += INDEX_CACHE_MAX_MS - 1
      assert.equal(await cached.index(), first)
      assert.equal(reads, 1)
      clock += 1
      const second = await cached.index()
      assert.equal(reads, 2)
      assert.notEqual(second, first)
      cached.clearCache()
      await cached.index()
      assert.equal(reads, 3)
      assert.equal(INDEX_CACHE_MAX_MS, 60_000)
    })

    // Сброс кеша во время идущей сборки: она читала базу до изменения, и её результат — устаревший снимок. Он не должен попасть в
    // кеш: следующий вызов видит новые данные, а не прежние на ещё 60 секунд.
    it('сброс кеша во время сборки: результат прежней сборки в кеш не попадает, следующий index() видит новые данные', async () => {
      let release
      const gate = new Promise((resolve) => { release = resolve })
      let reads = 0
      let readAndHold = true
      const holdingDb = {
        read: async (who, fn, options) => {
          reads += 1
          const result = await sdb.read(who, fn, options)
          // Первая сборка уже прочитала базу (прежние данные), но ещё не закончилась: держим её до сигнала.
          if (readAndHold) { readAndHold = false; await gate }
          return result
        },
      }
      const cached = createDocReviewData(holdingDb, { cacheMs: 30_000 })
      const statusOf = (body) => body.requests.find((r) => r.id === S.R5).hash
      const original = (await data.index()).body
      const wasStatus = db.sql(`select status from public.doc_check_requests where id = '${S.R5}'`)
      const stale = cached.index() // сборка идёт: данные прочитаны, результат ещё не отдан
      await new Promise((resolve) => setTimeout(resolve, 200))
      assert.equal(reads, 1)
      db.seed.updateRequest(S.R5, { status: wasStatus === 'edo' ? 'done' : 'edo' })
      try {
        cached.clearCache()
        const fresh = await cached.index()
        assert.equal(reads, 2, 'после сброса — своя сборка, прежнюю не ждём')
        assert.notEqual(statusOf(fresh.body), statusOf(original), 'новая сборка видит изменённое состояние')
        release()
        const old = await stale
        assert.equal(statusOf(old.body), statusOf(original), 'ждавшие прежнюю сборку получают её прежний снимок')
        const after = await cached.index()
        assert.equal(reads, 2, 'запоздавшая прежняя сборка кеш не перезаписала: ответ из кеша новой')
        assert.equal(after, fresh)
        assert.equal(statusOf(after.body), statusOf(fresh.body))
      } finally {
        release()
        db.seed.updateRequest(S.R5, { status: wasStatus })
      }
      assert.equal(statusOf((await data.index()).body), statusOf(original), 'состояние R5 возвращено')
    })

    it('одновременные запросы делят одну сборку; ошибка сборки не кешируется; cacheMs 0 — без кеша', async () => {
      let reads = 0
      let fail = false
      const slowDb = {
        read: async (who, fn, options) => {
          reads += 1
          if (fail) throw new Error('база недоступна')
          return sdb.read(who, fn, options)
        },
      }
      const cached = createDocReviewData(slowDb, { cacheMs: 30_000 })
      const [a, b, c] = await Promise.all([cached.index(), cached.index(), cached.index()])
      assert.equal(reads, 1)
      assert.ok(a === b && b === c)
      cached.clearCache()
      fail = true
      await assert.rejects(cached.index(), /база недоступна/)
      fail = false
      assert.ok((await cached.index()).etag)
      assert.equal(reads, 3)
      const plain = createDocReviewData(slowDb, { cacheMs: 0 })
      reads = 0
      await plain.index()
      await plain.index()
      assert.equal(reads, 2)
    })
  })

  // ТЗ, п. 4.2: больше 20 000 элементов — способ выдачи пересматривается. Индекс собирается в памяти службы целиком (20 000 элементов ≈
  // 400–450 МБ кучи при потолке контейнера 1024 МБ), поэтому сверх предела сборка не начинается: число элементов считается в том же
  // снимке, до чтения пакетов. Маршрут отвечает 503 OSP_UNAVAILABLE (tests/osp-api/doc-review-routes.test.mjs).
  describe('предел размера индекса', () => {
    function recording() {
      const queries = []
      const options = []
      return {
        queries,
        options,
        read: (who, fn, opts) => {
          options.push(opts)
          return sdb.read(who, (tx) => fn({ ...tx, query: (text, values) => { queries.push(String(text)); return tx.query(text, values) } }), opts)
        },
      }
    }
    const total = async () => { const { body } = await data.index(); return body.requests.length + body.contracts.length }

    it('предел по умолчанию — 20 000 элементов', () => {
      assert.equal(DEFAULT_MAX_INDEX_ITEMS, 20_000)
    })

    it('элементов больше предела — ошибка с числом элементов и пределом; пакеты не читаются и не собираются; в пределе и ниже — индекс как обычно', async () => {
      const count = await total()
      assert.ok(count > 10)
      const spy = recording()
      const small = createDocReviewData(spy, { cacheMs: 0, maxItems: count - 1 })
      const err = await small.index().then(() => null, (e) => e)
      assert.equal(err?.code, INDEX_TOO_LARGE)
      assert.equal(err.count, count, 'число элементов в ошибке — заявки плюс записи реестра в охвате')
      assert.equal(err.limit, count - 1)
      assert.match(err.message, new RegExp(`${count}.*${count - 1}`))
      // Только подсчёт в том же снимке (REPEATABLE READ): после set_config — один запрос с числом заявок и записей, остального чтения нет.
      assert.equal(spy.options.length, 1)
      assert.equal(spy.options[0].repeatableRead, true)
      assert.equal(spy.queries.length, 2, spy.queries.map((q) => q.slice(0, 60)).join(' | '))
      assert.match(spy.queries[0], /set_config\('jit'/)
      assert.match(spy.queries[1], /count\(\*\)[\s\S]*doc_check_requests[\s\S]*count\(\*\)[\s\S]*contracts/)
      assert.ok(!spy.queries.some((q) => /doc_check_request_steps|doc_check_request_comments|s3_documents|audit_log/.test(q)), 'пакеты не читались')

      for (const maxItems of [count, count + 1, DEFAULT_MAX_INDEX_ITEMS]) {
        const ok = createDocReviewData(sdb, { cacheMs: 0, maxItems })
        assert.deepEqual((await ok.index()).body, (await data.index()).body, `предел ${maxItems}`)
      }
      // Предел не задан или негодный — по умолчанию, а не «без предела» и не ноль.
      for (const maxItems of [undefined, null, 0, -1, NaN, 'много']) {
        const fallback = createDocReviewData(sdb, { cacheMs: 0, maxItems })
        assert.equal((await fallback.index()).body.requests.length > 0, true, `maxItems ${String(maxItems)}`)
      }
    })

    it('ошибка предела не кешируется: каждый вызов считает заново и отвечает ошибкой, пока индекс больше предела', async () => {
      const count = await total()
      const spy = recording()
      const cached = createDocReviewData(spy, { cacheMs: 30_000, maxItems: count - 1 })
      await assert.rejects(cached.index(), (e) => e.code === INDEX_TOO_LARGE)
      await assert.rejects(cached.index(), (e) => e.code === INDEX_TOO_LARGE)
      assert.equal(spy.options.length, 2, 'каждый вызов — новый снимок с подсчётом')
      assert.ok(!spy.queries.some((q) => /doc_check_request_steps/.test(q)))
    })

    it('считается тот же охват, что и в индексе: записи вне семей заявок в счёт не входят', async () => {
      const count = await total()
      assert.equal(Number(db.sql(`select (select count(*) from public.doc_check_requests) + (select count(*) from public.contracts c where
        coalesce(c.root_contract_id, c.id) in (select coalesce(sd.root_contract_id, sd.id) from public.contracts sd where sd.doc_check_request_id is not null))`)), count)
      assert.ok(Number(db.sql('select count(*) from public.contracts')) > (await data.index()).body.contracts.length, 'в базе есть записи вне охвата')
    })
  })

  describe('замер индекса на синтетике: 3 000 заявок, 30 000 файлов, 100 000 записей истории', () => {
    it('buildIndex укладывается в разумное время; результат — в диагностику (цель — до 2 с)', async (t) => {
      const N = 3000
      const t0 = performance.now()
      db.seed.synthetic({ requests: N, objectId: S.objA, counterpartyId: S.cpA, staff: [S.lawyer1, S.lawyer2] })
      t.diagnostic(`заполнение синтетики: ${Math.round(performance.now() - t0)} мс`)
      assert.equal(db.sql(`select (select count(*) from public.doc_check_requests where id::text like 'a1000000%') || '|' ||
        (select count(*) from public.s3_documents where id::text like 'a2000000%') || '|' ||
        (select count(*) from public.doc_check_request_audit_log where id::text like 'a4000000%')`), '3000|30000|100000')

      // Задержка цикла событий во время сборки: сборка и хеши идут порциями по 200 пакетов и уступают процессу (osp-api — один на портал).
      const loop = monitorEventLoopDelay({ resolution: 10 })
      const timings = []
      let index
      loop.enable()
      for (let i = 0; i < 3; i += 1) {
        const start = performance.now()
        index = await data.index()
        timings.push(Math.round(performance.now() - start))
      }
      loop.disable()
      const ms = (ns) => Math.round(ns / 1e5) / 10
      const size = JSON.stringify(index.body).length
      t.diagnostic(`buildIndex: ${timings.join(', ')} мс (первый — холодный); заявок ${index.body.requests.length}, записей ${index.body.contracts.length}, тело индекса ${size} байт`)
      t.diagnostic(`задержка цикла событий за три сборки (разрешение 10 мс): p50 ${ms(loop.percentile(50))}, p99 ${ms(loop.percentile(99))}, максимум ${ms(loop.max)} мс`)
      assert.ok(ms(loop.percentile(99)) < 100, `цикл событий занят: p99 ${ms(loop.percentile(99))} мс (цель — меньше 100)`)
      assert.ok(index.body.requests.length >= N)
      assert.ok(index.body.contracts.length >= 2000)
      assert.ok(timings[0] < 10_000, `индекс строится ${timings[0]} мс: явная деградация (цель — до 2 с)`)
      assert.ok(Math.min(...timings) < 10_000)

      // Хеши синтетики совпадают с пакетами и здесь: выборочно по трём заявкам и двум записям.
      for (const item of [index.body.requests[10], index.body.requests[1500], index.body.requests.at(-1)]) {
        assert.equal((await requestPackage(item.id)).hash, item.hash)
      }
      for (const item of [index.body.contracts[5], index.body.contracts.at(-1)]) assert.equal((await contractPackage(item.id)).hash, item.hash)
    })
  })
})
